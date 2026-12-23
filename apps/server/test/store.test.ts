import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const dataDir = mkdtempSync(join(tmpdir(), "cch-store-"));
process.env.HUB_DATA_DIR = dataDir;
delete process.env.HUB_RESOURCE_DIR;
delete process.env.HUB_WORKSPACES_ROOT;
delete process.env.HUB_EDITOR;
delete process.env.HUB_SECOND_BRAIN;

type Store = typeof import("../src/delegation-store.js");
type Db = typeof import("../src/db.js");
let store: Store;
let db: Db["db"];

before(async () => {
  store = await import("../src/delegation-store.js");
  ({ db } = await import("../src/db.js"));
});

const newTask = (title: string, runner: "claude" | "codex" = "claude") =>
  store.createTask({
    title,
    prompt: `do ${title}`,
    workspace: "pilot",
    repo: "repo-a",
    cwd: join(dataDir, "pilot"),
    addDirs: [join(dataDir, "repo-a"), join(dataDir, "repo-b")],
    runner,
    model: null,
    permissionMode: null,
    sandbox: null,
    createdBy: "test",
    originSessionId: null,
    originClient: null,
  });

describe("settings", () => {
  it("falls back to environment defaults and persists updates", () => {
    const dailyDefaults = { features: { daily: false, trail: false, usage: false, limits: false, meetings: false, tasks: false, flow: false, delegated: false, workspaces: false, reports: false, share: false, widget: false, operations: false }, tasks: { root: null, section: "Open loops", prefixes: { blocked: ["BLOCK", "BLOCKED"], hold: ["HOLD"], archived: ["ARCHIVED"] }, separator: " - ", exclude: ["_*"], pickerHide: [], workspaceKey: "workspace", parentKey: "parent", delegatePrompt: null, markDoingOnDelegate: true, reasonSeparator: " - ", doneSection: "", doneStamp: " ✅ {{date}}", priorityTag: "p", priorityLevels: 4 }, daily: { dir: null, template: null, prompt: null, runner: "claude", headings: { focus: "Focus", meetings: "Meetings", sessions: "Sessions" }, closedKey: "closed", wikilinks: false, projectOrder: [] }, trail: { dir: null, detail: "light", model: "haiku", prompt: null, hubEvents: true }, widget: { edge: "right", rings: { claude: false, codex: false }, panel: "sessions", autostart: true }, limits: { claude: false, codex: false, codexLive: false, refreshMinutes: 5 }, usage: { days: 7 }, approvals: { claudeWindowSec: 300, codexWindowSec: 20 }, memory: { historyIndex: true, handoffWorkspaces: [], summaryHeading: "Day summary" } };
    assert.deepEqual(store.getSettings(), { workspacesRoot: null, editorCommand: "code", secondBrainRoot: null, autonomy: "full", ownerName: userInfo().username, runTimeoutMinutes: 60, ...dailyDefaults });
    const updated = store.updateSettings({ workspacesRoot: dataDir, editorCommand: "cursor", secondBrainRoot: dataDir });
    assert.deepEqual(updated, { workspacesRoot: dataDir, editorCommand: "cursor", secondBrainRoot: dataDir, autonomy: "full", ownerName: userInfo().username, runTimeoutMinutes: 60, ...dailyDefaults });
    assert.equal(store.updateSettings({ ownerName: "Sam" }).ownerName, "Sam");
    assert.equal(store.updateSettings({ autonomy: "safe" }).autonomy, "safe");
    store.updateSettings({ autonomy: "full" });
    assert.equal(store.updateSettings({ workspacesRoot: null }).workspacesRoot, null);
    assert.equal(store.getSettings().editorCommand, "cursor");
  });

  it("clamps the run timeout to the allowed range", () => {
    assert.equal(store.updateSettings({ runTimeoutMinutes: 90 }).runTimeoutMinutes, 90);
    assert.equal(store.updateSettings({ runTimeoutMinutes: 1 }).runTimeoutMinutes, 5);
    assert.equal(store.updateSettings({ runTimeoutMinutes: 5000 }).runTimeoutMinutes, 720);
    store.updateSettings({ runTimeoutMinutes: 60 });
  });
});

describe("widget, limits and usage settings", () => {
  it("merges nested patches and clamps numeric ranges", () => {
    const before = store.getSettings();
    const edge = store.updateSettings({ widget: { edge: "top" } });
    assert.equal(edge.widget.edge, "top");
    assert.deepEqual(edge.widget.rings, { claude: false, codex: false });
    assert.equal(edge.widget.autostart, true);
    const rings = store.updateSettings({ widget: { rings: { codex: true } } });
    assert.deepEqual(rings.widget.rings, { claude: false, codex: true });
    assert.equal(rings.widget.edge, "top");
    const panel = store.updateSettings({ widget: { panel: "usage", autostart: false }, features: { usage: true } });
    assert.equal(panel.widget.panel, "usage");
    assert.equal(panel.widget.autostart, false);
    assert.deepEqual(panel.features, { daily: false, trail: false, usage: true, limits: false, meetings: false, tasks: false, flow: false, delegated: false, workspaces: false, reports: false, share: false, widget: false, operations: false });
    const limits = store.updateSettings({ limits: { claude: true }, features: { limits: true } });
    assert.deepEqual(limits.limits, { claude: true, codex: false, codexLive: false, refreshMinutes: 5 });
    assert.equal(limits.features.limits, true);
    assert.equal(store.updateSettings({ limits: { refreshMinutes: 0 } }).limits.refreshMinutes, 1);
    assert.equal(store.updateSettings({ limits: { refreshMinutes: 500 } }).limits.refreshMinutes, 60);
    assert.equal(store.updateSettings({ limits: { refreshMinutes: 15 } }).limits.refreshMinutes, 15);
    assert.equal(store.updateSettings({ usage: { days: 90 } }).usage.days, 30);
    assert.equal(store.updateSettings({ usage: { days: 14 } }).usage.days, 14);
    store.updateSettings({
      widget: { edge: before.widget.edge, panel: before.widget.panel, autostart: before.widget.autostart, rings: before.widget.rings },
      limits: before.limits,
      usage: before.usage,
      features: before.features,
    });
    assert.deepEqual(store.getSettings().widget, before.widget);
    assert.deepEqual(store.getSettings().limits, before.limits);
  });

  it("falls back to defaults for unknown stored values", () => {
    store.setSetting("widget.edge", "bottom");
    store.setSetting("widget.panel", "nope");
    store.setSetting("limits.refreshMinutes", "abc");
    store.setSetting("usage.days", "999");
    const settings = store.getSettings();
    assert.equal(settings.widget.edge, "right");
    assert.equal(settings.widget.panel, "sessions");
    assert.equal(settings.limits.refreshMinutes, 5);
    assert.equal(settings.usage.days, 30);
    for (const key of ["widget.edge", "widget.panel", "limits.refreshMinutes", "usage.days"]) store.setSetting(key, null);
    assert.equal(store.getSettings().widget.edge, "right");
    assert.equal(store.getSettings().usage.days, 7);
  });
});

describe("tasks and runs", () => {
  it("persists a task with its workspace snapshot and derives status and session from the run", () => {
    const task = newTask("hello");
    assert.equal(task.status, "pending");
    assert.equal(task.sessionId, null);
    assert.deepEqual(task.addDirs, [join(dataDir, "repo-a"), join(dataDir, "repo-b")]);
    assert.equal(task.createdBy, "test");
    const run = store.beginRun({
      taskId: task.id,
      kind: "launch",
      runner: "claude",
      prompt: "do hello",
      model: null,
      permissionMode: "acceptEdits",
      sessionId: "planned-1",
    });
    assert.equal(run.seq, 1);
    assert.equal(run.runner, "claude");
    assert.equal(store.getTask(task.id)?.status, "running");
    assert.equal(store.getTask(task.id)?.sessionId, null);
    store.finishRun({
      runId: run.id,
      taskId: task.id,
      status: "completed",
      effectiveModel: "fake-default-model",
      sessionId: "observed-1",
      result: "done",
      error: null,
      exitCode: 0,
    });
    const detail = store.getTaskDetail(task.id);
    assert.equal(detail?.task.status, "completed");
    assert.equal(detail?.task.sessionId, "observed-1");
    assert.equal(detail?.runs[0]?.result, "done");
    assert.deepEqual(detail?.reports, []);
  });

  it("lets a task origin be set afterwards", () => {
    const task = store.createTask({
      title: "late origin",
      prompt: "x",
      workspace: "pilot",
      repo: null,
      cwd: "C:/x",
      addDirs: [],
      runner: "claude",
      model: null,
      permissionMode: null,
      sandbox: null,
      createdBy: "test",
      originSessionId: null,
      originClient: null,
    });
    const updated = store.setTaskOrigin(task.id, "sess-late", "claude-code");
    assert.equal(updated?.originSessionId, "sess-late");
    assert.equal(updated?.originClient, "claude-code");
  });

  it("lists the tasks delegated by one session, archived included", () => {
    const base = {
      prompt: "x",
      workspace: "pilot",
      repo: null,
      cwd: join(dataDir, "pilot"),
      addDirs: [],
      runner: "claude" as const,
      model: null,
      permissionMode: null,
      sandbox: null,
      createdBy: "mcp",
      originClient: "claude-code" as const,
    };
    const first = store.createTask({ ...base, title: "first", originSessionId: "sess-origin" });
    const second = store.createTask({ ...base, title: "second", originSessionId: "sess-origin" });
    store.createTask({ ...base, title: "other", originSessionId: "sess-other" });
    store.archiveTask(second.id);
    const mine = store.listTasksByOrigin("sess-origin");
    assert.deepEqual(mine.map((task) => task.title).sort(), ["first", "second"]);
    assert.ok(mine.every((task) => task.originSessionId === "sess-origin"));
    assert.equal(mine.find((task) => task.id === first.id)?.archivedAt, null);
    assert.ok(mine.find((task) => task.id === second.id)?.archivedAt);
  });

  it("persists the delegation origin session and client", () => {
    const task = store.createTask({
      title: "origin",
      prompt: "do origin",
      workspace: "pilot",
      repo: "repo-a",
      cwd: join(dataDir, "pilot"),
      addDirs: [],
      runner: "claude",
      model: null,
      permissionMode: null,
      sandbox: null,
      createdBy: "mcp",
      originSessionId: "origin-sess",
      originClient: "claude-code",
    });
    assert.equal(task.originSessionId, "origin-sess");
    assert.equal(task.originClient, "claude-code");
    const reloaded = store.getTask(task.id);
    assert.equal(reloaded?.originSessionId, "origin-sess");
    assert.equal(reloaded?.originClient, "claude-code");
  });

  it("keeps the task session null when the launch failed before a session was observed", () => {
    const task = newTask("dead");
    const run = store.beginRun({ taskId: task.id, kind: "launch", runner: "claude", prompt: "p", model: null, permissionMode: null, sessionId: "planned" });
    store.finishRun({ runId: run.id, taskId: task.id, status: "failed", effectiveModel: null, sessionId: null, result: null, error: "ENOENT", exitCode: null });
    assert.equal(store.getTask(task.id)?.sessionId, null);
  });

  it("links continuations with increasing seq and refuses a second run in flight", () => {
    const task = newTask("cont", "codex");
    const first = store.beginRun({ taskId: task.id, kind: "launch", runner: "codex", prompt: "one", model: null, permissionMode: null, sessionId: null });
    assert.throws(
      () => store.beginRun({ taskId: task.id, kind: "continue", runner: "codex", prompt: "two", model: null, permissionMode: null, sessionId: null }),
      store.TaskBusyError,
    );
    store.finishRun({ runId: first.id, taskId: task.id, status: "completed", effectiveModel: null, sessionId: "thread-1", result: "1", error: null, exitCode: 0 });
    const second = store.beginRun({ taskId: task.id, kind: "continue", runner: "codex", prompt: "two", model: null, permissionMode: null, sessionId: "thread-1" });
    assert.equal(second.seq, 2);
  });

  it("marks running runs interrupted on restart without relaunching", () => {
    const task = newTask("restart");
    store.beginRun({ taskId: task.id, kind: "launch", runner: "claude", prompt: "p", model: null, permissionMode: null, sessionId: "s" });
    assert.ok(store.markRunningAsInterrupted() >= 1);
    const detail = store.getTaskDetail(task.id);
    assert.equal(detail?.task.status, "interrupted");
    assert.match(detail?.runs[0]?.error ?? "", /restarted/);
  });

  it("filters tasks by status and lists most recent first", () => {
    const interrupted = store.listTasks({ status: "interrupted" });
    assert.ok(interrupted.length >= 1);
    assert.ok(interrupted.every((task) => task.status === "interrupted"));
    const all = store.listTasks();
    for (let index = 1; index < all.length; index += 1) {
      assert.ok((all[index - 1]?.updatedAt ?? 0) >= (all[index]?.updatedAt ?? 0));
    }
  });
});

describe("archive", () => {
  it("hides archived tasks from the default list and restores them on unarchive", () => {
    const task = newTask("archivable");
    const run = store.beginRun({ taskId: task.id, kind: "launch", runner: "claude", prompt: "p", model: null, permissionMode: null, sessionId: "s" });
    store.finishRun({ runId: run.id, taskId: task.id, status: "completed", effectiveModel: null, sessionId: "s", result: "ok", error: null, exitCode: 0 });
    const archived = store.archiveTask(task.id);
    assert.equal(typeof archived?.archivedAt, "number");
    assert.equal(store.listTasks({ limit: 500 }).some((t) => t.id === task.id), false);
    assert.equal(store.listTasks({ limit: 500, includeArchived: true }).some((t) => t.id === task.id), true);
    assert.equal(store.listTasks({ status: "completed", limit: 500 }).some((t) => t.id === task.id), false);
    const restored = store.unarchiveTask(task.id);
    assert.equal(restored?.archivedAt, null);
    assert.equal(store.listTasks({ limit: 500 }).some((t) => t.id === task.id), true);
  });
});

describe("run events", () => {
  it("coalesces text deltas, keeps tool and status rows in order and caps the log", () => {
    const task = newTask("streamed");
    const run = store.beginRun({ taskId: task.id, kind: "launch", runner: "claude", prompt: "p", model: null, permissionMode: null, sessionId: "s" });
    store.appendRunEvent({ runId: run.id, taskId: task.id, kind: "status", text: "session started" });
    store.appendRunEvent({ runId: run.id, taskId: task.id, kind: "text", text: "hel" });
    store.appendRunEvent({ runId: run.id, taskId: task.id, kind: "text", text: "lo" });
    store.appendRunEvent({ runId: run.id, taskId: task.id, kind: "tool", text: "Bash echo" });
    store.appendRunEvent({ runId: run.id, taskId: task.id, kind: "text", text: "done" });
    const events = store.listRunEvents(run.id);
    assert.deepEqual(events.map((event) => [event.kind, event.text]), [
      ["status", "session started"],
      ["text", "hello"],
      ["tool", "Bash echo"],
      ["text", "done"],
    ]);
    assert.equal(store.listTaskEvents(task.id).length, 4);
    store.finishRun({ runId: run.id, taskId: task.id, status: "failed", effectiveModel: null, sessionId: "s", result: null, error: "boom", exitCode: 1 });
    const failed = store.getTask(task.id);
    assert.equal(failed?.lastError, "boom");
    assert.equal(failed?.runsCount, 1);
  });
});

describe("reports", () => {
  it("stores reports and attaches them to task details", () => {
    const task = newTask("reported");
    const report = store.createReport({ taskId: task.id, sessionId: null, workspace: "pilot", kind: "progress", text: "halfway", source: "test" });
    store.createReport({ taskId: null, sessionId: "sess-9", workspace: null, kind: "note", text: "free note", source: "cli" });
    assert.equal(report.kind, "progress");
    assert.equal(store.getTaskDetail(task.id)?.reports[0]?.text, "halfway");
    const latest = store.listReports({ limit: 5 });
    assert.equal(latest[0]?.text, "free note");
    assert.equal(store.listReports({ taskId: task.id }).length, 1);
  });
});

after(() => {
  db.close();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
