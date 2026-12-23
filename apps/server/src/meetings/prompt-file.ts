import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";

export const PROMPT_FOLDER = join(config.dataDir, "meetings", "prompts");

export function writePrompt(text: string): string {
  mkdirSync(PROMPT_FOLDER, { recursive: true, mode: 0o700 });
  const path = join(PROMPT_FOLDER, `${randomBytes(16).toString("hex")}.txt`);
  writeFileSync(path, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
  return path;
}

export function removePrompt(path: string): boolean {
  try {
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function sweepPrompts(): void {
  let names: string[];
  try {
    names = readdirSync(PROMPT_FOLDER);
  } catch {
    return;
  }
  for (const name of names) removePrompt(join(PROMPT_FOLDER, name));
}
