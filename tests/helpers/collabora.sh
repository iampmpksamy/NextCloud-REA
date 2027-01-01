#!/bin/sh
# A real office server for the tests of documents, on this machine only.
#   eval "$(sh tests/helpers/collabora.sh start)"    starts it and says where it is
#   sh tests/helpers/collabora.sh stop
# The image has about 2 GB. Without it, the tests that need it are skipped and say so.
set -eu
name=dainas-test-collabora
# The same as in infrastructure/docker/office.yml, chosen by its content, so that it cannot change under us
image=$(sed -n 's/^ *image: *\(collabora\/code.*\)$/\1/p' "$(dirname "$0")/../../infrastructure/docker/office.yml")

case "${1:-}" in
  start)
    docker rm -f "$name" >/dev/null 2>&1 || true
    # It refuses to work on a disk that is more than 95 percent full, so it gets one of its own in memory.
    # In the network of this machine, because the tests answer on its own address only
    docker run -d --name "$name" --network host --cap-drop ALL --security-opt no-new-privileges --tmpfs /opt/cool/child-roots:mode=755,uid=1001,gid=1001,exec -e aliasgroup1=http://127.0.0.1:13100 \
      -e extra_params="--o:ssl.enable=false --o:ssl.termination=false --o:net.listen=loopback --o:net.proto=IPv4 --o:net.post_allow.host[0]=192.0.2.1/32 --o:net.post_allow.host[1]=192.0.2.1/32 --o:net.post_allow.host[2]=192.0.2.1/32 --o:net.post_allow.host[3]=192.0.2.1/32 --o:net.post_allow.host[4]=192.0.2.1/32 --o:per_document.limit_store_failures=60 --o:mount_jail_tree=false --o:home_mode.enable=true --o:welcome.onboarding.enable=false --o:allow_update_popup=false" "$image" >/dev/null
    for _ in $(seq 1 120); do
      if curl -sf --noproxy localhost,127.0.0.1,::1 http://127.0.0.1:9980/hosting/discovery >/dev/null; then
        echo "export TEST_OFFICE_URL=http://127.0.0.1:9980"
        exit 0
      fi
      sleep 0.5
    done
    docker logs "$name" >&2
    exit 1
    ;;
  stop) docker rm -f "$name" >/dev/null ;;
  *) echo "Usage: $0 start|stop" >&2; exit 2 ;;
esac
