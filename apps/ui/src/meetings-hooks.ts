import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { errorText } from "./hub-request";
import { fetchMeeting, fetchMeetings, fetchMeetingsStatus } from "./meetings-api";
import { createLevelStore, EMPTY_DATA, meetingsReducer, type LevelStore, type MeetingsData } from "./meetings-model";
import type { Meeting, MeetingCard, MeetingDetail, MeetingEvent, MeetingsStatus, MeetingsSubscribe } from "./meetings-types";

export interface MeetingsStore {
  data: MeetingsData;
  levels: LevelStore;
  shownId: string | null;
  loadError: string | null;
  detailError: string | null;
  reload: () => void;
  release: () => void;
  applyStatus: (status: MeetingsStatus) => void;
  applyMeeting: (meeting: Meeting) => void;
  applyCard: (meetingId: string, card: MeetingCard) => void;
  applyStarted: (detail: MeetingDetail) => void;
  applyDeleted: (meetingId: string) => void;
}

export function useMeetings(subscribe: MeetingsSubscribe, enabled: boolean, param: string | null): MeetingsStore {
  const [data, dispatch] = useReducer(meetingsReducer, EMPTY_DATA);
  const [generation, setGeneration] = useState(0);
  const [held, setHeld] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [failedDetail, setFailedDetail] = useState<{ id: string; text: string } | null>(null);
  const levels = useMemo(createLevelStore, []);
  const buffers = useRef(new Set<MeetingEvent[]>());
  const activeId = data.status?.activeMeetingId ?? null;
  const shownId = param ?? activeId ?? held;

  useEffect(() => {
    if (activeId !== null) setHeld(activeId);
  }, [activeId]);

  useEffect(
    () =>
      subscribe((message) => {
        if (message.kind === "reconnect") {
          setGeneration((value) => value + 1);
          return;
        }
        if (message.kind === "level") {
          levels.set(message.meetingId, message.channel, message.rms);
          return;
        }
        for (const buffer of buffers.current) buffer.push(message);
        dispatch({ type: "event", event: message });
      }),
    [subscribe, levels],
  );

  const load = useCallback(<T,>(request: () => Promise<T>, done: (value: T, replay: MeetingEvent[]) => void, failed: (err: unknown) => void) => {
    let alive = true;
    const buffer: MeetingEvent[] = [];
    buffers.current.add(buffer);
    void request()
      .then((value) => {
        if (alive) done(value, [...buffer]);
      })
      .catch((err: unknown) => {
        if (alive) failed(err);
      })
      .finally(() => buffers.current.delete(buffer));
    return () => {
      alive = false;
      buffers.current.delete(buffer);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    return load(
      () => Promise.all([fetchMeetingsStatus(), fetchMeetings()]),
      ([status, meetings], replay) => {
        dispatch({ type: "overview", status, meetings, replay });
        setLoadError(null);
      },
      (err) => setLoadError(errorText(err, "Could not load Meetings.")),
    );
  }, [enabled, generation, load]);

  useEffect(() => {
    if (!enabled || shownId === null) return;
    return load(
      () => fetchMeeting(shownId),
      (detail, replay) => {
        dispatch({ type: "detail", detail, replay });
        setFailedDetail(null);
      },
      (err) => setFailedDetail({ id: shownId, text: errorText(err, "Could not load this meeting.") }),
    );
  }, [enabled, shownId, generation, load]);

  return {
    data,
    levels,
    shownId,
    loadError,
    detailError: failedDetail && failedDetail.id === shownId ? failedDetail.text : null,
    reload: useCallback(() => setGeneration((value) => value + 1), []),
    release: useCallback(() => setHeld(null), []),
    applyStatus: useCallback((status) => dispatch({ type: "event", event: { kind: "assets", status } }), []),
    applyMeeting: useCallback((meeting) => dispatch({ type: "event", event: { kind: "meeting", meeting } }), []),
    applyCard: useCallback((meetingId, card) => dispatch({ type: "event", event: { kind: "card", meetingId, card } }), []),
    applyStarted: useCallback((detail) => dispatch({ type: "started", detail }), []),
    applyDeleted: useCallback((meetingId) => dispatch({ type: "event", event: { kind: "deleted", meetingId } }), []),
  };
}

export interface Action {
  busy: boolean;
  error: string | null;
  run: (task: () => Promise<void>, fallback: string) => Promise<void>;
}

export function useAction(): Action {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (task: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

export function useNow(running: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [running, intervalMs]);
  return now;
}
