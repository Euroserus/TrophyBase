import {
  buildState,
  Clock,
  docId,
  parentsFor,
  SYNC_PUSH_LIMIT,
  type CompState,
  type Doc,
  type Entity,
  type EntityData,
  type Me,
  type Outbox,
  type SyncResponse,
  type TbEvent,
} from "@trophybase/core";
import { api, ApiError, messageOf } from "./api.ts";
import { database, ofSession, type SavedEvent, type SavedSession } from "./db.ts";

export type Phase =
  | "loading"
  | "synced"
  | "sending"
  | "offline"
  /** The server no longer accepts this sign-in. Marks stay here until somebody signs in again. */
  | "signed-out"
  | "trouble";

export interface Status {
  phase: Phase;
  waiting: number;
  refused: SavedEvent[];
  lastSync: number | null;
  /** Set when this device cannot store marks. Nothing entered is safe until it is fixed. */
  storageError: string | null;
  message: string | null;
}

export interface Change {
  entity: Entity;
  key: string;
  data: unknown;
  /** The author has seen every version and this settles it. */
  resolve?: boolean;
}

const POLL = 20_000;
const POLL_WITH_SOCKET = 90_000;

/**
 * One competition on this device. Changes are written to the device's own database first and sent
 * whenever there is a connection; screens read from memory and never wait for the network.
 */
export class CompClient {
  session: SavedSession;
  private readonly clock = new Clock();
  /** What the server last said. */
  private readonly server = new Map<string, Doc>();
  /** Changes the server has not confirmed, newest last, by document. */
  private readonly waiting = new Map<string, SavedEvent[]>();
  private readonly view = new Map<string, Doc>();
  private refused: SavedEvent[] = [];
  private cursor = "";
  private status: Status = {
    phase: "loading",
    waiting: 0,
    refused: [],
    lastSync: null,
    storageError: null,
    message: null,
  };
  private state: CompState | null = null;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private due = 0;
  private failures = 0;
  private syncing = false;
  private again = false;
  private closed = false;
  private socket: WebSocket | null = null;
  private socketRetry = 0;
  private readonly tabs = "BroadcastChannel" in globalThis ? new BroadcastChannel("trophybase") : null;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(session: SavedSession) {
    this.session = session;
  }

  /** What this device holds of a competition, without opening it or asking the server. */
  static async peek(session: SavedSession): Promise<{ state: CompState; unsent: number }> {
    const c = new CompClient(session);
    await c.load();
    c.close();
    return { state: c.getState(), unsent: c.status.waiting + c.refused.length };
  }

  async open(): Promise<void> {
    await this.load();
    this.setStatus({ phase: "sending" });
    if (this.tabs) {
      this.tabs.onmessage = (m) => {
        if (m.data === this.session.sid) void this.load();
      };
    }
    addEventListener("online", this.wake);
    addEventListener("visibilitychange", this.wake);
    this.schedule(0);
    this.listen();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    removeEventListener("online", this.wake);
    removeEventListener("visibilitychange", this.wake);
    this.tabs?.close();
    this.socket?.close();
  }

  private readonly wake = () => {
    if (document.visibilityState === "hidden") return;
    this.failures = 0;
    this.schedule(0);
    if (!this.socket) this.listen();
  };

  // Reading

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  readonly getStatus = (): Status => this.status;
  readonly getState = (): CompState => (this.state ??= buildState(this.view.values()));

  doc<E extends Entity>(entity: E, key: string): Doc<EntityData[E]> | undefined {
    return this.view.get(docId(entity, key)) as Doc<EntityData[E]> | undefined;
  }

  isWaiting(entity: Entity, key: string): boolean {
    return this.waiting.has(docId(entity, key));
  }

  get me(): Me {
    return this.session.me;
  }

  // Changing

  /** Resolves once the change is safely stored on this device. */
  put<E extends Entity>(entity: E, key: string, data: EntityData[E] | null, resolve = false): Promise<void> {
    return this.putAll([{ entity, key, data, resolve }]);
  }

  /** Change some fields and keep the rest as they are now, not as a screen last drew them. */
  update<E extends Entity>(entity: E, key: string, change: Partial<EntityData[E]>, initial: EntityData[E]): Promise<void> {
    return this.put(entity, key, { ...(this.doc(entity, key)?.data ?? initial), ...change });
  }

  async putAll(changes: Change[]): Promise<void> {
    const saved = changes.map((c): SavedEvent => {
      const id = docId(c.entity, c.key);
      const event: TbEvent = {
        hlc: this.clock.next(),
        entity: c.entity,
        key: c.key,
        data: c.data,
        parents: parentsFor(this.view.get(id), c.resolve),
        actor: this.me.id,
        device: deviceName(),
        at: Date.now(),
      };
      const entry: SavedEvent = { sid: this.session.sid, hlc: event.hlc, event, state: "waiting" };
      this.waiting.set(id, [...(this.waiting.get(id) ?? []), entry]);
      this.refresh(id);
      return entry;
    });
    this.changed();
    await this.store(saved);
    this.tabs?.postMessage(this.session.sid);
    this.schedule(300);
  }

  private async store(events: SavedEvent[]): Promise<void> {
    const write = async () => {
      const tx = (await database()).transaction("events", "readwrite", { durability: "strict" });
      await Promise.all([...events.map((e) => tx.store.put(e)), tx.done]);
    };
    // One at a time, so that a later mark is never stored without an earlier one.
    const mine = this.writing.catch(() => {}).then(write);
    this.writing = mine;
    try {
      await mine;
      if (this.status.storageError) this.setStatus({ storageError: null });
    } catch (e) {
      this.setStatus({ storageError: messageOf(e) });
      throw e;
    }
  }

  // Storage

  private async load(): Promise<void> {
    let docs, events, cursor;
    try {
      const db = await database();
      const { sid } = this.session;
      const tx = db.transaction(["docs", "events", "cursors", "sessions"]);
      const [d, e, c, s] = await Promise.all([
        tx.objectStore("docs").getAll(ofSession(sid)),
        tx.objectStore("events").getAll(ofSession(sid)),
        tx.objectStore("cursors").get(sid),
        tx.objectStore("sessions").get(sid),
      ]);
      [docs, events, cursor] = [d, e, c];
      if (s) this.session = s;
    } catch (e) {
      this.setStatus({ storageError: messageOf(e) });
      return;
    }
    // Another tab can prompt this while a mark made here is still on its way to storage.
    const stored = new Set(events.map((e) => e.hlc));
    const unstored = [...this.waiting.values()].flat().filter((e) => !stored.has(e.hlc));
    this.server.clear();
    this.waiting.clear();
    this.view.clear();
    this.refused = [];
    for (const { doc } of docs) this.takeDoc(doc);
    for (const e of [...events, ...unstored]) {
      this.clock.observe(e.hlc);
      const id = docId(e.event.entity, e.event.key);
      if (e.state === "waiting") this.waiting.set(id, [...(this.waiting.get(id) ?? []), e]);
      if (e.state === "refused") this.refused.push(e);
    }
    for (const id of new Set([...this.server.keys(), ...this.waiting.keys()])) this.refresh(id);
    this.cursor = cursor?.cursor ?? "";
    this.changed();
  }

  private takeDoc(doc: Doc): void {
    this.server.set(docId(doc.entity, doc.key), doc);
    this.clock.observe(doc.hlc);
  }

  /** Our own unsent change is shown on top of whatever the server says. */
  private refresh(id: string): void {
    const server = this.server.get(id);
    const mine = this.waiting.get(id)?.at(-1)?.event;
    if (mine && (!server || mine.hlc > server.hlc)) {
      const { entity, key, hlc, data, actor, at } = mine;
      this.view.set(id, { entity, key, hlc, data, actor, at });
    } else if (server) this.view.set(id, server);
    else this.view.delete(id);
  }

  private changed(): void {
    this.state = null;
    this.setStatus({
      waiting: [...this.waiting.values()].reduce((n, l) => n + l.length, 0),
      refused: this.refused,
    });
  }

  private setStatus(change: Partial<Status>): void {
    this.status = { ...this.status, ...change };
    for (const fn of this.listeners) fn();
  }

  // Sending and fetching

  /** Sync within `ms`. Never puts off one that is due sooner, or steady marking would hold it back. */
  private schedule(ms: number): void {
    if (this.closed) return;
    const due = Date.now() + ms;
    if (this.timer !== undefined && this.due <= due) return;
    clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.sync();
    }, ms);
  }

  syncNow(): Promise<void> {
    this.failures = 0;
    return this.sync();
  }

  private async sync(): Promise<void> {
    if (this.syncing) {
      this.again = true;
      return;
    }
    this.syncing = true;
    this.again = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      let more = true;
      while (more && !this.closed) {
        const batch = [...this.waiting.values()].flat().sort((a, b) => (a.hlc < b.hlc ? -1 : 1)).slice(0, SYNC_PUSH_LIMIT);
        if (batch.length) this.setStatus({ phase: "sending" });
        const answer = await api<SyncResponse>(`/api/c/${this.session.compId}/sync`, {
          token: this.session.token,
          body: { cursor: this.cursor, events: batch.map((b) => b.event) },
        });
        await this.absorb(answer);
        more = answer.more || answer.resend || this.waiting.size > 0;
      }
      this.failures = 0;
      this.setStatus({ phase: "synced", lastSync: Date.now(), message: null });
      this.schedule(this.again ? 0 : this.socket ? POLL_WITH_SOCKET : POLL);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        this.setStatus({ phase: "signed-out", message: e.message });
      } else {
        this.failures++;
        this.setStatus({ phase: e instanceof ApiError ? "trouble" : "offline", message: messageOf(e) });
        this.schedule(Math.min(30_000, 2000 * 2 ** Math.min(this.failures, 4)));
      }
    } finally {
      this.syncing = false;
    }
  }

  /** Store an answer in one step: either all of it is kept, with the new cursor, or none. */
  private async absorb(r: SyncResponse): Promise<void> {
    const { sid } = this.session;
    const acked = new Set(r.acked);
    const rejected = new Map(r.rejected.map((x) => [x.hlc, x.reason]));
    const settled: SavedEvent[] = [];
    for (const list of this.waiting.values()) {
      for (const e of list) {
        if (acked.has(e.hlc)) settled.push({ ...e, state: "sent" });
        else if (rejected.has(e.hlc)) settled.push({ ...e, state: "refused", reason: rejected.get(e.hlc) });
      }
    }
    // An admin let in something that was refused earlier.
    const accepted = this.refused.filter((e) => r.docs.some((d) => d.hlc === e.hlc)).map((e): SavedEvent => ({ ...e, state: "sent" }));
    settled.push(...accepted);
    const session = { ...this.session, me: r.me, name: r.docs.find((d) => d.entity === "comp") ? nameFrom(r.docs) : this.session.name, lastUsed: Date.now() };

    let resent: SavedEvent[] = [];
    try {
      const tx = (await database()).transaction(["docs", "events", "cursors", "sessions"], "readwrite");
      const docs = tx.objectStore("docs");
      const events = tx.objectStore("events");
      const work: Promise<unknown>[] = [];
      if (r.reset) work.push(docs.delete(ofSession(sid)));
      for (const doc of r.docs) work.push(docs.put({ sid, entity: doc.entity, key: doc.key, doc }));
      for (const e of settled) work.push(events.put(e));
      if (r.resend) {
        const all = await events.getAll(ofSession(sid));
        resent = all.filter((e) => e.state === "sent" && !acked.has(e.hlc)).map((e) => ({ ...e, state: "waiting" as const }));
        for (const e of resent) work.push(events.put(e));
      }
      work.push(tx.objectStore("cursors").put({ sid, cursor: r.cursor }), tx.objectStore("sessions").put(session));
      await Promise.all([...work, tx.done]);
    } catch (e) {
      this.setStatus({ storageError: messageOf(e) });
      throw e;
    }

    this.session = session;
    this.cursor = r.cursor;
    const touched = new Set(r.docs.map((d) => docId(d.entity, d.key)));
    if (r.reset) {
      for (const id of this.server.keys()) touched.add(id);
      this.server.clear();
    }
    for (const doc of r.docs) this.takeDoc(doc);
    const gone = new Set(settled.map((e) => e.hlc));
    for (const [id, list] of this.waiting) {
      const left = list.filter((e) => !gone.has(e.hlc));
      if (left.length === list.length) continue;
      touched.add(id);
      // The answer to a page of fetching may not include our mark yet, so keep showing it.
      const sent = list.filter((e) => acked.has(e.hlc)).at(-1)?.event;
      const known = this.server.get(id);
      if (sent && (!known || known.hlc < sent.hlc)) {
        const { entity, key, hlc, data, actor, at } = sent;
        this.server.set(id, { entity, key, hlc, data, actor, at });
      }
      if (left.length) this.waiting.set(id, left);
      else this.waiting.delete(id);
    }
    for (const e of resent) {
      const id = docId(e.event.entity, e.event.key);
      this.waiting.set(id, [e, ...(this.waiting.get(id) ?? [])].sort((a, b) => (a.hlc < b.hlc ? -1 : 1)));
      touched.add(id);
    }
    this.refused = [...this.refused.filter((e) => !gone.has(e.hlc)), ...settled.filter((e) => e.state === "refused")];
    for (const id of touched) this.refresh(id);
    this.changed();
  }

  /** The server nudges us here when there is something to fetch. Polling covers for it when it fails. */
  private listen(): void {
    if (this.closed || this.socket || this.status.phase === "signed-out") return;
    const url = `${location.origin.replace(/^http/, "ws")}/api/c/${this.session.compId}/ws`;
    let socket: WebSocket;
    try {
      socket = new WebSocket(url, ["trophybase", this.session.token]);
    } catch {
      return;
    }
    this.socket = socket;
    let alive: ReturnType<typeof setInterval>;
    socket.onopen = () => {
      this.socketRetry = 0;
      alive = setInterval(() => socket.send("ping"), 45_000);
      // Whatever changed between the last fetch and now was never announced to us.
      this.schedule(0);
    };
    socket.onmessage = (m) => {
      if (m.data === "poke") this.schedule(50 + Math.random() * 400);
    };
    socket.onclose = () => {
      clearInterval(alive);
      if (this.socket === socket) this.socket = null;
      if (!this.closed) setTimeout(() => this.listen(), Math.min(60_000, 3000 * 2 ** Math.min(this.socketRetry++, 5)));
    };
  }

  // Carrying marks by hand

  async outbox(everything: boolean): Promise<Outbox> {
    const all = await (await database()).getAll("events", ofSession(this.session.sid));
    return {
      format: "trophybase.outbox/1",
      compId: this.session.compId,
      from: this.me.name,
      exportedAt: Date.now(),
      events: all.filter((e) => everything || e.state !== "sent").map((e) => e.event),
    };
  }

  /** Deliver marks another device saved to a file. Resolves with how many the server accepted. */
  async deliver(file: Outbox): Promise<{ accepted: number; refused: { reason: string }[] }> {
    if (file?.format !== "trophybase.outbox/1" || !Array.isArray(file.events)) throw new Error("That is not a TrophyBase marks file.");
    if (file.compId !== this.session.compId) throw new Error("Those marks belong to a different competition.");
    let accepted = 0;
    const refused: { reason: string }[] = [];
    for (let i = 0; i < file.events.length; i += SYNC_PUSH_LIMIT) {
      const r = await api<SyncResponse>(`/api/c/${this.session.compId}/sync`, {
        token: this.session.token,
        body: { cursor: this.cursor, events: file.events.slice(i, i + SYNC_PUSH_LIMIT) },
      });
      accepted += r.acked.length;
      refused.push(...r.rejected);
      await this.absorb(r);
    }
    return { accepted, refused };
  }

  /** Send every change ever made on this device again. Harmless: the server ignores what it has. */
  async resendAll(): Promise<void> {
    const db = await database();
    const tx = db.transaction("events", "readwrite");
    const all = await tx.store.getAll(ofSession(this.session.sid));
    await Promise.all([...all.filter((e) => e.state === "sent").map((e) => tx.store.put({ ...e, state: "waiting" })), tx.done]);
    await this.load();
    await this.syncNow();
  }

  async dismissRefused(hlc: string): Promise<void> {
    const e = this.refused.find((x) => x.hlc === hlc);
    if (!e) return;
    await this.store([{ ...e, state: "sent" }]);
    this.refused = this.refused.filter((x) => x !== e);
    this.changed();
  }

  call<T>(action: string, body?: unknown, method?: string): Promise<T> {
    return api<T>(`/api/c/${this.session.compId}/${action}`, { token: this.session.token, body, method });
  }
}

const nameFrom = (docs: Doc[]) => (docs.find((d) => d.entity === "comp")?.data as { name?: string } | null)?.name ?? "Competition";

function deviceName(): string {
  const ua = navigator.userAgent;
  const kind = /iPhone|iPad/.exec(ua)?.[0] ?? (/Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : "Browser");
  return kind;
}
