# Builds and signs the packages for Linux. An old Ubuntu on purpose: what is built here also runs on newer systems.
FROM ubuntu:22.04
ARG RUST=1.92.0
# Only for networks that look into connections: extra-ca.crt is trusted as well. The Dockerfile is named because it is always there
COPY Dockerfile extra-ca* /usr/local/share/ca-certificates/
ENV DEBIAN_FRONTEND=noninteractive CARGO_HOME=/cargo RUSTUP_HOME=/rustup PATH=/rustup-bin/bin:$PATH
# The AppImage takes libraries from here, so all of them are brought up to date first
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends \
      apt-utils build-essential ca-certificates createrepo-c curl desktop-file-utils appstream dpkg-dev file flatpak gnupg ostree \
      librsvg2-common libwebkit2gtk-4.1-dev patchelf pkg-config python3 rpm squashfs-tools \
  && rm -rf /var/lib/apt/lists/* && update-ca-certificates
RUN cd /tmp && curl -fsSLO https://static.rust-lang.org/rustup/archive/1.28.2/x86_64-unknown-linux-gnu/rustup-init \
  && echo "20a06e644b0d9bd2fbdbfd52d42540bdde820ea7df86e92e533c073da0cdd43c  rustup-init" | sha256sum -c \
  && chmod +x rustup-init && CARGO_HOME=/rustup-bin ./rustup-init -y --no-modify-path --profile minimal --default-toolchain $RUST \
  && rm rustup-init && mkdir -p /cargo && chmod 1777 /cargo
# For the plugins of Dolphin. Those for KDE 6 are built with kde6.Dockerfile
RUN apt-get update && apt-get install -y --no-install-recommends cmake extra-cmake-modules libkf5coreaddons-dev libkf5kio-dev qtbase5-dev && rm -rf /var/lib/apt/lists/*
# The first part of an AppImage, which opens the rest
RUN curl -fsSL -o /opt/appimage-runtime https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64 \
  && echo "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d  /opt/appimage-runtime" | sha256sum -c && chmod 644 /opt/appimage-runtime
