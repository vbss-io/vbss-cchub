import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import type { CatalogAsset } from "../../src/meetings/catalog.js";
import { commandLine, type EngineEvent, type EngineExit, type EngineLaunch, type EngineListeners, type EngineStarter } from "../../src/meetings/engine.js";

export const fakeClaude = fileURLToPath(new URL("./meetings-fake-claude.mjs", import.meta.url));
export const fakeEngine = fileURLToPath(new URL("./meetings-fake-engine.mjs", import.meta.url));

export const digest = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

export interface ZipInput {
  name: string;
  data: Buffer;
  stored?: boolean;
}

export function buildZip(files: ZipInput[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const packed = file.stored ? file.data : deflateRawSync(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(file.stored ? 0 : 8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(file.stored ? 0 : 8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(file.data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export const dllA = Buffer.from("first fake library ".repeat(50));
export const dllB = Buffer.from("second fake library");
export const speechBytes = Buffer.from("fake speech model ".repeat(100));
export const vadBytes = Buffer.from("fake vad model");

export const engineZip = buildZip([
  { name: "Release/parakeet.dll", data: dllA },
  { name: "Release/ggml.dll", data: dllB, stored: true },
  { name: "Release/whisper-cli.exe", data: Buffer.from("not wanted") },
  { name: "../../escape.dll", data: Buffer.from("traversal") },
  { name: "Release/../../escape2.dll", data: Buffer.from("traversal") },
]);

export function fakeCatalog(zip: Buffer = engineZip): CatalogAsset[] {
  const base = { publisher: "test", license: "MIT", version: "v1" };
  return [
    {
      ...base,
      id: "engine",
      name: "engine",
      url: "https://github.com/test/engine.zip",
      sizeBytes: zip.length,
      sha256: digest(zip),
      fileName: "engine.zip",
      extract: [
        { name: "parakeet.dll", sha256: digest(dllA) },
        { name: "ggml.dll", sha256: digest(dllB) },
      ],
    },
    { ...base, id: "speech", name: "speech", url: "https://huggingface.co/test/speech.bin", sizeBytes: speechBytes.length, sha256: digest(speechBytes), fileName: "speech.bin", extract: null },
    { ...base, id: "vad", name: "vad", url: "https://huggingface.co/test/vad.bin", sizeBytes: vadBytes.length, sha256: digest(vadBytes), fileName: "vad.bin", extract: null },
  ];
}

export const catalogBodies: Record<string, Buffer> = {
  "https://github.com/test/engine.zip": engineZip,
  "https://huggingface.co/test/speech.bin": speechBytes,
  "https://huggingface.co/test/vad.bin": vadBytes,
};

export const servingFetch =
  (bodies: Record<string, Buffer> = catalogBodies) =>
  async (url: string): Promise<Response> => {
    const body = bodies[url];
    return body ? new Response(new Uint8Array(body), { status: 200 }) : new Response("missing", { status: 404 });
  };

export const runtimeDll = Buffer.from("fake runtime library ".repeat(40));
export const voiceModelBytes = Buffer.from("fake voice model ".repeat(30));
export const runtimeZip = buildZip([
  { name: "onnxruntime-win-x64/lib/onnxruntime.dll", data: runtimeDll },
  { name: "onnxruntime-win-x64/lib/onnxruntime_providers_shared.dll", data: Buffer.from("not wanted") },
]);

export function voiceCatalog(): CatalogAsset[] {
  const base = { publisher: "test", license: "MIT", version: "v1", optional: true };
  return [
    ...fakeCatalog(),
    {
      ...base,
      id: "voice-runtime",
      name: "speech runtime",
      url: "https://github.com/test/runtime.zip",
      sizeBytes: runtimeZip.length,
      sha256: digest(runtimeZip),
      fileName: "runtime.zip",
      extract: [{ name: "onnxruntime.dll", sha256: digest(runtimeDll) }],
      folder: "voice-runtime",
      archiveFolder: "onnxruntime-win-x64/lib/",
    },
    { ...base, id: "voice-model", name: "voice model", url: "https://github.com/test/voice.onnx", sizeBytes: voiceModelBytes.length, sha256: digest(voiceModelBytes), fileName: "voice.onnx", extract: null },
  ];
}

export const voiceBodies: Record<string, Buffer> = {
  ...catalogBodies,
  "https://github.com/test/runtime.zip": runtimeZip,
  "https://github.com/test/voice.onnx": voiceModelBytes,
};

export function tempFolder(prefix: string): { path: string; remove: () => void } {
  const path = mkdtempSync(join(tmpdir(), prefix));
  return { path, remove: () => rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }) };
}

export function makeWorkspace(root: string): { repo: string; context: string } {
  const context = join(root, "pilot");
  const repo = join(root, "repo-a");
  mkdirSync(context, { recursive: true });
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(root, "pilot.code-workspace"), JSON.stringify({ folders: [{ path: "pilot" }, { path: "repo-a" }] }));
  return { repo, context };
}

export interface ClaudeRecord {
  pid: number;
  model: string;
  lane?: "answer" | "deep" | "text";
  kind: "spawn" | "turn";
  argv?: string[];
  cwd?: string;
  env?: Record<string, string | null>;
  prompt?: string;
  system?: string;
}

export const readRecords = <T>(path: string): T[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as T)
    : [];

export class FakeEngine {
  readonly commands: string[] = [];
  flush: EngineEvent[] = [];
  holdStop: Promise<void> | null = null;
  exited = false;
  private clock = 0;
  private heard = 0;

  constructor(
    readonly launch: EngineLaunch,
    private readonly listeners: EngineListeners,
  ) {}

  emit(event: EngineEvent): void {
    this.listeners.event(event);
  }

  ready(): void {
    this.emit({ type: "ready", loadMs: 1 });
  }

  say(channel: "me" | "others", text: string, at?: number, lengthMs = 1000): number {
    this.clock = at ?? this.clock + 10_000;
    this.heard += 1;
    this.emit({ type: "segment", segmentId: this.heard, channel, startMs: this.clock, endMs: this.clock + lengthMs, text, sttMs: 100, queueMs: 50 });
    return this.heard;
  }

  voices(...labels: [segmentId: number, voice: number | null][]): void {
    this.emit({ type: "voices", labels });
  }

  exit(exit: EngineExit): void {
    if (this.exited) return;
    this.exited = true;
    this.listeners.exit(exit);
  }

  async stop(): Promise<void> {
    this.commands.push("stop");
    await this.holdStop;
    for (const event of this.flush) this.emit(event);
    this.emit({ type: "stopped" });
    this.exit({ code: 0, error: null });
  }

  kill(): void {
    this.commands.push("kill");
    this.exit({ code: null, error: null });
  }
}

export function fakeStarter(): { start: EngineStarter; engines: FakeEngine[] } {
  const engines: FakeEngine[] = [];
  return {
    engines,
    start: (launch, listeners) => {
      const engine = new FakeEngine(launch, listeners);
      engines.push(engine);
      return {
        pause: () => void engine.commands.push("pause"),
        resume: () => void engine.commands.push("resume"),
        tell: (command) => void engine.commands.push(commandLine(command)),
        stop: () => engine.stop(),
        kill: () => engine.kill(),
      };
    },
  };
}

export async function until<T>(probe: () => T | null | undefined | false, label: string, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
