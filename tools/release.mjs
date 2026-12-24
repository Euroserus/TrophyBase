/**
 * Makes a new version: `npm run release 0.2.0`. GitHub then builds the Windows and Mac apps, and
 * copies already installed offer to update themselves.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const stop = (why) => {
  console.error(why);
  process.exit(1);
};
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) stop("Say which version, for example: npm run release 0.2.0");
if (git("status", "--porcelain")) stop("Commit your changes first.");
if (git("branch", "--show-current") !== "main") stop("Releases are made from the main branch.");
if (git("tag", "--list", `v${version}`)) stop(`v${version} exists already.`);

const change = (file, pattern, text) => {
  const old = readFileSync(file, "utf8");
  if (!pattern.test(old)) stop(`No version found in ${file}.`);
  writeFileSync(file, old.replace(pattern, text));
};
change("Cargo.toml", /^version = ".*"$/m, `version = "${version}"`);
change("package.json", /"version": ".*"/, `"version": "${version}"`);
change("package-lock.json", /"version": ".*"/, `"version": "${version}"`);
change("package-lock.json", /("": \{\s*"name": "trophybase",\s*"version": )".*"/, `$1"${version}"`);
execFileSync("cargo", ["update", "--workspace", "--offline"], { stdio: "inherit" });

git("commit", "-am", `Release ${version}`);
git("tag", `v${version}`);
execFileSync("git", ["push", "--atomic", "origin", "main", `v${version}`], { stdio: "inherit" });
console.log(`Building ${version}: https://github.com/Euroserus/TrophyBase/actions`);
