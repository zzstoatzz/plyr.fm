FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim
# the base image is older than Debian's fix for CVE-2026-136270
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends libc6 libc-bin > /dev/null \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_NO_DEV=1
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-install-project
COPY src ./src
RUN uv sync --locked
ENV PATH="/app/.venv/bin:$PATH" PORT=8080
CMD ["python", "-m", "plyr_moderation", "serve"]
