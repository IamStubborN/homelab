SHELL := /bin/bash

INTERNAL_STORAGE ?= /mnt/internal
VIDEO_DIR ?= $(INTERNAL_STORAGE)/torrents/tv

.PHONY: ip-test dns-leak-test update-containers check-runtime check-deploy prune danger-prune check-codecs

ip-test:
	docker run --rm --network=container:gluetun alpine:3.20 sh -c "apk add wget && wget -qO- https://ipinfo.io"

dns-leak-test:
	docker run --rm --network=container:gluetun ubuntu:22.04 sh -c "apt-get update && apt-get install curl inetutils-ping -y && curl https://raw.githubusercontent.com/macvk/dnsleaktest/master/dnsleaktest.sh -o dnsleaktest.sh && chmod +x dnsleaktest.sh && ./dnsleaktest.sh"

update-containers:
	@set -e; services=$$(python3 scripts/check-containers.py --list-managed); \
	test -n "$$services" || { echo "No running Watchtower services"; exit 1; }; \
	docker compose pull --ignore-buildable $$services; \
	docker compose up -d --no-deps --no-build --pull never $$services

check-runtime:
	@bad="$$(docker ps -q | xargs -r docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}|{{index .Config.Labels "com.docker.compose.project.config_files"}}|{{.Name}}' | awk -F'|' -v root="$(CURDIR)" 'index($$1, root) == 1 && $$2 !~ ("^" root "/compose.yml(,|$$)")')"; \
	if [[ -n "$$bad" ]]; then printf 'Containers launched outside root Compose:\n%s\n' "$$bad"; exit 1; fi
	@echo "All homelab containers use the root Compose entrypoint"

check-deploy:
	@./scripts/check-deploy.sh

prune:
	@echo "Refusing to run docker system prune without an explicit confirmation."
	@echo "Run: make danger-prune CONFIRM=DELETE_UNUSED_DOCKER_DATA"
	@exit 1

danger-prune:
	@if [[ "$(CONFIRM)" != "DELETE_UNUSED_DOCKER_DATA" ]]; then \
		echo "This removes unused Docker images, build cache, containers, and networks."; \
		echo "Run exactly: make danger-prune CONFIRM=DELETE_UNUSED_DOCKER_DATA"; \
		exit 1; \
	fi
	docker system prune -a -f

check-codecs:
	@find "$(VIDEO_DIR)" -type f \( -iname "*.mp4" -o -iname "*.mkv" -o -iname "*.avi" \) \
		-exec sh -c 'echo -n "{}: "; ffprobe -v error -select_streams v:0 -show_entries stream=codec_name -of default=noprint_wrappers=1:nokey=1 "{}"' \;
