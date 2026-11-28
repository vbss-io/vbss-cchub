import { credentialArgValues, credentialCommandValues, isObject } from "./validation.js";

export const MASK_HEADER = "x-cchub-mask-secrets";
export const MASK_HEADER_VALUE = "1";
export const ENV_SET = "[set]";
export const REDACTED = "[redacted]";

function maskToken(token: string, sensitive: ReadonlySet<string>): string {
  const equals = token.indexOf("=");
  if (equals > 0 && sensitive.has(token.slice(equals + 1))) return `${token.slice(0, equals + 1)}${REDACTED}`;
  return sensitive.has(token) ? REDACTED : token;
}

const maskArgs = (args: string[]): string[] => {
  const sensitive = new Set(credentialArgValues(args));
  return sensitive.size === 0 ? args : args.map((arg) => maskToken(arg, sensitive));
};

function maskCommand(command: string): string {
  const sensitive = new Set(credentialCommandValues(command));
  if (sensitive.size === 0) return command;
  return command
    .split(/(\s+)/)
    .map((part) => maskToken(part, sensitive))
    .join("");
}

const maskEnv = (env: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(env).map(([key, value]) => [key, typeof value === "string" && value !== "" ? ENV_SET : value]));

const isMcpConfig = (value: Record<string, unknown>): boolean => value.kind === "mcp" && isObject(value.env);

function maskConfig(config: Record<string, unknown>): Record<string, unknown> {
  const masked: Record<string, unknown> = { ...config, env: maskEnv(config.env as Record<string, unknown>) };
  if (Array.isArray(config.args) && config.args.every((arg) => typeof arg === "string")) masked.args = maskArgs(config.args as string[]);
  if (typeof config.command === "string") masked.command = maskCommand(config.command);
  return masked;
}

export function maskSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (!isObject(value)) return value;
  if (isMcpConfig(value)) return maskConfig(value);
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, maskSecrets(entry)]));
}
