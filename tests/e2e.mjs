/**
 * The real app in real browsers, against both real servers: an organiser on a computer and judges
 * on phones that lose their signal. Run `npm run build` first. Screenshots land in test-results/.
 *
 *   node tests/e2e.mjs [webkit]     phones use WebKit (Safari's engine) instead of Chromium
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium, devices, webkit } from "playwright";
import { cable, remove, startCloud, startHub, tempDir } from "./servers.mjs";

const SHOTS = "test-results";
mkdirSync(SHOTS, { recursive: true });
const safari = process.argv[2] === "webkit";
const errors = [];
const cloud = await startCloud(8795, tempDir(), { SETUP_KEY: "beans" });
const hub = await startHub(8794, tempDir());
const signal = await cable(8792, cloud.base); // what Jen's phone is connected through
const channel = process.platform === "win32" ? "msedge" : undefined;
const desktop = await chromium.launch({ channel });
const phones = safari ? await webkit.launch() : desktop;
let failed = false;

/** Every page says so itself when the security policy stops something, whatever the browser calls it. */
const reportBlocked = () =>
  addEventListener("securitypolicyviolation", (e) => console.error(`blocked by policy: ${e.violatedDirective} ${e.blockedURI} on ${location.pathname}`));
const watch = (page, name) => {
  void page.addInitScript(reportBlocked);
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && (/policy/i.test(m.text()) || !/Failed to load resource|WebSocket|ERR_|Could not connect|server responded/.test(m.text())) && errors.push(`${name}: ${m.text()}`));
  page.setDefaultTimeout(15_000);
  return page;
};
const shot = async (page, name) => {
  await page.evaluate(() => scrollTo(0, 0)); // or the sticky header lands in the middle
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
/** Prints to a file and returns the number of pages. */
const pdf = async (page, name, options) => {
  await page.locator(".sheet-page").first().waitFor();
  const file = await page.pdf({ path: `${SHOTS}/${name}.pdf`, format: "A4", preferCSSPageSize: true, ...options });
  return Math.max(...[...file.toString("latin1").matchAll(/\/Count (\d+)/g)].map((m) => Number(m[1])));
};
const step = async (name, fn) => {
  const start = Date.now();
  await fn();
  console.log(`  ✔ ${name} (${Date.now() - start} ms)`);
};
const phone = async (name, options = {}) => {
  const context = await phones.newContext({ ...devices[safari ? "iPhone 14" : "Pixel 7"], ...options });
  return { context, page: watch(await context.newPage(), name) };
};

async function createThrough(page, base, { template, name, code }) {
  await page.goto(`${base}/new`);
  await page.getByRole("button", { name: new RegExp(`^${template}`) }).first().click();
  await page.getByLabel("Competition name").fill(name);
  await page.getByLabel("Code for judges").fill(code);
  await page.getByLabel("Your name").fill("Olive Owner");
  await page.getByLabel("Username").fill("olive");
  await page.getByLabel("Password").fill("campfire-7");
  await page.getByRole("button", { name: "Create competition" }).click();
  await page.getByRole("heading", { name, exact: true }).waitFor();
}
/** Makes an account on the website and leaves the page on it, waiting for approval. */
async function signUp(page, { name, email }) {
  await page.goto(`${cloud.base}/account`);
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("campfire-seven");
  await page.getByLabel(/^Which group/).fill("1st Durbanville, Kon-Tiki");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Waiting for approval" }).waitFor();
}
/** Things that are only needed now and then are in a menu: the one in the bar, or the one of the page. */
const inMenu = async (page, name) => {
  const bar = ["People", "Print", "Backup"].includes(name);
  await page.locator(bar ? ".nav .menu > summary" : ".page-head .menu > summary").click();
  await page.locator(".menu[open]").getByRole(bar ? "link" : "button", { name, exact: true }).click();
};
/** Opens a part of a page that shows only one line at first. */
const unfold = async (page, title) => {
  const part = page.locator("details.fold", { has: page.getByRole("heading", { name: title }) });
  if (!(await part.evaluate((d) => d.open))) await part.locator("summary").first().click();
};
const sent = (page) => page.getByText("All sent").waitFor();
const press = (page, criterion, mark) => page.getByRole("group", { name: criterion, exact: true }).getByRole("button", { name: mark, exact: true }).click();

try {
  const office = await desktop.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true });
  const boss = watch(await office.newPage(), "organiser");
  let admin;

  console.log("Raft competition in the cloud");
  await step("the first administrator approves an organiser, who meanwhile chose a template", async () => {
    admin = watch(await (await desktop.newContext({ viewport: { width: 1280, height: 860 } })).newPage(), "administrator");
    await signUp(admin, { name: "Ada Admin", email: "ada@example.org" });
    await admin.getByText("I have a setup key").click();
    await admin.getByLabel("Setup key").fill("beans");
    await admin.getByRole("button", { name: "Become administrator" }).click();
    await admin.getByRole("heading", { name: "Administration" }).waitFor();
    await signUp(boss, { name: "Olive Owner", email: "olive@example.org" });
    await boss.goto(`${cloud.base}/new`);
    await boss.getByRole("button", { name: /^Beaver Rose/ }).first().click();
    await boss.getByText("An administrator still has to approve your account.").waitFor();
    assert.equal(await boss.getByRole("button", { name: "Create competition" }).count(), 0);
    await admin.goto(`${cloud.base}/admin`);
    await admin.getByRole("button", { name: "Approve Olive Owner" }).waitFor();
    await shot(admin, "00-admin");
    await admin.getByRole("button", { name: "Approve Olive Owner" }).click();
    await admin.getByText("Nobody. New accounts appear here.").waitFor();
    // Somebody who forgot the password gets a link from the administrator, on a phone.
    const rita = await phone("Rita's phone");
    await signUp(rita.page, { name: "Rita Reset", email: "rita@example.org" });
    const link = await admin.evaluate(async () => {
      const ask = async (path, body) => (await fetch(`/api/admin/${path}`, body && { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json();
      const { id } = (await ask("accounts")).find((a) => a.email === "rita@example.org");
      return (await ask(`accounts/${id}/reset-link`, true)).url;
    });
    await rita.context.clearCookies();
    await rita.page.goto("about:blank");
    await rita.page.goto(link);
    await rita.page.getByLabel("New password").fill("a-new-password");
    assert.equal(rita.page.url(), `${cloud.base}/reset`, "the secret must not stay in the address bar");
    await rita.page.getByRole("button", { name: "Save password" }).click();
    await rita.page.getByRole("heading", { name: "Your new password is set" }).waitFor();
    // An address that would lead elsewhere once a browser has tidied it up.
    await rita.page.goto(`${cloud.base}/account?next=/.//evil.example`);
    await rita.page.getByRole("heading", { name: "Rita Reset" }).waitFor();
    // A script that somebody smuggled into the page does not run, and this test would notice.
    const smuggled = await rita.page.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = "window.smuggled = true";
      document.body.append(script);
      return window.smuggled ?? false;
    });
    assert.equal(smuggled, false);
    await rita.page.waitForTimeout(1000); // both our own report and the browser's
    assert.ok(errors.length && errors.every((e) => /policy/i.test(e)), JSON.stringify(errors));
    errors.length = 0;
    await rita.context.close();
    await boss.reload();
    await boss.getByRole("button", { name: "Create competition" }).waitFor();
  });
  await step("organiser starts from the Kon-Tiki template", async () => {
    await boss.goto(`${cloud.base}/app`);
    await boss.getByRole("link", { name: "New competition" }).waitFor();
    await shot(boss, "01-home");
    await createThrough(boss, cloud.base, { template: "Kon-Tiki Raft", name: "Kon-Tiki 2027 Raft", code: "KT27" });
    await sent(boss);
    await shot(boss, "02-setup");
  });
  await step("pastes the team list", async () => {
    await boss.getByRole("link", { name: "Teams", exact: true }).click();
    await boss.getByRole("button", { name: "Paste from a spreadsheet" }).click();
    const names = ["Rondebosch Guides", "1st Durbanville", "1st Factreton", "1st Naruna", "1st Bergvliet", "1st Meadowridge", "2nd Plumstead", "2nd Hout Bay"];
    await boss.getByRole("textbox", { name: "Teams" }).fill(["Number\tName\tSite", ...names.map((n, i) => `${i * 2 + 1}\t${n}\tA${i}`)].join("\n"));
    await boss.getByRole("button", { name: "Add 8 teams" }).click();
    await boss.getByRole("heading", { name: "8 teams" }).waitFor();
    await shot(boss, "03-teams");
  });
  await step("gives a section a colour and an icon, which show wherever it is", async () => {
    await boss.getByRole("link", { name: "Details", exact: true }).click();
    await boss.getByRole("button", { name: "Colour and icon of Construction" }).click();
    await boss.getByRole("button", { name: "berry" }).click();
    await boss.getByRole("button", { name: "knot" }).click();
    await shot(boss, "02-section-look");
    const tone = (page) => page.locator("[data-tone]", { has: page.getByRole("heading", { name: "Construction" }) }).last().getAttribute("data-tone");
    await boss.getByRole("link", { name: "Activities", exact: true }).click();
    await boss.getByRole("heading", { name: "Construction" }).waitFor();
    assert.equal(await tone(boss), "berry");
    await shot(boss, "02-activities");
    await boss.getByRole("link", { name: "Score", exact: true }).click();
    await boss.getByRole("heading", { name: "Construction" }).waitFor();
    assert.equal(await tone(boss), "berry");
    await sent(boss);
  });
  let badge;
  await step("adds judges and makes a QR badge", async () => {
    await inMenu(boss, "People");
    await inMenu(boss, "Add several");
    await boss.getByLabel("Names, one on each line").fill("Jen Judge\nBob Builder");
    await boss.getByRole("button", { name: "Add 2 judges" }).click();
    await boss.getByRole("heading", { name: "3 people" }).waitFor();
    await boss.getByRole("button", { name: "Add a person" }).click();
    await boss.getByLabel("Name", { exact: true }).fill("Sue Scorer");
    await boss.getByLabel("Password").fill("campfire-7");
    await boss.getByLabel("Role").selectOption("scorer");
    await boss.getByRole("button", { name: "Save" }).click();
    await boss.getByRole("heading", { name: "4 people" }).waitFor();
    const made = boss.waitForResponse((r) => r.url().endsWith("/members") && r.request().postDataJSON()?.badge);
    await boss.getByRole("button", { name: /Jen Judge/ }).click();
    await boss.getByRole("button", { name: "New QR badge" }).click();
    const r = await (await made).json();
    badge = `${signal.base}/join/KT27#${r.id}.${r.badgeSecret}`;
    await boss.getByRole("heading", { name: "1 QR badge" }).waitFor();
    await shot(boss, "04-badge");
    await boss.getByRole("button", { name: "Close" }).click();
  });

  const jen = await phone("Jen's phone");
  await step("judge scans the badge and marks a team", async () => {
    await jen.page.goto(badge);
    await jen.page.getByRole("link", { name: /3\. Step 1 - Raft frame/ }).waitFor();
    assert.equal(new URL(jen.page.url()).hash, "", "the secret must not stay in the address bar");
    await shot(jen.page, "05-phone-activities");
    const tabs = jen.page.getByRole("navigation", { name: "Sections" });
    const box = await tabs.boundingBox();
    assert.ok(Math.abs(box.y + box.height - (await jen.page.evaluate(() => innerHeight))) < 2, "on a phone the tabs are at the bottom");
    await jen.page.evaluate(() => scrollTo(0, 300));
    await jen.page.getByRole("link", { name: /5\. Step 3 - Decking/ }).click();
    await jen.page.getByRole("heading", { name: /5\. Step 3 - Decking/ }).waitFor();
    assert.equal(await jen.page.evaluate(() => scrollY), 0, "a page opens at its top");
    await jen.page.getByRole("link", { name: /1st Durbanville/ }).click();
    await press(jen.page, "Suitable rope used to attach deck", "2");
    await press(jen.page, "Decking secure", "8");
    await press(jen.page, "Decking stable and rigid under foot", "9");
    await press(jen.page, "Decking pieces fitted neatly", "4");
    await shot(jen.page, "06-phone-sheet");
    assert.equal(await tabs.isVisible(), false, "Hand in has the bottom to itself");
    await jen.page.getByRole("button", { name: "Hand in" }).click();
    await jen.page.getByText("1 mark is still blank").waitFor();
    await jen.page.getByRole("button", { name: "Cancel" }).click();
    await press(jen.page, "Deck size appropriate to frame", "3");
    await jen.page.getByRole("button", { name: "Hand in" }).click();
    await jen.page.getByRole("heading", { name: "1st Factreton" }).waitFor();
    await sent(jen.page);
  });
  await step("the organiser sees it within seconds", async () => {
    await boss.getByRole("link", { name: "Progress" }).click();
    await boss.getByRole("link", { name: "1st Durbanville, Step 3 - Decking: done" }).waitFor();
    assert.equal(await boss.getByRole("link", { name: "1st Durbanville, Step 3 - Decking: done" }).innerText(), "26");
  });

  await step("the judge loses signal, keeps marking, and closes and reopens the app", async () => {
    if (!safari) await jen.page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 10_000 }).catch(() => {});
    signal.cut();
    await press(jen.page, "Decking secure", "10");
    await press(jen.page, "Decking stable and rigid under foot", "7");
    await jen.page.getByText(/Offline, 2 kept here/).waitFor();
    if (!safari) {
      const kept = await jen.page.reload();
      assert.match(kept.headers()["content-security-policy"], /frame-ancestors 'none'/, "the copy on the phone keeps its protection");
      await jen.page.getByRole("heading", { name: "1st Factreton" }).waitFor();
      await jen.page.getByText(/Offline, 2 kept here/).waitFor();
      const mark = jen.page.getByRole("group", { name: "Decking secure", exact: true }).getByRole("button", { name: "10", exact: true });
      assert.equal(await mark.getAttribute("aria-pressed"), "true");
    }
    await shot(jen.page, "07-phone-offline");
    // The start page knows it all without a signal.
    if (!safari) {
      const sheet = jen.page.url();
      await jen.page.getByRole("link", { name: "All competitions" }).click();
      const card = jen.page.getByRole("link", { name: /^Kon-Tiki 2027 Raft/ });
      await card.getByText("2 marks not sent yet").waitFor();
      await card.getByText(/% of your sheets marked/).or(card.getByText(/% marked/)).waitFor();
      await shot(jen.page, "07-phone-home");
      await jen.page.goto(sheet);
      await jen.page.getByRole("heading", { name: "1st Factreton" }).waitFor();
    }
  });
  await step("meanwhile a scorer captures one of the same marks differently", async () => {
    await boss.goto(boss.url().replace("/progress", "/score"));
    await boss.getByRole("link", { name: /5\. Step 3 - Decking/ }).click();
    await boss.getByRole("tab", { name: "Whole table" }).click();
    const box = boss.getByLabel("1st Factreton, Decking secure");
    await box.fill("6");
    await box.press("Enter");
    await boss.getByLabel("1st Naruna, Decking secure").fill("9");
    await boss.getByLabel("1st Naruna, Decking secure").press("ArrowUp");
    assert.equal(await box.evaluate((e) => e === document.activeElement), true);
    await sent(boss);
    await shot(boss, "08-table");
  });
  await step("back in range, nothing is lost and the disagreement is flagged", async () => {
    signal.mend();
    await jen.page.evaluate(() => dispatchEvent(new Event("online")));
    await sent(jen.page);
    await boss.getByRole("link", { name: /Progress/ }).click();
    await boss.getByRole("heading", { name: "1 disagreement to settle" }).waitFor();
    await shot(boss, "09-progress");
    await boss.getByRole("button", { name: /^10/ }).click();
    await boss.getByRole("heading", { name: /disagreement/ }).waitFor({ state: "detached" });
  });
  await step("placing, results, publishing and prize-giving", async () => {
    await boss.getByRole("link", { name: "15. Tender race" }).click();
    await boss.getByRole("tab", { name: "Whole table" }).click();
    for (const [team, place] of [["1st Durbanville", "2"], ["1st Factreton", "1"], ["1st Bergvliet", "3"]]) {
      await boss.getByLabel(`${team}, Place`).fill(place);
      await boss.getByLabel(`${team}, Place`).press("Enter");
    }
    await sent(boss);
    await boss.getByRole("link", { name: "Results" }).click();
    await boss.getByRole("heading", { name: "Neville Coxon Trophy" }).waitFor();
    const rows = await boss.locator("tbody tr").allInnerTexts();
    assert.match(rows[0], /1st Durbanville/);
    assert.match(rows[0], /34$/); // 26 decking + 8 for second place
    await shot(boss, "10-results");
    await boss.getByRole("button", { name: "Publish" }).click();
    await boss.getByRole("dialog").getByRole("button", { name: "Publish", exact: true }).click();
    await boss.getByText(/^Published/).first().waitFor();
    await sent(boss);
    await boss.getByRole("button", { name: "Close" }).click();
    const guest = await phone("spectator");
    await guest.page.goto(`${cloud.base}/r/KT27`);
    await guest.page.getByText("1st Durbanville").first().waitFor();
    await shot(guest.page, "11-public");
    await guest.context.close();
    await boss.getByRole("link", { name: "Prize-giving" }).click();
    await boss.getByRole("link", { name: "Exit" }).waitFor();
    const opened = boss.waitForEvent("popup");
    await boss.getByRole("button", { name: "Show on a projector" }).click();
    const projector = watch(await opened, "projector");
    await boss.getByRole("button", { name: "Close the projector" }).waitFor();
    for (let i = 0; i < 30 && !(await boss.getByText("Winner", { exact: true }).isVisible()); i++) await boss.keyboard.press("Space");
    await projector.getByText("Winner", { exact: true }).waitFor();
    assert.equal(await projector.locator("h1").innerText(), await boss.locator("h1").innerText());
    // Keys work in either window, and the audience never sees the controls.
    await projector.keyboard.press("ArrowLeft");
    await boss.getByText("Winner", { exact: true }).waitFor({ state: "detached" });
    await boss.getByText(/^Next: Winner, /).waitFor();
    await shot(boss, "12-stage-controls");
    assert.equal(await projector.getByText(/^Next|Exit/).count(), 0);
    await boss.keyboard.press("Space");
    await projector.getByText("Winner", { exact: true }).waitFor();
    const closed = projector.waitForEvent("close");
    await boss.getByRole("button", { name: "Close the projector" }).click();
    await closed;
    await boss.getByRole("button", { name: "Show on a projector" }).waitFor();
    await boss.waitForTimeout(600);
    await shot(boss, "12-stage");
    await boss.getByRole("link", { name: "Exit" }).click();
  });
  await step("printing", async () => {
    for (const what of ["judge-sheets", "itinerary", "standings", "winners", "team-sheets", "outstanding"]) {
      await boss.goto(boss.url().replace(/\/(results|print).*$/, `/print/${what}`));
      await boss.locator(".sheet-page").first().waitFor();
      if (what !== "judge-sheets") continue;
      assert.equal(await boss.locator(".sheet-page").count(), 30);
    }
    await boss.goto(boss.url().replace(/print\/.*$/, "print/judge-sheets"));
    assert.equal(await pdf(boss, "judge-sheets"), 30);
    await boss.goto(boss.url().replace(/print\/.*$/, "print/team-sheets"));
    assert.equal(await pdf(boss, "team-sheets"), 8);
  });
  await step("exports", async () => {
    await boss.goto(boss.url().replace(/print\/.*$/, "results"));
    const file = boss.waitForEvent("download");
    await inMenu(boss, "Export all marks");
    const csv = readFileSync(await (await file).path(), "utf8");
    assert.match(csv, /1st Durbanville/);
    assert.equal(csv.trim().split("\n").length, 2 + 8);
  });
  await step("a global admin opens the competition and puts somebody in charge of a department", async () => {
    await admin.goto(`${cloud.base}/admin`);
    await shot(admin, "20-accounts");
    await admin.getByRole("button", { name: "Manage Olive Owner" }).click();
    await admin.getByRole("button", { name: "Remove as leader" }).waitFor();
    await shot(admin, "21-manage");
    await admin.getByRole("button", { name: "Close" }).click();
    await admin.getByRole("tab", { name: /^Competitions/ }).click();
    await shot(admin, "22-competitions");
    await admin.getByRole("button", { name: "Open Kon-Tiki 2027 Raft" }).click();
    await admin.getByRole("heading", { name: "Kon-Tiki 2027 Raft" }).waitFor();
    await inMenu(admin, "People");
    await admin.getByText("Administrator of the website").waitFor();
    await admin.getByRole("button", { name: "Add a person" }).click();
    await admin.getByLabel("Name", { exact: true }).fill("Hal Head");
    await admin.getByLabel("Password").fill("campfire-7");
    await admin.getByLabel("Role").selectOption("head");
    await admin.locator("dialog summary").first().click();
    await admin.getByLabel(/^All of/).first().check();
    await shot(admin, "23-head");
    await admin.getByRole("button", { name: "Save" }).click();
    await admin.getByRole("button", { name: /Hal Head/ }).waitFor();
    await shot(admin, "24-people");
    await admin.context().close();
  });
  await step("the department head adds a judge and sees only their department", async () => {
    const hal = await phone("Hal's phone");
    await hal.page.goto(`${cloud.base}/join/KT27`);
    await hal.page.getByLabel("Username").fill("hal.head");
    await hal.page.getByLabel("Password").fill("campfire-7");
    await hal.page.getByRole("button", { name: "Sign in" }).click();
    await sent(hal.page);
    assert.equal(await hal.page.getByRole("link", { name: "Set up" }).count(), 0);
    await hal.page.getByRole("link", { name: "Progress" }).click();
    await hal.page.getByRole("heading", { name: /% marked/ }).waitFor();
    await shot(hal.page, "25-head-progress");
    await inMenu(hal.page, "People");
    assert.equal(await hal.page.getByRole("button", { name: /Sue Scorer/ }).isDisabled(), true);
    await hal.page.getByRole("button", { name: /Bob Builder/ }).click();
    await hal.page.getByText("Bob Builder also marks for another department").waitFor();
    await hal.page.getByRole("button", { name: "Close" }).click();
    await hal.page.getByRole("button", { name: "Add a judge" }).click();
    await hal.page.getByLabel("Name", { exact: true }).fill("Nina New");
    await hal.page.locator("dialog summary").first().click();
    await hal.page.getByLabel(/^All of/).check();
    await shot(hal.page, "26-head-adds-judge");
    await hal.page.getByRole("button", { name: "Save" }).click();
    await hal.page.getByRole("button", { name: /Nina New/ }).waitFor();
    await hal.context.close();
  });

  console.log("Fringe on a PC with no internet");
  const pc = watch(await (await desktop.newContext({ viewport: { width: 1280, height: 860 } })).newPage(), "scoring PC");
  await step("the scoring PC runs a competition on its own", async () => {
    await createThrough(pc, hub.base, { template: "Kon-Tiki Fringe", name: "Kon-Tiki 2027 Fringe", code: "FRINGE27" });
    await pc.getByRole("link", { name: "Teams", exact: true }).click();
    await pc.getByRole("button", { name: "Paste from a spreadsheet" }).click();
    const list = ["1st Bergvliet - A", "1st Bergvliet - B", "2nd Bergvliet - A", "6th Rondebosch", "1st Fish Hoek", "1st Hermanus - A"];
    const juniors = ["1st Bergvliet - C", "1st Hermanus - B", "2nd Plumstead - B"];
    await pc.getByRole("textbox", { name: "Teams" }).fill([...list.map((t, i) => `${i + 1}\t${t}\t\tSenior`), ...juniors.map((t, i) => `${i + 11}\t${t}\t\tJunior`)].join("\n"));
    await pc.getByRole("button", { name: "Add 9 teams" }).click();
    await pc.getByRole("heading", { name: "9 teams" }).waitFor();
  });
  await step("draws pools, plays them and runs a knockout", async () => {
    await pc.getByRole("link", { name: "Score", exact: true }).click();
    await pc.getByRole("link", { name: /1\. Volleyball/ }).click();
    await pc.getByRole("button", { name: "Make the draw" }).click();
    await pc.getByLabel("Number of pools").fill("2");
    await shot(pc, "13-draw");
    await pc.getByRole("button", { name: "Create 6 matches" }).click();
    await pc.getByRole("dialog").waitFor({ state: "detached" });
    await pc.getByText("6 matches to play").waitFor();
    for (let i = 0; i < 6; i++) await pc.locator(".fixture").nth(i).locator(".side").first().click();
    await pc.getByText("All played").waitFor();
    await pc.getByRole("button", { name: "Change the draw" }).click();
    await pc.getByRole("button", { name: "Start with semi-finals" }).click();
    // The window closes once the matches are stored. Nobody can type behind it, but a script can.
    await pc.getByRole("dialog").waitFor({ state: "detached" });
    await pc.getByText("2 matches to play").waitFor();
    for (const m of await pc.locator("section", { has: pc.getByRole("heading", { name: "Semi-finals" }) }).locator(".fixture").all()) {
      await m.getByLabel(/^Score/).first().fill("21");
      await m.getByLabel(/^Score/).last().fill("15");
    }
    await pc.getByText("All played").waitFor();
    await pc.getByRole("button", { name: "Change the draw" }).click();
    await pc.getByRole("button", { name: "Send the winners to the final" }).click();
    await pc.getByRole("dialog").waitFor({ state: "detached" });
    await pc.getByText("2 matches to play").waitFor();
    for (const name of ["Third place", "Final"]) {
      await pc.locator("section", { has: pc.getByRole("heading", { name, exact: true }) }).locator(".side").first().click();
    }
    await pc.getByText("All played").waitFor();
    await shot(pc, "14-matches");
    await pc.getByRole("tab", { name: "Standings" }).click();
    assert.match(await pc.locator("tbody tr").first().innerText(), /^1\s/);
    await shot(pc, "15-standings");
  });
  await step("best of three catapult shots, seniors and juniors apart", async () => {
    await pc.getByRole("link", { name: "← All activities" }).click();
    await pc.getByRole("link", { name: /4\. Catapult/ }).click();
    await pc.getByRole("link", { name: /1st Bergvliet - C/ }).click();
    await pc.getByLabel("Attempt 1").fill("12,5");
    await pc.getByLabel("Attempt 2").fill("nope");
    await pc.getByLabel("Attempt 2").press("Enter");
    await pc.getByText("Not saved. Type a number").waitFor();
    await pc.getByLabel("Attempt 2").fill("18.25");
    await pc.getByLabel("Attempt 2").press("Enter");
    await pc.getByText("18.25 m, 1st so far").waitFor();
    await shot(pc, "16-catapult");
  });
  await step("a copy goes to the cloud when there is internet", async () => {
    await inMenu(pc, "Backup");
    await pc.getByRole("heading", { name: "Phones at the venue" }).waitFor();
    assert.equal(await pc.getByText("Scan this, or open").isVisible(), false, "phones are optional, so only one line says so");
    await unfold(pc, "Cloud copy");
    await pc.getByText(/^The website is/).click();
    await pc.getByLabel("Website address").fill(cloud.base);
    await pc.getByRole("button", { name: "Sign in to the website" }).click();
    const code = (await pc.getByText(/^[A-Z]{4}-[A-Z]{4}$/).innerText()).trim();
    // In a tab of the organiser's own browser, where the account is signed in.
    const tab = watch(await office.newPage(), "linking");
    const page = await pc.getByText(/\/link$/).innerText();
    // A link never fills in the code, or a stranger could send one for their own PC.
    await tab.goto(`${page}?code=${code}`);
    assert.equal(await tab.getByLabel("Code on the PC's screen").inputValue(), "");
    assert.equal(await tab.getByRole("button", { name: "Allow this PC" }).count(), 0);
    await tab.getByLabel("Code on the PC's screen").fill(code.toLowerCase());
    await tab.getByRole("button", { name: "Continue" }).click();
    await tab.getByText(code, { exact: true }).waitFor();
    await tab.getByText(/^It calls itself/).waitFor();
    await shot(tab, "17-link");
    await tab.getByRole("button", { name: "Allow this PC" }).click();
    await tab.getByRole("heading", { name: "Your PC is linked" }).waitFor();
    await tab.close();
    await pc.getByRole("button", { name: "Copy to the cloud" }).click();
    await pc.getByRole("button", { name: "Copy", exact: true }).click();
    await pc.getByText(/^In step with/).waitFor({ timeout: 40_000 });
    await shot(pc, "17-backup");
  });
  const bob = await phone("Bob's phone");
  await step("a phone signed in to the cloud hands marks to the PC without internet", async () => {
    await inMenu(pc, "People");
    await pc.getByRole("button", { name: "Add a person" }).click();
    await pc.getByLabel("Name", { exact: true }).fill("Bob Builder");
    await pc.getByLabel("Password").fill("campfire-7");
    await pc.getByText("Every activity").click();
    await pc.getByRole("button", { name: "Save" }).click();
    await pc.getByRole("heading", { name: "2 people" }).waitFor();
    await bob.page.goto(`${cloud.base}/join/FRINGE27`);
    const signIn = async () => {
      await bob.page.getByLabel("Username").fill("bob.builder");
      await bob.page.getByLabel("Password").fill("campfire-7");
      await bob.page.getByRole("button", { name: "Sign in" }).click();
      return bob.page.getByRole("link", { name: /7\. Theme dress-up/ }).waitFor({ timeout: 4000 }).then(() => true, () => false);
    };
    let ok = false;
    for (let i = 0; i < 8 && !ok; i++) ok = await signIn(); // until the account reaches the cloud
    assert.ok(ok);
    await cloud.stop();
    await bob.page.getByRole("link", { name: /7\. Theme dress-up/ }).click();
    await bob.page.getByRole("link", { name: /6th Rondebosch/ }).click();
    await press(bob.page, "Creativity", "5");
    await press(bob.page, "Quality", "4");
    await bob.page.getByText(/Offline, 2 kept here/).waitFor();
    // The page offers this only over https, where it is needed; go through the same code by hand.
    const link = await bob.page.evaluate(async (address) => {
      const db = await new Promise((ok, no) => {
        const r = indexedDB.open("trophybase");
        r.onsuccess = () => ok(r.result);
        r.onerror = no;
      });
      const all = (store) => new Promise((ok) => (db.transaction(store).objectStore(store).getAll().onsuccess = (e) => ok(e.target.result)));
      const s = (await all("sessions"))[0];
      const events = (await all("events")).filter((e) => e.state === "waiting").map((e) => e.event);
      const text = JSON.stringify({ compId: s.compId, code: s.code, name: s.name, username: s.me.username, token: s.token, events });
      const bytes = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
      return `${address}/handover#${btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
    }, hub.base);
    await bob.page.goto(link);
    const done = bob.page.getByText("2 marks are saved on the scoring PC.");
    const password = bob.page.getByLabel(/^Password for/);
    await done.or(password).first().waitFor();
    if (await password.isVisible()) {
      await password.fill("campfire-7");
      await bob.page.getByRole("button", { name: "Hand over" }).click();
    }
    await done.waitFor();
    await shot(bob.page, "18-handover");
    await pc.getByRole("link", { name: "Progress" }).click();
    await pc.getByRole("link", { name: "6th Rondebosch, Theme dress-up: started" }).waitFor();
  });
  await step("the start page of the scoring PC tells how things are", async () => {
    // Whatever comes from this computer counts as the PC itself, so there is no phone in the list.
    await pc.goto(`${hub.base}/app`);
    const state = pc.getByLabel("Scoring PC", { exact: true });
    await state.getByText("Optional, none connected").waitFor();
    await state.getByText(/^Not in step/).waitFor({ timeout: 40_000 }); // the website was stopped above
    assert.equal(await pc.getByRole("heading", { name: "Automatic backups" }).count(), 0);
    await state.getByRole("button", { name: /^Backups/ }).click();
    await pc.getByRole("heading", { name: "Automatic backups" }).waitFor();
    assert.equal(await pc.getByRole("button", { name: "Choose…" }).count(), 0, "a browser cannot choose folders");
    await pc.getByRole("button", { name: "Back up now" }).click();
    await state.getByText("Checked just now").waitFor();
    await shot(pc, "19-scoring-pc");
  });

  assert.deepEqual(errors, []);
  console.log("Everything passed.");
} catch (e) {
  failed = true;
  console.error(e);
  if (errors.length) console.error("In the browser:", errors);
  for (const [i, c] of [...desktop.contexts(), ...(safari ? phones.contexts() : [])].entries()) {
    for (const p of c.pages()) await shot(p, `failure-${i}`).catch(() => {});
  }
} finally {
  await desktop.close();
  if (safari) await phones.close();
  signal.close();
  await cloud.stop();
  await hub.stop();
  remove(cloud.data);
  remove(hub.data);
}
process.exit(failed ? 1 : 0);
