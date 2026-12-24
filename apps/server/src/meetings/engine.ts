import { spawn, type ChildProcess } from "node:child_process";
import type { MeetingChannel } from "./types.js";

const MAX_LINE_CHARS = 200_000;
const MAX_TEXT_CHARS = 4000;
const MAX_STDERR_CHARS = 2000;
export const MAX_VOICE = 9999;

export type VoiceLabel = readonly [segmentId: number, voice: number | null];

export type EngineEvent =
  | { type: "ready"; loadMs: number }
  | { type: "level"; channel: MeetingChannel; rms: number }
  | { type: "segment"; segmentId: number | null; channel: MeetingChannel; startMs: number; endMs: number; text: string; sttMs: number; queueMs: number }
  | { type: "voices"; labels: VoiceLabel[] }
  | { type: "warning"; code: string; message: string }
  | { type: "error"; code: string; message: string }
  | { type: "stopped" };

export type VoiceCommand =
  | { type: "keep"; voice: number }
  | { type: "join"; from: number; into: number }
  | { type: "line"; segmentId: number; voice: number }
  | { type: "split"; segmentId: number };

export function commandLine(command: VoiceCommand): string {
  switch (command.type) {
    case "keep":
      return `keep ${command.voice}`;
    case "join":
      return `join ${command.from} ${command.into}`;
    case "line":
      return `line ${command.segmentId} ${command.voice}`;
    case "split":
      return `split ${command.segmentId}`;
  }
}

export interface EngineExit {
  code: number | null;
  error: string | null;
}

export interface EngineListeners {
  event: (event: EngineEvent) => void;
  exit: (exit: EngineExit) => void;
}

export interface EngineHandle {
  pause: () => void;
  resume: () => void;
  tell: (command: VoiceCommand) => void;
  stop: (timeoutMs: number) => Promise<void>;
  kill: () => void;
}

export interface EngineLaunch {
  engineDir: string;
  model: string;
  vad: string;
  mic: boolean;
  system: boolean;
  voices?: VoiceFiles | null;
}

export interface VoiceFiles {
  runtime: string;
  model: string;
}

export interface EngineCommand {
  bin: string;
  argsPrefix: readonly string[];
}

export type EngineStarter = (launch: EngineLaunch, listeners: EngineListeners) => EngineHandle;

type Json = Record<string, unknown>;

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isChannel = (value: unknown): value is MeetingChannel => value === "me" || value === "others";
const textOf = (value: unknown): string => (typeof value === "string" ? value.slice(0, MAX_TEXT_CHARS) : "");
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isVoice = (value: unknown): value is number | null => value === null || (isId(value) && value >= 1 && value <= MAX_VOICE);

function voiceLabels(pairs: readonly unknown[]): EngineEvent | null {
  const labels = pairs.flatMap((pair): VoiceLabel[] => {
    if (!Array.isArray(pair)) return [];
    const [segmentId, voice] = pair as unknown[];
    return isId(segmentId) && isVoice(voice) ? [[segmentId, voice]] : [];
  });
  return labels.length > 0 ? { type: "voices", labels } : null;
}

export function parseEngineLine(line: string): EngineEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const event = raw as Json;
  switch (event.type) {
    case "ready":
      return { type: "ready", loadMs: isCount(event.loadMs) ? event.loadMs : 0 };
    case "level":
      return isChannel(event.channel) && isCount(event.rms) ? { type: "level", channel: event.channel, rms: Math.min(event.rms, 1) } : null;
    case "segment": {
      const text = textOf(event.text).trim();
      if (!isChannel(event.channel) || !isCount(event.startMs) || !isCount(event.endMs) || text === "") return null;
      return {
        type: "segment",
        segmentId: isId(event.id) ? event.id : null,
        channel: event.channel,
        startMs: event.startMs,
        endMs: event.endMs,
        text,
        sttMs: isCount(event.sttMs) ? event.sttMs : 0,
        queueMs: isCount(event.queueMs) ? event.queueMs : 0,
      };
    }
    case "voice":
      return voiceLabels([[event.segmentId, event.voice]]);
    case "voices":
      return Array.isArray(event.labels) ? voiceLabels(event.labels) : null;
    case "warning":
    case "error":
      return { type: event.type, code: textOf(event.code), message: textOf(event.message) };
    case "stopped":
      return { type: "stopped" };
    default:
      return null;
  }
}

export function engineArgs(launch: EngineLaunch): string[] {
  const args = ["run", "--engine-dir", launch.engineDir, "--model", launch.model, "--vad", launch.vad];
  if (launch.mic) args.push("--mic");
  if (launch.system) args.push("--system");
  if (launch.system && launch.voices) args.push("--voices-runtime", launch.voices.runtime, "--voices-model", launch.voices.model);
  return args;
}

export function engineStarter(command: EngineCommand, cwd: string): EngineStarter {
  return (launch, listeners) => {
    const child: ChildProcess = spawn(command.bin, [...command.argsPrefix, ...engineArgs(launch)], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    });
    let buffer = "";
    let stderr = "";
    let ended = false;
    let markEnded: () => void = () => undefined;
    const over = new Promise<void>((resolve) => {
      markEnded = resolve;
    });
    const finish = (exit: EngineExit): void => {
      if (ended) return;
      ended = true;
      markEnded();
      listeners.exit(exit);
    };
    const kill = (): void => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    };
    const send = (line: string): void => {
      if (!ended && child.stdin?.writable) child.stdin.write(`${line}\n`);
    };
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const event = parseEngineLine(buffer.slice(0, index).trim());
        buffer = buffer.slice(index + 1);
        if (event) listeners.event(event);
      }
      if (buffer.length > MAX_LINE_CHARS) buffer = "";
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-MAX_STDERR_CHARS);
    });
    child.stdin?.on("error", () => undefined);
    child.on("error", (err) => finish({ code: null, error: `could not start the audio engine: ${err.message}` }));
    child.on("close", (code) => finish({ code, error: code === 0 ? null : (stderr.trim().split(/\r?\n/).pop() ?? null) || null }));
    return {
      pause: () => send("pause"),
      resume: () => send("resume"),
      tell: (command) => send(commandLine(command)),
      stop: async (timeoutMs) => {
        send("stop");
        const timer = setTimeout(kill, timeoutMs);
        await over;
        clearTimeout(timer);
      },
      kill,
    };
  };
}
