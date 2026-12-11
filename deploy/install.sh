#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Install and start OpenSwar on one machine with Docker Compose.
#
#   curl -fsSL https://raw.githubusercontent.com/openswar/openswar/main/deploy/install.sh | bash
#
# Options (environment variables):
#   SWAR_DIR       where to put the stack            (default: ~/swar)
#   SWAR_VERSION   image tag to run                  (default: the newest release)
#   SWAR_REPO      GitHub repo to fetch files from   (default: openswar/openswar)
#   SWAR_REF       git ref for the compose files     (default: v$SWAR_VERSION, or main for latest)
#   SWAR_WEB_PORT  host port for the web app         (default: 3000)
#   SWAR_PROJECT   Docker Compose project name       (default: swar)
#   SWAR_SOURCE_DIR  copy compose files from a local checkout instead of downloading them
#   SWAR_SKIP_PULL=1 use images already on this machine (air-gapped hosts, local builds)
#   SWAR_SKIP_MODELS=1 skip downloading model weights now (the first request downloads them)
#
# Re-running upgrades the stack in place and keeps the generated secrets in $SWAR_DIR/.env.
set -euo pipefail

SWAR_DIR="${SWAR_DIR:-$HOME/swar}"
SWAR_VERSION="${SWAR_VERSION:-latest}"
SWAR_REPO="${SWAR_REPO:-openswar/openswar}"
if [ "$SWAR_VERSION" = "latest" ] && [ -z "${SWAR_SOURCE_DIR:-}" ] && command -v curl >/dev/null; then
  # Pin the newest release, falling back to release candidates before the first stable one.
  # If GitHub cannot be asked (offline, rate limit), keep the moving "latest" tag.
  api="https://api.github.com/repos/$SWAR_REPO/releases"
  tag=$({ curl -fsSL "$api/latest" 2>/dev/null || curl -fsSL "$api?per_page=1" 2>/dev/null; } |
    sed -nE 's/.*"tag_name": *"v?([^"]+)".*/\1/p' | sed -n 1p || true)
  if [ -n "$tag" ]; then SWAR_VERSION="$tag"; fi
fi
if [ "$SWAR_VERSION" = "latest" ]; then SWAR_REF="${SWAR_REF:-main}"; else SWAR_REF="${SWAR_REF:-v$SWAR_VERSION}"; fi
SWAR_WEB_PORT="${SWAR_WEB_PORT:-3000}"
SWAR_PROJECT="${SWAR_PROJECT:-swar}"
RAW="https://raw.githubusercontent.com/$SWAR_REPO/$SWAR_REF"

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null || die "Docker is required: https://docs.docker.com/get-docker/"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required (docker compose …)."
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start it and run this again."
command -v curl >/dev/null || die "curl is required."

# Rough capacity check: the default engines (Kokoro TTS + Whisper large-v3-turbo) need ~8 GB of RAM.
mem_bytes=$(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 0)
if [ "${mem_bytes:-0}" -gt 0 ] && [ "$mem_bytes" -lt 7500000000 ]; then
  say "Note: Docker has less than 8 GB of memory. Set SWAR_ENGINES in $SWAR_DIR/.env to a smaller set if the worker restarts."
fi

mkdir -p "$SWAR_DIR/otel"
cd "$SWAR_DIR"
fetch() { # fetch <path in repo> <destination>
  if [ -n "${SWAR_SOURCE_DIR:-}" ]; then cp "$SWAR_SOURCE_DIR/$1" "$2"; else curl -fsSL "$RAW/$1" -o "$2"; fi
}
say "Fetching OpenSwar $SWAR_VERSION into $SWAR_DIR"
fetch deploy/compose/compose.yaml compose.yaml
fetch deploy/compose/otel/config.yaml otel/config.yaml

secret() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
if [ ! -f .env ]; then
  say "Generating secrets in $SWAR_DIR/.env (kept private, never printed)"
  umask 077
  {
    echo "SWAR_VERSION=$SWAR_VERSION"
    echo "SWAR_AUTH_SECRET=$(secret)"
    echo "SWAR_PG_PASSWORD=$(secret)"
    echo "SWAR_CH_PASSWORD=$(secret)"
    echo "SWAR_S3_SECRET_ACCESS_KEY=$(secret)"
    echo "SWAR_GRAFANA_PASSWORD=$(secret)"
    echo "SWAR_WEB_HOST_PORT=$SWAR_WEB_PORT"
    echo "SWAR_WEB_PUBLIC_URL=http://localhost:$SWAR_WEB_PORT"
  } > .env
else
  # Upgrades keep secrets; only the version moves.
  if grep -q '^SWAR_VERSION=' .env; then
    sed -i.bak "s/^SWAR_VERSION=.*/SWAR_VERSION=$SWAR_VERSION/" .env && rm -f .env.bak
  else
    echo "SWAR_VERSION=$SWAR_VERSION" >> .env
  fi
  # Secrets added in later versions.
  for name in SWAR_S3_SECRET_ACCESS_KEY SWAR_GRAFANA_PASSWORD; do
    grep -q "^$name=" .env || echo "$name=$(secret)" >> .env
  done
fi

compose() { docker compose -p "$SWAR_PROJECT" -f compose.yaml --env-file .env --profile app "$@"; }
if [ "${SWAR_SKIP_PULL:-0}" != "1" ]; then
  say "Pulling images (the first run downloads a few GB)"
  compose pull --quiet
fi
say "Starting OpenSwar"
compose up -d --no-build --remove-orphans

port=$(grep '^SWAR_WEB_HOST_PORT=' .env | cut -d= -f2)
url="http://localhost:${port:-3000}"
say "Waiting for $url"
for _ in $(seq 1 180); do
  # 127.0.0.1, not localhost: the stack only listens on IPv4 loopback.
  if curl -fs -o /dev/null "http://127.0.0.1:${port:-3000}/sign-in"; then
    models_note="  • Model weights are downloaded, so the first request is fast."
    if [ "${SWAR_SKIP_MODELS:-0}" != "1" ]; then
      say "Downloading model weights (a few GB, once; OpenSwar is already usable meanwhile)"
      if ! compose exec -T worker swar-worker prefetch; then
        models_note="  • Some model weights did not download; the first request that needs them fetches them."
      fi
    else
      models_note="  • The first speech or transcription request downloads model weights, so it is slow once."
    fi
    say "OpenSwar is running: $url"
    echo "  • Create the first account on that page; it owns the first workspace."
    echo "$models_note"
    echo "  • Stop:    cd $SWAR_DIR && docker compose -p $SWAR_PROJECT --profile app down"
    echo "  • Upgrade: re-run the install command (or set SWAR_VERSION=<version>); secrets in .env are kept"
    echo "  • Docs:    https://github.com/$SWAR_REPO/tree/main/apps/docs"
    exit 0
  fi
  sleep 5
done
die "OpenSwar did not become ready in 15 minutes. Check: cd $SWAR_DIR && docker compose -p $SWAR_PROJECT --profile app logs --tail 100"
