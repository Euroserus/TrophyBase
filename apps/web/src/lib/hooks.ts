import {
  atLeast,
  computeResults,
  isScoped,
  judgeActivities,
  type CompState,
  type Doc,
  type Entity,
  type EntityData,
  type Id,
  type Me,
  type Results,
  type Role,
} from "@trophybase/core";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { messageOf } from "./api.ts";
import type { CompClient, Status } from "./client.ts";

export const ClientContext = createContext<CompClient | null>(null);

export function useClient(): CompClient {
  const client = useContext(ClientContext);
  if (!client) throw new Error("no competition is open");
  return client;
}

export function useStatus(): Status {
  const client = useClient();
  return useSyncExternalStore(client.subscribe, client.getStatus);
}

export function useComp(): CompState {
  const client = useClient();
  return useSyncExternalStore(client.subscribe, client.getState);
}

export function useDoc<E extends Entity>(entity: E, key: string): Doc<EntityData[E]> | undefined {
  const client = useClient();
  return useSyncExternalStore(client.subscribe, () => client.doc(entity, key));
}

export function useResults(): Results {
  const state = useComp();
  return useMemo(() => computeResults(state), [state]);
}

export interface Access {
  me: Me;
  at: (role: Role) => boolean;
  /** Activities this person may mark. */
  scope: ReadonlySet<Id>;
  /** Whether they look after everybody's marks in this activity, and do not only give their own. */
  runs: (activity: Id) => boolean;
  /** Whether standings make sense here: a judge or department head only holds part of the marks. */
  seesAll: boolean;
}

export function useAccess(): Access {
  const client = useClient();
  const state = useComp();
  const me = client.me;
  return useMemo(
    () => {
      const scope = judgeActivities(me, state.activities);
      return {
        me,
        at: (role) => atLeast(me.role, role),
        scope,
        runs: (activity) => atLeast(me.role, "scorer") || (me.role === "head" && scope.has(activity)),
        seesAll: !isScoped(me.role) || state.settings.judgesSeeResults,
      };
    },
    [me, state],
  );
}

/** Run something slow from a button: disables it meanwhile and keeps the error to show. */
export function useTask(): { busy: boolean; error: string | null; run: (fn: () => Promise<unknown>) => Promise<boolean>; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      if (mounted.current) setError(messageOf(e));
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);
  return { busy, error, run, clear: useCallback(() => setError(null), []) };
}

/** Small per-device preferences. Losing them is harmless. */
export function usePreference<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(`tb:${key}`);
      return saved === null ? initial : (JSON.parse(saved) as T);
    } catch {
      return initial;
    }
  });
  return [
    value,
    (v) => {
      setValue(v);
      try {
        localStorage.setItem(`tb:${key}`, JSON.stringify(v));
      } catch {}
    },
  ];
}

export function useNow(every = 15_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}
