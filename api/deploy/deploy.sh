#!/bin/bash
# Deploy script for the Vishnu stack using Docker Compose and GHCR images.
#
# Usage:
#   ./deploy/deploy.sh              # deploy the configured tags (.env pins, else :latest)
#   ./deploy/deploy.sh v1.2.3       # deploy a specific tag for both images
#
# Run from the api/ directory:
#   cd api && ./deploy/deploy.sh
#
# What it does:
#   1. Resolve the image tags the same way compose does (CLI arg > shell
#      env > deploy/.env pins > latest) and export them, so every compose
#      command below — migrate included — runs exactly those images.
#   2. Snapshot the image IDs of the currently running containers for
#      rollback (not the :latest tag, which the pull is about to move).
#   3. Pull the resolved images from GHCR.
#   4. Run database migrations (api image's migrate entrypoint).
#   5. Recreate the stack and health-check /healthz through the web front.
#   6. Roll back to the snapshot images if the health check fails.
#
# IMPORTANT — rollback covers the application images only. Database
# migrations run before the recreate and are NOT reversed on rollback;
# the previous app version must tolerate the newer schema. Never deploy
# a destructive migration in the same release that depends on it.
#
# Prerequisites:
#   - Docker Compose v2
#   - deploy/.env next to this script (see .env.example)
#   - Logged in to GHCR (docker login ghcr.io)

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="$SCRIPT_DIR/.env"
COMPOSE_FILE="$SCRIPT_DIR/docker-compose.prod.yml"
API_IMAGE="ghcr.io/andikapradanaarif/vishnu-api"
WEB_IMAGE="ghcr.io/andikapradanaarif/vishnu-web"
HEALTH_TIMEOUT=60  # seconds to wait for the health check

# Read one key from deploy/.env (last occurrence wins, matching compose).
# The file is deliberately NOT sourced: .env values are literal text to
# compose, but a shell would expand $(...), backticks and quoting in
# secrets like DB_PASS.
env_value() {
    grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- \
        | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

CLI_TAG="${1:-}"

# Tag resolution precedence: CLI argument > shell environment > .env pin
# > latest. Exporting the result makes compose interpolate exactly these
# tags regardless of what the .env pins say — the script and compose can
# no longer disagree about which image is being deployed.
if [ -n "$CLI_TAG" ]; then
    API_TAG="$CLI_TAG"
    WEB_TAG="$CLI_TAG"
else
    API_TAG="${VISHNU_API_TAG:-$(env_value VISHNU_API_TAG)}"
    WEB_TAG="${VISHNU_WEB_TAG:-$(env_value VISHNU_WEB_TAG)}"
    API_TAG="${API_TAG:-latest}"
    WEB_TAG="${WEB_TAG:-latest}"
fi
export VISHNU_API_TAG="$API_TAG"
export VISHNU_WEB_TAG="$WEB_TAG"

# Same resolution for the published web port, so the health check probes
# the port compose actually publishes.
HOST_PORT="${VISHNU_HOST_PORT:-$(env_value VISHNU_HOST_PORT)}"
HOST_PORT="${HOST_PORT:-8080}"
HEALTH_URL="http://localhost:${HOST_PORT}/healthz"

echo "=== Vishnu Deploy ==="
echo "Images: $API_IMAGE:$API_TAG, $WEB_IMAGE:$WEB_TAG"
echo "Health URL: $HEALTH_URL"
echo ""

compose() {
    docker compose -f "$COMPOSE_FILE" "$@"
}

# --- 1. Snapshot running image IDs for rollback ---
# The rollback target is what the containers are actually running, not
# the :latest tag — pulling below may move :latest to the new build, and
# the containers may be running pinned tags that never were :latest.
OLD_API_ID=""
OLD_WEB_ID=""
API_CONTAINER=$(compose ps --all -q vishnu 2>/dev/null | head -1 || true)
WEB_CONTAINER=$(compose ps --all -q web 2>/dev/null | head -1 || true)
if [ -n "$API_CONTAINER" ]; then
    OLD_API_ID=$(docker inspect -f '{{.Image}}' "$API_CONTAINER" 2>/dev/null || echo "")
    [ -n "$OLD_API_ID" ] && docker tag "$OLD_API_ID" "$API_IMAGE:rollback" 2>/dev/null || OLD_API_ID=""
fi
if [ -n "$WEB_CONTAINER" ]; then
    OLD_WEB_ID=$(docker inspect -f '{{.Image}}' "$WEB_CONTAINER" 2>/dev/null || echo "")
    [ -n "$OLD_WEB_ID" ] && docker tag "$OLD_WEB_ID" "$WEB_IMAGE:rollback" 2>/dev/null || OLD_WEB_ID=""
fi

# --- 2. Pull the resolved images ---
echo "[1/4] Pulling images..."
docker pull "$API_IMAGE:$API_TAG"
docker pull "$WEB_IMAGE:$WEB_TAG"
# Print the resolved digests so a tag that didn't move (missing push,
# stale registry view) is visible instead of silently recreating onto
# the same image.
echo "  $API_IMAGE:$API_TAG -> $(docker image inspect --format '{{index .RepoDigests 0}}' "$API_IMAGE:$API_TAG" 2>/dev/null || echo '(not found)')"
echo "  $WEB_IMAGE:$WEB_TAG -> $(docker image inspect --format '{{index .RepoDigests 0}}' "$WEB_IMAGE:$WEB_TAG" 2>/dev/null || echo '(not found)')"
echo "  Done."
echo ""

# --- 3. Run migrations ---
# Runs with the exported new tags. Migrations are forward-only: see the
# rollback caveat in the header.
echo "[2/4] Running migrations..."
compose run --rm vishnu migrate
echo "  Done."
echo ""

# --- 4. Recreate the stack ---
# --force-recreate: a re-pulled :latest keeps the same tag, so plain
# `up -d` can decide "no config change" and leave the old image running.
echo "[3/4] Recreating containers..."
compose up -d --force-recreate
echo "  Done."
echo ""

# --- 5. Health check ---
echo "[4/4] Health check (waiting up to ${HEALTH_TIMEOUT}s)..."
HEALTH_OK=false
for i in $(seq 1 "$HEALTH_TIMEOUT"); do
    if curl -sf "$HEALTH_URL" > /dev/null 2>&1; then
        HEALTH_OK=true
        echo "  Healthy after ${i}s."
        break
    fi
    sleep 1
    printf "."
done
echo ""

if [ "$HEALTH_OK" = "true" ]; then
    echo ""
    echo "=== Deploy successful ==="
    compose ps
else
    echo ""
    echo "=== Health check failed — rolling back ==="
    echo "NOTE: rollback restores the previous application images only."
    echo "      Database migrations already applied are NOT reversed."
    if [ -n "$OLD_API_ID" ]; then
        export VISHNU_API_TAG="rollback"
    fi
    if [ -n "$OLD_WEB_ID" ]; then
        export VISHNU_WEB_TAG="rollback"
    fi
    if [ -n "$OLD_API_ID$OLD_WEB_ID" ]; then
        compose up -d --force-recreate
        echo "Rolled back to previous images."
    else
        echo "No previous deployment to roll back to. Check logs:"
        echo "  docker compose -f $COMPOSE_FILE logs -f"
    fi
    exit 1
fi
