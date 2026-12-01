import { randomUUID } from "node:crypto";
import { db } from "../db.js";
import { NotFoundError } from "../delegation-launch.js";
import type { Layout } from "./dashboard-layout.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_dashboard_versions (
    id       TEXT PRIMARY KEY,
    layout   TEXT,
    saved_at INTEGER NOT NULL,
    note     TEXT
  );
  CREATE TABLE IF NOT EXISTS ops_dashboard_proposals (
    id         TEXT PRIMARY KEY,
    layout     TEXT NOT NULL,
    note       TEXT,
    agent_id   TEXT,
    run_id     TEXT,
    warnings   TEXT,
    created_at INTEGER NOT NULL,
    status     TEXT NOT NULL,
    decided_at INTEGER
  );
`);

export const VERSIONS_KEPT = 10;
export const PROPOSALS_PENDING_MAX = 5;
const NOTE_MAX = 200;

export interface DashboardVersion {
  id: string;
  savedAt: number;
  note: string | null;
  custom: boolean;
}

export interface StoredLayout {
  layout: Layout | null;
  updatedAt: number | null;
  versionId: string | null;
}

export type ProposalStatus = "pending" | "applied" | "discarded";

export interface DashboardProposal {
  id: string;
  layout: Layout;
  note: string | null;
  agentId: string | null;
  runId: string | null;
  warnings: { path: string; reason: string }[];
  createdAt: number;
  status: ProposalStatus;
  decidedAt: number | null;
}

interface VersionRow {
  id: string;
  layout: string | null;
  saved_at: number;
  note: string | null;
}

interface ProposalRow {
  id: string;
  layout: string;
  note: string | null;
  agent_id: string | null;
  run_id: string | null;
  warnings: string | null;
  created_at: number;
  status: ProposalStatus;
  decided_at: number | null;
}

const cutNote = (note: string | null | undefined): string | null => (note === null || note === undefined || note.trim() === "" ? null : note.trim().slice(0, NOTE_MAX));

export function currentLayout(): StoredLayout {
  const row = db.prepare(`SELECT id, layout, saved_at, note FROM ops_dashboard_versions ORDER BY saved_at DESC, rowid DESC LIMIT 1`).get() as VersionRow | undefined;
  if (row === undefined || row.layout === null) return { layout: null, updatedAt: row?.saved_at ?? null, versionId: row?.id ?? null };
  return { layout: JSON.parse(row.layout) as Layout, updatedAt: row.saved_at, versionId: row.id };
}

export function listVersions(): DashboardVersion[] {
  const rows = db.prepare(`SELECT id, layout, saved_at, note FROM ops_dashboard_versions ORDER BY saved_at DESC, rowid DESC LIMIT ?`).all(VERSIONS_KEPT) as VersionRow[];
  return rows.map((row) => ({ id: row.id, savedAt: row.saved_at, note: row.note, custom: row.layout !== null }));
}

function prune(): void {
  db.prepare(`DELETE FROM ops_dashboard_versions WHERE id NOT IN (SELECT id FROM ops_dashboard_versions ORDER BY saved_at DESC, rowid DESC LIMIT ?)`).run(VERSIONS_KEPT);
}

function insertVersion(layout: Layout | null, note: string | null, now: number): string {
  const id = randomUUID();
  db.prepare(`INSERT INTO ops_dashboard_versions (id, layout, saved_at, note) VALUES (?, ?, ?, ?)`).run(id, layout === null ? null : JSON.stringify(layout), now, cutNote(note));
  prune();
  return id;
}

export const saveLayout = (layout: Layout, note: string | null = null, now: number = Date.now()): string => insertVersion(layout, note, now);

export const resetLayout = (now: number = Date.now()): string => insertVersion(null, "Back to the default", now);

export function revertLayout(versionId: string, now: number = Date.now()): string {
  const row = db.prepare(`SELECT id, layout, saved_at, note FROM ops_dashboard_versions WHERE id = ?`).get(versionId) as VersionRow | undefined;
  if (row === undefined) throw new NotFoundError("version not found");
  return insertVersion(row.layout === null ? null : (JSON.parse(row.layout) as Layout), `Reverted to the version of ${new Date(row.saved_at).toISOString().slice(0, 16).replace("T", " ")}`, now);
}

const toProposal = (row: ProposalRow): DashboardProposal => ({
  id: row.id,
  layout: JSON.parse(row.layout) as Layout,
  note: row.note,
  agentId: row.agent_id,
  runId: row.run_id,
  warnings: row.warnings === null ? [] : (JSON.parse(row.warnings) as { path: string; reason: string }[]),
  createdAt: row.created_at,
  status: row.status,
  decidedAt: row.decided_at,
});

const proposalColumns = `id, layout, note, agent_id, run_id, warnings, created_at, status, decided_at`;

export function createProposal(input: { layout: Layout; note?: string | null; agentId?: string | null; runId?: string | null; warnings?: { path: string; reason: string }[] }, now: number = Date.now()): DashboardProposal {
  const id = randomUUID();
  db.prepare(`INSERT INTO ops_dashboard_proposals (${proposalColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL)`).run(
    id,
    JSON.stringify(input.layout),
    cutNote(input.note),
    input.agentId ?? null,
    input.runId ?? null,
    JSON.stringify(input.warnings ?? []),
    now,
  );
  db.prepare(`UPDATE ops_dashboard_proposals SET status = 'discarded', decided_at = ? WHERE status = 'pending' AND id NOT IN (SELECT id FROM ops_dashboard_proposals WHERE status = 'pending' ORDER BY created_at DESC, rowid DESC LIMIT ?)`).run(now, PROPOSALS_PENDING_MAX);
  return getProposal(id) as DashboardProposal;
}

export function getProposal(id: string): DashboardProposal | null {
  const row = db.prepare(`SELECT ${proposalColumns} FROM ops_dashboard_proposals WHERE id = ?`).get(id) as ProposalRow | undefined;
  return row === undefined ? null : toProposal(row);
}

export function pendingProposals(): DashboardProposal[] {
  return (db.prepare(`SELECT ${proposalColumns} FROM ops_dashboard_proposals WHERE status = 'pending' ORDER BY created_at DESC, rowid DESC`).all() as ProposalRow[]).map(toProposal);
}

function decide(id: string, status: ProposalStatus, now: number): DashboardProposal {
  const proposal = getProposal(id);
  if (proposal === null) throw new NotFoundError("proposal not found");
  if (proposal.status !== "pending") return proposal;
  db.prepare(`UPDATE ops_dashboard_proposals SET status = ?, decided_at = ? WHERE id = ?`).run(status, now, id);
  return getProposal(id) as DashboardProposal;
}

export function applyProposal(id: string, agentName: string | null = null, now: number = Date.now()): { proposal: DashboardProposal; versionId: string | null } {
  const found = getProposal(id);
  if (found === null) throw new NotFoundError("proposal not found");
  if (found.status !== "pending") return { proposal: found, versionId: null };
  const versionId = saveLayout(found.layout, found.note ?? `Proposed${agentName === null ? "" : ` by ${agentName}`}`, now);
  return { proposal: decide(id, "applied", now), versionId };
}

export const discardProposal = (id: string, now: number = Date.now()): DashboardProposal => decide(id, "discarded", now);

export const countRunProposals = (runId: string): number => (db.prepare(`SELECT COUNT(*) AS total FROM ops_dashboard_proposals WHERE run_id = ?`).get(runId) as { total: number }).total;
