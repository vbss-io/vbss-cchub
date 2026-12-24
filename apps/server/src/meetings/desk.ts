import type { ClaudeLane, LaneReply } from "./lane.js";

export interface DeskJob {
  key: string;
  auto: boolean;
  first?: boolean;
  timeoutMs: number;
  message: (fresh: boolean) => string | Promise<string>;
  done: (reply: LaneReply) => void;
  dropped?: () => void;
}

export interface DeskShape {
  slots: number;
  newestFirst: boolean;
  turnsPerLane?: number;
}

interface Slot {
  lane: ClaudeLane | null;
  running: string | null;
}

export class DeepDesk {
  private readonly slots: Slot[];
  private readonly newestFirst: boolean;
  private readonly turnsPerLane: number;
  private queue: DeskJob[] = [];
  private closed = false;

  constructor(
    private readonly open: () => ClaudeLane | Promise<ClaudeLane>,
    private readonly cost: (usd: number) => void,
    private readonly autoLimit: number,
    shape: DeskShape = { slots: 1, newestFirst: false },
  ) {
    this.slots = Array.from({ length: shape.slots }, () => ({ lane: null, running: null }));
    this.newestFirst = shape.newestFirst;
    this.turnsPerLane = shape.turnsPerLane ?? Number.POSITIVE_INFINITY;
  }

  submit(job: DeskJob): boolean {
    if (this.closed) return false;
    const waiting = this.queue.find((item) => item.key === job.key);
    if (waiting && waiting.auto && !job.auto) this.queue.splice(this.queue.indexOf(waiting), 1);
    else if (waiting || this.slots.some((slot) => slot.running === job.key)) return false;
    const firstAuto = this.queue.findIndex((item) => item.auto);
    const users = firstAuto < 0 ? this.queue.length : firstAuto;
    if (!job.auto) this.queue.splice(users, 0, job);
    else if (this.newestFirst) {
      const behind = job.first ? firstAuto : this.queue.findIndex((item) => item.auto && !item.first);
      this.queue.splice(behind < 0 ? this.queue.length : behind, 0, job);
      const autos = this.queue.filter((item) => item.auto);
      for (const old of autos.slice(this.autoLimit)) {
        this.queue.splice(this.queue.indexOf(old), 1);
        old.dropped?.();
      }
    } else {
      if (this.queue.filter((item) => item.auto).length >= this.autoLimit) return false;
      this.queue.push(job);
    }
    this.fill();
    return true;
  }

  discard(match: (job: DeskJob) => boolean): void {
    this.queue = this.queue.filter((job) => !match(job));
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    for (const slot of this.slots) {
      slot.lane?.kill("the meeting ended");
      slot.lane = null;
    }
  }

  private fill(): void {
    for (const slot of this.slots) {
      if (slot.running === null) void this.pump(slot);
    }
  }

  private async pump(slot: Slot): Promise<void> {
    if (this.closed || slot.running !== null) return;
    const job = this.queue.shift();
    if (!job) return;
    slot.running = job.key;
    let reply: LaneReply;
    try {
      const message = await job.message(!slot.lane?.alive || slot.lane.turns === 0);
      if (this.closed) return;
      if (!slot.lane?.alive) {
        const opened = await this.open();
        if (this.closed) return opened.kill("the meeting ended");
        slot.lane = opened;
      }
      reply = await slot.lane.ask(message, job.timeoutMs);
    } catch (err) {
      reply = { ok: false, text: "", error: err instanceof Error ? err.message : String(err), costUsd: 0 };
    }
    slot.running = null;
    if (this.closed) return;
    this.cost(reply.costUsd);
    if (!reply.ok || (slot.lane?.turns ?? 0) >= this.turnsPerLane) {
      slot.lane?.kill("discarded");
      slot.lane = null;
    }
    job.done(reply);
    void this.pump(slot);
  }
}
