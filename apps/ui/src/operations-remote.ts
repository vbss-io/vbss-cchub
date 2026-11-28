import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { errorText } from "./hub-request";
import { dataOf, failedOf, LOADING, loadedOf } from "./operations-model";
import type { Loadable } from "./operations-types";

export interface Remote<T> {
  value: Loadable<T>;
  since: number | null;
}

interface Entry {
  value: Loadable<unknown>;
  since: number | null;
  token: string | null;
  run: number;
}

const EMPTY: Entry = { value: LOADING, since: null, token: null, run: 0 };

export class RemoteStore {
  private readonly entries = new Map<string, Entry>();

  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  read = (key: string): Entry => this.entries.get(key) ?? EMPTY;

  private write(key: string, entry: Entry): void {
    this.entries.set(key, entry);
    for (const listener of this.listeners) listener();
  }

  ensure(key: string, load: () => Promise<unknown>, token: string, message: string): void {
    const current = this.read(key);
    if (current.token === token && current.value.status !== "failed") return;
    const run = current.run + 1;
    this.entries.set(key, { ...current, token, run });
    load().then(
      (data) => {
        if (this.read(key).run === run) this.write(key, { value: loadedOf(data), since: Date.now(), token, run });
      },
      (err: unknown) => {
        const now = this.read(key);
        if (now.run === run) this.write(key, { value: failedOf(errorText(err, message), dataOf(now.value)), since: now.since, token, run });
      },
    );
  }
}

const RemoteContext = createContext<RemoteStore | null>(null);

export const RemoteProvider = RemoteContext.Provider;

export function useRemote<T>(load: () => Promise<T>, key: string, refresh: number | string, message: string): Remote<T> {
  const shared = useContext(RemoteContext);
  const local = useRef<RemoteStore | null>(null);
  if (shared === null && local.current === null) local.current = new RemoteStore();
  const store = shared ?? (local.current as RemoteStore);

  useEffect(() => {
    store.ensure(key, load, String(refresh), message);
  }, [store, key, refresh]);

  const entry = useSyncExternalStore(store.subscribe, () => store.read(key));
  return { value: entry.value as Loadable<T>, since: entry.since };
}
