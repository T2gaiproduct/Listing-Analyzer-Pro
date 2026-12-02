> **Database changes:** schema changes now ship as Drizzle migrations — see [docs/DATABASE-MIGRATIONS.md](docs/DATABASE-MIGRATIONS.md). Live deploys use `scripts/deploy-live.sh`. The `sync-production-db.sh` / `drizzle push` steps below are legacy; do not use them on a migrated database.

# Private Server Deployment Guide — ListingAuditor

This guide walks you through deploying the ListingAuditor SaaS platform on your own private server (Ubuntu/Debian VPS, AWS EC2, DigitalOcean Droplet, etc.).

---

## Prerequisites

| Requirement | Version | Notes |
|---|---|---|
| Node.js | 20+ (24 recommended) | Use nvm to install |
| pnpm | 9+ | `npm i -g pnpm` |
| PostgreSQL | 15+ | Can use managed DB (RDS, Supabase, Neon) |
| Nginx | Latest | Reverse proxy |
| PM2 | Latest | Process manager |
| Domain | — | With DNS pointing to your server |
| SSL Certificate | — | Let's Encrypt (free) |

---

## Step 1 — Server Setup

```bash
# Update system
sudo apt update && sudo apt upgrade -y

# Install Node.js 24 via nvm
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
source ~/.bashrc
nvm install 24 && nvm use 24

# Install pnpm (required — do not use `npm install` in the repo root)
npm install -g pnpm@10
pnpm --version   # must be 9+

# Install PM2 (process manager)
npm install -g pm2

# Install Nginx
sudo apt install nginx -y

# Install Certbot (Let's Encrypt SSL)
sudo apt install certbot python3-certbot-nginx -y
```

---

## Step 2 — PostgreSQL Database

### Option A: Local PostgreSQL
```bash
sudo apt install postgresql postgresql-contrib -y
sudo -u postgres psql
CREATE DATABASE listingauditor;
CREATE USER lauser WITH ENCRYPTED PASSWORD 'yourpassword';
GRANT ALL PRIVILEGES ON DATABASE listingauditor TO lauser;
\q
```

### Option B: Managed DB (recommended)
Use [Neon](https://neon.tech), [Supabase](https://supabase.com), or AWS RDS.
Copy the connection string — you'll need it in Step 4.

---

## Step 3 — Clone and Build

```bash
# Clone your repository
git clone https://github.com/YOUR_ORG/listing-auditor.git /opt/listingauditor
cd /opt/listingauditor

# Install dependencies
pnpm install --frozen-lockfile

# Build for production (same as deploy.sh / CI — avoids OOM on small VPS during api-server tsc)
pnpm run build:deploy

# Full monorepo check (optional; needs more RAM — exit 137 = killed/OOM)
# pnpm run build
```

**If `vite build` exits 137 (Killed)** the **kernel** ran out of RAM (not a TypeScript bug). Do this on the VPS:

```bash
cd ~/Listing-Analyzer-Pro
git pull origin staging
sudo bash scripts/ensure-swap-for-build.sh    # once: adds 4G swap if missing
set -a && source .env && set +a
bash deploy.sh staging                        # recommended — builds API + frontend
# or: pnpm run build:deploy
```

The frontend build runs via `scripts/build-listing-auditor.sh` (Rollup `maxParallelFileOps: 1`, **1024MB** Node heap cap, optional single-bundle ultra-low mode). If 137 persists after swap, check `free -h` during build — you need **RAM + swap ≥ ~2.5GB** free for this app’s Vite bundle.

---

## Step 4 — Environment Variables

Create `/opt/listingauditor/.env` (never commit this file):

```env
# Database
DATABASE_URL=postgresql://lauser:yourpassword@localhost:5432/listingauditor

# Clerk Auth — get from dashboard.clerk.com (required until native auth cutover)
CLERK_SECRET_KEY=sk_live_XXXXXXXXXXXXXXXX
CLERK_PUBLISHABLE_KEY=pk_live_XXXXXXXXXXXXXXXX

# Native auth (optional — dual-mode with Clerk; see docs/AUTH-MIGRATION.md)
# NATIVE_AUTH_ENABLED=true
# AUTH_SESSION_SECRET=random_64_char_string
# PUBLIC_APP_URL=https://test.sellerlens.io
# ^ Use the URL users open in the browser for reset/verify emails. If only APP_URL is set to http://IP:7000, emails will contain that IP link.
# GOOGLE_OAUTH_CLIENT_ID=
# GOOGLE_OAUTH_CLIENT_SECRET=
# GOOGLE_OAUTH_REDIRECT_URI=https://yourdomain.com/api/auth/google/callback

# Clerk Proxy (for production white-label)
CLERK_PROXY_URL=https://yourdomain.com/clerk

# Admin user IDs (comma-separated Clerk user IDs)
ADMIN_USER_IDS=user_XXXXXXXX,user_YYYYYYYY

# Dropbox — Excel/CSV export image columns (optional; staging test.sellerlens.io or production)
# Do NOT use the console "Generated access token" (sl.…) on servers — it expires in ~4 hours.
# One-time OAuth → long-lived refresh token:
#   1) Dropbox app: scopes files.content.write + sharing.write; OAuth redirect http://127.0.0.1:53682/
#   2) DROPBOX_APP_KEY=... DROPBOX_APP_SECRET=... node scripts/dropbox-oauth-offline.mjs authorize
#   3) Approve in browser, then: ... node scripts/dropbox-oauth-offline.mjs exchange <code>
#   4) Put refresh token + app key/secret in .env; remove DROPBOX_ACCESS_TOKEN; pm2 restart listing-auditor-api --update-env
DROPBOX_APP_KEY=
DROPBOX_APP_SECRET=
DROPBOX_REFRESH_TOKEN=
DROPBOX_EXPORT_PREFIX=/ecommerce-guru/exports

# OpenAI (via Replit AI Integrations or direct key)
OPENAI_API_KEY=sk-XXXXXXXXXXXXXXXX

# Session secret (random 32+ char string)
SESSION_SECRET=change_me_to_a_random_64_char_string_here

# Node env
NODE_ENV=production
PORT=8080

# eBay OAuth (Marketplaces → Connect with eBay). Use Sandbox first; add Production when going live.
# RuName values come from developer.ebay.com → your app → User Tokens (not the raw callback URL string).
EBAY_OAUTH_DEFAULT_ENV=sandbox
EBAY_SANDBOX_CLIENT_ID=
EBAY_SANDBOX_CLIENT_SECRET=
EBAY_SANDBOX_RUNAME=
# Required for GetMyeBaySelling / listing import (Developer Portal → Application keys; Cert ID ≠ client secret)
EBAY_SANDBOX_DEV_ID=
EBAY_SANDBOX_CERT_ID=
EBAY_PRODUCTION_CLIENT_ID=
EBAY_PRODUCTION_CLIENT_SECRET=
EBAY_PRODUCTION_RUNAME=
EBAY_PRODUCTION_DEV_ID=
EBAY_PRODUCTION_CERT_ID=
# Optional: space-separated extra OAuth scope URLs (only if enabled on your eBay production keyset).
# Example after eBay approves finances: EBAY_OAUTH_EXTRA_SCOPES=https://api.ebay.com/oauth/api_scope/sell.finances
# EBAY_OAUTH_EXTRA_SCOPES=
# eBay Marketplace Account Deletion notification (public GET/POST — no Clerk auth)
# Register https://<your-domain>/api/ebay/marketplace-account-deletion in eBay Developer Portal.
# GET challenge hash uses: challenge_code + token + endpoint URL (must match the registered URL).
EBAY_MARKETPLACE_DELETION_VERIFICATION_TOKEN=
# Optional; defaults to https://test.sellerlens.io/api/ebay/marketplace-account-deletion
# Set on production to e.g. https://sellerlens.io/api/ebay/marketplace-account-deletion
EBAY_MARKETPLACE_DELETION_ENDPOINT=

# Walmart OAuth (Marketplaces → Connect with Walmart). Register Auth Callback URL in Walmart Developer Portal:
# https://<your-domain>/api/walmart/oauth/callback
# WALMART_OAUTH_DEFAULT_ENV selects sandbox vs production credentials (default: production if unset).
WALMART_OAUTH_DEFAULT_ENV=sandbox
WALMART_SANDBOX_CLIENT_ID=
WALMART_SANDBOX_CLIENT_SECRET=
WALMART_PRODUCTION_CLIENT_ID=
WALMART_PRODUCTION_CLIENT_SECRET=
# Sandbox OAuth: Walmart docs use login.sandbox.account.wal-mart.com — that host often has no public DNS (browser NXDOMAIN).
# Option A — use production login host with sandbox client ID (if Walmart allows for your app):
# WALMART_SANDBOX_USE_PRODUCTION_LOGIN=true
# Option B — override authorize URL explicitly:
# WALMART_SANDBOX_OAUTH_AUTHORIZE_URL=https://login.account.wal-mart.com/authorize
# Register App Login URL in Walmart portal: https://<your-domain>/marketplaces (handles ?walmartCallbackUri=… from Simulate app connect).
# Authorize redirect must include scope (default openId). Override if your app registration lists different scopes:
# WALMART_OAUTH_SCOPE=openId
```

Walmart (and eBay) OAuth vars must be in the **same env PM2 uses** (ecosystem file or shell that starts `listing-auditor-api`). Exporting them only in an SSH session does not update a running PM2 process. After changing env: `pm2 restart listing-auditor-api --update-env` (if your ecosystem injects env) or restart from the script that loads `.env`. Verify: `curl -s https://<your-domain>/api/healthz` → `walmartOAuth.connectReady` should be `true`.

---

## Step 5 — Run DB Migrations

**Recommended — one command (schema + data backfill + verify)**

Back up the database first, then from the repo root:

```bash
cd /opt/listingauditor
export DATABASE_URL="postgresql://..."   # production connection string
bash scripts/sync-production-db.sh
```

This runs:

1. `scripts/sql/production-schema-upgrade.sql` — reviewed additive upgrades
2. `scripts/sql/schema-from-local.sql` — full additive snapshot of local tables/columns (regenerate with `bash scripts/generate-additive-schema-from-local.sh`)
3. `pnpm --filter @workspace/db run push` (Drizzle schema from `lib/db/src/schema/`)
4. `scripts/sql/production-data-migration.sql` — workspace credit pool rows + `member_credits` workspace scope backfill
5. `scripts/verify-production-readiness.sh`

Then restart the API (`pm2 restart listing-auditor-api`). Boot also runs `ensureWorkspaceCreditsMigrated`, but the SQL data step aligns production before restart.

**Archive retention (30 days)** — schedule a daily cron on the server (after `DATABASE_URL` is in `.env`):

```bash
# crontab -e
0 3 * * * cd /root/Listing-Analyzer-Pro && bash scripts/purge-expired-archive.sh >> /var/log/listingauditor-purge-archive.log 2>&1
```

This permanently deletes archive items older than 30 days and sends in-app/email notices (respecting user notification preferences under **Projects**).

**Option A — Drizzle push only**

```bash
cd /opt/listingauditor
pnpm --filter @workspace/db run push
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/production-data-migration.sql
```

**Option B — Reviewed SQL scripts (when push cannot run on the host)**

```bash
cd /opt/listingauditor
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/production-schema-upgrade.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/schema-from-local.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/production-data-migration.sql
```

All scripts are additive / idempotent (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`). Schema source of truth remains `lib/db/src/schema/`.

---

## Step 6 — Build the Frontend

```bash
cd /opt/listingauditor

# Set build-time env vars for Vite
export VITE_CLERK_PUBLISHABLE_KEY=pk_live_XXXXXXXXXXXXXXXX
export VITE_ADMIN_USER_IDS=user_XXXXXXXX,user_YYYYYYYY
export BASE_URL=/

# Build frontend static files
pnpm --filter @workspace/listing-auditor run build
# Output goes to: artifacts/listing-auditor/dist/
```

---

## Step 7 — Start the API Server with PM2

```bash
cd /opt/listingauditor/artifacts/api-server

# Load env and start
cd /path/to/Listing-Analyzer-Pro
set -a && source .env && set +a
cd artifacts/api-server
pm2 start dist/index.mjs --name "listing-auditor-api" --node-args="--enable-source-maps" --update-env

# Save PM2 config so it restarts on reboot
pm2 save
pm2 startup
# Follow the command it prints to register the startup hook
```

---

## Step 8 — Configure Nginx

Create `/etc/nginx/sites-available/listingauditor`:

```nginx
server {
    listen 80;
    server_name yourdomain.com www.yourdomain.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name yourdomain.com www.yourdomain.com;

    ssl_certificate /etc/letsencrypt/live/yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/yourdomain.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;

    # Serve frontend static files (Vite build output)
    root /opt/listingauditor/artifacts/listing-auditor/dist/public;
    index index.html;

    # API proxy → Express server
    location /api/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        client_max_body_size 100m;
    }

    # Optional: longer window just for URL Generator ZIP accept (job continues in API memory)
    location = /api/url-generator/export {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        client_max_body_size 100m;
    }

    # Clerk proxy (production white-label)
    location /clerk/ {
        proxy_pass https://clerk.yourdomain.com/;
        proxy_set_header Host clerk.yourdomain.com;
        proxy_ssl_server_name on;
    }

    # SPA cache rules (also in deploy/nginx/spa-cache-locations.conf)
    include /opt/listingauditor/deploy/nginx/spa-cache-locations.conf;

    # SPA fallback — serve index.html for document routes only
    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

After `git pull`, apply or refresh the cache include on an existing server:

```bash
cd /opt/listingauditor
git pull origin main
sudo bash scripts/apply-production-nginx-cache.sh
bash scripts/verify-nginx-spa-cache.sh http://127.0.0.1
# or: bash scripts/verify-nginx-spa-cache.sh https://sellerlens.io
```

```bash
# Enable the site
sudo ln -s /etc/nginx/sites-available/listingauditor /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

# Get SSL certificate
sudo certbot --nginx -d yourdomain.com -d www.yourdomain.com
```

---

## Step 9 — Clerk Production Setup

1. Go to [dashboard.clerk.com](https://dashboard.clerk.com) → your app → **API Keys**
2. Switch from Development to **Production** instance
3. Set your production domain in Clerk settings
4. Update `CLERK_SECRET_KEY` and `VITE_CLERK_PUBLISHABLE_KEY` with the **live** keys (`sk_live_` / `pk_live_`)
5. Under **Domains**, add `yourdomain.com` as an allowed origin

---

## Step 10 — Verify Deployment

```bash
# Check API is responding
curl https://yourdomain.com/api/healthz

# Check PM2 status
pm2 status

# View API logs
pm2 logs listing-auditor-api --lines 50

# Check Nginx
sudo systemctl status nginx
```

---

## Updating the App

```bash
cd /opt/listingauditor

# Pull latest code
git pull origin main

# Install any new deps
pnpm install --frozen-lockfile

# Rebuild
pnpm run build
pnpm --filter @workspace/listing-auditor run build

# Sync production DB with local schema + workspace credit data
bash scripts/sync-production-db.sh

# Restart API
pm2 restart listing-auditor-api
```

---

## Admin Access After Deployment

### Option A — Native email/password (custom sign-in)

On the server (password is **not** stored in git):

```bash
cd /path/to/Listing-Analyzer-Pro
export DATABASE_URL='postgresql://...'
bash scripts/replace-native-super-admin.sh 'you@company.com' 'YourStrongPassword'
```

Set **only** the printed `user_…` id in API `.env` and frontend build env, enable native auth, rebuild, restart:

```bash
ADMIN_USER_IDS=user_XXXXXXXX
VITE_ADMIN_USER_IDS=user_XXXXXXXX
NATIVE_AUTH_ENABLED=true
AUTH_SESSION_SECRET=<long-random-secret>
VITE_AUTH_PROVIDER=native
```

Remove all previous `ADMIN_USER_IDS` / `VITE_ADMIN_USER_IDS` entries so old admins lose `/admin` access.

### Option B — Clerk sign-in (default)

1. Sign up at `https://yourdomain.com/sign-up` with your admin email
2. Find your Clerk User ID in [dashboard.clerk.com](https://dashboard.clerk.com) → Users → click your user → copy the `user_XXXXXXXX` ID
3. Add it to `ADMIN_USER_IDS` in your `.env` file and rebuild/restart
4. Visit `https://yourdomain.com/admin` to access the Super Admin Panel

---

## Troubleshooting

| Issue | Fix |
|---|---|
| API 502 | PM2 crashed — run `pm2 logs` to see the error |
| Blank page | Check `dist/` was built, Nginx root path is correct |
| Clerk auth failing | Ensure production keys are set, domain is whitelisted in Clerk |
| Blank sign-in / `invalid secret key` on `/api/__clerk` | `CLERK_SECRET_KEY` must match `VITE_CLERK_PUBLISHABLE_KEY` (same Clerk instance). Run `bash scripts/verify-clerk-proxy.sh https://sellerlens.io`. **Dev keys (`pk_test_`) cannot use the Clerk proxy** — deploy latest frontend (skips proxy for `pk_test_`). For live traffic use **production** Clerk keys (`pk_live_` / `sk_live_`), set `proxy_url` to `https://sellerlens.io/api/__clerk` on the **production** Clerk instance (`bash scripts/fix-clerk-production-proxy.sh`), then rebuild and restart. |
| Google sign-in redirects to Cloudflare / wrong host (IP-only deploy) | Set `APP_URL=http://YOUR.IP` (no trailing path). **Do not** set `CLOUDFLARE_TUNNEL_PUBLIC_URL` on production. Point Clerk `proxy_url` at your real origin: `bash scripts/fix-clerk-production-proxy.sh http://103.174.102.70` (use your IP). Rebuild frontend **without** `VITE_CLERK_PROXY_URL` unless it matches that same origin. In Clerk Dashboard add allowed origins / redirect URLs for `http://YOUR.IP` and `/sso-callback`. Remove any `*.trycloudflare.com` proxy_url left from dev. |
| DB connection refused | Check `DATABASE_URL` format and firewall rules |
| `column "login_email" does not exist` | Run Step 5 Option B SQL script or `pnpm --filter @workspace/db run push` |
| `workspace_members` errors | Same — production needs workspace RBAC schema (Step 5) |
| Workspace pool / member credits 404 | Run `bash scripts/sync-production-db.sh` then restart API |
| `member_credits` missing `workspace_id` | Run `scripts/sql/production-data-migration.sql` |
| "Port already in use" | `pm2 delete all && pm2 start ...` |

---

## Security Checklist

- [ ] `.env` file permissions: `chmod 600 .env`
- [ ] Firewall: only ports 22, 80, 443 open (`ufw allow ...`)
- [ ] PostgreSQL not exposed externally (bind to localhost)
- [ ] `SESSION_SECRET` is a unique 64-char random string
- [ ] Clerk using production (live) keys
- [ ] Regular DB backups configured (pg_dump cron or managed DB backups)
