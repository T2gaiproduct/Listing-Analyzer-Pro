#!/usr/bin/env node
// Fails if migrations that already exist on <baseRef> were edited, removed, or re-ordered.
// Migrations are append-only: to change something, add a NEW migration.
// Usage: node lib/db/scripts/check-migrations-immutable.mjs origin/staging
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const base = process.argv[2];
if (!base) { console.error("usage: check-migrations-immutable.mjs <baseRef>"); process.exit(2); }
const repo = execFileSync("git", ["rev-parse", "--show-toplevel"]).toString().trim();
const rel = path.relative(repo, path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations"));
const show = (f) => { try { return execFileSync("git", ["show", `${base}:${rel}/${f}`], { cwd: repo, stdio: ["ignore", "pipe", "ignore"] }).toString(); } catch { return null; } };

const baseJournalRaw = show("meta/_journal.json");
if (!baseJournalRaw) { console.log(`No migrations on ${base} yet — nothing to compare.`); process.exit(0); }
const baseEntries = JSON.parse(baseJournalRaw).entries;
const headEntries = JSON.parse(readFileSync(path.join(repo, rel, "meta/_journal.json"), "utf8")).entries;
const bad = [];
baseEntries.forEach((e, i) => {
  const h = headEntries[i];
  if (!h || h.tag !== e.tag || h.when !== e.when) bad.push(`journal entry ${i} (${e.tag}) changed or removed`);
  const file = path.join(repo, rel, `${e.tag}.sql`);
  if (!existsSync(file)) bad.push(`${e.tag}.sql removed`);
  else if (readFileSync(file, "utf8") !== show(`${e.tag}.sql`)) bad.push(`${e.tag}.sql edited`);
});
if (bad.length) {
  console.error("ERROR: already-merged migrations must never change. Add a new migration instead:\n  " + bad.join("\n  "));
  process.exit(1);
}
console.log(`OK: ${baseEntries.length} existing migration(s) unchanged; ${headEntries.length - baseEntries.length} new.`);
