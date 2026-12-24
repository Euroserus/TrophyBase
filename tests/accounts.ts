/**
 * Accounts on the website, and the scoring PC that uses one: npm run test:accounts. Most of this is
 * about what must be refused. What depends on time passing is in packages/core/test/accounts.test.ts.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { after, before, test } from "node:test";
import { randomId } from "../packages/core/src/index.ts";
import type { Account, AdminAccount, AdminComp, AdminLogEntry, DeviceStart, OnlineComp, Session } from "../packages/core/src/index.ts";
import { addMember, call, Device, newCode, newComp, PASSWORD, SETUP_KEY, until } from "./client.ts";
import { remove, startCloud, startHub } from "./servers.mjs";

type Server = Awaited<ReturnType<typeof startHub>>;
let cloud: Server;
/** A server that nobody has set up. */
let bare: Server;
let hub: Server;
let fake: HttpServer;

const GOOD = "a-long-password";
const FAKE = "http://127.0.0.1:8790";
const RELEASE = "https://github.com/Euroserus/TrophyBase/releases/download/v9.1.0";

/** What the pretend Google says about the next person, and what it was asked. */
const google = { claims: {} as Record<string, unknown>, status: 200, asked: new URLSearchParams(), challenge: "" };
let gitHubAsked = 0;

before(async () => {
  fake = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    response.setHeader("content-type", "application/json");
    if (request.url === "/latest") {
      gitHubAsked++;
      if (!request.headers["user-agent"]) response.statusCode = 403;
      const url = "https://evil.example/setup.exe";
      return response.end(JSON.stringify({ version: "9.1.0", platforms: { "windows-x86_64": { url } } }));
    }
    google.asked = new URLSearchParams(body);
    const s256 = createHash("sha256").update(google.asked.get("code_verifier") ?? "").digest("base64url");
    response.statusCode = s256 === google.challenge ? google.status : 400;
    const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    response.end(JSON.stringify({ id_token: `${part({ alg: "RS256" })}.${part(google.claims)}.unsigned` }));
  });
  await new Promise<void>((ok) => fake.listen(8790, "127.0.0.1", ok));
  [cloud, bare, hub] = await Promise.all([
    startCloud(8791, undefined, {
      SETUP_KEY,
      GOOGLE_CLIENT_ID: "client-1",
      GOOGLE_CLIENT_SECRET: "secret-1",
      GOOGLE_AUTH_URL: `${FAKE}/auth`,
      GOOGLE_TOKEN_URL: `${FAKE}/token`,
      GITHUB_LATEST_URL: `${FAKE}/latest`,
      EMAIL_FROM: "noreply@trophybase.org",
      SIGNUPS_PER_HOUR: "10000",
      PCS_PER_HOUR: "10000",
    }),
    startCloud(8799),
    startHub(8798),
  ]);
});
after(async () => {
  fake?.close();
  for (const s of [cloud, bare, hub]) {
    await s?.stop();
    if (s) remove(s.data);
  }
});

const anyIp = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 256)).join(".")}`;
interface Ask {
  body?: unknown;
  /** Exactly these headers, on top of the caller's address. */
  headers?: Record<string, string>;
  ip?: string;
  base?: string;
}
interface Reply<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

/** One browser, with its cookies. Every request comes from another address unless one is given. */
class Browser {
  readonly jar = new Map<string, string>();

  async ask<T = any>(path: string, { body, headers, ip = anyIp(), base = cloud.base }: Ask = {}): Promise<Reply<T>> {
    const r = await fetch(`${base}/api/${path}`, {
      method: body === undefined ? "GET" : "POST",
      redirect: "manual",
      headers: {
        "cf-connecting-ip": ip,
        ...(this.jar.size ? { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        ...(headers ?? { origin: base, ...(body === undefined ? {} : { "content-type": "application/json" }) }),
      },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    for (const c of r.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(c)!;
      if (value) this.jar.set(name!, value);
      else this.jar.delete(name!);
    }
    const text = await r.text();
    return { status: r.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text, headers: r.headers };
  }

  async account(): Promise<Account | null> {
    return (await this.ask("account")).body.account;
  }

  copy(): Browser {
    const b = new Browser();
    for (const [k, v] of this.jar) b.jar.set(k, v);
    return b;
  }
}

const newEmail = () => `p-${randomId(10)}@example.org`;
async function person(status: "pending" | "approved" = "pending", email = newEmail(), name = "Pat Person"): Promise<Browser & { email: string; id: string }> {
  const b = new Browser();
  const r = await b.ask("account/signup", { body: { name, email, password: GOOD, about: "3rd Oxford" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { id } = r.body.account;
  if (status === "approved") await change(id, { status });
  return Object.assign(b, { email, id });
}
const signIn = async (email: string, password = GOOD, options: Ask = {}) => {
  const b = new Browser();
  return Object.assign(await b.ask("account/signin", { body: { email, password }, ...options }), { browser: b });
};

let admins: Promise<Browser & { email: string; id: string }> | undefined;
const theAdmin = () =>
  (admins ??= (async () => {
    const b = await person("pending", newEmail(), "Ada Admin");
    assert.equal((await b.ask("account/setup", { body: { key: SETUP_KEY } })).body.account.admin, true);
    return b;
  })());
const change = async (id: string, body: object) => (await theAdmin()).ask<AdminAccount>(`admin/accounts/${id}`, { body });

const compBody = (code = newCode()) => ({ name: "Online comp", code, owner: { name: "Olive", username: "olive", password: PASSWORD }, docs: [] });
const statuses = (replies: { status: number }[]) => {
  const out: Record<number, number> = {};
  for (const r of replies) out[r.status] = (out[r.status] ?? 0) + 1;
  return out;
};
const refused = (r: Reply, status: number, code: string) => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  assert.equal(r.body.error, code);
  assert.ok(r.body.message.length > 10);
};

test("the download links lead to the newest installer, and only to our own releases", async () => {
  const get = (computer: string) => fetch(`${cloud.base}/api/download/${computer}`, { redirect: "manual" });
  const windows = await get("windows");
  assert.equal(windows.status, 302);
  assert.equal(windows.headers.get("location"), `${RELEASE}/TrophyBase_9.1.0_x64-setup.exe`);
  // This release has no Mac app, so the page with all releases is the best answer.
  assert.equal((await get("mac")).headers.get("location"), "https://github.com/Euroserus/TrophyBase/releases/latest");
  await get("windows");
  assert.equal(gitHubAsked, 1);
  assert.equal((await get("toaster")).status, 404);
});

test("a server that nobody has set up refuses everybody", async () => {
  const b = new Browser();
  const base = bare.base;
  assert.equal((await b.ask("health", { base })).body.accountNeeded, true);
  assert.deepEqual((await b.ask("account", { base })).body, { account: null, methods: { google: false, mail: false } });
  refused(await b.ask("comps", { base, body: compBody() }), 401, "account-needed");
  refused(await b.ask("adopt", { base, body: { compId: "abcdefgh12", code: newCode() } }), 401, "account-needed");
  assert.equal((await b.ask("account/signup", { base, body: { name: "P", email: "p@example.org", password: GOOD } })).body.account.status, "pending");
  refused(await b.ask("comps", { base, body: compBody() }), 403, "not-approved");
  for (const key of ["", "undefined", "null", SETUP_KEY]) refused(await b.ask("account/setup", { base, body: { key } }), 403, "no-setup");
  refused(await b.ask("account/forgot", { base, body: { email: "p@example.org" } }), 404, "no-mail");
  assert.equal((await b.ask("account/google/start", { base })).headers.get("location"), "/account?error=google");
  assert.equal((await b.ask("account/google/callback?code=x&state=y", { base })).headers.get("location"), "/account?error=google");
  refused(await b.ask("admin/accounts", { base }), 403, "not-admin");
});

test("signing up", async (t) => {
  await t.test("signs in, and waits for approval", async () => {
    const b = new Browser();
    const email = newEmail();
    const r = await b.ask("account/signup", { body: { name: "  Pat \n Person ", email: `  ${email.toUpperCase()} `, password: GOOD, about: "Leader" } });
    const { id, createdAt, ...rest } = r.body.account;
    assert.ok(id && Date.now() - createdAt < 60_000);
    assert.deepEqual(rest, { name: "Pat Person", email, about: "Leader", status: "pending", admin: false, appoints: false, permanent: false, verified: false, hasPassword: true, hasGoogle: false });
    assert.deepEqual(r.body.methods, { google: true, mail: true });
    const cookie = r.headers.get("set-cookie")!;
    assert.match(cookie, /^tb=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000$/);
    assert.deepEqual(await b.account(), r.body.account);
    refused(await b.ask("comps", { body: compBody() }), 403, "not-approved");
    refused(await b.ask("adopt", { body: { compId: "abcdefgh12", code: newCode() } }), 403, "not-approved");
  });
  await t.test("refuses what cannot be right", async () => {
    const good = { name: "P", email: newEmail(), password: GOOD, about: "" };
    for (const [bad, code] of [
      [{ name: " " }, "bad-name"],
      [{ name: "x".repeat(81) }, "too-long"],
      [{ about: "x".repeat(301) }, "too-long"],
      [{ email: "nobody" }, "bad-email"],
      [{ email: "a@b" }, "bad-email"],
      [{ email: "a b@example.org" }, "bad-email"],
      [{ email: "a@example.org,b@example.org" }, "bad-email"],
      [{ email: "Kim@example.org" }, "bad-email"], // a Kelvin sign, which lowercases to a k
      [{ email: `${"x".repeat(300)}@example.org` }, "bad-email"],
      [{ password: "short" }, "bad-password"],
      [{ password: "x".repeat(201) }, "bad-password"],
      [{ password: 1234567890 }, "bad-password"],
    ] as const) {
      refused(await new Browser().ask("account/signup", { body: { ...good, ...bad } }), 400, code);
    }
    refused(await new Browser().ask("account/signup", { body: { ...good, about: "x".repeat(20_000) } }), 413, "too-big");
  });
  await t.test("one account for each address, whatever its case", async () => {
    const p = await person();
    refused(await new Browser().ask("account/signup", { body: { name: "Q", email: p.email.toUpperCase(), password: GOOD } }), 409, "email-taken");
    const email = newEmail();
    const many = await Promise.all([1, 2, 3, 4].map(() => new Browser().ask("account/signup", { body: { name: "Q", email, password: GOOD } })));
    assert.deepEqual(statuses(many), { 200: 1, 409: 3 });
  });
});

test("requests that come from another website", async (t) => {
  const p = await person("approved");
  const json = { "content-type": "application/json" };
  await t.test("change nothing, signed in or not", async () => {
    for (const headers of [json, { ...json, origin: "https://evil.example" }, { ...json, origin: "null" }]) {
      for (const [path, body] of [
        ["account/profile", { name: "Evil", about: "" }],
        ["account/password", { password: "another-password" }],
        ["account/signin", { email: p.email, password: GOOD }],
        ["account/signup", { name: "E", email: newEmail(), password: GOOD }],
        ["account/setup", { key: SETUP_KEY }],
        ["account/device/confirm", { userCode: "BCDF-GHJK", allow: true }],
        ["account/signout", {}],
        [`admin/accounts/${p.id}`, { admin: true }],
        ["comps", compBody()],
        ["adopt", { compId: "abcdefgh12", code: newCode() }],
      ] as const) {
        refused(await p.ask(path, { headers, body }), 403, "bad-origin");
      }
    }
    assert.equal((await p.account())!.name, "Pat Person");
  });
  await t.test("cannot send a form", async () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
      refused(await p.ask("account/profile", { headers: { origin: cloud.base, "content-type": type }, body: '{"name":"Evil","about":""}' }), 415, "not-json");
    }
    refused(await p.ask("account/profile", { body: "[1]" }), 400, "bad-json");
    refused(await p.ask("account/profile", { body: "{" }), 400, "bad-json");
  });
  await t.test("a made-up PC token does not get around it", async () => {
    refused(await p.ask("account/profile", { headers: { ...json, authorization: "Bearer x" }, body: { name: "Evil" } }), 403, "bad-origin");
    refused(await p.ask("comps", { headers: { ...json, authorization: "Bearer x" }, body: compBody() }), 401, "account-needed");
  });
});

test("signing in", async (t) => {
  await t.test("works with the right password only, and does not say what was wrong", async () => {
    const p = await person();
    const right = await signIn(` ${p.email.toUpperCase()} `);
    assert.equal(right.status, 200);
    assert.equal(right.body.account.id, p.id);
    assert.notEqual(right.browser.jar.get("tb"), p.jar.get("tb"));
    const wrong = await signIn(p.email, "not-the-password");
    const unknown = await signIn(newEmail(), "not-the-password");
    refused(wrong, 401, "wrong-login");
    assert.deepEqual([unknown.status, unknown.body], [wrong.status, wrong.body]);
    refused(await signIn("not an address"), 401, "wrong-login");
  });
  await t.test("takes as long for an address nobody has", async () => {
    const time = async (email: () => string) => {
      const all: number[] = [];
      for (let i = 0; i < 9; i++) {
        const at = performance.now();
        await signIn(email(), "not-the-password");
        all.push(performance.now() - at);
      }
      return all.sort((a, b) => a - b)[4]!;
    };
    const people = await Promise.all(Array.from({ length: 9 }, () => person()));
    const [known, unknown] = [await time(() => people.pop()!.email), await time(newEmail)];
    assert.ok(unknown > known * 0.5 && unknown < known * 2, `${known} ms against ${unknown} ms`);
  });
  await t.test("ends the session the browser had, and signing out ends this one", async () => {
    const p = await person();
    const before = p.copy();
    await p.ask("account/signin", { body: { email: p.email, password: GOOD } });
    assert.equal(await before.account(), null);
    const stolen = p.copy();
    const out = await p.ask("account/signout", { body: {} });
    assert.deepEqual(out.body, { ok: true });
    assert.match(out.headers.get("set-cookie")!, /^tb=; .*Max-Age=0/);
    assert.equal(await stolen.account(), null);
    assert.equal((await p.ask("account/signout", { body: {} })).status, 200);
  });
});

test("guessing", async (t) => {
  await t.test("one address gets five tries, even all at once and from everywhere", async () => {
    const p = await person();
    const all = await Promise.all(Array.from({ length: 25 }, (_, i) => signIn(p.email, `guess-number-${i}`)));
    assert.deepEqual(statuses(all), { 401: 5, 429: 20 });
    refused(await signIn(p.email), 429, "locked-out");
    // Nobody finds out this way which addresses exist.
    const nobody = newEmail();
    assert.deepEqual(statuses(await Promise.all(Array.from({ length: 25 }, () => signIn(nobody)))), { 401: 5, 429: 20 });
    // Whoever is signed in stays signed in, but cannot guess the password either.
    assert.ok(await p.account());
    refused(await p.ask("account/password", { body: { current: "guess", password: "another-password" } }), 429, "locked-out");
  });
  await t.test("one place gets twenty tries, whatever it tries", async () => {
    const ip = anyIp();
    const p = await person("approved");
    const wrong = [
      () => signIn(newEmail(), "wrong", { ip }),
      () => p.ask("account/reset", { ip, body: { token: "f".repeat(64), password: GOOD } }),
      () => p.ask("account/verify", { ip, body: { token: "f".repeat(64) } }),
    ];
    const all = await Promise.all(Array.from({ length: 30 }, (_, i) => wrong[i % 3]!()));
    assert.equal(statuses(all)[429], 10);
    refused(await signIn(p.email, GOOD, { ip }), 429, "locked-out");
    refused(await p.ask("account/setup", { ip, body: { key: SETUP_KEY } }), 429, "locked-out");
    refused(await p.ask("account/device?code=BCDF-GHJK", { ip }), 429, "locked-out");
    assert.equal((await signIn(p.email)).status, 200);
  });
  await t.test("signing in properly does not use up tries, nor give back wrong ones", async () => {
    const ip = anyIp();
    const p = await person();
    for (let i = 0; i < 25; i++) assert.equal((await signIn(p.email, GOOD, { ip })).status, 200);
    for (let i = 0; i < 20; i++) {
      assert.equal((await signIn(newEmail(), "wrong", { ip })).status, 401);
      if (i < 19) assert.equal((await signIn(p.email, GOOD, { ip })).status, 200);
    }
    refused(await signIn(p.email, GOOD, { ip }), 429, "locked-out");
  });
  await t.test("addresses in one IPv6 network count as one place", async () => {
    const all = await Promise.all(Array.from({ length: 25 }, (_, i) => signIn(newEmail(), "wrong", { ip: `2001:db8:1:2::${i.toString(16)}` })));
    assert.equal(statuses(all)[429], 5);
    assert.equal((await signIn(newEmail(), "wrong", { ip: "2001:db8:1:3::1" })).status, 401);
  });
  await t.test("the setup key", async () => {
    const p = await person();
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => p.ask("account/setup", { body: { key: `guess-${i}` } })));
    assert.deepEqual(statuses(all), { 403: 5, 429: 7 });
    refused(await p.ask("account/setup", { body: { key: SETUP_KEY } }), 429, "locked-out");
    assert.equal((await p.account())!.status, "pending");
  });
  await t.test("codes of PCs", async () => {
    const p = await person();
    const all = await Promise.all(Array.from({ length: 15 }, () => p.ask("account/device/confirm", { body: { userCode: "BCDF-GHJK", allow: true } })));
    assert.deepEqual(statuses(all), { 404: 10, 429: 5 });
  });
  await t.test("making accounts and codes in bulk", async () => {
    let ip = anyIp();
    const accounts = await Promise.all(Array.from({ length: 23 }, () => new Browser().ask("account/signup", { ip, body: { name: "B", email: newEmail(), password: GOOD } })));
    assert.deepEqual(statuses(accounts), { 200: 20, 429: 3 });
    ip = anyIp();
    const codes = await Promise.all(Array.from({ length: 23 }, () => new Browser().ask("account/device/start", { ip, body: { label: "PC" } })));
    assert.deepEqual(statuses(codes), { 200: 20, 429: 3 });
  });
});

test("the first administrator", async () => {
  refused(await new Browser().ask("account/setup", { body: { key: SETUP_KEY } }), 401, "signed-out");
  const p = await person("pending", newEmail(), "Setup Sam");
  refused(await p.ask("account/setup", { body: { key: "wrong" } }), 403, "wrong-key");
  refused(await p.ask("account/setup", { body: {} }), 403, "wrong-key");
  const { account } = (await p.ask("account/setup", { body: { key: ` ${SETUP_KEY} ` } })).body;
  assert.deepEqual([account.status, account.admin], ["approved", true]);
  const log = (await p.ask<AdminLogEntry[]>("admin/log")).body.filter((e) => e.by.includes(p.email)).map((e) => e.what);
  assert.deepEqual(log, ["used the setup key to become an administrator", "tried a wrong setup key", "tried a wrong setup key"]);
});

test("administrators", async (t) => {
  const admin = await theAdmin();
  await t.test("nobody else gets in", async () => {
    const p = await person("approved");
    for (const [who, status, code] of [[p, 403, "not-admin"], [new Browser(), 401, "signed-out"]] as const) {
      for (const path of ["admin/accounts", "admin/comps", "admin/log", "admin/nothing"]) refused(await who.ask(path), status, code);
      for (const path of [`admin/accounts/${p.id}`, `admin/accounts/${p.id}/reset-link`, `admin/accounts/${p.id}/delete`, "admin/comps/abc/delete", "admin/comps/abc/open"]) {
        refused(await who.ask(path, { body: { admin: true, status: "approved" } }), status, code);
      }
    }
    assert.equal((await p.account())!.admin, false);
  });
  await t.test("approve, which lets somebody create competitions", async () => {
    const p = await person();
    const changed = (await change(p.id, { status: "approved" })).body;
    assert.deepEqual([changed.status, changed.admin, changed.comps], ["approved", false, 0]);
    assert.ok(changed.lastSeen);
    const made = await p.ask<Session>("comps", { body: compBody() });
    assert.equal(made.status, 201);
    const listed = (await admin.ask<AdminAccount[]>("admin/accounts")).body.find((a) => a.id === p.id)!;
    assert.deepEqual([listed.comps, listed.email, listed.about], [1, p.email, "3rd Oxford"]);
    const comp = (await admin.ask<AdminComp[]>("admin/comps")).body.find((c) => c.id === made.body.compId)!;
    assert.deepEqual(comp.owner, { id: p.id, name: "Pat Person", email: p.email });
    assert.deepEqual([comp.name, comp.code], ["Online comp", made.body.code]);
    // Taking it back stops new ones.
    await change(p.id, { status: "pending" });
    refused(await p.ask("comps", { body: compBody() }), 403, "not-approved");
  });
  await t.test("block, which ends sessions and PCs but no competition", async () => {
    const p = await person("approved");
    const { body: session } = await p.ask<Session>("comps", { body: compBody() });
    const token = await linkedPc(p);
    const reset = (await admin.ask(`admin/accounts/${p.id}/reset-link`, { body: {} })).body.url as string;
    await change(p.id, { status: "blocked" });
    assert.equal(await p.account(), null);
    refused(await p.ask("comps", { body: compBody() }), 401, "account-needed");
    refused(await new Browser().ask("comps", { headers: bearer(token), body: compBody() }), 401, "account-needed");
    refused(await signIn(p.email, "not-the-password"), 401, "wrong-login");
    const right = await signIn(p.email);
    refused(right, 403, "blocked");
    assert.equal(right.browser.jar.size, 0);
    refused(await new Browser().ask("account/reset", { body: { token: tokenIn(reset), password: "another-password" } }), 400, "bad-link");
    refused(await admin.ask(`admin/accounts/${p.id}/reset-link`, { body: {} }), 409, "blocked");
    // The people in the competition notice nothing.
    const owner = new Device(cloud.base, session);
    owner.put("team", "t1", { number: "1", name: "Still here", status: "active" });
    await owner.sync();
    await Device.login(cloud.base, session.code, "olive", PASSWORD);
    await change(p.id, { status: "approved" });
    assert.equal((await signIn(p.email)).status, 200);
  });
  await t.test("make other administrators, who have to be approved", async () => {
    const p = await person();
    refused(await change(p.id, { admin: true }), 409, "not-approved");
    refused(await change(p.id, { admin: true, status: "blocked" }), 409, "not-approved");
    assert.equal((await change(p.id, { admin: true, status: "approved" })).body.admin, true);
    assert.equal((await p.ask("admin/log")).status, 200);
    // Losing approval also takes away the rights, and approving again does not bring them back.
    assert.equal((await change(p.id, { status: "pending" })).body.admin, false);
    assert.equal((await change(p.id, { status: "approved" })).body.admin, false);
    refused(await p.ask("admin/log"), 403, "not-admin");
  });
  await t.test("open any competition with an owner's rights, until they are administrators no more", async () => {
    const helper = await person("approved", newEmail(), "Helga Helper");
    await change(helper.id, { admin: true });
    const { body: made } = await (await person("approved")).ask<Session>("comps", { body: compBody() });
    const enter = (who: Browser) => who.ask<Session>(`admin/comps/${made.compId}/open`, { body: {} });
    refused(await admin.ask("admin/comps/nothing/open", { body: {} }), 404, "no-comp");
    const { body: session } = await enter(helper);
    assert.deepEqual([session.me.role, session.me.name, session.me.site], ["owner", "Helga Helper", true]);
    const inside = new Device(cloud.base, session);
    await inside.sync();
    inside.put("team", "t1", { number: "1", name: "From above", status: "active" });
    assert.deepEqual((await inside.sync()).rejected, []);
    const judge = await addMember(inside, "jen", "judge", ["*"]);
    refused(await inside.api("password", { password: PASSWORD }) as Reply, 403, "site-admin");
    assert.equal((await enter(helper)).body.me.id, session.me.id);
    assert.ok((await admin.ask<AdminLogEntry[]>("admin/log")).body.some((e) => e.what === `opened the competition Online comp (${made.code})` && e.by.includes(helper.email)));

    // The owner sees them, cannot remove them, and still has to leave another owner behind.
    const owner = new Device(cloud.base, made);
    await owner.sync();
    assert.equal(owner.get("member", session.me.id).name, "Helga Helper");
    const { id, name, username } = session.me;
    refused(await owner.api("members", { id, name, username, role: "owner", active: false }) as Reply, 403, "site-admin");
    refused(await owner.api("members", { id: made.me.id, name: "Olive", username: "olive", role: "admin", active: true }) as Reply, 409, "last-owner");

    const { body: other } = await enter(admin);
    await change(helper.id, { admin: false });
    await assert.rejects(inside.sync(), /401/);
    refused(await enter(helper), 403, "not-admin");
    await owner.sync();
    assert.equal(owner.get("member", id).active, false);
    assert.equal(owner.get("team", "t1").name, "From above");
    for (const d of [owner, judge, new Device(cloud.base, other)]) await d.sync();
    // And back in, once they are one again.
    await change(helper.id, { admin: true });
    await new Device(cloud.base, (await enter(helper)).body).sync();
    await admin.ask(`admin/accounts/${helper.id}/delete`, { body: {} });
    await owner.sync();
    assert.equal(owner.get("member", id).active, false);
  });
  await t.test("open their own competition as themselves", async () => {
    const { body: made } = await admin.ask<Session>("comps", { body: compBody() });
    assert.equal((await admin.ask<Session>(`admin/comps/${made.compId}/open`, { body: {} })).body.me.id, made.me.id);
  });
  await t.test("cannot lock themselves out", async () => {
    for (const body of [{ admin: false }, { status: "blocked" }, { status: "pending" }]) refused(await change(admin.id, body), 409, "yourself");
    refused(await admin.ask(`admin/accounts/${admin.id}/delete`, { body: {} }), 409, "yourself");
    assert.equal((await change(admin.id, { status: "approved", admin: true })).status, 200);
    // Two who demote each other at the same moment: one is too late.
    const [a, b] = [await person("approved"), await person("approved")];
    await change(a.id, { admin: true });
    await change(b.id, { admin: true });
    const both = await Promise.all([a.ask(`admin/accounts/${b.id}`, { body: { admin: false } }), b.ask(`admin/accounts/${a.id}`, { body: { admin: false } })]);
    assert.deepEqual(statuses(both), { 200: 1, 403: 1 });
  });
  await t.test("changes that make no sense", async () => {
    const p = await person();
    for (const body of [{ status: "king" }, { admin: "yes" }, { status: 1 }]) refused(await change(p.id, body), 400, "bad-change");
    for (const verb of ["", "/reset-link", "/delete"]) refused(await admin.ask(`admin/accounts/nobody${verb}`, { body: {} }), 404, "no-account");
  });
  await t.test("delete an account, and its competitions stay", async () => {
    const p = await person("approved");
    const { body: session } = await p.ask<Session>("comps", { body: compBody() });
    const token = await linkedPc(p);
    assert.deepEqual((await admin.ask(`admin/accounts/${p.id}/delete`, { body: {} })).body, { ok: true });
    assert.equal(await p.account(), null);
    refused(await new Browser().ask("comps", { headers: bearer(token), body: compBody() }), 401, "account-needed");
    refused(await signIn(p.email), 401, "wrong-login");
    assert.equal((await admin.ask<AdminComp[]>("admin/comps")).body.find((c) => c.id === session.compId)!.owner, null);
    await new Device(cloud.base, session).sync();
    // Somebody new with that address starts from nothing.
    const again = await person("pending", p.email);
    assert.deepEqual((await again.ask("account/comps")).body, []);
  });
  await t.test("leave a trail", async () => {
    const p = await person("pending", newEmail(), "Trail");
    await change(p.id, { status: "approved", admin: true });
    await change(p.id, { admin: false });
    await admin.ask(`admin/accounts/${p.id}/reset-link`, { body: {} });
    await change(p.id, { status: "blocked" });
    await change(p.id, { status: "approved" });
    await admin.ask(`admin/accounts/${p.id}/delete`, { body: {} });
    const log = (await admin.ask<AdminLogEntry[]>("admin/log")).body.filter((e) => e.what.includes(p.email));
    const who = `Trail (${p.email})`;
    assert.deepEqual(log.map((e) => e.what), [
      `deleted the account of ${who}`,
      `unblocked ${who}`,
      `blocked ${who}`,
      `made a password link for ${who}`,
      `took administrator rights from ${who}`,
      `made ${who} an administrator`,
      `approved ${who}`,
    ]);
    assert.ok(log.every((e) => e.by === `Ada Admin (${admin.email})` && Date.now() - e.at < 60_000));
  });
});

test("your own account", async (t) => {
  await t.test("name and group", async () => {
    const p = await person();
    const { account } = (await p.ask("account/profile", { body: { name: "New Name", about: "New group" } })).body;
    assert.deepEqual([account.name, account.about], ["New Name", "New group"]);
    refused(await p.ask("account/profile", { body: { name: "", about: "" } }), 400, "bad-name");
    refused(await new Browser().ask("account/profile", { body: { name: "X", about: "" } }), 401, "signed-out");
  });
  await t.test("a new password needs the old one and ends other sessions", async () => {
    const p = await person();
    const other = (await signIn(p.email)).browser;
    refused(await p.ask("account/password", { body: { password: "another-password" } }), 403, "wrong-password");
    refused(await p.ask("account/password", { body: { current: "wrong", password: "another-password" } }), 403, "wrong-password");
    refused(await p.ask("account/password", { body: { current: GOOD, password: "short" } }), 400, "bad-password");
    assert.ok(await other.account());
    assert.equal((await p.ask("account/password", { body: { current: GOOD, password: "another-password" } })).body.account.id, p.id);
    assert.ok(await p.account());
    assert.equal(await other.account(), null);
    refused(await signIn(p.email), 401, "wrong-login");
    assert.equal((await signIn(p.email, "another-password")).status, 200);
  });
  await t.test("competitions, and opening one as its owner", async () => {
    const p = await person("approved");
    const { body: made } = await p.ask<Session>("comps", { body: compBody() });
    const list = (await p.ask<OnlineComp[]>("account/comps")).body;
    assert.deepEqual(list.map(({ createdAt: _, ...c }) => c), [{ id: made.compId, code: made.code, name: "Online comp" }]);
    const open = (who: Browser) => who.ask<Session>(`account/comps/${made.compId}/open`, { body: {} });
    const { body: opened } = await open(p);
    assert.deepEqual({ ...opened, token: "" }, { ...made, token: "" });
    assert.notEqual(opened.token, made.token);
    const owner = new Device(cloud.base, opened);
    await owner.sync();
    refused(await open(await person("approved")), 404, "no-comp");
    refused(await open(await theAdmin()), 404, "no-comp");
    refused(await open(new Browser()), 401, "signed-out");
    // The name follows the competition.
    owner.put("comp", "main", { ...owner.get("comp", "main"), name: "Renamed" });
    await owner.sync();
    assert.equal((await p.ask<OnlineComp[]>("account/comps")).body[0]!.name, "Renamed");
    // Somebody who was removed there does not come back through here, not as somebody else either.
    const second = await addMember(owner, "second", "owner");
    const gone = { id: made.me.id, name: "Olive", username: "olive", role: "owner", active: false };
    assert.equal((await second.api("members", gone)).status, 200);
    const no: Reply = await open(p);
    refused(no, 409, "no-owner");
    assert.match(no.body.message, /code, and your username and password/);
    assert.equal((await second.api("members", { ...gone, role: "admin", active: true })).status, 200);
    refused(await open(p), 409, "no-owner");
    assert.equal((await second.api("members", { ...gone, active: true })).status, 200);
    assert.equal((await open(p)).body.me.id, made.me.id);
    await change(p.id, { status: "pending" });
    refused(await open(p), 403, "not-approved");
  });
});

/** After the #, so that no server ever sees it in an address. */
const tokenIn = (link: string) => {
  const url = new URL(link);
  assert.equal(url.search, "");
  return new URLSearchParams(url.hash.slice(1)).get("token")!;
};

test("sessions opened from the account page end with it", async (t) => {
  const admin = await theAdmin();
  const ways: [string, (p: Browser & { email: string; id: string }) => Promise<unknown>][] = [
    ["a new password", (p) => p.ask("account/password", { body: { current: GOOD, password: "another-password" } })],
    ["a password link", async (p) => {
      const { url } = (await admin.ask(`admin/accounts/${p.id}/reset-link`, { body: {} })).body;
      await new Browser().ask("account/reset", { body: { token: tokenIn(url), password: "another-password" } });
    }],
    ["the real owner of the address coming in with Google", (p) => viaGoogle(new Browser(), { sub: randomId(12), email: p.email })],
    ["being blocked", (p) => change(p.id, { status: "blocked" })],
    ["being deleted", (p) => admin.ask(`admin/accounts/${p.id}/delete`, { body: {} })],
  ];
  for (const [name, happens] of ways) {
    await t.test(name, async () => {
      const p = await person("approved");
      const works = async (s: Session) => (await call(cloud.base, `/api/c/${s.compId}/sync`, { token: s.token, body: { cursor: "", events: [] } })).status === 200;
      const comps = await Promise.all([1, 2].map(async () => (await p.ask<Session>("comps", { body: compBody() })).body));
      const opened = await Promise.all(comps.map(async (c) => (await p.ask<Session>(`account/comps/${c.compId}/open`, { body: {} })).body));
      const typed = (await call<Session>(cloud.base, "/api/login", { body: { code: comps[0]!.code, username: "olive", password: PASSWORD } })).body;
      for (const s of [...opened, typed]) assert.equal(await works(s), true);
      await happens(p);
      for (const s of opened) assert.equal(await works(s), false);
      // Whoever signed in with a password in the competition carries on.
      for (const s of [...comps, typed]) assert.equal(await works(s), true);
    });
  }
});

test("mistakes are answered before the account is looked at", async () => {
  const b = new Browser();
  assert.equal((await b.ask("comps", { body: { ...compBody(), code: "x" } })).status, 400);
  assert.equal((await b.ask("comps", { body: "{" })).status, 400);
  assert.equal((await b.ask("adopt", { body: { compId: "abcdefgh12", code: "x" } })).status, 400);
  assert.equal((await b.ask("adopt", { body: { compId: "../x", code: newCode() } })).status, 400);
  refused(await b.ask("comps", { body: compBody() }), 401, "account-needed");
});

test("how pages and files are served", async () => {
  for (const [path, referrer] of [["/", "strict-origin-when-cross-origin"], ["/reset", "no-referrer"], ["/VERIFY", "no-referrer"], ["/link", "no-referrer"]]) {
    const r = await fetch(cloud.base + path);
    assert.deepEqual([r.status, r.headers.get("referrer-policy"), r.headers.get("x-frame-options")], [200, referrer, "DENY"], path);
  }
  // Files come straight from storage: the header that the Worker adds to everything is not there.
  const [, script] = /src="(\/assets\/[^"]+\.js)"/.exec(await (await fetch(cloud.base)).text())!;
  for (const path of [script!, "/icon.svg", "/icon-192.png", "/home/badge.webp", "/manifest.webmanifest", "/sw.js"]) {
    const r = await fetch(cloud.base + path);
    assert.deepEqual([r.status, r.headers.get("x-content-type-options")], [200, null], path);
  }
  // A missing file is missing, and not a page without its headers.
  for (const path of ["/assets/gone.js", "/home/gone.webp", "/Assets/gone.js"]) assert.equal((await fetch(cloud.base + path)).status, 404, path);
});

test("plain http is sent on to https", { timeout: 60_000 }, async () => {
  const site = await startCloud(8797, undefined, {}, "site.example");
  try {
    for (const [path, init] of [["/app?x=1", {}], ["/api/account", {}], ["/api/login", { method: "POST", body: "{}" }]] as const) {
      const r = await fetch(site.base + path, { ...init, redirect: "manual" });
      assert.equal(r.status, 308, path);
      // Not the start of it: the local server puts its own address where it sees the site's.
      assert.ok(r.headers.get("location")!.endsWith(path));
    }
  } finally {
    await site.stop();
    remove(site.data);
  }
});

test("a flood of new accounts and PCs is held off for everybody together", async () => {
  const base = bare.base;
  const people = await Promise.all(Array.from({ length: 70 }, () => new Browser().ask("account/signup", { base, body: { name: "B", email: newEmail(), password: GOOD } })));
  const good = statuses(people)[200]!;
  assert.ok(good >= 55 && good <= 62, `${good}`);
  refused(people.find((r) => r.status !== 200)!, 429, "busy");
  const pcs = await Promise.all(Array.from({ length: 330 }, () => new Browser().ask("account/device/start", { base, body: { label: "PC" } })));
  const started = statuses(pcs)[200]!;
  assert.ok(started >= 299 && started <= 320, `${started}`);
});

test("a password link from an administrator", async () => {
  const admin = await theAdmin();
  const p = await person();
  const pc = await linkedPc(p);
  const { url, expiresAt } = (await admin.ask(`admin/accounts/${p.id}/reset-link`, { body: {} })).body;
  assert.ok(url.startsWith(`${cloud.base}/reset#token=`));
  assert.ok(Math.abs(expiresAt - Date.now() - 86_400_000) < 60_000);
  const token = tokenIn(url);
  refused(await new Browser().ask("account/reset", { body: { token, password: "short" } }), 400, "bad-password");
  refused(await p.ask("account/verify", { body: { token } }), 400, "bad-link");
  const all = await Promise.all([1, 2, 3].map(async (n) => {
    const b = new Browser();
    return { ...(await b.ask("account/reset", { body: { token, password: `new-password-${n}` } })), b };
  }));
  assert.deepEqual(statuses(all), { 200: 1, 400: 2 });
  const winner = all.find((r) => r.status === 200)!;
  assert.equal((await winner.b.account())!.id, p.id);
  // The administrator passed it on, so it says nothing about the address.
  assert.equal(winner.body.account.verified, false);
  assert.equal(await p.account(), null);
  refused(await new Browser().ask("comps", { headers: bearer(pc), body: compBody() }), 401, "account-needed");
  for (const bad of [token, "", undefined, "x"]) refused(await new Browser().ask("account/reset", { body: { token: bad, password: GOOD } }), 400, "bad-link");
});

/** Emails that were sent, newest last. The local server puts them in files. */
let mailLog = "";
function mails(to: string): string[] {
  const now = cloud.log();
  // Only the end of the log is kept, so remember what was seen.
  if (!mailLog.endsWith(now)) mailLog += now;
  const out = new Map<string, string>();
  for (const m of mailLog.matchAll(/To: (\S+)[\s\S]*?Text: (.+\.txt)/g)) if (m[1] === to) out.set(m[2]!, readFileSync(m[2]!.trim(), "utf8"));
  return [...out.values()];
}
async function mail(to: string, n = 1): Promise<string> {
  await until("an email", () => mails(to).length >= n);
  return /http\S+/.exec(mails(to)[n - 1]!)![0];
}

test("emails", async (t) => {
  await t.test("prove an address, but only to whoever signed up with it", async () => {
    const p = await person();
    const link = await mail(p.email);
    assert.ok(link.startsWith(`${cloud.base}/verify#token=`));
    assert.ok(!mails(p.email)[0]!.includes("Pat Person"));
    const token = tokenIn(link);
    // The owner of the address clicks on what a stranger caused: that must not help the stranger.
    refused(await new Browser().ask("account/verify", { body: { token } }), 401, "signed-out");
    refused(await (await person()).ask("account/verify", { body: { token } }), 401, "signed-out");
    assert.equal((await p.account())!.verified, false);
    refused(await new Browser().ask("account/reset", { body: { token, password: GOOD } }), 400, "bad-link");
    assert.equal((await p.ask("account/verify", { body: { token } })).body.account.verified, true);
    refused(await p.ask("account/verify", { body: { token } }), 400, "bad-link");
  });
  await t.test("bring back somebody who forgot the password", async () => {
    const p = await person();
    await mail(p.email);
    const nobody = newEmail();
    const [known, unknown] = [await p.ask("account/forgot", { body: { email: p.email } }), await p.ask("account/forgot", { body: { email: nobody } })];
    assert.deepEqual([known.status, known.body], [200, { ok: true }]);
    assert.deepEqual([unknown.status, unknown.body], [200, { ok: true }]);
    const token = tokenIn(await mail(p.email, 2));
    const b = new Browser();
    const { account } = (await b.ask("account/reset", { body: { token, password: "another-password" } })).body;
    assert.deepEqual([account.id, account.verified], [p.id, true]);
    assert.equal(await p.account(), null);
    assert.deepEqual(mails(nobody), []);
    // Three are enough for anybody, and it is the same for an address nobody has.
    for (const email of [p.email, nobody]) {
      const all = await Promise.all(Array.from({ length: 4 }, () => b.ask("account/forgot", { body: { email } })));
      assert.deepEqual(statuses(all), { 200: 2, 429: 2 });
    }
  });
});

/** Go to the pretend Google and come back. */
async function viaGoogle(b: Browser, claims: Record<string, unknown>, next?: string): Promise<string> {
  const start = await b.ask(`account/google/start${next === undefined ? "" : `?next=${encodeURIComponent(next)}`}`);
  const to = new URL(start.headers.get("location")!);
  google.challenge = to.searchParams.get("code_challenge")!;
  const now = Math.floor(Date.now() / 1000);
  google.claims = {
    iss: "https://accounts.google.com",
    aud: "client-1",
    exp: now + 3600,
    iat: now,
    nonce: to.searchParams.get("nonce"),
    email_verified: true,
    name: "Gail Google",
    ...claims,
  };
  const back = await b.ask(`account/google/callback?code=c0de&state=${to.searchParams.get("state")}`);
  assert.equal(back.status, 302);
  return back.headers.get("location")!;
}

test("signing in with Google", async (t) => {
  await t.test("asks for the right things and makes an account", async () => {
    const b = new Browser();
    const start = await b.ask("account/google/start?next=/new");
    const url = new URL(start.headers.get("location")!);
    const q = Object.fromEntries(url.searchParams);
    assert.equal(url.origin + url.pathname, `${FAKE}/auth`);
    assert.deepEqual([q.client_id, q.response_type, q.scope, q.code_challenge_method], ["client-1", "code", "openid email profile", "S256"]);
    assert.equal(q.redirect_uri, `${cloud.base}/api/account/google/callback`);
    assert.match(start.headers.get("set-cookie")!, /^tb-google=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600$/);

    const [sub, email] = [randomId(12), newEmail()];
    assert.equal(await viaGoogle(b, { sub, email: email.toUpperCase() }, "/new?x=1#y"), "/new?x=1#y");
    assert.deepEqual([google.asked.get("client_secret"), google.asked.get("code"), google.asked.get("redirect_uri")], ["secret-1", "c0de", q.redirect_uri]);
    assert.equal(b.jar.has("tb-google"), false);
    const account = (await b.account())!;
    assert.deepEqual([account.name, account.email, account.status, account.verified, account.hasPassword, account.hasGoogle], ["Gail Google", email, "pending", true, false, true]);
    // Google knows people by number: a new address is still the same person.
    const again = new Browser();
    assert.equal(await viaGoogle(again, { sub, email: newEmail() }), "/account");
    assert.equal((await again.account())!.id, account.id);
    // No password to guess, and one can be added without an old one.
    refused(await signIn(email, ""), 401, "wrong-login");
    refused(await signIn(email, "null"), 401, "wrong-login");
    assert.equal((await b.ask("account/password", { body: { password: GOOD } })).body.account.hasPassword, true);
    assert.equal(await again.account(), null);
    assert.equal((await signIn(email)).status, 200);
  });
  await t.test("takes over an account that never proved the address", async () => {
    // Somebody signs up with an address that is not theirs, gets in everywhere, and waits.
    const p = await person("approved");
    const pc = await linkedPc(p);
    const resetLink = (await (await theAdmin()).ask(`admin/accounts/${p.id}/reset-link`, { body: {} })).body.url;
    const waiting = (await new Browser().ask<DeviceStart>("account/device/start", { body: { label: "Later" } })).body;
    await p.ask("account/device/confirm", { body: { userCode: waiting.userCode, allow: true } });
    const b = new Browser();
    assert.equal(await viaGoogle(b, { sub: randomId(12), email: p.email }), "/account");
    const account = (await b.account())!;
    assert.deepEqual([account.id, account.verified, account.hasPassword, account.hasGoogle, account.status], [p.id, true, false, true, "approved"]);
    assert.equal(await p.account(), null);
    refused(await signIn(p.email), 401, "wrong-login");
    refused(await new Browser().ask("comps", { headers: bearer(pc), body: compBody() }), 401, "account-needed");
    refused(await new Browser().ask("account/reset", { body: { token: tokenIn(resetLink), password: GOOD } }), 400, "bad-link");
    assert.equal((await poll(waiting)).body.status, "expired");
    assert.deepEqual((await b.ask("account/devices")).body, []);
  });
  await t.test("joins an account that did prove it", async () => {
    const p = await person();
    await p.ask("account/verify", { body: { token: tokenIn(await mail(p.email)) } });
    const b = new Browser();
    await viaGoogle(b, { sub: randomId(12), email: p.email });
    const account = (await p.account())!;
    assert.deepEqual([account.id, account.hasPassword, account.hasGoogle], [(await b.account())!.id, true, true]);
    assert.equal((await signIn(p.email)).status, 200);
    // Another Google user who has the address now is another person.
    const later = new Browser();
    assert.equal(await viaGoogle(later, { sub: randomId(12), email: p.email }), "/account?error=google");
    assert.equal(await later.account(), null);
  });
  await t.test("believes nothing that is not exactly right", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    for (const wrong of [
      { aud: "client-2" },
      { aud: ["client-1", "client-2"] },
      { azp: "client-2" },
      { iss: "https://evil.example" },
      { iss: undefined },
      { exp: past },
      { exp: undefined },
      { exp: "9999999999" },
      { iat: past + 7200 },
      { nonce: "0".repeat(64) },
      { nonce: undefined },
      { email_verified: false },
      { email_verified: undefined },
      { email_verified: "true" },
      { email: undefined },
      { email: "nonsense" },
      { sub: "" },
      { sub: undefined },
      { sub: 5 },
    ]) {
      const b = new Browser();
      assert.equal(await viaGoogle(b, { sub: randomId(12), email: newEmail(), ...wrong }), "/account?error=google", JSON.stringify(wrong));
      assert.equal(await b.account(), null);
    }
    google.status = 400;
    assert.equal(await viaGoogle(new Browser(), { sub: randomId(12), email: newEmail() }), "/account?error=google");
    google.status = 200;
  });
  await t.test("only finishes in the browser that began", async () => {
    const [b, other] = [new Browser(), new Browser()];
    const state = async (x: Browser) => new URL((await x.ask("account/google/start")).headers.get("location")!).searchParams.get("state");
    const mine = await state(b);
    const theirs = await state(other);
    const back = async (x: Browser, query: string) => (await x.ask(`account/google/callback?${query}`)).headers.get("location");
    assert.equal(await back(new Browser(), `code=c&state=${mine}`), "/account?error=google");
    assert.equal(await back(b.copy(), `code=c&state=${theirs}`), "/account?error=google");
    assert.equal(await back(b.copy(), "code=c"), "/account?error=google");
    assert.equal(await back(b.copy(), `state=${mine}&error=access_denied`), "/account?error=google");
  });
  await t.test("never leads to another site", async () => {
    for (const next of ["//evil.example", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "/\t/evil.example", "/\n/evil.example", "/.//evil.example", "/a/..//evil.example", "/x\\..\\evil", "evil.example", " //evil.example", "/api/account/signout", "", `/${"x".repeat(600)}`]) {
      assert.equal(await viaGoogle(new Browser(), { sub: randomId(12), email: newEmail() }, next), "/account", JSON.stringify(next));
    }
  });
  await t.test("refuses somebody who is blocked", async () => {
    const [sub, email] = [randomId(12), newEmail()];
    const b = new Browser();
    await viaGoogle(b, { sub, email });
    await change((await b.account())!.id, { status: "blocked" });
    assert.equal(await b.account(), null);
    assert.equal(await viaGoogle(b, { sub, email }), "/account?error=blocked");
    assert.equal(await b.account(), null);
    // Nor does taking over an account undo a block.
    const p = await person();
    await change(p.id, { status: "blocked" });
    assert.equal(await viaGoogle(new Browser(), { sub: randomId(12), email: p.email }), "/account?error=blocked");
  });
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
const poll = (d: DeviceStart) => new Browser().ask("account/device/poll", { headers: { "content-type": "application/json" }, body: { deviceCode: d.deviceCode } });
/** The token of a PC that this person allowed. */
async function linkedPc(p: Browser): Promise<string> {
  const { body: d } = await new Browser().ask<DeviceStart>("account/device/start", { headers: { "content-type": "application/json" }, body: { label: "Scoring PC HUT" } });
  assert.equal((await p.ask("account/device/confirm", { body: { userCode: d.userCode, allow: true } })).status, 200);
  const { body } = await poll(d);
  assert.equal(body.status, "ready");
  return body.token;
}

test("linking a PC", async (t) => {
  const p = await person("approved");
  const start = async (label = "Scoring PC HUT") => (await new Browser().ask<DeviceStart>("account/device/start", { headers: { "content-type": "application/json" }, body: { label } })).body;
  await t.test("shows a code, waits, and hands the key over once", async () => {
    const d = await start();
    assert.match(d.userCode, /^[B-Z]{4}-[B-Z]{4}$/);
    assert.match(d.deviceCode, /^[0-9a-f]{64}$/);
    assert.equal(d.url, `${cloud.base}/link`);
    assert.ok(Math.abs(d.expiresAt - Date.now() - 600_000) < 30_000);
    assert.deepEqual((await poll(d)).body, { status: "waiting" });
    refused(await new Browser().ask(`account/device?code=${d.userCode}`), 401, "signed-out");
    const shown = (await p.ask(`account/device?code=${d.userCode.toLowerCase().replace("-", " ")}`)).body;
    assert.deepEqual([shown.label, Date.now() - shown.createdAt < 30_000], ["Scoring PC HUT", true]);
    refused(await new Browser().ask("account/device/confirm", { body: { userCode: d.userCode, allow: true } }), 401, "signed-out");
    refused(await p.ask("account/device/confirm", { body: { userCode: d.userCode } }), 400, "bad-answer");
    assert.deepEqual((await p.ask("account/device/confirm", { body: { userCode: d.userCode, allow: true } })).body, { ok: true });
    refused(await p.ask("account/device/confirm", { body: { userCode: d.userCode, allow: false } }), 404, "no-code");
    const both = await Promise.all([poll(d), poll(d)]);
    assert.deepEqual(both.map((r) => r.body.status).sort(), ["expired", "ready"]);
    const ready = both.find((r) => r.body.status === "ready")!.body;
    assert.match(ready.token, /^[0-9a-f]{64}$/);
    assert.deepEqual(ready.account, { name: "Pat Person", email: p.email, status: "approved" });
  });
  await t.test("can be refused", async () => {
    const d = await start();
    await p.ask("account/device/confirm", { body: { userCode: d.userCode, allow: false } });
    assert.deepEqual((await poll(d)).body, { status: "denied" });
    assert.deepEqual((await poll(d)).body, { status: "expired" });
    assert.deepEqual((await poll({ ...d, deviceCode: "f".repeat(64) })).body, { status: "expired" });
    assert.deepEqual((await poll({ ...d, deviceCode: d.userCode })).body, { status: "expired" });
  });
  await t.test("the key puts competitions online and does nothing else", async () => {
    const token = await linkedPc(p);
    const pc = new Browser();
    assert.equal((await pc.ask("account", { headers: bearer(token) })).body.account.id, p.id);
    assert.equal((await pc.ask("comps", { headers: bearer(token), body: compBody() })).status, 201);
    for (const path of ["account/comps", "account/devices", "admin/accounts"]) refused(await pc.ask(path, { headers: bearer(token) }), 401, "signed-out");
    const site = { ...bearer(token), origin: cloud.base };
    refused(await pc.ask("account/password", { headers: site, body: { password: "another-password" } }), 401, "signed-out");
    refused(await pc.ask("account/setup", { headers: site, body: { key: SETUP_KEY } }), 401, "signed-out");
    // A session cookie is no PC's key, and the other way around.
    refused(await pc.ask("comps", { headers: bearer(p.jar.get("tb")!), body: compBody() }), 401, "account-needed");
    pc.jar.set("tb", token);
    assert.equal(await pc.account(), null);
  });
  await t.test("PCs can be removed, but not somebody else's", async () => {
    const token = await linkedPc(p);
    const { id, label } = (await p.ask("account/devices")).body[0];
    assert.equal(label, "Scoring PC HUT");
    refused(await (await person()).ask(`account/devices/${id}/remove`, { body: {} }), 404, "no-device");
    assert.equal((await new Browser().ask("account", { headers: bearer(token) })).body.account.id, p.id);
    assert.deepEqual((await p.ask(`account/devices/${id}/remove`, { body: {} })).body, { ok: true });
    assert.equal((await new Browser().ask("account", { headers: bearer(token) })).body.account, null);
    // It can also sign itself out.
    const other = await linkedPc(p);
    const before = (await p.ask("account/devices")).body.length;
    assert.equal((await new Browser().ask("account/signout", { headers: bearer(other), body: {} })).status, 200);
    assert.equal((await p.ask("account/devices")).body.length, before - 1);
  });
});

test("the scoring PC", { timeout: 180_000 }, async (t) => {
  const admin = await theAdmin();
  const p = await person();
  const local = (path: string, body?: unknown) => call(hub.base, `/hub/${path}`, { headers: { "x-trophybase": "1" }, body });
  const link = async (who: Browser, allow = true) => {
    const { body } = await local("account/start", { url: `${cloud.base}/` });
    assert.equal((await who.ask("account/device/confirm", { body: { userCode: body.waiting.userCode, allow } })).status, 200);
    await until("an answer", async () => !(await local("account")).body.waiting);
    return (await local("account")).body;
  };
  const onHub = await newComp(hub.base);
  const { compId, code } = onHub.session;
  const upload = (owner?: string) => local("upload", { compId, url: cloud.base, owner: owner ?? onHub.session.me.id });

  await t.test("needs no account of its own", async () => {
    assert.equal((await call(hub.base, "/api/health")).body.accountNeeded, false);
    assert.deepEqual((await local("account")).body, { url: null, account: null, waiting: null, error: null });
    const r = await upload();
    assert.deepEqual([r.status, r.body.error], [401, "account-needed"]);
  });
  await t.test("only takes orders from this PC", async () => {
    for (const path of ["account", "account/start", "account/signout"]) assert.equal((await call(hub.base, `/hub/${path}`, { body: path === "account" ? undefined : {} })).status, 403);
  });
  await t.test("only links to a proper address, and says when nobody is there", async () => {
    for (const url of ["http://trophybase.org", "http://localhost.evil.example", "http://127.0.0.1.evil.example", "file:///etc/passwd", "trophybase.org", ""]) {
      assert.match((await local("account/start", { url })).body.message, /https:/, url);
    }
    const r = await local("account/start", { url: "http://127.0.0.1:9" });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /Cannot reach/);
    assert.equal((await local("account")).body.waiting, null);
  });
  await t.test("shows the code, and hears when it is refused or cancelled", async () => {
    const { body } = await local("account/start", { url: cloud.base });
    assert.equal(body.url, cloud.base);
    assert.equal(body.account, null);
    assert.equal(body.waiting.url, `${cloud.base}/link`);
    assert.ok(body.waiting.expiresAt > Date.now());
    assert.match((await p.ask(`account/device?code=${body.waiting.userCode}`)).body.label, /^[A-Za-z0-9 .-]{1,40}$/);
    assert.equal((await local("account/signout", {})).body.waiting, null);
    const after = await link(p, false);
    assert.equal(after.account, null);
    assert.match(after.error, /not allowed/);
  });
  await t.test("lets only an owner copy", async () => {
    const helper = await addMember(onHub, "adam", "admin");
    for (const owner of [helper.session.me.id, "nobody", ""]) {
      const r = await upload(owner);
      assert.equal(r.status, 400);
      assert.match(r.body.message, /Only an owner/);
    }
  });
  await t.test("cannot copy anything until the account is approved", async () => {
    const linked = await link(p);
    assert.deepEqual(linked, { url: cloud.base, account: { name: "Pat Person", email: p.email, status: "pending" }, waiting: null, error: null });
    const r = await upload();
    assert.deepEqual([r.status, r.body.error], [403, "not-approved"]);
    assert.match(r.body.message, /approve/);
    await change(p.id, { status: "approved" });
    assert.equal((await local("account")).body.account.status, "approved");
  });
  await t.test("remembers the account after a restart", async () => {
    await hub.stop();
    hub = await startHub(8798, hub.data);
    assert.equal((await local("account")).body.account.email, p.email);
  });
  await t.test("never shows its key to another server", async () => {
    const r = await local("upload", { compId, url: bare.base, owner: onHub.session.me.id });
    assert.deepEqual([r.status, r.body.error], [401, "account-needed"]);
    assert.equal((await local("account")).body.account.email, p.email);
  });
  await t.test("copies the competition, which then belongs to the account", async () => {
    assert.equal((await upload()).status, 200);
    const [comp] = (await p.ask<OnlineComp[]>("account/comps")).body;
    assert.deepEqual([comp!.id, comp!.code, comp!.name], [compId, code, "Test comp"]);
    await until("the first copy", async () => (await local("info")).body.comps[0].cloud.upToDate);
    const { body } = await p.ask<Session>(`account/comps/${compId}/open`, { body: {} });
    assert.equal(body.me.id, onHub.session.me.id);
    // Another account cannot claim it by copying it again, under this code or a new one.
    const thief = await person("approved");
    refused(await thief.ask("adopt", { body: { compId, code } }), 409, "already-here");
    const free = newCode();
    refused(await thief.ask("adopt", { body: { compId, code: free } }), 409, "already-here");
    assert.deepEqual((await thief.ask("account/comps")).body, []);
    assert.equal((await call(cloud.base, `/api/public/${free}`)).status, 404);
    assert.equal((await call(cloud.base, `/api/public/${code}`)).status, 200);
  });
  await t.test("a competition that is still empty has nobody to open it as", async () => {
    const id = randomId(16);
    assert.equal((await p.ask("adopt", { body: { compId: id, code: newCode(), name: "On its way" } })).status, 201);
    assert.equal((await p.ask<OnlineComp[]>("account/comps")).body.find((c) => c.id === id)!.name, "On its way");
    refused(await p.ask(`account/comps/${id}/open`, { body: {} }), 409, "no-owner");
  });
  await t.test("an upload that names no owner, or a wrong one, opens nothing", async () => {
    for (const as of [undefined, "judge"]) {
      const id = randomId(16);
      const { body: link } = await p.ask("adopt", { body: { compId: id, code: newCode(), ...(as ? { owner: as } : {}) } });
      const member = (key: string, role: string) => ({ hlc: `${Date.now()}-0000-${randomId(8)}`, entity: "member", key, data: { name: key, username: key, role, active: true, activities: [] }, parents: [], actor: "olive", device: "pc", at: Date.now() });
      const events = [member("olive", "owner"), member("judge", "judge")];
      assert.equal((await call(cloud.base, `/api/c/${id}/replicate`, { token: link.token, body: { cursor: "", events } })).body.acked.length, 2);
      refused(await p.ask(`account/comps/${id}/open`, { body: {} }), 409, "no-owner");
    }
  });
  await t.test("an administrator deletes the online copy, and the PC keeps everything", async () => {
    const owner = await Device.login(cloud.base, code, "olive", PASSWORD);
    const { body: template } = await owner.api("templates", { name: "Shared", docs: [{ entity: "activity", key: "a1", data: { name: "Frame" } }] });
    refused(await admin.ask(`admin/comps/${compId}/delete`, { body: { code: "WRONG" } }), 400, "wrong-code");
    refused(await admin.ask(`admin/comps/${compId}/delete`, { body: {} }), 400, "wrong-code");
    refused(await admin.ask("admin/comps/nothing/delete", { body: { code } }), 404, "no-comp");
    await owner.sync();
    assert.deepEqual((await admin.ask(`admin/comps/${compId}/delete`, { body: { code: code.toLowerCase() } })).body, { ok: true });
    for (const action of ["backup", "history?entity=team&key=t1", "replicate"]) assert.equal((await owner.api(action)).status, 404, action);
    assert.equal((await owner.api("sync", { cursor: "", events: [] })).status, 404);
    assert.equal((await call(cloud.base, "/api/login", { body: { code, username: "olive", password: PASSWORD } })).status, 404);
    assert.equal((await call(cloud.base, `/api/templates/${template.id}`)).status, 404);
    assert.equal((await p.ask<OnlineComp[]>("account/comps")).body.some((c) => c.id === compId), false);
    assert.equal((await admin.ask<AdminComp[]>("admin/comps")).body.some((c) => c.id === compId), false);
    assert.equal((await admin.ask<AdminLogEntry[]>("admin/log")).body[0]!.what, `deleted the competition Test comp (${code})`);
    refused(await admin.ask(`admin/comps/${compId}/delete`, { body: { code } }), 404, "no-comp");

    onHub.put("score", "a1/t1/c1", { v: 4 });
    await onHub.sync();
    await until("the PC to notice", async () => !!(await local("info")).body.comps[0].cloud.error);
    const again = await Device.login(hub.base, code, "olive", PASSWORD);
    await again.sync();
    assert.deepEqual(again.get("score", "a1/t1/c1"), { v: 4 });
    assert.equal(again.get("team", "t2").name, "Team two");
    // The code is free, for somebody else or for the same PC when it was a mistake.
    assert.equal((await upload()).status, 200);
    await until("the copy", async () => (await local("info")).body.comps[0].cloud.upToDate);
    await Device.login(cloud.base, code, "olive", PASSWORD);
  });
  await t.test("hears that it was signed out on the website", async () => {
    const [pc] = (await p.ask("account/devices")).body;
    await p.ask(`account/devices/${pc.id}/remove`, { body: {} });
    const r = await upload();
    assert.deepEqual([r.status, r.body.error], [401, "account-needed"]);
    const { body } = await local("account");
    assert.equal(body.account, null);
    assert.match(body.error, /signed out/);
    // Blocking does the same.
    await link(p);
    await change(p.id, { status: "blocked" });
    assert.equal((await local("account")).body.account, null);
    await change(p.id, { status: "approved" });
  });
  await t.test("signs out here and there", async () => {
    await p.ask("account/signin", { body: { email: p.email, password: GOOD } });
    await link(p);
    assert.equal((await p.ask("account/devices")).body.length, 1);
    assert.deepEqual((await local("account/signout", {})).body, { url: null, account: null, waiting: null, error: null });
    await until("the website to know", async () => (await p.ask("account/devices")).body.length === 0);
  });
  await t.test("goes on without the website", async () => {
    const q = await person();
    await link(q);
    await cloud.stop();
    const { body } = await local("account");
    assert.deepEqual([body.account.status, /Cannot reach/.test(body.error)], ["pending", true]);
    const r = await upload();
    assert.equal(r.status, 400);
    assert.match(r.body.message, /Cannot reach/);
    await onHub.sync();
  });
});
