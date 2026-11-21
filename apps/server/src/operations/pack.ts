import { db } from "../db.js";
import { BadRequestError } from "../delegation-launch.js";
import {
  createAgent,
  createSource,
  getAgent,
  getAudiences,
  getProject,
  getSource,
  listAgents,
  listProjects,
  listSources,
  getTimezone,
  setAudiences,
  setTimezone,
  updateAgent,
  updateSource,
  upsertProject,
} from "./store.js";
import { slugify, uniqueSlug } from "./project-slug.js";
import type { AgentConfig, AgentRecord, Audience, SourceConfig, SourceKind, SourceMode } from "./types.js";
import { agentSourceIds, assertConsults, bad, canonicalTimezone, object, parseAgentConfig, parseId, parseName, parseAudience, parseSlug, parseSourceInput, parseTimezone, permissionsOf, scrubMcpConfig } from "./validation.js";

export const PACK_FORMAT = "cchub-operations-pack";
export const PACK_VERSION = 1;

export interface PackProject {
  id: string;
  name: string;
  slug: string;
}

export interface PackSource {
  id: string;
  name: string;
  kind: SourceKind;
  projects: string[];
  config: SourceConfig;
  mode: SourceMode;
}

export interface PackAgent {
  id: string;
  name: string;
  config: AgentConfig;
  archived?: true;
}

export interface OperationsPack {
  format: typeof PACK_FORMAT;
  version: typeof PACK_VERSION;
  timezone: string;
  projects: PackProject[];
  sources: PackSource[];
  agents: PackAgent[];
  audiences: Audience[];
}

export interface PlanBucket {
  create: string[];
  update: string[];
  unchanged: string[];
}

export interface ExportWarning {
  source: string;
  location: string;
  reason: string;
}

export interface ExportResult extends OperationsPack {
  warnings: ExportWarning[];
}

export interface ImportPlan {
  projects: PlanBucket;
  sources: PlanBucket;
  agents: PlanBucket;
  audiences: PlanBucket;
  timezone: { current: string; next: string; changed: boolean };
}

export interface ImportResult {
  dryRun: boolean;
  plan: ImportPlan;
}

function exportableConfig(sourceId: string, config: SourceConfig, warnings: ExportWarning[]): SourceConfig {
  if (config.kind !== "mcp") return config;
  const scrubbed = scrubMcpConfig(config);
  for (const finding of scrubbed.findings) warnings.push({ source: sourceId, location: finding.location, reason: finding.reason });
  return { ...scrubbed.config, envFile: null };
}

function exportedAgents(): AgentRecord[] {
  const all = listAgents({ includeArchived: true });
  const byId = new Map(all.map((agent) => [agent.id, agent]));
  const picked = new Set(all.filter((agent) => agent.state !== "archived").map((agent) => agent.id));
  const pending = [...picked];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const consulted of permissionsOf((byId.get(id) as AgentRecord).config).consults) {
      if (picked.has(consulted) || !byId.has(consulted)) continue;
      picked.add(consulted);
      pending.push(consulted);
    }
  }
  return all.filter((agent) => picked.has(agent.id));
}

export function exportPack(): ExportResult {
  const agents = exportedAgents();
  const referenced = new Set(agents.flatMap((agent) => agent.config.sources));
  const warnings: ExportWarning[] = [];
  const sources = listSources({ includeArchived: true })
    .filter((source) => source.archivedAt === null || referenced.has(source.id))
    .map((source) => ({
      id: source.id,
      name: source.name,
      kind: source.kind,
      projects: source.projects,
      config: exportableConfig(source.id, source.config, warnings),
      mode: source.mode,
    }));
  return {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    timezone: getTimezone(),
    projects: listProjects().map((project) => ({ id: project.id, name: project.name, slug: project.slug })),
    sources,
    agents: agents.map((agent): PackAgent => ({ id: agent.id, name: agent.name, config: agent.config, ...(agent.state === "archived" ? { archived: true as const } : {}) })),
    audiences: getAudiences(),
    warnings,
  };
}

function listOf(value: unknown, path: string): unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : bad(`${path} must be an array`);
}

function located<T>(path: string, parse: () => T): T {
  try {
    return parse();
  } catch (err) {
    if (err instanceof BadRequestError) throw new BadRequestError(`${path}: ${err.message}`);
    throw err;
  }
}

function uniqueIds<T extends { id: string }>(items: T[], path: string): T[] {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) bad(`${path} has duplicate id "${item.id}"`);
    seen.add(item.id);
  }
  return items;
}

function parsedProjects(value: unknown): PackProject[] {
  const entries = uniqueIds(
    listOf(value, "pack.projects").map((item, index) => {
      const entry = object(item, `projects[${index}]`);
      const slug = entry.slug === undefined ? null : parseSlug(entry.slug, `projects[${index}].slug`);
      return { id: parseId(entry.id, `projects[${index}].id`), name: parseName(entry.name, `projects[${index}].name`), slug };
    }),
    "projects",
  );
  const incoming = new Set(entries.map((entry) => entry.id));
  const owners = new Map<string, string>();
  for (const project of listProjects()) if (!incoming.has(project.id)) owners.set(project.slug, project.name);
  entries.forEach((entry, index) => {
    if (entry.slug === null) return;
    const holder = owners.get(entry.slug);
    if (holder !== undefined) bad(`projects[${index}].slug "${entry.slug}" is already used by project "${holder}"`);
    owners.set(entry.slug, entry.name);
  });
  return entries.map((entry) => {
    if (entry.slug !== null) return { ...entry, slug: entry.slug };
    const slug = getProject(entry.id)?.slug ?? uniqueSlug(slugify(entry.name), new Set(owners.keys()));
    owners.set(slug, entry.name);
    return { ...entry, slug };
  });
}

export function parsePack(raw: unknown): OperationsPack {
  const source = object(raw, "pack");
  if (source.format !== PACK_FORMAT) bad(`pack.format must be "${PACK_FORMAT}"`);
  if (source.version !== PACK_VERSION) bad(`pack.version must be ${PACK_VERSION}`);
  const projects = parsedProjects(source.projects);
  const sources = uniqueIds(
    listOf(source.sources, "pack.sources").map((item, index) => {
      const path = `sources[${index}]`;
      return located(path, () => {
        const input = parseSourceInput(item, path);
        return { id: parseId((item as Record<string, unknown>).id, `${path}.id`), name: input.name, kind: input.kind, projects: input.projects, config: input.config, mode: input.mode };
      });
    }),
    "sources",
  );
  const agents = uniqueIds(
    listOf(source.agents, "pack.agents").map((item, index) => {
      const path = `agents[${index}]`;
      const entry = object(item, path);
      if (entry.archived !== undefined && typeof entry.archived !== "boolean") bad(`${path}.archived must be a boolean`);
      const parsed: PackAgent = { id: parseId(entry.id, `${path}.id`), name: parseName(entry.name, `${path}.name`), config: located(path, () => parseAgentConfig(entry.config)) };
      return entry.archived === true ? { ...parsed, archived: true as const } : parsed;
    }),
    "agents",
  );
  const audiences = uniqueIds(
    listOf(source.audiences, "pack.audiences").map((item, index) => parseAudience(item, `audiences[${index}]`)),
    "audiences",
  );
  const known = new Set([...listSources().map((existing) => existing.id), ...sources.map((entry) => entry.id)]);
  const knownAgents = new Set([...listAgents().map((existing) => existing.id), ...agents.map((entry) => entry.id)]);
  for (const agent of agents) {
    for (const reference of agentSourceIds(agent.config)) {
      if (!known.has(reference)) bad(`agent "${agent.id}" references unknown source "${reference}"`);
    }
    located(`agent "${agent.id}"`, () => assertConsults(agent.config, agent.id, (id) => knownAgents.has(id)));
  }
  return {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    timezone: parseTimezone(source.timezone, "pack.timezone"),
    projects,
    sources,
    agents,
    audiences,
  };
}

const bucket = (): PlanBucket => ({ create: [], update: [], unchanged: [] });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function keepLocalEnvFile(incoming: SourceConfig, existing: SourceConfig | undefined): SourceConfig {
  if (incoming.kind === "mcp" && incoming.envFile === null && existing?.kind === "mcp") return { ...incoming, envFile: existing.envFile };
  return incoming;
}

export function importPack(raw: unknown, options: { dryRun: boolean }): ImportResult {
  const pack = parsePack(raw);
  const currentTimezone = getTimezone();
  const plan: ImportPlan = {
    projects: bucket(),
    sources: bucket(),
    agents: bucket(),
    audiences: bucket(),
    timezone: { current: currentTimezone, next: pack.timezone, changed: pack.timezone !== (canonicalTimezone(currentTimezone) ?? currentTimezone) },
  };
  const steps: (() => void)[] = [];

  for (const project of pack.projects) {
    const existing = getProject(project.id);
    if (!existing) plan.projects.create.push(project.id);
    else if (existing.name !== project.name || existing.slug !== project.slug) plan.projects.update.push(project.id);
    else {
      plan.projects.unchanged.push(project.id);
      continue;
    }
    steps.push(() => void upsertProject(project.id, project.name, project.slug));
  }

  for (const entry of pack.sources) {
    const existing = getSource(entry.id);
    const input = { name: entry.name, kind: entry.kind, projects: entry.projects, config: keepLocalEnvFile(entry.config, existing?.config), mode: entry.mode };
    if (!existing) {
      plan.sources.create.push(entry.id);
      steps.push(() => void createSource(input, entry.id));
    } else if (
      existing.name !== input.name ||
      existing.mode !== input.mode ||
      !same(existing.projects, input.projects) ||
      !same(existing.config, input.config)
    ) {
      plan.sources.update.push(entry.id);
      steps.push(() => void updateSource(entry.id, input));
    } else plan.sources.unchanged.push(entry.id);
  }

  for (const entry of pack.agents) {
    const existing = getAgent(entry.id);
    if (!existing) {
      plan.agents.create.push(entry.id);
      steps.push(() => void createAgent(entry.name, entry.config, entry.id, entry.archived ? "archived" : "draft"));
      continue;
    }
    if (entry.archived) {
      plan.agents.unchanged.push(entry.id);
      continue;
    }
    const configChanged = !same(existing.config, entry.config);
    if (!configChanged && existing.name === entry.name) {
      plan.agents.unchanged.push(entry.id);
      continue;
    }
    plan.agents.update.push(entry.id);
    steps.push(() => void updateAgent(entry.id, { name: entry.name, config: entry.config, state: configChanged ? "draft" : undefined }));
  }

  const currentAudiences = getAudiences();
  for (const audience of pack.audiences) {
    const existing = currentAudiences.find((item) => item.id === audience.id);
    if (!existing) plan.audiences.create.push(audience.id);
    else if (!same(existing, audience)) plan.audiences.update.push(audience.id);
    else plan.audiences.unchanged.push(audience.id);
  }
  if (plan.audiences.create.length + plan.audiences.update.length > 0) {
    steps.push(() => {
      const merged = new Map(currentAudiences.map((item) => [item.id, item]));
      for (const audience of pack.audiences) merged.set(audience.id, audience);
      setAudiences([...merged.values()]);
    });
  }

  if (plan.timezone.changed) steps.push(() => setTimezone(pack.timezone));
  if (!options.dryRun) db.transaction(() => steps.forEach((step) => step()))();
  return { dryRun: options.dryRun, plan };
}
