#!/usr/bin/env node
// One-time: mark the baseline migration (0000) as ALREADY APPLIED on an existing database
// that already has that structure (live + staging). Writes exactly the row drizzle's migrator
// writes: drizzle.__drizzle_migrations(hash = sha256(file), created_at = journal "when").
// Changes nothing else. Idempotent: re-running is a no-op.
// Refuses if the table already has other rows (use --force to add anyway).
// Usage: DATABASE_URL=... pnpm db:baseline [--dry-run] [--force] [--tag 0000_baseline]
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(here, "../migrations");
const args = process.argv.slice(2).filter((a) => a !== "--"); // pnpm 11+ passes a literal "--" through
const force = args.includes("--force");
const dryRun = args.includes("--dry-run");
const tagIdx = args.indexOf("--tag");
const tag = tagIdx >= 0 ? args[tagIdx + 1] : "0000_baseline";

if (!process.env.DATABASE_URL) {
  console.error("ERROR: DATABASE_URL is not set.");
  process.exit(1);
}
const journal = JSON.parse(readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8"));
const entry = journal.entries.find((e) => e.tag === tag);
if (!entry) {
  console.error(`ERROR: ${tag} not found in migrations/meta/_journal.json`);
  process.exit(1);
}
const hash = createHash("sha256").update(readFileSync(path.join(migrationsFolder, `${tag}.sql`)).toString()).digest("hex");

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  // Sanity: the database must already contain the app schema (otherwise run db:migrate instead).
  const chk = await client.query(`
    select
      (select count(*)::int from information_schema.tables where table_schema='public' and table_name in ('audits','user_profiles','ai_skills','ai_skill_types','audit_content_variants')) as core_tables,
      (select count(*)::int from information_schema.columns where table_schema='public' and table_name='audits' and column_name in ('project_origin','import_marketplace')) as audit_cols`);
  const { core_tables, audit_cols } = chk.rows[0];
  if (core_tables === 0) {
    console.error("ERROR: empty database — do not baseline. Run `pnpm db:migrate` to build it from zero.");
    process.exit(2);
  }
  if ((core_tables < 5 || audit_cols < 2) && !force) {
    console.error(`ERROR: database does not look like the baseline schema (core tables ${core_tables}/5, audits cols ${audit_cols}/2).`);
    console.error("       Bring it up to the staging schema first, or pass --force if you are sure.");
    process.exit(2);
  }

  const exists = await client.query(`select to_regclass('drizzle.__drizzle_migrations') as t`);
  const rows = exists.rows[0].t
    ? (await client.query(`select id, hash, created_at from drizzle.__drizzle_migrations order by created_at`)).rows
    : [];
  if (rows.some((r) => r.hash === hash && Number(r.created_at) === entry.when)) {
    console.log(`==> ${tag} already marked as applied. Nothing to do.`);
    process.exit(0);
  }
  if (rows.length > 0 && !force) {
    console.error(`ERROR: drizzle.__drizzle_migrations already has ${rows.length} row(s); refusing. Use --force to add the baseline row anyway.`);
    for (const r of rows) console.error(`       id=${r.id} created_at=${r.created_at} hash=${r.hash}`);
    process.exit(3);
  }
  console.log(`==> Marking ${tag} as applied: created_at=${entry.when} hash=${hash}`);
  if (dryRun) {
    console.log("    --dry-run: no changes made.");
    process.exit(0);
  }
  await client.query("begin");
  await client.query(`create schema if not exists drizzle`);
  await client.query(`create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`);
  await client.query(`insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)`, [hash, entry.when]);
  await client.query("commit");
  console.log("==> Done. Next: pnpm db:migrate:status   (should list only migrations after the baseline)");
} catch (err) {
  try { await client.query("rollback"); } catch {}
  console.error("ERROR:", err?.message ?? err);
  process.exitCode = 1;
} finally {
  await client.end();
}
