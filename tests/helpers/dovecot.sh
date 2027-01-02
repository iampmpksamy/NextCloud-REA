#!/bin/sh
# A real IMAP server for the tests of mail, on this machine only, with a certificate of its own.
#   eval "$(sh tests/helpers/dovecot.sh start)"    starts it and says where it is
#   sh tests/helpers/dovecot.sh stop
# Everybody can sign in with the password "imap-only", and has an empty mailbox at first.
set -eu
name=dainas-test-dovecot
# Chosen by its content, so that it cannot change under us
image=dovecot/dovecot:2.4.2@sha256:3fe299453447826694a42f7bb04b8ea12bc36bbc353fac154df05a0e7d6eaf48
folder=${DOVECOT_FOLDER:-${TMPDIR:-/tmp}/dainas-dovecot}

case "${1:-}" in
  start)
    docker rm -f "$name" >/dev/null 2>&1 || true
    mkdir -p "$folder"
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 -subj /CN=localhost \
      -addext subjectAltName=DNS:localhost -addext basicConstraints=critical,CA:FALSE -keyout "$folder/tls.key" -out "$folder/tls.crt" 2>/dev/null
    # Only for this machine and these tests. The server in the container runs as somebody else and has to read it.
    chmod 755 "$folder" && chmod 644 "$folder/tls.key" "$folder/tls.crt"
    # Machines without IPv6 exist
    printf 'listen = *\nprotocols = imap\n' > "$folder/here.conf"
    docker run -d --name "$name" -e USER_PASSWORD=imap-only -p 127.0.0.1:10993:31993 -p 127.0.0.1:10143:31143 \
      -v "$folder:/etc/dovecot/ssl:ro" -v "$folder/here.conf:/etc/dovecot/conf.d/here.conf:ro" "$image" >/dev/null
    printf 'a LOGOUT\r\n' > "$folder/ask"
    for _ in $(seq 1 60); do
      if openssl s_client -connect 127.0.0.1:10993 -CAfile "$folder/tls.crt" -quiet 2>/dev/null <"$folder/ask" | grep -q BYE; then
        echo "export TEST_IMAP_PORT=10993 TEST_IMAP_STARTTLS_PORT=10143 TEST_IMAP_CERTIFICATE=$folder/tls.crt"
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
