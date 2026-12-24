import { randomBytes } from "node:crypto";
import { MeetingAssistant } from "./assistant.js";
import type { MeetingWorkspace } from "./context.js";
import { deviceChannel, engineFailure, engineWarning } from "./engine-notices.js";
import { plainDetail, reportFailure, UNREADABLE } from "./failures.js";
import type { EngineEvent, EngineExit, EngineHandle, EngineStarter, VoiceCommand, VoiceFiles, VoiceLabel } from "./engine.js";
import type { LaneFactory } from "./lane-config.js";
import type { ClaudeLane } from "./lane.js";
import type { MeetingLimits } from "./limits.js";
import { mergePeople, parseSummary } from "./parse.js";
import { sealSummary } from "./names.js";
import { adoptVoice, announcePeople, assignLine, knownVoice, labelLines, newPerson, splitLine, spoken } from "./people.js";
import { summaryMessage, summarySystemPrompt } from "./prompts.js";
import type { FeedItem } from "./quick.js";
import { isEcho } from "./similarity.js";
import { addSegment, getSummary, listPeople, listSegments, saveMeeting, saveSummary } from "./store.js";
import { MeetingError, type Meeting, type MeetingCard, type MeetingChannel, type MeetingEvent, type MeetingSegment } from "./types.js";

const VAD_HANG_MS = 600;
const FORCED_SPLIT_MS = 12_000;
const RECENT_OTHERS = 20;
const SILENCE_RMS = 0.001;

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
  voices?: VoiceFiles | null;
}

interface Held {
  item: FeedItem;
  timer: NodeJS.Timeout;
}

interface Split {
  person: number | null;
  timer: NodeJS.Timeout;
}

export class MeetingSession {
  private readonly nonce = randomBytes(6).toString("hex");
  private readonly assistant: MeetingAssistant;
  private engine: EngineHandle | null = null;
  private engineReady = false;
  private engineError: string | null = null;
  private held: Held[] = [];
  private others: MeetingSegment[] = [];
  private readonly voiceLines = new Map<number, number>();
  private readonly engineIds = new Map<number, number>();
  private readonly splits = new Map<number, Split>();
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
  private readonly awaitedDevices = new Set<MeetingChannel>();
  private salvage: Promise<void> | null = null;
  private discarded = false;
  private stopping = false;
  private closed = false;
  private markDone: () => void = () => undefined;
  readonly done = new Promise<void>((resolve) => {
    this.markDone = resolve;
  });

  constructor(
    private readonly meeting: Meeting,
    workspace: MeetingWorkspace,
    private readonly paths: EnginePaths,
    private readonly deps: SessionDeps,
  ) {
    this.lastSpeechAt = meeting.startedAt;
    this.lastSummaryAt = meeting.startedAt;
    this.assistant = new MeetingAssistant(meeting, workspace, this.nonce, {
      now: deps.now,
      limits: deps.limits,
      lanes: deps.lanes,
      publish: deps.publish,
      cost: (usd) => this.addCost(usd),
      trouble: (error) => this.trouble(error),
      warn: (message) => this.warn(message),
      changed: () => deps.publish({ kind: "meeting", meeting: { ...meeting } }),
    });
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
      const detail = plainDetail(err instanceof Error ? err.message : String(err));
      this.end("failed", `could not start the audio engine${detail ? `: ${detail}` : ""}`);
      return;
    }
    const { limits } = this.deps;
    this.readyTimer = setTimeout(() => this.end("failed", "the audio engine did not start in time"), limits.engineReadyTimeoutMs);
    this.ticker = setInterval(() => this.tick(), limits.tickMs);
    this.assistant.start();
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
    this.assistant.close();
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

  teach(commands: readonly VoiceCommand[]): void {
    if (!this.engine || this.stopping || this.closed) return;
    for (const command of commands) {
      if (!("segmentId" in command)) {
        this.engine.tell(command);
        continue;
      }
      const segmentId = this.engineIds.get(command.segmentId);
      if (segmentId !== undefined) this.engine.tell({ ...command, segmentId });
    }
  }

  somebodyElse(segmentId: number): boolean {
    if (this.splits.get(segmentId)?.person === null) return true;
    this.forgetSplit(segmentId);
    if (this.stopping || this.closed || !this.meeting.voices || !this.engineIds.has(segmentId)) return false;
    assignLine(this.meeting.id, segmentId, null);
    this.splits.set(segmentId, { person: null, timer: setTimeout(() => this.giveUp(segmentId), this.deps.limits.splitTimeoutMs) });
    this.teach([{ type: "split", segmentId }]);
    return true;
  }

  forgetSplit(segmentId: number): void {
    clearTimeout(this.splits.get(segmentId)?.timer);
    this.splits.delete(segmentId);
  }

  ask(question: string): MeetingCard {
    this.assertRunning();
    return this.assistant.ask(question);
  }

  deepen(cardId: string): MeetingCard {
    this.assertRunning();
    return this.assistant.deepen(cardId);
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

  private label(labels: readonly VoiceLabel[]): void {
    const known = labels.flatMap(([heardAs, voice]) => {
      const segmentId = this.voiceLines.get(heardAs);
      return segmentId === undefined ? [] : [[segmentId, voice] as const];
    });
    if (known.length === 0) return;
    this.answerSplit(known);
    const moved = labelLines(this.meeting.id, known);
    if (moved.length > 0) announcePeople(this.meeting.id, moved, false, this.deps.publish);
  }

  private answerSplit(labels: readonly VoiceLabel[]): void {
    const heard = new Map(labels);
    for (const [segmentId, split] of this.splits) {
      const voice = heard.get(segmentId);
      if (voice === undefined) continue;
      if (voice === null) {
        if (split.person !== null) continue;
        this.giveUp(segmentId);
        return;
      }
      if (knownVoice(this.meeting.id, voice)) continue;
      this.forgetSplit(segmentId);
      if (split.person !== null) this.teach(adoptVoice(this.meeting.id, voice, split.person));
      else this.moveLine(segmentId, splitLine(this.meeting.id, segmentId, voice));
      return;
    }
  }

  private giveUp(segmentId: number): void {
    const split = this.splits.get(segmentId);
    if (!split || split.person !== null) return;
    clearTimeout(split.timer);
    split.person = newPerson(this.meeting.id);
    assignLine(this.meeting.id, segmentId, split.person);
    this.moveLine(segmentId, split.person);
  }

  private moveLine(segmentId: number, personId: number): void {
    announcePeople(this.meeting.id, [{ id: segmentId, personId }], false, this.deps.publish);
  }

  private settleSplits(): void {
    for (const segmentId of [...this.splits.keys()]) {
      this.giveUp(segmentId);
      this.forgetSplit(segmentId);
    }
  }

  private heardWarning(code: string, message: string): void {
    if (code === "voices_unavailable") {
      this.meeting.voices = false;
      this.persist();
      return;
    }
    const channel = deviceChannel(code, message);
    if (code === "device_restored") {
      if (channel) this.restored(channel);
      return;
    }
    const text = engineWarning(plainDetail(code), plainDetail(message), this.meeting.listenOthers) || "the audio engine reported a problem";
    if (channel) {
      this.deviceWarnings.set(channel, text);
      if (code === "device_waiting") this.awaitedDevices.add(channel);
      else this.awaitedDevices.delete(channel);
    }
    this.warn(text);
  }

  private delivering(channel: MeetingChannel): void {
    if (this.awaitedDevices.has(channel)) this.restored(channel);
  }

  private restored(channel: MeetingChannel): void {
    this.awaitedDevices.delete(channel);
    const shown = this.deviceWarnings.get(channel);
    if (shown === undefined) return;
    this.deviceWarnings.delete(channel);
    if (this.meeting.warning !== shown) return;
    this.meeting.warning = this.standingWarning();
    this.persist();
  }

  private addCost(usd: number): void {
    if (this.discarded || usd <= 0) return;
    this.meeting.costUsd += usd;
    this.persist();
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
        if (event.rms > SILENCE_RMS) this.delivering(event.channel);
        this.deps.publish({ kind: "level", meetingId: this.meeting.id, channel: event.channel, rms: event.rms });
        return;
      case "segment":
        this.delivering(event.channel);
        this.heard(event);
        return;
      case "voices":
        this.label(event.labels);
        return;
      case "warning":
        this.heardWarning(event.code, event.message);
        return;
      case "error":
        this.engineError = engineFailure(plainDetail(event.code), plainDetail(event.message)) || "the audio engine failed";
        return;
      case "stopped":
        return;
    }
  }

  private onExit(exit: EngineExit): void {
    if (this.closed || this.stopping) return;
    this.end("failed", this.engineError ?? (plainDetail(exit.error ?? "") || `the audio engine exited unexpectedly (code ${exit.code ?? "?"})`));
  }

  private heard(event: Extract<EngineEvent, { type: "segment" }>): void {
    const now = this.deps.now();
    const hang = event.endMs - event.startMs >= FORCED_SPLIT_MS ? 0 : VAD_HANG_MS;
    const { channel, startMs, endMs, text, sttMs, queueMs } = event;
    const item: FeedItem = { segment: { id: 0, channel, startMs, endMs, text, sttMs, queueMs, personId: null }, endedAt: now - queueMs - sttMs - hang };
    this.lastSpeechAt = now;
    if (channel !== "me" || !this.meeting.listenOthers) {
      this.accept(item);
      if (channel === "others" && event.segmentId !== null) {
        this.voiceLines.set(event.segmentId, item.segment.id);
        this.engineIds.set(item.segment.id, event.segmentId);
      }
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
    if (!this.stopping) this.assistant.hear(item);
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
        .catch((err: unknown) => this.warn(`the summary failed: ${reportFailure("summary", err instanceof Error ? err.message : String(err))}`))
        .finally(() => {
          this.summaryRun = null;
        });
    }
  }

  private async summarize(final: boolean, abandoned: () => boolean, reread = false): Promise<void> {
    if (abandoned()) return;
    const segments = listSegments(this.meeting.id).filter((segment) => segment.id > this.summarizedUpTo);
    const last = segments.at(-1);
    if (!last) return;
    this.lastSummaryAt = this.deps.now();
    const lane = this.deps.lanes.quick(summarySystemPrompt(this.nonce));
    this.summaryLane = lane;
    const previous = getSummary(this.meeting.id);
    const known = listPeople(this.meeting.id);
    const reply = await lane.ask(summaryMessage(previous, spoken(this.meeting.id, segments), this.meeting.participants, this.nonce), this.deps.limits.summaryTimeoutMs);
    lane.kill("done");
    if (abandoned()) return;
    this.addCost(reply.costUsd);
    const draft = reply.ok ? parseSummary(reply.text) : null;
    if (!draft) {
      if (reply.ok && !reread) return this.summarize(final, abandoned, true);
      const plain = reportFailure(final ? "closing" : "summary", reply.ok ? UNREADABLE : reply.error);
      if (final) this.warn(`the final summary failed: ${plain}`);
      return;
    }
    const summary = { ...draft, people: mergePeople(previous?.people ?? [], draft.people), updatedAt: this.deps.now() };
    saveSummary(this.meeting.id, sealSummary(summary, known));
    this.summarizedUpTo = last.id;
    this.deps.publish({ kind: "summary", meetingId: this.meeting.id, summary: getSummary(this.meeting.id) ?? summary });
  }

  private async finish(): Promise<void> {
    try {
      await this.engine?.stop(this.deps.limits.engineStopTimeoutMs);
      if (this.closed) return;
      this.settleSplits();
      for (const held of [...this.held]) this.release(held);
      this.assistant.settle();
      if (this.summaryRun) {
        this.summaryLane?.kill("the meeting is finishing");
        await this.summaryRun;
      }
      if (this.closed) return;
      await this.summarize(true, () => this.closed);
      this.end("done", null);
    } catch (err) {
      reportFailure("closing", err instanceof Error ? err.message : String(err));
      this.end("failed", "could not finish the meeting; the transcript is kept");
    }
  }

  private async summarizeAfterFailure(): Promise<void> {
    try {
      await this.summaryRun;
      await this.summarize(true, () => this.discarded);
    } catch (err) {
      if (!this.discarded) this.warn(`the final summary failed: ${reportFailure("closing", err instanceof Error ? err.message : String(err))}`);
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
    this.assistant.close();
    this.summaryLane?.kill("the meeting ended");
    this.engine?.kill();
    this.settleSplits();
    for (const held of [...this.held]) this.release(held);
    this.closed = true;
    this.assistant.settle();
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
