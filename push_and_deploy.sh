#!/usr/bin/env bash
set -Eeuo pipefail
export TZ="${TZ:-Asia/Dhaka}"

APP_DIR="${APP_DIR:-/opt/isp/isp-billing}"
BRANCH="${BRANCH:-main}"
REMOTE="${REMOTE:-origin}"
READY="${READY:-/opt/isp/backups/ready}"
RCLONE_REMOTE="${RCLONE_REMOTE:-gdrive-crypt:}"
API_HEALTH_URL="${API_HEALTH_URL:-http://127.0.0.1:3001/api/v1/health}"
WEB_HEALTH_URL="${WEB_HEALTH_URL:-http://127.0.0.1:3000/}"
RUN_DB_PUSH="${RUN_DB_PUSH:-0}"

log() { printf '[deploy] %s\n' "$*"; }
die() { printf '[deploy] ERROR: %s\n' "$*" >&2; exit 1; }

[[ "$(id -un)" == "opencode" ]] || die "Run this script as the opencode user, not root."
cd "$APP_DIR"
[[ -z "$(git status --porcelain)" ]] || die "Working tree is dirty. Commit reviewed changes first."
[[ "$(git rev-parse --abbrev-ref HEAD)" == "$BRANCH" ]] || die "Expected branch $BRANCH."
git remote get-url "$REMOTE" >/dev/null 2>&1 || die "Git remote $REMOTE is not configured."

# ---- Backup gate: a verified cloud backup must exist for HEAD^ ----
BACKUP_OK="$READY/LAST_BACKUP_OK"
[[ -f "$BACKUP_OK" ]] || die "No verified backup upload. Run backup_previous.sh after committing."
BACKUP_HASH="$(awk '{print $1}' "$BACKUP_OK")"
PARENT="$(git rev-parse HEAD^ 2>/dev/null || true)"
if [[ -n "$PARENT" && "$BACKUP_HASH" != "$PARENT" ]]; then
  die "Verified backup is for ${BACKUP_HASH:0:12}, but HEAD^ is ${PARENT:0:12}. Run backup_previous.sh."
fi

# ---- Fresh pre-deploy DB dump + encrypted upload ----
mkdir -p "$READY"
chmod 700 "$READY" 2>/dev/null || true
if [[ -f "$APP_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1090
  . "$APP_DIR/.env"
  set +a
fi
[[ -n "${DATABASE_URL:-}" ]] || die "DATABASE_URL not set"
DB_URL="${DATABASE_URL%%\?*}"
DB_DUMP="$READY/pre-deploy-$(date +%Y-%m-%d_%H-%M-%S).dump"
log "Creating pre-deploy DB dump"
pg_dump --format=custom --no-owner --no-privileges "$DB_URL" > "$DB_DUMP"
pg_restore --list "$DB_DUMP" >/dev/null
sha256sum "$DB_DUMP" > "$DB_DUMP.sha256"
chmod 600 "$DB_DUMP" "$DB_DUMP.sha256"
command -v rclone >/dev/null 2>&1 || die "rclone not found; cannot verify backup upload"
rclone copyto "$DB_DUMP" "${RCLONE_REMOTE%/}/$(basename "$DB_DUMP")" --retries 3
rclone copyto "$DB_DUMP.sha256" "${RCLONE_REMOTE%/}/$(basename "$DB_DUMP.sha256")" --retries 3

if git rev-parse --verify HEAD^ >/dev/null 2>&1 && ! git diff --quiet HEAD^ HEAD -- packages/db/prisma/schema.prisma; then
  [[ "$RUN_DB_PUSH" == "1" ]] || die "Prisma schema changed in the latest commit. Back up/review production DB, then rerun with RUN_DB_PUSH=1 only if explicitly approved."
fi

log "Installing locked dependencies"
npm ci
log "Installing Playwright browsers"
npx playwright install chromium
log "Generating Prisma client"
npm run db:generate
log "Building packages, API, and web"
npm run build:packages
npm run build:api
npm run build:web

if [[ "$RUN_DB_PUSH" == "1" ]]; then
  log "Applying reviewed Prisma schema change"
  npm run db:push
fi

log "Pushing $BRANCH to $REMOTE"
git push "$REMOTE" "HEAD:$BRANCH"

log "Reloading PM2 applications as opencode"
pm2 reload isp-api --update-env
pm2 reload isp-web --update-env
pm2 save

log "Validating and reloading Nginx"
sudo -n nginx -t
sudo -n systemctl reload nginx

log "Checking API health"
api_ok=0
for _ in $(seq 1 30); do
  if curl -fsS "$API_HEALTH_URL" >/dev/null; then api_ok=1; break; fi
  sleep 2
done
[[ "$api_ok" == "1" ]] || die "API health check failed: $API_HEALTH_URL"

log "Checking web response"
web_code="$(curl -sS -o /dev/null -w '%{http_code}' "$WEB_HEALTH_URL" || true)"
[[ "$web_code" =~ ^(200|301|302|307|308)$ ]] || die "Web health check failed (HTTP ${web_code:-no-response}): $WEB_HEALTH_URL"

log "Deployment checks passed. Commit: $(git rev-parse --short HEAD); web HTTP $web_code"
log "Pre-deploy DB dump: $DB_DUMP"
