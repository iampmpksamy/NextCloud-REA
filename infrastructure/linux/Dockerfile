# Builds and signs the packages for Linux. An old Ubuntu on purpose: what is built here also runs on newer systems.
FROM ubuntu:22.04
ARG RUST=1.92.0
# Only for networks that look into connections: extra-ca.crt is trusted as well. The Dockerfile is named because it is always there
COPY Dockerfile extra-ca* /usr/local/share/ca-certificates/
ENV DEBIAN_FRONTEND=noninteractive CARGO_HOME=/cargo RUSTUP_HOME=/rustup PATH=/rustup-bin/bin:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends \
      apt-utils build-essential ca-certificates createrepo-c curl desktop-file-utils appstream dpkg-dev file flatpak gnupg ostree \
      librsvg2-common libwebkit2gtk-4.1-dev pkg-config python3 rpm \
  && rm -rf /var/lib/apt/lists/* && update-ca-certificates
RUN cd /tmp && curl -fsSLO https://static.rust-lang.org/rustup/archive/1.28.2/x86_64-unknown-linux-gnu/rustup-init \
  && echo "20a06e644b0d9bd2fbdbfd52d42540bdde820ea7df86e92e533c073da0cdd43c  rustup-init" | sha256sum -c \
  && chmod +x rustup-init && CARGO_HOME=/rustup-bin ./rustup-init -y --no-modify-path --profile minimal --default-toolchain $RUST \
  && rm rustup-init && mkdir -p /cargo && chmod 1777 /cargo
