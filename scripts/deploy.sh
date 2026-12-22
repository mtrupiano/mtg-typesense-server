#!/usr/bin/env bash
# Builds and deploys the current checkout on this machine, with a health check
# and automatic rollback. Run by CI over SSH (through scripts/server-deploy.sh);
# can also be run by hand from a checkout on the server:
#
#   ENV_FILE=/opt/mtg-scrape/.env DATA_DIR=/opt/mtg-scrape/typesense-data \
#     scripts/deploy.sh "$(git rev-parse HEAD)"
#
# Steps:
#   1. build scryfall-scrape:sha-<commit>
#   2. `docker compose up` with that tag (Typesense is started too if needed)
#   3. poll /healthz until it returns 200
#   4. success: tag the image :latest and prune old images
#      failure: save logs, restart the previously running image, exit 1
set -euo pipefail

SHA="${1:?usage: deploy.sh <git-commit-sha>}"
: "${ENV_FILE:?ENV_FILE must point at the production .env}"
: "${DATA_DIR:?DATA_DIR must point at the Typesense data directory}"
export ENV_FILE DATA_DIR

IMAGE=scryfall-scrape
TAG="sha-${SHA:0:12}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/healthz}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-90}"
KEEP_IMAGES="${KEEP_IMAGES:-3}"
FAILURE_LOG="${FAILURE_LOG:-$HOME/last-failed-deploy.log}"

cd "$(dirname "$0")/.."

compose() {
  docker compose --env-file "$ENV_FILE" "$@"
}

log() {
  printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"
}

wait_for_health() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) body id restarts
  while ((SECONDS < deadline)); do
    if body=$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null); then
      log "healthy: $body"
      return 0
    fi
    # A release that crashes on startup restart-loops (restart: always); no
    # point waiting out the full timeout for it
    id=$(compose ps -q express 2>/dev/null || true)
    restarts=$(docker inspect --format '{{.RestartCount}}' "$id" 2>/dev/null || echo 0)
    if ((restarts >= 3)); then
      log "container restarted $restarts times, giving up early"
      return 1
    fi
    sleep 3
  done
  log "no healthy response within ${HEALTH_TIMEOUT}s"
  return 1
}

# Remember what is running now, by image ID, so rollback works even if tags
# have moved since.
express_id=$(compose ps -q express 2>/dev/null || true)
prev_image=""
if [[ -n "$express_id" ]]; then
  prev_image=$(docker inspect --format '{{.Image}}' "$express_id" 2>/dev/null || true)
fi
log "previous image: ${prev_image:-none (first deploy)}"

log "building $IMAGE:$TAG"
docker build \
  --label "org.opencontainers.image.revision=$SHA" \
  -t "$IMAGE:$TAG" .

log "starting $IMAGE:$TAG"
# --no-build: the image was just built above. compose waits for Typesense to be
# healthy before starting express (depends_on: service_healthy).
IMAGE_TAG="$TAG" compose up -d --no-build typesense express || true

if wait_for_health; then
  docker tag "$IMAGE:$TAG" "$IMAGE:latest"
  # Drop the tag a previous failed deploy may have left behind
  docker rmi "$IMAGE:rollback" >/dev/null 2>&1 || true
  log "deployed $IMAGE:$TAG"
else
  # Saved here, not printed: this script's output goes to public CI logs
  (umask 077; compose logs --no-log-prefix --tail 200 express >"$FAILURE_LOG" 2>&1) || true
  log "health check failed; container logs saved on the server in $FAILURE_LOG"

  if [[ -z "$prev_image" ]]; then
    log "no previous image to roll back to"
    exit 1
  fi
  log "rolling back to $prev_image"
  docker tag "$prev_image" "$IMAGE:rollback"
  IMAGE_TAG=rollback compose up -d --no-build express || true
  if wait_for_health; then
    log "rollback succeeded; the failed image $IMAGE:$TAG is kept for debugging"
  else
    log "ROLLBACK ALSO FAILED: the service is down, investigate on the server"
  fi
  exit 1
fi

# Keep the newest $KEEP_IMAGES sha-* images (for rollback by hand); remove the
# rest. Images still used by a container are skipped by `docker rmi`.
log "pruning old images (keeping $KEEP_IMAGES)"
docker image ls "$IMAGE" --format '{{.Tag}}' |
  grep '^sha-' |
  tail -n +"$((KEEP_IMAGES + 1))" |
  while read -r old; do
    if docker rmi "$IMAGE:$old" >/dev/null 2>&1; then
      log "removed $IMAGE:$old"
    fi
  done
docker image prune -f >/dev/null
docker builder prune -f --filter until=168h >/dev/null || true
log "done"
