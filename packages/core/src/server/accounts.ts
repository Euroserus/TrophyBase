import type { Account, AccountStatus, AdminLogEntry, LinkedDevice } from "../account.ts";
import { randomId } from "../hlc.ts";
import type { Id } from "../types.ts";
import { HttpError } from "./http.ts";
import type { Sql } from "./store.ts";

export const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Accounts that nobody approved in this time go. Whoever made one can always make another. */
const PENDING_LIFE = 30 * DAY;
export const SESSION_LIFE = 90 * DAY;
const RESET_LIFE = DAY;
const VERIFY_LIFE = 2 * DAY;
export const PAIRING_LIFE = 10 * MINUTE;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (
     id TEXT PRIMARY KEY,
     email TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     about TEXT NOT NULL,
     status TEXT NOT NULL,
     admin INTEGER NOT NULL,
     verified INTEGER NOT NULL,
     google TEXT UNIQUE,
     pass TEXT,
     created INTEGER NOT NULL,
     approved INTEGER,
     seen INTEGER) WITHOUT ROWID`,
  // Accounts whose sessions inside competitions still have to be ended.
  `CREATE TABLE IF NOT EXISTS owed (account TEXT PRIMARY KEY, before INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS sessions_account ON sessions (account)`,
  `CREATE TABLE IF NOT EXISTS devices (
     hash TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, account TEXT NOT NULL, label TEXT NOT NULL, created INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS devices_account ON devices (account)`,
  `CREATE TABLE IF NOT EXISTS links (
     hash TEXT PRIMARY KEY, kind TEXT NOT NULL, account TEXT NOT NULL, maker TEXT, expires INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS pairings (
     hash TEXT PRIMARY KEY,
     code TEXT NOT NULL UNIQUE,
     label TEXT NOT NULL,
     created INTEGER NOT NULL,
     expires INTEGER NOT NULL,
     state TEXT NOT NULL,
     account TEXT) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS attempts (who TEXT PRIMARY KEY, fails INTEGER NOT NULL, until INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS attempts_at ON attempts (at)`,
  `CREATE TABLE IF NOT EXISTS log (n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, account TEXT, who TEXT NOT NULL, what TEXT NOT NULL)`,
];

export interface AccountRow {
  id: Id;
  email: string;
  name: string;
  about: string;
  status: AccountStatus;
  admin: number;
  verified: number;
  /** Google's own id for the person, which outlives a change of address. */
  google: string | null;
  /** Salt, iterations and hash, as JSON. */
  pass: string | null;
  created: number;
  /** When they were first approved, if ever. */
  approved: number | null;
  seen: number | null;
}

export interface Pairing {
  code: string;
  label: string;
  created: number;
  state: "waiting" | "denied" | "ready";
  account: Id | null;
}

/** What to count a try against, and how many are free before waiting starts. */
export type Bucket = readonly [who: string, free: number];

export const called = (a: AccountRow) => `${a.name} (${a.email})`;

/**
 * Organisers' accounts. Every method runs without a pause, so nothing can come between its checks
 * and its writes. Tokens arrive here already hashed.
 */
export class AccountStore {
  private readonly sql: Sql;
  readonly now: () => number;
  /** Addresses that are always administrators here, and alone decide who else is one. */
  private readonly named: ReadonlySet<string>;

  constructor(sql: Sql, now: () => number = Date.now, named: Iterable<string> = []) {
    this.sql = sql;
    this.now = now;
    this.named = new Set(named);
    for (const statement of SCHEMA) sql.all(statement);
  }

  /** An address alone proves nothing: it has to be confirmed, or its account made admin with the setup key. */
  permanent(a: AccountRow): boolean {
    return this.named.has(a.email) && !!(a.verified || a.admin);
  }

  appoints(a: AccountRow): boolean {
    return !!a.admin && (!this.named.size || this.permanent(a));
  }

  private ranked(a: AccountRow | null): AccountRow | null {
    return a && this.permanent(a) ? { ...a, status: "approved", admin: 1 } : a;
  }

  show(a: AccountRow): Account {
    return {
      id: a.id,
      name: a.name,
      email: a.email,
      about: a.about,
      status: a.status,
      admin: !!a.admin,
      appoints: this.appoints(a),
      permanent: this.permanent(a),
      verified: !!a.verified,
      hasPassword: !!a.pass,
      hasGoogle: !!a.google,
      createdAt: a.created,
    };
  }

  private one<T = AccountRow>(query: string, ...params: (string | number | null)[]): T | null {
    return (this.sql.all(query, ...params)[0] as T | undefined) ?? null;
  }

  get(id: Id): AccountRow | null {
    return this.ranked(this.one(`SELECT * FROM accounts WHERE id = ?`, id));
  }

  byEmail(email: string): AccountRow | null {
    return this.ranked(this.one(`SELECT * FROM accounts WHERE email = ?`, email));
  }

  byGoogle(sub: string): AccountRow | null {
    return this.ranked(this.one(`SELECT * FROM accounts WHERE google = ?`, sub));
  }

  all(): AccountRow[] {
    return (this.sql.all(`SELECT * FROM accounts ORDER BY created DESC`) as unknown as AccountRow[]).map((a) => this.ranked(a)!);
  }

  /** Null when the address is taken. */
  add(a: Pick<AccountRow, "email" | "name" | "about" | "verified" | "google" | "pass">): AccountRow | null {
    const id = randomId(16);
    this.sql.all(
      `INSERT INTO accounts (id, email, name, about, status, admin, verified, google, pass, created, seen)
       VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      id,
      a.email,
      a.name,
      a.about,
      a.verified,
      a.google,
      a.pass,
      this.now(),
      this.now(),
    );
    return this.get(id);
  }

  change(id: Id, fields: Partial<Omit<AccountRow, "id">>): AccountRow {
    const names = Object.keys(fields);
    this.sql.all(`UPDATE accounts SET ${names.map((n) => `${n} = ?`).join(", ")} WHERE id = ?`, ...Object.values(fields), id);
    return this.get(id)!;
  }

  /**
   * The owner of an address arrives and finds an account that somebody made with it, without ever
   * proving it was theirs. Whoever that was is put out.
   */
  takeOver(id: Id, google: string): AccountRow {
    return this.sql.transaction(() => {
      this.signOutEverywhere(id);
      return this.change(id, { pass: null, verified: 1, google });
    });
  }

  remove(id: Id): void {
    this.sql.transaction(() => {
      this.signOutEverywhere(id);
      this.dropLinksBy(id);
      this.sql.all(`DELETE FROM accounts WHERE id = ?`, id);
    });
  }

  /** Ends every session and linked PC, and anything that could start a new one. */
  signOutEverywhere(id: Id): void {
    this.oweSignOut(id);
    for (const table of ["sessions", "devices", "links", "pairings"]) this.sql.all(`DELETE FROM ${table} WHERE account = ?`, id);
  }

  addSession(hash: string, account: Id): void {
    this.sql.all(`DELETE FROM sessions WHERE expires <= ?`, this.now());
    this.sql.all(`INSERT INTO sessions (hash, account, expires) VALUES (?, ?, ?)`, hash, account, this.now() + SESSION_LIFE);
    this.change(account, { seen: this.now() });
  }

  /** Who is signed in with this. `renewed` when the browser should be told to keep it longer. */
  session(hash: string): { account: AccountRow; renewed: boolean } | null {
    const row = this.one<{ account: Id; expires: number }>(`SELECT account, expires FROM sessions WHERE hash = ? AND expires > ?`, hash, this.now());
    const account = row && this.active(row.account);
    if (!account) return null;
    const renewed = row.expires < this.now() + SESSION_LIFE - DAY;
    if (renewed) this.sql.all(`UPDATE sessions SET expires = ? WHERE hash = ?`, this.now() + SESSION_LIFE, hash);
    return { account, renewed };
  }

  endSession(hash: string): void {
    this.sql.all(`DELETE FROM sessions WHERE hash = ?`, hash);
  }

  endSessions(account: Id): void {
    this.sql.all(`DELETE FROM sessions WHERE account = ?`, account);
  }

  /** The account a linked PC acts for. */
  device(hash: string): AccountRow | null {
    const row = this.one<{ account: Id }>(`SELECT account FROM devices WHERE hash = ?`, hash);
    return row && this.active(row.account);
  }

  devices(account: Id): LinkedDevice[] {
    return this.sql
      .all(`SELECT id, label, created FROM devices WHERE account = ? ORDER BY created DESC`, account)
      .map((r) => ({ id: r.id as string, label: r.label as string, createdAt: r.created as number }));
  }

  removeDevice(account: Id, id: Id): boolean {
    return this.sql.all(`DELETE FROM devices WHERE account = ? AND id = ? RETURNING id`, account, id).length > 0;
  }

  endDevice(hash: string): void {
    this.sql.all(`DELETE FROM devices WHERE hash = ?`, hash);
  }

  private active(id: Id): AccountRow | null {
    const account = this.get(id);
    if (!account || account.status === "blocked") return null;
    // Noting every visit would cost a write each time.
    if ((account.seen ?? 0) < this.now() - HOUR) return this.change(id, { seen: this.now() });
    return account;
  }

  /** Remembered until every competition has been told, in case one cannot be reached now. */
  oweSignOut(id: Id): void {
    this.sql.all(`INSERT INTO owed (account, before) VALUES (?, ?) ON CONFLICT (account) DO UPDATE SET before = excluded.before`, id, this.now());
  }

  owed(): { account: Id; before: number }[] {
    return this.sql.all(`SELECT account, before FROM owed`) as unknown as { account: Id; before: number }[];
  }

  settled({ account, before }: { account: Id; before: number }): void {
    this.sql.all(`DELETE FROM owed WHERE account = ? AND before = ?`, account, before);
  }

  /** Clear out what nobody needs any more. `busy` accounts have competitions here. */
  sweep(busy: ReadonlySet<Id>): void {
    const now = this.now();
    for (const table of ["sessions", "links", "pairings"]) this.sql.all(`DELETE FROM ${table} WHERE expires <= ?`, now);
    this.sql.all(`DELETE FROM attempts WHERE at < ?`, now - DAY);
    const stale = this.sql.all(`SELECT id FROM accounts WHERE status = 'pending' AND approved IS NULL AND created <= ?`, now - PENDING_LIFE);
    for (const { id } of stale as { id: Id }[]) if (!busy.has(id) && this.get(id)?.status === "pending") this.remove(id);
  }

  /**
   * `maker` is the administrator who passes the link on, or null when it was emailed. Only an emailed
   * one proves whose the address is, and one from an administrator is worth no more than they are.
   */
  addLink(hash: string, kind: "reset" | "verify", account: Id, maker: Id | null): number {
    const expires = this.now() + (kind === "reset" ? RESET_LIFE : VERIFY_LIFE);
    this.sql.all(`DELETE FROM links WHERE expires <= ?`, this.now());
    this.sql.all(`INSERT INTO links (hash, kind, account, maker, expires) VALUES (?, ?, ?, ?, ?)`, hash, kind, account, maker, expires);
    return expires;
  }

  link(hash: string, kind: "reset" | "verify"): { account: Id; maker: Id | null } | null {
    const link = this.one<{ account: Id; maker: Id | null }>(`SELECT account, maker FROM links WHERE hash = ? AND kind = ? AND expires > ?`, hash, kind, this.now());
    if (!link?.maker) return link;
    const maker = this.get(link.maker);
    return maker?.admin && maker.status === "approved" ? link : null;
  }

  /** Links this account made for others, now that it is no administrator any more. */
  dropLinksBy(maker: Id): void {
    this.sql.all(`DELETE FROM links WHERE maker = ?`, maker);
  }

  dropLinks(account: Id, kind: "reset" | "verify"): void {
    this.sql.all(`DELETE FROM links WHERE account = ? AND kind = ?`, account, kind);
  }

  /** False when the short code is already on somebody's screen. */
  addPairing(hash: string, code: string, label: string): boolean {
    this.sql.all(`DELETE FROM pairings WHERE expires <= ?`, this.now());
    return (
      this.sql.all(
        `INSERT INTO pairings (hash, code, label, created, expires, state) VALUES (?, ?, ?, ?, ?, 'waiting')
         ON CONFLICT DO NOTHING RETURNING code`,
        hash,
        code,
        label,
        this.now(),
        this.now() + PAIRING_LIFE,
      ).length > 0
    );
  }

  /** Only while nobody has answered it. */
  pairing(code: string): Pairing | null {
    return this.one(`SELECT * FROM pairings WHERE code = ? AND state = 'waiting' AND expires > ?`, code, this.now());
  }

  answerPairing(code: string, account: Id, allow: boolean): void {
    this.sql.all(`UPDATE pairings SET state = ?, account = ? WHERE code = ?`, allow ? "ready" : "denied", account, code);
  }

  /** How a PC's request stands. An answer is given out once and then forgotten. */
  collectPairing(hash: string, tokenHash: string): "waiting" | "denied" | "expired" | AccountRow {
    const p = this.one<Pairing>(`SELECT * FROM pairings WHERE hash = ? AND expires > ?`, hash, this.now());
    if (!p) return "expired";
    if (p.state === "waiting") return "waiting";
    this.sql.all(`DELETE FROM pairings WHERE hash = ?`, hash);
    const account = p.state === "ready" ? this.active(p.account!) : null;
    if (!account) return "denied";
    this.sql.all(
      `INSERT INTO devices (hash, id, account, label, created) VALUES (?, ?, ?, ?, ?)`,
      tokenHash,
      randomId(16),
      account.id,
      p.label,
      this.now(),
    );
    return account;
  }

  /**
   * Refuses when any of these has had too many tries. Counted here, before the caller checks
   * anything, so guesses made at the same time gain nothing.
   */
  attempt(...buckets: Bucket[]): void {
    const now = this.now();
    const rows = buckets.map(([who]) => this.one<{ fails: number; until: number; at: number }>(`SELECT * FROM attempts WHERE who = ?`, who));
    const wait = Math.max(...rows.map((r) => (r?.until ?? 0) - now));
    if (wait > 0) {
      const text = wait > 90_000 ? `${Math.ceil(wait / MINUTE)} minutes` : `${Math.ceil(wait / 1000)} seconds`;
      throw new HttpError(429, "locked-out", `Too many tries. Wait ${text}.`);
    }
    buckets.forEach(([who, free], i) => {
      const old = rows[i];
      const fails = old && now - Math.max(old.at, old.until) < HOUR ? old.fails + 1 : 1;
      // Once the free tries are used up: 30 s, doubling to at most 15 min.
      const until = fails < free ? 0 : now + Math.min(15 * MINUTE, 30_000 * 2 ** Math.min(fails - free, 10));
      this.sql.all(
        `INSERT INTO attempts (who, fails, until, at) VALUES (?, ?, ?, ?)
         ON CONFLICT (who) DO UPDATE SET fails = excluded.fails, until = excluded.until, at = excluded.at`,
        who,
        fails,
        until,
        now,
      );
    });
    this.sql.all(`DELETE FROM attempts WHERE at < ?`, now - DAY);
  }

  /**
   * One of at most `max` in an hour for the whole server, whoever asks. Room comes back bit by bit, so
   * after a flood the next person waits a minute and not an hour.
   */
  oneOf(what: string, max: number, message: string): void {
    const now = this.now();
    const old = this.one<{ fails: number; at: number }>(`SELECT * FROM attempts WHERE who = ?`, `all:${what}`);
    const used = old ? Math.max(0, old.fails - ((now - old.at) * max) / HOUR) : 0;
    if (used + 1 > max) throw new HttpError(429, "busy", message);
    this.sql.all(
      `INSERT INTO attempts (who, fails, until, at) VALUES (?, ?, 0, ?) ON CONFLICT (who) DO UPDATE SET fails = excluded.fails, at = excluded.at`,
      `all:${what}`,
      used + 1,
      now,
    );
  }

  /** That try was right, so it does not count. Wrong ones from the same place still do. */
  refund(...buckets: Bucket[]): void {
    for (const [who, free] of buckets) {
      this.sql.all(
        `UPDATE attempts SET until = CASE WHEN fails - 1 < ? THEN 0 ELSE until END, fails = MAX(0, fails - 1) WHERE who = ?`,
        free,
        who,
      );
    }
  }

  forgive([who]: Bucket): void {
    this.sql.all(`DELETE FROM attempts WHERE who = ?`, who);
  }

  note(by: AccountRow | null, what: string): void {
    this.sql.all(`INSERT INTO log (at, account, who, what) VALUES (?, ?, ?, ?)`, this.now(), by?.id ?? null, by ? called(by) : "The server", what);
  }

  log(): AdminLogEntry[] {
    return this.sql
      .all(`SELECT at, who, what FROM log ORDER BY n DESC LIMIT 500`)
      .map((r) => ({ at: r.at as number, by: r.who as string, what: r.what as string }));
  }
}
