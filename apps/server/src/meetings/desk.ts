import type { ClaudeLane, LaneReply } from "./lane.js";

export interface DeskJob {
  key: string;
  auto: boolean;
  timeoutMs: number;
  message: () => string | Promise<string>;
  done: (reply: LaneReply) => void;
}

export class DeepDesk {
  private lane: ClaudeLane | null = null;
  private queue: DeskJob[] = [];
  private running: DeskJob | null = null;
  private closed = false;

  constructor(
    private readonly open: () => ClaudeLane | Promise<ClaudeLane>,
    private readonly cost: (usd: number) => void,
    private readonly autoLimit: number,
  ) {}

  submit(job: DeskJob): boolean {
    if (this.closed) return false;
    const waiting = this.queue.find((item) => item.key === job.key);
    if (waiting && waiting.auto && !job.auto) this.queue.splice(this.queue.indexOf(waiting), 1);
    else if (waiting || this.running?.key === job.key) return false;
    if (job.auto) {
      if (this.queue.filter((item) => item.auto).length >= this.autoLimit) return false;
      this.queue.push(job);
    } else {
      const firstAuto = this.queue.findIndex((item) => item.auto);
      this.queue.splice(firstAuto < 0 ? this.queue.length : firstAuto, 0, job);
    }
    void this.pump();
    return true;
  }

  discard(match: (job: DeskJob) => boolean): void {
    this.queue = this.queue.filter((job) => !match(job));
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    this.lane?.kill("the meeting ended");
    this.lane = null;
  }

  private async pump(): Promise<void> {
    if (this.closed || this.running) return;
    const job = this.queue.shift();
    if (!job) return;
    this.running = job;
    let reply: LaneReply;
    try {
      const message = await job.message();
      if (this.closed) return;
      if (!this.lane?.alive) {
        const opened = await this.open();
        if (this.closed) return opened.kill("the meeting ended");
        this.lane = opened;
      }
      reply = await this.lane.ask(message, job.timeoutMs);
    } catch (err) {
      reply = { ok: false, text: "", error: err instanceof Error ? err.message : String(err), costUsd: 0 };
    }
    this.running = null;
    if (this.closed) return;
    this.cost(reply.costUsd);
    if (!reply.ok) {
      this.lane?.kill("discarded");
      this.lane = null;
    }
    job.done(reply);
    void this.pump();
  }
}
