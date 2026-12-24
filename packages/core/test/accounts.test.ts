import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test, vi } from "vitest";
import { AccountStore, handleAccount, HttpError, network, normalEmail, safeNext } from "../src/server/index.ts";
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

beforeEach(() => {
  const db = new DatabaseSync(":memory:");
  const sql: Sql = {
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
    comps: { list: async () => [], counts: async () => ({}), open: async () => null, remove: async () => {}, disown: async () => {} },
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
const tokenIn = (m: Mail) => /token=(\w+)/.exec(m.text)![1];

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
  for (const path of ["/", "/new", "/link?code=ABCD-EFGH", "/a/b?x=//y#z"]) expect(safeNext(path)).toBe(path);
  for (const bad of [null, "", "x", "//x", "/\\x", "\\\\x", "/a\\b", "/\t/x", "/ /x", "/.//x", "/..//x", "/%2e//x", "/a/..//x", "http://x", "/api/account/signout", "/./api/x"]) {
    expect(safeNext(bad), String(bad)).toBe("/account");
  }
});

test("addresses", () => {
  expect(normalEmail("  Pat.O'Hara+tb@Mail.Example.ORG ")).toBe("pat.o'hara+tb@mail.example.org");
  for (const bad of ["", null, {}, "a@b", "@example.org", "a@", "a@@example.org", "a b@example.org", "a@example.org\nBcc: x@example.org", "<a@example.org>", "K@example.org", "a@example..org"]) {
    expect(normalEmail(bad), String(bad)).toBeNull();
  }
  expect(network("2001:db8:0:1:a:b:c:d")).toBe(network("2001:0db8::1:ffff:0:0:1"));
  expect(network("2001:db8::1")).toBe("2001:db8:0:0::/64");
  expect(network("192.0.2.7")).toBe("192.0.2.7");
});
