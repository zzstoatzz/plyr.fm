# What the workflows run in: Ubuntu with the tools the repo's scripts call.
# `browser` adds the one playwright drives; keep its version equal to web/package.json.
FROM mirror.gcr.io/library/ubuntu:24.04 AS base

ENV DEBIAN_FRONTEND=noninteractive UV_LINK_MODE=copy
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends \
     bind9-dnsutils build-essential ca-certificates curl ffmpeg git jq libssl-dev openssl pkg-config \
     postgresql-client python3 redis-tools unzip xz-utils > /dev/null \
  && git config --system --add safe.directory '*'
RUN curl -fsSL https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.xz | tar -xJ -C /usr/local --strip-components=1 \
  && curl -fsSL https://ziglang.org/download/0.17.1/zig-x86_64-linux-0.17.1.tar.xz | tar -xJ -C /opt \
  && ln -s /opt/zig-x86_64-linux-0.17.1/zig /usr/local/bin/zig \
  && curl -fsSL https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-linux-x64.zip -o /tmp/bun.zip \
  && unzip -qj /tmp/bun.zip -d /usr/local/bin && ln -s bun /usr/local/bin/bunx && rm /tmp/bun.zip \
  && curl -fsSL https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz | tar -xz -C /usr/local/bin --strip-components=1 \
  && curl -fsSL https://fly.io/install.sh | FLYCTL_INSTALL=/usr/local sh > /dev/null

FROM base AS browser
RUN npx --yes playwright@1.61.1 install --with-deps --only-shell chromium > /dev/null
