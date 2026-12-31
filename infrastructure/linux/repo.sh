#!/bin/sh
# Runs inside the image of infrastructure/linux/Dockerfile. Makes a folder that any web server can give out, from which
# apt, dnf and zypper install and update. /in has the packages, /out gets the folder, /key is the secret signing key.
#   ADDRESS  where the folder will be, as https://packages.example.com
set -eu
address=${ADDRESS:?}
case $address in https://*[!A-Za-z0-9./:_-]* | *' '*) echo "This is no address: $address" >&2; exit 1 ;; https://?* | http://127.0.0.1:*) ;; *) echo "The address has to begin with https://" >&2; exit 1 ;; esac
export GNUPGHOME=$(mktemp -d)
trap 'gpgconf --kill all; rm -rf "$GNUPGHOME"' EXIT
trap 'exit 1' INT TERM
gpg --batch --quiet --import /key
key=$(gpg --batch --list-secret-keys --with-colons | awk -F: '$1 == "fpr" { print $10; exit }')
[ -n "$key" ] || { echo "There is no secret key in this file" >&2; exit 1; }
sign() { gpg --batch --yes --digest-algo SHA512 --local-user "$key" "$@"; }
[ -z "$(ls -A /out)" ] || { echo "The folder for the result is not empty" >&2; exit 1; }

gpg --batch --armor --export "$key" > /out/6dainas.asc
gpg --batch --export "$key" > /out/6dainas.gpg

# ── apt: one signed list with the checksums of everything ──
mkdir -p /out/deb/pool /out/deb/dists/stable/main/binary-amd64
cp /in/*.deb /out/deb/pool/
cd /out/deb
apt-ftparchive packages pool > dists/stable/main/binary-amd64/Packages
gzip -9nk dists/stable/main/binary-amd64/Packages
apt-ftparchive -o APT::FTPArchive::Release::Origin=6DAiNAS -o APT::FTPArchive::Release::Label=6DAiNAS \
  -o APT::FTPArchive::Release::Suite=stable -o APT::FTPArchive::Release::Codename=stable \
  -o APT::FTPArchive::Release::Architectures=amd64 -o APT::FTPArchive::Release::Components=main \
  release dists/stable > /tmp/Release
mv /tmp/Release dists/stable/Release
sign --clearsign -o dists/stable/InRelease dists/stable/Release
sign --armor --detach-sign -o dists/stable/Release.gpg dists/stable/Release
cat > 6dainas.sources <<SOURCES
Types: deb
URIs: $address/deb
Suites: stable
Components: main
Architectures: amd64
Signed-By: /usr/share/keyrings/6dainas.gpg
SOURCES

# ── dnf and zypper: every package is signed, and the list as well ──
mkdir -p /out/rpm
cp /in/*.rpm /out/rpm/
cd /out/rpm
for f in *.rpm; do rpmsign -D "__gpg /usr/bin/gpg" -D "_gpg_name $key" -D "_gpg_digest_algo sha512" --addsign "$f" > /dev/null 2>&1 || { echo "$f could not be signed" >&2; exit 1; }; done
createrepo_c --quiet --checksum sha256 .
sign --armor --detach-sign -o repodata/repomd.xml.asc repodata/repomd.xml
# The key lies on the computer. With an address here, whoever takes over the web server could bring a key of their own
cat > 6dainas.repo <<REPO
[6dainas]
name=6DAiNAS Cloud
baseurl=$address/rpm
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=file:///etc/pki/rpm-gpg/6dainas.asc
REPO

cd /out
find . -type f ! -name SHA256SUMS | sort | xargs sha256sum > /tmp/sums && mv /tmp/sums SHA256SUMS
sign --armor --detach-sign -o SHA256SUMS.asc SHA256SUMS
echo "Signed with $key"
