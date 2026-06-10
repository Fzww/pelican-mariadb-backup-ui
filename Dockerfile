FROM --platform=$TARGETOS/$TARGETARCH node:24-bookworm-slim

LABEL org.opencontainers.image.authors="delgiudiceleo@gmail.com"
LABEL org.opencontainers.image.description="MariaDB/MySQL backup web UI for Pelican"

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    mariadb-client \
    gzip \
    tzdata \
    ca-certificates \
    tini \
 && rm -rf /var/lib/apt/lists/*

RUN useradd -m -d /home/container -s /bin/bash container

WORKDIR /opt/mariadb-backup-ui

COPY app/package.json ./package.json
RUN npm install --omit=dev

COPY app/server.js ./server.js

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh \
 && mkdir -p /home/container/backups \
 && chown -R container:container /home/container /opt/mariadb-backup-ui

USER container
ENV USER=container HOME=/home/container
WORKDIR /home/container

STOPSIGNAL SIGINT
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["/entrypoint.sh"]