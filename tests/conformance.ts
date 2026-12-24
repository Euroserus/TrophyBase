/**
 * One description of how a TrophyBase server behaves, run against the Cloudflare Worker and the PC
 * hub in turn (npm run test:cloud, npm run test:hub). BASE says where the server is.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Clock } from "../packages/core/src/index.ts";
import type { Session, SyncResponse, TbEvent } from "../packages/core/src/index.ts";
import { addMember, call, Device, newCode, newComp, organiser, PASSWORD } from "./client.ts";

const base = process.env.BASE!;

test("creating a competition", async (t) => {
  await t.test("signs the owner in with the template in place", async () => {
    const owner = await newComp(base);
    assert.equal(owner.session.me.role, "owner");
    assert.equal(owner.get("comp", "main").name, "Test comp");
    assert.equal(owner.get("activity", "a1").name, "Frame");
  });
  await t.test("refuses a code that is taken, whatever its case", async () => {
    const owner = await newComp(base);
    await assert.rejects(newComp(base, owner.session.code), /409/);
    const d = await Device.login(base, owner.session.code.toLowerCase(), "OLIVE", PASSWORD);
    assert.equal(d.session.compId, owner.session.compId);
  });
  await t.test("refuses bad input", async () => {
    const good = { name: "X", code: newCode(), owner: { name: "O", username: "oo", password: PASSWORD }, docs: [] };
    for (const change of [
      { name: " " },
      { code: "a" },
      { owner: { ...good.owner, password: "short" } },
      { owner: { ...good.owner, username: "Has Space" } },
      { docs: [{ entity: "member", key: "x", data: {} }] },
      { docs: null },
    ]) {
      assert.equal((await call(base, "/api/comps", { headers: { ...(await organiser(base)), "x-trophybase": "1" }, body: { ...good, ...change } })).status, 400, JSON.stringify(change));
    }
  });
});

test("pages cannot be framed or fed with foreign scripts", async () => {
  for (const path of ["/", "/app", "/ADMIN", "/c/x/score"]) {
    const { status, headers } = await fetch(base + path);
    assert.equal(status, 200);
    assert.match(headers.get("content-type")!, /^text\/html/);
    const policy = headers.get("content-security-policy") ?? "";
    for (const rule of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", `connect-src 'self' ${base.replace("http", "ws")}`]) {
      assert.ok(policy.split("; ").includes(rule), `${path}: ${rule}`);
    }
    assert.equal(headers.get("x-frame-options"), "DENY");
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.equal(headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  }
});

test("another website cannot create competitions on the scoring PC", { skip: process.env.KIND === "hub" ? false : "the website asks for an account" }, async () => {
  const body = { name: "X", code: newCode(), owner: { name: "O", username: "oo", password: PASSWORD }, docs: [] };
  // What a form or a simple request from another page can send.
  assert.equal((await call(base, "/api/comps", { headers: { origin: "https://evil.example" }, body })).status, 403);
  assert.equal((await call(base, "/api/comps", { headers: { "x-trophybase": "1" }, body })).status, 201);
});

test("signing in", async (t) => {
  const owner = await newComp(base);
  const { code } = owner.session;
  await t.test("rejects wrong passwords, names and codes", async () => {
    const attempt = async (body: object) => (await call(base, "/api/login", { body: { code, username: "olive", password: PASSWORD, ...body } })).status;
    assert.equal(await attempt({ password: "wrong-one" }), 401);
    assert.equal(await attempt({ username: "nobody" }), 401);
    assert.equal(await attempt({ code: "NOPE99" }), 404);
    assert.equal(await attempt({}), 200);
  });
  await t.test("slows down guessing, even with the right password", async () => {
    await addMember(owner, "guessme", "judge", ["*"]);
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await call(base, "/api/login", { body: { code, username: "guessme", password: `guess-${i}` } })).status;
    assert.equal(last, 429);
    assert.equal((await call(base, "/api/login", { body: { code, username: "guessme", password: PASSWORD } })).status, 429);
  });
  await t.test("requests without a valid token get nothing", async () => {
    for (const action of ["history", "quarantine", "backup", "recent"]) {
      const r = await call(base, `/api/c/${owner.session.compId}/${action}`, { token: "f".repeat(64) });
      assert.equal(r.status, 401, action);
      assert.equal((await call(base, `/api/c/${owner.session.compId}/${action}`)).status, 401);
    }
  });
  await t.test("a QR badge signs in until a new one is made", async () => {
    const { body: first } = await owner.api("members", { name: "B", username: "badger", role: "judge", activities: ["*"], active: true, badge: true });
    const scan = (secret: string) => call(base, "/api/login", { body: { code, memberId: first.id, secret } });
    assert.equal((await scan(first.badgeSecret)).status, 200);
    assert.equal((await scan("0".repeat(32))).status, 401);
    const { body: second } = await owner.api("members", { id: first.id, name: "B", username: "badger", role: "judge", activities: ["*"], active: true, badge: true });
    assert.equal((await scan(first.badgeSecret)).status, 401);
    assert.equal((await scan(second.badgeSecret)).status, 200);
  });
  await t.test("signing out ends the session", async () => {
    const d = await Device.login(base, code, "olive", PASSWORD);
    assert.equal((await d.api("logout", {})).status, 200);
    assert.equal((await d.api("sync", { cursor: "", events: [] })).status, 401);
  });
});

test("who may change what", async (t) => {
  const owner = await newComp(base);
  const admin = await addMember(owner, "adam", "admin");
  const scorer = await addMember(owner, "sue", "scorer");
  const judge = await addMember(owner, "jen", "judge", ["a1"]);
  const viewer = await addMember(owner, "vic", "viewer");

  /** null when the server took it, otherwise the reason it gave. */
  const attempt = async (d: Device, entity: any, key: string, data: unknown, actor?: string) => {
    await d.sync();
    const e = d.put(entity, key, data, { actor });
    const r = await d.sync();
    return r.rejected.find((x) => x.hlc === e.hlc)?.reason ?? null;
  };
  const mark = { v: 3 };

  const cases: [string, Device, any, string, unknown, string | null][] = [
    ["owner renames the competition", owner, "comp", "main", { name: "New name" }, null],
    ["admin adds a team", admin, "team", "t9", { number: "9", name: "Nine", status: "active" }, null],
    ["scorer cannot add a team", scorer, "team", "t8", {}, "not-allowed"],
    ["judge cannot edit an activity", judge, "activity", "a1", {}, "not-allowed"],
    ["judge marks an assigned activity", judge, "score", "a1/t1/c1", mark, null],
    ["judge cannot mark another activity", judge, "score", "a2/t1/c1", mark, "not-assigned"],
    ["judge cannot mark as somebody else on a panel", judge, "score", "a1/t1/c1/somebody", mark, "not-yours"],
    ["judge hands in a sheet", judge, "sheet", "a1/t1", { status: "done" }, null],
    ["judge cannot verify a sheet", judge, "sheet", "a1/t2", { status: "verified" }, "not-allowed"],
    ["judge records a match", judge, "match", "a1/m1", { stage: "pool", order: 1 }, null],
    ["judge cannot give competition penalties", judge, "penalty", "p1", { teamId: "t1", points: 1, reason: "" }, "not-allowed"],
    ["scorer marks anything", scorer, "score", "a2/t1/c1", mark, null],
    ["scorer gives penalties", scorer, "penalty", "p1", { teamId: "t1", points: 1, reason: "" }, null],
    ["scorer cannot mark an activity that does not exist", scorer, "score", "zz/t1/c1", mark, "unknown-activity"],
    ["scorer cannot publish results", scorer, "published", "results", {}, "not-allowed"],
    ["viewer cannot mark", viewer, "score", "a1/t1/c1", mark, "not-allowed"],
    ["nobody makes members through sync", owner, "member", "x", { role: "owner" }, "use-members-api"],
    ["nobody writes passwords through sync", owner, "cred", "x", {}, "use-members-api"],
    ["nobody forges a sign-in through sync", owner, "session", "x", { member: "x" }, "use-members-api"],
    ["unknown kinds are refused", owner, "surprise", "x", {}, "bad-entity"],
    ["keys must fit their kind", owner, "score", "a1/t1", mark, "bad-key"],
    ["keys cannot escape", owner, "team", "../t1", {}, "bad-key"],
    ["there is only one settings document", owner, "comp", "other", {}, "bad-key"],
  ];
  for (const [name, d, entity, key, data, expected] of cases) {
    await t.test(name, async () => assert.equal(await attempt(d, entity, key, data), expected));
  }

  await t.test("a judge cannot sign a mark with another name, a scorer delivering a file can", async () => {
    assert.equal(await attempt(judge, "score", "a1/t2/c1", mark, scorer.session.me.id), "not-yours");
    assert.equal(await attempt(scorer, "score", "a1/t2/c1", mark, judge.session.me.id), null);
    const { body } = await admin.api("history?entity=score&key=a1/t2/c1");
    assert.equal(body[0].actor, judge.session.me.id);
    assert.equal(body[0].via, scorer.session.me.id);
  });
  await t.test("verified sheets are closed to judges, open to scorers", async () => {
    assert.equal(await attempt(scorer, "sheet", "a1/t1", { status: "verified" }), null);
    assert.equal(await attempt(judge, "score", "a1/t1/c1", { v: 5 }), "verified");
    assert.equal(await attempt(scorer, "score", "a1/t1/c1", { v: 4 }), null);
  });
  await t.test("locked activities are closed to scorers, open to admins", async () => {
    await owner.sync();
    owner.put("activity", "a1", { ...owner.get("activity", "a1"), status: "locked" });
    await owner.sync();
    assert.equal(await attempt(scorer, "score", "a1/t2/c2", mark), "locked");
    assert.equal(await attempt(judge, "score", "a1/t2/c2", mark), "locked");
    assert.equal(await attempt(admin, "score", "a1/t2/c2", mark), null);
  });
  await t.test("freezing stops everyone below admin", async () => {
    await owner.sync();
    owner.put("comp", "main", { ...owner.get("comp", "main"), frozen: true });
    await owner.sync();
    assert.equal(await attempt(scorer, "score", "a2/t2/c2", mark), "frozen");
    assert.equal(await attempt(scorer, "penalty", "p2", { teamId: "t1", points: 1, reason: "" }), "frozen");
    assert.equal(await attempt(admin, "score", "a2/t2/c2", mark), null);
  });
  await t.test("refused marks wait for an admin instead of vanishing", async () => {
    const { body: held } = await admin.api<any[]>("quarantine");
    const late = held.find((q) => q.reason === "frozen" && q.event.entity === "score");
    assert.ok(late);
    assert.equal((await scorer.api("quarantine")).status, 403);
    assert.equal((await admin.api("quarantine", { hlc: late.event.hlc, accept: true })).status, 200);
    assert.equal((await admin.api("quarantine", { hlc: late.event.hlc, accept: true })).status, 404);
    const { body } = await admin.api<any[]>("history?entity=score&key=a2/t2/c2");
    assert.ok(body.some((e) => e.hlc === late.event.hlc && e.via === admin.session.me.id));
  });
  await t.test("history, backups and passwords stay with the right people", async () => {
    assert.equal((await judge.api("history?entity=score&key=a1/t1/c1")).status, 403);
    assert.equal((await scorer.api("history?entity=member&key=x")).status, 403);
    assert.equal((await owner.api("history?entity=cred&key=" + owner.session.me.id)).status, 403);
    assert.equal((await scorer.api("backup")).status, 403);
    const entities = async (d: Device) => new Set((await d.api("backup")).body.events.map((e: TbEvent) => e.entity));
    assert.equal((await entities(admin)).has("cred"), false);
    assert.equal((await entities(admin)).has("session"), false);
    assert.equal((await owner.api("history?entity=session&key=x")).status, 403);
    assert.equal((await entities(owner)).has("cred"), true);
    assert.equal((await admin.api("hubs", {})).status, 403);
  });
});

test("department heads", async (t) => {
  const owner = await newComp(base);
  const admin = await addMember(owner, "adam", "admin");
  const head = await addMember(admin, "hal", "head", ["s:s1"]);
  const judge = await addMember(owner, "jen", "judge", ["a1"]);
  const both = await addMember(owner, "bea", "judge", ["a2", "a3"]);
  const away = await addMember(owner, "tom", "judge", ["a3"]);
  const person = (d: Device, change: object = {}) => ({ ...d.session.me, ...change });
  const status = async (d: Device, r: object) => (await d.api("members", r)).status;
  const attempt = async (d: Device, entity: any, key: string, data: unknown, actor?: string) => {
    await d.sync();
    const e = d.put(entity, key, data, { actor });
    return (await d.sync()).rejected.find((x) => x.hlc === e.hlc)?.reason ?? null;
  };

  await t.test("look after every mark in their department, and none outside it", async () => {
    assert.equal(await attempt(judge, "score", "a1/t1/c1", { v: 1 }), null);
    assert.equal(await attempt(away, "score", "a3/t1/c1", { v: 2 }), null);
    assert.equal(await attempt(head, "score", "a1/t1/c1", { v: 3 }), null);
    assert.equal(await attempt(head, "score", "a2/t1/c1/other", { v: 3 }), null);
    assert.equal(await attempt(head, "score", "a1/t2/c1", { v: 3 }, judge.session.me.id), null);
    assert.equal(await attempt(head, "sheet", "a1/t1", { status: "verified" }), null);
    assert.equal(await attempt(judge, "score", "a1/t1/c1", { v: 5 }), "verified");
    assert.equal(await attempt(head, "score", "a1/t1/c1", { v: 4 }), null);
    assert.equal(await attempt(head, "match", "a2/m1", { stage: "pool", order: 1 }), null);
    assert.equal(await attempt(head, "score", "a3/t1/c1", { v: 5 }), "not-assigned");
    assert.equal(await attempt(head, "score", "zz/t1/c1", { v: 5 }), "unknown-activity");
    assert.equal(await attempt(head, "penalty", "p1", { teamId: "t1", points: 1, reason: "" }), "not-allowed");
    for (const entity of ["activity", "team", "section", "trophy"]) assert.equal(await attempt(head, entity, "a1", {}), "not-allowed");
  });
  await t.test("see only what belongs to it", async () => {
    await owner.sync();
    owner.put("penalty", "p1", { teamId: "t1", points: 1, reason: "Noise" });
    await owner.sync();
    head.cursor = "";
    await head.sync();
    assert.deepEqual(head.get("score", "a1/t1/c1"), { v: 4 });
    assert.equal(head.get("score", "a3/t1/c1"), null);
    assert.equal(head.get("penalty", "p1"), null);
    const { body: recent } = await head.api<TbEvent[]>("recent");
    assert.ok(recent.length && recent.every((e) => /^a[12]\//.test(e.key)));
    assert.ok((await admin.api<TbEvent[]>("recent")).body.some((e) => e.key.startsWith("a3/")));
    assert.equal((await head.api("history?entity=score&key=a1/t1/c1")).status, 200);
    assert.equal((await head.api("history?entity=score&key=a3/t1/c1")).status, 403);
    assert.equal((await head.api(`history?entity=member&key=${judge.session.me.id}`)).status, 403);
    for (const action of ["quarantine", "backup"]) assert.equal((await head.api(action)).status, 403, action);
    assert.equal((await head.api("hubs", {})).status, 403);
  });
  await t.test("add, change and remove their own judges", async () => {
    const fay = await addMember(head, "fay", "judge", ["a1", "s:s1"]);
    assert.equal(await status(head, person(fay, { name: "Fay", activities: ["a2"], password: "another-one", badge: true })), 200);
    assert.equal(await status(head, person(fay, { active: false })), 200);
    await assert.rejects(fay.sync(), /401/);
    assert.equal(await status(head, person(judge, { activities: [] })), 200);
    assert.equal(await status(head, person(judge, { activities: ["a1"] })), 200);
  });
  await t.test("cannot reach further through them", async () => {
    for (const activities of [["*"], ["a3"], ["a1", "a3"], ["s:other"]]) {
      assert.equal(await status(head, { name: "X", username: "xx", role: "judge", activities, active: true }), 403, activities.join());
      assert.equal(await status(head, person(judge, { activities })), 403, activities.join());
    }
    for (const role of ["owner", "admin", "scorer", "head", "viewer"]) {
      assert.equal(await status(head, { name: "X", username: "xx", role, activities: ["a1"], active: true }), 403, role);
      assert.equal(await status(head, person(judge, { role })), 403, role);
    }
    for (const d of [owner, admin, head]) assert.equal(await status(head, person(d, { role: "judge", activities: ["a1"] })), 403);
  });
  await t.test("share a judge with another department without taking them over", async () => {
    assert.equal(await status(head, person(both, { activities: ["a3", "a1"] })), 200);
    assert.equal(await status(head, person(both, { activities: ["a1"] })), 403);
    for (const change of [{ password: "another-one" }, { badge: true }, { active: false }, { name: "Z" }, { username: "zed" }]) {
      assert.equal(await status(head, person(both, { activities: ["a1", "a3"], ...change })), 403, JSON.stringify(change));
      assert.equal(await status(head, person(away, change)), 403, JSON.stringify(change));
    }
  });
  await t.test("stop at a lock and a freeze like everybody below admin", async () => {
    await owner.sync();
    owner.put("activity", "a2", { ...owner.get("activity", "a2"), status: "locked" });
    await owner.sync();
    assert.equal(await attempt(head, "score", "a2/t2/c1", { v: 1 }), "locked");
    owner.put("comp", "main", { ...owner.get("comp", "main"), frozen: true });
    await owner.sync();
    assert.equal(await attempt(head, "score", "a1/t2/c1", { v: 1 }), "frozen");
  });
});

test("managing people", async (t) => {
  const owner = await newComp(base);
  const admin = await addMember(owner, "adam", "admin");
  const person = { name: "P", username: "pat", role: "judge", activities: ["a1"], active: true, password: PASSWORD };
  await t.test("admins add judges but not admins", async () => {
    assert.equal((await admin.api("members", person)).status, 200);
    assert.equal((await admin.api("members", { ...person, username: "pat2", role: "admin" })).status, 403);
    assert.equal((await admin.api("members", { ...person, id: owner.session.me.id, username: "olive" })).status, 403);
  });
  await t.test("usernames are unique", async () => {
    assert.equal((await admin.api("members", { ...person, username: "PAT" })).status, 409);
  });
  await t.test("there is always an owner", async () => {
    const me = { id: owner.session.me.id, name: "Olive", username: "olive", active: true };
    assert.equal((await owner.api("members", { ...me, role: "admin" })).status, 409);
    assert.equal((await owner.api("members", { ...me, role: "owner", active: false })).status, 409);
  });
  await t.test("judges cannot manage anybody", async () => {
    const judge = await Device.login(base, owner.session.code, "pat", PASSWORD);
    assert.equal((await judge.api("members", { ...person, username: "x1" })).status, 403);
  });
  await t.test("removing somebody signs them out at once", async () => {
    const d = await addMember(owner, "temp", "scorer");
    const r = await owner.api("members", { id: d.session.me.id, name: "T", username: "temp", role: "scorer", active: false });
    assert.equal(r.status, 200);
    await assert.rejects(d.sync(), /401/);
    await assert.rejects(Device.login(base, owner.session.code, "temp", PASSWORD), /401/);
  });
  await t.test("people change their own password", async () => {
    const d = await addMember(owner, "changer", "scorer");
    assert.equal((await d.api("password", { password: "tiny" })).status, 400);
    assert.equal((await d.api("password", { password: "a-new-password" })).status, 200);
    await assert.rejects(Device.login(base, owner.session.code, "changer", PASSWORD), /401/);
    await Device.login(base, owner.session.code, "changer", "a-new-password");
  });
});

test("what judges can see", async (t) => {
  const owner = await newComp(base);
  const judge = await addMember(owner, "jen", "judge", ["s:s1"]);
  owner.put("score", "a1/t1/c1", { v: 1 });
  owner.put("score", "a3/t1/c1", { v: 2 });
  owner.put("sheet", "a3/t1", { status: "done" });
  owner.put("penalty", "p1", { teamId: "t1", points: 5, reason: "Noise" });
  await owner.sync();

  await t.test("only their own activities, with sections expanded", async () => {
    await judge.sync();
    assert.deepEqual(judge.get("score", "a1/t1/c1"), { v: 1 });
    assert.equal(judge.get("score", "a3/t1/c1"), null);
    assert.equal(judge.get("sheet", "a3/t1"), null);
    assert.equal(judge.get("penalty", "p1"), null);
    assert.equal([...judge.docs.values()].some((d) => d.entity === "cred" || d.entity === "session"), false);
  });
  await t.test("a new assignment brings the marks that go with it", async () => {
    const { id } = judge.session.me;
    await owner.api("members", { id, name: "jen", username: "jen", role: "judge", activities: ["a3"], active: true });
    const r = await judge.sync();
    assert.deepEqual(r.me.activities, ["a3"]);
    assert.deepEqual(judge.get("score", "a3/t1/c1"), { v: 2 });
    assert.equal(judge.get("score", "a1/t1/c1"), null);
  });
  await t.test("everything, when the organisers allow it", async () => {
    owner.put("comp", "main", { ...owner.get("comp", "main"), judgesSeeResults: true });
    await owner.sync();
    await judge.sync();
    assert.deepEqual(judge.get("score", "a1/t1/c1"), { v: 1 });
    assert.ok(judge.get("penalty", "p1"));
  });
});

test("working offline", async (t) => {
  const owner = await newComp(base);
  const ann = await addMember(owner, "ann", "judge", ["*"]);
  const bob = await addMember(owner, "bob", "judge", ["*"]);

  await t.test("sending the same marks twice changes nothing", async () => {
    const e = ann.put("score", "a1/t1/c1", { v: 3 });
    await ann.sync();
    const again = await ann.api<SyncResponse>("sync", { cursor: ann.cursor, events: [e, e] });
    assert.deepEqual(again.body.acked, [e.hlc, e.hlc]);
    assert.deepEqual(again.body.docs, []);
    assert.equal((await owner.api("history?entity=score&key=a1/t1/c1")).body.length, 1);
  });
  await t.test("two judges who disagree offline make a conflict that a scorer settles", async () => {
    await Promise.all([ann.sync(), bob.sync()]);
    ann.put("score", "a2/t1/c1", { v: 2 });
    bob.put("score", "a2/t1/c1", { v: 5 });
    await ann.sync();
    await bob.sync();
    await owner.sync();
    const clash = owner.docs.get("score:a2/t1/c1")!;
    assert.deepEqual(new Set([(clash.data as any).v, (clash.alts![0]!.data as any).v]), new Set([2, 5]));
    owner.put("score", "a2/t1/c1", { v: 5 }, { resolve: true });
    await owner.sync();
    await ann.sync();
    assert.deepEqual(ann.get("score", "a2/t1/c1"), { v: 5 });
    assert.equal(ann.docs.get("score:a2/t1/c1")!.alts, undefined);
  });
  await t.test("two judges who agree offline do not", async () => {
    ann.put("score", "a2/t2/c1", { v: 4 });
    bob.put("score", "a2/t2/c1", { v: 4 });
    await ann.sync();
    await bob.sync();
    await owner.sync();
    assert.equal(owner.docs.get("score:a2/t2/c1")!.alts, undefined);
  });
  await t.test("marks captured before a correction do not overwrite it", async () => {
    ann.put("score", "a3/t1/c1", { v: 1 });
    await ann.sync();
    await owner.sync();
    const stale = new Clock("slowphone1", () => Date.now() - 3_600_000);
    owner.put("score", "a3/t1/c1", { v: 2 });
    await owner.sync();
    const e = { hlc: stale.next(), entity: "score", key: "a3/t1/c1", data: { v: 9 }, parents: [], actor: bob.session.me.id, device: "", at: 0 };
    await bob.api("sync", { cursor: "", events: [e] });
    await owner.sync();
    assert.deepEqual(owner.get("score", "a3/t1/c1"), { v: 2 });
    assert.equal(owner.docs.get("score:a3/t1/c1")!.alts!.length, 1);
  });
  await t.test("nonsense is refused without spoiling the rest of the batch", async () => {
    const good = ann.put("score", "a3/t2/c1", { v: 1 });
    ann.outbox = [];
    const bad = [{ ...good, hlc: "tomorrow" }, { ...good, hlc: good.hlc.replace("-0", "-1"), parents: ["9999999999999-0000-zzzzzz"] }, { hlc: 5 }];
    const { status, body } = await ann.api<SyncResponse>("sync", { cursor: "", events: [...bad, good] });
    assert.equal(status, 200);
    assert.deepEqual(body.acked, [good.hlc]);
    assert.equal(body.rejected.length, 3);
    assert.equal((await ann.api("sync", { cursor: "", events: Array(201).fill(good) })).status, 400);
  });
  await t.test("a long log arrives in pages", async () => {
    for (let i = 0; i < 1300; i++) owner.put("team", `bulk${i}`, { number: String(i), name: `Bulk ${i}`, status: "active" });
    await owner.sync();
    const fresh = await Device.login(base, owner.session.code, "olive", PASSWORD);
    await fresh.sync();
    assert.equal(fresh.docs.size, owner.docs.size);
  });
  await t.test("a server that lost its data asks for everything again", async () => {
    const r = await ann.api<SyncResponse>("sync", { cursor: `${ann.cursor.split(".")[0]}.x.99999999`, events: [] });
    assert.equal(r.body.resend, true);
    assert.equal(r.body.reset, true);
    assert.equal((await ann.api<SyncResponse>("sync", { cursor: "otherdb.x.1", events: [] })).body.resend, true);
  });
});

test("phones are told when something changes", async () => {
  const owner = await newComp(base);
  const url = `${base.replace("http", "ws")}/api/c/${owner.session.compId}/ws`;
  const ws = new WebSocket(url, ["trophybase", owner.session.token]);
  await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = fail)));
  const poke = new Promise((ok) => (ws.onmessage = (m) => ok(m.data)));
  owner.put("score", "a1/t1/c1", { v: 1 });
  await owner.sync();
  assert.equal(await poke, "poke");
  ws.close();
  const refused = new WebSocket(url, ["trophybase", "f".repeat(64)]);
  await new Promise((ok, fail) => ((refused.onerror = ok), (refused.onopen = fail)));
});

test("another trusted copy", async (t) => {
  const owner = await newComp(base);
  const { body: link } = await owner.api("hubs", { label: "PC" });
  const path = `/api/c/${owner.session.compId}`;
  await t.test("receives the whole history, sign-ins included", async () => {
    const { body } = await call(base, `${path}/replicate`, { token: link.token, body: { cursor: "", events: [] } });
    const kinds = new Set(body.events.map((e: TbEvent) => e.entity));
    assert.ok(kinds.has("cred") && kinds.has("member") && kinds.has("activity"));
    assert.equal(body.more, false);
    const { body: next } = await call(base, `${path}/replicate`, { token: link.token, body: { cursor: body.cursor, events: [] } });
    assert.deepEqual(next.events, []);
  });
  await t.test("its key opens nothing else", async () => {
    assert.equal((await call(base, `${path}/backup`, { token: link.token })).status, 403);
    assert.equal((await call(base, `${path}/sync`, { token: link.token, body: { cursor: "", events: [] } })).status, 403);
    assert.equal((await owner.api("replicate", { cursor: "", events: [] })).status, 404);
  });
});

test("published results are public, everything else is not", async () => {
  const owner = await newComp(base);
  const page = () => call(base, `/api/public/${owner.session.code}`);
  assert.deepEqual((await page()).body, { name: "Test comp", results: null });
  owner.put("published", "results", { at: 1, comp: {}, trophies: [] });
  await owner.sync();
  assert.equal((await page()).body.results.at, 1);
  assert.equal((await call(base, "/api/public/NOSUCH")).status, 404);
  assert.equal((await call<Session>(base, "/api/nothing")).status, 404);
});

test("the public template gallery", { skip: process.env.KIND === "hub" ? "templates are published from the cloud" : false }, async () => {
  const owner = await newComp(base);
  const judge = await addMember(owner, "jen", "judge", ["*"]);
  const template = {
    name: "Shared",
    summary: "For testing",
    docs: [
      { entity: "activity", key: "a1", data: { name: "Frame" } },
      { entity: "team", key: "t1", data: { name: "Private" } },
      { entity: "score", key: "a1/t1/c1", data: { v: 1 } },
      { entity: "member", key: "m", data: { name: "Private" } },
    ],
  };
  assert.equal((await judge.api("templates", template)).status, 403);
  const { status, body } = await owner.api("templates", template);
  assert.equal(status, 201);
  assert.ok((await call<any[]>(base, "/api/templates")).body.some((t) => t.id === body.id));
  const shared = (await call(base, `/api/templates/${body.id}`)).body;
  assert.deepEqual(shared.docs.map((d: any) => d.entity), ["activity"]);
  const withdraw = (d: Device) => call(base, `/api/c/${d.session.compId}/templates/${body.id}`, { token: d.session.token, method: "DELETE" });
  await withdraw(await newComp(base)); // somebody else's competition
  assert.equal((await call(base, `/api/templates/${body.id}`)).status, 200);
  await withdraw(owner);
  assert.equal((await call(base, `/api/templates/${body.id}`)).status, 404);
});
