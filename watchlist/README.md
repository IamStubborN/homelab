# watchlist-service

MCP access to the Lampa lists of the household for Hermes and Claude. Lampa keeps
its lists in a [CUB](https://cub.best) account, so the service talks to the
[official CUB API](https://cub.best/developer/) and changes reach every TV with
the next synchronization.

| Lampa | CUB | Tools |
|---|---|---|
| Позже, Закладки, Нравится, История | bookmarks | read, add, remove, move |
| Смотрю, Просмотрено, Запланировано, Продолжение следует, Брошено | bookmarks | the same, only with CUB Premium |
| Own lists | collections | create, rename, fill, delete |
| Upcoming episodes and premieres of titles in the bookmarks except История and Брошено; collections do not count | calendar | read |

Lampa shows collections only through CUB's own «Коллекции» plugin, which
`lampa/config/lampainit-invc.js` adds to every client of this Lampa server
(«Коллекции» → «Мои коллекции»). The plugin displays them; editing is up to this
service or the CUB site. `hermes/shared/skills/watchlist/SKILL.md` defines what
each list is for.

There is deliberately no tool that clears a list. `delete_collection` needs the
exact title of the collection. Other people's public collections are not
reachable. CUB identifies a bookmark only by its TMDB number, which a film and a
series can share; the service refuses such a second title instead of mixing them.

## Access

- `POST /internal/mcp` on the `agent-tools` and `jacred` (for the TMDB proxy of
  Lampa) networks with a bearer token per client; no port is published and Traefik does not route here.
- `python -m watchlist_service.server --stdio` for a client that can already run
  commands on the host, such as Claude over SSH.

The CUB sign-in is OAuth 2.0 Device Flow with the rights `profile`,
`bookmarks:read`, `bookmarks:write`, `collections:read` and `collections:write`.
Tokens live only in the `watchlist-state` volume (mode 0600). The access token
lasts 24 hours and is renewed about once a day even while nobody uses the
service, because the refresh token dies after 90 days. A refresh token
works once and its reuse revokes the sign-in, so never copy the volume to a
second running instance and never restore an old copy: sign in again instead.
A lost answer to a renewal has the same effect and also needs a new sign-in.

CUB documents a limit of 500 titles per list for imports (2000 with Premium). What
happens when a tool adds to a full list is not documented and not tested.

## Set up

1. Create the tokens in `watchlist/secrets/` (ignored by Git). The service runs
   as UID 1000 and Hermes as UID 10000, and an unreadable file breaks every
   Hermes secret, so the files are 0644 inside a 0700 directory:

   ```sh
   install -d -m 0700 watchlist/secrets
   for profile in primary secondary; do
     openssl rand -hex 32 > "watchlist/secrets/$profile.watchlist_api_token"
     chmod 0644 "watchlist/secrets/$profile.watchlist_api_token"
   done
   ```

2. `docker compose up -d --build watchlist-service`
3. The account owner registers an application at <https://cub.best/oauth-apps>:
   type «Мобильное, ТВ, плагин» (it has no secret), with the five rights above. The required
   redirect address is unused; enter `http://localhost`.
   A draft works for its owner without moderation.
4. Sign in, open the printed address and allow access:

   ```sh
   docker exec -it watchlist-service python -m watchlist_service.cli login --client-id CLIENT_ID --profile "PROFILE"
   ```

   The address may name a CUB mirror; the same path on `cub.best` works too.
   The profile must be the one that the TVs use. `cli profile NAME` changes it
   and `cli status` prints the size of every list.
5. Hermes: add the `watchlist` block from
   `hermes/profiles/*/config/config.yaml` to the live
   `hermes/private-profiles/*/config/config.yaml`, then recreate
   `hermes-primary` and `hermes-secondary`.

6. Claude Code, on a machine with SSH access to the host:

   ```sh
   claude mcp add --scope user watchlist -- ssh -T HOST docker exec -i watchlist-service python -m watchlist_service.server --stdio
   ```

To disconnect the service, remove the application at
<https://cub.best/account-apps>.

## Tests

The tests run against a local stand-in for CUB and never contact the real one:

```sh
cd watchlist
uv run --with-requirements requirements.txt --with pytest --with httpx python -m pytest
```
