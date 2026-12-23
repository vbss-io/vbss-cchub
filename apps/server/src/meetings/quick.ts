import type { LaneReply, ClaudeLane } from "./lane.js";
import type { MeetingLimits } from "./limits.js";
import { WARM_UP } from "./prompts.js";
import type { MeetingSegment } from "./types.js";

const FAILURES_BEFORE_WARNING = 3;

export interface FeedItem {
  segment: MeetingSegment;
  endedAt: number;
}

interface Waiting {
  item: FeedItem;
  due: number;
}

export interface QuickFeedDeps {
  open: () => ClaudeLane;
  message: (segments: MeetingSegment[]) => string;
  urgent: (segment: MeetingSegment) => boolean;
  reply: (text: string, batch: FeedItem[]) => void;
  cost: (usd: number) => void;
  trouble: (error: string | null) => void;
  limits: MeetingLimits;
}

export class QuickFeed {
  private readonly lanes = new Set<ClaudeLane>();
  private lane: ClaudeLane | null = null;
  private pending: Waiting[] = [];
  private timer: NodeJS.Timeout | null = null;
  private due = Number.POSITIVE_INFINITY;
  private busy = false;
  private closed = false;
  private failures = 0;
  private retryAt = 0;
  private generation = 0;

  constructor(private readonly deps: QuickFeedDeps) {}

  start(): void {
    this.lane = this.open();
    void this.warmFirst(this.lane);
  }

  push(item: FeedItem): void {
    if (this.closed) return;
    const delay = this.deps.urgent(item.segment) ? this.deps.limits.coalesceMs : this.deps.limits.meDelayMs;
    this.pending.push({ item, due: performance.now() + delay });
    this.schedule();
  }

  async refresh(): Promise<void> {
    if (this.closed) return;
    this.generation += 1;
    const generation = this.generation;
    const next = this.open();
    const reply = await this.warm(next);
    if (this.closed) return;
    if (generation !== this.generation || !reply.ok) {
      this.drop(next);
      return;
    }
    const previous = this.lane;
    this.lane = next;
    previous?.retire();
    this.schedule();
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = [];
    for (const lane of this.lanes) lane.kill("the meeting ended");
    this.lanes.clear();
  }

  private open(): ClaudeLane {
    for (const lane of this.lanes) if (!lane.alive) this.lanes.delete(lane);
    const lane = this.deps.open();
    this.lanes.add(lane);
    return lane;
  }

  private drop(lane: ClaudeLane): void {
    lane.kill("discarded");
    this.lanes.delete(lane);
    if (this.lane === lane) this.lane = null;
  }

  private async warm(lane: ClaudeLane): Promise<LaneReply> {
    const reply = await lane.ask(WARM_UP, this.deps.limits.quickTimeoutMs);
    if (!this.closed) this.deps.cost(reply.costUsd);
    return reply;
  }

  private async warmFirst(lane: ClaudeLane): Promise<void> {
    this.busy = true;
    const reply = await this.warm(lane);
    this.busy = false;
    if (this.closed) return;
    if (!reply.ok && this.lane === lane) this.failed(lane, reply.error);
    this.schedule();
  }

  private failed(lane: ClaudeLane, error: string | null): void {
    this.drop(lane);
    this.failures += 1;
    if (this.failures < FAILURES_BEFORE_WARNING) return;
    this.retryAt = performance.now() + this.deps.limits.quickCooldownMs;
    this.deps.trouble(error ?? "claude did not answer");
  }

  private schedule(): void {
    if (this.closed || this.busy || this.pending.length === 0) return;
    const now = performance.now();
    const due = Math.max(now, this.retryAt, Math.min(...this.pending.map((waiting) => waiting.due)));
    if (this.timer && this.due <= due) return;
    if (this.timer) clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => void this.flush(), due - now);
  }

  private async flush(): Promise<void> {
    this.timer = null;
    this.due = Number.POSITIVE_INFINITY;
    if (this.closed || this.busy || this.pending.length === 0) return;
    const waiting = this.pending.splice(0);
    const batch = waiting.map((entry) => entry.item);
    if (!this.lane?.alive) this.lane = this.open();
    const lane = this.lane;
    this.busy = true;
    const reply = await lane.ask(this.deps.message(batch.map((item) => item.segment)), this.deps.limits.quickTimeoutMs);
    this.busy = false;
    if (this.closed) return;
    this.deps.cost(reply.costUsd);
    if (reply.ok) {
      this.failures = 0;
      this.deps.trouble(null);
      this.deps.reply(reply.text, batch);
      if (this.lane === lane && lane.turns >= this.deps.limits.quickTurnsPerLane) void this.refresh();
    } else {
      this.failed(lane, reply.error);
      if (this.failures === 1) this.pending.unshift(...waiting);
    }
    this.schedule();
  }
}
