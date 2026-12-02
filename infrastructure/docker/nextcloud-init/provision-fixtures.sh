#!/bin/sh
set -eu

# Runs inside the isolated staging Nextcloud container on first install.
# Creates synthetic users A and B with separate multi-level fixture trees.

USER_A="${STAGING_USER_A:-testuser_a}"
PASS_A="${STAGING_USER_A_PASSWORD:-change_me_user_a}"
USER_B="${STAGING_USER_B:-testuser_b}"
PASS_B="${STAGING_USER_B_PASSWORD:-change_me_user_b}"
STAGING_PORT="${STAGING_NEXTCLOUD_PORT:-18080}"

export OC_PASS="${PASS_A}"
php /var/www/html/occ user:add --password-from-env --display-name="Test User Alpha" "${USER_A}" || true

export OC_PASS="${PASS_B}"
php /var/www/html/occ user:add --password-from-env --display-name="Test User Beta" "${USER_B}" || true

mkdir -p "/var/www/html/data/${USER_A}/files/Projects/Architecture"
printf "6DAiNAS synthetic root note for user A\n" > "/var/www/html/data/${USER_A}/files/notes-a.txt"
printf "6DAiNAS synthetic fixture A\n" > "/var/www/html/data/${USER_A}/files/Projects/readme-a.txt"
printf "# Architecture Spec A\nIsolated Nextcloud user A fixture.\n" > "/var/www/html/data/${USER_A}/files/Projects/Architecture/spec-a.md"

mkdir -p "/var/www/html/data/${USER_B}/files/PrivateB/Finance"
printf "6DAiNAS synthetic fixture B\n" > "/var/www/html/data/${USER_B}/files/PrivateB/secret-b.txt"
printf "category,amount\ncloud,42\n" > "/var/www/html/data/${USER_B}/files/PrivateB/Finance/budget-b.csv"

chown -R www-data:www-data /var/www/html/data
php /var/www/html/occ files:scan --all || true

# Ensure loopback staging port and container hostname are trusted
php /var/www/html/occ config:system:set trusted_domains 0 --value="localhost" || true
php /var/www/html/occ config:system:set trusted_domains 1 --value="127.0.0.1" || true
php /var/www/html/occ config:system:set trusted_domains 2 --value="127.0.0.1:${STAGING_PORT}" || true
php /var/www/html/occ config:system:set trusted_domains 3 --value="nextcloud-staging" || true
