#!/usr/bin/env node
// Apply pending Drizzle migrations from lib/db/migrations to $DATABASE_URL.
// - Applies ALL pending migrations in ONE transaction: on any error nothing is applied
//   and the process exits non-zero (deploys must stop).
// - Tracks applied migrations in drizzle.__drizzle_migrations (same as drizzle-kit migrate).
// Usage: pnpm db:migrate            (apply)
//        pnpm db:migrate --status   (list applied / pending, change nothing)
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(here, "../migrations");
const statusOnly = process.argv.includes("--status");

if (!process.env.DATABASE_URL) {
  console.error("ERROR: DATABASE_URL is not set.");
  process.exit(1);
}

const journal = JSON.parse(readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8"));
const local = journal.entries.map((e) => ({
  tag: e.tag,
  when: e.when,
  hash: createHash("sha256").update(readFileSync(path.join(migrationsFolder, `${e.tag}.sql`)).toString()).digest("hex"),
}));

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
// Display only. Never let an unusual-but-valid URL (socket host, odd password chars) stop a deploy.
let dbName = "(unknown)";
try {
  dbName = new URL(process.env.DATABASE_URL.replace(/^postgres(ql)?:/, "http:")).pathname.slice(1) || "(default)";
} catch {
  dbName = (process.env.DATABASE_URL.split("/").pop() || "(unknown)").split("?")[0];
}

async function lastApplied(client) {
  const t = await client.query(`select to_regclass('drizzle.__drizzle_migrations') as t`);
  if (!t.rows[0].t) return { rows: [], last: null };
  const r = await client.query(`select id, hash, created_at from drizzle.__drizzle_migrations order by created_at`);
  return { rows: r.rows, last: r.rows.length ? Number(r.rows[r.rows.length - 1].created_at) : null };
}

try {
  const client = await pool.connect();
  const before = await lastApplied(client);
  client.release();
  const pending = local.filter((m) => before.last === null || before.last < m.when);
  console.log(`==> Database: ${dbName}`);
  console.log(`    applied rows: ${before.rows.length}, local migrations: ${local.length}, pending: ${pending.length}`);
  for (const m of pending) console.log(`    pending: ${m.tag}`);
  // Warn if an applied migration file was edited after it ran (hash mismatch).
  for (const row of before.rows) {
    const m = local.find((l) => l.when === Number(row.created_at));
    if (m && m.hash !== row.hash && !(row.hash || "").startsWith("baseline:")) {
      console.warn(`WARN: ${m.tag} was applied with a different file hash (file edited after it ran?)`);
    }
  }
  // Out-of-order guard: drizzle only applies files whose journal "when" is NEWER than the last
  // applied one, and silently skips older ones. That happens when a migration generated on an
  // older branch is merged after a newer one was already deployed. Stop instead of skipping it.
  const appliedWhens = new Set(before.rows.map((r) => Number(r.created_at)));
  const skipped = before.last === null ? [] : local.filter((m) => m.when <= before.last && !appliedWhens.has(m.when));
  if (skipped.length) {
    console.error("ERROR: these migrations are older than the last applied one and would be SKIPPED:");
    for (const m of skipped) console.error(`       ${m.tag} (when=${m.when})`);
    console.error("       Fix in the code (not on the server): delete that migration file + its journal entry and");
    console.error("       snapshot, run `pnpm db:generate` again so it gets a new number/time, commit, redeploy.");
    process.exit(3);
  }
  if (before.rows.length === 0 && pending.length === local.length) {
    const t = await pool.query(`select count(*)::int as n from information_schema.tables where table_schema='public' and table_name='audits'`);
    if (t.rows[0].n > 0) {
      console.error("ERROR: this database already has tables (public.audits exists) but no migrations recorded.");
      console.error("       It must be baselined first: pnpm db:baseline  (see docs/DATABASE-MIGRATIONS.md)");
      process.exit(2);
    }
  }
  if (statusOnly) process.exit(0);
  // pgvector is required for Business Advisor chat embeddings (Option 2).
  // Package must be installed on the host (e.g. postgresql-16-pgvector); this only enables it.
  try {
    await pool.query("CREATE EXTENSION IF NOT EXISTS vector");
    console.log("==> Extension vector: OK");
  } catch (extErr) {
    console.warn(
      "WARN: CREATE EXTENSION vector failed — install postgresql-*-pgvector on the DB host if Business Advisor embeddings are needed.",
    );
    console.warn(`      ${extErr?.message ?? extErr}`);
  }
  if (pending.length === 0) {
    console.log("==> Nothing to migrate.");
  } else {
    await migrate(drizzle(pool), { migrationsFolder, migrationsSchema: "drizzle", migrationsTable: "__drizzle_migrations" });
    console.log(`==> Applied ${pending.length} migration(s).`);
  }
} catch (err) {
  console.error("ERROR: migration failed — nothing from this run was applied (single transaction).");
  console.error(err?.message ?? err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
