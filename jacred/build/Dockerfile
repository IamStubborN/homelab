# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0-alpine@sha256:3cc3bbbbf93d82104892f42aa9106b6be4d120346dea0649643a97c801525256 AS build

RUN apk add --no-cache bash git
WORKDIR /src

# The upstream snapshot, local patch and overlay are the complete application input.
ADD --checksum=sha256:e2061a8dc016f2f1d3d7d21e6e9069135511e5e075f6bad6a585db72febf2e31 https://codeload.github.com/jacred-fdb/jacred/tar.gz/80929edc2749da67e997e06e6680c5dd3ae3ca42 /tmp/upstream.tar.gz
COPY crawl-recovery.patch /tmp/crawl-recovery.patch
RUN tar -xzf /tmp/upstream.tar.gz --strip-components=1 \
    && git apply --check /tmp/crawl-recovery.patch \
    && git apply /tmp/crawl-recovery.patch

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

# Keep the upstream web UI, defaults, entrypoint and runtime unchanged.
FROM ghcr.io/jacred-fdb/jacred@sha256:71cbe7c3713f495d54916a3b91a6d473e94ebb2f0cce451144580f5b9938e98e
COPY --from=build --chown=jacred:jacred --chmod=550 /publish/JacRed /app/JacRed
LABEL com.centurylinklabs.watchtower.enable="false" \
      org.opencontainers.image.version="3.21.1-homelab-crawl-diagnostics-20261219" \
      org.opencontainers.image.source="https://github.com/jacred-fdb/jacred" \
      org.opencontainers.image.revision="80929edc2749da67e997e06e6680c5dd3ae3ca42+homelab-crawl-diagnostics"
