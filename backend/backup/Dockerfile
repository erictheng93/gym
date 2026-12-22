# pg_dump must not be older than the server (postgis/postgis:17-3.4 in docker-compose.yml)
FROM postgres:17-alpine

RUN apk add --no-cache rclone tzdata \
    && mkdir /backups && chown postgres:postgres /backups
COPY --chmod=755 backup.sh /usr/local/bin/backup.sh

# Remotes come from RCLONE_CONFIG_* variables; there is no config file
ENV RCLONE_CONFIG=/dev/null

USER postgres
ENTRYPOINT []
CMD ["backup.sh", "loop"]
