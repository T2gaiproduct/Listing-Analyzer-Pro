#!/usr/bin/env bash
# =============================================================================
# deploy-live.sh — LIVE deploy for Listing-Analyzer-Pro (ecomm-guru.com)
#
# Run on the live server AFTER you have done `git pull` on main:
#
#   cd /root/_server-home/projects/Listing-Analyzer-Pro
#   git pull --ff-only origin main
#   bash scripts/deploy-live.sh        # the copy in the repo (same file as /root/deploy-live.sh)
#
# It does NOT pull, stash, reset or checkout anything. It never runs deploy.sh
# (deploy.sh is for the staging server only).
#
# Order: checks -> install (only if lockfile changed) -> build (old build kept
# as a copy; frontend built in a side folder so the site keeps serving) ->
# DB backup -> DB changes -> switch frontend + PM2 restart -> health check.
# If anything fails BEFORE the restart, the old build is put back and the
# running site keeps working on the old code.
#
# Options (environment variables):
#   SKIP_BACKUP=1        skip the pg_dump taken before DB changes (default: take it)
#   SKIP_DB=1            skip all database steps
#   ALLOW_DIRTY=1        continue even if tracked files were edited on the server
#   FORCE_INSTALL=1      run pnpm install even if pnpm-lock.yaml did not change
#   RUN_DATA_BACKFILL=1  (old flow only) also run the data backfills from
#                        sync-production-db.sh — changes data, read the notes first
#   RUN_DRIZZLE_PUSH=1   (old flow only) also run `drizzle-kit push` — may ask to
#                        DROP things; only run it watching the screen
#   MIN_FREE_DISK_GB=5   minimum free disk on / (default 5)
#   MIN_AVAIL_MEM_MB=1500 minimum available RAM before building (default 1500)
#   BACKUP_DIR=/root/db-backups  where pre-deploy dumps go
# =============================================================================
set -Eeuo pipefail

APP_DIR="${APP_DIR:-/root/_server-home/projects/Listing-Analyzer-Pro}"
BRANCH="main"
API_PM2_NAME="listing-auditor-api"
FRONTEND_PM2_NAME="listing-auditor-frontend"
API_PORT=6999
FRONTEND_PORT=7000
SITE_URL="https://ecomm-guru.com"
STATE_DIR="${STATE_DIR:-/root/.listing-analyzer-deploy}"
BACKUP_DIR="${BACKUP_DIR:-/root/db-backups}"
MIN_FREE_DISK_GB="${MIN_FREE_DISK_GB:-5}"
MIN_AVAIL_MEM_MB="${MIN_AVAIL_MEM_MB:-1500}"

API_DIST="artifacts/api-server/dist"
WEB_DIST="artifacts/listing-auditor/dist"
PREV_BUILD="$STATE_DIR/prev-build"
# The frontend is built in a side copy so the live site (vite preview serves
# artifacts/listing-auditor/dist/public straight from disk) keeps working during the build.
# Same depth as artifacts/listing-auditor so its relative node_modules symlinks still resolve;
# not matched by pnpm-workspace.yaml globs.
SIDE_ROOT=".deploy-build"
SIDE_WEB="$SIDE_ROOT/listing-auditor"

# Paths the app itself writes on the server — not code, never block on them.
RUNTIME_PREFIXES=(
  "artifacts/api-server/public/images/"
  "artifacts/api-server/public/images.before-old-server/"
  "public/"
  "ssh/"
)

BUILD_TOUCHED=0      # 1 once we start overwriting dist/
WEB_SWAPPED=0        # 1 once the new frontend replaced dist/public
RESTARTED=0          # 1 once PM2 has been restarted
DB_MODE="skipped"
DB_BACKUP_FILE="(none)"
INSTALL_DONE="no"

log()  { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '    WARN: %s\n' "$*" >&2; }
die()  { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

restore_previous_build() {
  if [[ -d "$PREV_BUILD/api-dist" && -d "$PREV_BUILD/web-dist" ]]; then
    echo "    Putting the previous build back (site keeps running old code)..." >&2
    rm -rf "$API_DIST"
    cp -a "$PREV_BUILD/api-dist" "$API_DIST"
    # The frontend in dist/ is only replaced right before the restart; before that it was never touched.
    if [[ $WEB_SWAPPED -eq 1 ]]; then
      rm -rf "$WEB_DIST"
      cp -a "$PREV_BUILD/web-dist" "$WEB_DIST"
    fi
    echo "    Previous build restored." >&2
  else
    echo "    WARN: no previous build copy found in $PREV_BUILD — dist/ may be half-built." >&2
  fi
}

on_exit() {
  local code=$?
  if [[ $code -ne 0 ]]; then
    echo >&2
    echo "!! Deploy FAILED (exit $code)." >&2
    if [[ $RESTARTED -eq 0 ]]; then
      if [[ $BUILD_TOUCHED -eq 1 ]]; then restore_previous_build; fi
      rm -rf "${APP_DIR:?}/${SIDE_ROOT:?}" 2>/dev/null || true
      echo "!! PM2 was NOT restarted — live is still running the previous code." >&2
    else
      echo "!! PM2 WAS restarted. To go back to the previous build:" >&2
      echo "     cd $APP_DIR" >&2
      echo "     rm -rf $API_DIST $WEB_DIST" >&2
      echo "     cp -a $PREV_BUILD/api-dist $API_DIST && cp -a $PREV_BUILD/web-dist $WEB_DIST" >&2
      echo "     set -a; . ./.env; set +a; pm2 restart $API_PM2_NAME --update-env; pm2 restart $FRONTEND_PM2_NAME" >&2
      echo "   Logs: pm2 logs $API_PM2_NAME --lines 100" >&2
    fi
    if [[ "$DB_BACKUP_FILE" != "(none)" ]]; then
      echo "   DB backup taken before this run: $DB_BACKUP_FILE" >&2
    fi
  fi
}
trap on_exit EXIT

# --------------------------------------------------------------------------
log "0/8 Live deploy — $SITE_URL"
[[ -d "$APP_DIR/.git" || -f "$APP_DIR/.git" ]] || die "$APP_DIR is not a git checkout."
cd "$APP_DIR"
mkdir -p "$STATE_DIR"

# Only one deploy at a time.
exec 9>"$STATE_DIR/deploy.lock"
flock -n 9 || die "Another deploy-live.sh is already running."

CUR_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[[ "$CUR_BRANCH" == "$BRANCH" ]] || die "Server is on branch '$CUR_BRANCH', expected '$BRANCH'. (Not changing it for you.)"
HEAD_SHA="$(git rev-parse HEAD)"
LAST_DEPLOYED="$(cat "$STATE_DIR/last-deployed-commit" 2>/dev/null || echo "unknown")"
info "App dir:          $APP_DIR"
info "Current commit:   $(git log -1 --format='%h %s (%ci)')"
info "Last deployed:    ${LAST_DEPLOYED:0:8}"
if git rev-parse -q --verify "origin/$BRANCH" >/dev/null; then
  if [[ "$(git rev-parse "origin/$BRANCH")" != "$HEAD_SHA" ]]; then
    warn "HEAD is not the same as origin/$BRANCH as of your last fetch/pull ($(git rev-parse --short "origin/$BRANCH")). Did the pull finish?"
  fi
fi
if [[ "$LAST_DEPLOYED" != "unknown" ]] && git cat-file -e "$LAST_DEPLOYED" 2>/dev/null && [[ "$LAST_DEPLOYED" != "$HEAD_SHA" ]]; then
  info "Commits since last deploy:"
  git log --oneline -20 "$LAST_DEPLOYED..HEAD" | sed "s/^/      /"
fi

# --------------------------------------------------------------------------
log "1/8 Checking for code edited directly on the server"
BLOCKING=""
while IFS= read -r line; do
  [[ -z "$line" ]] && continue
  path="${line:3}"; path="${path##* -> }"; path="${path#\"}"; path="${path%\"}"
  skip=0
  for p in "${RUNTIME_PREFIXES[@]}"; do [[ "$path" == "$p"* ]] && skip=1; done
  [[ $skip -eq 0 ]] && BLOCKING+="      $line"$'\n'
done < <(git status --porcelain --untracked-files=no)
UNTRACKED_COUNT="$(git status --porcelain --untracked-files=normal | grep -c '^??' || true)"
if [[ -n "$BLOCKING" ]]; then
  echo "    Tracked files changed on the server (not in GitHub):"
  printf '%s' "$BLOCKING"
  if [[ "${ALLOW_DIRTY:-}" == "1" ]]; then
    warn "ALLOW_DIRTY=1 — continuing. These edits stay as they are and WILL be built into this deploy."
  else
    die "Refusing to deploy with server-side edits. Nothing was stashed or reset.
       Either put the change into GitHub, or re-run with ALLOW_DIRTY=1 if you want to keep it as is."
  fi
else
  info "No tracked files edited on the server."
fi
info "Untracked files/folders (left alone): $UNTRACKED_COUNT"

# --------------------------------------------------------------------------
log "2/8 Checking disk space and memory"
FREE_DISK_GB="$(df -BG --output=avail / | tail -1 | tr -dc '0-9')"
AVAIL_MEM_MB="$(awk '/MemAvailable:/ {printf "%d", $2/1024}' /proc/meminfo)"
SWAP_FREE_MB="$(awk '/SwapFree:/ {printf "%d", $2/1024}' /proc/meminfo)"
info "Free disk on /: ${FREE_DISK_GB}G   Available RAM: ${AVAIL_MEM_MB}MB   Free swap: ${SWAP_FREE_MB}MB"
[[ "$FREE_DISK_GB" -ge "$MIN_FREE_DISK_GB" ]] || die "Less than ${MIN_FREE_DISK_GB}G free on / — free some space first."
[[ "$AVAIL_MEM_MB" -ge "$MIN_AVAIL_MEM_MB" ]] || die "Only ${AVAIL_MEM_MB}MB RAM available (need ${MIN_AVAIL_MEM_MB}MB) — the frontend build would likely be killed (exit 137)."
if [[ "$AVAIL_MEM_MB" -lt 2000 ]]; then warn "RAM is tight; the frontend build may be slow."; fi

# --------------------------------------------------------------------------
log "3/8 Loading .env"
[[ -f "$APP_DIR/.env" ]] || die "$APP_DIR/.env not found."
set -a
# shellcheck disable=SC1091
. "$APP_DIR/.env"
set +a
[[ -n "${DATABASE_URL:-}" ]] || die "DATABASE_URL is not set in .env."
DB_NAME="${DATABASE_URL##*/}"; DB_NAME="${DB_NAME%%\?*}"
info "Database: $DB_NAME   (API PORT from .env: ${PORT:-<unset>})"
[[ "${PORT:-}" == "$API_PORT" ]] || warn "PORT in .env is '${PORT:-}', expected $API_PORT (nginx sends /api to $API_PORT)."
command -v pnpm >/dev/null || die "pnpm not found."
command -v pm2  >/dev/null || die "pm2 not found."

# --------------------------------------------------------------------------
log "4/8 Dependencies"
LOCK_HASH="$(sha256sum pnpm-lock.yaml | cut -d' ' -f1)"
LAST_LOCK_HASH="$(cat "$STATE_DIR/last-lock-hash" 2>/dev/null || true)"
if [[ "${FORCE_INSTALL:-}" == "1" || ! -d node_modules || "$LOCK_HASH" != "$LAST_LOCK_HASH" ]]; then
  if [[ -z "$LAST_LOCK_HASH" ]]; then info "No record of the last install — installing to be safe."
  elif [[ "$LOCK_HASH" != "$LAST_LOCK_HASH" ]]; then info "pnpm-lock.yaml changed since last deploy — installing."
  else info "Install requested."; fi
  PNPM_VERSION="$(pnpm --version)"
  export npm_config_user_agent="pnpm/$PNPM_VERSION"
  INSTALL_LOG="$STATE_DIR/pnpm-install-$(date +%Y%m%d-%H%M%S).log"
  set +e
  pnpm install --frozen-lockfile 2>&1 | tee "$INSTALL_LOG"
  INSTALL_EXIT=${PIPESTATUS[0]}
  set -e
  if [[ $INSTALL_EXIT -ne 0 ]]; then
    # pnpm 10+ exits non-zero with ERR_PNPM_IGNORED_BUILDS when packages that are not in
    # onlyBuiltDependencies have install scripts. Packages are still installed; only those
    # build scripts are skipped (same as every previous deploy). Treat that alone as a warning.
    OTHER_ERRORS="$(grep -oE 'ERR_PNPM_[A-Z_]+' "$INSTALL_LOG" | grep -v '^ERR_PNPM_IGNORED_BUILDS$' | sort -u || true)"
    if grep -q 'ERR_PNPM_IGNORED_BUILDS' "$INSTALL_LOG" && [[ -z "$OTHER_ERRORS" ]]; then
      warn "pnpm reported ERR_PNPM_IGNORED_BUILDS (some packages' build scripts were skipped). Continuing."
      warn "If a build step then fails on a native module, check: pnpm approve-builds"
    else
      die "pnpm install failed (log: $INSTALL_LOG). Nothing was built or restarted."
    fi
  fi
  INSTALL_DONE="yes"
else
  info "pnpm-lock.yaml unchanged since last deploy — skipping install (FORCE_INSTALL=1 to force)."
fi

# --------------------------------------------------------------------------
log "5/8 Building API + frontend (low-memory settings)"
[[ -d "$API_DIST" && -d "$WEB_DIST" ]] || warn "No existing dist/ to keep a copy of."
rm -rf "$PREV_BUILD.tmp"; mkdir -p "$PREV_BUILD.tmp"
[[ -d "$API_DIST" ]] && cp -a "$API_DIST" "$PREV_BUILD.tmp/api-dist"
[[ -d "$WEB_DIST" ]] && cp -a "$WEB_DIST" "$PREV_BUILD.tmp/web-dist"
rm -rf "$PREV_BUILD"; mv "$PREV_BUILD.tmp" "$PREV_BUILD"
info "Copy of the current (running) build kept in $PREV_BUILD"

export VITE_BUILD_LOW_MEMORY=1 VITE_BUILD_ULTRA_LOW_MEMORY=1
export NODE_OPTIONS="--max-old-space-size=1024"
unset VITE_CLERK_PROXY_URL
BUILD_TOUCHED=1
info "Building API..."
pnpm --filter @workspace/api-server run build
info "Building frontend in a side copy ($SIDE_WEB) — the live site keeps serving the old files..."
rm -rf "$SIDE_ROOT"; mkdir -p "$SIDE_ROOT"
cp -a artifacts/listing-auditor "$SIDE_WEB"
rm -rf "$SIDE_WEB/dist"
# Same settings as scripts/build-listing-auditor.sh (the normal `pnpm run build:deploy:frontend`).
(
  cd "$SIDE_WEB"
  export PORT=19145 BASE_PATH=/ NODE_ENV=production
  ./node_modules/.bin/vite build --config vite.config.ts
)
[[ -f "$API_DIST/index.mjs" ]] || die "API bundle missing ($API_DIST/index.mjs)."
[[ -f "$SIDE_WEB/dist/public/index.html" ]] || die "Frontend build missing ($SIDE_WEB/dist/public/index.html)."
info "Build OK (new frontend is switched in right before the PM2 restart)."

# --------------------------------------------------------------------------
log "6/8 Database"
if [[ "${SKIP_DB:-}" == "1" ]]; then
  info "SKIP_DB=1 — no database changes."
else
  command -v psql >/dev/null || die "psql not found."
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -tAc "select 1" >/dev/null || die "Cannot connect to the database."

  if [[ "${SKIP_BACKUP:-}" == "1" ]]; then
    info "SKIP_BACKUP=1 — no pre-deploy dump."
  else
    command -v pg_dump >/dev/null || die "pg_dump not found (set SKIP_BACKUP=1 to deploy without a dump)."
    mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
    DB_SIZE="$(psql "$DATABASE_URL" -tAc "select pg_size_pretty(pg_database_size(current_database()))")"
    DB_BACKUP_FILE="$BACKUP_DIR/${DB_NAME}-pre-deploy-$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD).dump"
    info "Backing up $DB_NAME (size $DB_SIZE) to $DB_BACKUP_FILE ..."
    pg_dump "$DATABASE_URL" -Fc --no-owner -f "$DB_BACKUP_FILE" || { rm -f "$DB_BACKUP_FILE"; DB_BACKUP_FILE="(none)"; die "pg_dump failed."; }
    chmod 600 "$DB_BACKUP_FILE"
    info "Backup done: $(du -h "$DB_BACKUP_FILE" | cut -f1)"
  fi

  if [[ -f lib/db/migrations/meta/_journal.json ]] && grep -q '"db:migrate"' lib/db/package.json; then
    # New flow (after the migrations PR is merged): migration files in the repo.
    DB_MODE="migrations (lib/db/migrations)"
    info "Migration files found — using pnpm db:migrate."
    pnpm --filter @workspace/db run db:migrate:status \
      || die "Migration status check failed. If it says the DB must be baselined, run once:
       pnpm --filter @workspace/db run db:baseline   (see docs/DATABASE-MIGRATIONS.md)"
    pnpm --filter @workspace/db run db:migrate \
      || die "Migration failed — nothing from this run was applied (single transaction)."
  else
    # Old flow (today's main): same SQL staging uses, schema part only.
    DB_MODE="additive SQL (production-schema-upgrade.sql + schema-from-local.sql)"
    info "No migration files yet — applying the additive schema SQL (same files as staging's sync-production-db.sh)."
    # Each file has its own BEGIN/COMMIT, so each one applies fully or not at all.
    info "-> scripts/sql/production-schema-upgrade.sql"
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f scripts/sql/production-schema-upgrade.sql
    if [[ -f scripts/sql/schema-from-local.sql ]]; then
      info "-> scripts/sql/schema-from-local.sql"
      psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f scripts/sql/schema-from-local.sql
    fi

    if [[ "${RUN_DRIZZLE_PUSH:-}" == "1" ]]; then
      [[ -t 0 ]] || die "RUN_DRIZZLE_PUSH=1 needs an interactive terminal (it may ask before dropping things)."
      warn "Running drizzle-kit push. If it asks to DROP or TRUNCATE anything, answer NO and stop."
      pnpm --filter @workspace/db run push
      DB_MODE+=" + drizzle push"
    fi

    if [[ "${RUN_DATA_BACKFILL:-}" == "1" ]]; then
      warn "RUN_DATA_BACKFILL=1 — running data backfills (these change data)."
      psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/production-data-migration.sql
      pnpm --filter @workspace/db run backfill-plan-features || warn "plans.enabled_features backfill failed."
      pnpm run db:sync-default-agents || warn "default agent sync failed."
      DB_MODE+=" + data backfills"
    else
      info "Data backfills skipped (RUN_DATA_BACKFILL=1 to run them). The API runs its own"
      info "ensure-* startup steps (incl. workspace-credit migration) when it restarts."
    fi
  fi
  info "Database step OK."
fi

# --------------------------------------------------------------------------
log "7/8 Restarting PM2"
# API gets the fresh .env (--update-env). The frontend is restarted WITHOUT --update-env:
# its PM2 env has PORT=7000, while .env has PORT=6999 — --update-env here would move the
# frontend onto the API's port.
info "Switching in the new frontend build..."
rm -rf "$WEB_DIST/public.old"
if [[ -d "$WEB_DIST/public" ]]; then mv "$WEB_DIST/public" "$WEB_DIST/public.old"; fi
mkdir -p "$WEB_DIST"
mv "$SIDE_WEB/dist/public" "$WEB_DIST/public"
WEB_SWAPPED=1
rm -rf "$WEB_DIST/public.old" "$SIDE_ROOT"
RESTARTED=1
pm2 restart "$API_PM2_NAME" --update-env
pm2 restart "$FRONTEND_PM2_NAME"

# --------------------------------------------------------------------------
log "8/8 Health check"
ok=0
for i in $(seq 1 15); do
  sleep 4
  api_code="$(curl -s -o "$STATE_DIR/healthz.json" -w '%{http_code}' "http://127.0.0.1:$API_PORT/api/healthz" || true)"
  web_code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$FRONTEND_PORT/" || true)"
  info "try $i: api /api/healthz=$api_code   frontend /=$web_code"
  if [[ "$api_code" == "200" && "$web_code" == "200" ]]; then ok=1; break; fi
done
[[ $ok -eq 1 ]] || die "Health check failed after restart."
if grep -q '"staleProcess":true' "$STATE_DIR/healthz.json" 2>/dev/null; then
  warn "API says staleProcess=true (running build != build on disk). Check: pm2 describe $API_PM2_NAME"
fi
pub_api="$(curl -s -o /dev/null -w '%{http_code}' "$SITE_URL/api/healthz" || true)"
pub_web="$(curl -s -o /dev/null -w '%{http_code}' "$SITE_URL/" || true)"
info "Through nginx: $SITE_URL/api/healthz=$pub_api   $SITE_URL/=$pub_web"
[[ "$pub_api" == "200" && "$pub_web" == "200" ]] || warn "Public URL check not 200 — check nginx/SSL (local checks passed)."

echo "$HEAD_SHA"  > "$STATE_DIR/last-deployed-commit"
echo "$LOCK_HASH" > "$STATE_DIR/last-lock-hash"

echo
echo "=========================================="
echo " LIVE deploy OK"
echo " Commit:        $(git log -1 --format='%h %s')"
echo " Previous:      ${LAST_DEPLOYED:0:8}"
echo " pnpm install:  $INSTALL_DONE"
echo " Database:      $DB_MODE"
echo " DB backup:     $DB_BACKUP_FILE"
echo " Old build:     $PREV_BUILD"
echo " Check:         login, admin, audits, dashboard on $SITE_URL"
echo "=========================================="
