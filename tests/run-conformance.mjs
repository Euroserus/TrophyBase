import { spawnSync } from "node:child_process";
import { SETUP_KEY } from "./client.ts";
import { remove, startCloud, startHub } from "./servers.mjs";

const kind = process.argv[2];
const server = kind === "hub" ? await startHub() : await startCloud(undefined, undefined, { SETUP_KEY });
// spawnSync would stop us draining the server's output, but it writes far less than a pipe holds.
const result = spawnSync(process.execPath, ["--test", "--test-reporter=spec", "tests/conformance.ts"], {
  stdio: "inherit",
  env: { ...process.env, BASE: server.base, KIND: kind },
});
await server.stop();
if (result.status !== 0) console.error(server.log());
remove(server.data);
process.exit(result.status ?? 1);
