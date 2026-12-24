import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";
import { getSettings } from "../delegation-store.js";
import { broadcast } from "../sse.js";
import { CardBoard } from "./board.js";
import { MEETINGS_CATALOG, type CatalogAsset } from "./catalog.js";
import { assertSessions, resolveWorkspace } from "./context.js";
import type { FetchLike } from "./download.js";
import { engineStarter, type EngineStarter } from "./engine.js";
import type { ParsedStart } from "./input.js";
import { AssetManager } from "./installer.js";
import { laneFactory, type LaneFactory } from "./lane-config.js";
import { announcePeople, assignLine, findLine, findPerson, joinPeople, newPerson, renamePerson, type PeopleChange } from "./people.js";
import { sweepPrompts } from "./prompt-file.js";
import { MEETING_LIMITS, type MeetingLimits } from "./limits.js";
import { MeetingSession } from "./session.js";
import { deleteMeeting, getCard, getMeeting, getSummary, listCards, listMeetings, listPeople, listSegments, recoverInterrupted } from "./store.js";
import { MeetingError, type Meeting, type MeetingCard, type MeetingDetail, type MeetingEvent, type MeetingsStatus } from "./types.js";

export interface MeetingsDeps {
  root: string;
  catalog: readonly CatalogAsset[];
  fetch: FetchLike;
  now: () => number;
  limits: MeetingLimits;
  lanes: LaneFactory;
  engine: EngineStarter;
  engineBinary: () => boolean;
  platformSupported: boolean;
  publish: (event: MeetingEvent) => void;
}

export function defaultDeps(): MeetingsDeps {
  const root = join(config.dataDir, "meetings");
  return {
    root,
    catalog: MEETINGS_CATALOG,
    fetch: (url, init) => fetch(url, init),
    now: Date.now,
    limits: MEETING_LIMITS,
    lanes: laneFactory({ bin: config.claudeBin, argsPrefix: config.claudeArgsPrefix }, root),
    engine: engineStarter({ bin: config.meetingsEngineBin, argsPrefix: config.meetingsEngineArgsPrefix }, config.dataDir),
    engineBinary: () => existsSync(config.meetingsEngineBin),
    platformSupported: process.platform === "win32" && process.arch === "x64",
    publish: (event) => broadcast("meetings", event),
  };
}

export class MeetingsService {
  readonly assets: AssetManager;
  private session: MeetingSession | null = null;
  private starting = false;
  private down = false;
  private readonly wrapping = new Set<MeetingSession>();

  constructor(private readonly deps: MeetingsDeps) {
    this.assets = new AssetManager({
      root: deps.root,
      catalog: deps.catalog,
      fetch: deps.fetch,
      now: deps.now,
      onChange: () => deps.publish({ kind: "assets", status: this.status() }),
    });
  }

  status(): MeetingsStatus {
    const assets = this.assets.snapshot();
    const engineBinary = this.deps.engineBinary();
    const { platformSupported } = this.deps;
    return {
      ready: platformSupported && engineBinary && this.assets.ready(),
      voicesReady: platformSupported && this.assets.optionalReady(),
      engineBinary,
      platformSupported,
      assets,
      activeMeetingId: this.session?.id ?? null,
    };
  }

  install(voices = false): MeetingsStatus {
    this.assertPlatform();
    this.assets.install(voices);
    return this.status();
  }

  async cancelInstall(): Promise<MeetingsStatus> {
    await this.assets.cancel();
    return this.status();
  }

  list(): Meeting[] {
    return listMeetings();
  }

  detail(id: string): MeetingDetail {
    const meeting = this.meeting(id);
    return { meeting, segments: listSegments(id), cards: listCards(id), summary: getSummary(id), people: listPeople(id) };
  }

  renamePerson(id: string, personId: number, name: string): PeopleChange {
    this.meeting(id);
    this.assertPerson(id, personId);
    const teach = renamePerson(id, personId, name);
    this.live(id)?.teach(teach);
    return announcePeople(id, [], true, this.deps.publish);
  }

  mergePerson(id: string, personId: number, into: number): PeopleChange {
    this.meeting(id);
    this.assertPerson(id, personId);
    if (into === personId) throw new MeetingError(400, "pick another person");
    this.assertPerson(id, into);
    const { segments, teach } = joinPeople(id, personId, into);
    this.live(id)?.teach(teach);
    return announcePeople(id, segments, true, this.deps.publish);
  }

  assignSegment(id: string, segmentId: number, personId: number | "new" | null): PeopleChange {
    this.meeting(id);
    const line = findLine(id, segmentId);
    if (!line) throw new MeetingError(404, "line not found");
    if (line.channel !== "others") throw new MeetingError(400, "only lines from the computer audio can have a person");
    if (personId === "new") return this.somebodyElse(id, segmentId);
    if (personId !== null) this.assertPerson(id, personId);
    const session = this.live(id);
    session?.forgetSplit(segmentId);
    const teach = assignLine(id, segmentId, personId);
    session?.teach(teach);
    return announcePeople(id, [{ id: segmentId, personId }], false, this.deps.publish);
  }

  async start(input: ParsedStart): Promise<MeetingDetail> {
    if (this.session || this.starting) throw new MeetingError(409, "a meeting is already active");
    this.starting = true;
    try {
      const workspace = resolveWorkspace(input.workspace);
      assertSessions(input.sessionIds);
      this.assertPlatform();
      if (!this.deps.engineBinary()) throw new MeetingError(412, "the meetings engine is not installed with this Hub");
      if (!(await this.assets.verifyAll())) throw new MeetingError(412, "the meeting assets are not ready: download and verify them first");
      if (this.down) throw new MeetingError(409, "the Hub is shutting down");
      if (!getSettings().features.meetings) throw new MeetingError(404, "the Meetings plugin is off");
      const voices =
        input.listenOthers && this.assets.optionalReady()
          ? { runtime: join(this.assets.pathOf("voice-runtime"), "onnxruntime.dll"), model: this.assets.pathOf("voice-model") }
          : null;
      const meeting: Meeting = {
        id: randomUUID(),
        title: input.title,
        workspace: input.workspace,
        sessionIds: input.sessionIds,
        focus: input.focus,
        participants: input.participants,
        listenMe: input.listenMe,
        listenOthers: input.listenOthers,
        voices: voices !== null,
        state: "starting",
        prep: "running",
        warning: null,
        error: null,
        startedAt: this.deps.now(),
        endedAt: null,
        costUsd: 0,
      };
      const paths = { engineDir: this.assets.pathOf("engine"), model: this.assets.pathOf("speech"), vad: this.assets.pathOf("vad"), voices };
      this.session = new MeetingSession(meeting, workspace, paths, {
        now: this.deps.now,
        limits: this.deps.limits,
        lanes: this.deps.lanes,
        engine: this.deps.engine,
        publish: this.deps.publish,
        ended: (session) => this.retire(session),
      });
      this.session.start();
      return this.detail(meeting.id);
    } finally {
      this.starting = false;
    }
  }

  pause(id: string): Meeting {
    return this.active(id).pause();
  }

  resume(id: string): Meeting {
    return this.active(id).resume();
  }

  stop(id: string): Meeting {
    const meeting = this.meeting(id);
    return this.session?.id === id ? this.session.stop() : meeting;
  }

  ask(id: string, question: string): MeetingCard {
    return this.active(id).ask(question);
  }

  deepen(id: string, cardId: string): MeetingCard {
    return this.active(id).deepen(cardId);
  }

  patchCard(id: string, cardId: string, patch: { pinned?: boolean; dismissed?: boolean }): MeetingCard {
    this.meeting(id);
    const card = getCard(id, cardId);
    if (!card) throw new MeetingError(404, "card not found");
    return new CardBoard(id, this.deps.now, (next) => this.deps.publish({ kind: "card", meetingId: id, card: next })).save({ ...card, ...patch });
  }

  remove(id: string): void {
    this.meeting(id);
    if (this.session?.id === id) throw new MeetingError(409, "stop the meeting before deleting it");
    this.discardTrailing(id);
    deleteMeeting(id);
    this.deps.publish({ kind: "deleted", meetingId: id });
  }

  recover(): number {
    if (this.session) return 0;
    sweepPrompts();
    return recoverInterrupted(this.deps.now());
  }

  featureChanged(enabled: boolean): void {
    if (enabled) return;
    this.session?.stop("stopped because the Meetings plugin was turned off");
    this.discardTrailing();
    void this.assets.cancel();
  }

  shutdown(reason: string): void {
    this.down = true;
    void this.assets.cancel();
    this.discardTrailing();
    this.session?.shutdown(reason);
  }

  async idle(): Promise<void> {
    await this.session?.done;
    await Promise.all([...this.wrapping].map((session) => session.trailing));
    await this.assets.idle();
  }

  private retire(session: MeetingSession): void {
    if (this.session === session) this.session = null;
    const { trailing } = session;
    if (!trailing) return;
    this.wrapping.add(session);
    void trailing.finally(() => this.wrapping.delete(session));
  }

  private discardTrailing(id?: string): void {
    for (const session of this.wrapping) if (id === undefined || session.id === id) session.discard();
  }

  private assertPlatform(): void {
    if (!this.deps.platformSupported) throw new MeetingError(412, "Meetings needs Windows on x64");
  }

  private somebodyElse(id: string, segmentId: number): PeopleChange {
    const asked = this.live(id)?.somebodyElse(segmentId) ?? false;
    const personId = asked ? null : newPerson(id);
    if (!asked) assignLine(id, segmentId, personId);
    return announcePeople(id, [{ id: segmentId, personId }], false, this.deps.publish);
  }

  private live(id: string): MeetingSession | null {
    return this.session?.id === id ? this.session : null;
  }

  private assertPerson(id: string, personId: number): void {
    if (!findPerson(id, personId)) throw new MeetingError(404, "person not found");
  }

  private meeting(id: string): Meeting {
    const meeting = getMeeting(id);
    if (!meeting) throw new MeetingError(404, "meeting not found");
    return meeting;
  }

  private active(id: string): MeetingSession {
    this.meeting(id);
    if (this.session?.id !== id) throw new MeetingError(409, "the meeting is not active");
    return this.session;
  }
}

let shared: MeetingsService | null = null;

export function meetingsService(): MeetingsService {
  shared ??= new MeetingsService(defaultDeps());
  return shared;
}
