import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test, vi } from "vitest";
import { safePath } from "../src/index.ts";
import { AccountStore, computerName, handleAccount, HttpError, normalEmail, places } from "../src/server/index.ts";
import type { AccountServices, Mail, Sql } from "../src/server/index.ts";

/** What depends on time, on https, or on emails failing. The rest is in tests/accounts.ts. */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SITE = "https://site.example";
const PASSWORD = "a-long-password";

let now: number;
let store: AccountStore;
let sent: Mail[];
let later: Promise<unknown>[];
let services: AccountServices;

let sql: Sql;
beforeEach(() => {
  const db = new DatabaseSync(":memory:");
  sql = {
    all: (query, ...params) => db.prepare(query).all(...params) as ReturnType<Sql["all"]>,
    transaction: (fn) => fn(),
  };
  now = Date.UTC(2027, 0, 1);
  store = new AccountStore(sql, () => now);
  sent = [];
  later = [];
  services = {
    ip: "192.0.2.1",
    setupKey: "the-key",
    mail: async (m) => void sent.push(m),
    later: (work) => void later.push(work),
    comps: { list: async () => [], counts: async () => ({}), open: async () => null, enter: async () => null, remove: async () => {}, settle: async () => {} },
  };
});

async function ask(path: string, body?: unknown, o: { cookie?: string; site?: string; origin?: string; headers?: Record<string, string> } = {}) {
  const { cookie = "", site = SITE, headers } = o;
  const { origin = site } = o;
  const r = await handleAccount(
    store,
    new Request(`${site}/api/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", origin, cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    services,
  ).catch((e) => {
    if (e instanceof HttpError) return new Response(JSON.stringify({ error: e.code, message: e.message }), { status: e.status });
    throw e;
  });
  await Promise.all(later.splice(0));
  const text = await r.text();
  const set = r.headers.getSetCookie();
  return { status: r.status, body: text ? JSON.parse(text) : null, set, cookie: set[0]?.split(";")[0] ?? "", location: r.headers.get("location") };
}
const signUp = (email = "pat@example.org") => ask("account/signup", { name: "Pat", email, password: PASSWORD, about: "" });
const signIn = (password = PASSWORD) => ask("account/signin", { email: "pat@example.org", password });
const tokenIn = (m: Mail) => /#token=(\w+)/.exec(m.text)![1];

test("on https the cookie is one that only this site can set, and never leaves encryption", async () => {
  const r = await signUp();
  expect(r.set).toEqual([expect.stringMatching(/^__Host-tb=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000; Secure$/)]);
  expect((await ask("account", undefined, { cookie: r.cookie })).body.account.name).toBe("Pat");
  // The unprotected name means nothing here.
  expect((await ask("account", undefined, { cookie: r.cookie.replace("__Host-", "") })).body.account).toBeNull();
});

test("nobody signs in over plain http, except while developing", async () => {
  const body = { name: "Pat", email: "pat@example.org", password: PASSWORD };
  expect((await ask("account/signup", body, { site: "http://site.example" })).body.error).toBe("insecure");
  expect((await ask("account/signup", body, { site: "http://localhost:8787" })).status).toBe(200);
});

test("the origin has to match exactly", async () => {
  for (const origin of ["http://site.example", "https://site.example:8443", "https://www.site.example", "https://site.example.evil.example", "null", ""]) {
    expect((await ask("account/signin", {}, { origin })).body.error, origin).toBe("bad-origin");
  }
});

test("a session lasts 90 days after the last visit", async () => {
  const { cookie } = await signUp();
  const visit = () => ask("account", undefined, { cookie });
  now += DAY / 2;
  expect((await visit()).set).toEqual([]);
  now += 80 * DAY;
  const renewed = await visit();
  expect(renewed.cookie).toBe(cookie);
  expect(renewed.set[0]).toContain("Max-Age=7776000");
  now += 80 * DAY;
  expect((await visit()).body.account).not.toBeNull();
  now += 90 * DAY;
  expect((await visit()).body.account).toBeNull();
});

test("links in emails run out", async () => {
  const { cookie } = await signUp();
  now += 2 * DAY;
  expect((await ask("account/verify", { token: tokenIn(sent[0]!) }, { cookie })).body.error).toBe("bad-link");
  await ask("account/forgot", { email: "pat@example.org" });
  expect(sent).toHaveLength(2);
  now += DAY - 1;
  const token = tokenIn(sent[1]!);
  expect((await ask("account/reset", { token, password: "short" })).body.error).toBe("bad-password");
  now += 1;
  expect((await ask("account/reset", { token, password: PASSWORD })).body.error).toBe("bad-link");
});

test("a code for a PC runs out, also between the yes and the next question", async () => {
  const { cookie } = await signUp();
  const start = async () => (await ask("account/device/start", { label: "PC" })).body;
  const poll = async (d: { deviceCode: string }) => (await ask("account/device/poll", { deviceCode: d.deviceCode })).body;
  const first = await start();
  now += 10 * MINUTE;
  expect(await poll(first)).toEqual({ status: "expired" });
  expect((await ask("account/device/confirm", { userCode: first.userCode, allow: true }, { cookie })).status).toBe(404);
  const second = await start();
  expect((await ask("account/device/confirm", { userCode: second.userCode, allow: true }, { cookie })).status).toBe(200);
  now += 10 * MINUTE;
  expect(await poll(second)).toEqual({ status: "expired" });
  // The key itself does not run out.
  const third = await start();
  await ask("account/device/confirm", { userCode: third.userCode, allow: true }, { cookie });
  const { token } = await poll(third);
  now += 365 * DAY;
  expect((await ask("account", undefined, { headers: { authorization: `Bearer ${token}` } })).body.account.name).toBe("Pat");
});

test("waits grow with every wrong password, up to a quarter of an hour, and end", async () => {
  await signUp();
  for (let i = 0; i < 5; i++) expect((await signIn("wrong")).status).toBe(401);
  for (const wait of [30, 60, 120, 240, 480, 900, 900]) {
    now += wait * 1000 - 1;
    expect((await signIn()).status, `${wait}`).toBe(429);
    now += 1;
    expect((await signIn("wrong")).status, `${wait}`).toBe(401);
  }
  now += 15 * MINUTE;
  expect((await signIn()).status).toBe(200);
  // Being right wipes the slate.
  for (let i = 0; i < 4; i++) expect((await signIn("wrong")).status).toBe(401);
  expect((await signIn()).status).toBe(200);
});

test("a failing email loses nothing", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  services.mail = async () => {
    throw Object.assign(new Error("no"), { code: "E_SENDER_NOT_VERIFIED" });
  };
  const { body, cookie } = await signUp();
  expect(body.account.status).toBe("pending");
  expect((await ask("account", undefined, { cookie })).body.account.email).toBe("pat@example.org");
  expect((await ask("account/forgot", { email: "pat@example.org" })).body).toEqual({ ok: true });
  expect(quiet).toHaveBeenCalledTimes(2);
  quiet.mockRestore();
});

test("tokens and passwords are only kept as hashes", async () => {
  const { cookie } = await signUp();
  const { body } = await ask("account/device/start", { label: "PC" });
  const everything = JSON.stringify([store.all(), (store as unknown as { sql: Sql }).sql.all(`SELECT * FROM sessions, links, pairings`)]);
  for (const secret of [cookie.split("=")[1]!, tokenIn(sent[0]!)!, body.deviceCode, PASSWORD]) expect(everything).not.toContain(secret);
});

test("the way back never leads elsewhere", () => {
  for (const path of ["/", "/new", "/link?code=ABCD-EFGH", "/a/b?x=//y#z"]) expect(safePath(path)).toBe(path);
  for (const bad of [null, "", "x", "//x", "/\\x", "\\\\x", "/a\\b", "/\t/x", "/ /x", "/.//x", "/..//x", "/%2e//x", "/a/..//x", "http://x", "/api/account/signout", "/./api/x"]) {
    expect(safePath(bad), String(bad)).toBeNull();
  }
});

test("addresses", () => {
  expect(normalEmail("  Pat.O'Hara+tb@Mail.Example.ORG ")).toBe("pat.o'hara+tb@mail.example.org");
  for (const bad of ["", null, {}, "a@b", "@example.org", "a@", "a@@example.org", "a b@example.org", "a@example.org\nBcc: x@example.org", "<a@example.org>", "K@example.org", "a@example..org"]) {
    expect(normalEmail(bad), String(bad)).toBeNull();
  }
  expect(places("x", "2001:db8:0:1:a:b:c:d")).toEqual(places("x", "2001:0db8::1:ffff:0:0:1"));
  expect(places("x", "2001:db8::1")).toEqual([["x:2001:db8:0:0::/64", 20], ["x:2001:db8:0::/48", 100]]);
  expect(places("x", "192.0.2.7")).toEqual([["x:192.0.2.7", 20]]);
});

const key = { key: "the-key" };
/** Somebody signed up, and an administrator when `admin` is set. */
async function person(email: string, admin = false) {
  const r = await signUp(email);
  if (admin) await ask("account/setup", key, { cookie: r.cookie });
  return { cookie: r.cookie, id: r.body.account.id as string };
}

test("a password link dies with the rights of whoever made it", async () => {
  const [boss, crook, victim] = [await person("boss@example.org", true), await person("crook@example.org", true), await person("victim@example.org", true)];
  const link = async () => /#token=(\w+)/.exec((await ask(`admin/accounts/${victim.id}/reset-link`, {}, { cookie: crook.cookie })).body.url)![1];
  const use = async (token?: string) => (await ask("account/reset", { token, password: "taken-over-now" })).body.error;
  const crookIs = (change: object) => ask(`admin/accounts/${crook.id}`, change, { cookie: boss.cookie });
  for (const change of [{ admin: false }, { status: "pending" }]) {
    const token = await link();
    await crookIs(change);
    expect(await use(token)).toBe("bad-link");
    // Getting the rights back does not bring it back.
    await crookIs({ status: "approved", admin: true });
    expect(await use(token)).toBe("bad-link");
  }
  // Even if the link is still there, its maker is looked at again.
  const kept = await link();
  store.change(crook.id, { admin: 0 });
  expect(await use(kept)).toBe("bad-link");
  store.change(crook.id, { admin: 1 });
  const blocked = await link();
  await crookIs({ status: "blocked" });
  expect(await use(blocked)).toBe("bad-link");
  await crookIs({ status: "approved", admin: true });
  crook.cookie = (await ask("account/signin", { email: "crook@example.org", password: PASSWORD })).cookie;
  const orphan = await link();
  expect((await ask(`admin/accounts/${crook.id}/delete`, {}, { cookie: boss.cookie })).status).toBe(200);
  expect(await use(orphan)).toBe("bad-link");
});

test("a PC's name has no room for a message", () => {
  expect(computerName("HUT-PC 2.local")).toBe("HUT-PC 2.local");
  expect(computerName("Click <b>Allow</b>\n\u202Eevil: https://x.example/")).toBe("Click b Allow b evil https x.example");
  expect(computerName("x".repeat(90))).toHaveLength(40);
  for (const nothing of [undefined, "", "\u{1F600}"]) expect(computerName(nothing)).toBe("Unnamed PC");
});

test("a flood of sign-ups holds up others for a minute, not an hour", async () => {
  const from = async (i: number) => {
    services.ip = `198.51.${i >> 8}.${i & 255}`;
    return (await signUp(`flood-${i}@example.org`)).body;
  };
  for (let i = 0; i < 60; i++) expect((await from(i)).account, `${i}`).toBeTruthy();
  expect((await from(60)).error).toBe("busy");
  // Everybody who has an account carries on.
  expect((await ask("account/signin", { email: "flood-1@example.org", password: PASSWORD })).status).toBe(200);
  now += MINUTE;
  expect((await from(61)).account).toBeTruthy();
  expect((await from(62)).error).toBe("busy");
}, 20_000);

test("so does a flood of PCs", async () => {
  const start = async (i: number) => {
    services.ip = `198.51.${i >> 8}.${i & 255}`;
    return (await ask("account/device/start", { label: "PC" })).body;
  };
  for (let i = 0; i < 300; i++) expect((await start(i)).userCode).toBeTruthy();
  expect((await start(301)).error).toBe("busy");
  now += MINUTE;
  expect((await start(302)).userCode).toBeTruthy();
});

test("a whole IPv6 customer counts as one place too, only later", async () => {
  let ok = 0;
  for (let net = 0; net < 8; net++) {
    services.ip = `2001:db8:1:${net}::1`;
    for (let i = 0; i < 19; i++) if ((await ask("account/verify", { token: "x" })).status === 400) ok++;
  }
  expect(ok).toBe(100);
  services.ip = "2001:db8:2::1";
  expect((await ask("account/verify", { token: "x" })).status).toBe(400);
});

test("accounts that nobody ever approved go after 30 days", async () => {
  const [stranger, busy, once, blocked, ok] = [await person("a@example.org"), await person("b@example.org"), await person("c@example.org"), await person("d@example.org"), await person("e@example.org", true)];
  const change = (id: string, what: object) => ask(`admin/accounts/${id}`, what, { cookie: ok.cookie });
  await change(once.id, { status: "approved" });
  await change(once.id, { status: "pending" });
  await change(blocked.id, { status: "blocked" });
  now += 30 * DAY - 1;
  store.sweep(new Set([busy.id]));
  expect(store.all()).toHaveLength(5);
  const fresh = await person("f@example.org");
  now += 1;
  store.sweep(new Set([busy.id]));
  expect(store.all().map((a) => a.id).sort()).toEqual([busy.id, once.id, blocked.id, ok.id, fresh.id].sort());
  expect((await ask("account", undefined, { cookie: stranger.cookie })).body.account).toBeNull();
});

test("when a competition cannot be reached the account changes anyway, and the rest is remembered", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  services.comps.settle = () => Promise.reject(new Error("no answer"));
  const { cookie, id } = await person("pat@example.org");
  const r = await ask("account/password", { current: PASSWORD, password: "another-password" }, { cookie });
  expect(r.body.account.id).toBe(id);
  expect(store.owed()).toEqual([{ account: id, before: now }]);
  expect((await signIn("another-password")).status).toBe(200);
  // An older answer does not strike off a newer debt.
  const [old] = store.owed();
  now += 1;
  store.oweSignOut(id);
  store.settled(old!);
  expect(store.owed()).toHaveLength(1);
  quiet.mockRestore();
});

test("a new password also puts out whoever copied this browser's cookie", async () => {
  const { cookie } = await person("pat@example.org");
  const r = await ask("account/password", { current: PASSWORD, password: "another-password" }, { cookie });
  expect((await ask("account", undefined, { cookie })).body.account).toBeNull();
  expect((await ask("account", undefined, { cookie: r.cookie })).body.account.name).toBe("Pat");
});

test("the main administrator is one by proving the address, and alone appoints others", async () => {
  store = new AccountStore(sql, () => now, ["pat@example.org"]);
  const as = (cookie: string) => async (path: string, body?: unknown) => {
    const r = await ask(path, body, { cookie });
    return r.status === 200 ? r.body : r.body.error;
  };
  const pat = as((await signUp()).cookie);
  // Anybody can type that address, so it means nothing yet.
  expect((await pat("account")).account).toMatchObject({ status: "pending", admin: false, permanent: false });
  expect(await pat("admin/log")).toBe("not-admin");
  await pat("account/verify", { token: tokenIn(sent[0]!) });
  expect((await pat("account")).account).toMatchObject({ status: "approved", admin: true, permanent: true, appoints: true });

  const ann = as((await signUp("ann@example.org")).cookie);
  const bob = as((await signUp("bob@example.org")).cookie);
  const id = async (who: typeof ann) => (await who("account")).account.id as string;
  const [patId, annId, bobId] = [await id(pat), await id(ann), await id(bob)];
  expect(await pat(`admin/accounts/${annId}`, { status: "approved", admin: true })).toMatchObject({ admin: true, appoints: false });
  // Ann decides who is a competition leader, but not who is an administrator.
  expect(await ann(`admin/accounts/${bobId}`, { status: "approved" })).toMatchObject({ status: "approved", admin: false });
  expect(await ann(`admin/accounts/${bobId}`, { admin: true })).toBe("not-appointer");
  await pat(`admin/accounts/${bobId}`, { admin: true });
  for (const [who, error] of [[bobId, "not-appointer"], [patId, "permanent"]]) {
    expect(await ann(`admin/accounts/${who}`, { admin: false })).toBe(error);
    expect(await ann(`admin/accounts/${who}`, { status: "blocked" })).toBe(error);
    expect(await ann(`admin/accounts/${who}/reset-link`, {})).toBe(error);
    expect(await ann(`admin/accounts/${who}/delete`, {})).toBe(error);
  }
  now += 31 * DAY;
  store.sweep(new Set());
  expect((await pat("account")).account.admin).toBe(true);
  expect(await pat(`admin/accounts/${bobId}`, { admin: false })).toMatchObject({ status: "approved", admin: false });
});

test("the setup key also makes the main administrator, when no email can be sent", async () => {
  store = new AccountStore(sql, () => now, ["pat@example.org"]);
  const { cookie } = await signUp();
  const r = await ask("account/setup", { key: "the-key" }, { cookie });
  expect(r.body.account).toMatchObject({ verified: false, admin: true, permanent: true, appoints: true });
});
