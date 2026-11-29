const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;
export const NOT_SECRET_NAME = /(URL|PATH|DIR|SOCK|FILE|NAME|SCOPE|LABEL|PORT|TARGET|MODE|SHELL|REGION|TYPE|PROMPTS|SDK|PROJECT_ID)$/i;
const MIN_LENGTH = 12;
const REDACTED = "[redacted]";

const PAT_OR_PASSPHRASE = /(_PAT$|PASSPHRASE)/i;
const PASS_OR_PWD_ENDING = /(^|_)(PAT|PASS|PWD)$/i;

export const baseSecretName = (name: string): boolean =>
  (SECRET_NAME.test(name) && !NOT_SECRET_NAME.test(name)) || (PAT_OR_PASSPHRASE.test(name) && !NOT_SECRET_NAME.test(name)) || PASS_OR_PWD_ENDING.test(name);

export const PLAIN_WORD_SEQUENCES: readonly (readonly string[])[] = [
  ["KEYVAULT"],
  ["KEYVAULTS"],
  ["KEY", "VAULT"],
  ["KEY", "VAULTS"],
  ["KEY", "EVENT"],
  ["KEY", "EVENTS"],
  ["KEYWORD"],
  ["KEYWORDS"],
  ["KEYBOARD"],
  ["KEYSPACE"],
  ["AUTH", "SOURCE"],
  ["AUTH", "MODE"],
  ["AUTH", "TYPE"],
  ["AUTH", "URL"],
  ["AUTH", "METHOD"],
  ["AUTHOR"],
  ["AUTHORS"],
  ["MONKEY"],
  ["MONKEYS"],
];

const QUALIFIES_A_KEY = new Set(["API", "ACCESS", "PRIVATE", "SECRET", "SIGNING", "ENCRYPTION", "MASTER", "SSH", "LICENSE", "SERVICE", "ACCOUNT", "CLIENT", "STORAGE", "SHARED"]);
const SNAKE_NAME = /^[A-Za-z0-9_]+$/;
const PLAIN_SEGMENT = "X";

function plainSequenceAt(segments: readonly string[], at: number): readonly string[] | undefined {
  const found = PLAIN_WORD_SEQUENCES.filter((sequence) => sequence.every((word, offset) => segments[at + offset] === word)).sort((a, b) => b.length - a.length)[0];
  if (found === undefined) return undefined;
  if (found[0] === "KEY" && at > 0 && QUALIFIES_A_KEY.has(segments[at - 1] as string)) return undefined;
  return found;
}

function withPlainSegmentsBlanked(segments: readonly string[]): string[] {
  const out: string[] = [];
  for (let at = 0; at < segments.length; ) {
    const sequence = plainSequenceAt(segments, at);
    if (sequence === undefined) {
      out.push(segments[at] as string);
      at += 1;
    } else {
      sequence.forEach(() => out.push(PLAIN_SEGMENT));
      at += sequence.length;
    }
  }
  return out;
}

const PLACEHOLDER = /<([^<>]*)>/g;

export function isSecretKeyName(name: string): boolean {
  if ([...name.matchAll(PLACEHOLDER)].some((match) => SECRET_NAME.test(match[1] as string))) return true;
  const plain = name.replace(PLACEHOLDER, PLAIN_SEGMENT).replace(/[<>]/g, "");
  if (!baseSecretName(plain)) return false;
  const singleCase = plain === plain.toUpperCase() || plain === plain.toLowerCase();
  if (!SNAKE_NAME.test(plain) || !singleCase) return true;
  return baseSecretName(withPlainSegmentsBlanked(plain.toUpperCase().split("_")).join("_"));
}

export const isSecretEnvName = (name: string): boolean => SECRET_NAME.test(name) && !NOT_SECRET_NAME.test(name);

const URL_SCHEME = /[a-z][a-z0-9+.-]*:\/\//gi;
const CREDENTIAL_JSON = /"(private_key|client_secret)"\s*:/;
const CREDENTIAL_FIELDS = ["private_key", "client_secret"];

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function urlPasswords(value: string): string[] {
  const found: string[] = [];
  const starts = [...value.matchAll(URL_SCHEME)].map((match) => ({ from: (match.index ?? 0) + match[0].length, scheme: match.index ?? 0 }));
  starts.forEach((start, index) => {
    const limit = starts[index + 1]?.scheme ?? value.length;
    const chunk = value.slice(start.from, limit).split(/\s/, 1)[0] as string;
    const at = chunk.lastIndexOf("@");
    if (at < 0) return;
    const userinfo = chunk.slice(0, at);
    const colon = userinfo.indexOf(":");
    if (colon < 0 || userinfo.slice(0, colon).includes("/")) return;
    const password = userinfo.slice(colon + 1);
    if (password === "") return;
    found.push(password);
    const plain = decoded(password);
    if (plain !== password) found.push(plain);
  });
  return found;
}

function credentialFields(value: string): string[] {
  if (!CREDENTIAL_JSON.test(value)) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null) return [];
    return CREDENTIAL_FIELDS.map((field) => (parsed as Record<string, unknown>)[field]).filter((entry): entry is string => typeof entry === "string" && entry !== "");
  } catch {
    return [];
  }
}

const holdsCredential = (value: string): boolean => value.includes("-----BEGIN") || CREDENTIAL_JSON.test(value);

export function envFileSecrets(entries: Record<string, string>): string[] {
  const found = new Set<string>();
  for (const [key, value] of Object.entries(entries)) {
    if (value === "") continue;
    if (isSecretKeyName(key) || holdsCredential(value)) found.add(value);
    for (const field of credentialFields(value)) found.add(field);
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
