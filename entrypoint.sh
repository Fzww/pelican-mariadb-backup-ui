#!/bin/bash
cd /home/container

export TZ="${TZ:-Europe/Paris}"

echo "Timezone: $TZ"
date
node -v
mariadb-dump --version || mysqldump --version

MODIFIED_STARTUP=$(eval echo "$(echo "${STARTUP}" | sed -e 's/{{/${/g' -e 's/}}/}/g')")

echo ":/home/container$ ${MODIFIED_STARTUP}"
exec ${MODIFIED_STARTUP}