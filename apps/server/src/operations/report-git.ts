import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { getSetting, setSetting } from "../delegation-store.js";
import type { ReportGitOutcome } from "./types.js";
import { bad, isObject } from "./validation.js";

const COMMIT_KEY = "operations.reportGit.commit";
const PUSH_KEY = "operations.reportGit.push";
const LOCAL_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 8 * 1_048_576;
const DETAIL_MAX = 600;
const ERROR_MAX = 1000;
const PUSH_REJECTED = /rejected|non-fast-forward|fetch first|failed to push some refs|remote contains work/i;

export interface ReportGitSettings {
  commit: boolean;
  push: boolean;
}

export function getReportGitSettings(): ReportGitSettings {
  return { commit: getSetting(COMMIT_KEY) === "true", push: getSetting(PUSH_KEY) === "true" };
}

export function setReportGitSettings(patch: Partial<ReportGitSettings>): ReportGitSettings {
  if (patch.commit !== undefined) setSetting(COMMIT_KEY, String(patch.commit));
  if (patch.push !== undefined) setSetting(PUSH_KEY, String(patch.push));
  return getReportGitSettings();
}

export function parseReportGitSettings(value: unknown): Partial<ReportGitSettings> {
  if (!isObject(value)) return bad("reportGit must be an object like { commit: true, push: false }");
  for (const key of Object.keys(value)) {
    if (key !== "commit" && key !== "push") bad(`reportGit.${key} is not a known field; the fields are: commit, push`);
  }
  const patch: Partial<ReportGitSettings> = {};
  for (const key of ["commit", "push"] as const) {
    const item = value[key];
    if (item === undefined) continue;
    if (typeof item !== "boolean") bad(`reportGit.${key} must be true or false`);
    patch[key] = item as boolean;
  }
  return patch;
}

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1", GIT_EDITOR: "true" };
}

function runGit(cwd: string, args: string[], timeoutMs: number = LOCAL_TIMEOUT_MS): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, encoding: "utf8", windowsHide: true, timeout: timeoutMs, maxBuffer: MAX_BUFFER, env: gitEnv() }, (err, stdout, stderr) => {
      if (err) {
        const reason = (err as NodeJS.ErrnoException).code === "ENOENT" ? "git is not installed or not on PATH" : "";
        const out = String(stdout ?? "");
        resolve({ ok: false, stdout: out, stderr: reason || String(stderr ?? "").trim() || (out.trim() === "" ? err.message : "") });
        return;
      }
      resolve({ ok: true, stdout, stderr });
    });
  });
}

const clip = (text: string, max: number = ERROR_MAX): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}...` : flat;
};

const detail = (result: GitResult): string => clip([result.stderr, result.stdout].filter((part) => part.trim() !== "").join(" | "), DETAIL_MAX);

const realOf = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

function insideRepo(top: string, file: string): string | null {
  const rel = relative(realOf(top), realOf(file));
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

export interface ReportGitJob {
  reportFile: string;
  dailyNote: string | null;
  subject: string;
  push: boolean;
}

const failed = (error: string, commit: string | null = null): ReportGitOutcome => ({ status: "failed", commit, error: clip(error), at: Date.now() });

async function changedPaths(top: string, paths: string[]): Promise<{ paths: string[]; error: string | null }> {
  const kept: string[] = [];
  for (const path of paths) {
    const status = await runGit(top, ["status", "--porcelain", "--untracked-files=all", "--", path]);
    if (!status.ok) return { paths: [], error: `git status failed: ${detail(status)}` };
    if (status.stdout.trim() !== "") kept.push(path);
  }
  return { paths: kept, error: null };
}

const mergeInProgress = async (top: string): Promise<boolean> => (await runGit(top, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).ok;

async function publish(top: string): Promise<string | null> {
  const first = await runGit(top, ["push"], NETWORK_TIMEOUT_MS);
  if (first.ok) return null;
  if (!PUSH_REJECTED.test(`${first.stderr} ${first.stdout}`)) return `push failed: ${detail(first)}`;
  if (await mergeInProgress(top)) return `a merge is in progress in ${top}`;
  const pull = await runGit(top, ["pull", "--no-rebase", "--no-edit"], NETWORK_TIMEOUT_MS);
  if (!pull.ok) {
    if (!(await mergeInProgress(top))) return `push rejected and the pull that follows failed: ${detail(pull)}`;
    const abort = await runGit(top, ["merge", "--abort"]);
    const state = abort.ok ? "the merge was aborted and the repository is as it was before the pull" : `the merge could not be aborted (${detail(abort)}), resolve it by hand`;
    return `push rejected and the remote has conflicting changes (${state}): ${detail(pull)}`;
  }
  const second = await runGit(top, ["push"], NETWORK_TIMEOUT_MS);
  return second.ok ? null : `push failed again after pulling: ${detail(second)}`;
}

async function stagedBefore(top: string, paths: string[]): Promise<{ staged: Set<string>; error: string | null }> {
  const staged = new Set<string>();
  for (const path of paths) {
    const diff = await runGit(top, ["diff", "--cached", "--name-only", "--", path]);
    if (!diff.ok) return { staged, error: `git diff failed: ${detail(diff)}` };
    if (diff.stdout.trim() !== "") staged.add(path);
  }
  return { staged, error: null };
}

async function unstageOwn(top: string, paths: string[]): Promise<string> {
  if (paths.length === 0) return "";
  const restore = await runGit(top, ["restore", "--staged", "--", ...paths]);
  return restore.ok ? "" : `; the staged report could not be unstaged: ${detail(restore)}`;
}

export async function runReportGit(job: ReportGitJob): Promise<ReportGitOutcome> {
  const toplevel = await runGit(dirname(job.reportFile), ["rev-parse", "--show-toplevel"]);
  const top = toplevel.stdout.trim();
  if (!toplevel.ok || top === "") return failed(`the report folder is not inside a git repository: ${detail(toplevel)}`);
  const reportPath = insideRepo(top, job.reportFile);
  if (reportPath === null) return failed("the report file is not inside the repository");
  const dailyPath = job.dailyNote !== null && existsSync(job.dailyNote) ? insideRepo(top, job.dailyNote) : null;

  if (await mergeInProgress(top)) return failed(`a merge is in progress in ${top}`);

  const notes: string[] = [];
  if (job.push) {
    const pull = await runGit(top, ["pull", "--ff-only"], NETWORK_TIMEOUT_MS);
    if (!pull.ok) notes.push(`pull --ff-only failed: ${detail(pull)}`);
  }
  const note = (): string | null => (notes.length > 0 ? clip(notes.join("; ")) : null);

  const changed = await changedPaths(top, dailyPath === null ? [reportPath] : [reportPath, dailyPath]);
  if (changed.error !== null) return failed(changed.error);
  if (changed.paths.length === 0) return { status: "no-changes", commit: null, error: note(), at: Date.now() };
  const withDaily = dailyPath !== null && changed.paths.includes(dailyPath);

  const before = await stagedBefore(top, changed.paths);
  if (before.error !== null) return failed(before.error);
  const add = await runGit(top, ["add", "--", ...changed.paths]);
  if (!add.ok) return failed(`git add failed: ${detail(add)}${await unstageOwn(top, changed.paths.filter((path) => !before.staged.has(path)))}`);
  const message = withDaily ? `${job.subject} + daily note` : job.subject;
  const commit = await runGit(top, ["commit", "--only", "-m", message, "--", ...changed.paths]);
  if (!commit.ok) return failed(`git commit failed: ${detail(commit)}${await unstageOwn(top, changed.paths.filter((path) => !before.staged.has(path)))}`);
  const head = await runGit(top, ["rev-parse", "HEAD"]);
  const sha = head.ok ? head.stdout.trim() : null;

  if (!job.push) return { status: "committed", commit: sha, error: note(), at: Date.now() };
  const pushError = await publish(top);
  if (pushError !== null) return failed(`${pushError}; the commit stays local`, sha);
  return { status: "pushed", commit: sha, error: note(), at: Date.now() };
}

let tail: Promise<unknown> = Promise.resolve();

export function enqueueReportGit<T>(task: () => Promise<T>): Promise<T> {
  const result = tail.then(task, task);
  tail = result.catch(() => undefined);
  return result;
}
