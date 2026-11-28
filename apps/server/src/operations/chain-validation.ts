import { parseSchedule } from "../routine-schedule.js";
import {
  CHAIN_DESCRIPTION_MAX,
  CHAIN_FAILURE_MODES,
  CHAIN_MAX_AGENTS_PER_STAGE,
  CHAIN_MAX_STAGES,
  CHAIN_NAME_MAX,
  CHAIN_STATES,
  type ChainConfig,
  type ChainFailureMode,
  type ChainState,
  type ChainStage,
} from "./types.js";
import { bad, object, requiredText } from "./validation.js";

export const DEFAULT_CHAIN_FAILURE_MODE: ChainFailureMode = "continue";

export const parseChainName = (value: unknown, path = "name"): string => requiredText(value, path, CHAIN_NAME_MAX).trim();

export function parseChainState(value: unknown, path = "state"): ChainState {
  return CHAIN_STATES.find((state) => state === value) ?? bad(`${path} must be one of: ${CHAIN_STATES.join(", ")}`);
}

function parseStages(value: unknown): ChainStage[] {
  if (!Array.isArray(value) || value.length === 0) return bad("config.stages must be a non-empty array");
  if (value.length > CHAIN_MAX_STAGES) return bad(`config.stages must have at most ${CHAIN_MAX_STAGES} stages`);
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const path = `config.stages[${index}]`;
    const stage = object(entry, path);
    if (!Array.isArray(stage.agents) || stage.agents.length === 0) return bad(`${path}.agents must be a non-empty array of agent ids`);
    if (stage.agents.length > CHAIN_MAX_AGENTS_PER_STAGE) return bad(`${path}.agents must have at most ${CHAIN_MAX_AGENTS_PER_STAGE} agents`);
    const agents = stage.agents.map((id, position) => {
      if (typeof id !== "string" || id.trim() === "") return bad(`${path}.agents[${position}] must be a non-empty string`);
      if (seen.has(id)) return bad(`${path}.agents[${position}]: agent "${id}" appears more than once in the chain`);
      seen.add(id);
      return id;
    });
    return { agents };
  });
}

const CONFIG_KEYS = ["description", "stages", "schedule", "onFailure"];

export function parseChainConfig(value: unknown): ChainConfig {
  const source = object(value, "config");
  for (const key of Object.keys(source)) {
    if (!CONFIG_KEYS.includes(key)) bad(`config.${key} is not a known field; the fields of a chain config are: ${CONFIG_KEYS.join(", ")}`);
  }
  let schedule: ChainConfig["schedule"] = null;
  if (source.schedule !== undefined && source.schedule !== null) {
    const parsed = parseSchedule(source.schedule);
    schedule = typeof parsed === "string" ? bad(parsed) : parsed;
  }
  let description: string | null = null;
  if (source.description !== undefined && source.description !== null) {
    if (typeof source.description !== "string") bad("config.description must be a string or null");
    const text = (source.description as string).trim();
    if (text.length > CHAIN_DESCRIPTION_MAX) bad(`config.description must be at most ${CHAIN_DESCRIPTION_MAX} characters`);
    description = text === "" ? null : text;
  }
  const onFailure =
    source.onFailure === undefined ? DEFAULT_CHAIN_FAILURE_MODE : (CHAIN_FAILURE_MODES.find((mode) => mode === source.onFailure) ?? bad(`config.onFailure must be one of: ${CHAIN_FAILURE_MODES.join(", ")}`));
  return { description, stages: parseStages(source.stages), schedule, onFailure };
}

export function parseChainConfigPatch(value: unknown, current: ChainConfig): ChainConfig {
  return parseChainConfig({ ...current, ...object(value, "config") });
}

export const chainAgentIds = (config: ChainConfig): string[] => config.stages.flatMap((stage) => stage.agents);

export function assertChainAgents(config: ChainConfig, usable: (id: string) => boolean): void {
  for (const id of chainAgentIds(config)) {
    if (!usable(id)) bad(`config.stages references unknown or archived agent "${id}"`);
  }
}
