# Database migrations (Drizzle)

Database changes travel **with the code**, as SQL migration files committed in
`lib/db/migrations/`. The same files run on staging first, then on live:

```
your machine ──► staging branch ──► staging DB (pnpm db:migrate)
                      │ PR merge
                      ▼
                 main branch ──► live DB, ecomm-guru.com (pnpm db:migrate)
```

Each database records what it has applied in `drizzle.__drizzle_migrations`, so a
migration runs exactly once per database. `pnpm db:migrate` applies all pending
migrations in **one transaction**: if anything fails, nothing is applied and the
command exits non-zero, so deploys stop before restarting the app.

## Commands

| Command (repo root) | What it does | Needs DB |
|---|---|---|
| `pnpm db:generate` | Compare `lib/db/src/schema/` with the last migration and write a new `lib/db/migrations/NNNN_*.sql` | no |
| `pnpm db:check` | Fail if the schema code changed without a migration (also runs `drizzle-kit check`) | no |
| `pnpm db:migrate:status` | Show applied / pending migrations; changes nothing | yes |
| `pnpm db:migrate` | Apply pending migrations (single transaction) | yes |
| `pnpm db:baseline` | **One-time** per existing DB: mark `0000_baseline` as already applied | yes |

`DATABASE_URL` selects the database (load it with `set -a; . ./.env; set +a`).

## Developer flow (every schema change)

1. Change the schema in `lib/db/src/schema/*.ts`.
2. `pnpm db:generate --name short_description` (e.g. `add_audit_origin`).
   Read the generated SQL. If it would drop/rename data, edit it by hand
   (e.g. `RENAME COLUMN` instead of drop + add) — before it is merged.
3. Try it on your own local DB: `pnpm db:migrate`.
4. Commit the schema change **and** the new files in `lib/db/migrations/`
   (`NNNN_*.sql`, `meta/NNNN_snapshot.json`, `meta/_journal.json`) in the same commit.
5. Open a PR into `staging`. CI (`.github/workflows/db-migrations.yml`) checks:
   schema has a migration, existing migrations were not edited, and all migrations apply
   cleanly to an empty Postgres 16 (and a second run is a no-op).
6. Merge to `staging` → staging deploy (`deploy.sh` / Replit `post-merge.sh`) runs
   `pnpm db:migrate` before restarting. Test on staging.
7. Merge `staging` into `main` with a PR → on the live server run
   `git pull --ff-only origin main && bash scripts/deploy-live.sh`.
   It runs `pnpm db:migrate` before the PM2 restart and stops if it fails.

Always `git pull` **before** running `deploy.sh` / `deploy-live.sh`. Bash keeps reading the
version of the script that was on disk when it started, so a script updated by a pull that
happens *inside* the run only takes effect on the next run.

### Rules

- Migrations are **append-only**. Never edit or delete a migration that is already on
  `staging`/`main`; add a new one. CI enforces this.
- Data backfills that must run once can also be migrations (`pnpm --filter @workspace/db exec drizzle-kit generate --custom --name backfill_x` creates an empty SQL file to fill in).
- Keep migrations backward compatible when possible (add column → deploy code → later drop
  old column), because migrate runs a moment before the new code starts.

## Never do this on staging or live

- `pnpm --filter @workspace/db run push` / `push-force` (`drizzle-kit push`): changes the DB
  with **no record**, so the next migration can fail or the two DBs drift. Push is only for a
  throw-away local DB of your own.
- Run hand-written SQL (`scripts/sql/*.sql`, `scripts/sync-production-db.sh`,
  `align-production-with-local-schema.sh`, …). These are the legacy tools that caused live
  and staging to drift; `sync-production-db.sh` now refuses on a migrated DB.
- `ALTER TABLE` / `CREATE INDEX` by hand in `psql`.
- Edit code directly on the server (`deploy-live.sh` refuses to run if tracked files are modified).

## One-time setup: baseline the existing databases

Live (`listingauditor_new`) and staging already have the full structure that
`0000_baseline.sql` would create. So they must **not** run 0000 — instead it is marked as
applied with `pnpm db:baseline` (inserts the exact row drizzle's migrator writes:
`hash = sha256(0000_baseline.sql)`, `created_at = journal "when"`). It is idempotent,
refuses on an empty DB, refuses if the table already has other rows (unless `--force`),
and checks the DB really has the baseline tables/columns first.

`0001_reconcile_live_staging.sql` then runs normally on both. It only touches index /
constraint **names** and indexes that drifted between live and staging (all statements are
idempotent, no table or column changes, no data changes):

- creates the 6 native-auth indexes if missing (both already have them);
- adds `UNIQUE (provider, provider_account_id)` on `auth_oauth_identities` (missing on staging);
- renames live's `content_marketplaces_slug_key` / `graphics_product_categories_name_key`
  to Drizzle's `*_unique` names (staging already uses those);
- drops live's duplicate `image_prompt_templates_slug_category_key` (the identical unique
  index `image_prompt_templates_slug_category_uidx` stays).

Verified on scratch PG16 copies of both DBs: after baseline + migrate, live, staging and a
fresh DB built from zero have an identical catalog (columns, types, defaults, constraints,
indexes, enums, sequences).

### Staging (first, after this PR is merged into `staging`)

```bash
cd /root/Listing-Analyzer-Pro
git pull origin staging           # brings lib/db/migrations + scripts (no new packages needed)
set -a; . ./.env; set +a          # DATABASE_URL = staging DB
pnpm db:baseline --dry-run        # shows the row it would insert
pnpm db:baseline                  # one time: marks 0000 as already applied
pnpm db:migrate:status            # expect: pending 0001_reconcile_live_staging only
bash deploy.sh staging            # build, db:migrate (applies 0001), frontend, PM2 restart
```
(If `pnpm` complains, the same scripts run without it: `node lib/db/scripts/baseline.mjs`,
`node lib/db/scripts/migrate.mjs --status`.)

The Replit database used by `post-merge.sh` needs the same `pnpm db:baseline` once,
otherwise `post-merge.sh` stops with "must be baselined first".

### Live (after staging is merged into `main`)

```bash
cd /root/_server-home/projects/Listing-Analyzer-Pro
git status --short --untracked-files=no      # must be empty (put server edits into GitHub first)
git pull --ff-only origin main
set -a; . ./.env; set +a                     # DATABASE_URL = listingauditor_new
pnpm db:baseline --dry-run
pnpm db:baseline                             # one time: marks 0000 as already applied
pnpm db:migrate:status                       # expect: pending 0001_reconcile_live_staging only
bash scripts/deploy-live.sh                  # backup, build, db:migrate (0001), PM2 restart, health check
```

The DB user in `DATABASE_URL` needs `CREATE` on the database (for the `drizzle` schema) —
true when it owns the database.

## Deploy scripts

- `scripts/deploy-live.sh` — live (ecomm-guru.com, branch `main`), run **after** `git pull`.
  It never pulls, stashes or resets. Refuses if the server has modified tracked files or is not
  on `main`; then install (only if `pnpm-lock.yaml` changed) → build (API in place, frontend in
  a side copy so the site keeps serving during the build) → `pg_dump` backup → `db:migrate` →
  switch frontend + PM2 restart → health check (`/api/healthz` and `/`, local and public).
  If anything fails before the restart, the previous build is put back and PM2 is not touched.
  Options: `SKIP_BACKUP=1`, `ALLOW_DIRTY=1`, `FORCE_INSTALL=1` (see the header of the script).
- `deploy.sh` — test.sellerlens.io (defaults to `staging`). Now runs `db:migrate` after the
  build and before switching the frontend / restarting PM2.
- `scripts/post-merge.sh` (Replit) — `db:migrate` instead of `drizzle-kit push`; fails loudly.

## Note: runtime "ensure*" DDL in the API

Some API modules still create tables/indexes at boot (`artifacts/api-server/src/lib/ensure-*.ts`,
e.g. native-auth, image prompt templates, workspace credits). They use `IF NOT EXISTS`, and the
schema code now declares the same names, so they are harmless no-ops on migrated DBs. New
schema objects should be added through migrations only; these helpers can be removed over time.
