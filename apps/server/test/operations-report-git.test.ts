import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import { s2Git, s2InitRepo } from "./helpers/s2-env.js";
import type { AgentConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-report-git-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const store = await import("../src/operations/store.js");
const hubActions = await import("../src/operations/hub-actions.js");
const exporter = await import("../src/operations/report-export.js");
const gitJobs = await import("../src/operations/report-git.js");
const validation = await import("../src/operations/validation.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const BASE = "/ops";
let web: S1Listening;
let counter = 0;
let restoreNotifier: () => void = () => undefined;

const fresh = (name: string): string => join(box.tmp, `${name}-${(counter += 1)}`);

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch",
  expectedOutcomes: [],
  projects: [],
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
  ...extra,
});

const at = (year: number, month: number, day: number, hour: number, minute: number): number => new Date(year, month - 1, day, hour, minute).getTime();

function report(agentId: string, title: string, created: number) {
  const record = store.createReport({ agentId, title, body: "The body." });
  db.prepare(`UPDATE ops_reports SET created_at = ? WHERE id = ?`).run(created, record.id);
  return store.getReport(record.id) as NonNullable<ReturnType<typeof store.getReport>>;
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

interface Repos {
  dir: string;
  remote: string;
}

function makeRepo(extraFiles: Record<string, string> = {}): Repos {
  const remote = fresh("remote");
  s2Git(box.tmp, "init", "--bare", "-q", "-b", "main", remote);
  const dir = fresh("repo");
  s2InitRepo(dir, { "README.md": "hello\n", "tracked.txt": "one\n" });
  for (const [name, content] of Object.entries(extraFiles)) write(join(dir, name), content);
  if (Object.keys(extraFiles).length > 0) {
    s2Git(dir, "add", "--", ...Object.keys(extraFiles));
    s2Git(dir, "commit", "-q", "-m", "seed");
  }
  s2Git(dir, "remote", "add", "origin", remote);
  s2Git(dir, "push", "-q", "-u", "origin", "main");
  return { dir, remote };
}

function otherClone(remote: string): string {
  const dir = fresh("clone");
  s2Git(box.tmp, "clone", "-q", remote, dir);
  s2Git(dir, "config", "user.email", "other@example.test");
  s2Git(dir, "config", "user.name", "Other");
  s2Git(dir, "config", "commit.gpgsign", "false");
  return dir;
}

const filesOf = (dir: string, rev: string): string[] => s2Git(dir, "show", "--name-only", "--format=", rev).split("\n").filter((line) => line !== "").sort();

const subjectOf = (dir: string, rev = "HEAD"): string => s2Git(dir, "log", "-1", "--format=%s", rev);

const commitCount = (dir: string): number => Number(s2Git(dir, "rev-list", "--count", "HEAD"));

const settleNotifications = async (): Promise<void> => {
  for (let attempt = 0; attempt < 100 && hubActions.listNotifications({ limit: 50 }).some((item) => item.desktop === "pending"); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 20));
};

const drain = (): Promise<void> => gitJobs.enqueueReportGit(() => Promise.resolve());

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  restoreNotifier = hubActions.useOpsNotifier({
    status: () => Promise.resolve({ supported: false, appId: "test", toastsEnabled: null, appEnabled: null, registered: null, error: null }),
    show: () => Promise.resolve({ ok: false, via: null, reason: "test notifier" }),
  });
  const app = express();
  app.use(express.json());
  app.use(BASE, operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await drain();
  await settleNotifications();
  restoreNotifier();
  await web.close();
  launch.abortActiveRuns("test over");
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_notifications;`);
  exporter.setReportDir(null);
  gitJobs.setReportGitSettings({ commit: false, push: false });
  delegation.updateSettings({ secondBrainRoot: null });
});

describe("report git settings", () => {
  it("default to off and are read and written through the settings route next to reportDir", async () => {
    assert.deepEqual(gitJobs.getReportGitSettings(), { commit: false, push: false });
    const initial = await s1Request(web.base, "GET", `${BASE}/settings`);
    assert.deepEqual((initial.json as { reportGit: unknown }).reportGit, { commit: false, push: false });
    const dir = fresh("settings-dir");
    const updated = await s1Request(web.base, "PUT", `${BASE}/settings`, { reportDir: dir, reportGit: { commit: true } });
    assert.equal(updated.status, 200, updated.text);
    assert.deepEqual((updated.json as { reportGit: unknown }).reportGit, { commit: true, push: false });
    assert.equal((updated.json as { reportDir: string }).reportDir, dir);
    const pushed = await s1Request(web.base, "PUT", `${BASE}/settings`, { reportGit: { push: true } });
    assert.deepEqual((pushed.json as { reportGit: unknown }).reportGit, { commit: true, push: true });
    assert.equal((pushed.json as { reportDir: string }).reportDir, dir);
    assert.deepEqual(gitJobs.getReportGitSettings(), { commit: true, push: true });
  });

  it("refuses unknown keys and non-boolean values without changing anything", async () => {
    for (const reportGit of [{ commit: "yes" }, { push: 1 }, { amend: true }, "on", null]) {
      const res = await s1Request(web.base, "PUT", `${BASE}/settings`, { reportGit });
      assert.equal(res.status, 400, JSON.stringify(reportGit));
    }
    assert.deepEqual(gitJobs.getReportGitSettings(), { commit: false, push: false });
  });
});

describe("agent option commitDailyNote", () => {
  it("is optional, boolean only, and kept when saved", () => {
    const base = { objective: "Watch" };
    assert.equal("commitDailyNote" in validation.parseAgentConfig(base), false);
    assert.equal(validation.parseAgentConfig({ ...base, commitDailyNote: true }).commitDailyNote, true);
    assert.equal(validation.parseAgentConfig({ ...base, commitDailyNote: false }).commitDailyNote, false);
    assert.equal("commitDailyNote" in validation.parseAgentConfig({ ...base, commitDailyNote: null }), false);
    assert.throws(() => validation.parseAgentConfig({ ...base, commitDailyNote: "yes" }), /config\.commitDailyNote must be true or false/);
  });
});

describe("runReportGit", () => {
  it("commits only the report while another file is staged and another is modified", async () => {
    const { dir } = makeRepo();
    const reportFile = join(dir, "reports", "chief", "r1.md");
    write(reportFile, "# report\n");
    write(join(dir, "staged.txt"), "staged\n");
    s2Git(dir, "add", "staged.txt");
    write(join(dir, "tracked.txt"), "one\nchanged\n");
    write(join(dir, "loose.txt"), "untracked\n");
    const before = commitCount(dir);

    const outcome = await gitJobs.runReportGit({ reportFile, dailyNote: null, subject: "docs(report): Chief 2026-12-05", push: false });

    assert.equal(outcome.status, "committed");
    assert.equal(outcome.error, null);
    assert.equal(outcome.commit, s2Git(dir, "rev-parse", "HEAD"));
    assert.equal(commitCount(dir), before + 1);
    assert.deepEqual(filesOf(dir, "HEAD"), ["reports/chief/r1.md"]);
    assert.equal(subjectOf(dir), "docs(report): Chief 2026-12-05");
    assert.equal(s2Git(dir, "diff", "--cached", "--name-only"), "staged.txt");
    assert.equal(s2Git(dir, "diff", "--name-only"), "tracked.txt");
    assert.equal(s2Git(dir, "status", "--porcelain", "--", "loose.txt"), "?? loose.txt");
  });

  it("pushes to the remote when push is on", async () => {
    const { dir, remote } = makeRepo();
    const reportFile = join(dir, "reports", "chief", "r2.md");
    write(reportFile, "# report\n");
    const outcome = await gitJobs.runReportGit({ reportFile, dailyNote: null, subject: "docs(report): Chief 2026-12-05", push: true });
    assert.equal(outcome.status, "pushed");
    assert.equal(outcome.error, null);
    assert.equal(s2Git(box.tmp, "--git-dir", remote, "rev-parse", "main"), outcome.commit);
  });

  it("pulls first with --ff-only so a remote that moved is brought in before committing", async () => {
    const { dir, remote } = makeRepo();
    const other = otherClone(remote);
    write(join(other, "remote.txt"), "from the remote\n");
    s2Git(other, "add", "remote.txt");
    s2Git(other, "commit", "-q", "-m", "remote work");
    s2Git(other, "push", "-q");
    const reportFile = join(dir, "reports", "chief", "r3.md");
    write(reportFile, "# report\n");
    const outcome = await gitJobs.runReportGit({ reportFile, dailyNote: null, subject: "docs(report): Chief 2026-12-05", push: true });
    assert.equal(outcome.status, "pushed");
    assert.equal(outcome.error, null);
    assert.ok(existsSync(join(dir, "remote.txt")));
    assert.deepEqual(filesOf(dir, "HEAD"), ["reports/chief/r3.md"]);
    assert.equal(s2Git(box.tmp, "--git-dir", remote, "rev-parse", "main"), outcome.commit);
  });

  it("retries once with a merge pull when the push is rejected because the remote moved", async () => {
    const { dir, remote } = makeRepo();
    write(join(dir, "local.txt"), "local work\n");
    s2Git(dir, "add", "local.txt");
    s2Git(dir, "commit", "-q", "-m", "local work not pushed yet");
    const other = otherClone(remote);
    write(join(other, "remote.txt"), "from the remote\n");
    s2Git(other, "add", "remote.txt");
    s2Git(other, "commit", "-q", "-m", "remote work");
    s2Git(other, "push", "-q");
    const reportFile = join(dir, "reports", "chief", "r4.md");
    write(reportFile, "# report\n");

    const outcome = await gitJobs.runReportGit({ reportFile, dailyNote: null, subject: "docs(report): Chief 2026-12-05", push: true });

    assert.equal(outcome.status, "pushed");
    assert.match(outcome.error ?? "", /pull --ff-only failed/);
    const remoteHead = s2Git(box.tmp, "--git-dir", remote, "rev-parse", "main");
    assert.equal(s2Git(dir, "rev-parse", "HEAD"), remoteHead);
    assert.equal(s2Git(dir, "merge-base", "--is-ancestor", outcome.commit as string, remoteHead) === "", true);
    assert.deepEqual(filesOf(dir, outcome.commit as string), ["reports/chief/r4.md"]);
    assert.ok(existsSync(join(dir, "remote.txt")));
  });

  it("aborts a conflicting retry pull, leaving the repository and the local file as they were and the commit local", async () => {
    const { dir, remote } = makeRepo({ "daily/2026-12-05.md": "# day\nline\n" });
    const other = otherClone(remote);
    write(join(other, "daily", "2026-12-05.md"), "# day\nfrom the remote\n");
    s2Git(other, "add", "daily/2026-12-05.md");
    s2Git(other, "commit", "-q", "-m", "remote edits the daily note");
    s2Git(other, "push", "-q");
    const dailyNote = join(dir, "daily", "2026-12-05.md");
    write(dailyNote, "# day\nfrom this machine\n");
    const reportFile = join(dir, "reports", "chief", "conflict.md");
    write(reportFile, "# report\n");

    const outcome = await gitJobs.runReportGit({ reportFile, dailyNote, subject: "docs(report): Chief 2026-12-05", push: true });

    assert.equal(outcome.status, "failed");
    assert.equal(outcome.commit, s2Git(dir, "rev-parse", "HEAD"));
    assert.match(outcome.error ?? "", /remote has conflicting changes/);
    assert.match(outcome.error ?? "", /CONFLICT/);
    assert.match(outcome.error ?? "", /the commit stays local/);
    assert.equal(existsSync(join(dir, ".git", "MERGE_HEAD")), false);
    assert.equal(s2Git(dir, "status", "--porcelain").split("\n").filter((line) => /^(U.|.U|AA|DD)/.test(line)).length, 0);
    assert.equal(s2Git(dir, "diff", "--name-only", "--diff-filter=U"), "");
    assert.equal(readFileSync(dailyNote, "utf8").replace(/\r\n/g, "\n"), "# day\nfrom this machine\n");
    assert.equal(s2Git(dir, "status", "--porcelain", "--", "daily"), "");
    assert.deepEqual(filesOf(dir, "HEAD"), ["daily/2026-12-05.md", "reports/chief/conflict.md"]);
    assert.notEqual(s2Git(box.tmp, "--git-dir", remote, "rev-parse", "main"), outcome.commit);

    const next = join(dir, "reports", "chief", "after-conflict.md");
    write(next, "# next\n");
    const again = await gitJobs.runReportGit({ reportFile: next, dailyNote: null, subject: "docs(report): Chief 2026-12-05", push: false });
    assert.equal(again.status, "committed", again.error ?? "");
  });

  it("does not commit while a merge is already in progress and says so", async () => {
    const { dir, remote } = makeRepo({ "daily/2026-12-05.md": "# day\nline\n" });
    const other = otherClone(remote);
    write(join(other, "daily", "2026-12-05.md"), "# day\nremote\n");
    s2Git(other, "commit", "-q", "-a", "-m", "remote edit");
    s2Git(other, "push", "-q");
    write(join(dir, "daily", "2026-12-05.md"), "# day\nlocal\n");
    s2Git(dir, "commit", "-q", "-a", "-m", "local edit");
    s2Git(dir, "fetch", "-q");
    assert.throws(() => s2Git(dir, "merge", "--no-edit", "origin/main"));
    assert.equal(existsSync(join(dir, ".git", "MERGE_HEAD")), true);
    const head = s2Git(dir, "rev-parse", "HEAD");
    const reportFile = join(dir, "reports", "chief", "midmerge.md");
    write(reportFile, "# report\n");

    const outcome = await gitJobs.runReportGit({ reportFile, dailyNote: null, subject: "docs(report): Chief 2026-12-05", push: true });

    assert.equal(outcome.status, "failed");
    assert.equal(outcome.commit, null);
    assert.match(outcome.error ?? "", /a merge is in progress in /);
    assert.equal(s2Git(dir, "rev-parse", "HEAD"), head);
    assert.equal(existsSync(join(dir, ".git", "MERGE_HEAD")), true);
    assert.equal(s2Git(dir, "status", "--porcelain", "--untracked-files=all", "--", "reports"), "?? reports/chief/midmerge.md");
  });

  it("unstages only what it staged when the commit fails, and puts the git output in the error", async () => {
    const { dir } = makeRepo({ "daily/2026-12-05.md": "# day\n" });
    writeFileSync(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho 'hook says no to this commit'\nexit 1\n", { mode: 0o755 });
    write(join(dir, "staged.txt"), "staged\n");
    s2Git(dir, "add", "staged.txt");
    const dailyNote = join(dir, "daily", "2026-12-05.md");
    write(dailyNote, "# day\nmore\n");
    const reportFile = join(dir, "reports", "chief", "hooked.md");
    write(reportFile, "# report\n");
    const before = commitCount(dir);

    const outcome = await gitJobs.runReportGit({ reportFile, dailyNote, subject: "docs(report): Chief 2026-12-05", push: false });

    assert.equal(outcome.status, "failed");
    assert.equal(outcome.commit, null);
    assert.match(outcome.error ?? "", /git commit failed/);
    assert.match(outcome.error ?? "", /hook says no to this commit/);
    assert.equal(commitCount(dir), before);
    assert.equal(s2Git(dir, "diff", "--cached", "--name-only"), "staged.txt");
    assert.equal(s2Git(dir, "status", "--porcelain", "--untracked-files=all", "--", "reports"), "?? reports/chief/hooked.md");
    assert.equal(s2Git(dir, "status", "--porcelain", "--", "daily"), "M daily/2026-12-05.md");
    assert.equal(readFileSync(dailyNote, "utf8").replace(/\r\n/g, "\n"), "# day\nmore\n");
  });

  it("leaves a path staged before the job staged when the commit fails", async () => {
    const { dir } = makeRepo();
    writeFileSync(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const reportFile = join(dir, "reports", "chief", "pre-staged.md");
    write(reportFile, "# report\n");
    s2Git(dir, "add", "reports/chief/pre-staged.md");
    const outcome = await gitJobs.runReportGit({ reportFile, dailyNote: null, subject: "docs(report): Chief 2026-12-05", push: false });
    assert.equal(outcome.status, "failed");
    assert.equal(s2Git(dir, "diff", "--cached", "--name-only"), "reports/chief/pre-staged.md");
  });

  it("keeps the commit local and records the error when the push cannot succeed", async () => {
    const dir = fresh("no-remote");
    s2InitRepo(dir);
    const reportFile = join(dir, "reports", "chief", "r5.md");
    write(reportFile, "# report\n");
    const outcome = await gitJobs.runReportGit({ reportFile, dailyNote: null, subject: "docs(report): Chief 2026-12-05", push: true });
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.commit, s2Git(dir, "rev-parse", "HEAD"));
    assert.match(outcome.error ?? "", /the commit stays local/);
    assert.deepEqual(filesOf(dir, "HEAD"), ["reports/chief/r5.md"]);
  });

  it("fails with a recorded error when the folder is not inside a repository", async () => {
    const dir = fresh("plain");
    const reportFile = join(dir, "chief", "r6.md");
    write(reportFile, "# report\n");
    const outcome = await gitJobs.runReportGit({ reportFile, dailyNote: null, subject: "docs(report): Chief 2026-12-05", push: false });
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.commit, null);
    assert.match(outcome.error ?? "", /not inside a git repository/);
  });

  it("ends as no-changes without a new commit when the report is already committed", async () => {
    const { dir } = makeRepo({ "reports/chief/r7.md": "# report\n" });
    const before = commitCount(dir);
    const outcome = await gitJobs.runReportGit({ reportFile: join(dir, "reports", "chief", "r7.md"), dailyNote: null, subject: "docs(report): Chief 2026-12-05", push: false });
    assert.equal(outcome.status, "no-changes");
    assert.equal(outcome.commit, null);
    assert.equal(commitCount(dir), before);
  });

  it("adds the daily note to the same commit only when it changed, and never one outside the repository", async () => {
    const { dir } = makeRepo({ "daily/2026-12-05.md": "# day\n" });
    const reportFile = join(dir, "reports", "chief", "r8.md");
    const dailyNote = join(dir, "daily", "2026-12-05.md");
    write(reportFile, "# report\n");
    const unchanged = await gitJobs.runReportGit({ reportFile, dailyNote, subject: "docs(report): Chief 2026-12-05", push: false });
    assert.deepEqual(filesOf(dir, "HEAD"), ["reports/chief/r8.md"]);
    assert.equal(subjectOf(dir), "docs(report): Chief 2026-12-05");
    assert.equal(unchanged.status, "committed");

    const second = join(dir, "reports", "chief", "r9.md");
    write(second, "# report 2\n");
    write(dailyNote, "# day\nmore\n");
    await gitJobs.runReportGit({ reportFile: second, dailyNote, subject: "docs(report): Chief 2026-12-05", push: false });
    assert.deepEqual(filesOf(dir, "HEAD"), ["daily/2026-12-05.md", "reports/chief/r9.md"]);
    assert.equal(subjectOf(dir), "docs(report): Chief 2026-12-05 + daily note");

    const third = join(dir, "reports", "chief", "r10.md");
    write(third, "# report 3\n");
    const outside = join(box.tmp, "outside-note.md");
    write(outside, "outside\n");
    await gitJobs.runReportGit({ reportFile: third, dailyNote: outside, subject: "docs(report): Chief 2026-12-05", push: false });
    assert.deepEqual(filesOf(dir, "HEAD"), ["reports/chief/r10.md"]);
  });
});

describe("enqueueReportGit", () => {
  it("runs jobs one at a time in order, and keeps going after a job throws", async () => {
    const events: string[] = [];
    const job = (name: string, ms: number, fail = false) => async (): Promise<string> => {
      events.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      events.push(`end ${name}`);
      if (fail) throw new Error(`${name} broke`);
      return name;
    };
    const first = gitJobs.enqueueReportGit(job("a", 60));
    const second = gitJobs.enqueueReportGit(job("b", 5, true));
    const third = gitJobs.enqueueReportGit(job("c", 5));
    assert.equal(await first, "a");
    await assert.rejects(second, /b broke/);
    assert.equal(await third, "c");
    assert.deepEqual(events, ["start a", "end a", "start b", "end b", "start c", "end c"]);
  });
});

describe("exportNewReport with git", () => {
  it("does nothing with git while the setting is off", async () => {
    const { dir } = makeRepo();
    const agent = store.createAgent("Chief", config(), "chief");
    exporter.setReportDir(join(dir, "reports"));
    const before = commitCount(dir);
    const record = report(agent.id, "Quiet", at(2026, 12, 5, 8, 0));
    const path = exporter.exportNewReport(record);
    assert.ok(path && existsSync(path));
    await drain();
    assert.equal(commitCount(dir), before);
    assert.equal(store.getReport(record.id)?.git, null);
    assert.equal(await exporter.scheduleReportGit(record, path), null);
  });

  it("returns before git runs, then commits each report on its own and stores the outcome on the report", async () => {
    const { dir, remote } = makeRepo();
    const agent = store.createAgent("Chief of staff", config(), "chief");
    exporter.setReportDir(join(dir, "reports"));
    gitJobs.setReportGitSettings({ commit: true, push: true });
    const before = commitCount(dir);
    const one = report(agent.id, "First", at(2026, 12, 5, 8, 0));
    const two = report(agent.id, "Second", at(2026, 12, 5, 9, 0));
    const pathOne = exporter.exportNewReport(one) as string;
    const pathTwo = exporter.exportNewReport(two) as string;
    assert.equal(s2Git(dir, "status", "--porcelain", "--", "reports"), "?? reports/");
    await drain();

    assert.equal(commitCount(dir), before + 2);
    const log = s2Git(dir, "log", "--format=%s", "-2").split("\n");
    assert.deepEqual(log, ["docs(report): Chief of staff 2026-12-05", "docs(report): Chief of staff 2026-12-05"]);
    const shown = [store.getReport(one.id), store.getReport(two.id)];
    for (const item of shown) {
      assert.equal(item?.git?.status, "pushed");
      assert.equal(item?.git?.error, null);
      assert.ok(item?.git?.at);
    }
    assert.deepEqual(filesOf(dir, shown[0]?.git?.commit as string), [`reports/${pathOne.split(/[\\/]/).slice(-2).join("/")}`]);
    assert.deepEqual(filesOf(dir, shown[1]?.git?.commit as string), [`reports/${pathTwo.split(/[\\/]/).slice(-2).join("/")}`]);
    assert.equal(s2Git(box.tmp, "--git-dir", remote, "rev-parse", "main"), shown[1]?.git?.commit);

    const read = await s1Request(web.base, "GET", `${BASE}/reports/${one.id}`);
    assert.equal((read.json as { git: { status: string } }).git.status, "pushed");
  });

  it("includes the day's daily note only for an agent with commitDailyNote and only when it changed", async () => {
    const { dir } = makeRepo({ "daily/2026-12-05.md": "# day\n" });
    delegation.updateSettings({ secondBrainRoot: dir });
    const withNote = store.createAgent("Chief", config({ commitDailyNote: true }), "chief");
    const without = store.createAgent("Reviewer", config(), "reviewer");
    exporter.setReportDir(join(dir, "reports"));
    gitJobs.setReportGitSettings({ commit: true, push: false });

    write(join(dir, "daily", "2026-12-05.md"), "# day\nedited\n");
    const plain = report(without.id, "Plain", at(2026, 12, 5, 8, 0));
    exporter.exportNewReport(plain);
    await drain();
    assert.deepEqual(filesOf(dir, "HEAD").filter((file) => file.startsWith("daily/")), []);
    assert.equal(s2Git(dir, "status", "--porcelain", "--", "daily/2026-12-05.md"), "M daily/2026-12-05.md");

    const included = report(withNote.id, "With note", at(2026, 12, 5, 9, 0));
    exporter.exportNewReport(included);
    await drain();
    assert.equal(subjectOf(dir), "docs(report): Chief 2026-12-05 + daily note");
    assert.equal(filesOf(dir, "HEAD").includes("daily/2026-12-05.md"), true);
    assert.equal(s2Git(dir, "status", "--porcelain", "--", "daily/2026-12-05.md"), "");

    const again = report(withNote.id, "Again", at(2026, 12, 5, 10, 0));
    exporter.exportNewReport(again);
    await drain();
    assert.equal(subjectOf(dir), "docs(report): Chief 2026-12-05");
    assert.equal(filesOf(dir, "HEAD").length, 1);

    const noFile = report(withNote.id, "Other day", at(2026, 12, 6, 10, 0));
    exporter.exportNewReport(noFile);
    await drain();
    assert.equal(subjectOf(dir), "docs(report): Chief 2026-12-06");
    assert.equal(existsSync(join(dir, "daily", "2026-12-06.md")), false);
  });

  it("records a failed outcome and raises a notification when the folder is not a repository", async () => {
    const agent = store.createAgent("Chief", config(), "chief");
    exporter.setReportDir(fresh("plain-reports"));
    gitJobs.setReportGitSettings({ commit: true, push: false });
    const record = report(agent.id, "Lost", at(2026, 12, 5, 8, 0));
    assert.ok(exporter.exportNewReport(record));
    await drain();
    await settleNotifications();
    const stored = store.getReport(record.id);
    assert.equal(stored?.git?.status, "failed");
    assert.equal(stored?.git?.commit, null);
    assert.match(stored?.git?.error ?? "", /not inside a git repository/);
    const [alert] = hubActions.listNotifications({ limit: 5 });
    assert.equal(alert?.reportId, record.id);
    assert.equal(alert?.agentId, agent.id);
    assert.equal(alert?.severity, "warning");
    assert.match(alert?.title ?? "", /Report not published to git: Lost/);
    assert.match(alert?.body ?? "", /not inside a git repository/);
  });

  it("keeps its failure notifications out of the agent's daily and per-run notification counts", async () => {
    const agent = store.createAgent("Chief", config(), "chief");
    exporter.setReportDir(fresh("plain-reports-budget"));
    gitJobs.setReportGitSettings({ commit: true, push: false });
    const created = store.createReport({ agentId: agent.id, title: "Budget", body: "The body.", runId: "run-1" });
    db.prepare(`UPDATE ops_reports SET created_at = ? WHERE id = ?`).run(at(2026, 12, 5, 9, 0), created.id);
    const record = store.getReport(created.id) as NonNullable<ReturnType<typeof store.getReport>>;
    assert.ok(exporter.exportNewReport(record));
    await drain();
    await settleNotifications();
    const [alert] = hubActions.listNotifications({ limit: 5 });
    assert.equal(alert?.agentId, agent.id);
    assert.equal(alert?.runId, "run-1");
    assert.equal(alert?.reportId, record.id);
    assert.equal(hubActions.countAgentNotificationsSince(agent.id, 0), 0);
    assert.equal(hubActions.countRunNotifications("run-1"), 0);
    await hubActions.createNotification({ agentId: agent.id, runId: "run-1", title: "Agent note", body: "b", severity: "info" }).delivery;
    assert.equal(hubActions.countAgentNotificationsSince(agent.id, 0), 1);
    assert.equal(hubActions.countRunNotifications("run-1"), 1);
  });
});
