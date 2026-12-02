#!/usr/bin/env node
// Repair a missing or stale Drizzle snapshot when existing migration SQL already
// covers the schema diff. Writes one meta/NNNN_snapshot.json produced by
// drizzle-kit generate. Never creates or edits migration SQL or meta/_journal.json.
//
// Exit 0: snapshot file written.
// Exit 2: the diff is not covered by existing SQL (a real migration is missing).
//         No snapshot, SQL, or journal file is written.
// Exit 3: snapshots already match the schema. Nothing to do.
// Exit 1: drizzle-kit failed or the snapshot chain could not be repaired safely.
import { execFileSync } from "node:child_process";
import { mkdtempSync, cpSync, readdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ZERO_ID = "00000000-0000-0000-0000-000000000000";

export function normalizeMigrationSql(sql) {
  let s = String(sql).replace(/\r\n/g, "\n");
  s = s.replace(/-->\s*statement-breakpoint/g, "\n");
  s = s.replace(/\/\*[\s\S]*?\*\//g, " ");
  s = s.replace(/--[^\n]*/g, " ");
  // Idempotent guards do not change the schema diff drizzle-kit prints.
  s = s.replace(/\bif\s+not\s+exists\b/gi, " ");
  s = s.replace(/\bif\s+exists\b/gi, " ");
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/\s*;\s*/g, "; ");
  s = s.replace(/^(; )+/, "");
  s = s.replace(/(; )+$/, "");
  return s;
}

// Start index of the trailing migrations whose normalized SQL equals
// `generatedSql`, or null when no existing migration covers the diff.
export function findCoveringSuffix(generatedSql, migrationSqls) {
  const generated = normalizeMigrationSql(generatedSql);
  if (!generated) return null;
  const norms = migrationSqls.map((sql) => normalizeMigrationSql(sql));
  for (let i = 0; i < norms.length; i++) {
    const combined = norms.slice(i).filter((part) => part.length > 0).join("; ");
    if (combined === generated) return i;
  }
  return null;
}

function snapshotNames(dir) {
  return readdirSync(path.join(dir, "meta")).filter((name) => /^\d+_snapshot\.json$/.test(name));
}

function runDrizzle(args, env) {
  try {
    return execFileSync("pnpm", ["exec", "drizzle-kit", ...args], {
      cwd: pkgDir,
      timeout: 90_000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env },
    });
  } catch (error) {
    const detail = `${error.stdout ?? ""}${error.stderr ?? ""}`;
    throw new Error(`drizzle-kit ${args.join(" ")} failed:\n${detail || error.message}`);
  }
}

function assertUntouched(journalPath, journalBefore, sqlBefore) {
  const journalAfter = readFileSync(journalPath);
  if (!journalAfter.equals(journalBefore)) {
    throw new Error("refusing to continue: meta/_journal.json changed");
  }
  for (const [file, before] of sqlBefore) {
    if (!readFileSync(file).equals(before)) {
      throw new Error(`refusing to continue: ${file} changed`);
    }
  }
}

export function repairMigrationSnapshot(migrationsDir = path.join(pkgDir, "migrations")) {
  const journalPath = path.join(migrationsDir, "meta", "_journal.json");
  const journalBefore = readFileSync(journalPath);
  const journal = JSON.parse(journalBefore.toString("utf8"));
  if (!Array.isArray(journal.entries) || journal.entries.length === 0) {
    console.error("No journal entries. Refusing to invent a migration.");
    return 2;
  }
  const sqlBefore = new Map();
  const migrationSqls = [];
  for (const entry of journal.entries) {
    const file = path.join(migrationsDir, `${entry.tag}.sql`);
    const bytes = readFileSync(file);
    sqlBefore.set(file, bytes);
    migrationSqls.push(bytes.toString("utf8"));
  }

  const tmp = mkdtempSync(path.join(tmpdir(), "drizzle-snapshot-repair-"));
  const out = path.join(tmp, "migrations");
  try {
    cpSync(migrationsDir, out, { recursive: true });
    const beforeSql = readdirSync(out).filter((name) => name.endsWith(".sql"));
    const beforeSnaps = new Set(snapshotNames(out));
    const log = runDrizzle(
      ["generate", "--config", "./drizzle.config.ts", "--name", "snapshot_repair"],
      { DRIZZLE_MIGRATIONS_OUT: path.relative(pkgDir, out) },
    );
    if (!/No schema changes|Your SQL migration file/.test(log)) {
      throw new Error(`drizzle-kit generate did not finish normally:\n${log}`);
    }
    const added = readdirSync(out).filter((name) => name.endsWith(".sql") && !beforeSql.includes(name));
    if (added.length === 0) {
      console.log("Snapshots already match the schema. Nothing to repair.");
      assertUntouched(journalPath, journalBefore, sqlBefore);
      return 3;
    }
    if (added.length !== 1) {
      console.error("Refusing to repair: drizzle-kit produced more than one SQL file.");
      console.error("No migration SQL was written.");
      return 2;
    }
    const generatedSql = readFileSync(path.join(out, added[0]), "utf8");
    const coverFrom = findCoveringSuffix(generatedSql, migrationSqls);
    if (coverFrom === null) {
      console.error("ERROR: schema changes are not covered by an existing migration.");
      console.error("Refusing to create migration SQL. Run `pnpm db:generate` and commit it.");
      console.error("\nMissing SQL would be:\n");
      console.error(generatedSql);
      assertUntouched(journalPath, journalBefore, sqlBefore);
      return 2;
    }

    const createdSnaps = snapshotNames(out).filter((name) => !beforeSnaps.has(name));
    if (createdSnaps.length !== 1) {
      throw new Error(`expected one new snapshot from drizzle-kit, found ${createdSnaps.length}`);
    }
    const generatedRaw = readFileSync(path.join(out, "meta", createdSnaps[0]));
    const generated = JSON.parse(generatedRaw.toString("utf8"));
    if (!generated.id) throw new Error("drizzle-kit snapshot is missing id");

    const last = journal.entries[journal.entries.length - 1];
    const prefix = String(last.tag).split("_")[0];
    if (!/^\d+$/.test(prefix)) throw new Error(`cannot place snapshot for tag ${last.tag}`);
    let expectedPrevId = ZERO_ID;
    if (journal.entries.length > 1) {
      const prev = journal.entries[journal.entries.length - 2];
      const prevPrefix = String(prev.tag).split("_")[0];
      const prevPath = path.join(migrationsDir, "meta", `${prevPrefix}_snapshot.json`);
      if (!existsSync(prevPath)) {
        console.error(`Refusing to repair: ${prevPrefix}_snapshot.json is missing, so prevId cannot be chained.`);
        console.error("No migration SQL was written.");
        assertUntouched(journalPath, journalBefore, sqlBefore);
        return 2;
      }
      expectedPrevId = JSON.parse(readFileSync(prevPath, "utf8")).id;
      if (!expectedPrevId) throw new Error(`${prevPrefix}_snapshot.json is missing id`);
    }

    const dest = path.join(migrationsDir, "meta", `${prefix}_snapshot.json`);
    if (generated.prevId === expectedPrevId) {
      writeFileSync(dest, generatedRaw);
    } else {
      generated.prevId = expectedPrevId;
      writeFileSync(dest, JSON.stringify(generated, null, 2));
    }
    const written = JSON.parse(readFileSync(dest, "utf8"));
    if (written.prevId !== expectedPrevId || !written.id) {
      throw new Error("snapshot id/prevId chain is not valid after repair");
    }
    assertUntouched(journalPath, journalBefore, sqlBefore);
    const covered = journal.entries.slice(coverFrom).map((entry) => entry.tag).join(", ");
    console.log(`Repaired ${path.relative(process.cwd(), dest)} from drizzle-kit.`);
    console.log(`Existing SQL already covers the schema diff: ${covered}`);
    console.log("No migration SQL or journal entry was created or edited.");
    return 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    const dir = process.env.MIGRATIONS_DIR
      ? path.resolve(process.env.MIGRATIONS_DIR)
      : path.join(pkgDir, "migrations");
    process.exit(repairMigrationSnapshot(dir));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
