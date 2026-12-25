/**
 * Drives the built Windows app through its own webview: `node tests/desktop.mjs [old.accdb]`.
 * APP names another copy, for when that one is in use.
 * Uses throw-away storage, so it is safe on a PC that has real competitions.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { remove, tempDir } from "./servers.mjs";

const accdb = process.argv[2];
const home = tempDir();
mkdirSync("test-results", { recursive: true });
const app = spawn(process.env.APP ?? "target/release/trophybase-desktop.exe", [], {
  env: { ...process.env, TROPHYBASE_DATA: home, WEBVIEW2_USER_DATA_FOLDER: join(home, "webview"), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9333" },
});
let failed = false;
let browser;
try {
  for (let i = 0; !browser && i < 60; i++) {
    browser = await chromium.connectOverCDP("http://127.0.0.1:9333").catch(() => null);
    if (!browser) await new Promise((r) => setTimeout(r, 500));
  }
  assert.ok(browser, "the window did not open");
  const context = browser.contexts()[0];
  const page = context.pages()[0];
  page.setDefaultTimeout(20_000);
  await page.getByRole("link", { name: "New competition" }).click();
  if (accdb) {
    const picker = page.waitForEvent("filechooser");
    await page.getByText("From a file").click();
    await page.getByRole("button", { name: /old Access file/ }).click();
    await (await picker).setFiles(accdb);
    await page.getByText(/is ready$/).waitFor();
    await page.screenshot({ path: "test-results/20-desktop-import.png" });
  } else await page.getByRole("button", { name: /^Beaver Rose/ }).click();
  await page.getByLabel("Code for judges").fill("OLD26");
  await page.getByLabel("Your name").fill("Olive");
  await page.getByLabel("Username").fill("olive");
  await page.getByLabel("Password").fill("campfire-7");
  await page.getByRole("button", { name: "Create competition" }).click();
  await page.getByText("All sent").waitFor({ timeout: 60_000 });
  console.log("  ✔ the app creates a competition");
  if (accdb) {
    await page.getByRole("link", { name: "Results" }).click();
    await page.locator("tbody tr").first().waitFor();
    await page.screenshot({ path: "test-results/21-desktop-results.png" });
    console.log("  ✔ the old competition's standings:", (await page.locator("tbody tr").first().innerText()).replace(/\s+/g, " "));
  }
  await page.locator(".nav .menu > summary").click();
  await page.getByRole("link", { name: "Backup", exact: true }).click();
  await page.getByRole("heading", { name: "Automatic backups" }).click();
  await page.getByRole("button", { name: "Back up now" }).click();
  await page.getByText(/Last checked just now/).waitFor();
  assert.ok(existsSync(join(home, "backups", "OLD26")));
  assert.equal(readdirSync(join(home, "competitions")).filter((f) => f.endsWith(".db")).length, 1);
  await page.screenshot({ path: "test-results/22-desktop-backup.png" });
  console.log("  ✔ data and backups are ordinary files on this PC");
  const opened = context.waitForEvent("page");
  await page.goto(page.url().replace(/safety$/, "stage"));
  await page.getByRole("button", { name: "Show on a projector" }).click();
  const projector = await opened;
  await projector.locator("h1").waitFor();
  assert.equal(await projector.locator("h1").innerText(), await page.locator("h1").innerText());
  await page.screenshot({ path: "test-results/23-desktop-stage.png" });
  await projector.screenshot({ path: "test-results/24-desktop-projector.png" });
  const closed = projector.waitForEvent("close");
  await page.getByRole("link", { name: "Exit" }).click();
  await closed;
  console.log("  ✔ prize-giving has a window of its own, which goes away with it");
  await page.goto(new URL("/app", page.url()).href);
  await page.getByRole("button", { name: /^Backups Checked/ }).click();
  await page.getByRole("button", { name: "Choose…" }).waitFor();
  await page.screenshot({ path: "test-results/25-desktop-home.png", fullPage: true });
  console.log("  ✔ the start page tells how the scoring PC is doing");
  await page.keyboard.press("Control+n");
  await page.waitForURL(/\/new$/);
  // A window that has not drawn its page yet does not hear keys, and a script is that fast.
  await page.getByRole("heading", { name: "New competition" }).waitFor();
  await page.waitForTimeout(300);
  await page.keyboard.press("Control+Shift+H");
  await page.waitForURL(/\/app$/);
  console.log("  ✔ the shortcuts in the menu work");
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser?.close().catch(() => {});
  spawnSync("taskkill", ["/pid", String(app.pid), "/t", "/f"], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 1000));
  remove(home);
}
process.exit(failed ? 1 : 0);
