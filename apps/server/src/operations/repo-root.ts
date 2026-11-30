import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { BadRequestError } from "../delegation-launch.js";
import { samePath } from "../workspaces.js";

export const REPO_ROOT_PROBLEM = "the repo is not a git repository root";
const GIT_TIMEOUT_MS = 10_000;

export class NotRepoRootError extends BadRequestError {}

export function isGitRoot(path: string): boolean {
  try {
    const top = execFileSync("git", ["-C", path, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: GIT_TIMEOUT_MS }).trim();
    return top !== "" && samePath(realpathSync.native(top), realpathSync.native(path));
  } catch {
    return false;
  }
}

export const hasGitEntry = (path: string): boolean => existsSync(join(path, ".git"));
