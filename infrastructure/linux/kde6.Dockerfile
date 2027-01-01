# Builds the plugins for Dolphin of KDE 6. They run with the Qt they were built with, or a newer one: Debian 13 has Qt 6.8.
FROM debian:trixie-slim
COPY kde6.Dockerfile extra-ca* /usr/local/share/ca-certificates/
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates cmake extra-cmake-modules g++ make libkf6coreaddons-dev libkf6kio-dev qt6-base-dev \
  && rm -rf /var/lib/apt/lists/* && update-ca-certificates
