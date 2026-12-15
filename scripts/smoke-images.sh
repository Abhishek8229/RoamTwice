#!/usr/bin/env bash
# Production-like smoke test of the built images against the local Compose services.
# Usage: scripts/smoke-images.sh <tag>   (images roamtwice-{api,worker,web,migrate,optimizer}:<tag>)
# Requires: docker compose services up (postgres redis s3 mailpit) and a filled-in .env.
set -euo pipefail
TAG="${1:-local}"
ENV_FILE="${ENV_FILE:-.env}"
NAMES=(rt-smoke-api rt-smoke-worker rt-smoke-web rt-smoke-optimizer)

cleanup() {
  for n in "${NAMES[@]}"; do docker rm -f "$n" >/dev/null 2>&1 || true; done
}
trap cleanup EXIT

wait_for() {
  local url="$1" name="$2"
  for _ in $(seq 1 60); do
    if curl -fsS "$url" >/dev/null 2>&1; then echo "ok   $name ($url)"; return 0; fi
    sleep 2
  done
  echo "FAIL $name did not become healthy ($url)"
  docker logs "${3:-rt-smoke-api}" 2>&1 | tail -n 60
  return 1
}

echo "── migrate (one-off task)"
docker run --rm --network host --env-file "$ENV_FILE" "roamtwice-migrate:$TAG"

echo "── start services"
docker run -d --name rt-smoke-api --network host --env-file "$ENV_FILE" \
  -e NODE_ENV=production --read-only --tmpfs /tmp --memory 1g --cpus 1 "roamtwice-api:$TAG" >/dev/null
docker run -d --name rt-smoke-worker --network host --env-file "$ENV_FILE" \
  -e NODE_ENV=production --read-only --tmpfs /tmp --memory 2g --cpus 1 "roamtwice-worker:$TAG" >/dev/null
# The web image proxies /api to http://api:4000 (the Service Connect name in AWS); map it to this host.
docker run -d --name rt-smoke-web --network host --add-host api:127.0.0.1 \
  --read-only --tmpfs /app/apps/web/.next/cache --memory 1g "roamtwice-web:$TAG" >/dev/null
docker run -d --name rt-smoke-optimizer --network host --read-only --memory 512m "roamtwice-optimizer:$TAG" >/dev/null

wait_for http://127.0.0.1:4000/api/v1/health/ready api rt-smoke-api
wait_for http://127.0.0.1:4100/healthz/ready worker rt-smoke-worker
wait_for http://127.0.0.1:3000/ web rt-smoke-web
wait_for http://127.0.0.1:8090/health optimizer rt-smoke-optimizer

echo "── same-origin API through the web server"
curl -fsS http://127.0.0.1:3000/api/v1/health/live | grep -q '"ok"' && echo "ok   web -> api rewrite"

echo "── guest sample page renders"
curl -fsS http://127.0.0.1:3000/play/jaipur | grep -qi 'jaipur' && echo "ok   /play/jaipur"

echo "── optimizer answers a repair request shape check"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8090/v1/repair -H 'content-type: application/json' -d '{}')
[ "$code" = "422" ] && echo "ok   optimizer validates input (422 on empty body)"

echo "── runtime users (must not be root)"
for n in rt-smoke-api rt-smoke-worker rt-smoke-web rt-smoke-optimizer; do
  uid=$(docker exec "$n" id -u)
  [ "$uid" != "0" ] || { echo "FAIL $n runs as root"; exit 1; }
  echo "ok   $n uid=$uid"
done

echo "── graceful shutdown (SIGTERM, exit 0)"
for n in rt-smoke-api rt-smoke-worker; do
  docker stop -t 25 "$n" >/dev/null
  code=$(docker inspect "$n" --format '{{.State.ExitCode}}')
  [ "$code" = "0" ] || { echo "FAIL $n exited $code on SIGTERM"; docker logs "$n" 2>&1 | tail -n 30; exit 1; }
  echo "ok   $n stopped cleanly"
done
echo "image smoke passed"
