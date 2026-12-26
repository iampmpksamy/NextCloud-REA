#!/bin/sh
# Writes all files of a 6DAiNAS Cloud server with their names and folders into a normal folder.
# For the day when the server cannot run any more. It needs Docker and the image of the database,
# and nothing of the server itself. See docs/INSTALL.md, "Get the files out without the server".
#
#   docker compose down
#   sh scripts/get-files-out.sh /path/to/an/empty/folder
#
# --trash              also what lies in the trash
# --versions           also older versions
# --files NAME         volume or folder with the files (dainas-cloud_dainas_files)
# --database NAME      volume or folder with the database (dainas-cloud_dainas_database)
#
# The volumes are only read. An interrupted run goes on when it is started again with the same folder.
set -eu
IMAGE=postgres:17-alpine
MARK=.get-files-out

stop() { echo "$*" >&2; exit 2; }

# ── On the machine ──
outside() {
  files=dainas-cloud_dainas_files; database=dainas-cloud_dainas_database; out=; trash=; versions=
  while [ $# -gt 0 ]; do
    case $1 in
      --trash) trash=1 ;;
      --versions) versions=1 ;;
      --files) [ $# -gt 1 ] || stop "--files needs a name."; files=$2; shift ;;
      --database) [ $# -gt 1 ] || stop "--database needs a name."; database=$2; shift ;;
      -*) stop "Unknown: $1. Usage: sh $0 [--trash] [--versions] [--files NAME] [--database NAME] FOLDER" ;;
      *) [ -z "$out" ] || stop "Name one folder."; out=$1 ;;
    esac
    shift
  done
  [ -n "$out" ] || stop "Usage: sh $0 [--trash] [--versions] [--files NAME] [--database NAME] FOLDER"
  command -v docker >/dev/null || stop "This needs Docker."
  for v in "$files" "$database"; do
    case $v in
      /*) [ -d "$v" ] || stop "There is no folder $v." ;;
      *) docker volume inspect "$v" >/dev/null 2>&1 || stop "There is no Docker volume $v. See: docker volume ls" ;;
    esac
    # A copy of a database that somebody is writing to is worth nothing
    [ -z "$(docker ps -q --filter "volume=$v")" ] || stop "The server still runs. Stop it first: docker compose down"
  done
  mkdir -p -- "$out"
  out=$(cd -- "$out" && pwd -P)
  case "$out" in *:*) stop "The folder must not have a colon in its path." ;; esac
  if [ -n "$(ls -A -- "$out")" ] && [ ! -e "$out/$MARK" ]; then stop "$out is not empty. Choose an empty folder."; fi
  here=$(cd -- "$(dirname -- "$0")" && pwd -P)/$(basename -- "$0")
  exec docker run --rm -i --network none --user root --entrypoint sh \
    -v "$files:/files:ro" -v "$database:/database:ro" -v "$out:/out" -v "$here:/get-files-out.sh:ro" \
    -e TRASH="$trash" -e VERSIONS="$versions" "$IMAGE" /get-files-out.sh --inside
}

# ── In a container of the database ──
# Names of files never hold a slash, a backslash or a control character. Names of people and workspaces can hold the first two.
QUERY="
WITH RECURSIVE labels AS (
  SELECT id, translate(CASE WHEN person_id IS NULL THEN 'Workspace ' || left(name, 50) ELSE 'Files of ' || left(person, 40) || ' (' || username || ')' END, '/\\', '__') AS label
  FROM (SELECT s.id, s.name, s.person_id, u.display_name AS person, u.username FROM public.spaces s LEFT JOIN public.users u ON u.id = s.person_id) x
), places AS (
  SELECT id, label || CASE WHEN n > 1 THEN ' (' || n || ')' ELSE '' END AS label
  FROM (SELECT id, label, row_number() OVER (PARTITION BY lower(label) ORDER BY id) AS n FROM labels) y
), tree AS (
  SELECT n.id, n.kind, n.name, n.version_id, n.modified_at, FALSE AS trashed, 'Files/' || p.label || '/' || n.name AS path
  FROM public.nodes n JOIN places p ON p.id = n.space_id WHERE n.parent_id IS NULL AND n.trashed_at IS NULL AND n.purged_at IS NULL
  UNION ALL
  SELECT n.id, n.kind, n.name, n.version_id, n.modified_at, TRUE, 'Trash/' || p.label || '/' || to_char(n.trashed_at, 'YYYY-MM-DD') || ' ' || left(n.id::text, 8) || '/' || n.name
  FROM public.nodes n JOIN places p ON p.id = n.space_id WHERE n.trashed_at IS NOT NULL AND n.purged_at IS NULL AND :'trash' = '1'
  UNION ALL
  SELECT c.id, c.kind, c.name, c.version_id, c.modified_at, t.trashed, t.path || '/' || c.name
  FROM public.nodes c JOIN tree t ON c.parent_id = t.id WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
)
SELECT 'd', '-', 0, 0, 'Files/' || label FROM places
UNION ALL SELECT 'd', '-', 0, 0, path FROM tree WHERE kind = 'folder'
UNION ALL SELECT 'f', v.blob_hash, v.size, floor(extract(epoch FROM t.modified_at))::bigint, t.path FROM tree t JOIN public.versions v ON v.id = t.version_id
UNION ALL SELECT 'f', v.blob_hash, v.size, floor(extract(epoch FROM v.created_at))::bigint,
  'Older versions/' || t.path || '/' || to_char(v.created_at, 'YYYY-MM-DD HH24.MI.SS') || ' ' || left(v.id::text, 8) || COALESCE(substring(t.name FROM '\\.[^. ]{1,10}\$'), '')
  FROM tree t JOIN public.versions v ON v.node_id = t.id WHERE v.id <> t.version_id AND :'versions' = '1'
"

inside() {
  TAB=$(printf '\t')
  data=/var/lib/postgresql/data
  work=/tmp/work
  mkdir -p "$work"
  touch "/out/$MARK"
  owner=$(stat -c %u:%g /out)
  [ -d /files/blobs ] || stop "This is not the folder with the files: it has no \"blobs\"."
  [ -f /database/PG_VERSION ] || stop "This is not the folder of a database."
  [ "$(cat /database/PG_VERSION)" = "$PG_MAJOR" ] || stop "The database was made by PostgreSQL $(cat /database/PG_VERSION). Change IMAGE in this script to that version."

  echo "Reading the database, from a copy."
  mkdir -p "$data"
  cp -a /database/. "$data/"
  rm -f "$data/postmaster.pid"
  chown -R postgres "$data"
  chmod 700 "$data"
  echo 'local all all trust' > "$work/hba"
  chmod 755 "$work"; chmod 644 "$work/hba"
  if ! su postgres -s /bin/sh -c "pg_ctl -D '$data' -w -t 600 -l /tmp/postgres.log -o \"-c listen_addresses='' -c unix_socket_directories=/tmp -c hba_file='$work/hba'\" start" >/dev/null; then
    tail -n 5 /tmp/postgres.log >&2
    stop "The database does not start."
  fi
  psql -h /tmp -U dainas -d dainas -X -q -At -F "$TAB" -v ON_ERROR_STOP=1 -v trash="${TRASH:-}" -v versions="${VERSIONS:-}" > "$work/list" <<SQL
$QUERY
SQL
  su postgres -s /bin/sh -c "pg_ctl -D '$data' -m fast -w stop" >/dev/null

  total=$(awk -F "$TAB" '$1 == "f"' "$work/list" | wc -l)
  bytes=$(awk -F "$TAB" '$1 == "f" { sum += $3 } END { printf "%.0f", sum }' "$work/list")
  there=$(du -sk /out | cut -f1)
  free=$(df -Pk /out | awk 'NR == 2 { printf "%.0f", $4 }')
  [ "$((bytes / 1024))" -le "$((free + there))" ] || stop "Not enough space: $((bytes / 1000000)) MB are needed, $((free / 1000)) MB are free."
  echo "$total files, $((bytes / 1000000)) MB."

  # All folders, also those without a file. A name that this disk does not take is dealt with below.
  { awk -F "$TAB" '$1 == "d" { print $5 }' "$work/list"; awk -F "$TAB" '$1 == "f" { sub(/\/[^\/]*$/, "", $5); print $5 }' "$work/list"; } |
    sort -u | sed 's|^|/out/|' | tr '\n' '\0' | xargs -0 mkdir -p 2>/dev/null || true

  : > "$work/problems"; : > "$work/sums"; : > "$work/other"
  n=0
  while IFS="$TAB" read -r kind hash size time path; do
    [ "$kind" = f ] || continue
    n=$((n + 1))
    [ $((n % 2000)) -ne 0 ] || echo "$n of $total"
    a=${hash%"${hash#??}"}; b=${hash#??}; b=${b%"${b#??}"}
    from=/files/blobs/$a/$b/$hash
    if [ ! -f "$from" ]; then printf 'MISSING on the server: %s\n' "$path" >> "$work/problems"; continue; fi
    to=$path
    if ! { [ -f "/out/$to" ] && [ "$(stat -c %s "/out/$to" 2>/dev/null)" = "$size" ]; }; then
      if ! cp "$from" "/out/$to" 2>/dev/null; then
        # Too long, or with a sign that this disk does not know
        mkdir -p "/out/Under another name"
        to="Under another name/$n-$hash"
        if ! cp "$from" "/out/$to" 2>>"$work/errors"; then printf 'COULD NOT BE COPIED: %s\n' "$path" >> "$work/problems"; continue; fi
        printf '%s%s%s\n' "$to" "$TAB" "$path" >> "$work/other"
      fi
    fi
    touch -d "@$time" "/out/$to" 2>/dev/null || true
    printf '%s  %s\n' "$hash" "$to" >> "$work/sums"
  done < "$work/list"

  echo "Comparing every file with its checksum."
  cd /out
  if [ -s "$work/sums" ]; then
    sha256sum -c "$work/sums" 2>/dev/null | sed -n 's/^\(.*\): FAILED\( open or read\)\{0,1\}$/\1/p' > "$work/failed" || true
    # Perhaps only cut off by an interruption: once more
    while IFS= read -r to; do
      hash=$(awk -v to="$to" 'substr($0, 67) == to { print substr($0, 1, 64); exit }' "$work/sums")
      a=${hash%"${hash#??}"}; b=${hash#??}; b=${b%"${b#??}"}
      cp "/files/blobs/$a/$b/$hash" "/out/$to" 2>/dev/null || true
      [ "$(sha256sum < "/out/$to" 2>/dev/null | cut -c1-64)" = "$hash" ] || printf 'DAMAGED: %s\n' "$to" >> "$work/problems"
    done < "$work/failed"
  fi
  rm -f PROBLEMS.txt "Under another name.txt"
  [ ! -s "$work/other" ] || { echo "The name here, and the real one:"; cat "$work/other"; } > "Under another name.txt"
  good=$((total - $(wc -l < "$work/problems")))
  if [ -s "$work/problems" ]; then cp "$work/problems" PROBLEMS.txt; fi
  chown -R "$owner" /out 2>/dev/null || true
  echo "$good of $total files are out and right."
  if [ -s "$work/problems" ]; then
    echo "The others are named in PROBLEMS.txt:"
    head -n 10 "$work/problems"
    exit 1
  fi
}

if [ "${1:-}" = --inside ]; then inside; else outside "$@"; fi
