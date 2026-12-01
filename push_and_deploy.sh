#!/usr/bin/env bash
set -Eeuo pipefail
export TZ="${TZ:-Asia/Dhaka}"

APP_DIR="${APP_DIR:-/opt/isp/isp-billing}"
BRANCH="${BRANCH:-main}"
REMOTE="${REMOTE:-origin}"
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

if git rev-parse --verify HEAD^ >/dev/null 2>&1 && ! git diff --quiet HEAD^ HEAD -- packages/db/prisma/schema.prisma; then
  [[ "$RUN_DB_PUSH" == "1" ]] || die "Prisma schema changed in the latest commit. Back up/review production DB, then rerun with RUN_DB_PUSH=1 only if explicitly approved."
fi

log "Installing locked dependencies"
npm ci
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
