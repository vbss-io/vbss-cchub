import { serverSecrets } from "./profile.js";
import { getSource } from "./store.js";
import { bad, credentialArgValues, credentialCommandValues, isObject, isSecretVariable } from "./validation.js";

export const MASK_HEADER = "x-cchub-mask-secrets";
export const MASK_HEADER_VALUE = "1";
export const ENV_SET = "[set]";
export const REDACTED = "[redacted]";
export const UNMASK_REFUSAL = "replace [set] with the real value, or keep secrets in the env file";

const MIN_ENV_SECRET = 6;
const MIN_SUBSTRING = 3;
const MAX_SCAN_CHARS = 4000;
const SECRET_NAME = /(key|token|secret|pass|pwd|auth|credential|bearer|cookie|cert)/i;
const SHORT_SECRET_FLAGS = new Set(["p", "k"]);
const ASSIGNMENT_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

const isSecretName = (name: string): boolean => {
  const plain = name.replace(/^-+/, "");
  return SECRET_NAME.test(plain) || SHORT_SECRET_FLAGS.has(plain.toLowerCase()) || isSecretVariable(plain.toUpperCase().replaceAll("-", "_"));
};

const isToken = (value: string): boolean => value === ENV_SET || value === REDACTED;

function redactKnown(piece: string, sensitive: readonly string[]): string {
  const equals = piece.indexOf("=");
  let out = piece;
  for (const value of sensitive) {
    if (value === "") continue;
    if (out === value) return REDACTED;
    if (equals > 0 && out.slice(equals + 1) === value) out = `${out.slice(0, equals + 1)}${REDACTED}`;
    else if (value.length >= MIN_SUBSTRING && out.includes(value)) out = out.split(value).join(REDACTED);
  }
  return out;
}

function maskPieces(pieces: readonly string[], known: readonly string[]): string[] {
  const sensitive = [...new Set(known)].sort((a, b) => b.length - a.length);
  const masked: string[] = [];
  let hideNext = false;
  for (const piece of pieces) {
    if (hideNext) {
      hideNext = false;
      if (!piece.startsWith("-")) {
        masked.push(REDACTED);
        continue;
      }
    }
    const equals = piece.indexOf("=");
    const name = equals < 0 ? piece : piece.slice(0, equals);
    if (piece.startsWith("-") && isSecretName(name)) {
      if (equals >= 0 && equals < piece.length - 1) masked.push(`${name}=${REDACTED}`);
      else {
        masked.push(piece);
        hideNext = equals < 0;
      }
      continue;
    }
    if (!piece.startsWith("-") && equals > 0 && equals < piece.length - 1 && ASSIGNMENT_NAME.test(name) && isSecretName(name)) {
      masked.push(`${name}=${REDACTED}`);
      continue;
    }
    masked.push(redactKnown(piece, sensitive));
  }
  return masked;
}

const stringsOf = (list: readonly unknown[]): string[] => list.map((item) => (typeof item === "string" ? item : ""));

function argsKnown(args: readonly unknown[]): string[] {
  const strings = stringsOf(args);
  return [...credentialArgValues(strings), ...serverSecrets({ args: strings })];
}

function commandKnown(command: string): string[] {
  return [...credentialCommandValues(command), ...serverSecrets({ command })];
}

function maskArgs(args: readonly unknown[], scope: readonly string[]): string[] {
  const masked = maskPieces(stringsOf(args), [...argsKnown(args), ...scope]);
  return masked.map((piece, index) => (typeof args[index] === "string" ? piece : REDACTED));
}

function maskCommand(command: string, scope: readonly string[]): string {
  const parts = command.split(/(\s+)/);
  const indexes = parts.flatMap((part, index) => (part === "" || /^\s+$/.test(part) ? [] : [index]));
  const masked = maskPieces(
    indexes.map((index) => parts[index] as string),
    [...commandKnown(command), ...scope],
  );
  indexes.forEach((index, position) => void (parts[index] = masked[position] as string));
  return parts.join("");
}

function maskEnv(env: unknown): unknown {
  if (!isObject(env)) return REDACTED;
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value === "" ? "" : typeof value === "string" ? ENV_SET : REDACTED]));
}

const isMcpConfig = (value: Record<string, unknown>): boolean => value.kind === "mcp" && !Object.hasOwn(value, "config");

function maskConfig(config: Record<string, unknown>, scope: readonly string[]): Record<string, unknown> {
  const masked: Record<string, unknown> = { ...config, env: maskEnv(config.env) };
  if (config.args !== undefined) masked.args = Array.isArray(config.args) ? maskArgs(config.args, scope) : REDACTED;
  if (config.command !== undefined) masked.command = typeof config.command === "string" ? maskCommand(config.command, scope) : REDACTED;
  if (config.envFile !== undefined && config.envFile !== null && typeof config.envFile !== "string") masked.envFile = REDACTED;
  return masked;
}

function envValues(config: unknown): string[] {
  if (!isObject(config) || !isObject(config.env)) return [];
  return Object.values(config.env).filter((value): value is string => typeof value === "string" && value.length >= MIN_ENV_SECRET && !isToken(value));
}

function storedEnvValues(sourceId: unknown): string[] {
  if (typeof sourceId !== "string") return [];
  const stored = getSource(sourceId);
  return stored ? envValues(stored.config) : [];
}

function scopeSecrets(node: Record<string, unknown>): string[] {
  const source = isObject(node.source) ? node.source : null;
  return [
    ...envValues(node.config),
    ...(isMcpConfig(node) ? envValues(node) : []),
    ...(source ? envValues(source.config) : []),
    ...storedEnvValues(node.sourceId ?? source?.id),
  ];
}

function redactLine(line: string, scope: readonly string[]): string {
  if (line.length < MIN_SUBSTRING) return line;
  let out = line;
  for (const value of [...new Set(scope)].sort((a, b) => b.length - a.length)) out = out.split(value).join(REDACTED);
  const pieces: string[] = [];
  for (let at = 0; at < out.length; at += MAX_SCAN_CHARS) pieces.push(out.slice(at, at + MAX_SCAN_CHARS));
  return pieces.map((piece) => maskCommand(piece, [])).join("");
}

export function redactText(text: string, scope: readonly string[] = []): string {
  return text.length < MIN_SUBSTRING ? text : text.split("\n").map((line) => redactLine(line, scope)).join("\n");
}

export function maskSecrets(value: unknown, inherited: readonly string[] = []): unknown {
  if (typeof value === "string") return redactText(value, inherited);
  if (Array.isArray(value)) return value.map((item) => maskSecrets(item, inherited));
  if (!isObject(value)) return value;
  const scope = [...inherited, ...scopeSecrets(value)];
  if (isMcpConfig(value)) return maskConfig(value, scope);
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, maskSecrets(entry, scope)]));
}

const refuse = (): never => bad(UNMASK_REFUSAL);

const storedStrings = (value: unknown): string[] | null => (Array.isArray(value) && value.every((item) => typeof item === "string") ? (value as string[]) : null);

function restorePieces(given: readonly string[], stored: readonly string[], known: readonly string[]): string[] {
  const maskedStored = maskPieces(stored, known);
  const used = new Set<number>();
  return given.map((piece, index) => {
    if (!piece.includes(REDACTED)) return piece;
    const candidates = maskedStored.flatMap((masked, at) => (masked === piece && !used.has(at) ? [at] : []));
    const at = candidates.includes(index) ? index : candidates[0];
    if (at === undefined) return refuse();
    used.add(at);
    return stored[at] as string;
  });
}

function restoreEnv(env: unknown, stored: Record<string, unknown> | null): unknown {
  const current = stored && isObject(stored.env) ? stored.env : null;
  if (isToken(env as string)) return current ?? refuse();
  if (!isObject(env)) return env;
  return Object.fromEntries(
    Object.entries(env).map(([key, value]) => {
      if (typeof value !== "string" || !isToken(value)) return [key, value];
      const previous = current?.[key];
      return [key, typeof previous === "string" && !isToken(previous) ? previous : refuse()];
    }),
  );
}

export function unmaskConfig(incoming: unknown, stored: unknown): unknown {
  if (!isObject(incoming) || !isMcpConfig(incoming)) return incoming;
  const previous = isObject(stored) && isMcpConfig(stored) ? stored : null;
  const scope = previous ? envValues(previous) : [];
  const out: Record<string, unknown> = { ...incoming };
  if (incoming.env !== undefined) out.env = restoreEnv(incoming.env, previous);
  if (incoming.envFile === REDACTED) out.envFile = typeof previous?.envFile === "string" ? previous.envFile : refuse();
  if (incoming.args === REDACTED) out.args = storedStrings(previous?.args) ?? refuse();
  else if (Array.isArray(incoming.args)) {
    const given = incoming.args.map((item) => (typeof item === "string" ? item : refuse()));
    out.args = given.some((piece) => piece.includes(REDACTED)) ? restorePieces(given, storedStrings(previous?.args) ?? refuse(), [...argsKnown(storedStrings(previous?.args) ?? []), ...scope]) : given;
  }
  if (incoming.command === REDACTED) out.command = typeof previous?.command === "string" ? previous.command : refuse();
  else if (typeof incoming.command === "string" && incoming.command.includes(REDACTED)) {
    const storedCommand = typeof previous?.command === "string" ? previous.command : refuse();
    const split = (text: string): string[] => text.split(/\s+/).filter((part) => part !== "");
    const restored = restorePieces(split(incoming.command), split(storedCommand), [...commandKnown(storedCommand), ...scope]);
    const parts = incoming.command.split(/(\s+)/);
    let next = 0;
    out.command = parts.map((part) => (part === "" || /^\s+$/.test(part) ? part : (restored[next++] as string))).join("");
  }
  return out;
}
