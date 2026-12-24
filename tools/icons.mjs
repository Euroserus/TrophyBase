/** Renders apps/web/public/icon.svg to the sizes phones and the desktop app want. */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(root, "apps/web/public");
const svg = readFileSync(join(web, "icon.svg"), "utf8");
const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : undefined });
const page = await browser.newPage();

/** `inset` leaves room for phones that crop icons to a circle. */
async function render(file, size, inset = 0) {
  await page.setViewportSize({ width: size, height: size });
  const inner = size * (1 - 2 * inset);
  const art = svg.replace("<svg ", `<svg width="${inner}" height="${inner}" `);
  await page.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;background:${inset ? "#6d2aa8" : "transparent"}">${art}`);
  await page.screenshot({ path: file, omitBackground: true });
}
await render(join(web, "icon-192.png"), 192);
await render(join(web, "icon-512.png"), 512);
await render(join(web, "icon-maskable-512.png"), 512, 0.1);
mkdirSync(join(root, "apps/desktop/icons"), { recursive: true });
await render(join(root, "apps/desktop/icons/source.png"), 1024);
await browser.close();
