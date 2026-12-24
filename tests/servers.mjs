/** Starts real servers with empty, throw-away storage. */
import { spawn, spawnSync } from "node:child_process";
import { connect, createServer } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const tempDir = () => mkdtempSync(join(tmpdir(), "trophybase-test-"));

function run(command, args, options) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  let log = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (log = (log + d).slice(-8000)));
  return { child, log: () => log };
}

async function ready(server, base) {
  for (let i = 0; i < 300; i++) {
    if (server.child.exitCode !== null) break;
    try {
      // Any answer will do: a server under another name sends us elsewhere.
      if ((await fetch(`${base}/api/health`, { redirect: "manual" })).status < 400) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${base} did not start:\n${server.log()}`);
}

const stop = (server) =>
  new Promise((done) => {
    if (server.child.exitCode !== null) return done();
    server.child.once("exit", done);
    // wrangler starts children of its own
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.child.pid), "/t", "/f"], { stdio: "ignore" });
    else server.child.kill();
  });

/** The real settings, with the lines for emails switched on as they say themselves. */
function withMail(data) {
  const at = (path) => JSON.stringify(join(root, "apps/cloud", path));
  const config = readFileSync(join(root, "apps/cloud/wrangler.jsonc"), "utf8")
    .replace(/\/\/ ("send_email"|"vars")/g, "$1")
    .replace('"src/index.ts"', at("src/index.ts"))
    .replace('"../web/dist"', at("../web/dist"));
  const file = join(data, "wrangler.jsonc");
  writeFileSync(file, config);
  return ["--config", file];
}

/** Giving EMAIL_FROM among the vars also switches emails on. They end up in files, named in the log. */
export async function startCloud(port = 8799, data = tempDir(), vars = {}, host = `127.0.0.1:${port}`) {
  const extra = Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]);
  const server = run(
    process.execPath,
    [join(root, "node_modules/wrangler/bin/wrangler.js"), "dev", "--port", String(port), "--host", host, "--persist-to", data, "--show-interactive-dev-session=false", ...(vars.EMAIL_FROM ? withMail(data) : []), ...extra],
    { cwd: join(root, "apps/cloud"), env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } },
  );
  const base = `http://127.0.0.1:${port}`;
  await ready(server, base);
  return { base, data, log: server.log, stop: () => stop(server) };
}

export async function startHub(port = 8798, data = tempDir()) {
  const built = spawnSync("cargo", ["build", "-q", "-p", "trophybase-hub"], { cwd: root, stdio: "inherit" });
  if (built.status !== 0) throw new Error("the hub did not build");
  const exe = join(root, "target/debug", process.platform === "win32" ? "trophybase-hub.exe" : "trophybase-hub");
  const server = run(exe, ["--data", data, "--port", String(port)], { env: { ...process.env, TROPHYBASE_NO_BROWSER: "1" } });
  const base = `http://127.0.0.1:${port}`;
  await ready(server, base);
  return { base, data, log: server.log, stop: () => stop(server) };
}

export const remove = (dir) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
};

/**
 * A network connection that can be cut. Browsers can pretend to be offline, but requests slip
 * through while a page with a service worker reloads, and sockets stay open.
 */
export async function cable(port, target) {
  const { hostname, port: to } = new URL(target);
  const open = new Set();
  let up = true;
  const server = createServer((a) => {
    if (!up) return a.destroy();
    const b = connect(Number(to), hostname);
    for (const [x, y] of [[a, b], [b, a]]) {
      open.add(x);
      x.on("error", () => {});
      x.on("close", () => (open.delete(x), y.destroy()));
      x.pipe(y);
    }
  });
  await new Promise((ok) => server.listen(port, "127.0.0.1", ok));
  return {
    base: `http://127.0.0.1:${port}`,
    cut() {
      up = false;
      for (const s of open) s.destroy();
    },
    mend: () => void (up = true),
    close: () => server.close(),
  };
}
