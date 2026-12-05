import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { getSettings } from "../delegation-store.js";
import { NotFoundError } from "../delegation-launch.js";
import { asString, sendError } from "../route-helpers.js";
import { broadcast } from "../sse.js";
import { agentApiRouter } from "./agent-api.js";
import { briefingRouter } from "./briefing-routes.js";
import { chainRouter } from "./chain-routes.js";
import { chainAgentIds } from "./chain-validation.js";
import { listChains } from "./chain-store.js";
import { listNextRuns } from "./chain-runner.js";
import { alertsRouter, collabRouter } from "./collab-routes.js";
import { collectRouter } from "./collect-routes.js";
import { dashboardRouter } from "./dashboard-routes.js";
import { ensureCoordinator } from "./coordinator.js";
import { decisionRouter } from "./decision-routes.js";
import { deferredRouter } from "./deferred-routes.js";
import { flowRouter } from "./flow.js";
import { parseKeyMetrics } from "./key-metrics.js";
import { memoryRouter } from "./memory-routes.js";
import { exportPack, importPack } from "./pack.js";
import { monitorAllProjects, monitorProject, monitorProjectsOfSource } from "./pin-monitor.js";
import { presetRouter } from "./preset-routes.js";
import { resolveProjectRef } from "./project-slug.js";
import { reportExportRouter } from "./report-export-routes.js";
import { RUN_TOKEN_HEADER } from "./run-token.js";
import { runRouter } from "./run-routes.js";
import { syncAgentRoutine } from "./runner.js";
import { assertAgentScheduleFree } from "./schedule-deps.js";
import { sourceTestRouter } from "./source-routes.js";
import { uploadRouter } from "./upload-routes.js";
import {
  archiveSource,
  createAgent,
  createProject,
  createSource,
  deleteProject,
  getAgent,
  getGlobalLimits,
  getOverview,
  getProject,
  getReport,
  getSource,
  isPaused,
  listAgents,
  listProjects,
  listReports,
  listRevisions,
  listSources,
  markReportRead,
  setGlobalLimits,
  setPaused,
  updateAgent,
  updateProject,
  updateSource,
} from "./store.js";
import type { AgentConfig } from "./types.js";
import { agentSourceIds, assertConsults, bad, object, parseAgentConfig, parseAgentId, parseAgentState, parseGlobalLimits, parseName, parseSlug, parseSourceInput } from "./validation.js";

const REPORTS_BY_PROJECT_DEFAULT = 50;

const notifyChanged = (): void => broadcast("operations", { changedAt: Date.now() });

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };

const idOf = (req: Request): string => String(req.params.id);

const bodyOf = (req: Request): Record<string, unknown> => object(req.body ?? {}, "body");

function assertSourcesExist(config: AgentConfig): void {
  for (const id of agentSourceIds(config)) {
    const source = getSource(id);
    if (!source || source.archivedAt !== null) bad(`${config.sources.includes(id) ? "config.sources" : "config.triggers.onSourceChange"} references unknown source "${id}"`);
  }
}

const sourceKnown = (id: string): boolean => {
  const source = getSource(id);
  return source !== null && source.archivedAt === null;
};

const consultable = (id: string): boolean => {
  const agent = getAgent(id);
  return agent !== null && agent.state !== "archived";
};

function projectsRouter(): Router {
  const router = Router();

  router.get("/projects", handle((_req, res) => void res.json(listProjects())));

  router.post(
    "/projects",
    handle((req, res) => {
      const body = bodyOf(req);
      const name = parseName(body.name, "name");
      const project = createProject(name, body.keyMetrics === undefined ? undefined : parseKeyMetrics(body.keyMetrics, "keyMetrics", sourceKnown));
      monitorProject(project.id);
      notifyChanged();
      res.status(201).json(project);
    }),
  );

  router.put(
    "/projects/:id",
    handle((req, res) => {
      const body = bodyOf(req);
      const slug = body.slug === undefined ? undefined : parseSlug(body.slug, "slug");
      const keyMetrics = body.keyMetrics === undefined ? undefined : parseKeyMetrics(body.keyMetrics, "keyMetrics", sourceKnown, getProject(idOf(req))?.keyMetrics ?? []);
      const name = (slug !== undefined || keyMetrics !== undefined) && body.name === undefined ? undefined : parseName(body.name, "name");
      const project = updateProject(idOf(req), { name, slug, keyMetrics });
      if (keyMetrics !== undefined) monitorProject(project.id);
      notifyChanged();
      res.json(project);
    }),
  );

  router.delete(
    "/projects/:id",
    handle((req, res) => {
      deleteProject(idOf(req));
      notifyChanged();
      res.json({ ok: true });
    }),
  );

  return router;
}

function sourcesRouter(): Router {
  const router = Router();

  router.get("/sources", handle((req, res) => void res.json(listSources({ includeArchived: req.query.archived === "1" }))));

  router.post(
    "/sources",
    handle((req, res) => {
      const source = createSource(parseSourceInput(req.body));
      notifyChanged();
      res.status(201).json(source);
    }),
  );

  router.get(
    "/sources/:id",
    handle((req, res) => {
      const source = getSource(idOf(req));
      if (!source) throw new NotFoundError("source not found");
      res.json(source);
    }),
  );

  router.put(
    "/sources/:id",
    handle((req, res) => {
      const current = getSource(idOf(req));
      if (!current) throw new NotFoundError("source not found");
      const input = parseSourceInput({ name: current.name, projects: current.projects, config: current.config, mode: current.mode, ...bodyOf(req) }, "source", current.config);
      const source = updateSource(current.id, input);
      notifyChanged();
      res.json(source);
    }),
  );

  router.delete(
    "/sources/:id",
    handle((req, res) => {
      const source = archiveSource(idOf(req));
      monitorProjectsOfSource(source.id);
      notifyChanged();
      res.json(source);
    }),
  );

  return router;
}

function agentView(id: string): Record<string, unknown> {
  const agent = getAgent(id);
  if (!agent) throw new NotFoundError("agent not found");
  return { ...agent, revisions: listRevisions(id) };
}

function agentsRouter(): Router {
  const router = Router();

  router.get("/agents", handle((req, res) => void res.json(listAgents({ includeArchived: req.query.archived === "1" }))));

  router.post(
    "/agents",
    handle((req, res) => {
      const body = bodyOf(req);
      const name = parseName(body.name, "name");
      const config = parseAgentConfig(body.config);
      assertSourcesExist(config);
      assertConsults(config, null, consultable);
      const wanted = body.id === undefined || body.id === null ? null : parseAgentId(body.id);
      if (wanted !== null && getAgent(wanted)) {
        res.status(409).json({ error: `an agent with the id "${wanted}" already exists` });
        return;
      }
      const agent = wanted === null ? createAgent(name, config) : createAgent(name, config, wanted);
      notifyChanged();
      res.status(201).json({ ...agent, revisions: listRevisions(agent.id) });
    }),
  );

  router.get("/agents/:id", handle((req, res) => void res.json(agentView(idOf(req)))));

  router.put(
    "/agents/:id",
    handle((req, res) => {
      const body = bodyOf(req);
      const id = idOf(req);
      if (!getAgent(id)) throw new NotFoundError("agent not found");
      const config = body.config === undefined ? undefined : parseAgentConfig(body.config);
      if (config) {
        assertSourcesExist(config);
        assertConsults(config, id, consultable);
        assertAgentScheduleFree(id, config.schedule);
      }
      updateAgent(id, { name: body.name === undefined ? undefined : parseName(body.name, "name"), config });
      syncAgentRoutine(id);
      notifyChanged();
      res.json(agentView(id));
    }),
  );

  router.post(
    "/agents/:id/state",
    handle((req, res) => {
      const id = idOf(req);
      if (!getAgent(id)) throw new NotFoundError("agent not found");
      const state = parseAgentState(bodyOf(req).state);
      const holders = state === "archived" ? listChains().filter((chain) => chainAgentIds(chain.config).includes(id)) : [];
      if (holders.length > 0) {
        res.status(409).json({ error: `this agent is part of chain ${holders.map((chain) => chain.name).join(", ")}; remove it from the chain first`, code: "in-chain" });
        return;
      }
      updateAgent(id, { state });
      syncAgentRoutine(id);
      notifyChanged();
      res.json(agentView(id));
    }),
  );

  return router;
}

function reportsRouter(): Router {
  const router = Router();

  router.get(
    "/reports",
    handle((req, res) => {
      const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
      const options = { agentId: asString(req.query.agentId), limit: Number.isFinite(limit) ? limit : undefined };
      const projectRef = asString(req.query.projectId);
      if (projectRef === null) {
        res.json(listReports(options));
        return;
      }
      const projectId = resolveProjectRef(projectRef, listProjects());
      const agents = listAgents({ includeArchived: true }).filter((agent) => agent.config.projects.includes(projectId) && (options.agentId === null || agent.id === options.agentId));
      const wanted = options.limit ?? REPORTS_BY_PROJECT_DEFAULT;
      res.json(
        agents
          .flatMap((agent) => listReports({ agentId: agent.id, limit: wanted }))
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, wanted),
      );
    }),
  );

  router.get(
    "/reports/:id",
    handle((req, res) => {
      const report = getReport(idOf(req));
      if (!report) throw new NotFoundError("report not found");
      res.json(report);
    }),
  );

  router.post(
    "/reports/:id/read",
    handle((req, res) => {
      const report = markReportRead(idOf(req));
      notifyChanged();
      res.json(report);
    }),
  );

  return router;
}

function settingsRouter(): Router {
  const router = Router();
  const view = (): { paused: boolean; limits: ReturnType<typeof getGlobalLimits> } => ({ paused: isPaused(), limits: getGlobalLimits() });

  router.get("/overview", handle((_req, res) => void res.json({ ...getOverview(), nextRuns: listNextRuns() })));

  router.get("/settings", handle((_req, res) => void res.json(view())));

  router.put(
    "/settings",
    handle((req, res) => {
      const body = bodyOf(req);
      if (body.paused !== undefined && typeof body.paused !== "boolean") bad("paused must be a boolean");
      const limits = body.limits === undefined ? null : parseGlobalLimits(body.limits, getGlobalLimits());
      if (typeof body.paused === "boolean") setPaused(body.paused);
      if (limits) setGlobalLimits(limits);
      notifyChanged();
      res.json(view());
    }),
  );

  return router;
}

function packRouter(): Router {
  const router = Router();

  router.get("/pack/export", handle((_req, res) => void res.json(exportPack())));

  router.post(
    "/pack/import",
    handle((req, res) => {
      const body = bodyOf(req);
      if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") bad("dryRun must be a boolean");
      const result = importPack(body.pack, { dryRun: body.dryRun !== false });
      if (!result.dryRun) {
        monitorAllProjects();
        notifyChanged();
      }
      res.json(result);
    }),
  );

  return router;
}

function featureGate(_req: Request, res: Response, next: NextFunction): void {
  if (!getSettings().features.operations) {
    res.status(404).json({ error: "operations plugin is off" });
    return;
  }
  next();
}

function noRunTokens(req: Request, res: Response, next: NextFunction): void {
  if (req.header(RUN_TOKEN_HEADER) !== undefined) {
    res.status(403).json({ error: "operations run tokens are only accepted by the agent api" });
    return;
  }
  next();
}

export function operationsRouter(): Router {
  ensureCoordinator();
  const router = Router();
  router.use(alertsRouter());
  router.use(featureGate);
  router.use("/agent-api", agentApiRouter());
  router.use(noRunTokens);
  router.use(presetRouter());
  router.use(reportExportRouter());
  router.use(briefingRouter());
  router.use(projectsRouter());
  router.use(sourcesRouter());
  router.use(agentsRouter());
  router.use(memoryRouter());
  router.use(chainRouter());
  router.use(flowRouter());
  router.use(deferredRouter());
  router.use(reportsRouter());
  router.use(settingsRouter());
  router.use(packRouter());
  router.use(sourceTestRouter());
  router.use(runRouter());
  router.use(collectRouter());
  router.use(dashboardRouter());
  router.use(decisionRouter());
  router.use(uploadRouter());
  router.use(collabRouter());
  return router;
}
