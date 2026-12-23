import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { isOutOfView, isPreparedOnly } from "../../meetings-model";
import type { MeetingCard } from "../../meetings-types";

export const HIGHLIGHT_MS = 4000;
const SETTLE_MS = 60;

export interface CardArrivals {
  fresh: ReadonlySet<string>;
  announcement: string;
  unseen: boolean;
  jump: () => void;
}

const cardElement = (id: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>("[data-card]")].find((element) => element.dataset.card === id) ?? null;

const hidden = (element: HTMLElement, dock: HTMLElement | null): boolean =>
  isOutOfView(element.getBoundingClientRect(), dock?.getBoundingClientRect().bottom ?? 0, window.innerHeight);

export function useCardArrivals(cards: readonly MeetingCard[], dock: RefObject<HTMLElement | null>): CardArrivals {
  const seen = useRef<Set<string> | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const [announcement, setAnnouncement] = useState("");
  const [unseenId, setUnseenId] = useState<string | null>(null);

  const later = useCallback((task: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      task();
    }, ms);
    timers.current.add(timer);
  }, []);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
    };
  }, []);

  useLayoutEffect(() => {
    if (seen.current === null) {
      seen.current = new Set(cards.map((card) => card.id));
      return;
    }
    const added = cards.filter((card) => !seen.current?.has(card.id) && !isPreparedOnly(card) && !card.dismissed);
    for (const card of cards) seen.current.add(card.id);
    const newest = [...added].sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!newest) return;
    const ids = added.map((card) => card.id);
    setFresh((current) => new Set([...current, ...ids]));
    setAnnouncement(added.length === 1 ? `New card: ${newest.question}` : `${added.length} new cards`);
    later(() => setFresh((current) => new Set([...current].filter((id) => !ids.includes(id)))), HIGHLIGHT_MS);
    later(() => {
      const element = cardElement(newest.id);
      if (element && hidden(element, dock.current)) setUnseenId(newest.id);
    }, SETTLE_MS);
  }, [cards, dock, later]);

  useEffect(() => {
    if (unseenId === null) return;
    const check = () => {
      const element = cardElement(unseenId);
      if (!element || !hidden(element, dock.current)) setUnseenId(null);
    };
    window.addEventListener("scroll", check, true);
    return () => window.removeEventListener("scroll", check, true);
  }, [unseenId, dock]);

  const jump = useCallback(() => {
    const element = unseenId === null ? null : cardElement(unseenId);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    element?.scrollIntoView?.({ block: "start", behavior: reduced ? "auto" : "smooth" });
    element?.focus({ preventScroll: true });
    setUnseenId(null);
  }, [unseenId]);

  return { fresh, announcement, unseen: unseenId !== null, jump };
}
