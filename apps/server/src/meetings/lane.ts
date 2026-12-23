import { spawn, type ChildProcess } from "node:child_process";
import { observeStartup, type StartupGuard } from "../executor.js";
import { openOutput, sealInput } from "./lane-text.js";
import { removePrompt, writePrompt } from "./prompt-file.js";

const MAX_LINE_CHARS = 4_000_000;
const MAX_TEXT_CHARS = 100_000;
const MAX_STDERR_CHARS = 2000;
const API_FAILURE = /^\s*API Error\b/i;

export interface LaneSpec {
  bin: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  guard: StartupGuard | null;
  prompt: LanePrompt | null;
}

export interface LanePrompt {
  flag: "--system-prompt-file" | "--append-system-prompt-file";
  text: string;
}

export interface LaneReply {
  ok: boolean;
  text: string;
  error: string | null;
  costUsd: number;
}

type Json = Record<string, unknown>;

interface Pending {
  resolve: (reply: LaneReply) => void;
  timer: NodeJS.Timeout;
  text: string;
  partial: string;
  onText: ((text: string) => void) | null;
}

const asObject = (value: unknown): Json | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null);

const userLine = (text: string): string => `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } })}\n`;

const failure = (error: string): LaneReply => ({ ok: false, text: "", error, costUsd: 0 });

export class ClaudeLane {
  private readonly child: ChildProcess | null = null;
  private pending: Pending | null = null;
  private buffer = "";
  private stderr = "";
  private dead: string | null = null;
  private retired = false;
  private costTotal = 0;
  private promptFile: string | null = null;
  turns = 0;

  constructor(private readonly spec: LaneSpec) {
    try {
      const args = [...spec.args];
      if (spec.prompt) {
        this.promptFile = writePrompt(spec.prompt.text);
        args.push(spec.prompt.flag, this.promptFile);
      }
      this.child = spawn(spec.bin, args, { cwd: spec.cwd, env: spec.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false });
    } catch (err) {
      this.dead = `could not start claude: ${err instanceof Error ? err.message : String(err)}`;
      this.dropPrompt();
      return;
    }
    this.child.stdout?.setEncoding("utf8");
    this.child.stdout?.on("data", (chunk: string) => this.consume(chunk));
    this.child.stderr?.setEncoding("utf8");
    this.child.stderr?.on("data", (chunk: string) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-MAX_STDERR_CHARS);
    });
    this.child.stdin?.on("error", () => undefined);
    this.child.on("error", (err) => this.die(`could not start claude: ${err.message}`));
    this.child.on("close", (code) => {
      this.dropPrompt();
      const detail = this.stderr.trim().split(/\r?\n/).pop();
      this.die(detail ? `claude exited (${code ?? "?"}): ${detail}` : `claude exited with code ${code ?? "?"}`);
    });
  }

  get alive(): boolean {
    return this.dead === null;
  }

  get busy(): boolean {
    return this.pending !== null;
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  ask(text: string, timeoutMs: number, onText: ((text: string) => void) | null = null): Promise<LaneReply> {
    if (this.dead !== null) return Promise.resolve(failure(this.dead));
    if (this.pending) return Promise.resolve(failure("the claude lane is busy"));
    return new Promise<LaneReply>((resolve) => {
      const timer = setTimeout(() => this.kill(`claude did not answer within ${Math.round(timeoutMs / 1000)}s`), timeoutMs);
      this.pending = { resolve, timer, text: "", partial: "", onText };
      this.turns += 1;
      this.child?.stdin?.write(userLine(sealInput(text)));
    });
  }

  retire(): void {
    this.retired = true;
    if (!this.pending) this.kill("replaced");
  }

  kill(reason: string): void {
    this.die(reason);
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) this.child.kill();
  }

  private die(reason: string): void {
    if (this.dead !== null) return;
    this.dead = reason;
    this.dropPrompt();
    this.settle(failure(reason));
  }

  private dropPrompt(): void {
    if (this.promptFile !== null && removePrompt(this.promptFile)) this.promptFile = null;
  }

  private settle(reply: LaneReply): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    pending.resolve(reply);
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let event: Json | null;
      try {
        event = asObject(JSON.parse(line));
      } catch {
        continue;
      }
      if (event) this.handle(event);
    }
    if (this.buffer.length > MAX_LINE_CHARS) this.buffer = "";
  }

  private handle(event: Json): void {
    if (this.dead !== null) return;
    const refused = this.spec.guard ? observeStartup(this.spec.guard, event) : null;
    if (refused) {
      this.kill(refused);
      return;
    }
    const pending = this.pending;
    if (!pending) return;
    if (event.type === "stream_event") {
      this.stream(pending, asObject(event.event));
      return;
    }
    const message = asObject(event.message);
    if (event.type === "assistant" && message && Array.isArray(message.content)) {
      for (const part of message.content) {
        const block = asObject(part);
        if (block?.type === "text" && typeof block.text === "string") pending.text = `${pending.text}${block.text}\n`.slice(-MAX_TEXT_CHARS);
      }
      return;
    }
    if (event.type !== "result") return;
    this.dropPrompt();
    const result = typeof event.result === "string" ? event.result.slice(0, MAX_TEXT_CHARS) : "";
    const text = openOutput(result || pending.text);
    const failed = event.subtype !== "success" || event.is_error === true || API_FAILURE.test(text);
    const errors = Array.isArray(event.errors) ? event.errors.filter((item): item is string => typeof item === "string") : [];
    this.settle({
      ok: !failed,
      text: failed ? "" : text,
      error: failed ? (errors[0] ?? ((result || (API_FAILURE.test(text) ? text : "")).trim().slice(0, 300) || String(event.subtype))) : null,
      costUsd: this.spent(event.total_cost_usd),
    });
    if (this.retired) this.kill("replaced");
  }

  private stream(pending: Pending, event: Json | null): void {
    const delta = asObject(event?.delta);
    if (!pending.onText || event?.type !== "content_block_delta" || delta?.type !== "text_delta" || typeof delta.text !== "string") return;
    pending.partial = `${pending.partial}${delta.text}`.slice(0, MAX_TEXT_CHARS);
    pending.onText(openOutput(pending.partial));
  }

  private spent(total: unknown): number {
    if (typeof total !== "number" || !Number.isFinite(total) || total < 0) return 0;
    const delta = total >= this.costTotal ? total - this.costTotal : total;
    this.costTotal = total;
    return delta;
  }
}
