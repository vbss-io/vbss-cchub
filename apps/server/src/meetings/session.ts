import { randomBytes } from "node:crypto";
import { isAbsolute, relative } from "node:path";
import { config } from "../config.js";
import { CardBoard } from "./board.js";
import { sessionHistory, type MeetingWorkspace } from "./context.js";
import { DeepDesk, type DeskJob } from "./desk.js";
import { findDocs, NO_DOCS } from "./doc-finder.js";
import { deviceChannel, engineFailure, engineWarning } from "./engine-notices.js";
import type { EngineEvent, EngineExit, EngineHandle, EngineStarter } from "./engine.js";
import type { LaneFactory } from "./lane-config.js";
import { scanTree, type TreeScan } from "./lane-guard.js";
import type { ClaudeLane, LaneReply } from "./lane.js";
import type { MeetingLimits } from "./limits.js";
import { knownSources, parseAnswer, parsePrep, parseQuickCards, parseReview, parseSummary, type ReviewVerdict } from "./parse.js";
import {
  answerMessage,
  deepSystemPrompt,
  prepMessage,
  quickMessage,
  quickSystemPrompt,
  reviewMessage,
  reviewSystemPrompt,
  summaryMessage,
  summarySystemPrompt,
} from "./prompts.js";
import { QuickFeed, type FeedItem } from "./quick.js";
import { isEcho } from "./similarity.js";
import { addSegment, getSummary, listCards, listSegments, saveMeeting, saveSummary } from "./store.js";
import { MeetingError, type Meeting, type MeetingCard, type MeetingChannel, type MeetingEvent, type MeetingSegment } from "./types.js";

const VAD_HANG_MS = 600;
const FORCED_SPLIT_MS = 12_000;
const RECENT_OTHERS = 20;
const ANSWER_CONTEXT = 12;
const RANKED_PATHS = 60;

const within = (path: string, folder: string): boolean => {
  const inside = relative(folder, path);
  return !inside.startsWith("..") && !isAbsolute(inside);
};

export interface SessionDeps {
  now: () => number;
  limits: MeetingLimits;
  lanes: LaneFactory;
  engine: EngineStarter;
  publish: (event: MeetingEvent) => void;
  ended: (session: MeetingSession) => void;
}

export interface EnginePaths {
  engineDir: string;
  model: string;
  vad: string;
}

interface Held {
  item: FeedItem;
  timer: NodeJS.Timeout;
}

export class MeetingSession {
  private readonly nonce = randomBytes(6).toString("hex");
  private readonly board: CardBoard;
  private readonly quick: QuickFeed;
  private readonly desk: DeepDesk;
  private engine: EngineHandle | null = null;
  private engineReady = false;
  private engineError: string | null = null;
  private held: Held[] = [];
  private others: MeetingSegment[] = [];
  private nextSegmentId = 1;
  private lastSpeechAt: number;
  private lastSummaryAt: number;
  private summarizedUpTo = 0;
  private summaryLane: ClaudeLane | null = null;
  private summaryRun: Promise<void> | null = null;
  private ticker: NodeJS.Timeout | null = null;
  private readyTimer: NodeJS.Timeout | null = null;
  private laneWarning: string | null = null;
  private readonly deviceWarnings = new Map<MeetingChannel, string>();
  private reviewLane: ClaudeLane | null = null;
  private salvage: Promise<void> | null = null;
  private discarded = false;
  private brief = "";
  private ranked: string[] = [];
  private prepSources = new Set<string>();
  private spareScan: Promise<TreeScan> | null = null;
  private glossary: string[] = [];
  private stopping = false;
  private closed = false;
  private markDone: () => void = () => undefined;
  readonly done = new Promise<void>((resolve) => {
    this.markDone = resolve;
  });

  constructor(
    private readonly meeting: Meeting,
    private readonly workspace: MeetingWorkspace,
    private readonly paths: EnginePaths,
    private readonly deps: SessionDeps,
  ) {
    this.lastSpeechAt = meeting.startedAt;
    this.lastSummaryAt = meeting.startedAt;
    this.board = new CardBoard(meeting.id, deps.now, (card) => deps.publish({ kind: "card", meetingId: meeting.id, card }));
    this.quick = new QuickFeed({
      open: () => deps.lanes.quick(this.quickPrompt()),
      message: (segments) => quickMessage(segments, this.nonce),
      urgent: (segment) => segment.channel === "others" || !meeting.listenOthers,
      reply: (text, batch) => this.quickReply(text, batch),
      cost: (usd) => this.addCost(usd),
      trouble: (error) => this.trouble(error),
      limits: deps.limits,
    });
    this.desk = new DeepDesk(
      async () => {
        const scan = this.takeScan();
        this.spareScan = null;
        return deps.lanes.deep(deepSystemPrompt(this.nonce), { cwd: workspace.cwd, addDirs: workspace.repos, scan: await scan });
      },
      (usd) => this.addCost(usd),
      deps.limits.autoDeepenQueue,
    );
  }

  private takeScan(): Promise<TreeScan> {
    this.spareScan ??= scanTree([this.workspace.cwd, ...this.workspace.repos]);
    return this.spareScan;
  }

  get id(): string {
    return this.meeting.id;
  }

  get trailing(): Promise<void> | null {
    return this.salvage;
  }

  discard(): void {
    this.discarded = true;
    this.summaryLane?.kill("the meeting was discarded");
  }

  start(): void {
    this.persist();
    try {
      this.engine = this.deps.engine(
        { ...this.paths, mic: this.meeting.listenMe, system: this.meeting.listenOthers },
        { event: (event) => this.onEngine(event), exit: (exit) => this.onExit(exit) },
      );
    } catch (err) {
      this.end("failed", `could not start the audio engine: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const { limits } = this.deps;
    this.readyTimer = setTimeout(() => this.end("failed", "the audio engine did not start in time"), limits.engineReadyTimeoutMs);
    this.ticker = setInterval(() => this.tick(), limits.tickMs);
    this.quick.start();
    this.desk.submit(this.prepJob());
  }

  pause(): Meeting {
    this.assertRunning();
    if (this.meeting.state !== "paused") {
      this.engine?.pause();
      this.meeting.state = "paused";
      this.persist();
    }
    return { ...this.meeting };
  }

  resume(): Meeting {
    this.assertRunning();
    if (this.meeting.state === "paused") {
      this.engine?.resume();
      this.meeting.state = this.engineReady ? "listening" : "starting";
      this.lastSpeechAt = this.deps.now();
      this.persist();
    }
    return { ...this.meeting };
  }

  stop(note: string | null = null): Meeting {
    if (this.stopping || this.closed) return { ...this.meeting };
    this.stopping = true;
    this.clearTimers();
    this.quick.close();
    this.desk.close();
    this.reviewLane?.kill("the meeting is finishing");
    this.meeting.state = "finishing";
    if (note) this.meeting.warning = note;
    this.persist();
    void this.finish();
    return { ...this.meeting };
  }

  shutdown(reason: string): void {
    this.discard();
    this.end("failed", `interrupted: ${reason}`);
  }

  ask(question: string): MeetingCard {
    this.assertRunning();
    const existing = this.board.find(question);
    const card = existing
      ? this.board.save({ ...existing, status: "pending", dismissed: false })
      : this.board.add({ origin: "manual", question, answer: "", confidence: "check", depth: "deep", status: "pending", sources: [], segmentId: null, latencyMs: null });
    this.desk.submit(this.answerJob(card.id, false));
    return card;
  }

  deepen(cardId: string): MeetingCard {
    this.assertRunning();
    const card = this.board.get(cardId);
    if (!card) throw new MeetingError(404, "card not found");
    const pending = card.status === "pending" ? card : this.board.save({ ...card, status: "pending" });
    this.desk.submit(this.answerJob(cardId, false));
    return pending;
  }

  private assertRunning(): void {
    if (this.stopping || this.closed) throw new MeetingError(409, "the meeting is finishing");
  }

  private persist(): void {
    saveMeeting(this.meeting);
    this.deps.publish({ kind: "meeting", meeting: { ...this.meeting } });
  }

  private warn(message: string): void {
    this.meeting.warning = message;
    this.persist();
  }

  private trouble(error: string | null): void {
    if (error) {
      this.laneWarning = `card generation is failing: ${error}`;
      this.warn(this.laneWarning);
    } else if (this.laneWarning && this.meeting.warning === this.laneWarning) {
      this.laneWarning = null;
      this.meeting.warning = this.standingWarning();
      this.persist();
    }
  }

  private standingWarning(): string | null {
    return [...this.deviceWarnings.values()][0] ?? this.laneWarning;
  }

  private heardWarning(code: string, message: string): void {
    const channel = deviceChannel(code, message);
    if (code === "device_restored") {
      const shown = channel ? this.deviceWarnings.get(channel) : undefined;
      if (channel) this.deviceWarnings.delete(channel);
      if (shown === undefined || this.meeting.warning !== shown) return;
      this.meeting.warning = this.standingWarning();
      this.persist();
      return;
    }
    const text = engineWarning(code, message, this.meeting.listenOthers);
    if (channel) this.deviceWarnings.set(channel, text);
    this.warn(text);
  }

  private addCost(usd: number): void {
    if (this.discarded || usd <= 0) return;
    this.meeting.costUsd += usd;
    this.persist();
  }

  private quickPrompt(): string {
    return quickSystemPrompt(
      { focus: this.meeting.focus, brief: this.brief, glossary: this.glossary, summary: getSummary(this.meeting.id), knownQuestions: this.board.questions() },
      this.nonce,
    );
  }

  private onEngine(event: EngineEvent): void {
    if (this.closed) return;
    switch (event.type) {
      case "ready":
        this.engineReady = true;
        if (this.readyTimer) clearTimeout(this.readyTimer);
        if (this.meeting.state !== "starting") return;
        this.meeting.state = "listening";
        this.lastSpeechAt = this.deps.now();
        this.persist();
        return;
      case "level":
        this.deps.publish({ kind: "level", meetingId: this.meeting.id, channel: event.channel, rms: event.rms });
        return;
      case "segment":
        this.heard(event);
        return;
      case "warning":
        this.heardWarning(event.code, event.message);
        return;
      case "error":
        this.engineError = engineFailure(event.code, event.message);
        return;
      case "stopped":
        return;
    }
  }

  private onExit(exit: EngineExit): void {
    if (this.closed || this.stopping) return;
    this.end("failed", this.engineError ?? exit.error ?? `the audio engine exited unexpectedly (code ${exit.code ?? "?"})`);
  }

  private heard(event: Extract<EngineEvent, { type: "segment" }>): void {
    const now = this.deps.now();
    const hang = event.endMs - event.startMs >= FORCED_SPLIT_MS ? 0 : VAD_HANG_MS;
    const { channel, startMs, endMs, text, sttMs, queueMs } = event;
    const item: FeedItem = { segment: { id: 0, channel, startMs, endMs, text, sttMs, queueMs }, endedAt: now - queueMs - sttMs - hang };
    this.lastSpeechAt = now;
    if (channel !== "me" || !this.meeting.listenOthers) {
      this.accept(item);
      return;
    }
    const held: Held = { item, timer: setTimeout(() => this.release(held), this.deps.limits.echoHoldMs) };
    this.held.push(held);
  }

  private release(held: Held): void {
    clearTimeout(held.timer);
    this.held = this.held.filter((entry) => entry !== held);
    this.accept(held.item);
  }

  private accept(item: FeedItem): void {
    const { segment } = item;
    const slack = this.deps.limits.echoSlackMs;
    if (segment.channel === "me") {
      if (this.others.some((other) => isEcho(segment, other, slack))) return;
    } else {
      this.held = this.held.filter((entry) => {
        const echo = isEcho(entry.item.segment, segment, slack);
        if (echo) clearTimeout(entry.timer);
        return !echo;
      });
    }
    segment.id = this.nextSegmentId;
    this.nextSegmentId += 1;
    if (segment.channel === "others") this.others = [...this.others, segment].slice(-RECENT_OTHERS);
    addSegment(this.meeting.id, segment);
    this.deps.publish({ kind: "segment", meetingId: this.meeting.id, segment });
    if (!this.stopping) this.quick.push(item);
  }

  private quickReply(text: string, batch: FeedItem[]): void {
    const trigger = batch.filter((item) => item.segment.channel === "others").at(-1) ?? batch.at(-1);
    if (!trigger) return;
    for (const draft of parseQuickCards(text)) {
      const card = this.board.merge({
        ...draft,
        sources: knownSources(draft.sources, this.brief, this.prepSources),
        origin: "live",
        depth: "quick",
        status: "ready",
        segmentId: trigger.segment.id,
        latencyMs: Math.max(0, this.deps.now() - trigger.endedAt),
      });
      if (card.confidence === "check" && card.depth === "quick") this.desk.submit(this.answerJob(card.id, true));
    }
  }

  private prepJob(): DeskJob {
    return {
      key: "prep",
      auto: false,
      timeoutMs: this.deps.limits.prepTimeoutMs,
      message: async () => {
        const { title, focus } = this.meeting;
        const history = await sessionHistory(this.meeting.sessionIds);
        const docs = await findDocs(await this.takeScan(), { title, focus, history }, (path) => within(path, config.dataDir)).catch(() => NO_DOCS);
        this.ranked = [...docs.excerpts.map((excerpt) => excerpt.path), ...docs.paths].slice(0, RANKED_PATHS);
        return prepMessage({ title, focus, repos: [this.workspace.cwd, ...this.workspace.repos], history, docs }, this.nonce);
      },
      done: (reply) => this.prepared(reply),
    };
  }

  private prepared(reply: LaneReply): void {
    if (this.closed || this.stopping) return;
    const prep = reply.ok ? parsePrep(reply.text) : null;
    if (!prep) {
      this.meeting.prep = "failed";
      this.warn(`preparation failed: ${reply.error ?? "unreadable answer"}`);
      return;
    }
    this.brief = prep.brief;
    this.glossary = prep.glossary;
    this.prepSources = new Set(prep.cards.flatMap((card) => card.sources));
    const unsettled = listCards(this.meeting.id).filter((card) => card.origin !== "prep" && !card.dismissed && card.confidence === "check");
    this.desk.discard((job) => job.auto);
    const prepared = new Set(prep.cards.map((draft) => this.board.merge({ ...draft, origin: "prep", depth: "deep", status: "ready", segmentId: null, latencyMs: null }).id));
    this.meeting.prep = "ready";
    this.persist();
    void this.quick.refresh();
    const open = unsettled.filter((card) => !prepared.has(card.id)).reverse();
    if (open.length > 0) void this.review(open, [...prepared]).catch((err: unknown) => this.warn(`could not update earlier cards: ${err instanceof Error ? err.message : String(err)}`));
  }

  private async review(open: MeetingCard[], preparedIds: string[]): Promise<void> {
    const prepared = preparedIds.map((id) => this.board.get(id)).filter((card): card is MeetingCard => card !== null);
    const lane = this.deps.lanes.quick(reviewSystemPrompt(this.nonce));
    this.reviewLane = lane;
    const reply = await lane.ask(reviewMessage({ brief: this.brief, prepared, open }, this.nonce), this.deps.limits.quickTimeoutMs);
    lane.kill("done");
    if (this.closed || this.stopping) return;
    this.addCost(reply.costUsd);
    const verdicts = reply.ok ? parseReview(reply.text) : [];
    for (const [index, card] of [...open.entries()].reverse()) this.reconsider(card.id, prepared, verdicts.find((verdict) => verdict.question === index + 1));
    for (const { id } of open) {
      const card = this.board.get(id);
      if (card && !card.dismissed && card.confidence === "check" && card.depth === "quick") this.desk.submit(this.answerJob(id, true));
    }
  }

  private reconsider(cardId: string, prepared: readonly MeetingCard[], verdict: ReviewVerdict | undefined): void {
    const card = this.board.get(cardId);
    if (!card || card.dismissed || !verdict || (card.depth === "deep" && card.status === "ready")) return;
    if (verdict.sameAs !== null) {
      const target = prepared[verdict.sameAs - 1];
      if (target && this.board.absorb(target.id, cardId)) this.desk.discard((job) => job.key === cardId);
      return;
    }
    const latencyMs = card.latencyMs ?? (card.origin === "manual" ? this.deps.now() - card.createdAt : null);
    const sources = knownSources(verdict.result.sources, this.brief, this.prepSources);
    this.board.save({ ...card, ...verdict.result, sources, depth: "quick", status: "ready", latencyMs });
  }

  private answerJob(cardId: string, auto: boolean): DeskJob {
    return {
      key: cardId,
      auto,
      timeoutMs: this.deps.limits.deepTimeoutMs,
      message: () => {
        const card = this.board.get(cardId);
        return answerMessage(
          { question: card?.question ?? "", current: card?.answer ?? "", brief: this.brief, recent: listSegments(this.meeting.id).slice(-ANSWER_CONTEXT), paths: this.ranked },
          this.nonce,
        );
      },
      done: (reply) => this.answered(cardId, reply),
    };
  }

  private answered(cardId: string, reply: LaneReply): void {
    if (this.closed || this.stopping) return;
    const card = this.board.get(cardId);
    if (!card) return;
    const result = reply.ok ? parseAnswer(reply.text) : null;
    if (!result) {
      this.board.save({ ...card, status: card.answer === "" ? "failed" : "ready" });
      return;
    }
    const latencyMs = card.latencyMs ?? (card.origin === "manual" ? this.deps.now() - card.createdAt : null);
    this.board.save({ ...card, ...result, depth: "deep", status: "ready", latencyMs });
  }

  private tick(): void {
    const { limits } = this.deps;
    const now = this.deps.now();
    if (now - this.meeting.startedAt >= limits.maxMeetingMs) {
      this.stop("stopped automatically: the meeting reached the time limit");
    } else if (this.meeting.state === "listening" && now - this.lastSpeechAt >= limits.maxSilenceMs) {
      this.stop("stopped automatically: no speech for too long");
    } else if (now - this.lastSummaryAt >= limits.summaryEveryMs && !this.summaryRun) {
      this.summaryRun = this.summarize(false, () => this.closed)
        .catch((err: unknown) => this.warn(`the summary failed: ${err instanceof Error ? err.message : String(err)}`))
        .finally(() => {
          this.summaryRun = null;
        });
    }
  }

  private async summarize(final: boolean, abandoned: () => boolean): Promise<void> {
    if (abandoned()) return;
    const segments = listSegments(this.meeting.id).filter((segment) => segment.id > this.summarizedUpTo);
    const last = segments.at(-1);
    if (!last) return;
    this.lastSummaryAt = this.deps.now();
    const lane = this.deps.lanes.quick(summarySystemPrompt(this.nonce));
    this.summaryLane = lane;
    const reply = await lane.ask(summaryMessage(getSummary(this.meeting.id), segments, this.nonce), this.deps.limits.summaryTimeoutMs);
    lane.kill("done");
    if (abandoned()) return;
    this.addCost(reply.costUsd);
    const draft = reply.ok ? parseSummary(reply.text) : null;
    if (!draft) {
      if (final) this.warn(`the final summary failed: ${reply.error ?? "unreadable answer"}`);
      return;
    }
    const summary = { ...draft, updatedAt: this.deps.now() };
    saveSummary(this.meeting.id, summary);
    this.summarizedUpTo = last.id;
    this.deps.publish({ kind: "summary", meetingId: this.meeting.id, summary });
  }

  private async finish(): Promise<void> {
    try {
      await this.engine?.stop(this.deps.limits.engineStopTimeoutMs);
      if (this.closed) return;
      for (const held of [...this.held]) this.release(held);
      this.board.settlePending();
      if (this.summaryRun) {
        this.summaryLane?.kill("the meeting is finishing");
        await this.summaryRun;
      }
      if (this.closed) return;
      await this.summarize(true, () => this.closed);
      this.end("done", null);
    } catch (err) {
      this.end("failed", `could not finish the meeting: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async summarizeAfterFailure(): Promise<void> {
    try {
      await this.summaryRun;
      await this.summarize(true, () => this.discarded);
    } catch (err) {
      if (!this.discarded) this.warn(`the final summary failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private clearTimers(): void {
    if (this.ticker) clearInterval(this.ticker);
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.ticker = null;
    this.readyTimer = null;
  }

  private end(state: "done" | "failed", error: string | null): void {
    if (this.closed) return;
    this.stopping = true;
    this.clearTimers();
    this.quick.close();
    this.desk.close();
    this.summaryLane?.kill("the meeting ended");
    this.reviewLane?.kill("the meeting ended");
    this.engine?.kill();
    for (const held of [...this.held]) this.release(held);
    this.closed = true;
    this.board.settlePending();
    this.meeting.state = state;
    this.meeting.error = error;
    this.meeting.endedAt = this.deps.now();
    if (this.meeting.prep === "running") this.meeting.prep = "failed";
    this.persist();
    if (state === "failed" && !this.discarded) this.salvage = this.summarizeAfterFailure();
    this.deps.ended(this);
    this.markDone();
  }
}
