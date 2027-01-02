#!/bin/sh
# Does exactly what README.txt in the package says, and looks whether the server answers.
# Usage: sh scripts/try-release.sh <package.tar.gz>      PORT and DOCKER_SUBNET may be set. Removes everything at the end.
set -eu
package=$(realpath "$1")
port=${PORT:-18080}
work=$(mktemp -d)
export COMPOSE_PROJECT_NAME="dainas-try-release"
cleanup() {
  cd "$work"/6dainas-cloud-* && docker compose down -v >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
tar -xzf "$package" -C "$work"
cd "$work"/6dainas-cloud-*
cp .env.example .env
sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" .env
sed -i "s/^WEB_PORT=.*/WEB_PORT=$port/; s#^WEB_ORIGIN=.*#WEB_ORIGIN=http://localhost:$port#" .env
if [ -n "${DOCKER_SUBNET:-}" ]; then
  printf 'COMPOSE_FILE=docker-compose.yml:infrastructure/docker/subnet.yml\nDOCKER_SUBNET=%s\n' "$DOCKER_SUBNET" >> .env
fi
# Everything that the guides turn on is there and fits together
OFFICE_ADDRESS=http://localhost:9980 OFFICE_HTTPS=false TURN_ADDRESS=203.0.113.5 TALK_TURN_SECRET=test BACKUP_DISK=/tmp DOCKER_SUBNET=${DOCKER_SUBNET:-10.213.77.0/28} \
  docker compose -f docker-compose.yml $(ls infrastructure/docker/*.yml | sed 's/^/-f /') config --quiet
docker compose up -d --wait
code=$(docker compose logs --no-color api | sed 's/\x1b\[[0-9;]*m//g' | sed -n 's/.*Setup code: \([A-Z0-9-]*\).*/\1/p' | tail -1)
[ -n "$code" ] || { echo "There is no setup code"; exit 1; }
base="http://localhost:$port"
curl -fsS "$base/" | grep -q '<app-root' || { echo "The page does not come"; exit 1; }
curl -fsS "$base/api/v1/server-info"; echo
status=$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"code\":\"$code\",\"username\":\"owner\",\"displayName\":\"Owner\",\"password\":\"only for this test\"}" "$base/api/v1/setup")
[ "$status" = 201 ] || { echo "The setup answers $status"; exit 1; }
docker compose exec -T api sh -c 'test -s LICENSE && test -s licenses/LGPL-3.0.txt && ls licenses/image-library | wc -l'
docker compose exec -T web sh -c 'test -s /usr/share/licenses/6dainas/LICENSE && test -s /usr/share/licenses/6dainas/3rdpartylicenses.txt'
docker compose cp services:/usr/share/licenses/6dainas/LIBRARIES.txt - | tar -tv
# Nobody is signed in here, so the part for mail must say so, and not that it is away
status=$(curl -s -o /dev/null -w '%{http_code}' "$base/api/v1/mail/accounts")
[ "$status" = 401 ] || { echo "Mail answers $status"; exit 1; }
docker compose exec -T worker node apps/api/dist/maintenance.js | head -1
echo "The package works"
