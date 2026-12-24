/**
 * Puts the website on Cloudflare: `npm run cloud:deploy`. The first run opens a browser to sign in
 * and makes a setup key, for the first administrator.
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
const keyFile = join(home, "setup-key.txt");
const googleFile = join(home, "google.json");
const adminsFile = join(home, "admins.txt");
const SITE = "https://trophybase.org";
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
  writeFileSync(keyFile, Array.from({ length: 20 }, () => letters[randomInt(letters.length)]).join("").replace(/(.{4})(?=.)/g, "$1-"));
}
const key = readFileSync(keyFile, "utf8").trim();
const google = googleClient();
// Kept out of the repository, because these are people's own addresses.
const admins = existsSync(adminsFile) ? readFileSync(adminsFile, "utf8").replace(/^\uFEFF/, "").split(/[\s,;]+/).filter(Boolean).join(",") : "";
const secrets = join(home, "secrets.json");
writeFileSync(secrets, JSON.stringify({ SETUP_KEY: key, ...(admins ? { ADMIN_EMAILS: admins } : {}), ...google }));
// The secrets go up together with the site, so there is never a moment without them.
const done = wrangler(["deploy", "--secrets-file", secrets]);
if (done.status !== 0) process.exit(done.status ?? 1);
console.log(`
Setup key: ${key}
It is also in ${keyFile}
To become an administrator, sign up on ${SITE}/account and enter it there. Everybody else waits until an
administrator approves them on ${SITE}/admin. Keep the key: it is also the way back in.

${admins ? `Main administrators: ${admins}. They have to sign in with Google, or enter the setup key once.` : `To name the main administrators, who alone can appoint others, put their email addresses in
${adminsFile} and deploy again.`}

${google ? "Google sign-in is switched on. In the Google console" : `To offer Google sign-in, make an OAuth client of the type "Web application" in the Google console,
save its JSON file as ${googleFile} and deploy again. There`} the redirect address must be exactly
${SITE}/api/account/google/callback`);

/** The file as Google downloads it, or just its client_id and client_secret. */
function googleClient() {
  if (!existsSync(googleFile)) return null;
  let id, secret;
  try {
    const file = JSON.parse(readFileSync(googleFile, "utf8").replace(/^\uFEFF/, ""));
    ({ client_id: id, client_secret: secret } = file.web ?? { client_id: file.client_id ?? file.GOOGLE_CLIENT_ID, client_secret: file.client_secret ?? file.GOOGLE_CLIENT_SECRET });
  } catch {}
  if (typeof id !== "string" || typeof secret !== "string" || !id || !secret) {
    console.error(`${googleFile} has no client_id and client_secret of a web application. Nothing was deployed.`);
    process.exit(1);
  }
  return { GOOGLE_CLIENT_ID: id.trim(), GOOGLE_CLIENT_SECRET: secret.trim() };
}
