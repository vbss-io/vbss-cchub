import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ARCHIVE_FOLDER, type CatalogAsset, type CatalogFile } from "./catalog.js";
import { downloadVerified, type FetchLike } from "./download.js";
import type { AssetId, AssetState, MeetingAsset } from "./types.js";
import { readZipEntries } from "./zip.js";

const IDLE_TIMEOUT_MS = 60_000;
const PROGRESS_INTERVAL_MS = 500;
const RENAME_ATTEMPTS = 10;
const RENAME_RETRY_MS = 100;
const RETRYABLE_RENAME = new Set(["EPERM", "EACCES", "EBUSY"]);
const HASH_CHUNK_BYTES = 4 * 1024 * 1024;

export interface AssetManagerOptions {
  root: string;
  catalog: readonly CatalogAsset[];
  fetch: FetchLike;
  now: () => number;
  onChange: () => void;
  idleTimeoutMs?: number;
  hash?: (path: string) => Promise<string>;
}

interface Slot {
  asset: CatalogAsset;
  state: AssetState | "unchecked";
  receivedBytes: number;
  error: string | null;
}

interface Verdict {
  state: "ready" | "missing" | "invalid";
  error: string | null;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: HASH_CHUNK_BYTES })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (attempt >= RENAME_ATTEMPTS || !RETRYABLE_RENAME.has(code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_MS));
    }
  }
}

const isOptional = (asset: CatalogAsset): boolean => asset.optional === true;

const discard = (path: string): Promise<void> => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

export class AssetManager {
  private readonly slots: Slot[];
  private job: { controller: AbortController; done: Promise<void>; optional: boolean } | null = null;
  private checking: Promise<ReadonlyMap<AssetId, Verdict>> | null = null;
  private verifying = false;
  private lastProgress = 0;

  constructor(private readonly options: AssetManagerOptions) {
    this.slots = options.catalog.map((asset) => ({
      asset,
      state: existsSync(this.installPath(asset)) ? "unchecked" : "missing",
      receivedBytes: 0,
      error: null,
    }));
  }

  installPath(asset: CatalogAsset): string {
    return asset.extract ? join(this.options.root, asset.folder ?? "engine", asset.version) : join(this.options.root, "models", asset.fileName);
  }

  pathOf(id: AssetId): string {
    const slot = this.slots.find((item) => item.asset.id === id);
    if (!slot) throw new Error(`unknown asset ${id}`);
    return this.installPath(slot.asset);
  }

  snapshot(): MeetingAsset[] {
    this.checkUnknown();
    return this.slots.map(({ asset, state, receivedBytes, error }) => ({
      id: asset.id,
      name: asset.name,
      publisher: asset.publisher,
      license: asset.license,
      version: asset.version,
      url: asset.url,
      sizeBytes: asset.sizeBytes,
      sha256: asset.sha256,
      optional: isOptional(asset),
      state: state === "unchecked" ? "verifying" : state,
      receivedBytes: state === "ready" ? asset.sizeBytes : receivedBytes,
      error,
    }));
  }

  ready(): boolean {
    return this.slots.every((slot) => isOptional(slot.asset) || slot.state === "ready");
  }

  optionalReady(): boolean {
    const optional = this.slots.filter((slot) => isOptional(slot.asset));
    return optional.length > 0 && optional.every((slot) => slot.state === "ready");
  }

  async verifyAll(): Promise<boolean> {
    if (this.downloadingRequired()) return false;
    this.verifying = true;
    try {
      const underway = await this.checking;
      const verdicts: [Slot, Verdict][] = [];
      for (const slot of this.librariesLast()) {
        if (this.inJob(slot)) continue;
        const reused = slot.asset.extract ? undefined : underway?.get(slot.asset.id);
        verdicts.push([slot, reused ?? (await this.inspect(slot.asset))]);
      }
      if (this.downloadingRequired()) return false;
      for (const [slot, verdict] of verdicts) if (!this.inJob(slot)) this.apply(slot, verdict);
    } finally {
      this.verifying = false;
    }
    this.options.onChange();
    return this.ready();
  }

  install(optional = false): void {
    if (this.job) return;
    const pending = this.slots.filter((slot) => isOptional(slot.asset) === optional && slot.state !== "ready");
    if (pending.length === 0) return;
    for (const slot of pending) Object.assign(slot, { state: "downloading", receivedBytes: 0, error: null });
    const controller = new AbortController();
    const done = this.run(pending, controller.signal).finally(() => {
      this.job = null;
    });
    this.job = { controller, done, optional };
    this.options.onChange();
  }

  async cancel(): Promise<void> {
    const job = this.job;
    if (!job) return;
    job.controller.abort();
    await job.done;
  }

  async idle(): Promise<void> {
    await this.job?.done;
    await this.checking;
  }

  private downloadingRequired(): boolean {
    return this.job !== null && !this.job.optional;
  }

  private inJob(slot: Slot): boolean {
    return this.job !== null && isOptional(slot.asset) === this.job.optional;
  }

  private apply(slot: Slot, verdict: Verdict): void {
    slot.state = verdict.state;
    slot.error = verdict.error;
    slot.receivedBytes = 0;
  }

  private librariesLast(): Slot[] {
    return [...this.slots].sort((a, b) => Number(a.asset.extract !== null) - Number(b.asset.extract !== null));
  }

  private checkUnknown(): void {
    if (this.job || this.checking || this.verifying) return;
    const unknown = this.librariesLast().filter((slot) => slot.state === "unchecked");
    if (unknown.length === 0) return;
    this.checking = (async () => {
      const verdicts = new Map<AssetId, Verdict>();
      for (const slot of unknown) {
        const verdict = await this.inspect(slot.asset);
        verdicts.set(slot.asset.id, verdict);
        if (slot.state === "unchecked") this.apply(slot, verdict);
      }
      return verdicts;
    })().finally(() => {
      this.checking = null;
      this.options.onChange();
    });
  }

  private async inspect(asset: CatalogAsset): Promise<Verdict> {
    const path = this.installPath(asset);
    if (!existsSync(path)) return { state: "missing", error: null };
    try {
      const problem = asset.extract ? await this.inspectFolder(path, asset.extract, asset.folder ?? "engine") : await this.inspectFile(path, asset);
      return problem ? { state: "invalid", error: problem } : { state: "ready", error: null };
    } catch (err) {
      return { state: "invalid", error: `could not verify: ${messageOf(err)}` };
    }
  }

  private digest(path: string): Promise<string> {
    return (this.options.hash ?? sha256File)(path);
  }

  private async inspectFile(path: string, asset: CatalogAsset): Promise<string | null> {
    if ((await stat(path)).size !== asset.sizeBytes) return `${asset.fileName} does not have the expected size`;
    return (await this.digest(path)) === asset.sha256 ? null : `${asset.fileName} does not match its checksum`;
  }

  private async inspectFolder(folder: string, files: readonly CatalogFile[], kind: string): Promise<string | null> {
    const present = await readdir(folder);
    const listed = new Set(files.map((file) => file.name));
    const stranger = present.find((name) => !listed.has(name));
    if (stranger) return `unexpected file in the ${kind} folder: ${stranger}`;
    for (const file of files) {
      if (!present.includes(file.name)) return `${file.name} is missing`;
      if ((await this.digest(join(folder, file.name))) !== file.sha256) return `${file.name} does not match its checksum`;
    }
    return null;
  }

  private async run(pending: Slot[], signal: AbortSignal): Promise<void> {
    try {
      await this.clearLeftovers();
      for (const slot of pending) {
        if (signal.aborted) break;
        await this.installOne(slot, signal);
      }
    } catch (err) {
      for (const slot of pending) {
        if (slot.state !== "ready") Object.assign(slot, { state: "invalid", error: `installation failed: ${messageOf(err)}` });
      }
    }
    if (signal.aborted) {
      for (const slot of pending) {
        if (slot.state === "ready") continue;
        Object.assign(slot, { state: existsSync(this.installPath(slot.asset)) ? "unchecked" : "missing", receivedBytes: 0, error: null });
      }
    }
    this.options.onChange();
  }

  private async installOne(slot: Slot, signal: AbortSignal): Promise<void> {
    try {
      const current = await this.inspect(slot.asset);
      if (current.state !== "ready") await this.acquire(slot, signal);
      this.apply(slot, { state: "ready", error: null });
    } catch (err) {
      if (signal.aborted) return;
      this.apply(slot, { state: "invalid", error: messageOf(err) });
    }
    this.options.onChange();
  }

  private async acquire(slot: Slot, signal: AbortSignal): Promise<void> {
    const { asset } = slot;
    const quarantine = join(this.options.root, "quarantine");
    await mkdir(quarantine, { recursive: true });
    const part = join(quarantine, `${asset.fileName}.${randomUUID()}.part`);
    try {
      slot.state = "downloading";
      await downloadVerified({
        fetch: this.options.fetch,
        url: asset.url,
        target: part,
        sizeBytes: asset.sizeBytes,
        sha256: asset.sha256,
        signal,
        idleTimeoutMs: this.options.idleTimeoutMs ?? IDLE_TIMEOUT_MS,
        onProgress: (received) => this.progress(slot, received),
      });
      slot.state = "verifying";
      this.options.onChange();
      if (asset.extract) await this.unpack(asset, asset.extract, part, signal);
      else {
        await mkdir(join(this.options.root, "models"), { recursive: true });
        signal.throwIfAborted();
        await renameWithRetry(part, this.installPath(asset));
      }
    } finally {
      await discard(part);
    }
  }

  private async unpack(asset: CatalogAsset, files: readonly CatalogFile[], archive: string, signal: AbortSignal): Promise<void> {
    const inside = asset.archiveFolder ?? ARCHIVE_FOLDER;
    const entries = await readZipEntries(await readFile(archive), files.map((file) => `${inside}${file.name}`));
    const folder = this.installPath(asset);
    const engines = dirname(folder);
    const staging = join(engines, `.staging-${randomUUID()}`);
    const retired = join(engines, `.old-${randomUUID()}`);
    try {
      await mkdir(staging, { recursive: true });
      for (const file of files) {
        const data = entries.get(`${inside}${file.name}`) as Buffer;
        if (createHash("sha256").update(data).digest("hex") !== file.sha256) throw new Error(`${file.name} in the archive does not match its checksum`);
        await writeFile(join(staging, file.name), data);
      }
      signal.throwIfAborted();
      if (existsSync(folder)) await renameWithRetry(folder, retired);
      await renameWithRetry(staging, folder);
    } finally {
      await discard(staging);
      await discard(retired);
    }
  }

  private progress(slot: Slot, received: number): void {
    slot.receivedBytes = received;
    const now = this.options.now();
    if (now - this.lastProgress < PROGRESS_INTERVAL_MS) return;
    this.lastProgress = now;
    this.options.onChange();
  }

  private async clearLeftovers(): Promise<void> {
    const sweep = async (folder: string, leftover: (name: string) => boolean): Promise<void> => {
      if (!existsSync(folder)) return;
      for (const name of await readdir(folder)) if (leftover(name)) await discard(join(folder, name));
    };
    await sweep(join(this.options.root, "quarantine"), (name) => name.endsWith(".part"));
    const folders = new Set(this.slots.filter((slot) => slot.asset.extract).map((slot) => dirname(this.installPath(slot.asset))));
    for (const folder of folders) await sweep(folder, (name) => name.startsWith(".staging-") || name.startsWith(".old-"));
  }
}
