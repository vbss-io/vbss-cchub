import { createHash } from "node:crypto";
import { open, rm, type FileHandle } from "node:fs/promises";
import { ALLOWED_HOST_SUFFIXES } from "./catalog.js";

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class DownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DownloadError";
  }
}

export interface DownloadRequest {
  fetch: FetchLike;
  url: string;
  target: string;
  sizeBytes: number;
  sha256: string;
  signal: AbortSignal;
  idleTimeoutMs: number;
  onProgress: (receivedBytes: number) => void;
}

export function isAllowedUrl(url: URL): boolean {
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(new DownloadError("aborted"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function follow(request: DownloadRequest, signal: AbortSignal): Promise<Response> {
  let url = new URL(request.url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isAllowedUrl(url)) throw new DownloadError(`refused to download from ${url.protocol}//${url.host}`);
    const response = await untilAborted(request.fetch(url.href, { redirect: "manual", signal, headers: { "accept-encoding": "identity" } }), signal);
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get("location");
    if (!location) throw new DownloadError("the server sent a redirect without a location");
    url = new URL(location, url);
  }
  throw new DownloadError("too many redirects");
}

function failureText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return err.cause instanceof Error ? `${err.message} (${err.cause.message})` : err.message;
}

export async function downloadVerified(request: DownloadRequest): Promise<void> {
  const stalled = new AbortController();
  const signal = AbortSignal.any([request.signal, stalled.signal]);
  let timer: NodeJS.Timeout | null = null;
  const arm = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(), request.idleTimeoutMs);
  };
  let file: FileHandle | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    arm();
    const response = await follow(request, signal);
    if (response.status !== 200 || !response.body) throw new DownloadError(`the server answered ${response.status}`);
    reader = response.body.getReader();
    if (Number(response.headers.get("content-length") ?? 0) > request.sizeBytes) throw new DownloadError("the download is larger than expected");
    file = await open(request.target, "wx");
    const hash = createHash("sha256");
    let received = 0;
    for (;;) {
      const chunk = await untilAborted(reader.read(), signal);
      if (chunk.done) break;
      received += chunk.value.byteLength;
      if (received > request.sizeBytes) throw new DownloadError("the download is larger than expected");
      hash.update(chunk.value);
      await file.writeFile(chunk.value);
      arm();
      request.onProgress(received);
    }
    if (received !== request.sizeBytes) throw new DownloadError(`the download is incomplete (${received} of ${request.sizeBytes} bytes)`);
    if (hash.digest("hex") !== request.sha256) throw new DownloadError("the checksum of the download does not match");
    await file.sync();
    await file.close();
    file = null;
  } catch (err) {
    await file?.close().catch(() => undefined);
    await reader?.cancel().catch(() => undefined);
    await rm(request.target, { force: true });
    if (request.signal.aborted) throw new DownloadError("the download was cancelled");
    if (stalled.signal.aborted) throw new DownloadError("the download stalled");
    if (err instanceof DownloadError) throw err;
    throw new DownloadError(`the download failed: ${failureText(err)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
