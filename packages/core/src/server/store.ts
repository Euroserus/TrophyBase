import { foldKey } from "../fold.ts";
import type { Version } from "../fold.ts";
import { Clock, HLC_PATTERN, randomId } from "../hlc.ts";
import { canRead, isScoped, refuse, SECRET_ENTITIES } from "../permissions.ts";
import { EVENT_SIZE_LIMIT, SYNC_PULL_LIMIT } from "../protocol.ts";
import type { HistoryEntry, Me, Quarantined, ReplicateResponse, SyncResponse } from "../protocol.ts";
import { DEFAULT_SETTINGS, judgeActivities } from "../state.ts";
import type { Activity, CompSettings, Doc, Entity, Id, Member, Sheet, SignedIn, TbEvent } from "../types.ts";

export type Row = Record<string, string | number | null>;

/** The little that is needed from SQLite. Durable Objects and node:sqlite both provide it. */
export interface Sql {
  all(query: string, ...params: (string | number | null)[]): Row[];
  transaction<T>(fn: () => T): T;
}

// crates/hub/src/store.rs uses the same tables.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS events (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     hlc TEXT NOT NULL UNIQUE,
     entity TEXT NOT NULL,
     key TEXT NOT NULL,
     data TEXT NOT NULL,
     parents TEXT NOT NULL,
     actor TEXT NOT NULL,
     device TEXT NOT NULL,
     at INTEGER NOT NULL,
     via TEXT,
     received INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS events_key ON events (entity, key)`,
  `CREATE TABLE IF NOT EXISTS docs (
     entity TEXT NOT NULL,
     key TEXT NOT NULL,
     seq INTEGER NOT NULL,
     doc TEXT NOT NULL,
     PRIMARY KEY (entity, key)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS docs_seq ON docs (seq)`,
  `CREATE TABLE IF NOT EXISTS hubs (hash TEXT PRIMARY KEY, label TEXT NOT NULL, created INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS attempts (who TEXT PRIMARY KEY, fails INTEGER NOT NULL, until INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS quarantine (
     hlc TEXT PRIMARY KEY,
     event TEXT NOT NULL,
     reason TEXT NOT NULL,
     received INTEGER NOT NULL) WITHOUT ROWID`,
];

export interface Access {
  me: Me;
  scope: ReadonlySet<Id>;
  settings: CompSettings;
}

/** One competition's log and everything derived from it. */
export class CompStore {
  private readonly sql: Sql;
  readonly clock: Clock;
  private readonly now: () => number;

  constructor(sql: Sql, now: () => number = Date.now) {
    this.sql = sql;
    this.now = now;
    this.clock = new Clock(`srv${randomId(9)}`, now);
  }

  /** Nothing is written until a competition is created, so probing random ids costs no storage. */
  exists(): boolean {
    return this.sql.all(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'`).length > 0 && !!this.meta("id");
  }

  init(compId: Id, code: string): void {
    this.sql.transaction(() => {
      for (const statement of SCHEMA) this.sql.all(statement);
      this.setMeta("id", compId);
      this.setMeta("code", code);
      if (!this.meta("epoch")) this.setMeta("epoch", randomId(8));
    });
  }

  meta(k: string): string | null {
    return (this.sql.all(`SELECT v FROM meta WHERE k = ?`, k)[0]?.v as string) ?? null;
  }

  setMeta(k: string, v: string): void {
    this.sql.all(`INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`, k, v);
  }

  doc<T>(entity: Entity, key: string): Doc<T> | null {
    const row = this.sql.all(`SELECT doc FROM docs WHERE entity = ? AND key = ?`, entity, key)[0];
    return row ? (JSON.parse(row.doc as string) as Doc<T>) : null;
  }

  docsOf<T>(entity: Entity): Doc<T>[] {
    return this.sql.all(`SELECT doc FROM docs WHERE entity = ?`, entity).map((r) => JSON.parse(r.doc as string) as Doc<T>);
  }

  createdAt(): number {
    return Number(this.sql.all(`SELECT received FROM events ORDER BY seq LIMIT 1`)[0]?.received ?? 0);
  }

  settings(): CompSettings {
    return { ...DEFAULT_SETTINGS, ...(this.doc<CompSettings>("comp", "main")?.data ?? {}) };
  }

  maxSeq(): number {
    return Number(this.sql.all(`SELECT MAX(seq) AS n FROM events`)[0]?.n ?? 0);
  }

  access(memberId: Id): Access | null {
    const member = this.doc<Member>("member", memberId)?.data;
    if (!member?.active) return null;
    const activities =
      isScoped(member.role)
        ? this.docsOf<Activity>("activity").flatMap((d) => (d.data ? [{ id: d.key, sectionId: d.data.sectionId }] : []))
        : [];
    return {
      me: { id: memberId, ...member },
      scope: judgeActivities(member, activities),
      settings: this.settings(),
    };
  }

  /** Add an event to the log. Returns false when it was already there. */
  append(e: TbEvent, via: Id | null = null): boolean {
    if (this.sql.all(`SELECT 1 AS x FROM events WHERE hlc = ?`, e.hlc).length) return false;
    this.sql.all(
      `INSERT INTO events (hlc, entity, key, data, parents, actor, device, at, via, received)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      e.hlc,
      e.entity,
      e.key,
      JSON.stringify(e.data ?? null),
      JSON.stringify(e.parents),
      e.actor,
      e.device,
      e.at,
      via,
      this.now(),
    );
    this.clock.observe(e.hlc);
    const versions = this.sql
      .all(`SELECT hlc, data, parents, actor, at FROM events WHERE entity = ? AND key = ?`, e.entity, e.key)
      .map((r) => ({
        hlc: r.hlc as string,
        data: JSON.parse(r.data as string),
        parents: JSON.parse(r.parents as string),
        actor: r.actor as string,
        at: r.at as number,
      })) as Version[];
    this.sql.all(
      `INSERT INTO docs (entity, key, seq, doc) VALUES (?, ?, (SELECT seq FROM events WHERE hlc = ?), ?)
       ON CONFLICT (entity, key) DO UPDATE SET seq = excluded.seq, doc = excluded.doc`,
      e.entity,
      e.key,
      e.hlc,
      JSON.stringify(foldKey(e.entity, e.key, versions)),
    );
    return true;
  }

  /** Make a change on the server itself, for example adding a judge. */
  write(entity: Entity, key: string, data: unknown, actor: Id): void {
    const current = this.doc(entity, key);
    if (current) this.clock.observe(current.hlc);
    this.append({
      hlc: this.clock.next(),
      entity,
      key,
      data,
      parents: current ? [current.hlc, ...(current.same ?? [])] : [],
      actor,
      device: "server",
      at: this.now(),
    });
  }

  /** Take in a batch from a phone, then answer with everything it has not seen. */
  sync(memberId: Id, cursor: string, events: TbEvent[]): SyncResponse | null {
    const pushed = this.sql.transaction(() => this.push(memberId, events));
    const access = this.access(memberId);
    if (!access) return null;

    const epoch = this.meta("epoch")!;
    const max = this.maxSeq();
    const view = fingerprint(access);
    const [cEpoch, cView, cSeq] = cursor.split(".");
    // A cursor ahead of the log means this server was restored from an older copy.
    const resend = !!cursor && (cEpoch !== epoch || Number(cSeq) > max);
    const reset = !cursor || resend || cView !== view;
    const from = reset ? 0 : Number(cSeq);
    const rows = this.sql.all(`SELECT entity, key, seq, doc FROM docs WHERE seq > ? ORDER BY seq LIMIT ?`, from, SYNC_PULL_LIMIT);
    const more = rows.length === SYNC_PULL_LIMIT;
    const to = more ? Number(rows[rows.length - 1]!.seq) : max;
    return {
      cursor: `${epoch}.${view}.${to}`,
      reset,
      resend,
      more,
      docs: rows
        .filter((r) =>
          canRead(access.me, access.scope, access.settings.judgesSeeResults, r.entity as Entity, r.key as string),
        )
        .map((r) => JSON.parse(r.doc as string) as Doc),
      ...pushed,
      me: access.me,
      time: this.now(),
    };
  }

  private push(memberId: Id, events: TbEvent[]): Pick<SyncResponse, "acked" | "rejected"> {
    const acked: string[] = [];
    const rejected: SyncResponse["rejected"] = [];
    let access = this.access(memberId);
    for (const e of events) {
      const bad = malformed(e);
      if (bad) {
        rejected.push({ hlc: String(e?.hlc), reason: bad });
        continue;
      }
      if (this.sql.all(`SELECT 1 AS x FROM events WHERE hlc = ?`, e.hlc).length) {
        acked.push(e.hlc);
        continue;
      }
      const reason = access
        ? refuse(
            {
              member: access.me,
              scope: access.scope,
              frozen: access.settings.frozen,
              activityStatus: (id) => this.doc<Activity>("activity", id)?.data?.status,
              sheetVerified: (key) => this.doc<Sheet>("sheet", key)?.data?.status === "verified",
            },
            e,
          )
        : "not-allowed";
      if (reason) {
        // Refused is not the same as lost: an admin can look at it and let it in.
        this.sql.all(
          `INSERT INTO quarantine (hlc, event, reason, received) VALUES (?, ?, ?, ?) ON CONFLICT (hlc) DO NOTHING`,
          e.hlc,
          JSON.stringify(e),
          reason,
          this.now(),
        );
        rejected.push({ hlc: e.hlc, reason });
        continue;
      }
      this.append(e, e.actor === memberId ? null : memberId);
      acked.push(e.hlc);
      if (e.entity === "activity" || e.entity === "comp") access = this.access(memberId);
    }
    return { acked, rejected };
  }

  /** Exchange raw history with another trusted copy of this competition. */
  replicate(cursor: string, events: TbEvent[]): ReplicateResponse {
    const acked = this.sql.transaction(() => {
      const ok: string[] = [];
      for (const e of events) {
        if (malformed(e)) continue;
        this.append(e);
        ok.push(e.hlc);
      }
      return ok;
    });
    const epoch = this.meta("epoch")!;
    const max = this.maxSeq();
    const [cEpoch, cSeq] = cursor.split(".");
    const resend = !!cursor && (cEpoch !== epoch || Number(cSeq) > max);
    const from = !cursor || resend ? 0 : Number(cSeq);
    const rows = this.sql.all(`SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?`, from, SYNC_PULL_LIMIT);
    const more = rows.length === SYNC_PULL_LIMIT;
    const sent = new Set(acked);
    return {
      cursor: `${epoch}.${more ? rows[rows.length - 1]!.seq : max}`,
      resend,
      more,
      events: rows.filter((r) => !sent.has(r.hlc as string)).map(toEvent),
      acked,
      time: this.now(),
    };
  }

  allEvents(): TbEvent[] {
    return this.sql.all(`SELECT * FROM events ORDER BY seq`).map(toEvent);
  }

  history(entity: Entity, key: string): HistoryEntry[] {
    return this.sql.all(`SELECT * FROM events WHERE entity = ? AND key = ? ORDER BY hlc DESC`, entity, key).map(toEntry);
  }

  /** Latest marks captured, newest first. With `scope`, only those for these activities. */
  recent(limit: number, scope?: ReadonlySet<Id>): HistoryEntry[] {
    const only = scope ? JSON.stringify([...scope]) : null;
    return this.sql
      .all(
        `SELECT * FROM events WHERE entity IN ('score', 'sheet', 'match', 'penalty')
         AND (? IS NULL OR substr(key, 1, instr(key, '/') - 1) IN (SELECT value FROM json_each(?))) ORDER BY seq DESC LIMIT ?`,
        only,
        only,
        limit,
      )
      .map(toEntry);
  }

  quarantined(): Quarantined[] {
    return this.sql.all(`SELECT * FROM quarantine ORDER BY received`).map((r) => ({
      event: JSON.parse(r.event as string) as TbEvent,
      reason: r.reason as string,
      receivedAt: r.received as number,
    }));
  }

  settleQuarantine(hlc: string, accept: boolean, by: Id): boolean {
    return this.sql.transaction(() => {
      const row = this.sql.all(`SELECT event FROM quarantine WHERE hlc = ?`, hlc)[0];
      if (!row) return false;
      const event = JSON.parse(row.event as string) as TbEvent;
      if (accept && event.entity !== "member" && !SECRET_ENTITIES.includes(event.entity)) this.append(event, by);
      this.sql.all(`DELETE FROM quarantine WHERE hlc = ?`, hlc);
      return true;
    });
  }

  /** `account` when somebody came in through their account on the website instead of a password. */
  addSession(hash: string, member: Id, label: string, account?: Id): void {
    this.write("session", hash, { member, label: label.slice(0, 80), ...(account ? { account } : {}) } satisfies SignedIn, member);
  }

  /** A link to another copy is only good here, so it stays out of the shared log. */
  addHub(hash: string, label: string): void {
    this.sql.all(`INSERT INTO hubs (hash, label, created) VALUES (?, ?, ?)`, hash, label.slice(0, 80), this.now());
  }

  session(hash: string): { kind: "user"; member: Id } | { kind: "hub" } | null {
    if (this.sql.all(`SELECT 1 AS x FROM hubs WHERE hash = ?`, hash).length) return { kind: "hub" };
    const member = this.doc<SignedIn>("session", hash)?.data?.member;
    return member ? { kind: "user", member } : null;
  }

  endSession(hash: string, by: Id): void {
    if (this.doc("session", hash)?.data) this.write("session", hash, null, by);
  }

  /** Sign a person out everywhere. */
  endSessionsOf(member: Id, by: Id): void {
    for (const d of this.docsOf<SignedIn>("session")) if (d.data?.member === member) this.write("session", d.key, null, by);
  }

  /** End what an account on the website opened up to then. Sign-ins with a password stay. */
  endSessionsOfAccount(account: Id, before: number): void {
    for (const d of this.docsOf<SignedIn>("session")) {
      if (d.data?.account === account && d.at <= before) this.write("session", d.key, null, d.data.member);
    }
  }

  /** Milliseconds until this name may try again. */
  lockedFor(who: string): number {
    const until = Number(this.sql.all(`SELECT until FROM attempts WHERE who = ?`, who)[0]?.until ?? 0);
    return Math.max(0, until - this.now());
  }

  loginFailed(who: string): void {
    const fails = Number(this.sql.all(`SELECT fails FROM attempts WHERE who = ?`, who)[0]?.fails ?? 0) + 1;
    // Five free tries, then 30 s doubling to at most 15 min.
    const wait = fails < 5 ? 0 : Math.min(15 * 60_000, 30_000 * 2 ** Math.min(fails - 5, 10));
    this.sql.all(
      `INSERT INTO attempts (who, fails, until) VALUES (?, ?, ?)
       ON CONFLICT (who) DO UPDATE SET fails = excluded.fails, until = excluded.until`,
      who,
      fails,
      this.now() + wait,
    );
  }

  loginWorked(who: string): void {
    this.sql.all(`DELETE FROM attempts WHERE who = ?`, who);
  }
}

function malformed(e: TbEvent): string | null {
  if (!e || typeof e !== "object") return "bad-event";
  if (typeof e.hlc !== "string" || !HLC_PATTERN.test(e.hlc)) return "bad-event";
  if (typeof e.entity !== "string" || typeof e.key !== "string") return "bad-event";
  if (typeof e.actor !== "string" || typeof e.device !== "string" || !Number.isSafeInteger(e.at)) return "bad-event";
  if (!Array.isArray(e.parents) || e.parents.length > 64) return "bad-event";
  // A parent must be older, which also rules out cycles.
  if (e.parents.some((p) => typeof p !== "string" || p >= e.hlc)) return "bad-event";
  if (JSON.stringify(e.data ?? null).length > EVENT_SIZE_LIMIT) return "too-big";
  return null;
}

/** Changes whenever what this member may see changes, which makes their phone start afresh. */
function fingerprint(a: Access): string {
  const text = `${a.me.role}|${a.settings.judgesSeeResults ? 1 : 0}|${isScoped(a.me.role) ? [...a.scope].sort().join(",") : ""}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

function toEvent(r: Row): TbEvent {
  return {
    hlc: r.hlc as string,
    entity: r.entity as Entity,
    key: r.key as string,
    data: JSON.parse(r.data as string),
    parents: JSON.parse(r.parents as string),
    actor: r.actor as string,
    device: r.device as string,
    at: r.at as number,
  };
}

function toEntry(r: Row): HistoryEntry {
  return { ...toEvent(r), receivedAt: r.received as number, ...(r.via ? { via: r.via as string } : {}) };
}
