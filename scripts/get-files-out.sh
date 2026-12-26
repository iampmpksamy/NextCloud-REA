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
# --work FOLDER        an empty folder for the copy of the database, if the disk of Docker is too full
#
# The volumes are only read. An interrupted run goes on when it is started again with the same folder.
set -eu
IMAGE=postgres:17-alpine
NAME=dainas-get-files-out
MARK=.get-files-out

stop() { echo "$*" >&2; exit 2; }
folder() { (cd -- "$1" 2>/dev/null && pwd -P) || stop "There is no folder $1."; }
# Is the first path the second one, or inside it?
within() { case $1/ in "${2%/}"/*) return 0 ;; *) return 1 ;; esac; }

# ── On the machine ──
outside() {
  usage="Usage: sh $0 [--trash] [--versions] [--files NAME] [--database NAME] [--work FOLDER] FOLDER"
  files=dainas-cloud_dainas_files; database=dainas-cloud_dainas_database; out=; trash=; versions=; work=
  while [ $# -gt 0 ]; do
    case $1 in
      --trash) trash=1 ;;
      --versions) versions=1 ;;
      --files | --database | --work)
        [ $# -gt 1 ] || stop "$1 needs a name."
        case $1 in --files) files=$2 ;; --database) database=$2 ;; *) work=$2 ;; esac
        shift ;;
      -*) stop "Unknown: $1. $usage" ;;
      *) [ -z "$out" ] || stop "Name one folder. $usage"; out=$1 ;;
    esac
    shift
  done
  [ -n "$out" ] || stop "$usage"
  command -v docker >/dev/null || stop "This needs Docker."
  docker info >/dev/null 2>&1 || { docker info 2>&1 | tail -n 3 >&2; stop "Docker does not answer. Does it run, and may you use it? Perhaps: sudo sh $0 …"; }
  [ -z "$(docker ps -q --filter "name=^$NAME\$")" ] || stop "An earlier run is still going. Wait for it, or end it: docker stop $NAME"
  docker rm "$NAME" >/dev/null 2>&1 || true
  docker image inspect "$IMAGE" >/dev/null 2>&1 || docker pull "$IMAGE" || stop "The image $IMAGE is not here and could not be fetched."

  case $files in */*) files=$(folder "$files") ;; esac
  case $database in */*) database=$(folder "$database") ;; esac

  # Everything that running containers have open. One of them may end just now, then only the others are listed.
  used=$(docker ps -q | xargs -r docker inspect -f '{{range .Mounts}}{{println .Source}}{{end}}' 2>/dev/null) || true
  places=
  for v in "$files" "$database"; do
    case $v in
      /*) place=$v ;;
      *) place=$(docker volume inspect -f '{{.Mountpoint}}' "$v" 2>/dev/null) || stop "There is no Docker volume $v. See: docker volume ls. For a folder write its path with a slash." ;;
    esac
    # A copy of a database that somebody is writing to is worth nothing
    if printf '%s\n' "$used" | grep -Fxq -- "$place"; then stop "The server still runs. Stop it first: docker compose down"; fi
    places="$places$place
"
  done

  mkdir -p -- "$out" || stop "The folder $out cannot be made."
  out=$(folder "$out")
  if [ -n "$(ls -A -- "$out")" ] && [ ! -e "$out/$MARK" ]; then stop "$out is not empty. Choose an empty folder."; fi
  if [ -n "$work" ]; then
    work=$(folder "$work")
    [ -z "$(ls -A -- "$work")" ] || stop "$work is not empty."
  fi
  case "$out$work$files$database" in *:*) stop "The folders must not have a colon in their path." ;; esac
  printf '%s' "$places" | while IFS= read -r place; do
    if within "$out" "$place" || within "$place" "$out"; then stop "The new files cannot go where the old ones are."; fi
  done

  here=$(folder "$(dirname -- "$0")")/$(basename -- "$0")
  # When the terminal is closed or somebody presses Ctrl+C
  trap 'docker kill "$NAME" >/dev/null 2>&1; exit 130' HUP INT TERM
  set -- -v "$files:/files:ro" -v "$database:/database:ro" -v "$out:/out" -v "$here:/get-files-out.sh:ro"
  [ -z "$work" ] || set -- "$@" -v "$work:/var/lib/postgresql/data"
  code=0
  docker run --rm --name "$NAME" --network none --user root --entrypoint sh "$@" \
    -e TRASH="$trash" -e VERSIONS="$versions" -e WORK="$work" -e OWNER="${SUDO_UID:+$SUDO_UID:${SUDO_GID:-$SUDO_UID}}" \
    "$IMAGE" /get-files-out.sh --inside || code=$?
  exit "$code"
}

# ── In a container of the database ──
# Names of files never hold a slash, a backslash or a control character. Names of people and workspaces can hold the first two.
# What two would share gets a part of its ID. What cannot be reached from the top goes to "Lost", so that nothing is left out in silence.
QUERY="
WITH RECURSIVE labels AS (
  SELECT id, translate(CASE WHEN person_id IS NULL THEN 'Workspace ' || left(name, 50) ELSE 'Files of ' || left(COALESCE(person, '?'), 40) || ' (' || COALESCE(username, '?') || ')' END, '/\\', '__') AS label
  FROM (SELECT s.id, s.name, s.person_id, u.display_name AS person, u.username FROM public.spaces s LEFT JOIN public.users u ON u.id = s.person_id) x
), places AS (
  SELECT id, CASE WHEN COUNT(*) OVER (PARTITION BY lower(label)) > 1 THEN label || ' ' || left(id::text, 8) ELSE label END AS label FROM labels
), tree AS (
  SELECT n.id, n.kind, n.name, n.version_id, n.modified_at, FALSE AS trashed, 'Files/' || p.label || '/' || n.name AS path
  FROM public.nodes n JOIN places p ON p.id = n.space_id WHERE n.parent_id IS NULL AND n.trashed_at IS NULL AND n.purged_at IS NULL
  UNION ALL
  SELECT n.id, n.kind, n.name, n.version_id, n.modified_at, TRUE, 'Trash/' || p.label || '/' || to_char(n.trashed_at, 'YYYY-MM-DD') || ' ' || left(n.id::text, 8) || '/' || n.name
  FROM public.nodes n JOIN places p ON p.id = n.space_id WHERE n.trashed_at IS NOT NULL AND n.purged_at IS NULL
  UNION ALL
  SELECT c.id, c.kind, c.name, c.version_id, c.modified_at, t.trashed, t.path || '/' || c.name
  FROM public.nodes c JOIN tree t ON c.parent_id = t.id WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
), everything AS (
  SELECT * FROM tree
  UNION ALL SELECT n.id, n.kind, n.name, n.version_id, n.modified_at, FALSE, 'Lost/' || n.id || '/' || n.name
  FROM public.nodes n WHERE n.kind = 'file' AND n.purged_at IS NULL AND NOT EXISTS (SELECT 1 FROM tree t WHERE t.id = n.id)
), wanted AS (SELECT * FROM everything WHERE NOT trashed OR :'trash' = '1')
SELECT 'd', '-', 0, 0, '-', 'Files/' || label FROM places
UNION ALL SELECT 'd', '-', 0, 0, '-', path FROM wanted WHERE kind = 'folder'
UNION ALL SELECT CASE WHEN v.id IS NULL THEN 'x' ELSE 'f' END, COALESCE(v.blob_hash, '-'), COALESCE(v.size, 0), floor(extract(epoch FROM t.modified_at))::bigint, t.id::text, t.path
  FROM wanted t LEFT JOIN public.versions v ON v.id = t.version_id WHERE t.kind = 'file'
UNION ALL SELECT 'f', v.blob_hash, v.size, floor(extract(epoch FROM v.created_at))::bigint, v.id::text,
  'Older versions/' || t.path || '/' || to_char(v.created_at, 'YYYY-MM-DD HH24.MI.SS') || ' ' || left(v.id::text, 8) || COALESCE(substring(t.name FROM '\\.[^. ]{1,10}\$'), '')
  FROM wanted t JOIN public.versions v ON v.node_id = t.id WHERE v.id IS DISTINCT FROM t.version_id AND :'versions' = '1'
UNION ALL SELECT 't', '-', COUNT(*), 0, '-', '-' FROM everything WHERE trashed AND kind = 'file' AND :'trash' <> '1'
"

blob() { a=${1%"${1#??}"}; b=${1#??}; b=${b%"${b#??}"}; echo "/files/blobs/$a/$b/$1"; }

# Hash, ID and path: under a name that every disk takes
other_name() {
  mkdir -p "/out/Under another name" 2>/dev/null || true
  to="Under another name/$2"
  if cp "$(blob "$1")" "/out/$to" 2>/dev/null; then
    printf '%s%s%s\n' "$to" "$TAB" "$3" >> "$work/other"
    printf '%s  %s\n' "$1" "$to" >> "$work/sums"
  else
    rm -f "/out/$to"
    printf 'COULD NOT BE COPIED: %s\n' "$3" >> "$work/problems"
  fi
}

inside() {
  TAB=$(printf '\t')
  data=/var/lib/postgresql/data
  work=/tmp/work
  mkdir -p "$work"
  touch "/out/$MARK" || stop "Nothing can be written into this folder."
  owner=${OWNER:-$(stat -c %u:%g /out)}
  [ -d /files/blobs ] || stop "This is not the folder with the files: it has no \"blobs\"."
  [ -f /database/PG_VERSION ] || stop "This is not the folder of a database."
  [ "$(cat /database/PG_VERSION)" = "$PG_MAJOR" ] || stop "The database was made by PostgreSQL $(cat /database/PG_VERSION). Change IMAGE in this script to that version."

  echo "Reading the database, from a copy."
  mkdir -p "$data"
  # A folder of the person is given back as it was, however this ends
  before=$(stat -c '%u:%g %a' "$data")
  [ -z "${WORK:-}" ] || trap 'su postgres -s /bin/sh -c "pg_ctl -D $data  -m immediate -w stop" >/dev/null 2>&1 || true; find "$data" -mindepth 1 -delete; chown "${before% *}" "$data"; chmod "${before#* }" "$data"' EXIT
  need=$(du -sk /database | cut -f1)
  room=$(df -Pk "$data" | awk 'NR == 2 { printf "%.0f", $4 }')
  [ "$((need + need / 10))" -le "$room" ] || stop "The copy of the database needs $((need / 900)) MB, but the disk of Docker has only $((room / 1000)) MB free. Name an empty folder on another disk: --work FOLDER"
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
  # Without these numbers PostgreSQL can take the longest way
  psql -h /tmp -U dainas -d dainas -X -q -c 'ANALYZE public.nodes; ANALYZE public.versions; ANALYZE public.spaces' || true
  psql -h /tmp -U dainas -d dainas -X -q -At -F "$TAB" -v ON_ERROR_STOP=1 -v trash="${TRASH:-}" -v versions="${VERSIONS:-}" > "$work/list" <<SQL
$QUERY
SQL
  su postgres -s /bin/sh -c "pg_ctl -D '$data' -m fast -w stop" >/dev/null

  total=$(awk -F "$TAB" '$1 == "f" || $1 == "x"' "$work/list" | wc -l)
  bytes=$(awk -F "$TAB" '$1 == "f" { sum += $3 } END { printf "%.0f", sum }' "$work/list")
  left=$(awk -F "$TAB" '$1 == "t" { print $3 }' "$work/list")
  there=$(du -sk /out | cut -f1)
  free=$(df -Pk /out | awk 'NR == 2 { printf "%.0f", $4 }')
  [ "$((bytes / 1024))" -le "$((free + there))" ] || stop "Not enough space: $((bytes / 1000000)) MB are needed, $((free / 1000)) MB are free."
  echo "$total files, $((bytes / 1000000)) MB."
  [ "${left:-0}" -eq 0 ] || echo "Not among them: $left files in the trash. For these add --trash."

  # All folders, also those without a file. A name that this disk does not take is dealt with below.
  { awk -F "$TAB" '$1 == "d" { print $6 }' "$work/list"; awk -F "$TAB" '$1 == "f" { sub(/\/[^\/]*$/, "", $6); print $6 }' "$work/list"; } |
    sort -u | sed 's|^|/out/|' | tr '\n' '\0' | xargs -0 mkdir -p 2>/dev/null || true
  rm -rf "/out/Under another name" "/out/Under another name.txt" /out/PROBLEMS.txt

  : > "$work/problems"; : > "$work/sums"; : > "$work/other"; : > "$work/placed"
  n=0
  while IFS="$TAB" read -r kind hash size time id path; do
    case $kind in
      x) printf 'WITHOUT CONTENT in the database: %s\n' "$path" >> "$work/problems"; continue ;;
      f) ;;
      *) continue ;;
    esac
    n=$((n + 1))
    [ $((n % 2000)) -ne 0 ] || echo "$n of $total"
    from=$(blob "$hash")
    if [ ! -f "$from" ]; then printf 'MISSING on the server: %s\n' "$path" >> "$work/problems"; continue; fi
    if ! { [ -f "/out/$path" ] && [ "$(stat -c %s "/out/$path" 2>/dev/null)" = "$size" ]; }; then
      if ! cp "$from" "/out/$path" 2>/dev/null; then
        rm -f "/out/$path" 2>/dev/null || true
        other_name "$hash" "$id" "$path" # Too long, or with a sign that this disk does not know
        continue
      fi
    fi
    touch -d "@$time" "/out/$path" 2>/dev/null || true
    printf '%s%s%s%s%s\n' "$hash" "$TAB" "$id" "$TAB" "$path" >> "$work/placed"
  done < "$work/list"

  # Two names can be one for this disk, for example "a" and "A", or "a" and "a.". Then the second gets another name,
  # and the first is written again.
  if [ -s "$work/placed" ]; then
    cut -f3 "$work/placed" | sed 's|^|/out/|' | tr '\n' '\0' | xargs -0 stat -c '%d-%i' > "$work/inodes" || stop "Files disappeared while they were being written."
    [ "$(wc -l < "$work/inodes")" -eq "$(wc -l < "$work/placed")" ] || stop "Files disappeared while they were being written."
    paste "$work/inodes" "$work/placed" | awk -F "$TAB" -v sums="$work/sums" -v twice="$work/twice" -v first="$work/first" '
      BEGIN { printf "" > twice; printf "" > first }
      { if ($1 in seen) { print $2 "\t" $3 "\t" $4 > twice; print seen[$1] > first } else { seen[$1] = $2 "\t" $4; print $2 "  " $4 > sums } }'
    while IFS="$TAB" read -r hash path; do cp "$(blob "$hash")" "/out/$path" 2>/dev/null || true; done < "$work/first"
    while IFS="$TAB" read -r hash id path; do other_name "$hash" "$id" "$path"; done < "$work/twice"
  fi

  echo "Comparing every file with its checksum."
  cd /out
  compare() {
    [ -s "$1" ] || return 0
    sha256sum -c "$1" 2>/dev/null | sed -n 's/^\(.*\): FAILED\( open or read\)\{0,1\}$/\1/p' || true
  }
  compare "$work/sums" > "$work/failed"
  if [ -s "$work/failed" ]; then
    # Perhaps only cut off by an interruption: once more
    awk -v failed="$work/failed" 'BEGIN { while ((getline line < failed) > 0) bad[line] = 1 } substr($0, 67) in bad' "$work/sums" > "$work/again"
    while IFS= read -r line; do cp "$(blob "${line%%  *}")" "/out/${line#*  }" 2>/dev/null || true; done < "$work/again"
    compare "$work/again" | sed 's/^/DAMAGED: /' >> "$work/problems"
  fi

  good=$((total - $(wc -l < "$work/problems")))
  echo "$good of $total files are out and right."
  if [ -s "$work/other" ]; then
    echo "$(wc -l < "$work/other") of them could not keep their name. They lie in \"Under another name\"; the real names stand in \"Under another name.txt\"."
    { echo "The name here, and the real one:"; cat "$work/other"; } > "Under another name.txt" 2>/dev/null || cat "$work/other"
  fi
  if [ -s "$work/problems" ]; then
    echo "The others:"
    head -n 20 "$work/problems"
    { cp "$work/problems" PROBLEMS.txt 2>/dev/null && echo "All of them stand in PROBLEMS.txt."; } || { rm -f PROBLEMS.txt; tail -n +21 "$work/problems"; }
  fi
  echo "Writing everything to the disk."
  chown -R "$owner" /out 2>/dev/null || true
  sync
  echo "Done."
  [ ! -s "$work/problems" ] || exit 1
}

if [ "${1:-}" = --inside ]; then inside; else outside "$@"; fi
