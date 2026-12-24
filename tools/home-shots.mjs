/**
 * Takes the screenshots on the homepage, from the real app with a made-up competition.
 *
 *   npm run build && node tools/home-shots.mjs         starts a hub of its own
 *   SERVER_URL=http://localhost:4780 node tools/home-shots.mjs
 *
 * The server must be a scoring PC's (hub) on this computer: a website asks for an account. A new
 * competition is made there each time. Pictures go to apps/web/public/home/, in a light and a
 * dark version. Their sizes are fixed here and repeated in SHOTS in pages/landing.tsx.
 */
import { mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";
import { createServer } from "vite";
import { addMember, call, Device, newCode, PASSWORD } from "../tests/client.ts";
import { remove, startHub } from "../tests/servers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "apps/web/public/home");
const quality = Number(process.env.QUALITY ?? 40);
mkdirSync(out, { recursive: true });

const COMP = "Harbour Raft Weekend";
const TEAMS = ["1st Seaside", "2nd Breakwater", "Lighthouse Guides", "1st Kelp Bay", "3rd Lagoon", "1st Saltmarsh", "2nd Tidepool", "1st Sandbar", "4th Estuary", "1st Windward", "2nd Boathouse", "Driftwood Venturers", "1st Slipway", "5th Mooring"];
const TROPHIES = [
  ["overall", "Harbour Shield", "Overall", { type: "all" }],
  ["build", "Boatbuilders' Trophy", "Construction", { type: "section", id: "s2" }],
  ["meals", "Galley Trophy", "Cooking", { type: "section", id: "s4" }],
  ["stas", "Handcraft Trophy", "STAs", { type: "section", id: "s5" }],
];

/** The same marks every time, so that a picture only changes when the app does. */
let seed = 20;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// The templates are Vite modules (?raw), so Vite reads them.
const vite = await createServer({ configFile: false, root, logLevel: "error", appType: "custom", server: { middlewareMode: true, watch: null, ws: false } });
const { TEMPLATES } = await vite.ssrLoadModule("/packages/templates/src/index.ts");
await vite.close();
const template = TEMPLATES.find((t) => t.id === "kon-tiki-raft");

const own = process.env.SERVER_URL ? null : await startHub(8791);
const base = (process.env.SERVER_URL ?? own.base).replace(/\/$/, "");
const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : undefined });

try {
  /* The competition */
  const code = newCode().slice(0, 6);
  const created = await call(base, "/api/comps", {
    headers: { "x-trophybase": "1" },
    body: {
      name: COMP,
      code,
      owner: { name: "Robin Skipper", username: "robin", password: PASSWORD },
      docs: [
        ...template.docs.filter((d) => d.entity !== "trophy").map((d) => (d.entity === "comp" ? { ...d, data: { ...d.data, name: COMP } } : d)),
        ...TROPHIES.map(([key, name, description, source], i) => ({
          entity: "trophy",
          key,
          data: { name, description, order: i + 1, mode: "sum", sources: [source], penalties: i === 0, places: 3, overall: i === 0, ...(i ? {} : { tieBreakers: [{ type: "section", id: "s2" }] }) },
        })),
        ...TEAMS.map((name, i) => ({ entity: "team", key: `t${i + 1}`, data: { number: String(i * 2 + 1), name, site: `A${i + 1}`, status: "active" } })),
      ],
    },
  });
  if (created.status !== 201) throw new Error(`The server would not create a competition (${created.status}): ${JSON.stringify(created.body)}`);
  const owner = new Device(base, created.body);
  await owner.sync();
  const scorer = await addMember(owner, "scorer", "scorer");

  const activities = [...owner.docs.values()].filter((d) => d.entity === "activity").sort((a, b) => a.data.order - b.data.order);
  const skill = TEAMS.map((_, i) => 0.93 - 0.028 * ((i * 5 + 3) % TEAMS.length));
  const markOf = (c, s) => {
    const share = Math.min(1, Math.max(0, s + (random() - 0.5) * 0.4));
    if (c.kind === "check") return random() < s ? c.max : 0;
    if (c.kind === "choice") return c.options[Math.floor(random() * c.options.length)].points;
    if (c.kind === "count") return Math.round((c.max / (c.each ?? 1)) * share);
    if (c.kind === "deduct") return Math.round((c.max * (1 - share)) / (c.each ?? 1));
    return Math.round(c.max * share);
  };
  const mark = (who, a, i, part = 1) => {
    const { scoring } = a.data;
    const key = `${a.key}/t${i + 1}`;
    if (scoring.kind === "placing") who.put("score", `${key}/place`, { v: ((i * 5 + 4) % TEAMS.length) + 1 });
    else for (const c of scoring.criteria.slice(0, Math.ceil(scoring.criteria.length * part))) who.put("score", `${key}/${c.id}`, { v: markOf(c, skill[i]) });
    if (part === 1) who.put("sheet", key, { status: "done" });
  };
  const byNumber = (n) => activities.find((a) => a.data.number === String(n));
  const decking = byNumber(5);
  // Saturday, late morning: building is well under way, and nobody has cooked yet.
  const progress = [14, 14, 14, 13, 8, 14, 9, 11, 4, 2];
  const finished = new Set();
  const early = activities.filter((a) => a !== decking && ["s1", "s2"].includes(a.data.sectionId));
  for (const [n, a] of early.entries()) {
    const upTo = progress[n] ?? 0;
    for (let i = 0; i < upTo; i++) {
      const whole = i < upTo - 1 || upTo === TEAMS.length;
      mark(scorer, a, i, whole ? 1 : 0.5);
      if (whole) finished.add(`${a.key}/${i}`);
    }
  }
  for (const i of [0, 1, 2, 4, 5]) mark(scorer, decking, i);
  await scorer.sync();

  for (const [name, username] of [["Sam Bosun", "sam"], ["Alex Rigger", "alex"]]) {
    const r = await owner.api("members", { name, username, role: "judge", activities: ["s:s2"], active: true, password: PASSWORD });
    if (r.status !== 200) throw new Error(`member: ${JSON.stringify(r.body)}`);
  }

  /* The pictures */
  const signedIn = async (username, options) => {
    const context = await browser.newContext({ reducedMotion: "reduce", ...options });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    // This computer's own address on its network is nobody else's business.
    await page.route("**/hub/info", async (route) => {
      const r = await route.fetch();
      await route.fulfill({ response: r, json: { ...(await r.json()), addresses: ["http://192.168.137.1:4780"] } });
    });
    await page.goto(`${base}/join/${code}`);
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/c\//);
    const home = page.url().match(/^.*\/c\/[^/]+/)[0];
    return { context, page, open: (path) => page.goto(`${home}${path}`) };
  };
  let total = 0;
  const shot = async (page, name, width, { themes = ["light", "dark"], clip } = {}) => {
    await page.evaluate(() => document.fonts.ready.then(() => document.activeElement?.blur()));
    for (const colorScheme of themes) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.waitForTimeout(250);
      const file = join(out, `${name}${colorScheme === "dark" && themes.length > 1 ? "-dark" : ""}.webp`);
      const info = await sharp(await page.screenshot({ clip })).resize({ width }).webp({ quality, effort: 6, smartSubsample: true }).toFile(file);
      const { size } = statSync(file);
      total += size;
      console.log(`  ${name} ${colorScheme}  ${info.width}x${info.height}  ${(size / 1024).toFixed(1)} KB`);
    }
  };
  const press = (page, criterion, v) => page.getByRole("group", { name: criterion, exact: true }).getByRole("button", { name: v, exact: true }).click();

  const phone = await signedIn("sam", { viewport: { width: 390, height: 760 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.open(`/score/${decking.key}/t4`);
  await press(phone.page, "Suitable rope used to attach deck", "2");
  await press(phone.page, "Decking secure", "8");
  await phone.page.getByText("All sent").waitFor();
  await phone.page.evaluate(() => scrollTo(0, 0));
  await shot(phone.page, "phone-sheet", 540);

  // Sam walks out of range, and marks the next team.
  await phone.open(`/score/${decking.key}/t7`);
  await phone.page.getByRole("heading", { name: TEAMS[6] }).waitFor();
  await phone.context.route("**/api/**", (r) => r.abort());
  await phone.context.setOffline(true);
  await press(phone.page, "Suitable rope used to attach deck", "2");
  await press(phone.page, "Decking secure", "9");
  await press(phone.page, "Decking stable and rigid under foot", "7");
  await phone.page.getByText(/Offline/).first().waitFor();
  await phone.page.evaluate(() => scrollTo(0, 0));
  await shot(phone.page, "phone-offline", 540);
  await phone.context.close();

  const office = await signedIn("robin", { viewport: { width: 900, height: 780 }, deviceScaleFactor: 2 });
  const { page } = office;
  await office.open("/progress");
  await page.locator(".matrix").waitFor();
  await shot(page, "progress", 1200);

  await office.open(`/score/${decking.key}`);
  await page.getByRole("tab", { name: "Whole table" }).click();
  await page.locator("table").waitFor();
  await page.setViewportSize({ width: 760, height: 480 });
  // The table right under the bar at the top, which stays in place.
  await page.evaluate(() => scrollBy(0, document.querySelector(".table-wrap").getBoundingClientRect().top - (document.querySelector(".bar")?.offsetHeight ?? 0) - 16));
  await shot(page, "table", 1100);

  // Two people give the same thing different marks without seeing each other's.
  const [a, b] = await Promise.all(["sam", "alex"].map((u) => Device.login(base, code, u, PASSWORD)));
  await a.sync();
  await b.sync();
  const drums = byNumber(4);
  const lashings = drums.data.scoring.criteria.find((c) => c.name === "Lashings neat");
  a.put("score", `${drums.key}/t9/${lashings.id}`, { v: 13 });
  b.put("score", `${drums.key}/t9/${lashings.id}`, { v: 11 });
  await a.sync();
  await b.sync();
  await office.open("/progress");
  await page.getByText(/disagreement/).first().waitFor();
  await shot(page, "disagreement", 1100);
  const settle = page.getByRole("button", { name: /^13/ });
  await settle.click();
  await settle.waitFor({ state: "detached" });

  await page.setViewportSize({ width: 900, height: 510 });
  await page.goto(`${base}/new`);
  await page.getByText("Kon-Tiki Fringe").first().waitFor();
  await shot(page, "new", 1100);

  await office.open("/people");
  await page.getByRole("button", { name: /Sam Bosun/ }).click();
  await page.getByRole("button", { name: "New QR badge" }).click();
  const badge = page.getByRole("dialog").locator(".badge-card");
  await badge.waitFor();
  const box = await badge.boundingBox();
  await shot(page, "badge", 760, { themes: ["light"], clip: { x: box.x + 4, y: box.y + box.height / 2 - 88, width: 408, height: 176 } });

  // Sunday: everything is in.
  await scorer.sync();
  for (const act of activities) {
    for (let i = 0; i < TEAMS.length; i++) if (!finished.has(`${act.key}/${i}`)) mark(scorer, act, i);
  }
  scorer.put("penalty", "p1", { teamId: "t3", points: 5, reason: "Late to parade" });
  await scorer.sync();

  await page.setViewportSize({ width: 1000, height: 640 });
  await office.open("/results/overall");
  await page.getByText(/Every sheet for this trophy is in/).waitFor();
  await shot(page, "results", 1300);

  await page.setViewportSize({ width: 1280, height: 720 });
  await office.open("/stage");
  await page.getByRole("link", { name: "Exit" }).waitFor();
  // The overall trophy comes last: go to it, then show third, second and the winner.
  for (let i = 0; i < 40 && !(await page.getByText("Harbour Shield").isVisible()); i++) await page.keyboard.press("Space");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Space");
  await page.getByText("Winner").waitFor();
  await page.waitForTimeout(700);
  await shot(page, "stage", 1200, { themes: ["dark"] });

  await page.setViewportSize({ width: 860, height: 1000 });
  await office.open("/print/team-sheets");
  await page.locator(".sheet-page").first().waitFor();
  await page.addStyleTag({ content: ".bar, .no-print { display: none !important }" });
  await page.evaluate(() => document.querySelector(".sheet-page").scrollIntoView());
  const paper = await page.locator(".sheet-page").first().boundingBox();
  await shot(page, "team-sheet", 800, { themes: ["light"], clip: { x: paper.x, y: Math.max(0, paper.y), width: 794, height: 711 } });

  console.log(`  ${(total / 1024).toFixed(0)} KB in all`);
} finally {
  await browser.close();
  if (own) {
    await own.stop();
    remove(own.data);
  }
}
