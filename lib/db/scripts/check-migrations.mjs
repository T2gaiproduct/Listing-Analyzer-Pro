#!/usr/bin/env node
// Fails (exit 1) if lib/db/src/schema changed without a matching committed migration.
// Copies migrations/ to a temp dir, runs `drizzle-kit generate` against the copy, and checks
// that no new migration file appears. Also runs `drizzle-kit check` (journal/snapshot sanity).
// No database needed.
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(pkgDir, "migrations");
const tmp = mkdtempSync(path.join(tmpdir(), "drizzle-check-"));
const out = path.join(tmp, "migrations");
cpSync(src, out, { recursive: true });
const sqlFiles = (d) => readdirSync(d).filter((f) => f.endsWith(".sql")).sort();
const before = sqlFiles(out);
const run = (args, env = {}) =>
  execFileSync("pnpm", ["exec", "drizzle-kit", ...args], { cwd: pkgDir, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } }).toString();

let failed = false;
// Journal must be strictly increasing by idx and "when" (the migrator skips older "when" values).
{
  const entries = JSON.parse(readFileSync(path.join(src, "meta/_journal.json"), "utf8")).entries;
  entries.forEach((e, i) => {
    const prev = entries[i - 1];
    if (e.idx !== i) { failed = true; console.error(`ERROR: journal entry ${e.tag} has idx ${e.idx}, expected ${i}.`); }
    if (prev && !(e.when > prev.when)) {
      failed = true;
      console.error(`ERROR: ${e.tag} is not newer than ${prev.tag} (when ${e.when} <= ${prev.when}). It would be skipped`);
      console.error(`       on databases that already ran ${prev.tag}. Delete it and run \`pnpm db:generate\` again.`);
    }
  });
  if (!failed) console.log(`journal order: OK (${entries.length} migrations)`);
}
try {
  run(["check", "--config", "./drizzle.config.ts"]);
  console.log("drizzle-kit check: OK");
} catch (e) {
  failed = true;
  console.error("drizzle-kit check FAILED:\n" + (e.stdout?.toString() ?? "") + (e.stderr?.toString() ?? ""));
}
try {
  // drizzle-kit needs `out` relative to the package dir, and exits 0 on some errors,
  // so we also require one of its two success messages.
  const outRel = path.relative(pkgDir, out);
  const log = run(["generate", "--config", "./drizzle.config.ts", "--name", "ci_check"], { DRIZZLE_MIGRATIONS_OUT: outRel });
  if (!/No schema changes|Your SQL migration file/.test(log)) {
    failed = true;
    console.error("drizzle-kit generate did not finish normally:\n" + log);
  }
} catch (e) {
  failed = true;
  console.error("drizzle-kit generate failed:\n" + (e.stdout?.toString() ?? "") + (e.stderr?.toString() ?? ""));
}
const added = sqlFiles(out).filter((f) => !before.includes(f));
if (added.length) {
  failed = true;
  console.error("\nERROR: lib/db/src/schema has changes with NO migration file.");
  console.error("Run `pnpm db:generate` and commit the new file(s) in lib/db/migrations.\nMissing SQL would be:\n");
  for (const f of added) console.error(readFileSync(path.join(out, f), "utf8"));
} else if (!failed) {
  console.log("Schema and migrations are in sync.");
}
rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
