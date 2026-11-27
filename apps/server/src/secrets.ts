const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;
export const NOT_SECRET_NAME = /(URL|PATH|DIR|SOCK|FILE|NAME|SCOPE|LABEL|PORT|TARGET|MODE|SHELL|REGION|TYPE|PROMPTS|SDK|PROJECT_ID)$/i;
const MIN_LENGTH = 12;
const REDACTED = "[redacted]";

export const isSecretEnvName = (name: string): boolean => SECRET_NAME.test(name) && !NOT_SECRET_NAME.test(name);

const URL_USERINFO = /[a-z][a-z0-9+.-]*:\/\/([^/\s?#]*)@/gi;

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function urlPasswords(value: string): string[] {
  const found: string[] = [];
  for (const match of value.matchAll(URL_USERINFO)) {
    const userinfo = match[1] as string;
    const colon = userinfo.indexOf(":");
    if (colon < 0) continue;
    const password = userinfo.slice(colon + 1);
    if (password === "") continue;
    found.push(password);
    const plain = decoded(password);
    if (plain !== password) found.push(plain);
  }
  return found;
}

export function envFileSecrets(entries: Record<string, string>): string[] {
  const found = new Set<string>();
  for (const [key, value] of Object.entries(entries)) {
    if (value === "") continue;
    if (isSecretEnvName(key)) found.add(value);
    const passwords = urlPasswords(value);
    if (passwords.length === 0) continue;
    found.add(value);
    for (const password of passwords) found.add(password);
  }
  return [...found];
}

let cached: string[] | null = null;

export function secretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const values = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    if (!value || value.length < MIN_LENGTH) continue;
    if (!isSecretEnvName(key)) continue;
    values.add(value);
  }
  return [...values].sort((a, b) => b.length - a.length);
}

function known(): string[] {
  if (!cached) cached = secretValues();
  return cached;
}

export function resetSecretCache(): void {
  cached = null;
}

export function redactSecrets(text: string): string {
  let out = text;
  for (const value of known()) if (out.includes(value)) out = out.split(value).join(REDACTED);
  return out;
}

export function redactBuffer(data: Buffer): Buffer {
  for (const value of known()) if (data.includes(value)) return Buffer.from(redactSecrets(data.toString("utf8")), "utf8");
  return data;
}

const RUN_SECRET_MIN_LENGTH = 6;
const PARTIAL_TAIL_MIN = 4;

export function runSecretValues(values: Iterable<string>): string[] {
  const unique = new Set<string>();
  for (const value of values) if (value.length >= RUN_SECRET_MIN_LENGTH) unique.add(value);
  return [...unique].sort((a, b) => b.length - a.length);
}

function scrubPartialTail(text: string, values: readonly string[]): string {
  for (const value of values) {
    for (let size = Math.min(value.length - 1, text.length); size >= PARTIAL_TAIL_MIN; size -= 1) {
      if (text.endsWith(value.slice(0, size))) return `${text.slice(0, text.length - size)}${REDACTED}`;
    }
  }
  return text;
}

function replaceValues(text: string, values: readonly string[]): string {
  let out = text;
  for (const value of values) if (out.includes(value)) out = out.split(value).join(REDACTED);
  return out;
}

export type TextRedactor = (text: string) => string;

export function createRunRedactor(values: readonly string[]): TextRedactor {
  const secrets = runSecretValues(values);
  return (text) => redactSecrets(scrubPartialTail(replaceValues(text, secrets), secrets));
}

export interface StreamRedactor {
  push: (text: string) => string;
  end: () => string;
}

function safeCut(text: string, values: readonly string[], cut: number): number {
  let at = cut;
  for (let moved = true; moved; ) {
    moved = false;
    for (const value of values) {
      let index = text.indexOf(value, Math.max(0, at - value.length + 1));
      while (index >= 0 && index < at) {
        if (index + value.length > at) {
          at = index;
          moved = true;
          break;
        }
        index = text.indexOf(value, index + 1);
      }
    }
  }
  return at;
}

export function createStreamRedactor(values: readonly string[]): StreamRedactor {
  const secrets = runSecretValues(values);
  const hold = secrets.length > 0 ? (secrets[0] as string).length - 1 : 0;
  let pending = "";
  return {
    push: (text) => {
      pending += text;
      const cut = safeCut(pending, secrets, Math.max(0, pending.length - hold));
      const ready = pending.slice(0, cut);
      pending = pending.slice(cut);
      return redactSecrets(replaceValues(ready, secrets));
    },
    end: () => {
      const rest = pending;
      pending = "";
      return redactSecrets(replaceValues(rest, secrets));
    },
  };
}
