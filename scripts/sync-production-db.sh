#!/usr/bin/env bash
# Align production PostgreSQL with local Drizzle schema + workspace credit data backfill.
#
# Usage (on production host or with production DATABASE_URL):
#   export DATABASE_URL="postgresql://..."
#   bash scripts/sync-production-db.sh
#
# Options:
#   SKIP_PUSH=1     — skip drizzle push after SQL schema (SQL-only mode)
#   SKIP_DATA=1     — skip data backfill SQL
#   SKIP_VERIFY=1   — skip readiness checks
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

DATABASE_URL="${DATABASE_URL:-${PRODUCTION_DATABASE_URL:-}}"
DATABASE_URL="${DATABASE_URL:?Set DATABASE_URL to the production connection string}"

# DEPRECATED: schema changes now ship as Drizzle migrations (pnpm db:migrate,
# docs/DATABASE-MIGRATIONS.md). Running hand SQL + drizzle push on a migrated database
# recreates the drift that broke live, so refuse unless explicitly overridden.
if [[ "${ALLOW_LEGACY_SYNC:-}" != "1" ]] && \
   [[ "$(psql "$DATABASE_URL" -Atc "select to_regclass('drizzle.__drizzle_migrations') is not null" 2>/dev/null || true)" == "t" ]]; then
  echo "ERROR: this database uses Drizzle migrations. Use: pnpm db:migrate" >&2
  echo "       (Override only if you really mean it: ALLOW_LEGACY_SYNC=1)" >&2
  exit 1
fi

echo "==> Production DB sync"
echo "    Database: ${DATABASE_URL%%@*}@..." # hide password in host part only

echo "==> Additive SQL schema (scripts/sql/production-schema-upgrade.sql)"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/production-schema-upgrade.sql

if [[ -f scripts/sql/schema-from-local.sql ]]; then
  echo "==> Additive SQL from local snapshot (scripts/sql/schema-from-local.sql)"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/schema-from-local.sql
fi

if [[ "${SKIP_PUSH:-}" != "1" ]]; then
  echo "==> Drizzle push (align with lib/db/src/schema/)"
  set +e
  PUSH_LOG="$(mktemp)"
  DATABASE_URL="$DATABASE_URL" pnpm --filter @workspace/db run push 2>&1 | tee "$PUSH_LOG"
  PUSH_EXIT=${PIPESTATUS[0]}
  set -e
  if [[ "$PUSH_EXIT" -eq 0 ]] && ! grep -qE "Cannot find module|MODULE_NOT_FOUND" "$PUSH_LOG"; then
    echo "    drizzle push OK"
  else
    echo "    WARN: drizzle push failed — additive SQL above should still cover production; check logs"
  fi
  rm -f "$PUSH_LOG"
fi

if [[ "${SKIP_DATA:-}" != "1" ]]; then
  echo "==> Data backfill (workspace credits + plan credit columns from allocations)"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/production-data-migration.sql

  echo "==> Backfill plans.enabled_features for legacy plan names"
  DATABASE_URL="$DATABASE_URL" pnpm --filter @workspace/db run backfill-plan-features || {
    echo "    WARN: enabled_features backfill failed — run manually after schema sync"
  }

  echo "==> Default SellerLens agents (templates → all workspaces)"
  DATABASE_URL="$DATABASE_URL" pnpm run db:sync-default-agents || {
    echo "    WARN: default agent sync failed — run: pnpm run db:sync-default-agents"
  }
else
  echo "==> SKIP_DATA=1 — data backfill skipped (API boot will run ensureWorkspaceCreditsMigrated)"
fi

if [[ "${SKIP_VERIFY:-}" != "1" ]]; then
  echo "==> Verification"
  bash scripts/verify-production-readiness.sh
fi

echo "==> Done. Restart the API: pm2 restart listing-auditor-api"
