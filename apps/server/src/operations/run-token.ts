import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getAgentRun, listTokenRuns, setRunTokenHash } from "./store.js";
import type { AgentRunRecord } from "./types.js";

export const RUN_TOKEN_HEADER = "x-ops-run-token";
const TOKEN_BYTES = 32;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const hashRunToken = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

export function issueRunToken(runId: string): string {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  setRunTokenHash(runId, hashRunToken(token));
  return token;
}

export const revokeRunToken = (runId: string): void => setRunTokenHash(runId, null);

export function runOfToken(token: string | undefined): AgentRunRecord | null {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const presented = Buffer.from(hashRunToken(token), "hex");
  let matched: string | null = null;
  for (const candidate of listTokenRuns()) {
    const stored = Buffer.from(candidate.tokenHash, "hex");
    if (stored.length === presented.length && timingSafeEqual(stored, presented)) matched = candidate.id;
  }
  if (matched === null) return null;
  const run = getAgentRun(matched);
  return run && run.status === "analyzing" ? run : null;
}
