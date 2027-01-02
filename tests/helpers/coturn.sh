#!/bin/sh
# A real TURN server for the tests of calls, with the settings of infrastructure/docker/calls.yml, on this machine only.
#   eval "$(sh tests/helpers/coturn.sh start)"    starts it and says where it is
#   sh tests/helpers/coturn.sh stop
# Without it, the test that needs it is skipped and says so.
set -eu
name=dainas-test-turn
here=$(cd "$(dirname "$0")/../.." && pwd)
# It passes nothing on to private addresses, so it needs one that is not private. This range is for documentation, and
# the network gives its first address to this machine. Without "masquerade", which would change who a packet is from.
address=203.0.113.1
compose() { POSTGRES_PASSWORD=none TURN_ADDRESS=$address TURN_BIND= TALK_TURN_SECRET=$secret docker compose --env-file /dev/null -p "$name" -f "$here/docker-compose.yml" -f "$here/infrastructure/docker/calls.yml" "$@"; }

case "${1:-}" in
  start)
    docker network inspect "$name" >/dev/null 2>&1 || docker network create -o com.docker.network.bridge.enable_ip_masquerade=false --subnet 203.0.113.0/29 "$name" >/dev/null
    secret=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
    compose up -d --no-deps --force-recreate turn >&2
    for _ in $(seq 1 60); do
      if docker logs "$name-turn-1" 2>&1 | grep -q "Total auth threads"; then
        echo "export TEST_TURN_ADDRESS=$address TEST_TURN_SECRET=$secret"
        exit 0
      fi
      sleep 0.5
    done
    docker logs "$name-turn-1" >&2
    exit 1
    ;;
  stop)
    docker rm -f "$name-turn-1" >/dev/null
    docker network rm "$name" >/dev/null
    ;;
  *) echo "Usage: $0 start|stop" >&2; exit 2 ;;
esac
