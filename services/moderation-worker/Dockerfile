# Built from the repo root: the worker runs three of the services as they are.
FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim AS build
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends build-essential ca-certificates git > /dev/null
WORKDIR /app/services
ENV UV_LINK_MODE=copy UV_NO_CACHE=1 UV_COMPILE_BYTECODE=1 UV_PYTHON_INSTALL_DIR=/app/python
COPY services/osprey osprey
RUN osprey/scripts/setup && rm -rf osprey/.osprey/.git
COPY services/herald herald
RUN cd herald && uv sync --locked --no-dev -q
COPY services/moderation moderation
RUN cd moderation && uv sync --locked --no-dev -q

FROM python:3.13-slim-bookworm
# ffprobe measures a track before it is scanned
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates ffmpeg > /dev/null \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app/services
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY --from=build /app /app
COPY services/moderation-worker/worker.py moderation-worker/worker.py
CMD ["herald/.venv/bin/python", "moderation-worker/worker.py", "loop"]
