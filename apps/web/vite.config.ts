import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Writes dist/sw.js with the list of everything the app needs offline. */
function offline(): Plugin {
  let out = "";
  return {
    name: "offline",
    apply: "build",
    configResolved: (c) => void (out = join(c.root, c.build.outDir)),
    closeBundle() {
      const files = readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && f.name !== "sw.js" && !f.name.endsWith(".woff"))
        // Pictures of the public homepage are no use to a judge without signal.
        .filter((f) => !relative(out, f.parentPath).startsWith("home"))
        .map((f) => join(f.parentPath, f.name))
        .sort();
      const hash = createHash("sha256");
      for (const f of files) hash.update(readFileSync(f));
      // "/" rather than "/index.html", which Cloudflare answers with a redirect that cannot be cached.
      const urls = files.map((f) => `/${relative(out, f).split(sep).join("/")}`.replace(/^\/index\.html$/, "/"));
      const source = readFileSync(join(import.meta.dirname, "src/sw.js"), "utf8")
        .replace("= __FILES__", `= ${JSON.stringify(urls)}`)
        .replace('"app-__VERSION__"', JSON.stringify(`app-${hash.digest("hex").slice(0, 12)}`));
      writeFileSync(join(out, "sw.js"), source);
    },
  };
}

export default defineConfig({
  plugins: [react(), offline()],
  server: {
    // `npm run dev` for the screens, with `npm run hub` or `npm run cloud:dev` answering behind it.
    proxy: Object.fromEntries(
      ["/api", "/hub"].map((p) => [p, { target: process.env.SERVER ?? "http://localhost:4780", ws: true }]),
    ),
  },
});
