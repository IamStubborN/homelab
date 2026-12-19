FROM alpine:3.22

RUN apk add --no-cache bash ca-certificates curl tzdata util-linux jq

COPY quick-gate.sh /usr/local/bin/quick-gate.sh
COPY run-job.sh /usr/local/bin/run-job.sh
COPY rotate-jacred-logs.sh /usr/local/bin/rotate-jacred-logs.sh
COPY lostfilm-auth-check.sh /usr/local/bin/lostfilm-auth-check.sh
COPY crontab /etc/crontabs/root
RUN chmod 0755 /usr/local/bin/run-job.sh /usr/local/bin/rotate-jacred-logs.sh /usr/local/bin/lostfilm-auth-check.sh

ENTRYPOINT ["sh", "-ec", "if [ -d /run/lampa-priority ]; then chmod 1777 /run/lampa-priority; fi; exec crond -f -l 2"]
