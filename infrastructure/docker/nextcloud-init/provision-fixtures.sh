#!/bin/sh
set -eu

# Runs inside the isolated staging Nextcloud container on first install.
# Creates synthetic users A and B with non-sensitive fixture files for integration testing.

export OC_PASS="${STAGING_USER_A_PASSWORD:-change_me_user_a}"
php /var/www/html/occ user:add --password-from-env --display-name="Test User A" "${STAGING_USER_A:-testuser_a}" || true

export OC_PASS="${STAGING_USER_B_PASSWORD:-change_me_user_b}"
php /var/www/html/occ user:add --password-from-env --display-name="Test User B" "${STAGING_USER_B:-testuser_b}" || true

mkdir -p "/var/www/html/data/${STAGING_USER_A:-testuser_a}/files/Projects"
printf "6DAiNAS synthetic fixture A\n" > "/var/www/html/data/${STAGING_USER_A:-testuser_a}/files/Projects/readme-a.txt"

mkdir -p "/var/www/html/data/${STAGING_USER_B:-testuser_b}/files/PrivateB"
printf "6DAiNAS synthetic fixture B\n" > "/var/www/html/data/${STAGING_USER_B:-testuser_b}/files/PrivateB/secret-b.txt"

chown -R www-data:www-data /var/www/html/data
php /var/www/html/occ files:scan --all || true
