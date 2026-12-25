/** The bad days: lost internet, a crashed PC, a wiped server. Every acknowledged mark must survive. */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { canonical } from "../packages/core/src/index.ts";
import { addMember, call, Device, newAdmin, newComp, PASSWORD, SETUP_KEY, until } from "./client.ts";
import { remove, startCloud, startHub, tempDir } from "./servers.mjs";

const LOCAL = { "x-trophybase": "1" };
type Server = Awaited<ReturnType<typeof startHub>>;
let cloud: Server;
let hub: Server;
const dirs: string[] = [];

before(async () => {
  cloud = await startCloud(8797, undefined, { SETUP_KEY });
  hub = await startHub(8796);
  dirs.push(cloud.data, hub.data);
});
after(async () => {
  await cloud.stop();
  await hub.stop();
  dirs.forEach(remove);
});

const local = (path: string, body?: unknown) => call(hub.base, `/hub/${path}`, { headers: LOCAL, body });
const status = async (id: string) => (await local("info")).body.comps.find((c: any) => c.id === id).cloud;

/** Link this PC to an approved account on the website, as an organiser does in the browser. */
async function linkAccount(): Promise<void> {
  const admin = await newAdmin(cloud.base);
  const { body } = await local("account/start", { url: cloud.base });
  const answer = { userCode: body.waiting.userCode, allow: true };
  assert.equal((await call(cloud.base, "/api/account/device/confirm", { headers: admin, body: answer })).status, 200);
  await until("the PC to be linked", async () => (await local("account")).body.account?.status === "approved");
}

/** Every document a device can see, ready to compare. */
async function picture(d: Device): Promise<string> {
  d.cursor = "";
  d.docs.clear();
  await d.sync();
  return [...d.docs.values()].map(canonical).sort().join("\n");
}
const agree = (a: Device, b: Device) => until("both copies to agree", async () => (await picture(a)) === (await picture(b)));

test("a competition weekend where everything goes wrong", { timeout: 300_000 }, async (t) => {
  const onHub = await newComp(hub.base);
  const { compId, code } = onHub.session;
  await addMember(onHub, "jen", "judge", ["*"]);
  let onCloud!: Device;
  let phone!: Device;

  await t.test("copying to the cloud needs an account", async () => {
    assert.equal((await local("upload", { compId, url: cloud.base, owner: onHub.session.me.id })).status, 401);
    await linkAccount();
    assert.equal((await local("upload", { compId, url: cloud.base, owner: onHub.session.me.id })).status, 200);
    await until("the first copy", async () => (await status(compId)).upToDate);
    // Accounts made on the PC work in the cloud.
    onCloud = await Device.login(cloud.base, code, "olive", PASSWORD);
    phone = await Device.login(cloud.base, code, "jen", PASSWORD);
    await phone.sync();
    await agree(onHub, onCloud);
  });

  await t.test("a phone signed in to the cloud can hand its marks straight to the PC", async () => {
    await until("the PC to hear of the sign-in", async () => (await call(hub.base, `/api/c/${compId}/sync`, { token: phone.session.token, body: { cursor: "", events: [] } })).status === 200);
    const e = phone.put("score", "a3/t1/c1", { v: 5 });
    const r = await call(hub.base, `/api/c/${compId}/sync`, { token: phone.session.token, body: { cursor: "", events: [e] } });
    assert.deepEqual(r.body.acked, [e.hlc]);
    // Sending the same mark to the cloud later is harmless.
    await phone.sync();
    await agree(onHub, onCloud);
  });

  await t.test("marks flow both ways", async () => {
    onHub.put("score", "a1/t1/c1", { v: 1 });
    await onHub.sync();
    phone.put("score", "a1/t1/c2", { v: 2 });
    await phone.sync();
    await agree(onHub, onCloud);
    assert.deepEqual(onHub.get("score", "a1/t1/c2"), { v: 2 });
    assert.deepEqual(onCloud.get("score", "a1/t1/c1"), { v: 1 });
  });

  await t.test("the internet drops: both sides carry on and catch up later", async () => {
    await cloud.stop();
    onHub.put("score", "a2/t1/c1", { v: 3 });
    await onHub.sync();
    phone.put("score", "a2/t1/c2", { v: 4 });
    await assert.rejects(phone.sync());
    await until("the PC to notice", async () => !!(await status(compId)).error);
    assert.equal(phone.outbox.length, 1);
    cloud = await startCloud(8797, cloud.data, { SETUP_KEY });
    await phone.sync();
    await agree(onHub, onCloud);
    assert.deepEqual(onHub.get("score", "a2/t1/c2"), { v: 4 });
  });

  await t.test("the PC is killed in the middle of scoring: every acknowledged mark is still there", async () => {
    const judges = await Promise.all([0, 1, 2, 3].map(() => Device.login(hub.base, code, "jen", PASSWORD)));
    const acknowledged = new Map<string, number>();
    let stopped = false;
    const scoring = judges.map(async (d, j) => {
      for (let i = 0; !stopped; i++) {
        const key = `a${1 + (i % 3)}/crash${j}x${i}/c1`;
        const e = d.put("score", key, { v: i % 6 });
        try {
          const r = await d.api("sync", { cursor: d.cursor, events: [e] });
          if (r.body.acked.includes(e.hlc)) acknowledged.set(key, i % 6);
        } catch {
          return;
        }
      }
    });
    await until("a few hundred marks", () => acknowledged.size > 300);
    await hub.stop(); // taskkill /f: no chance to tidy up
    stopped = true;
    await Promise.all(scoring);
    hub = await startHub(8796, hub.data);
    await picture(onHub);
    for (const [key, v] of acknowledged) assert.deepEqual(onHub.get("score", key), { v }, key);
    await agree(onHub, onCloud);
  });

  await t.test("the cloud loses everything: the PC puts it back, including marks that came from phones", async () => {
    const whole = await picture(onHub);
    await cloud.stop();
    const empty = tempDir();
    dirs.push(empty);
    cloud = await startCloud(8797, empty, { SETUP_KEY });
    await until("the PC to notice", async () => !!(await status(compId)).error);
    // The accounts are gone too, so the organiser starts again there.
    assert.equal((await local("upload", { compId, url: cloud.base, owner: onHub.session.me.id })).status, 401);
    await linkAccount();
    assert.equal((await local("upload", { compId, url: cloud.base, owner: onHub.session.me.id })).status, 200);
    await until("the copy", async () => (await status(compId)).upToDate);
    onCloud = await Device.login(cloud.base, code, "olive", PASSWORD);
    assert.equal(await picture(onCloud), whole);
  });

  await t.test("the PC is dropped in the sea: a new one starts from the cloud", async () => {
    const whole = await picture(onHub);
    await hub.stop();
    const empty = tempDir();
    dirs.push(empty);
    hub = await startHub(8796, empty);
    assert.equal((await local("link", { url: cloud.base, code, username: "jen", password: PASSWORD })).status, 400);
    assert.equal((await local("link", { url: cloud.base, code, username: "olive", password: PASSWORD })).status, 200);
    await until("the copy", async () => (await status(compId)).upToDate);
    const again = await Device.login(hub.base, code, "olive", PASSWORD);
    assert.equal(await picture(again), whole);
  });

  await t.test("backup files hold everything and restore on any PC", async () => {
    await local("backup", {});
    const folder = join(hub.data, "backups", code);
    const files = readdirSync(folder).filter((f) => f.endsWith(".trophybase.json"));
    assert.equal(files.length, 1);
    const backup = JSON.parse(readFileSync(join(folder, files[0]!), "utf8"));
    const before = await picture(await Device.login(hub.base, code, "olive", PASSWORD));
    await hub.stop();
    const empty = tempDir();
    dirs.push(empty);
    hub = await startHub(8796, empty);
    assert.equal((await local("restore", { hello: 1 })).status, 400);
    const r = await local("restore", backup);
    assert.equal(r.body.unreadable, 0);
    assert.equal(await picture(await Device.login(hub.base, code, "olive", PASSWORD)), before);
    // Restoring twice is harmless.
    await local("restore", backup);
    assert.equal(await picture(await Device.login(hub.base, code, "olive", PASSWORD)), before);
  });

  await t.test("the PC's own controls are out of reach for other devices and websites", async () => {
    assert.equal((await call(hub.base, "/hub/info")).status, 403);
    const { request } = await import("node:http");
    const spoofed = await new Promise<number>((ok, fail) => {
      const headers = { ...LOCAL, host: "evil.example:8796" };
      const r = request({ host: "127.0.0.1", port: 8796, path: "/hub/info", headers }, (m) => ok(m.statusCode!));
      r.on("error", fail).end();
    });
    assert.equal(spoofed, 403);
  });

  await t.test("the PC knows which devices are in touch, and forgets those that signed out", async () => {
    const devices = async () => (await local("info")).body.comps.find((c: any) => c.code === code).devices;
    const count = (await devices()).length;
    const jen = await Device.login(hub.base, code, "jen", PASSWORD);
    const { token, compId } = jen.session;
    await call(hub.base, `/api/c/${compId}/sync`, { token, body: { cursor: "", events: [] }, headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)" } });
    const phone = async () => (await devices()).find((d: any) => d.kind === "iPhone");
    assert.equal((await phone()).online, false);
    const socket = new WebSocket(`${hub.base.replace("http", "ws")}/api/c/${compId}/ws`, ["trophybase", token]);
    await until("the phone to count as connected", async () => (await phone()).online);
    socket.close();
    await until("the phone to count as gone", async () => !(await phone()).online);
    await call(hub.base, `/api/c/${compId}/logout`, { token, body: {} });
    assert.equal((await devices()).length, count);
  });

  await t.test("without a window of its own the hub says so", async () => {
    for (const [path, body] of [["folder", {}], ["projector", { open: true }], ["menu", { id: "quit" }]] as const) assert.equal((await local(path, body)).status, 400);
  });

  const accdb = process.env.ACCDB;
  const skip = accdb && existsSync(accdb) ? false : "set ACCDB to an .accdb file";
  await t.test("an old Access database can be read", { skip }, async () => {
    const r = await fetch(`${hub.base}/hub/access`, { method: "POST", headers: LOCAL, body: readFileSync(accdb!) });
    const body: any = await r.json();
    assert.equal(r.status, 200, JSON.stringify(body));
    assert.equal(body.format, "trophybase.access/1");
    assert.ok(body.tests.length && body.teams.length && body.results.length && body.trophies.length);
  });
});
