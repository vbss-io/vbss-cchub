import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { dailyFile } from "../daily.js";
import { getSettings, getSetting, setSetting } from "../delegation-store.js";
import { writeBrainFileAtomic } from "../second-brain.js";
import { redactSecrets } from "../secrets.js";
import { createNotification } from "./hub-actions.js";
import { windowsPathProblem } from "./presets.js";
import { SLUG_FALLBACK, slugify } from "./project-slug.js";
import { enqueueReportGit, getReportGitSettings, runReportGit } from "./report-git.js";
import { getAgent, getProject, getReport, getSource, listReportIds, setReportGit } from "./store.js";
import type { OpsReportPayload, ReportGitOutcome, ReportRecord } from "./types.js";
import { bad } from "./validation.js";

const REPORT_DIR_KEY = "operations.reportDir";
const REPORT_DIR_MAX = 500;
const ID_TAG_LENGTH = 8;
const ID_TAG_RE = /-([0-9a-f]{8})\.md$/;

export interface ReportExportFailure {
  reportId: string;
  error: string;
}

export interface ReportExportSummary {
  dir: string;
  written: number;
  skipped: number;
  failed: ReportExportFailure[];
}

export function getReportDir(): string | null {
  const value = getSetting(REPORT_DIR_KEY);
  return value === null || value === "" ? null : value;
}

export const setReportDir = (dir: string | null): void => setSetting(REPORT_DIR_KEY, dir);

export function parseReportDir(value: unknown): string | null {
  if (value === null || (typeof value === "string" && value.trim() === "")) return null;
  if (typeof value !== "string" || value.length > REPORT_DIR_MAX || value.includes("\0")) return bad(`reportDir must be an absolute folder path of at most ${REPORT_DIR_MAX} characters, or null`);
  const path = value.trim();
  const problem = windowsPathProblem(path);
  if (problem) return bad(`reportDir: ${problem}`);
  return isAbsolute(path) ? resolve(path) : bad("reportDir must be an absolute path");
}

const pad = (value: number): string => String(value).padStart(2, "0");

const localDay = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const slugOr = (text: string, fallback: string): string => {
  const slug = slugify(text);
  return slug === SLUG_FALLBACK ? fallback : slug;
};

const idTag = (report: ReportRecord): string => report.id.replace(/-/g, "").slice(0, ID_TAG_LENGTH).toLowerCase();

export function reportRelativePath(report: ReportRecord, agentName: string | null): { folder: string; file: string } {
  const created = new Date(report.createdAt);
  const stamp = `${localDay(created)}-${pad(created.getHours())}${pad(created.getMinutes())}`;
  const title = slugOr(report.title, "");
  const file = [stamp, title, idTag(report)].filter((part) => part !== "").join("-");
  return { folder: slugOr(agentName ?? report.agentId, "agent"), file: `${file}.md` };
}

const pathOf = (report: ReportRecord): { folder: string; file: string } => reportRelativePath(report, getAgent(report.agentId)?.name ?? null);

const yamlText = (text: string): string => JSON.stringify(text);

const yamlList = (items: readonly string[]): string => `[${items.map(yamlText).join(", ")}]`;

const oneLine = (text: string): string => text.replace(/\s*\r?\n\s*/g, " ").trim();

const nameOfSource = (id: string): string => getSource(id)?.name ?? id;

function frontmatter(report: ReportRecord): string[] {
  const agent = getAgent(report.agentId);
  const projects = (agent?.config.projects ?? []).map((id) => getProject(id)?.name ?? id);
  const parent = report.parentReportId ? getReport(report.parentReportId) : null;
  const lines = [
    "---",
    "type: fonte",
    `created: ${localDay(new Date(report.createdAt))}`,
    "tags: [fonte, report]",
    `agent: ${yamlText(agent?.name ?? report.agentId)}`,
    `report: ${report.id}`,
  ];
  if (report.runId) lines.push(`run: ${report.runId}`);
  lines.push(`at: ${new Date(report.createdAt).toISOString()}`);
  if (report.periodFrom || report.periodTo) lines.push(`period: ${yamlText(`${report.periodFrom ?? "?"} to ${report.periodTo ?? "?"}`)}`);
  if (projects.length > 0) lines.push(`projects: ${yamlList(projects)}`);
  if (report.audience) lines.push(`audience: ${yamlText(report.audience)}`);
  if (parent) {
    const link = pathOf(parent);
    lines.push(`parent: ${yamlText(`[[${link.folder}/${link.file.slice(0, -3)}]]`)}`);
  }
  lines.push("---");
  return lines;
}

function section(title: string, items: readonly string[]): string[] {
  return items.length === 0 ? [] : ["", `## ${title}`, "", ...items];
}

function structuredSections(payload: OpsReportPayload): string[] {
  const facts = payload.facts.map((fact) => `- ${oneLine(fact.text)} (source: ${nameOfSource(fact.source)}${fact.period ? `, ${oneLine(fact.period)}` : ""})`);
  const hypotheses = payload.hypotheses.map((item) => `- ${oneLine(item.text)} (confidence: ${item.confidence})`);
  const decisions = payload.decisions.flatMap((decision) => {
    const who = [decision.owner ? `owner: ${decision.owner}` : null, decision.due ? `due: ${decision.due}` : null].filter((part) => part !== null);
    return [`- ${oneLine(decision.question)}${who.length > 0 ? ` (${who.join(", ")})` : ""}`, ...decision.options.map((option) => `  - ${oneLine(option)}`)];
  });
  const sources = payload.sourcesUsed.map((source) => `- ${nameOfSource(source.sourceId)}${source.freshness ? ` (${oneLine(source.freshness)})` : ""}`);
  return [
    ...section("Facts", facts),
    ...section("Gaps", payload.gaps.map((gap) => `- ${oneLine(gap)}`)),
    ...section("Hypotheses", hypotheses),
    ...section("Recommendations", payload.recommendations.map((item) => `- ${oneLine(item)}`)),
    ...section("Decisions", decisions),
    ...section("Sources used", sources),
  ];
}

export function renderReportMarkdown(report: ReportRecord): string {
  const payload = report.structured;
  const lines = [...frontmatter(report), "", `# ${oneLine(report.title)}`];
  if (payload) lines.push("", `> ${oneLine(payload.summary)}`);
  if (report.body.trim() !== "") lines.push("", report.body.trim());
  if (payload) lines.push(...structuredSections(payload));
  return redactSecrets(`${lines.join("\n")}\n`);
}

function exportedTags(dir: string): Set<string> {
  const tags = new Set<string>();
  if (!existsSync(dir)) return tags;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const file of readdirSync(join(dir, entry.name))) {
      const match = ID_TAG_RE.exec(file);
      if (match) tags.add(match[1] as string);
    }
  }
  return tags;
}

function writeReport(dir: string, report: ReportRecord): string | null {
  const { folder, file } = pathOf(report);
  const target = join(dir, folder, file);
  if (existsSync(target)) return null;
  mkdirSync(join(dir, folder), { recursive: true });
  writeBrainFileAtomic(target, renderReportMarkdown(report));
  return target;
}

const oneLineName = (text: string): string => text.replace(/\s+/g, " ").trim();

function dailyNoteFor(report: ReportRecord): string | null {
  if (getAgent(report.agentId)?.config.commitDailyNote !== true) return null;
  try {
    return dailyFile(getSettings(), localDay(new Date(report.createdAt)));
  } catch {
    return null;
  }
}

function recordGitOutcome(report: ReportRecord, outcome: ReportGitOutcome): void {
  setReportGit(report.id, outcome);
  if (outcome.status !== "failed") return;
  createNotification({
    agentId: report.agentId,
    runId: report.runId,
    reportId: report.id,
    offBudget: true,
    title: `Report not published to git: ${oneLineName(report.title).slice(0, 120)}`,
    body: outcome.error ?? "The git job failed.",
    severity: "warning",
  });
}

export function scheduleReportGit(report: ReportRecord, file: string): Promise<ReportGitOutcome | null> {
  const settings = getReportGitSettings();
  if (!settings.commit) return Promise.resolve(null);
  const name = getAgent(report.agentId)?.name ?? report.agentId;
  const job = { reportFile: file, dailyNote: dailyNoteFor(report), subject: `docs(report): ${oneLineName(name)} ${localDay(new Date(report.createdAt))}`, push: settings.push };
  return enqueueReportGit(async () => {
    let outcome: ReportGitOutcome;
    try {
      outcome = await runReportGit(job);
    } catch (err) {
      outcome = { status: "failed", commit: null, error: err instanceof Error ? err.message : String(err), at: Date.now() };
    }
    try {
      recordGitOutcome(report, outcome);
    } catch (err) {
      console.error(`operations report ${report.id} git outcome could not be recorded: ${err instanceof Error ? err.message : String(err)}`);
    }
    return outcome;
  });
}

function startReportGit(report: ReportRecord, file: string): void {
  try {
    void scheduleReportGit(report, file);
  } catch (err) {
    console.error(`operations report ${report.id} git job could not start: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function exportNewReport(report: ReportRecord): string | null {
  const dir = getReportDir();
  if (dir === null) return null;
  try {
    const written = writeReport(dir, report);
    if (written !== null) startReportGit(report, written);
    return written;
  } catch (err) {
    console.error(`operations report ${report.id} could not be exported to ${dir}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

export function exportAllReports(dir: string): ReportExportSummary {
  const done = exportedTags(dir);
  const summary: ReportExportSummary = { dir, written: 0, skipped: 0, failed: [] };
  for (const id of listReportIds()) {
    const report = getReport(id);
    if (!report) continue;
    if (done.has(idTag(report))) {
      summary.skipped += 1;
      continue;
    }
    try {
      if (writeReport(dir, report) === null) summary.skipped += 1;
      else summary.written += 1;
    } catch (err) {
      summary.failed.push({ reportId: report.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return summary;
}
