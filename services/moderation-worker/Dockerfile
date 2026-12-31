# syntax=docker/dockerfile:1.7
# Build from the repository root.
FROM --platform=$TARGETPLATFORM debian:bookworm-slim AS builder

ARG ZIG_VERSION=0.17.1
ARG TARGETARCH

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl libc6-dev python3 libcurl4-openssl-dev libpq-dev libcairo2-dev libglib2.0-dev \
    && rm -rf /var/lib/apt/lists/*

# Zig 0.17.1 from the PyPI `ziglang` wheel (the official release binaries),
# pinned by sha256 and unpacked without pip; the same pin as backend.
RUN set -eux; \
    case "${TARGETARCH}" in \
        amd64) wheel=ziglang-${ZIG_VERSION}-py3-none-manylinux_2_12_x86_64.manylinux2010_x86_64.musllinux_1_1_x86_64.whl; wheel_sha256=ea6cc5d87b033cf0aedfbc8f9549a908cae6c50ac31f1698188fa48a74524b54 ;; \
        arm64) wheel=ziglang-${ZIG_VERSION}-py3-none-manylinux_2_17_aarch64.manylinux2014_aarch64.musllinux_1_1_aarch64.whl; wheel_sha256=b7c5f02fccd40f89b999ee16a1f5ddced56e6182370f8affe494bcf8a28cf07e ;; \
        *) echo "unsupported target architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://files.pythonhosted.org/packages/py3/z/ziglang/${wheel}" -o /tmp/zig.whl; \
    echo "${wheel_sha256}  /tmp/zig.whl" | sha256sum --check -; \
    python3 -c "import zipfile; zipfile.ZipFile('/tmp/zig.whl').extractall('/tmp/zigwheel')"; \
    mv /tmp/zigwheel/ziglang /opt/zig; \
    chmod +x /opt/zig/zig; \
    rm -rf /tmp/zig.whl /tmp/zigwheel

ENV PATH=/opt/zig:$PATH
ENV ZIG_GLOBAL_CACHE_DIR=/root/.cache/zig
WORKDIR /build
COPY services/moderation-worker/build ./
COPY services/moderation-worker/src ./src
RUN ./build -O ReleaseSafe

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libcurl4 libpq5 libcairo2 libglib2.0-0 ffmpeg fonts-dejavu-core tzdata \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /build/zig-out/bin/main /usr/local/bin/moderation
ENV XDG_CACHE_HOME=/tmp/plyr-cache
USER nobody
CMD ["moderation", "loop"]
