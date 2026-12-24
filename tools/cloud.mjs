/**
 * Puts the website on Cloudflare: `npm run cloud:deploy`. The first run opens a browser to sign in
 * and makes an organiser key.
 *
 * The sign-in is kept in local/cloudflare, apart from any other wrangler login on this PC, so this
 * can only ever deploy to the account chosen here. `npm run cloud:login` changes that account.
 */
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const home = join(root, "local/cloudflare");
const keyFile = join(home, "organiser-key.txt");
mkdirSync(home, { recursive: true });

// A token from another project would quietly win over the login chosen here.
const { CLOUDFLARE_API_TOKEN: _t, CLOUDFLARE_API_KEY: _k, CLOUDFLARE_ACCOUNT_ID: _a, ...env } = process.env;
const wrangler = (args, capture = false) =>
  spawnSync(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), ...args], {
    cwd: join(root, "apps/cloud"),
    env: { ...env, XDG_CONFIG_HOME: home, WRANGLER_HIDE_BANNER: "true" },
    stdio: capture ? "pipe" : "inherit",
    encoding: "utf8",
  });
const signedIn = () => /logged in/i.test(wrangler(["whoami"], true).stdout ?? "");

if (process.argv[2] === "login" || !signedIn()) {
  console.log("Sign in to the Cloudflare account that should run TrophyBase. A browser window opens.");
  wrangler(["login"]);
  if (!signedIn()) {
    console.error("Not signed in, so nothing was deployed.");
    process.exit(1);
  }
}
wrangler(["whoami"]);
if (process.argv[2] === "login") process.exit(0);

if (!existsSync(keyFile)) {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789"; // none that look alike
  writeFileSync(keyFile, Array.from({ length: 16 }, () => letters[randomInt(letters.length)]).join("").replace(/(.{4})(?=.)/g, "$1-"));
}
const key = readFileSync(keyFile, "utf8").trim();
const secrets = join(home, "secrets.json");
writeFileSync(secrets, JSON.stringify({ CREATE_KEY: key }));
// The key goes up together with the site, so there is never a moment without one.
const done = wrangler(["deploy", "--secrets-file", secrets]);
if (done.status === 0) console.log(`\nOrganiser key, needed to create competitions there: ${key}\nIt is also in ${keyFile}`);
process.exit(done.status ?? 1);
