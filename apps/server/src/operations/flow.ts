import { Router, type Request, type RequestHandler, type Response } from "express";
import { db } from "../db.js";
import { sendError } from "../route-helpers.js";
import type { RoutineSchedule } from "../routine-schedule.js";
import { getRoutineByAgent, getRoutineByChain } from "../routine-store.js";
import { countActiveNotes } from "./agent-memory.js";
import { activeChainRun, listChains } from "./chain-store.js";
import { chainRunView } from "./chain-runner.js";
import "./collab-store.js";
import { countFollowUpsDue, revertSnoozed } from "./decision-store.js";
import "./deferred-store.js";
import "./hub-actions.js";
import "./pin-state-store.js";
import { listActiveAgentRuns, listAgentRuns, listAgents, listSources } from "./store.js";
import type { AgentRecord, ChainRunRecord } from "./types.js";
import { memoryOf, permissionsOf } from "./validation.js";

export interface FlowAgent {
  id: string;
  name: string;
  area: string | null;
  state: string;
  level: "read" | "hub-actions";
  consults: string[];
  sources: string[];
  projects: string[];
  schedule: RoutineSchedule | null;
  nextRunAt: number | null;
  running: { runId: string; status: "waiting" | "analyzing"; trigger: string; startedAt: number } | null;
  lastRun: { status: string; finishedAt: number | null; trigger: string } | null;
  memoryNotes: number;
  onBreach: boolean;
}

export interface FlowChain {
  id: string;
  name: string;
  state: string;
  stages: { agents: string[] }[];
  schedule: RoutineSchedule | null;
  nextRunAt: number | null;
  activeRun: ChainRunRecord | null;
}

export interface FlowConversation {
  from: string;
  to: string;
  kind: "asking" | "answering" | "deferred";
  since: number;
}

export interface OpsFlow {
  agents: FlowAgent[];
  sources: { id: string; name: string; kind: string; mode: string; state: string }[];
  chains: FlowChain[];
  conversations: FlowConversation[];
  attention: { openDecisions: number; criticalAlerts: number; pendingProposals: number; followUpsDue: number; breaches: { warning: number; critical: number } };
}

const RECENT_RUNS = 10;

function flowAgent(agent: AgentRecord, visible: ReadonlySet<string>, sources: ReadonlySet<string>, now: number): FlowAgent {
  const permissions = permissionsOf(agent.config);
  const routine = getRoutineByAgent(agent.id);
  const active = listActiveAgentRuns(agent.id)[0];
  const last = listAgentRuns(agent.id, { limit: RECENT_RUNS }).find((run) => run.status !== "waiting" && run.status !== "analyzing");
  return {
    id: agent.id,
    name: agent.name,
    area: agent.config.area ?? null,
    state: agent.state,
    level: permissions.level,
    consults: permissions.consults.filter((id) => visible.has(id)),
    sources: agent.config.sources.filter((id) => sources.has(id)),
    projects: agent.config.projects,
    schedule: agent.config.schedule,
    nextRunAt: routine && routine.enabled ? routine.nextFireAt : null,
    running: active ? { runId: active.id, status: active.status === "waiting" ? "waiting" : "analyzing", trigger: active.trigger, startedAt: active.startedAt } : null,
    lastRun: last ? { status: last.status, finishedAt: last.finishedAt, trigger: last.trigger } : null,
    memoryNotes: countActiveNotes(agent.id, memoryOf(agent.config), now),
    onBreach: agent.config.triggers?.onBreach === true,
  };
}

function conversations(visible: ReadonlySet<string>): FlowConversation[] {
  const live = db
    .prepare(`SELECT from_agent, to_agent, status, created_at FROM ops_messages WHERE kind = 'request' AND status IN ('pending', 'queued', 'running') AND from_agent IS NOT NULL AND to_agent IS NOT NULL ORDER BY created_at, rowid`)
    .all() as { from_agent: string; to_agent: string; status: string; created_at: number }[];
  const deferred = db
    .prepare(`SELECT asker_agent_id, target_agent_id, created_at FROM ops_deferred_questions WHERE status = 'pending' ORDER BY created_at, rowid`)
    .all() as { asker_agent_id: string; target_agent_id: string; created_at: number }[];
  return [
    ...live.map((row): FlowConversation => ({ from: row.from_agent, to: row.to_agent, kind: row.status === "running" ? "answering" : "asking", since: row.created_at })),
    ...deferred.map((row): FlowConversation => ({ from: row.asker_agent_id, to: row.target_agent_id, kind: "deferred", since: row.created_at })),
  ].filter((item) => visible.has(item.from) && visible.has(item.to));
}

const countOf = (sql: string): number => (db.prepare(sql).get() as { total: number }).total;

export function buildFlow(now: number = Date.now()): OpsFlow {
  revertSnoozed(now);
  const agents = listAgents();
  const sources = listSources();
  const visible = new Set(agents.map((agent) => agent.id));
  const sourceIds = new Set(sources.map((source) => source.id));
  return {
    agents: agents.map((agent) => flowAgent(agent, visible, sourceIds, now)),
    sources: sources.map((source) => ({ id: source.id, name: source.name, kind: source.kind, mode: source.mode, state: source.state })),
    chains: listChains().map((chain): FlowChain => {
      const routine = getRoutineByChain(chain.id);
      const active = activeChainRun(chain.id);
      return {
        id: chain.id,
        name: chain.name,
        state: chain.state,
        stages: chain.config.stages,
        schedule: chain.config.schedule,
        nextRunAt: routine && routine.enabled ? routine.nextFireAt : null,
        activeRun: active ? chainRunView(active) : null,
      };
    }),
    conversations: conversations(visible),
    attention: {
      openDecisions: countOf(`SELECT COUNT(*) AS total FROM ops_decisions WHERE status = 'open'`),
      criticalAlerts: countOf(`SELECT COUNT(*) AS total FROM ops_notifications WHERE severity = 'critical' AND read_at IS NULL`),
      pendingProposals: countOf(`SELECT COUNT(*) AS total FROM ops_proposals WHERE status = 'pending'`),
      followUpsDue: countFollowUpsDue(now),
      breaches: {
        warning: countOf(`SELECT COUNT(*) AS total FROM ops_pin_states WHERE state = 'warning'`),
        critical: countOf(`SELECT COUNT(*) AS total FROM ops_pin_states WHERE state = 'critical'`),
      },
    },
  };
}

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };

export function flowRouter(): Router {
  const router = Router();
  router.get("/flow", handle((_req, res) => void res.json(buildFlow())));
  return router;
}
