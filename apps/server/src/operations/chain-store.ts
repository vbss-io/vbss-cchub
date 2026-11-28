import { randomUUID } from "node:crypto";
import { db } from "../db.js";
import { NotFoundError } from "../delegation-launch.js";
import { DEFAULT_CHAIN_FAILURE_MODE } from "./chain-validation.js";
import type { ChainConfig, ChainRecord, ChainRunRecord, ChainRunStatus, ChainRunTrigger, ChainState, ChainStep } from "./types.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_chains (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    config     TEXT NOT NULL,
    state      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ops_chain_runs (
    id             TEXT PRIMARY KEY,
    chain_id       TEXT NOT NULL,
    trigger        TEXT NOT NULL,
    status         TEXT NOT NULL,
    stage          INTEGER NOT NULL,
    steps          TEXT NOT NULL,
    started_at     INTEGER NOT NULL,
    finished_at    INTEGER,
    routine_run_id TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ops_chain_runs_chain ON ops_chain_runs(chain_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_ops_chain_runs_status ON ops_chain_runs(status);
`);

const RUN_LIMIT_DEFAULT = 20;
const RUN_LIMIT_MAX = 100;

interface ChainRow {
  id: string;
  name: string;
  config: string;
  state: ChainState;
  created_at: number;
  updated_at: number;
}

interface ChainRunRow {
  id: string;
  chain_id: string;
  trigger: ChainRunTrigger;
  status: ChainRunStatus;
  stage: number;
  steps: string;
  started_at: number;
  finished_at: number | null;
  routine_run_id: string | null;
}

const toChain = (row: ChainRow): ChainRecord => {
  const config = JSON.parse(row.config) as ChainConfig;
  return {
    id: row.id,
    name: row.name,
    config: { ...config, onFailure: config.onFailure ?? DEFAULT_CHAIN_FAILURE_MODE },
    state: row.state,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const toChainRun = (row: ChainRunRow): ChainRunRecord => ({
  id: row.id,
  chainId: row.chain_id,
  trigger: row.trigger,
  status: row.status,
  stage: row.stage,
  steps: JSON.parse(row.steps) as ChainStep[],
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

const chainColumns = `id, name, config, state, created_at, updated_at`;
const runColumns = `id, chain_id, trigger, status, stage, steps, started_at, finished_at, routine_run_id`;

export function listChains(options: { includeArchived?: boolean } = {}): ChainRecord[] {
  const where = options.includeArchived ? "" : "WHERE state != 'archived'";
  return (db.prepare(`SELECT ${chainColumns} FROM ops_chains ${where} ORDER BY name COLLATE NOCASE, id`).all() as ChainRow[]).map(toChain);
}

export function getChain(id: string): ChainRecord | null {
  const row = db.prepare(`SELECT ${chainColumns} FROM ops_chains WHERE id = ?`).get(id) as ChainRow | undefined;
  return row ? toChain(row) : null;
}

export function createChain(name: string, config: ChainConfig, id: string = randomUUID(), state: ChainState = "paused"): ChainRecord {
  const now = Date.now();
  db.prepare(`INSERT INTO ops_chains (${chainColumns}) VALUES (?, ?, ?, ?, ?, ?)`).run(id, name, JSON.stringify(config), state, now, now);
  return getChain(id) as ChainRecord;
}

export interface ChainUpdate {
  name?: string;
  config?: ChainConfig;
  state?: ChainState;
}

export function updateChain(id: string, patch: ChainUpdate): ChainRecord {
  const current = getChain(id);
  if (!current) throw new NotFoundError("chain not found");
  db.prepare(`UPDATE ops_chains SET name = ?, config = ?, state = ?, updated_at = ? WHERE id = ?`).run(
    patch.name ?? current.name,
    JSON.stringify(patch.config ?? current.config),
    patch.state ?? current.state,
    Date.now(),
    id,
  );
  return getChain(id) as ChainRecord;
}

export interface NewChainRun {
  chainId: string;
  trigger: ChainRunTrigger;
  steps: ChainStep[];
  routineRunId?: string | null;
  startedAt?: number;
}

export function createChainRun(input: NewChainRun, id: string = randomUUID()): ChainRunRecord {
  db.prepare(`INSERT INTO ops_chain_runs (${runColumns}) VALUES (?, ?, ?, 'running', 0, ?, ?, NULL, ?)`).run(
    id,
    input.chainId,
    input.trigger,
    JSON.stringify(input.steps),
    input.startedAt ?? Date.now(),
    input.routineRunId ?? null,
  );
  return getChainRun(id) as ChainRunRecord;
}

export function getChainRun(id: string): ChainRunRecord | null {
  const row = db.prepare(`SELECT ${runColumns} FROM ops_chain_runs WHERE id = ?`).get(id) as ChainRunRow | undefined;
  return row ? toChainRun(row) : null;
}

export function routineRunIdOfChainRun(id: string): string | null {
  const row = db.prepare(`SELECT routine_run_id FROM ops_chain_runs WHERE id = ?`).get(id) as { routine_run_id: string | null } | undefined;
  return row?.routine_run_id ?? null;
}

export interface ChainRunPatch {
  status?: ChainRunStatus;
  stage?: number;
  steps?: ChainStep[];
  finishedAt?: number | null;
}

export function updateChainRun(id: string, patch: ChainRunPatch): ChainRunRecord {
  const current = getChainRun(id);
  if (!current) throw new NotFoundError("chain run not found");
  const next = { ...current, ...patch };
  db.prepare(`UPDATE ops_chain_runs SET status = ?, stage = ?, steps = ?, finished_at = ? WHERE id = ?`).run(next.status, next.stage, JSON.stringify(next.steps), next.finishedAt, id);
  return getChainRun(id) as ChainRunRecord;
}

export function listChainRuns(chainId: string, limit: number = RUN_LIMIT_DEFAULT): ChainRunRecord[] {
  const bounded = Math.min(Math.max(Math.trunc(limit) || RUN_LIMIT_DEFAULT, 1), RUN_LIMIT_MAX);
  return (db.prepare(`SELECT ${runColumns} FROM ops_chain_runs WHERE chain_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?`).all(chainId, bounded) as ChainRunRow[]).map(toChainRun);
}

export function listRunningChainRuns(): ChainRunRecord[] {
  return (db.prepare(`SELECT ${runColumns} FROM ops_chain_runs WHERE status = 'running' ORDER BY started_at, rowid`).all() as ChainRunRow[]).map(toChainRun);
}

export function activeChainRun(chainId: string): ChainRunRecord | null {
  const row = db.prepare(`SELECT ${runColumns} FROM ops_chain_runs WHERE chain_id = ? AND status = 'running' ORDER BY started_at DESC, rowid DESC LIMIT 1`).get(chainId) as ChainRunRow | undefined;
  return row ? toChainRun(row) : null;
}
