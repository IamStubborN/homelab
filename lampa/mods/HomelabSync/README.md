# Household progress and history extension

`HomelabSync` is a local dynamic Lampac module. It serves its own JavaScript at
`/homelab-sync.js` (or `/homelab-sync/js/{token}`), with the native ownership guard loaded first. The response is `no-store`; its serialized configuration
uses Lampac's existing assigned identity and optional route token. Progress reads
go directly to the existing authenticated `/timecode/dump` endpoint once, then to
its incremental `/timecode/changelog?since=` (including tombstones; truncated
pages continue in the same pull). A full dump is repeated every six hours and on
profile change; a Lampac without the changelog (no rows, or a client error such as
404 on that route) falls back to dumps. The owned
Continue Watching row reads `GET /homelab-sync/resume` and writes
`POST /homelab-sync/resume/v2`, using
Lampac’s existing identity and profile namespace. It introduces no account system
or direct connection to the native SQLite database.

The module is mounted read-only at `/lampac/mods/HomelabSync` and registered via
`LampaWeb.customPlugins`. In deployments requiring a token-bearing script URL,
configure its token route privately, as for native TimeCode; flat custom plugin
URLs are not automatically converted to token routes. Never commit tokens.

## Optional Anime Skip timestamps

The existing AniSkip lookup uses MyAnimeList IDs. Anime Skip is an independent,
optional GraphQL source. Leave `ANIME_SKIP_CLIENT_ID` unset to disable it.
For production, [create a client ID](https://anime-skip.com/account/api-clients)
and supply it in the private Compose environment when recreating `lampa`.
The shared ID in the [API documentation](https://github.com/anime-skip/web/blob/main/src/content/api.md)
is for exploration only. The client ID stays on the server.

On an anime cache miss with a known duration, the module reuses the ani.zip
mapping. Anime Skip receives the AniList show ID and, for one unambiguous
season and episode match, the Anime Skip episode ID. The module requires a
duration match within two seconds. Only manual prompts use these timestamps.
An unavailable source leaves the other providers' results intact.

## Profile upgrade

Build the matching runtime image before switching clients. Its TimeCode
template uses this module for routing. The updater requires both pieces.
Keep the previous image and checkout together for rollback.

By default, the server scope includes both the CUB account and profile
IDs, or a separate guest scope, in addition to the configured Lampac profile.
Existing shared data stays at the old addresses. On the first upgraded
launch, a device can reuse its prior route only when a signed-in main
profile has the exact previous Continue cache for that account, profile,
timeline slot and assigned UID. The cache must contain confirmed server
revisions. This establishes prior use of the shared area, not authorship of
individual records. The check runs once. It never grants access from a new
login, a guest session, an empty cache or a different profile.

For devices that share one verified main profile, the server can route that
exact CUB account and profile to the original history, including on fresh
installs. Before enabling this, verify ownership, back up both stores and
check that the separate profile has no progress or pending writes to merge.
Place the uppercase SHA-256 digest of the UTF-8 string consisting of the
resolved Lampac user ID, one LF and the exact `cub-<account>-<profile>` value
(no final LF) in private `database/homelab-sync-history.sha256`. Restart Lampac
to register the MVC filter. Removing the file and restarting restores the
previous routing. This selector is not authentication. Keep the instance private.

Only TimeCode history reads and writes, home rows and resume requests use
this alias. Preferences, local slot ownership, guests and other profiles keep
their existing routes. No records are copied. Confirm both routes return
the same progress and resume data after restarting. Clients with an existing
incremental cursor may need a reload for a full refresh.

An explicit local mapping takes priority over cache detection. For a replacement device or missing
cache, verify the owner of the old area first. While signed in to that
main account, set the local mapping in the Lampa console and reload.

```js
Lampa.Storage.set('homelab_legacy_cub_account', String(Lampa.Account.Permit.account.id))
```

For a verified guest-owned area use the literal string `'guest'` instead.
Leave the setting empty if ownership is uncertain. This is a route selection.
It does not merge or delete histories. Other accounts use isolated scopes.
A mapped main profile uses the former shared route and secondary profiles use
their legacy profile routes. Avoid simultaneous writers from old clients.

`GET/POST /homelab-sync/preferences` reads and merges approved settings per
owner. Client-specific credentials and service URLs stay on the device.
Language changes may require restarting Lampa. Queued native CUB bookmarks
wait in memory for the original profile and a refreshed bookmark map.
Closing Lampa before that retry can lose a pending change.

## Behavior

- Pull playback progress at startup, on focus/foreground/pageshow, on navigation
  and player close, and once a minute outside playback. Bursts share a request;
  scheduled attempts are at least 15 seconds apart, with a 10-second timeout.
  Every caller (screens, panels, the main row) reuses a result younger than
  10 seconds (3 seconds after a failure) instead of issuing another request.
- Use the owner and legacy mapping rules above. Discard old
  responses and clear the extension's in-memory snapshot on profile changes.
- Repair older imports into native timeline storage through public Timeline
  `read`/`update` notifications, coalesced into one pass per native batch.
  Preserve newer local positions and retain delete
  timestamps/duration. Reading back storage rebuilds native indexes without
  echoing playback writes. Ambiguous hashes belonging to different cards are
  retained for our own history but are not imported into native hash storage.
- Add **История дома** through `Menu.addButton` and `Component.add`, using the
  public Category maker for mobile layouts, TV navigation and pagination.
  Pages contain up to 20 cards. Search, dates, status, type and sort order
  are local to this screen. After confirmation **Скрыть из истории** hides
  the card on this device for this profile. Use **Поиск и фильтры → Скрытые**
  and **Вернуть в историю** to restore it. Progress, Continue Watching and
  CUB history are unchanged.
  Combine Lampac progress with CUB's event history; refetch CUB events on refresh,
  including rewatches. The open owned panel updates without a PWA reload.
  A profile switch hides the entire old list immediately, closes its panel and
  invalidates late callbacks. Server isolation still depends on the configured
  Lampac identity and profile routing.
  Equivalent polls keep the same panel and focus. **Продолжить** always uses
  the latest resume position, even when its label stays the same.
  Background polls repaint the progress line of shown cards in place, so TV
  focus, scroll and loaded pages are kept; new cards appear on the next visit.
  Cards show the newest position in Continue wording («S1 E20 · осталось
  12 мин»), the watched-episode count with relative time («вчера») and a poster
  progress bar. The per-card panel groups events under day headers («Сегодня»,
  «Вчера», «5 ноября») with the clock time; the newest event of each episode
  shows its saved progress bar or a watched mark. When the card is in Continue,
  the panel also offers **Продолжить**.
- Leave CUB's own history screen available. This extension does not replace its
  component or patch generated JavaScript. Snapshot-derived events are the latest
  saved position per file, not a reconstruction of every historical viewing;
  repeated viewing events come from CUB. Its native per-card API returns at most
  1,000 events. CUB requires its normal account authorization.

## Continue Watching

The read-only `POST /homelab-sync/home` combines server resume records with
bounded native progress and schedule inputs. A per-owner client cache and
local projection support offline use.

The owned **Продолжить просмотр** main row uses native Maker Card modules from
history, inside an owned Scroll/Controller row. Native poster proportions, focus,
TV badges, play icons and lazy image loading are reused. The row displays the
captured episode/progress and time rather than deriving another source's timeline;
refreshes preserve the page and focused card. The row is created at once from the
last list cached on the device for the same identity/profile (Main waits for its
first batch of rows) and updates when the pull and resume read complete.
**Продолжить просмотр** and **Новые серии** share a single entry in the home
screen editor. Each populated line is a separate vertical stop for the mouse
wheel and arrow keys. The entry hooks only the owning Main scroll and restores
its wheel handler on destruction. With no cards it shows one empty message.

An episode past 90% (Lampa's own watched mark) is offered as the next episode
from its start: within the season, or episode 1 of the next season when TMDB
season counts say the season ended; a finished series and watched movies leave the
row. A torrent continuation finds that episode in the same release; online keeps
the provider/voice within the season; for the next season, or when that provider lacks the
episode, the source picker opens on it with the same voice preferred. A single TMDB season
that Lampa splits (a gap of over 90 days between episodes) counts as its parts, unless the
viewing is already past the first part under the TMDB numbers. At the end of a part
the same source or release is first asked for the next TMDB number (S1 E25), then for S2 E1. **Новые серии** takes a series only when that
next episode itself aired after the last viewing. The client looks up its air date
when a later episode is the newest one; without a date the series stays in
**Продолжить просмотр**.

Each tile is drawn from the cached record alone (no request): a poster progress
bar, «S1 E29 · осталось 12 мин» (or «Следующая: S1 E30» once the previous episode
is past 90%), a source badge (online provider or «Торрент») and relative time
(«вчера», «3 дня назад») with the year. The focus overlay lists up to five
episodes from the current one: the current episode is highlighted with its
progress, other episodes of the same season show a watched mark or partial
progress from the native timeline rows.

A long press on either home row opens **Все источники** and **Открыть карточку**
before any action that changes progress. The same two actions lead the
household history panel, which also retains its Continue action when available.
The full picker starts on the selected episode with both online and torrent
search enabled. A change of episode never inherits the previous episode's
position. If the picker is unavailable the detail page opens instead.
Ordinary presses on the two home rows still try the captured source.

Search opens with the cached title and episode while it requests canonical
metadata. Back cancels the pending search. Late metadata cannot reopen it.
On return, during sync and before launch, the picker checks the same profile,
title and episode for updated progress, including deliberate backward seeks.
The initial torrent seek is shared by the file and its playlist copy and
consumed once. Later playlist selections follow the episode timeline.
For HTTP torrent links, the picker verifies the native TorrServer add response
and its file list before passing a seek or voice selection to one matching
file and its playlist copy. Ambiguous files, samples and multi-episode releases
require manual selection.

The open history panel follows Continue updates and keeps the selected action.
When a different episode arrives during selection, confirm the updated episode
with a second press. Search can use a newer explicit CUB episode or fill a
missing number from CUB. Only a matching episode contributes a position.
A completed episode in CUB does not undo Continue's move to the next episode.

**Отметить просмотренным** records the end of the shown episode or movie with
its captured source. It requires a valid source and matching online season.
Only the Continue record changes. **Убрать из ряда** comes last and stores a
tombstone until another viewing. Focus moves to a neighbour only when the
card leaves the row. The public methods are `window.homelabContinue.watched(item)`
and `window.homelabContinue.resume(item, {choose: true})`.

Records distinguish torrent and online sources. An accepted save replaces the
whole source for the same card, so switching from a torrent to online cannot leave
the old torrent active. Legacy records without `kind` retain torrent semantics.
Only clients with this extension can capture the source; progress without source
metadata opens the source picker with its exact episode and position (or the card
when the picker is unavailable). Cards from non-TMDB catalogues are not captured.

Torrent records retain the hash/file index, exact position and track preferences.
Direct continuation checks the existing TorrServer file without adding a torrent,
then rebuilds the naturally ordered release playlist and external subtitles using
canonical native timeline identities. A missing source opens the card for source
choice. Full-card metadata failure retains selected-file playback with a warning.

Online continuation supports the installed Lampac NextGen `lampac` component and
built-in player. A side decorator uses public Component get/add registration and
the component's methods; upstream files are never edited. It captures the provider,
exact voice label, semantic episode and native season-selector index for every
playlist item. Resume reopens the native component, selects the saved source and
voice by name, and lets its normal resolver obtain fresh links, headers, quality,
RCH and subtitles. Media/resolver URLs, headers, tokens and credentials are never
stored in resume records. Missing or different providers/voices never autoplay an
alternative. Cancellation, profile changes and departed activities block late
responses; successful manual playback retires an earlier automatic intent.

An idle episode list follows newer household progress. Once the viewer navigates
with the remote, keyboard, mouse or touch, background updates leave the selection
alone until the list is reopened.

Online continuation accepts the MVC wire representation of a first-season source:
`season_index: 0` can be omitted by Lampac's default-value serializer. Only a
missing index is normalized to zero; explicit invalid values are rejected. The
native folder index is never inferred from the semantic season number.

The explicit position is applied once, before native continuation prompts can
interfere. Re-selecting a playlist item does not repeat its original jump. The saved
voice is matched across every row of a native draw (movies list translations as
rows); only a whole draw without it reports a change, and a draw of another season
(a shifted season index) reports a missing episode at once. Movie rows are also
identified by their translation text, because some providers put a release tag in
`voice_name`; several equal rows are never guessed between. The saved voice name is
seeded for movies too, so providers with voice buttons open that voice (native
display names every row after the active button). A movie
row chosen in the source picker is reopened by its exact URL, else by its index when
the page has the same row count, each confirmed by translation/text/tag; a capture
saves only index, count and texts (never the resolver URL). An arrow, page or
channel key, Back, click or touch in the opened component cancels the automatic start
with a notice; OK and volume keys do not. After the component opens,
failures and the 60-second timeout show a notice and leave the user there. Only a
saved online source that cannot launch (the component never opened) falls back:
to the owned source picker with the original card, exact S/E, saved voice and
position, or to the native full card when the picker is unavailable. Explicit quality labels map to
heights as in the picker (`4K`/`UHD` is 2160).

External players (Android, webOS, Apple TV) receive the continuation point through
the timeline they read at launch. Their launch is captured, and the position the
native timeline records on return (within 24 hours) is captured again. Online
support for unrelated third-party components is not implemented. Presence guards
cannot guarantee future changes to the native frontend or Lampac online plugin
method contracts.

The client observes progress every 15 seconds, on pause/preferences changes and
player close. Unchanged paused playback keeps its original observation time.
Transient errors retry after 5, 15 and 60 seconds, then every five minutes.
Queued writes retain their original scope across navigation and profile switches.
A separate localStorage journal records the original revision, the in-flight
resume edit and its latest dependent edit per owner and card. It contains
viewing metadata and positions, so treat manual Lampa backups as private.
URLs and authorization queries are reconstructed on the original profile's
next launch. An online event retries immediately. Stale versions discard
dependent edits and reload the server record. If browser storage is full,
disabled or cleared, only the running session can retry unsaved work.
This journal covers HomelabSync resume edits only. Native bookmarks and
TimeCode keep their own synchronization rules.

For each card, send the last known `revision` as `baseRevision`, or `"0"` for
a new record. The store checks this under the write lock for progress and
dismissals alike. An exact replay of the current write returns the same
revision even after clock correction. A conflicting save returns HTTP 200
with `stale: true`. The client rereads the row and suspends automatic writes
for that play until the user explicitly reopens playback. A new play can
intentionally rewind. Timestamps outside five minutes of server time are
clamped and no longer decide which version wins.

The legacy POST route accepts only in-window progress for absent records or
strictly newer observations of legacy records. Old clients cannot dismiss cards
or replace v2 records. Update the server before loading new clients and reload
older sessions. Both endpoints reject invalid identities and requests over
16 KiB, including chunked bodies. An unreadable store file is set aside as
`*.corrupt-<time>` and replaced, and at most 500 user/profile files are created (a new one beyond that is answered
507, which clients retry; rejected writes are dropped and not shown as saved). Atomic JSON files under the existing writable
`database/homelab-sync-resume/` bind retain at most 50 entries per hashed user/profile.
Dismissals count toward this cap. After eviction a first-create request with
`baseRevision: "0"` can recreate the card. The updater’s database snapshot
includes this state.

Captured records keep their source for their own episode. Native TimeCode can
assign a new time to a stale paused player’s close, so:

- newer native progress of the captured episode or movie (same cut) moves the
  position forward only when it is watched (90%) or more than 30 s further, and
  keeps the source; a rewind or another cut does not;
- another episode replaces the record (without the captured source) only when it is
  a later episode, or a special involved on either side, viewed at least a minute,
  and stamped more than two minutes after the capture (the native player saves
  every two minutes, so an active viewing keeps stamping);
- after a dismissal, any newer viewing brings the card back; a dismissal is stamped
  after the newest native viewing of the card.

While a tile is being prepared, a loading layer names the title. Back, arrows and
a tap cancel the launch with a notice; a repeated OK is ignored. Native
progress supplies historical fallback for cards never captured by the extension;
matching deletion markers remain honoured.
Audio/subtitle restoration requires the matching track to exist in that source.

## Compatibility and failure handling

Missing public client APIs or an incompatible dump shape disable this extension,
not Lampa. Network failures remain retryable; cached progress is identified as
not refreshed rather than presented as a successful synchronization.

The runtime updater canary-tests a copy of this module against every candidate
image and can ship a healthy core with the module disabled
(`manifest.enable: false`), retrying it on the next update; see the `check` and
`apply` steps in [UPDATE.md](../../UPDATE.md). Lampa's native frontend
downloader is independent of the image updater; the JavaScript guards check
required entry points only, so keep behavioral checks against the latest web
client. No changes or pull requests are submitted to upstream repositories.

## Installation and verification

The module needs the read-only `./mods/HomelabSync` bind and its registration
in `LampaWeb.customPlugins`, both in the tracked Lampa configuration. Runtime
updates test it as described in [UPDATE.md](../../UPDATE.md); do not bypass the
updater's mount or config-hash checks.

```bash
node --test lampa/tests/
dotnet run --project lampa/tests/continue-store/ContinueStore.csproj --artifacts-path "$(mktemp -d)"
python3 tests/lampac-optional-module-test.py
# Against a separately started, isolated synthetic canary only:
python3 tests/lampac-resume-api-test.py --container homelab-ux-check
python3 tests/lampac-update-runtime-ready-test.py
sh tests/lampac-auto-update-drift-test.sh
```

The regression fixtures are synthetic and contain no household viewing records. The bundle parts and
account-sync wait for native app readiness before touching Menu or Favorite.
