import { mkdirSync } from "node:fs";
import { config } from "../config.js";
import { createStartupGuard, shareEnv, shareSettingsJson, startupExpectations } from "../executor.js";
import { ASK_DISALLOWED_TOOLS } from "../share-types.js";
import { guardPolicyOf, scanTree, SECRET_DENY_RULES, type TreeScan } from "./lane-guard.js";
import { sealInput } from "./lane-text.js";
import { ClaudeLane } from "./lane.js";

const QUICK_MODEL = "haiku";
const DEEP_MODEL = "sonnet";
const DEEP_TOOLS = ["Read", "Grep", "Glob"];
const DEEP_MAX_TURNS = "30";
const STREAM_ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
const PRIVACY_ARGS = ["--strict-mcp-config", "--no-session-persistence"];
const NO_PERSONAL_CONTEXT = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" };

export interface DeepScope {
  cwd: string;
  addDirs: readonly string[];
  scan?: TreeScan;
}

export interface LaneFactory {
  quick: (systemPrompt: string) => ClaudeLane;
  deep: (systemPrompt: string, scope: DeepScope) => Promise<ClaudeLane>;
}

export interface ClaudeCommand {
  bin: string;
  argsPrefix: readonly string[];
}

export const quickArgs = (systemPrompt: string): string[] => [
  ...STREAM_ARGS,
  "--model",
  QUICK_MODEL,
  "--effort",
  "low",
  "--tools",
  "",
  "--setting-sources",
  "",
  "--restricted",
  "--disallowedTools",
  ...SECRET_DENY_RULES,
  ...PRIVACY_ARGS,
  "--system-prompt",
  systemPrompt,
];

export const deepArgs = (systemPrompt: string, addDirs: readonly string[]): string[] => [
  ...STREAM_ARGS,
  "--model",
  DEEP_MODEL,
  "--effort",
  "low",
  "--permission-mode",
  "dontAsk",
  "--permission-prompts",
  "none",
  "--restricted",
  ...PRIVACY_ARGS,
  "--max-turns",
  DEEP_MAX_TURNS,
  "--tools",
  ...DEEP_TOOLS,
  "--allowedTools",
  ...DEEP_TOOLS,
  "--disallowedTools",
  ...ASK_DISALLOWED_TOOLS,
  ...SECRET_DENY_RULES,
  "--settings",
  shareSettingsJson(true),
  "--append-system-prompt",
  systemPrompt,
  ...addDirs.flatMap((dir) => ["--add-dir", dir]),
];

function laneEnv(): NodeJS.ProcessEnv {
  return { ...shareEnv(false, "meetings"), HUB_SKIP: "1" };
}

export async function deepLaunch(systemPrompt: string, scope: DeepScope): Promise<{ args: string[]; env: NodeJS.ProcessEnv; cwd: string }> {
  const policy = guardPolicyOf(scope.scan ?? (await scanTree([scope.cwd, ...scope.addDirs])), [config.dataDir]);
  return { args: deepArgs(sealInput(systemPrompt), scope.addDirs), env: { ...laneEnv(), HUB_GUARD_POLICY: JSON.stringify(policy) }, cwd: scope.cwd };
}

export function laneFactory(command: ClaudeCommand, quickCwd: string): LaneFactory {
  return {
    quick: (systemPrompt) => {
      mkdirSync(quickCwd, { recursive: true });
      return new ClaudeLane({ bin: command.bin, args: [...command.argsPrefix, ...quickArgs(sealInput(systemPrompt))], cwd: quickCwd, env: { ...laneEnv(), ...NO_PERSONAL_CONTEXT }, guard: null });
    },
    deep: async (systemPrompt, scope) => {
      const { args, env, cwd } = await deepLaunch(systemPrompt, scope);
      const guard = createStartupGuard(startupExpectations({ cwd, env, hooksViaSettings: true, guardHooks: true, strictMcpConfig: true, restricted: true }));
      return new ClaudeLane({ bin: command.bin, args: [...command.argsPrefix, ...args], cwd, env, guard });
    },
  };
}
