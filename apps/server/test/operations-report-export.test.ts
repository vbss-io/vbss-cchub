import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, OpsReportPayload } from "../src/operations/types.js";

const SECRET = "report-export-secret-value-1234";
process.env.REPORT_EXPORT_TEST_TOKEN = SECRET;

const box = s1Sandbox("cch-ops-report-export-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const secrets = await import("../src/secrets.js");
const store = await import("../src/operations/store.js");
const profile = await import("../src/operations/profile.js");
const runner = await import("../src/operations/runner.js");
const exporter = await import("../src/operations/report-export.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const BASE = "/ops";

type Json = Record<string, unknown>;
const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; text: string; json: Json }> => {
  const res = await s1Request(web.base, method, path, body);
  return { status: res.status, text: res.text, json: res.json as Json };
};
let web: S1Listening;
let counter = 0;

const freshDir = (name: string): string => join(box.tmp, `${name}-${(counter += 1)}`);

const config = (projects: string[] = []): AgentConfig => ({
  objective: "Watch",
  expectedOutcomes: [],
  projects,
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
});

const payload = (extra: Partial<OpsReportPayload> = {}): OpsReportPayload => ({
  title: "Weekly costs",
  period: { from: "2026-11-01", to: "2026-11-30" },
  summary: "Costs went up.\nMostly storage.",
  facts: [],
  gaps: [],
  hypotheses: [],
  recommendations: [],
  decisions: [],
  sourcesUsed: [],
  ...extra,
});

const at = (year: number, month: number, day: number, hour: number, minute: number): number => new Date(year, month - 1, day, hour, minute).getTime();

function report(agentId: string, title: string, created: number, extra: Partial<Parameters<typeof store.createReport>[0]> = {}) {
  const record = store.createReport({ agentId, title, body: "The body.", ...extra });
  db.prepare(`UPDATE ops_reports SET created_at = ? WHERE id = ?`).run(created, record.id);
  return store.getReport(record.id) as NonNullable<ReturnType<typeof store.getReport>>;
}

const tag = (id: string): string => id.slice(0, 8);

const filesIn = (dir: string): string[] => readdirSync(dir).sort();

before(async () => {
  secrets.resetSecretCache();
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use(BASE, operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  launch.abortActiveRuns("test over");
  if (db.open) db.close();
  delete process.env.REPORT_EXPORT_TEST_TOKEN;
  secrets.resetSecretCache();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports;`);
  exporter.setReportDir(null);
});

describe("parseReportDir", () => {
  it("clears with null or an empty text and resolves an absolute folder", () => {
    assert.equal(exporter.parseReportDir(null), null);
    assert.equal(exporter.parseReportDir("   "), null);
    const dir = freshDir("abs");
    assert.equal(exporter.parseReportDir(`  ${dir}  `), resolve(dir));
  });

  it("refuses relative, network, stream, oversized and non-text values", () => {
    assert.throws(() => exporter.parseReportDir("fontes/report"), /reportDir must be an absolute path/);
    assert.throws(() => exporter.parseReportDir("\\\\server\\share\\reports"), /reportDir: network \(UNC\)/);
    assert.throws(() => exporter.parseReportDir("C:\\vault\\reports:stream"), /reportDir: a ":" is only allowed/);
    assert.throws(() => exporter.parseReportDir(`/${"a".repeat(600)}`), /at most 500 characters/);
    assert.throws(() => exporter.parseReportDir(3), /at most 500 characters, or null/);
    assert.throws(() => exporter.parseReportDir("/vault\0/x"), /at most 500 characters/);
  });
});

describe("report file names", () => {
  it("uses the agent folder, the local date and time, the title and the id tag", () => {
    const agent = store.createAgent("Chefe de gabinete", config(), "chefe");
    const created = at(2026, 12, 5, 9, 7);
    const record = report(agent.id, "Rodada diária 05/12: sem urgência", created);
    assert.deepEqual(exporter.reportRelativePath(record, agent.name), { folder: "chefe-de-gabinete", file: `2026-12-05-0907-rodada-diaria-05-12-sem-urgencia-${tag(record.id)}.md` });
  });

  it("falls back when the title or the agent name has nothing to keep", () => {
    store.createAgent("Watcher", config(), "w1");
    const record = report("w1", "!!!", at(2026, 1, 2, 3, 4));
    assert.deepEqual(exporter.reportRelativePath(record, "***"), { folder: "agent", file: `2026-01-02-0304-${tag(record.id)}.md` });
    assert.equal(exporter.reportRelativePath(record, null).folder, "w1");
  });
});

describe("renderReportMarkdown", () => {
  it("writes frontmatter, the summary, the body and every structured section with names instead of ids", () => {
    const project = store.createProject("Imaginaria");
    const source = store.createSource({ name: "Azure costs", kind: "path", projects: [], mode: "investigation", config: { kind: "path", path: box.tmp } as never });
    const agent = store.createAgent("Custos", config([project.id, "gone-project"]), "custos");
    const parent = report(agent.id, "Earlier", at(2026, 11, 30, 8, 0));
    const record = report(agent.id, "Weekly costs", at(2026, 12, 1, 10, 30), {
      runId: "run-1",
      periodFrom: "2026-11-01",
      periodTo: "2026-11-30",
      audience: "vitor",
      parentReportId: parent.id,
      body: `Body with a leaked ${SECRET} value.`,
      structured: payload({
        facts: [
          { text: "Storage doubled", source: source.id, period: "november" },
          { text: "No period", source: "unknown-source", period: null },
        ],
        gaps: ["Vercel has no data"],
        hypotheses: [{ text: "Backups grew", confidence: "medium" }],
        recommendations: ["Prune old backups"],
        decisions: [
          { question: "Move backups?", options: ["Yes", "No"], owner: "vitor", due: "2026-12-10" },
          { question: "Silent one", options: [], owner: null, due: null },
        ],
        sourcesUsed: [
          { sourceId: source.id, freshness: "snapshot 01/12" },
          { sourceId: "raw-id", freshness: null },
        ],
      }),
    });
    const text = exporter.renderReportMarkdown(record);
    const parentPath = exporter.reportRelativePath(parent, agent.name);
    const expected = [
      "---",
      "type: fonte",
      "created: 2026-12-01",
      "tags: [fonte, report]",
      'agent: "Custos"',
      `report: ${record.id}`,
      "run: run-1",
      `at: ${new Date(record.createdAt).toISOString()}`,
      'period: "2026-11-01 to 2026-11-30"',
      'projects: ["Imaginaria", "gone-project"]',
      'audience: "vitor"',
      `parent: "[[custos/${parentPath.file.slice(0, -3)}]]"`,
      "---",
      "",
      "# Weekly costs",
      "",
      "> Costs went up. Mostly storage.",
      "",
      "Body with a leaked [redacted] value.",
      "",
      "## Facts",
      "",
      "- Storage doubled (source: Azure costs, november)",
      "- No period (source: unknown-source)",
      "",
      "## Gaps",
      "",
      "- Vercel has no data",
      "",
      "## Hypotheses",
      "",
      "- Backups grew (confidence: medium)",
      "",
      "## Recommendations",
      "",
      "- Prune old backups",
      "",
      "## Decisions",
      "",
      "- Move backups? (owner: vitor, due: 2026-12-10)",
      "  - Yes",
      "  - No",
      "- Silent one",
      "",
      "## Sources used",
      "",
      "- Azure costs (snapshot 01/12)",
      "- raw-id",
      "",
    ].join("\n");
    assert.equal(text, expected);
  });

  it("keeps a plain report short: no summary, no sections, no optional fields", () => {
    const record = report("deleted-agent", "Unstructured report", at(2026, 12, 2, 1, 0), { body: "  " });
    db.prepare(`UPDATE ops_reports SET period_from = NULL, period_to = '2026-12-02' WHERE id = ?`).run(record.id);
    const text = exporter.renderReportMarkdown(store.getReport(record.id) as typeof record);
    assert.equal(
      text,
      ["---", "type: fonte", "created: 2026-12-02", "tags: [fonte, report]", 'agent: "deleted-agent"', `report: ${record.id}`, `at: ${new Date(record.createdAt).toISOString()}`, 'period: "? to 2026-12-02"', "---", "", "# Unstructured report", ""].join("\n"),
    );
    db.prepare(`UPDATE ops_reports SET period_from = '2026-12-01', period_to = NULL WHERE id = ?`).run(record.id);
    assert.match(exporter.renderReportMarkdown(store.getReport(record.id) as typeof record), /period: "2026-12-01 to \?"/);
  });
});

describe("settings route", () => {
  it("starts empty, stores a folder, keeps it when other settings change and clears it", async () => {
    const dir = freshDir("settings");
    assert.equal((await call("GET", `${BASE}/settings`)).json.reportDir, null);
    const put = await call("PUT", `${BASE}/settings`, { reportDir: dir });
    assert.equal(put.status, 200, put.text);
    assert.equal(put.json.reportDir, resolve(dir));
    assert.equal(typeof put.json.paused, "boolean");
    const other = await call("PUT", `${BASE}/settings`, { paused: false });
    assert.equal(other.json.reportDir, resolve(dir));
    const cleared = await call("PUT", `${BASE}/settings`, { reportDir: null });
    assert.equal(cleared.json.reportDir, null);
    assert.equal(exporter.getReportDir(), null);
  });

  it("refuses an invalid folder and stores nothing from that request", async () => {
    const keep = freshDir("keep");
    await call("PUT", `${BASE}/settings`, { reportDir: keep });
    const relative = await call("PUT", `${BASE}/settings`, { reportDir: "relative/dir", presetDirs: [freshDir("presets")] });
    assert.equal(relative.status, 400);
    assert.match(String(relative.json.error), /reportDir must be an absolute path/);
    assert.equal(exporter.getReportDir(), resolve(keep));
    const refusedElsewhere = await call("PUT", `${BASE}/settings`, { reportDir: freshDir("never"), paused: "yes" });
    assert.equal(refusedElsewhere.status, 400);
    assert.equal(exporter.getReportDir(), resolve(keep));
  });
});

describe("POST /reports/export", () => {
  it("asks for a folder first", async () => {
    const res = await call("POST", `${BASE}/reports/export`, {});
    assert.equal(res.status, 400);
    assert.match(String(res.json.error), /set reportDir/);
  });

  it("writes every report once, per agent folder, and skips them on the next call even after a rename", async () => {
    const dir = freshDir("vault");
    const agent = store.createAgent("Sentinela", config(), "sentinela");
    const first = report(agent.id, "Morning", at(2026, 12, 5, 6, 0), { structured: payload() });
    const second = report(agent.id, "Night", at(2026, 12, 5, 0, 1));
    await call("PUT", `${BASE}/settings`, { reportDir: dir });
    const res = await call("POST", `${BASE}/reports/export`, {});
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json, { dir: resolve(dir), written: 2, skipped: 0, failed: [] });
    assert.deepEqual(filesIn(join(dir, "sentinela")), [`2026-12-05-0001-night-${tag(second.id)}.md`, `2026-12-05-0600-morning-${tag(first.id)}.md`]);
    writeFileSync(join(dir, "notes.md"), "not a folder");
    mkdirSync(join(dir, "other"));
    writeFileSync(join(dir, "other", "free-text.md"), "no tag");
    store.updateAgent(agent.id, { name: "Renamed sentinel" });
    const again = await call("POST", `${BASE}/reports/export`, {});
    assert.deepEqual(again.json, { dir: resolve(dir), written: 0, skipped: 2, failed: [] });
    assert.equal(existsSync(join(dir, "renamed-sentinel")), false);
  });

  it("reports the reports it could not write and keeps going", async () => {
    const dir = freshDir("blocked");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "watcher"), "a file where the agent folder should be");
    store.createAgent("Watcher", config(), "watcher");
    store.createAgent("Other", config(), "other");
    const blocked = report("watcher", "Blocked", at(2026, 12, 1, 1, 0));
    const fine = report("other", "Fine", at(2026, 12, 1, 2, 0));
    exporter.setReportDir(dir);
    const summary = exporter.exportAllReports(dir);
    assert.equal(summary.written, 1);
    assert.equal(summary.skipped, 0);
    assert.deepEqual(summary.failed.map((item) => item.reportId), [blocked.id]);
    assert.ok(existsSync(join(dir, "other", `2026-12-01-0200-fine-${tag(fine.id)}.md`)));
  });
});

describe("exportNewReport", () => {
  it("does nothing without a folder, writes once with one, and never overwrites", () => {
    store.createAgent("Watcher", config(), "watcher");
    const record = report("watcher", "New one", at(2026, 12, 3, 4, 5));
    assert.equal(exporter.exportNewReport(record), null);
    const dir = freshDir("new");
    exporter.setReportDir(dir);
    const path = exporter.exportNewReport(record);
    assert.equal(path, join(dir, "watcher", `2026-12-03-0405-new-one-${tag(record.id)}.md`));
    writeFileSync(path as string, "edited by hand");
    assert.equal(exporter.exportNewReport(record), null);
    assert.equal(readFileSync(path as string, "utf8"), "edited by hand");
  });

  it("logs and carries on when the folder cannot be written", () => {
    const dir = freshDir("file-dir");
    writeFileSync(dir, "not a folder");
    exporter.setReportDir(dir);
    const record = report("watcher", "Lost", at(2026, 12, 3, 4, 5));
    const logged: string[] = [];
    const original = console.error;
    console.error = (message: string) => void logged.push(message);
    try {
      assert.equal(exporter.exportNewReport(record), null);
    } finally {
      console.error = original;
    }
    assert.equal(logged.length, 1);
    assert.match(logged[0] as string, new RegExp(`operations report ${record.id} could not be exported to `));
  });
});

describe("finished runs", () => {
  it("export the new report into the configured folder", () => {
    const dir = freshDir("runs");
    exporter.setReportDir(dir);
    const agent = store.createAgent("Run agent", config());
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const task = launch.createInternalTask({ title: "ops", prompt: "hello", workspace: "operations", cwd: box.tmp, addDirs: [], runner: "claude", createdBy: profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: run.id }) });
    store.updateAgentRun(run.id, { taskId: task.id });
    const result = ["Narrative.", "", "```ops-report", JSON.stringify(payload({ title: "Run title" })), "```"].join("\n");
    const finished = runner.handleOpsRunFinished({ task, runId: "r1", kind: "launch", status: "completed", result, error: null, costUsd: null });
    assert.equal(finished?.status, "completed");
    const saved = store.getReport(finished?.reportId as string) as NonNullable<ReturnType<typeof store.getReport>>;
    const file = join(dir, "run-agent", exporter.reportRelativePath(saved, agent.name).file);
    const text = readFileSync(file, "utf8");
    assert.match(text, /# Run title/);
    assert.match(text, /\nNarrative\.\n/);
  });
});
