# The same major version as the Neon branch, with pgvector: it dumps, and it restores the dump to check it.
FROM pgvector/pgvector:pg17@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends age ca-certificates curl jq rclone > /dev/null \
  && rm -rf /var/lib/apt/lists/*
COPY --chmod=755 backup /opt/backup/backup
COPY contents.sql recipients.txt /opt/backup/
USER postgres
WORKDIR /tmp
ENTRYPOINT []
CMD ["/opt/backup/backup"]
