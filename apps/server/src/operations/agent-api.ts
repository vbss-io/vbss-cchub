import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { BadRequestError, NotFoundError } from "../delegation-launch.js";
import { getSettings } from "../delegation-store.js";
import { findRepo, findWorkspace } from "../workspaces.js";
import { listSnapshots } from "./collect-store.js";
import { CollabRefused, openInvestigation, recordRunMessage, requestHelp } from "./coordinator.js";
import { listDecisions, parseDecisionStatus } from "./decision-store.js";
import { countAgentNotificationsSince, countRunDecisions, countRunNotifications, countRunProposals, createAgentDecision, createNotification, createProposal, OpsConflictError } from "./hub-actions.js";
import { projectGaps, projectOverview, projectsOverview, type ProjectOverview } from "./overview.js";
import { RUN_TOKEN_HEADER, runOfToken } from "./run-token.js";
import { ANSWER_BODY_MAX } from "./runner.js";
import { getAgent, getRevision, listAgents, listReports } from "./store.js";
import { NOTIFY_SEVERITIES, type AgentConfig, type AgentRunRecord, type NotifySeverity } from "./types.js";
import { object, permissionsOf, requiredText, stringList } from "./validation.js";

export const MAX_RUN_DECISIONS = 5;
export const MAX_RUN_NOTIFICATIONS = 3;
export const MAX_RUN_PROPOSALS = 3;
export const MAX_AGENT_NOTIFICATIONS_PER_DAY = 10;
const ROLE_MAX = 300;
const TITLE_MAX = 120;
const NOTIFY_BODY_MAX = 2000;
const QUESTION_MAX = 1000;
const PROMPT_MAX = 20_000;
const OPTIONS_MAX = 10;
const REPORTS_MAX = 5;
const SNAPSHOTS_DEFAULT = 3;
const SNAPSHOTS_MAX = 20;

interface Caller {
  run: AgentRunRecord;
  config: AgentConfig;
  visible: Set<string>;
}

class AgentApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const callers = new WeakMap<Request, Caller>();

function authenticate(req: Request, res: Response, next: NextFunction): void {
  const run = runOfToken(req.header(RUN_TOKEN_HEADER));
  const revision = run ? getRevision(run.agentId, run.revision) : null;
  const current = run ? getAgent(run.agentId) : null;
  if (!run || !revision || !current) {
    res.status(401).json({ error: "a valid operations run token is required" });
    return;
  }
  const permissions = permissionsOf(current.config);
  const level = run.trigger === "request" ? "read" : permissions.level;
  const config: AgentConfig = { ...revision.config, permissions: { level, consults: [...permissions.consults] } };
  callers.set(req, { run, config, visible: new Set([run.agentId, ...permissions.consults]) });
  next();
}

const callerOf = (req: Request): Caller => callers.get(req) as Caller;

const statusOf = (err: unknown): number => {
  if (err instanceof AgentApiError || err instanceof CollabRefused || err instanceof OpsConflictError) return err.status;
  if (err instanceof BadRequestError) return 400;
  if (err instanceof NotFoundError) return 404;
  return 500;
};

const handle =
  (action: (req: Request, res: Response, caller: Caller) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res, callerOf(req));
    } catch (err) {
      res.status(statusOf(err)).json({ error: err instanceof Error ? err.message : "request failed" });
    }
  };

const forbid = (message: string): never => {
  throw new AgentApiError(403, message);
};

const queryText = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

function queryLimit(value: unknown, fallback: number, max: number): number {
  const text = queryText(value);
  if (text === null) return fallback;
  const parsed = Number(text);
  if (!Number.isInteger(parsed) || parsed < 1) throw new BadRequestError(`limit must be an integer between 1 and ${max}`);
  return Math.min(parsed, max);
}

function requireActions(caller: Caller): void {
  if (caller.run.trigger === "request") forbid("a run that answers another agent may only read Hub data");
  if (permissionsOf(caller.config).level !== "hub-actions") forbid("this agent may only read Hub data; Hub actions need the hub-actions permission level");
}

function requireProject(caller: Caller, projectId: string): void {
  if (!caller.config.projects.includes(projectId)) forbid(`project "${projectId}" is not one of this agent's projects`);
}

function scopeOverview<T extends ProjectOverview>(overview: T, caller: Caller): T {
  const sources = new Set(caller.config.sources);
  return {
    ...overview,
    sources: overview.sources.filter((source) => sources.has(source.id)),
    metrics: overview.metrics.filter((metric) => sources.has(metric.sourceId)),
    shared: overview.shared.filter((group) => sources.has(group.sourceId)),
    latestReports: overview.latestReports.filter((report) => caller.visible.has(report.agentId)),
  };
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n[truncated]` : text);

function cap(count: number, max: number, what: string): void {
  if (count >= max) throw new AgentApiError(429, `this run already created ${max} ${what}`);
}

function startOfLocalDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

function readRouter(router: Router): void {
  router.get(
    "/projects",
    handle((_req, res, caller) => {
      const own = new Set(caller.config.projects);
      res.json(projectsOverview().filter((overview) => own.has(overview.project.id)).map((overview) => scopeOverview(overview, caller)));
    }),
  );

  router.get(
    "/unmatched",
    handle((_req, res, caller) => {
      const sources = new Set(caller.config.sources);
      res.json(projectGaps().unmatched.filter((entry) => sources.has(entry.sourceId)));
    }),
  );

  router.get(
    "/projects/:id/overview",
    handle((req, res, caller) => {
      const id = String(req.params.id);
      requireProject(caller, id);
      const detail = scopeOverview(projectOverview(id), caller);
      const sources = new Set(caller.config.sources);
      res.json({ ...detail, snapshots: detail.snapshots.filter((snapshot) => sources.has(snapshot.sourceId)) });
    }),
  );

  router.get(
    "/agents",
    handle((_req, res, caller) => {
      const consults = new Set(permissionsOf(caller.config).consults);
      res.json(
        listAgents().map((agent) => {
          const self = agent.id === caller.run.agentId;
          const consultable = consults.has(agent.id);
          if (!self && !consultable) return { id: agent.id, name: agent.name, self, consultable };
          return { id: agent.id, name: agent.name, state: agent.state, role: clip(agent.config.objective, ROLE_MAX), projects: agent.config.projects, self, consultable };
        }),
      );
    }),
  );

  router.get(
    "/reports/latest",
    handle((req, res, caller) => {
      const agentId = queryText(req.query.agentId);
      const projectId = queryText(req.query.projectId);
      if (agentId !== null && !caller.visible.has(agentId)) forbid(`reports of agent "${agentId}" are not visible to this agent`);
      if (projectId !== null) requireProject(caller, projectId);
      const limit = queryLimit(req.query.limit, 1, REPORTS_MAX);
      const agents = (agentId !== null ? [agentId] : [...caller.visible]).filter((id) => projectId === null || (getAgent(id)?.config.projects.includes(projectId) ?? false));
      const reports = agents
        .flatMap((id) => listReports({ agentId: id, limit }))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit)
        .map((report) => ({ id: report.id, agentId: report.agentId, title: report.title, createdAt: report.createdAt, periodFrom: report.periodFrom, periodTo: report.periodTo, body: clip(report.body, ANSWER_BODY_MAX), structured: report.structured }));
      res.json(reports);
    }),
  );

  router.get(
    "/snapshots",
    handle((req, res, caller) => {
      const sourceId = queryText(req.query.sourceId);
      const metric = queryText(req.query.metric);
      if (sourceId !== null && !caller.config.sources.includes(sourceId)) forbid(`source "${sourceId}" is not one of this agent's sources`);
      const limit = queryLimit(req.query.limit, SNAPSHOTS_DEFAULT, SNAPSHOTS_MAX);
      const ids = sourceId !== null ? [sourceId] : caller.config.sources;
      res.json(
        ids.flatMap((id) =>
          listSnapshots({ sourceId: id, limit }).map((snapshot) => ({
            sourceId: snapshot.sourceId,
            snapshotId: snapshot.id,
            collectedAt: snapshot.collectedAt,
            periodFrom: snapshot.periodFrom,
            periodTo: snapshot.periodTo,
            series: metric === null ? snapshot.series : snapshot.series.filter((series) => series.metric === metric),
            notes: snapshot.notes,
          })),
        ),
      );
    }),
  );

  router.get(
    "/decisions",
    handle((req, res, caller) => {
      const status = queryText(req.query.status);
      const projects = new Set(caller.config.projects);
      res.json(
        listDecisions({ status: status === null ? null : parseDecisionStatus(status) }).filter(
          (decision) => caller.visible.has(decision.agentId) || decision.projects.some((project) => projects.has(project)),
        ),
      );
    }),
  );
}

const bodyOf = (req: Request): Record<string, unknown> => object(req.body ?? {}, "body");

function optionalProject(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") throw new BadRequestError("projectId must be a non-empty string");
  return value;
}

function nullableField(value: unknown, path: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  return requiredText(value, path, max).trim();
}

function parseSeverity(value: unknown): NotifySeverity {
  if (value === undefined) return "info";
  const severity = NOTIFY_SEVERITIES.find((item) => item === value);
  if (!severity) throw new BadRequestError(`severity must be one of: ${NOTIFY_SEVERITIES.join(", ")}`);
  return severity;
}

function actionRouter(router: Router): void {
  router.post(
    "/ask",
    handle((req, res, caller) => {
      const body = bodyOf(req);
      const projectId = optionalProject(body.projectId);
      if (projectId !== null) requireProject(caller, projectId);
      const result = requestHelp(caller.run, caller.config, {
        agentId: requiredText(body.agentId, "agentId", 200).trim(),
        question: requiredText(body.question, "question", QUESTION_MAX).trim(),
        projectId,
      });
      res.status(202).json(result);
    }),
  );

  router.post(
    "/decisions",
    handle((req, res, caller) => {
      requireActions(caller);
      const body = bodyOf(req);
      const question = requiredText(body.question, "question", QUESTION_MAX).trim();
      const options = stringList(body.options, "options");
      if (options.length > OPTIONS_MAX) throw new BadRequestError(`options must have at most ${OPTIONS_MAX} items`);
      const projects = [...new Set(stringList(body.projects, "projects"))];
      for (const project of projects) requireProject(caller, project);
      cap(countRunDecisions(caller.run.id), MAX_RUN_DECISIONS, "decisions");
      const decision = createAgentDecision({
        agentId: caller.run.agentId,
        runId: caller.run.id,
        question,
        options,
        projects,
        owner: nullableField(body.owner, "owner", TITLE_MAX),
        due: nullableField(body.due, "due", TITLE_MAX),
      });
      if (!decision) throw new BadRequestError("question must contain letters or digits");
      recordRunMessage(caller.run, "decision-request", question, { decisionId: decision.id });
      res.status(201).json(decision);
    }),
  );

  router.post(
    "/notify",
    handle((req, res, caller) => {
      requireActions(caller);
      const body = bodyOf(req);
      const title = requiredText(body.title, "title", TITLE_MAX).trim();
      const text = requiredText(body.body, "body", NOTIFY_BODY_MAX).trim();
      const severity = parseSeverity(body.severity);
      cap(countRunNotifications(caller.run.id), MAX_RUN_NOTIFICATIONS, "notifications");
      const now = Date.now();
      if (countAgentNotificationsSince(caller.run.agentId, startOfLocalDay(now)) >= MAX_AGENT_NOTIFICATIONS_PER_DAY) {
        throw new AgentApiError(429, `this agent already sent ${MAX_AGENT_NOTIFICATIONS_PER_DAY} notifications today`);
      }
      const { record } = createNotification({ agentId: caller.run.agentId, runId: caller.run.id, title, body: text, severity });
      recordRunMessage(caller.run, "notify", `${title}\n\n${text}`, { notificationId: record.id });
      res.status(201).json(record);
    }),
  );

  router.post(
    "/investigations",
    handle((req, res, caller) => {
      requireActions(caller);
      const body = bodyOf(req);
      const result = openInvestigation(caller.run, caller.config, {
        question: requiredText(body.question, "question", QUESTION_MAX).trim(),
        agents: stringList(body.agents, "agents"),
      });
      res.status(202).json(result);
    }),
  );

  router.post(
    "/proposals",
    handle((req, res, caller) => {
      requireActions(caller);
      const body = bodyOf(req);
      const workspaceName = requiredText(body.workspace, "workspace", 200).trim();
      const workspace = findWorkspace(getSettings().workspacesRoot, workspaceName);
      if (!workspace) throw new BadRequestError(`workspace "${workspaceName}" not found`);
      const repoName = nullableField(body.repo, "repo", 200);
      const repo = repoName === null ? null : findRepo(workspace, repoName);
      if (repoName !== null && !repo) throw new BadRequestError(`repo "${repoName}" is not in workspace "${workspace.name}"`);
      const title = requiredText(body.title, "title", TITLE_MAX).trim();
      const prompt = requiredText(body.prompt, "prompt", PROMPT_MAX);
      cap(countRunProposals(caller.run.id), MAX_RUN_PROPOSALS, "proposals");
      res.status(201).json(createProposal({ agentId: caller.run.agentId, runId: caller.run.id, workspace: workspace.name, repo: repo?.name ?? null, title, prompt }));
    }),
  );
}

export function agentApiRouter(): Router {
  const router = Router();
  router.use(authenticate);
  readRouter(router);
  actionRouter(router);
  router.use((_req, res) => void res.status(404).json({ error: "unknown agent api endpoint" }));
  return router;
}
