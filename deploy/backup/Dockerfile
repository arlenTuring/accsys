FROM postgres:16.15-alpine3.24@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea

RUN apk add --no-cache age openssl rsync openssh-client

COPY --chmod=0755 backup.sh /accsys/backup.sh
