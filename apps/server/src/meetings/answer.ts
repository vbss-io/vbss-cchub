import { reportFailure } from "./failures.js";
import type { ClaudeLane, LaneReply } from "./lane.js";

const MAX_WARM_FAILURES = 2;

export interface AnswerJob {
  key: string;
  message: () => string;
  partial: (text: string) => void;
  done: (reply: LaneReply) => void;
}

export interface AnswerDeskDeps {
  open: () => ClaudeLane;
  context: () => Promise<readonly string[]>;
  cost: (usd: number) => void;
  trouble: (error: string | null) => void;
  timeoutMs: number;
  warmTimeoutMs: number;
  turnsPerLane: number;
}

interface Slot {
  lane: ClaudeLane | null;
  warming: ClaudeLane | null;
  opening: boolean;
  wornWhileOpening: boolean;
  warmTurns: number;
}

interface Waiting {
  job: AnswerJob;
  retried: boolean;
}

export class AnswerDesk {
  private readonly slots: Slot[] = [
    { lane: null, warming: null, opening: false, wornWhileOpening: false, warmTurns: 0 },
    { lane: null, warming: null, opening: false, wornWhileOpening: false, warmTurns: 0 },
  ];
  private readonly retiring = new Set<ClaudeLane>();
  private queue: Waiting[] = [];
  private failures = 0;
  private generation = 0;
  private closed = false;

  constructor(private readonly deps: AnswerDeskDeps) {}

  start(): void {
    void this.renewAll();
  }

  async refresh(): Promise<void> {
    this.generation += 1;
    await this.renewAll();
  }

  submit(job: AnswerJob): void {
    if (this.closed) return;
    this.queue.unshift({ job, retried: false });
    this.pump();
  }

  cancel(key: string): void {
    this.queue = this.queue.filter((waiting) => waiting.job.key !== key);
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    for (const slot of this.slots) {
      slot.lane?.kill("the meeting ended");
      slot.warming?.kill("the meeting ended");
    }
    for (const lane of this.retiring) lane.kill("the meeting ended");
    this.retiring.clear();
  }

  private async renewAll(): Promise<void> {
    for (const slot of this.slots) await this.renew(slot);
  }

  private async renew(slot: Slot): Promise<void> {
    if (this.closed || slot.opening) return;
    slot.opening = true;
    slot.wornWhileOpening = false;
    const generation = this.generation;
    let error: string | null = null;
    try {
      const context = await this.deps.context();
      if (this.closed) return;
      const next = this.deps.open();
      slot.warming = next;
      for (const message of context) {
        const reply = await next.ask(message, this.deps.warmTimeoutMs);
        if (this.closed) return next.kill("the meeting ended");
        this.deps.cost(reply.costUsd);
        if (!reply.ok) {
          error = reply.error ?? "claude did not answer";
          break;
        }
      }
      slot.warming = null;
      if (error === null) {
        this.failures = 0;
        this.deps.trouble(null);
        slot.warmTurns = next.turns;
        this.replace(slot, next);
      } else next.kill("discarded");
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      slot.opening = false;
    }
    if (error !== null) this.warmFailed(error);
    else if (generation !== this.generation || slot.wornWhileOpening) await this.renew(slot);
    this.pump();
  }

  private replace(slot: Slot, next: ClaudeLane): void {
    const previous = slot.lane;
    slot.lane = next;
    if (!previous) return;
    previous.retire();
    for (const lane of this.retiring) if (!lane.alive) this.retiring.delete(lane);
    if (previous.alive) this.retiring.add(previous);
  }

  private warmFailed(error: string): void {
    this.failures += 1;
    const plain = reportFailure("answer", error);
    if (this.failures < MAX_WARM_FAILURES) return;
    this.deps.trouble(plain);
    if (this.slots.some((slot) => slot.lane?.alive || slot.opening)) return;
    const stranded = this.queue.splice(0);
    for (const { job } of stranded) job.done({ ok: false, text: "", error, costUsd: 0 });
  }

  private pump(): void {
    if (this.closed) return;
    while (this.queue.length > 0) {
      const slot = this.slots.find((item) => item.lane?.alive && !item.lane.busy);
      if (!slot?.lane) break;
      const waiting = this.queue.shift();
      if (!waiting) return;
      void this.run(slot, slot.lane, waiting);
    }
    if (this.queue.length === 0 || this.slots.some((slot) => slot.lane?.alive || slot.opening)) return;
    const [first] = this.slots;
    if (first) void this.renew(first);
  }

  private async run(slot: Slot, lane: ClaudeLane, waiting: Waiting): Promise<void> {
    const { job } = waiting;
    const reply = await lane.ask(job.message(), this.deps.timeoutMs, job.partial);
    if (this.closed) return;
    this.deps.cost(reply.costUsd);
    if (reply.ok) {
      this.deps.trouble(null);
      job.done(reply);
      if (slot.lane === lane && lane.turns - slot.warmTurns >= this.deps.turnsPerLane) {
        if (slot.opening) slot.wornWhileOpening = true;
        else void this.renew(slot);
      }
    } else {
      lane.kill("discarded");
      if (slot.lane === lane) slot.lane = null;
      const plain = reportFailure("answer", reply.error);
      if (waiting.retried) {
        this.deps.trouble(plain);
        job.done(reply);
      } else this.queue.unshift({ job, retried: true });
      void this.renew(slot);
    }
    this.pump();
  }
}
