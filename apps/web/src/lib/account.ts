import { safePath, type AccountState, type HubAccount, type OnlineComp, type Session } from "@trophybase/core";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError, hub, messageOf, Unreachable } from "./api.ts";
import { saveSession, savedSessions, type SavedSession } from "./db.ts";
import { onScoringPc } from "./place.ts";

/**
 * The organiser's account on the website. Nothing that judges or scores may wait for it: a scoring PC
 * never asks for it, and a failure only means that it is not shown.
 */
export interface AccountView extends AccountState {
  phase: "off" | "loading" | "ready" | "failed";
}

let view: AccountView = { phase: onScoringPc ? "off" : "loading", account: null, methods: { google: false, mail: false } };
let checked = 0;
/** Grows with every answer that was used, so that an older question cannot undo a newer one. */
let turn = 0;
let asking: Promise<void> | null = null;
const listeners = new Set<() => void>();

function show(next: AccountView): void {
  view = next;
  for (const l of listeners) l();
}

function keep(state: AccountState): void {
  turn++;
  checked = Date.now();
  show({ ...state, phase: "ready" });
}

export function refreshAccount(): Promise<void> {
  if (onScoringPc) return Promise.resolve();
  const mine = turn;
  asking ??= api<AccountState>("/api/account", { timeout: 8000 })
    .then(
      (state) => {
        if (mine === turn) keep(state);
      },
      () => {
        if (view.phase !== "ready") show({ ...view, phase: "failed" });
      },
    )
    .finally(() => (asking = null));
  return asking;
}

// Somebody waiting for approval comes back to this tab to look.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && listeners.size && Date.now() - checked > 10_000) void refreshAccount();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!checked) void refreshAccount();
  return () => void listeners.delete(listener);
}

export const useAccount = (): AccountView => useSyncExternalStore(subscribe, () => view);

const OUT_OF_DATE = ["account-needed", "not-approved", "blocked", "not-admin"];

export async function accountCall<T>(path: string, body?: unknown): Promise<T> {
  try {
    return await api<T>(`/api/${path}`, { body });
  } catch (e) {
    // The session ended, or an admin changed something: what the page shows is no longer true.
    if (e instanceof ApiError && (e.status === 401 || OUT_OF_DATE.includes(e.code))) void refreshAccount();
    throw e;
  }
}

/** For requests that answer with the new state of the account. */
export async function changeAccount(what: string, body: unknown = {}): Promise<void> {
  keep(await accountCall<AccountState>(`account/${what}`, body));
}

export async function signOut(): Promise<void> {
  await accountCall("account/signout", {});
  keep({ account: null, methods: view.methods });
}

/** Signs in to a competition this account made, or uses the copy on this device when there is no signal. */
export async function openOnline(comp: OnlineComp): Promise<SavedSession> {
  try {
    return await saveSession(await accountCall<Session>(`account/comps/${encodeURIComponent(comp.id)}/open`, {}));
  } catch (e) {
    const here = e instanceof Unreachable ? (await savedSessions()).find((s) => s.compId === comp.id) : undefined;
    if (here) return here;
    throw e;
  }
}

/** For administrators of the website: into any competition there, with an owner's rights. */
export async function openAsAdmin(id: string): Promise<SavedSession> {
  return saveSession(await accountCall<Session>(`admin/comps/${encodeURIComponent(id)}/open`, {}));
}

/** Something to show from the server, asked for once and again on `reload`. */
export function useLoad<T>(path: string | null): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = useCallback(() => {
    const mine = ++latest.current;
    if (!path) return setData(null);
    accountCall<T>(path).then(
      (d) => {
        if (mine !== latest.current) return;
        setData(d);
        setError(null);
      },
      (e) => {
        if (mine === latest.current) setError(messageOf(e));
      },
    );
  }, [path]);
  useEffect(() => {
    reload();
    return () => void latest.current++;
  }, [reload]);
  return { data, error, reload };
}

/** A place on this site to go to after signing in. Anything else is ignored. */
export function safeNext(next: string | null): string | null {
  const path = safePath(next);
  return path && !/^\/account([/?#]|$)/i.test(path) ? path : null;
}

/** "bcdfghjk" to "BCDF-GHJK", as the PC shows it. */
export function tidyUserCode(text: string): string {
  const t = text.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 8);
  return t.length > 4 ? `${t.slice(0, 4)}-${t.slice(4)}` : t;
}

export const suggestUsername = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.|\.$/g, "")
    .slice(0, 32);

/** The newest installer for the computer this page is open on. */
export const appDownload = /Macintosh/.test(navigator.userAgent) ? "/api/download/mac" : "/api/download/windows";

export const siteName = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** The account this scoring PC is linked to. Asked every 2 seconds while somebody confirms it. */
export function useHubAccount() {
  const [linked, setLinked] = useState<HubAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const ask = useCallback(async (path: "account" | "account/start" | "account/signout", body?: object) => {
    const mine = ++latest.current;
    const answer = await hub<HubAccount>(path, body);
    if (mine !== latest.current) return;
    setLinked(answer);
    setError(null);
  }, []);
  const check = useCallback(() => ask("account").catch((e) => setError(messageOf(e))), [ask]);
  useEffect(() => void check(), [check]);
  const waiting = !!linked?.waiting;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void check(), 2000);
    return () => clearInterval(t);
  }, [waiting, check]);
  return {
    linked,
    error,
    check,
    start: useCallback((url: string) => ask("account/start", { url }), [ask]),
    signOut: useCallback(() => ask("account/signout", {}), [ask]),
  };
}
