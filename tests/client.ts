/** A bare-bones device for tests: talks to a server exactly as a phone would. */
import { Clock, foldKey, parentsFor, randomId } from "../packages/core/src/index.ts";
import type { AccountState, Doc, Entity, Health, Session, SyncResponse, TbEvent } from "../packages/core/src/index.ts";

export interface Reply<T = any> {
  status: number;
  body: T;
}

export async function call<T = any>(base: string, path: string, init: { token?: string; body?: unknown; method?: string; headers?: Record<string, string> } = {}): Promise<Reply<T>> {
  const r = await fetch(base + path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

export class Device {
  readonly base: string;
  readonly session: Session;
  readonly clock = new Clock();
  readonly docs = new Map<string, Doc>();
  outbox: TbEvent[] = [];
  cursor = "";

  constructor(base: string, session: Session) {
    this.base = base;
    this.session = session;
  }

  static async login(base: string, code: string, username: string, password: string): Promise<Device> {
    const r = await call<Session>(base, "/api/login", { body: { code, username, password } });
    if (r.status !== 200) throw new Error(`login ${username}: ${r.status} ${JSON.stringify(r.body)}`);
    return new Device(base, r.body);
  }

  get(entity: Entity, key: string): any {
    return this.docs.get(`${entity}:${key}`)?.data ?? null;
  }

  put(entity: Entity, key: string, data: unknown, options: { resolve?: boolean; actor?: string } = {}): TbEvent {
    const current = this.docs.get(`${entity}:${key}`);
    const e: TbEvent = {
      hlc: this.clock.next(),
      entity,
      key,
      data,
      parents: parentsFor(current, options.resolve),
      actor: options.actor ?? this.session.me.id,
      device: "test",
      at: Date.now(),
    };
    this.outbox.push(e);
    this.docs.set(`${entity}:${key}`, foldKey(entity, key, [e])!);
    return e;
  }

  async sync(): Promise<SyncResponse> {
    let last: SyncResponse;
    do {
      const r = await call<SyncResponse>(this.base, `/api/c/${this.session.compId}/sync`, {
        token: this.session.token,
        body: { cursor: this.cursor, events: this.outbox.slice(0, 200) },
      });
      if (r.status !== 200) throw new Error(`sync: ${r.status} ${JSON.stringify(r.body)}`);
      last = r.body;
      if (last.reset) this.docs.clear();
      for (const d of last.docs) {
        this.docs.set(`${d.entity}:${d.key}`, d);
        this.clock.observe(d.hlc);
      }
      this.cursor = last.cursor;
      const done = new Set([...last.acked, ...last.rejected.map((x) => x.hlc)]);
      this.outbox = this.outbox.filter((e) => !done.has(e.hlc));
    } while (last.more || this.outbox.length);
    return last;
  }

  api<T = any>(action: string, body?: unknown): Promise<Reply<T>> {
    return call<T>(this.base, `/api/c/${this.session.compId}/${action}`, { token: this.session.token, body });
  }
}

export const PASSWORD = "campfire-7";
export const newCode = () => `T${randomId(7).toUpperCase()}`;

const criteria = { kind: "criteria", criteria: [{ id: "c1", name: "Neat", kind: "points", max: 5 }, { id: "c2", name: "Tight", kind: "points", max: 5 }] };
const activity = (name: string, extra = {}) => ({ number: "1", name, order: 1, status: "open", sectionId: "s1", scoring: criteria, ...extra });

export const SETUP_KEY = "setup-key-for-tests";

/** What a browser signed in to the website sends along. */
export type Browser = { cookie: string; origin: string };

/** Take over the cookie that an answer sets, as a browser would. */
export function browserOf(base: string, r: Response): Browser {
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith("tb="));
  if (!cookie) throw new Error(`no sign-in: ${r.status}`);
  return { cookie: cookie.split(";")[0]!, origin: base };
}

/** Sign up on the website. The account still has to be approved. */
export async function signUp(base: string, person: { name: string; email: string; password: string; about?: string }): Promise<Browser> {
  const r = await fetch(`${base}/api/account/signup`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ about: "", ...person }),
  });
  if (r.status !== 200) throw new Error(`sign up: ${r.status} ${await r.text()}`);
  return browserOf(base, r);
}

/** An approved account, made the way the first administrator of a new server makes theirs. */
export async function newAdmin(base: string, key = SETUP_KEY): Promise<Browser> {
  const browser = await signUp(base, { name: "Ada Admin", email: `ada-${randomId(8)}@example.org`, password: "a-long-password" });
  const r = await call<AccountState>(base, "/api/account/setup", { headers: browser, body: { key } });
  if (r.body.account?.status !== "approved") throw new Error(`setup: ${r.status} ${JSON.stringify(r.body)}`);
  return browser;
}

const organisers = new Map<string, Promise<Browser | undefined>>();
/** Somebody who may create competitions there. The hub asks for nobody. */
export function organiser(base: string): Promise<Browser | undefined> {
  let who = organisers.get(base);
  if (!who) {
    who = call<Health>(base, "/api/health").then((r) => (r.body.accountNeeded ? newAdmin(base) : undefined));
    organisers.set(base, who);
  }
  return who;
}

/** A competition with an owner, two activities in one section and one outside it. */
export async function newComp(base: string, code = newCode()): Promise<Device> {
  const r = await call<Session>(base, "/api/comps", {
    headers: { ...(await organiser(base)), "x-trophybase": "1" },
    body: {
      name: "Test comp",
      code,
      owner: { name: "Olive Owner", username: "olive", password: PASSWORD },
      docs: [
        { entity: "section", key: "s1", data: { name: "Building", order: 1 } },
        { entity: "activity", key: "a1", data: activity("Frame") },
        { entity: "activity", key: "a2", data: activity("Drums") },
        { entity: "activity", key: "a3", data: activity("Meal", { sectionId: null }) },
        { entity: "team", key: "t1", data: { number: "1", name: "Team one", status: "active" } },
        { entity: "team", key: "t2", data: { number: "2", name: "Team two", status: "active" } },
      ],
    },
  });
  if (r.status !== 201) throw new Error(`create: ${r.status} ${JSON.stringify(r.body)}`);
  const owner = new Device(base, r.body);
  await owner.sync();
  return owner;
}

export async function addMember(owner: Device, username: string, role: string, activities?: string[]): Promise<Device> {
  const r = await owner.api("members", { name: username, username, role, activities, active: true, password: PASSWORD });
  if (r.status !== 200) throw new Error(`member: ${r.status} ${JSON.stringify(r.body)}`);
  const d = await Device.login(owner.base, owner.session.code, username, PASSWORD);
  await d.sync();
  return d;
}

export async function until(what: string, check: () => boolean | Promise<boolean>, ms = 40_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}
