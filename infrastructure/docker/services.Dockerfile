# The part of the server that is written in Rust
FROM rust:1-bookworm AS builder
WORKDIR /workspace

COPY crates/ crates/
COPY infrastructure/linux/notices.py infrastructure/linux/

RUN cargo build --release --locked --manifest-path crates/Cargo.toml -p dainas-server
# What the licences of its libraries ask for
RUN mkdir /licenses \
  && python3 -I infrastructure/linux/notices.py crates/Cargo.toml dainas-server "$(rustc -vV | sed -n 's/^host: //p')" > /licenses/LIBRARIES.txt \
  && cp "$(rustc --print sysroot)/share/doc/rust/COPYRIGHT-library.html" /licenses/RUST.html

FROM debian:bookworm-slim
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=builder /workspace/crates/target/release/dainas-server /usr/local/bin/dainas-server
COPY --from=builder /licenses /usr/share/licenses/6dainas
COPY LICENSE /usr/share/licenses/6dainas/LICENSE
# The same number as in the API: the key of the server may be read by its owner only
USER 1000:1000
EXPOSE 3100
CMD ["dainas-server"]
