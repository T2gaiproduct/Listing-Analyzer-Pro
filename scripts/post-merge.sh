#!/bin/bash
# Replit post-merge hook. Database changes come ONLY from committed migrations
# (lib/db/migrations). If migrate fails, this script fails — it must never be ignored.
set -euo pipefail
pnpm install --frozen-lockfile
echo "==> Applying database migrations (pnpm db:migrate)..."
if ! pnpm run db:migrate; then
  echo "ERROR: database migration FAILED — the database was NOT changed (single transaction)." >&2
  echo "       Fix the migration before running the new code. See docs/DATABASE-MIGRATIONS.md" >&2
  exit 1
fi
pnpm --filter @workspace/api-server run build
