import type { Doc, Id, Me, Session, TbEvent } from "@trophybase/core";
import { openDB, type DBSchema, type IDBPDatabase } from "idb";

/** One person signed in to one competition on this device. */
export interface SavedSession {
  /** compId:memberId */
  sid: string;
  compId: Id;
  code: string;
  name: string;
  token: string;
  me: Me;
  lastUsed: number;
}

/** A change made on this device. Kept after it is sent, in case a server ever needs it again. */
export interface SavedEvent {
  sid: string;
  hlc: string;
  event: TbEvent;
  state: "waiting" | "sent" | "refused";
  reason?: string;
}

interface Schema extends DBSchema {
  sessions: { key: string; value: SavedSession };
  docs: { key: [string, string, string]; value: { sid: string; entity: string; key: string; doc: Doc } };
  events: { key: [string, string]; value: SavedEvent };
  cursors: { key: string; value: { sid: string; cursor: string } };
}

export type Database = IDBPDatabase<Schema>;
let opening: Promise<Database> | null = null;

export function database(): Promise<Database> {
  opening ??= openDB<Schema>("trophybase", 1, {
    upgrade(db) {
      db.createObjectStore("sessions", { keyPath: "sid" });
      db.createObjectStore("docs", { keyPath: ["sid", "entity", "key"] });
      db.createObjectStore("events", { keyPath: ["sid", "hlc"] });
      db.createObjectStore("cursors", { keyPath: "sid" });
    },
    terminated() {
      opening = null;
    },
  }).catch((e) => {
    opening = null;
    throw e;
  });
  return opening;
}

/** Every row belonging to one session, in stores whose key starts with the session id. */
export const ofSession = (sid: string) => IDBKeyRange.bound([sid], [sid, []]);

export async function saveSession(s: Session): Promise<SavedSession> {
  const saved: SavedSession = {
    sid: `${s.compId}:${s.me.id}`,
    compId: s.compId,
    code: s.code,
    name: s.name,
    token: s.token,
    me: s.me,
    lastUsed: Date.now(),
  };
  await (await database()).put("sessions", saved);
  // Ask the browser not to clear marks when the phone runs low on space.
  void navigator.storage?.persist?.().catch(() => {});
  return saved;
}

export async function savedSessions(): Promise<SavedSession[]> {
  return (await (await database()).getAll("sessions")).sort((a, b) => b.lastUsed - a.lastUsed);
}

/** Forget a session and everything stored for it. Callers must check for unsent marks first. */
export async function forgetSession(sid: string): Promise<void> {
  const tx = (await database()).transaction(["sessions", "docs", "events", "cursors"], "readwrite");
  await Promise.all([
    tx.objectStore("sessions").delete(sid),
    tx.objectStore("docs").delete(ofSession(sid)),
    tx.objectStore("events").delete(ofSession(sid)),
    tx.objectStore("cursors").delete(sid),
    tx.done,
  ]);
}

export async function unsentCount(sid: string): Promise<number> {
  const events = await (await database()).getAll("events", ofSession(sid));
  return events.filter((e) => e.state !== "sent").length;
}
