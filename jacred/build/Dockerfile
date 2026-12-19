# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0-alpine@sha256:3cc3bbbbf93d82104892f42aa9106b6be4d120346dea0649643a97c801525256 AS build

RUN apk add --no-cache bash git nodejs npm
WORKDIR /src

# The upstream snapshot, local patch and overlay are the complete application input.
ADD --checksum=sha256:e2061a8dc016f2f1d3d7d21e6e9069135511e5e075f6bad6a585db72febf2e31 https://codeload.github.com/jacred-fdb/jacred/tar.gz/80929edc2749da67e997e06e6680c5dd3ae3ca42 /tmp/upstream.tar.gz
COPY crawl-recovery.patch /tmp/crawl-recovery.patch
RUN tar -xzf /tmp/upstream.tar.gz --strip-components=1 \
    && git apply --check /tmp/crawl-recovery.patch \
    && git apply /tmp/crawl-recovery.patch

# The web UI comes from the same snapshot; the patch and overlay do not touch it.
RUN bash ./scripts/build-web-ui.sh

COPY overlay/ ./

ARG TARGETARCH
COPY packages.*.lock.json /locks/
RUN case "$TARGETARCH" in \
      amd64) rid=linux-musl-x64 ;; \
      arm64) rid=linux-musl-arm64 ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && cp "/locks/packages.$rid.lock.json" packages.lock.json \
    && dotnet publish JacRed.csproj \
      --runtime "$rid" --configuration Release --self-contained true \
      --output /publish --verbosity minimal \
      -p:PublishSingleFile=true -p:PublishTrimmed=false -p:DebugType=None \
      -p:EnableCompressionInSingleFile=false -p:RestoreLockedMode=true

# Upstream's runtime stage. Its published image is no longer public, so build it here.
FROM alpine:3.23.3@sha256:25109184c71bdad752c8312a8623239686a9a2071e8825f20acb8f2198c3f659
RUN apk add --no-cache ca-certificates curl dumb-init icu-libs libgcc libintl libstdc++ tzdata \
    && apk upgrade --no-cache \
    && addgroup -g 1000 -S jacred \
    && adduser -u 1000 -S jacred -G jacred -s /sbin/nologin -h /app \
    && mkdir -p /app/Data/fdb /app/Data/temp /app/Data/tracks /app/config /app/defaults \
    && touch /app/Data/temp/stats.json \
    && chown -R jacred:jacred /app \
    && chmod -R 750 /app
WORKDIR /app
COPY --from=build --chown=jacred:jacred --chmod=550 /publish/JacRed /app/JacRed
COPY --from=build --chown=jacred:jacred --chmod=750 /publish/wwwroot /app/wwwroot
COPY --from=build --chown=jacred:jacred --chmod=750 /publish/Data /app/Data
COPY --from=build --chown=jacred:jacred /publish/Data/init.conf /publish/Data/init.yaml /app/defaults/
COPY --from=build --chown=jacred:jacred --chmod=550 /src/entrypoint.sh /entrypoint.sh
ENV JACRED_VERSION=3.21.1 \
    DOTNET_EnableDiagnostics=0 \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1 \
    DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=0 \
    DOTNET_USE_POLLING_FILE_WATCHER=1 \
    ASPNETCORE_URLS=http://0.0.0.0:9117 \
    ASPNETCORE_ENVIRONMENT=Production \
    TZ=UTC \
    UMASK=0027
USER jacred:jacred
VOLUME ["/app/Data", "/app/config"]
EXPOSE 9117/tcp
HEALTHCHECK --interval=30s --timeout=15s --start-period=45s --retries=3 --start-interval=5s \
    CMD curl -f -s --max-time 10 http://127.0.0.1:9117/health || exit 1
ENTRYPOINT ["dumb-init", "--", "/entrypoint.sh"]
CMD ["./JacRed"]
LABEL com.centurylinklabs.watchtower.enable="false" \
      org.opencontainers.image.version="3.21.1-homelab-crawl-isolation-20261219" \
      org.opencontainers.image.source="https://github.com/jacred-fdb/jacred" \
      org.opencontainers.image.revision="80929edc2749da67e997e06e6680c5dd3ae3ca42+homelab-crawl-isolation"
