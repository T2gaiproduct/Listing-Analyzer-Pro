#!/usr/bin/env bash
# Deploy LIVE (ecomm-guru.com) from origin/main.
#
#   bash scripts/deploy-live.sh            # normal deploy
#   bash scripts/deploy-live.sh --force    # allow origin/main != origin/staging, allow non-fast-forward main
#
# Order: safety checks -> pull main -> install -> build -> DB migrations -> PM2 restart -> health check.
# If anything fails before the restart, the running site keeps the previous build and the DB is
# unchanged (migrations run in one transaction). See docs/DATABASE-MIGRATIONS.md.
set -Eeuo pipefail

APP_DIR="${APP_DIR:-/root/_server-home/projects/Listing-Analyzer-Pro}"
BRANCH="main"
API_PM2_NAME="listing-auditor-api"
FRONTEND_PM2_NAME="listing-auditor-frontend"
SITE_URL="https://ecomm-guru.com"
FORCE=0

for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

# Runtime paths the app writes to on the server (same list as deploy.sh); not code.
RUNTIME_PREFIXES=(
  "artifacts/api-server/public/images/"
  "artifacts/api-server/public/images.before-old-server/"
  "public/"
  "ssh/"
)

cd "$APP_DIR"
echo "=========================================="
echo " LIVE deploy: $SITE_URL  (branch $BRANCH)"
echo " App dir: $APP_DIR"
echo "=========================================="

echo "==> 1/8 Checking for edits made directly on the server (modified tracked files)..."
BLOCKING=""
while IFS= read -r line; do
  [[ -z "$line" ]] && continue
  path="${line:3}"; path="${path##* -> }"; path="${path#\"}"; path="${path%\"}"
  skip=0
  for p in "${RUNTIME_PREFIXES[@]}"; do [[ "$path" == "$p"* ]] && skip=1; done
  [[ $skip -eq 0 ]] && BLOCKING+="$line"$'\n'
done < <(git status --porcelain --untracked-files=no)
if [[ -n "$BLOCKING" ]]; then
  echo "ERROR: The server has modified tracked files. Code must come from GitHub only."
  printf '%s' "$BLOCKING"
  echo "       Put the change in GitHub (staging -> main), or set it aside with:"
  echo "       git stash push -m \"server-edit-\$(date +%F)\" -- <file>"
  exit 1
fi
echo "    clean."

echo "==> 2/8 Fetching origin..."
git fetch origin --prune

echo "==> 3/8 Checking origin/main has the same content as origin/staging..."
if git diff --quiet origin/main origin/staging; then
  echo "    origin/main == origin/staging (content)."
elif [[ $FORCE -eq 1 ]]; then
  echo "    WARN: origin/main differs from origin/staging — continuing because of --force:"
  git diff --stat origin/main origin/staging | tail -5
else
  echo "ERROR: origin/main and origin/staging differ. Merge staging into main first (PR), or use --force."
  git diff --stat origin/main origin/staging | tail -15
  exit 1
fi

PREV_COMMIT="$(git rev-parse HEAD)"
echo "==> 4/8 Updating code to origin/$BRANCH (current: $(git log -1 --format='%h %s'))..."
git checkout "$BRANCH"
if ! git merge --ff-only "origin/$BRANCH"; then
  if [[ $FORCE -eq 1 ]]; then
    echo "    Not a fast-forward (main was rewritten?) — --force: git reset --keep origin/$BRANCH"
    git reset --keep "origin/$BRANCH"
  else
    echo "ERROR: local $BRANCH cannot fast-forward to origin/$BRANCH. Re-run with --force to reset to origin/$BRANCH."
    exit 1
  fi
fi
echo "    now: $(git log -1 --format='%h %s')   (previous: ${PREV_COMMIT:0:8})"

echo "==> Loading .env..."
if [[ ! -f "$APP_DIR/.env" ]]; then echo "ERROR: $APP_DIR/.env not found."; exit 1; fi
set -a
# shellcheck disable=SC1091
. "$APP_DIR/.env"
set +a
if [[ -z "${DATABASE_URL:-}" ]]; then echo "ERROR: DATABASE_URL is not set in .env."; exit 1; fi
echo "    DATABASE_URL database: ${DATABASE_URL##*/}" | sed 's/?.*//'

echo "==> 5/8 Installing dependencies..."
export npm_config_user_agent="pnpm/$(pnpm --version)"
pnpm install --frozen-lockfile

echo "==> 6/8 Building API + frontend..."
export VITE_BUILD_LOW_MEMORY=1 VITE_BUILD_ULTRA_LOW_MEMORY=1
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=1024}"
unset VITE_CLERK_PROXY_URL
pnpm --filter @workspace/api-server run build
pnpm run build:deploy:frontend
[[ -f artifacts/api-server/dist/index.mjs ]] || { echo "ERROR: API bundle missing (artifacts/api-server/dist/index.mjs)."; exit 1; }
[[ -f artifacts/listing-auditor/dist/public/index.html ]] || { echo "ERROR: frontend build missing (artifacts/listing-auditor/dist/public/index.html)."; exit 1; }

echo "==> 7/8 Applying database migrations..."
pnpm run db:migrate:status
if ! pnpm run db:migrate; then
  echo "ERROR: Database migration FAILED — nothing from this run was applied. NOT restarting."
  echo "       Live still runs the previous process (note: dist/ on disk is now the new build;"
  echo "       a PM2 restart before fixing this would load it). To go back: git checkout $PREV_COMMIT && rebuild."
  exit 1
fi

echo "==> 8/8 Restarting PM2 and checking health..."
pm2 restart "$API_PM2_NAME" --update-env
pm2 restart "$FRONTEND_PM2_NAME" --update-env

ok=0
for i in $(seq 1 12); do
  sleep 5
  api="$(curl -s -o /dev/null -w '%{http_code}' "$SITE_URL/api/healthz" || true)"
  web="$(curl -s -o /dev/null -w '%{http_code}' "$SITE_URL/" || true)"
  echo "    try $i: /api/healthz=$api  /=$web"
  if [[ "$api" == "200" && "$web" == "200" ]]; then ok=1; break; fi
done
if [[ $ok -ne 1 ]]; then
  echo "ERROR: health check failed. Check: pm2 logs $API_PM2_NAME --lines 100"
  echo "       Code rollback: git checkout $PREV_COMMIT, rebuild, pm2 restart (migrations are not auto-reverted)."
  exit 1
fi

echo "=========================================="
echo " LIVE deploy OK: $(git log -1 --format='%h %s')"
echo " Previous commit: ${PREV_COMMIT:0:8}"
echo "=========================================="
