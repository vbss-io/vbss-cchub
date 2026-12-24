import { isAbsolute, relative } from "node:path";
import { config } from "../config.js";
import { AnswerDesk } from "./answer.js";
import { borrowing, CardBoard } from "./board.js";
import { sessionHistory, type MeetingWorkspace } from "./context.js";
import { DeepDesk, type DeskJob } from "./desk.js";
import { findDocs, NO_DOCS, type DocMaterial } from "./doc-finder.js";
import { failureMessage, reportFailure, UNREADABLE, type LaneKind } from "./failures.js";
import type { LaneFactory } from "./lane-config.js";
import { scanTree, type TreeScan } from "./lane-guard.js";
import type { LaneReply } from "./lane.js";
import type { MeetingLimits } from "./limits.js";
import { knownSources, parseAnswer, parseCheck, parseGate, parsePrep, pathsOnly, splitAnswer, streamedAnswer, STRUCTURED, type CheckResult } from "./parse.js";
import {
  answerContextMessage,
  answerNotesMessage,
  answerSystemPrompt,
  answerTurnMessage,
  checkMessage,
  type Asker,
  deepAnswerMessage,
  deepSystemPrompt,
  gateMessage,
  gateSystemPrompt,
  prepMessage,
  type MeetingNotes,
  type SessionHistory,
} from "./prompts.js";
import { spoken } from "./people.js";
import { QuickFeed, type FeedItem } from "./quick.js";
import { classifyLine, isDirect, isTopiclessCall, namesAssistant, type LineKind } from "./routing.js";
import { normalizeText, sameQuestion } from "./similarity.js";
import { getSummary, listSegments, saveMeeting } from "./store.js";
import { MeetingError, type CardOrigin, type Meeting, type MeetingCard, type MeetingChannel, type MeetingEvent } from "./types.js";

const TURN_CONTEXT = 12;
const CONTEXT_LINES = 40;
const RANKED_PATHS = 60;
const MAX_JOINED = 600;
const SCAN_TTL_MS = 60_000;
const CHECK_SLOTS = 2;
const CHECK_TURNS_PER_LANE = 8;
const CHECK_DOC_CHARS = 16_000;
const PREP_HISTORY_CHARS = 20_000;
const SENTENCE_END = /[.?!\u2026]["'\u201d\u2019)\]]*\s*$/;
const QUESTION_END = /\?["')\s]*$/;
const CALL_WAIT_MS = 10_000;

const within = (path: string, folder: string): boolean => {
  const inside = relative(folder, path);
  return !inside.startsWith("..") && !isAbsolute(inside);
};

const slashed = (path: string): string => path.replace(/\\/g, "/");

function checkDocs(docs: DocMaterial, cited: readonly string[]): DocMaterial {
  const named = (path: string): boolean => cited.some((source) => slashed(path).endsWith(slashed(source)));
  const excerpts: DocMaterial["excerpts"] = [];
  const others: string[] = [];
  let left = CHECK_DOC_CHARS;
  for (const excerpt of [...docs.excerpts].sort((a, b) => Number(named(b.path)) - Number(named(a.path)))) {
    if (excerpt.text.length <= left) {
      excerpts.push(excerpt);
      left -= excerpt.text.length;
    } else others.push(excerpt.path);
  }
  return { excerpts, paths: [...others, ...docs.paths] };
}

function latest(history: readonly SessionHistory[], budget: number): SessionHistory[] {
  const share = Math.floor(budget / Math.max(history.length, 1));
  return history.map((session) => {
    let used = 0;
    let from = session.lines.length;
    while (from > 0 && used + (session.lines[from - 1]?.length ?? 0) <= share) {
      from -= 1;
      used += session.lines[from]?.length ?? 0;
    }
    return { title: session.title, lines: session.lines.slice(from) };
  });
}

export interface AssistantDeps {
  now: () => number;
  limits: MeetingLimits;
  lanes: LaneFactory;
  publish: (event: MeetingEvent) => void;
  cost: (usd: number) => void;
  trouble: (error: string | null) => void;
  warn: (message: string) => void;
  changed: () => void;
}

interface Material {
  history: SessionHistory[];
  docs: DocMaterial;
}

interface Heard {
  channel: MeetingChannel;
  startMs: number;
  endMs: number;
  text: string;
  ids: number[];
  kind: LineKind;
  cardId: string | null;
  own: boolean;
  engaged: boolean;
}

interface Routed {
  id: string;
  own: boolean;
}

interface LiveAnswer {
  key: string;
  question: string;
  borrowed: MeetingCard | null;
  text: string;
  publishedAt: number;
  timer: NodeJS.Timeout | null;
  reread: boolean;
  topicless: boolean;
  spoken: number;
  from: Asker;
  skippable: boolean;
}

export class MeetingAssistant {
  private readonly board: CardBoard;
  private readonly quick: QuickFeed;
  private readonly answers: AnswerDesk;
  private readonly prep: DeepDesk;
  private readonly checks: DeepDesk;
  private readonly live = new Map<string, LiveAnswer>();
  private readonly checking = new Map<string, number>();
  private readonly deepening = new Set<string>();
  private material: Promise<Material> = Promise.resolve({ history: [], docs: NO_DOCS });
  private scanned: { at: number; tree: Promise<TreeScan> } | null = null;
  private previous: Heard | null = null;
  private previousMine: Heard | null = null;
  private spoken = 0;
  private sequence = 0;
  private brief = "";
  private glossary: string[] = [];
  private ranked: string[] = [];
  private readonly listedSources = new Set<string>();
  private readonly asked = new Map<string, string>();
  private closed = false;

  constructor(
    private readonly meeting: Meeting,
    private readonly workspace: MeetingWorkspace,
    private readonly nonce: string,
    private readonly deps: AssistantDeps,
  ) {
    const { limits, lanes } = deps;
    this.board = new CardBoard(meeting.id, deps.now, (card) => deps.publish({ kind: "card", meetingId: meeting.id, card }));
    this.quick = new QuickFeed({
      open: () => lanes.quick(gateSystemPrompt({ ...this.notes(), knownQuestions: this.board.questions(), oneMicrophone: !meeting.listenOthers }, this.nonce)),
      message: (segments, handled) => gateMessage(spoken(meeting.id, segments), this.nonce, handled),
      readable: (text) => /^\W*NONE\b/i.test(text) || parseGate(text) !== null,
      reply: (text, batch) => this.gated(text, batch),
      cost: deps.cost,
      trouble: deps.trouble,
      limits,
    });
    this.answers = new AnswerDesk({
      open: () => lanes.answer(answerSystemPrompt(this.nonce, !meeting.listenOthers)),
      context: () => this.answerContext(),
      cost: deps.cost,
      trouble: deps.trouble,
      timeoutMs: limits.answerTimeoutMs,
      warmTimeoutMs: limits.answerWarmTimeoutMs,
      turnsPerLane: limits.answerTurnsPerLane,
    });
    const deepLane = async () => lanes.deep(deepSystemPrompt(this.nonce), { cwd: workspace.cwd, addDirs: workspace.repos, scan: await this.scan() });
    this.prep = new DeepDesk(deepLane, deps.cost, 0);
    this.checks = new DeepDesk(deepLane, deps.cost, limits.checkQueue, { slots: CHECK_SLOTS, newestFirst: true, turnsPerLane: CHECK_TURNS_PER_LANE });
  }

  start(): void {
    this.material = this.gather();
    this.material.catch(() => undefined);
    this.answers.start();
    this.quick.start();
    this.prep.submit(this.prepJob());
  }

  hear(item: FeedItem): void {
    if (this.closed) return;
    const { segment } = item;
    const mine = segment.channel === "me" && this.meeting.listenOthers;
    const previous = mine ? this.previousMine : this.previous;
    const own = classifyLine(segment.text);
    const same = previous !== null && previous.channel === segment.channel && segment.startMs >= previous.startMs;
    const near = same && segment.startMs - previous.endMs < this.deps.limits.joinGapMs && previous.text.length + segment.text.length < MAX_JOINED;
    let text = segment.text;
    let ids = [segment.id];
    let extend: string | null = null;
    const called = isTopiclessCall(segment.text);
    if (own !== "noise" && !called) this.spoken += 1;
    const waiting = mine && same && previous.engaged && segment.startMs - previous.endMs < CALL_WAIT_MS && (previous.cardId === null || isTopiclessCall(previous.text));
    if (mine && !namesAssistant(segment.text) && !waiting && !(near && previous.engaged && !SENTENCE_END.test(previous.text))) {
      this.quick.push({ ...item, handled: true });
      this.remember(mine, { channel: segment.channel, startMs: segment.startMs, endMs: segment.endMs, text, ids, kind: own, cardId: null, own: false, engaged: false });
      return;
    }
    if (waiting && own === "noise") {
      this.quick.push({ ...item, handled: true });
      return;
    }
    if (near && previous.cardId !== null) {
      if (called && this.live.has(previous.cardId)) {
        this.quick.push({ ...item, handled: true });
        return;
      }
      if (!called && previous.own && !QUESTION_END.test(previous.text) && this.live.has(previous.cardId) && own !== "noise" && (isDirect(own) || !SENTENCE_END.test(previous.text))) extend = previous.cardId;
    }
    const calls = namesAssistant(segment.text);
    const completes =
      !called &&
      previous !== null &&
      previous.cardId === null &&
      ((near && (!calls || !SENTENCE_END.test(previous.text)) && (previous.kind !== "noise" || namesAssistant(previous.text)) && (!mine || previous.engaged || calls)) || (waiting && isDirect(own)));
    if (extend !== null || completes) {
      text = `${previous?.text ?? ""} ${segment.text}`;
      ids = [...(previous?.ids ?? []), segment.id];
    }
    const kind = classifyLine(text);
    const direct = extend !== null || isDirect(kind);
    this.quick.push({ ...item, handled: mine || direct || kind === "noise" });
    if (direct) this.quick.markHandled(ids);
    const named = namesAssistant(text);
    const routed = direct ? this.route(text, "live", segment.id, item.endedAt, extend, mine || named ? "call" : "room", isTopiclessCall(text)) : null;
    this.remember(mine, { channel: segment.channel, startMs: segment.startMs, endMs: segment.endMs, text, ids, kind, cardId: routed?.id ?? null, own: routed?.own ?? false, engaged: named || (mine && direct) });
  }

  private remember(mine: boolean, line: Heard): void {
    this.previous = line;
    if (mine) this.previousMine = line;
  }

  ask(question: string): MeetingCard {
    const { id: cardId } = this.route(question, "manual", null, this.deps.now(), null, "typed", false);
    const card = this.board.get(cardId);
    if (!card) throw new MeetingError(404, "card not found");
    return borrowing(card, this.live.get(cardId)?.borrowed ?? null);
  }

  deepen(cardId: string): MeetingCard {
    const card = this.board.get(cardId);
    if (!card) throw new MeetingError(404, "card not found");
    if (this.live.has(cardId) || this.deepening.has(cardId)) return card;
    const version = this.claim(cardId);
    this.deepening.add(cardId);
    const pending = this.board.save({ ...card, answer: card.status === "failed" ? "" : card.answer, status: "pending", check: "running" });
    this.checks.submit({
      key: `${cardId}:${version}`,
      auto: false,
      timeoutMs: this.deps.limits.deepTimeoutMs,
      message: () =>
        deepAnswerMessage(
          { question: card.question, current: card.status === "failed" ? "" : card.answer, brief: this.brief, participants: this.meeting.participants, recent: this.recent(TURN_CONTEXT), paths: this.ranked },
          this.nonce,
        ),
      done: (reply) => this.deepened(cardId, version, card, reply),
    });
    return pending;
  }

  close(): void {
    this.closed = true;
    for (const answer of this.live.values()) if (answer.timer) clearTimeout(answer.timer);
    this.live.clear();
    this.checking.clear();
    this.deepening.clear();
    this.quick.close();
    this.answers.close();
    this.prep.close();
    this.checks.close();
  }

  settle(): void {
    this.board.settlePending();
  }

  private scan(): Promise<TreeScan> {
    if (!this.scanned || performance.now() - this.scanned.at > SCAN_TTL_MS) this.scanned = { at: performance.now(), tree: scanTree([this.workspace.cwd, ...this.workspace.repos]) };
    return this.scanned.tree;
  }

  private async gather(): Promise<Material> {
    const { title, focus, sessionIds } = this.meeting;
    const history = await sessionHistory(sessionIds);
    const docs = await findDocs(await this.scan(), { title, focus, history }, (path) => within(path, config.dataDir)).catch(() => NO_DOCS);
    const paths = [...docs.excerpts.map((excerpt) => excerpt.path), ...docs.paths];
    this.ranked = paths.slice(0, RANKED_PATHS);
    for (const path of paths) this.listedSources.add(path);
    return { history, docs };
  }

  private notes(): MeetingNotes {
    const { focus, participants, id } = this.meeting;
    return { focus, participants, brief: this.brief, glossary: this.glossary, summary: getSummary(id) };
  }

  private recent(count: number) {
    return spoken(this.meeting.id, listSegments(this.meeting.id).slice(-count));
  }

  private async answerContext(): Promise<string[]> {
    const { history, docs } = await this.material.catch((): Material => ({ history: [], docs: NO_DOCS }));
    const { focus, participants } = this.meeting;
    const stable = answerContextMessage({ focus, participants, history, docs }, this.nonce);
    const notes = answerNotesMessage(this.notes(), this.recent(CONTEXT_LINES), this.nonce);
    return notes === null ? [stable] : [stable, notes];
  }

  private inFlight(question: string): string | null {
    for (const [cardId, answer] of this.live) if (sameQuestion(answer.question, question)) return cardId;
    return null;
  }

  private answeringLatest(): string | null {
    for (const [cardId, answer] of this.live) if (answer.spoken === this.spoken) return cardId;
    return null;
  }

  private askedAs(question: string): Set<string> {
    return new Set([...this.asked].filter(([, line]) => sameQuestion(line, question)).map(([cardId]) => cardId));
  }

  private route(question: string, origin: CardOrigin, segmentId: number | null, endedAt: number, extend: string | null, from: Asker, topicless: boolean): Routed {
    const extended = extend === null ? null : this.board.get(extend);
    if (extended) {
      const source = this.live.get(extended.id)?.borrowed ?? null;
      const borrowed = source && sameQuestion(source.question, question) ? source : null;
      const card = this.board.save({ ...extended, question, segmentId }, borrowed);
      this.asked.set(card.id, question);
      this.answer(card, borrowed, endedAt, from, topicless);
      return { id: card.id, own: true };
    }
    const running = topicless ? this.answeringLatest() : this.inFlight(question);
    if (running !== null) return { id: running, own: false };
    const borrowed = topicless ? null : this.board.earlier(question, this.askedAs(question));
    const card = this.board.add({ origin, question, answer: "", confidence: "check", depth: "quick", status: "pending", sources: [], segmentId, latencyMs: null }, borrowed);
    if (!topicless) this.asked.set(card.id, question);
    this.answer(card, borrowed, endedAt, from, topicless);
    return { id: card.id, own: true };
  }

  private answer(card: MeetingCard, borrowed: MeetingCard | null, endedAt: number, from: Asker, topicless: boolean): void {
    const previous = this.live.get(card.id);
    if (previous) {
      this.answers.cancel(previous.key);
      if (previous.timer) clearTimeout(previous.timer);
    }
    this.sequence += 1;
    const job: LiveAnswer = { key: `${card.id}:${this.sequence}`, question: card.question, borrowed, text: "", publishedAt: 0, timer: null, reread: false, topicless, spoken: this.spoken, from, skippable: from === "room" && !borrowed };
    this.live.set(card.id, job);
    this.submit(card.id, job, endedAt);
  }

  private submit(cardId: string, job: LiveAnswer, endedAt: number): void {
    this.answers.submit({
      key: job.key,
      message: () =>
        answerTurnMessage(
          {
            question: job.question,
            earlier: job.borrowed?.answer ?? "",
            recent: this.recent(job.topicless ? CONTEXT_LINES : TURN_CONTEXT),
            covered: job.topicless ? this.board.covered(cardId).filter((question) => !isTopiclessCall(question)) : null,
            from: job.from,
            skippable: job.skippable,
          },
          this.nonce,
        ),
      partial: (text) => this.stream(cardId, job, text),
      done: (reply) => this.answered(cardId, job, endedAt, reply),
    });
  }

  private stream(cardId: string, job: LiveAnswer, partial: string): void {
    if (this.live.get(cardId) !== job || job.borrowed) return;
    job.text = streamedAnswer(partial);
    if (job.text === "" || job.timer) return;
    const wait = job.publishedAt + this.deps.limits.streamEveryMs - this.deps.now();
    if (wait <= 0) this.show(cardId, job);
    else {
      job.timer = setTimeout(() => {
        job.timer = null;
        this.show(cardId, job);
      }, wait);
    }
  }

  private show(cardId: string, job: LiveAnswer): void {
    const card = this.board.get(cardId);
    if (!card || this.live.get(cardId) !== job) return;
    job.publishedAt = this.deps.now();
    this.board.preview({ ...card, answer: job.text, status: "pending" });
  }

  private answered(cardId: string, job: LiveAnswer, endedAt: number, reply: LaneReply): void {
    if (this.closed || this.live.get(cardId) !== job) return;
    if (job.timer) clearTimeout(job.timer);
    job.timer = null;
    const card = this.board.get(cardId);
    const result = reply.ok ? splitAnswer(reply.text) : null;
    if (card && result?.skip && job.skippable && !card.pinned) {
      this.live.delete(cardId);
      this.board.save({ ...card, answer: "", status: "ready", check: "none", dismissed: true });
      return;
    }
    const unreadable = reply.ok && (!result || result.answer === "" || STRUCTURED.test(result.answer));
    if (card && unreadable && !job.reread) {
      job.reread = true;
      job.skippable = false;
      this.submit(cardId, job, endedAt);
      return;
    }
    this.live.delete(cardId);
    if (!card) return;
    if (!result || unreadable) {
      if (unreadable) reportFailure("answer", UNREADABLE);
      this.fail(card, "answer", unreadable ? UNREADABLE : reply.error, job.borrowed);
      return;
    }
    const verify = result.project && !card.dismissed;
    const saved = this.board.save({
      ...card,
      question: job.from !== "typed" && result.topic !== "" ? result.topic : card.question,
      answer: result.answer,
      confidence: result.confidence,
      depth: "quick",
      status: "ready",
      sources: knownSources(result.sources, this.brief, this.listedSources),
      latencyMs: Math.max(0, this.deps.now() - endedAt),
      check: verify ? "running" : "none",
    });
    if (verify) this.verify(saved, job.from !== "typed");
  }

  private fail(card: MeetingCard, kind: LaneKind, error: string | null, borrowed: MeetingCard | null = null): void {
    if (borrowed && [borrowed.question, this.asked.get(borrowed.id) ?? ""].some((line) => normalizeText(line) === normalizeText(card.question))) this.board.save({ ...borrowing(card, borrowed), status: "ready", check: "none" }); else if (card.answer !== "" && card.status !== "failed") this.board.save({ ...card, status: "ready", check: "none" });
    else this.board.save({ ...card, status: "failed", answer: failureMessage(kind, error), confidence: "check", check: "none" });
  }

  private claim(cardId: string): number {
    this.sequence += 1;
    this.checking.set(cardId, this.sequence);
    this.checks.discard((job) => job.key.startsWith(`${cardId}:`));
    return this.sequence;
  }

  private verify(card: MeetingCard, first: boolean, reread = false): void {
    const version = this.claim(card.id);
    let prepared: MeetingCard[] = [];
    this.checks.submit({
      key: `${card.id}:${version}`,
      auto: true,
      first,
      timeoutMs: this.deps.limits.checkTimeoutMs,
      message: async (fresh) => {
        const docs = fresh ? checkDocs((await this.material).docs, card.sources) : null;
        prepared = this.board.prepared();
        return checkMessage(
          { question: card.question, answer: card.answer, sources: card.sources, participants: this.meeting.participants, docs, paths: docs?.paths ?? [], recent: this.recent(TURN_CONTEXT), prepared },
          this.nonce,
        );
      },
      done: (reply) => {
        if (!reread && reply.ok && !parseCheck(reply.text) && this.checking.get(card.id) === version) this.verify(card, first, true);
        else this.verified(card.id, version, reply, prepared);
      },
      dropped: () => this.verified(card.id, version, null),
    });
  }

  private correct(prepared: readonly MeetingCard[], result: CheckResult): void {
    if (result.verdict === "unsettled") return;
    for (const correction of result.prepared) {
      const listed = prepared[correction.number - 1];
      const card = listed ? this.board.get(listed.id) : null;
      if (!card || card.dismissed) continue;
      const sources = result.sources.length > 0 ? pathsOnly(result.sources) : card.sources;
      this.board.save({ ...card, answer: correction.answer, check: "updated", confidence: "known", depth: "deep", sources });
    }
  }

  private verified(cardId: string, version: number, reply: LaneReply | null, prepared: readonly MeetingCard[] = []): void {
    if (this.closed || this.checking.get(cardId) !== version) return;
    this.checking.delete(cardId);
    const card = this.board.get(cardId);
    if (!card) return;
    const result = reply?.ok ? parseCheck(reply.text) : null;
    if (reply && !result) reportFailure("check", reply.ok ? UNREADABLE : reply.error);
    if (result) this.correct(prepared, result);
    const sources = result && result.sources.length > 0 ? pathsOnly(result.sources) : card.sources;
    if (result?.verdict === "confirmed") this.board.save({ ...card, check: "confirmed", confidence: "known", depth: "deep", sources });
    else if (result?.verdict === "updated" && result.answer !== "") this.board.save({ ...card, check: "updated", answer: result.answer, confidence: "known", depth: "deep", sources });
    else this.board.save({ ...card, check: "none", confidence: result ? "check" : card.confidence });
  }

  private deepened(cardId: string, version: number, asked: MeetingCard, reply: LaneReply, reread = false): void {
    if (this.closed || this.checking.get(cardId) !== version) return;
    if (!reread && reply.ok && !parseAnswer(reply.text)) {
      this.checks.submit({
        key: `${cardId}:${version}:again`,
        auto: false,
        timeoutMs: this.deps.limits.deepTimeoutMs,
        message: () => deepAnswerMessage({ question: asked.question, current: asked.status === "failed" ? "" : asked.answer, brief: this.brief, participants: this.meeting.participants, recent: this.recent(TURN_CONTEXT), paths: this.ranked }, this.nonce),
        done: (next) => this.deepened(cardId, version, asked, next, true),
      });
      return;
    }
    this.checking.delete(cardId);
    this.deepening.delete(cardId);
    const card = this.board.get(cardId);
    if (!card) return;
    const result = reply.ok ? parseAnswer(reply.text) : null;
    if (!result) {
      const error = reply.ok ? UNREADABLE : reply.error;
      reportFailure("deeper", error);
      this.fail({ ...card, status: asked.status === "failed" ? "failed" : card.status }, "deeper", error);
      return;
    }
    const latencyMs = card.latencyMs ?? (card.origin === "manual" ? this.deps.now() - card.createdAt : null);
    const check = result.confidence !== "known" ? "none" : card.answer === "" || asked.status === "failed" ? "confirmed" : "updated";
    this.board.save({ ...card, ...result, depth: "deep", status: "ready", latencyMs, check });
  }

  private gated(text: string, batch: FeedItem[]): void {
    const question = parseGate(text);
    const open = batch.filter((item) => !item.handled);
    const trigger = open.filter((item) => item.segment.channel === "others").at(-1) ?? open.at(-1);
    if (this.closed || !question || !trigger) return;
    const repeated = this.board.matches(question, this.askedAs(question)).some((card) => card.origin !== "prep" && this.deps.now() - card.createdAt < this.deps.limits.gateRepeatMs);
    if (this.inFlight(question) !== null || repeated) return;
    this.route(question, "live", trigger.segment.id, trigger.endedAt, null, "room", false);
  }

  private prepJob(reread = false): DeskJob {
    return {
      key: "prep",
      auto: false,
      timeoutMs: this.deps.limits.prepTimeoutMs,
      message: async () => {
        const { history, docs } = await this.material;
        const { title, focus, participants } = this.meeting;
        return prepMessage({ title, focus, participants, repos: [this.workspace.cwd, ...this.workspace.repos], history: latest(history, PREP_HISTORY_CHARS), docs }, this.nonce);
      },
      done: (reply) => this.prepared(reply, reread),
    };
  }

  private prepared(reply: LaneReply, reread: boolean): void {
    if (this.closed) return;
    const prep = reply.ok ? parsePrep(reply.text) : null;
    if (!prep && reply.ok && !reread) {
      this.prep.submit(this.prepJob(true));
      return;
    }
    this.prep.close();
    if (!prep) {
      this.meeting.prep = "failed";
      this.deps.warn(`preparation failed: ${reportFailure("prep", reply.ok ? UNREADABLE : reply.error)}`);
      return;
    }
    this.brief = prep.brief;
    this.glossary = prep.glossary;
    for (const card of prep.cards) for (const source of card.sources) this.listedSources.add(source);
    for (const draft of prep.cards) {
      if (this.board.matches(draft.question).some((card) => card.origin === "prep")) continue;
      this.board.add({ ...draft, origin: "prep", depth: "deep", status: "ready", segmentId: null, latencyMs: null });
    }
    this.meeting.prep = "ready";
    saveMeeting(this.meeting);
    this.deps.changed();
    void this.quick.refresh();
    void this.answers.refresh();
  }
}
