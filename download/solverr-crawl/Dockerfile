FROM ghcr.io/unseensnick/solverr@sha256:4572017ce5138ba080136a3cbc3349eefe5aeba6dafd971d798247e17f1b3a2a
COPY --chmod=644 src/config.py src/dtos.py src/flaresolverr.py src/flaresolverr_service.py /app/
COPY --chmod=644 src/engines/stealth_engine.py /app/engines/stealth_engine.py
ENV BROWSER_SERIAL_MODE=true
LABEL com.centurylinklabs.watchtower.enable="false" \
      org.opencontainers.image.version="1.10.0-homelab-crawl-admission-20261226"
