# What the workflows run in: Ubuntu with the tools the repo's scripts call.
# `python` is the smaller one for moderate.yml, which runs every few minutes: each workflow
# caches its own copy, and the runner keeps only so much for all of plyr.fm. `browser` adds the one playwright
# drives; keep its version equal to apps/web/package.json.
FROM mirror.gcr.io/library/ubuntu:24.04 AS python

ENV DEBIAN_FRONTEND=noninteractive UV_LINK_MODE=copy
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends build-essential ca-certificates curl ffmpeg git jq python3 > /dev/null \
  && git config --system --add safe.directory '*' \
  && curl -fsSL https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz | tar -xz -C /usr/local/bin --strip-components=1

FROM python AS base
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends \
     bind9-dnsutils libssl-dev openssl pkg-config \
     postgresql-client redis-tools unzip xz-utils > /dev/null
RUN curl -fsSL https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.xz | tar -xJ -C /usr/local --strip-components=1 \
  && curl -fsSL https://ziglang.org/download/0.17.1/zig-x86_64-linux-0.17.1.tar.xz | tar -xJ -C /opt \
  && ln -s /opt/zig-x86_64-linux-0.17.1/zig /usr/local/bin/zig \
  && curl -fsSL https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-linux-x64.zip -o /tmp/bun.zip \
  && unzip -qj /tmp/bun.zip -d /usr/local/bin && ln -s bun /usr/local/bin/bunx && rm /tmp/bun.zip \
  && curl -fsSL https://fly.io/install.sh | FLYCTL_INSTALL=/usr/local sh > /dev/null

FROM base AS browser
RUN npx --yes playwright@1.61.1 install --with-deps --only-shell chromium > /dev/null
