# Lampa

The locally prepared UX additions include playback status/retry and
`plugins/chapters.js`: embedded chapters of a torrent file (timeline ticks, the
current chapter next to the time, a chapter list) plus ±N s step buttons outside
TVs. Chapters come from the `lampa-media` header probe below, so they cost no
extra torrent read. The same file lays the
player out in one block at the bottom (title, timeline, buttons, times) and
shades only that part of the picture; phones keep Lampa's arrangement and live TV
its whole look. Outside live TV the title, buttons and shade fade in and out together in place. `lampainit` turns off Shots' clips in the player once per device. Cross-device continuation and household history live
in the separate [HomelabSync module](mods/HomelabSync/README.md).

Plugin changes need no Lampac restart: `/plugins/homelab/` is served with
`Cache-Control: no-cache`, so a client picks up a deployed plugin on its next
start or reload.

On desktop, **Интерфейс → Жесты тачпада** controls `plugins/trackpad.js`.
Vertical gestures follow rows and horizontal gestures follow the row under
the pointer. Lists scroll by pixels. **Авто** leaves conventional wheel steps
to Lampa. Browsers can report a fast swipe as a wheel step, so use **Тачпад**
to handle all unmodified pixel gestures or **Выключено** for native behavior.

## Viewing features and rollout

The built-in online player offers manual source replacement. Automatic replacement
requires opt-in and a matching episode and voice. The source menu can reset local
provider penalties. Player settings can disable smart rewind. TV diagnostics are
opt-in and local. The search timeout keeps results already collected.

**Таймер сна** in the player's gear menu closes the player after 15–120 minutes, with
a warning a minute before, or at the end of the current episode. It keeps running
across episodes, but not across a reload of Lampa, and does not apply to live
channels or external players.

**Дополнительно** on a card opens only what applies to it: **Что было ранее**
after a finished episode, **Ждать выхода** and **Порядок просмотра**. Waiting is
offered before release and for 180 days after it, while a series can still get
episodes, and whenever a subscription is saved. Notifications appear inside
Lampa while it is open; **Ожидаю** in the side menu counts found titles until
the calendar is opened. Checks pause during playback. Subscription state belongs
to the current profile on this device. Recaps use descriptions and stills for up
to 24 watched episodes through a confirmed cutoff. The same-origin AI adapter
provides local Russian speech via eSpeak NG. Model assistance is optional.
Catalog availability in recommendations does not guarantee playback.

Run `node tools/build.cjs --check` before rollout. These changes include a
HomelabSync controller update requiring a Lampac restart. Update the runtime
updater, AI adapter, JacRed and scheduler together with the Compose definitions.
The shared playback volume carries only an empty marker refreshed through an
authenticated request. After 90 seconds without refresh, normal scheduling
resumes. Quick slows during playback and selected background jobs defer.

## Sources and build

Large plugins live as ordered parts in `src/` and helpers shared by several plugins in
`src/shared/` (pulled in by a `// @include shared/<file>` line). `node tools/build.cjs`
concatenates them into the served files (`plugins/*.js`, `mods/HomelabSync/*.js`), which stay
committed, so deployment copies files as before. A built file starts with a «Built by» line: edit
its sources, rebuild, and `node --test tests/` fails while a built file is stale.

The **Все источники** picker in `plugins/common-sources.js` uses the title backdrop
and keeps the recommended voice above a scrolling list. **Продолжить** shows
the saved position for this movie or episode and passes it to the player.
The episode shortcut opens a numbered grid with the season selector and
current episode above it. Longer seasons use pages of 20 episodes, or 10
on narrow screens. Left and Right cross page boundaries. Moving the focus
preserves the current search until an episode is selected.
The grid shows watched and partial progress per episode, including specials.
Returning from the player or syncing the profile updates the existing buttons.
Season counts are cached for 15 minutes (up to 32 titles). Until a count is
known, only the selected episode appears. A failed request gets one automatic
retry. TMDB lists some anime as one long season; Lampa splits it where more than 90 days
pass between episodes, and so do the sources. The picker, Continue and **Ждать выхода** use
that split (`src/shared/season-split.js`). **Обновить поиск** requests fresh counts. The found rows stay on screen
until new answers replace them, and a source that fails keeps its rows.
A series opens on the saved or last watched episode, also outside the home rows.
**Параметры** controls source type,
quality, subtitles, background torrent checks and grouping. The default groups online results by voice.
Studio aliases, language, original audio and subtitle qualifiers are normalized separately.
A country, a video format or a subtitle marker alone cannot identify the dub.
Voice names show the studio first, then the short type («NewComers · Многоголосый»).
**Другие источники** groups unidentified online streams and providers that
offer their own voice menu. It expands by default when there are no named
online voices. **Выбрать озвучку** opens the provider directly.
The picker shows a reliability score only when recent samples support it.
Stream quality verification is independent of that score.
At equal video quality, sources with a TS audio warning sort lower.
Series rows keep the original file, voice, translation and listed quality for the
handoff. Resolver URLs stay in memory. An ambiguous match requires another selection.
The primary action prefers the saved voice, then verified named online
streams at 1080p or higher, other named online streams, named torrents with
at least three seeds, unnamed online streams and remaining torrents.
In mixed searches, early torrents stay selectable while the recommendation
waits up to two seconds for named online results. A ready named online voice
can give way to a sharper one for two more seconds; then, or after the first
navigation, only the saved voice or loss of the source changes it.
OK or a click on a voice plays its best source, preferring the saved provider.
Right or the chevron opens its sources. The chooser still opens where no
concrete file can be picked. On wide screens the
side panel lists online sources with quality and availability. Narrow
screens and grouped releases use the native menu. The best match is
highlighted. Confirming a specific source starts it. Left or Back restores
the row. If a selected source disappears, select again. The native title search is unchanged.
When only the provider's own menu is available, the picker prompts for the
requested episode. The provider can preselect a matching season and episode.
Playback still requires explicit selection and a matching file for seeking.

The recommendation keeps focus until the first key press. A check beside
the quality badge marks a measured stream. The badge shows what will play: when
the profile's default quality limits an online source, it shows the default and
the details add «есть 4K». Choosing 4K in **Параметры** plays 4K. Rows
whose source hands out no video are dimmed and sorted last. Torrent cards carry
seeds, size and codec badges; Right/long press shows the full release title. A
status line with a spinner and bar reports how many online providers have answered
and whether torrents are still searched; an empty result explains what to change.
A failed search says so and offers **Повторить поиск**.
Quality and subtitle filters follow the HomelabSync profile. Results rank concrete online variants first, followed by seeded torrents and native provider fallbacks. Once a result receives
focus, late results append without moving it or recentering the scroll. Online
voices whose quality is only known at playback stay visible under every quality
tab, marked as to be clarified. Leaving mid-search marks the list as interrupted;
Refresh restarts it. Recovery pickers skip the torrent search. Devices without
`AbortController` get a button that explains the picker is unavailable.

`online.js` loads the picker from the read-only plugins mount and adds
**Все источники** first in the native Watch source chooser through `full/complite`;
upstream code and source settings are not modified. Catalog requests run at most
five at once and two per provider, and each provider's requests are paced at
least 350 ms apart. Traversal is limited to the selected season and episode, a
60-second deadline and 32 pages per provider. Torrents without a quality stay
hidden under a specific quality tab. Ambiguous titles or seasons, RCH and failed
metadata probes offer native-source selection instead of declaring the source
dead. Torrent releases with explicitly incompatible season/episode coverage are
excluded; unknown-coverage packs keep the native file chooser. Discovery never
adds torrents or resolves video URLs, and neither results nor stream URLs are
persisted.

Opening a title alone does not start catalog discovery. Hover, touch or
manual navigation to Watch starts a 250 ms intent timer. An in-memory
snapshot is fresh for two minutes and expires after ten minutes. Identical
requests for the same profile, title, episode and search mode share a run.

The quality store keeps playback evidence for 60 days and probe evidence
for seven. Provider ratings use a separate 30-day window, remain neutral
below three samples and distinguish source errors from decoding failures.

Selection uses native Lampac fresh resolution, headers, subtitles and complete
playlists through the online bridge. An explicit quality is passed as the only
quality, so the native player cannot override it with the global default.
Torrent selection passes the original parser result and full movie card to
`Torrent.start`. Leaving the activity or changing profile cancels searches;
returning keeps collected results with Refresh. Native-frontend compatibility
needs rechecking after upstream updates.

A measured maximum preserves listed lower resolutions in the filters. Playing a
lower rendition by choice does not reduce a known higher maximum.

Rows without a quality are probed once the live discovery and every catalog page
are done, two at a time, own-Lampac requests paced like catalog pages. Only the
leading source of each card on screen is probed (at most 12 per search); the other
sources of a voice are probed when its source list is opened (at most 24 probes in
total). Measured qualities and own 404/410 answers are cached per page session for
30 minutes (at most 200 URLs). Only JSON, HLS, HTML or small plain text bodies under
256 KB are read, so media is never downloaded; without a native `AbortController`
nothing is probed. A row is marked as having no video only on an own-Lampac
(`/lite/`, `/proxy/`) 404/410 or an explicit "not found" error; 401/403, `accsdb`,
quota or other errors, rch/ws handshakes, timeouts and foreign CDN refusals change
nothing.

`online.js` also installs `playlist-thumbnails.js`. It fills only a missing
next-episode thumbnail (including native `w300null` placeholders) with the exact
TMDB episode still from public `Api.seasons` (tmdb/cub ids or `card.tmdb_id`).
The card backdrop/poster is shown only as a provisional fallback when the still
is slow (>1.5 s) or absent, and is upgraded when the still arrives. Season stills
are cached per app session (bounded, survives episode switches; misses retry
after 5 min). Valid existing thumbnails are preserved. A guarded re-set of the
same native playlist updates the Next renderer without changing media URLs,
order, or the current index. Closing the player, replacing the playlist, or
changing profile invalidates late callbacks. On the last episode the season
stills are still loaded for the list. The native playlist opens a Кинозал side panel for episodes. It
keeps the original items and order for playback, loads nearby frames on
demand and offers season jumps when the source provides seasons. Rows show
episode, duration, current playback and watched progress. Spoiler protection
masks unseen titles and frames, including the Next preview.

`playback-status.js` shows preparation and buffering after five seconds.
Recovery and track switches use a shorter 700 ms delay. After 15 seconds
of preparation it can suggest switching source. For
torrents the card adds peers, download speed and read-ahead from Lampa's own
TorrServer `/cache` request ("Торрент: 12 пиров · 3,4 МБ/с · буфер 40%"),
polled at most every 2 seconds while the card is visible. Terminal failure
stops polling and invalidates pending replies. The card
hides as soon as playback progresses, also without a `playing` event.

Retry and Other source appear on the card and in the player panel only after a
fatal error or 30 seconds of stalled loading, including a start that never
receives data and a seek that never completes; a user pause is not a stall.
A stalled seek leaves the player open until the user chooses an action.
Retry is shown only when the current source can be retried and GST is not already
recovering on its own, and Lampa's own switch to a reserve URL is not a failure.
The card takes the remote only from the bare player, never from the panel (the
user may be seeking away from a broken spot) or a menu, and again whenever
control returns to the bare player, until Back dismisses it.
The vertical list starts on Retry and suggests Other source if a retry
fails. Up/Down move between available actions, with Left/Right retained
as shortcuts. Moving past an edge hands control to the panel. Back exits
the player. The alert shows a plain-language reason based on the media
error and the source when available. It shows a resolution only if a single
quality entry matches the URL. The numeric media error code is included
in the stall report. Raw error messages stay out of the card. Online play/pause and clicks on the
video can also resume a buffered seek stuck
for at least ten seconds while paused, even when Lampa's loading gate suppresses
the native play event. Automatic recovery can reload a compatible stream once
inside the player, keeping the saved position. A direct proxy URL or unsupported
player waits for an explicit choice. Fresh seeks and targets outside the buffer
keep Lampa's normal controls. A full online retry resolves a fresh URL from the
same provider. Other source opens concrete online variants for the
same episode and known voice. Exact voice labels rank first; whole-label aliases
for a small set of known studios appear as clearly marked similar voices. They
require explicit selection and do not promise equivalent cuts. Unknown or mixed
studio labels are never guessed. When no exact match exists, a direct Other voices
button shows the number of concrete alternatives without discarding the episode
or saved position. The existing voice menu remains available as well. Native protected
provider fallbacks cannot guarantee that identity and are excluded from recovery.
For a user-requested lookup, the old player closes before resolution, including
owned GST cleanup.

The in-player list puts the same voice first, then **Все источники и озвучки**,
then other named voices, one row per voice and provider and 12 at most. Unnamed
streams appear only when nothing is named, one per provider.
Recovery transfers absolute seconds once; substantially different durations warn,
and a version shorter than that position starts at zero. This does not align
edits/cuts or add recovery controls to external Android players.

This module hosts the Lampa web client and Lampac NextGen online backend. The
TorrServer module inside Lampac is deliberately disabled: torrent streaming
uses the existing `torrserver` service from `download/compose.yml`.

## Playback paths

- Torrent search uses JacRed at the same-origin `/jacred` endpoint. The
  bootstrap clears obsolete Prowlarr settings and uses an empty JacRed key;
  it does not inject a Prowlarr API key.
- Browser and embedded-player playback uses Lampac's own GStreamer module
  (`localGST`). It reads the source from the external TorrServer at
  `http://gluetun-torrserver:8090/stream/` and creates a separate numeric GST
  session for each viewer. AVI is decoded and encoded to H.264; supported
  MKV/WebM video codecs remain in copy mode unless explicitly configured otherwise.
- External Android players receive the direct TorrServer stream. The official
  TorrServer image provides ffprobe and direct streams. Only Lampac runs
  GStreamer. The embedded player plugin accepts a direct stream URL when
  TorrServer's GST discovery endpoint returns 404.
- DASH streams (`.mpd`, such as Lift) change quality with the connection: Lampa
  itself turns that off and stays on the lowest rendition. A quality picked in
  the player menu is kept, also for the next episode; a rendition an automatic
  stream (HLS too) happened to play is not carried over. For HLS and DASH the
  quality button and menu show the rendition on screen, unless the source names
  its own links. «Авто» in that menu hands the choice back to the player, also
  for the next episode; Lampa itself starts HLS on its default quality.

The Traefik file-provider `lampa-gst-sessions` route sends Lampac's session
creation, numeric session, probe, heartbeat, removal, and plugin paths to
`lampa@docker` with priority 120. Legacy TorrServer hash-based `/gst/` paths
retain the priority-101 route to TorrServer and return 404 on the official
image. Reopen old saved links from the torrent list to start a new session.

## External audio tracks

Some torrents keep voice-overs in separate files, for example
`Sound/<episode>.mka`. GStreamer reads one file, so the `lampa-media`
sidecar (URL prefix `/homelab-media/`) adds those files to browser playback without modifying Lampac:

- `/homelab-media/<hash>/<video file id>/tracks` lists the video's audio files,
  folder by folder, from the first rule that matches:
  1. named after the video: `<stem>.mka` in any folder, `<stem>.<label>.ac3`
     or `<stem> [Dub].mka`;
  2. in a folder with one file per episode, the file with the video's episode
     number, taken from the number that tells the folder's files apart
     (`[AniLibria] Show - 03.mka`, `Show.S01E03.ac3`); release tags such as
     `1080p`, `x264` or a year are ignored, and extras like `NCOP1` do not
     count as episodes;
  3. in an unnumbered folder with as many files as episodes, the file in the
     video's position.

  A film (the only video in the torrent, samples aside) takes every audio
  file; a lone video among others (an OVA, a folder per episode) only the
  audio beside it. `Shrek 2.mka` is not a labelled track of `Shrek`. Rules 2
  and 3 skip folders of another season (`Season 2/`, `S02`, `2 сезон`); for
  season 2 and later, a folder without a season keeps only files that name
  it, since such folders usually number episodes across seasons. They also
  skip `OST`, `Music`, `Bonus`, `Extras`, `Specials`, `CD1` and `Scans`
  folders unless the video itself is in one. Lookups query only the torrent
  being played and probe at most six candidates, named files first.
- `/homelab-media/<hash>/<file id>/<stream>/aac/audio.m3u8?at=<seconds>`
  serves the selected track from the playback position on demand, the way
  Jellyfin does. AAC-LC mono or stereo (most voice-overs) is copied as it is:
  ffmpeg copies it from just before the position with its absolute timestamps,
  and the sidecar cuts segments of about 6 s on the track's own frame grid
  (281 frames at 48 kHz, 258 at 44.1 kHz), so segments from different start
  positions are byte-identical. The encoder's priming frame before zero is left
  out. Anything else is encoded to AAC: stereo at 256 kbit/s, 5.1 at
  384 kbit/s. The voice-over starts a second or a few after it is chosen;
  copying the whole file first took 15–30 s per episode. The playlist covers
  the whole duration at once; ffmpeg starts at the playback position and
  restarts at a seek. Encoded segments are 281 AAC frames on the same fixed
  grid, and the sidecar writes each segment's absolute time, so segments from
  different runs line up. An encoding run starts one segment early and drops
  it, because an AAC encoder's first frame is priming. ffmpeg pauses once it is `LIVE_AHEAD_SEGMENTS` (about five
  minutes) ahead of playback and resumes in batches, so the torrent is read
  only as far as someone watches. Multichannel audio becomes standard 5.1:
  Chrome rejects the `5.1(side)` layout that AC-3 and DTS decode to.
  Each track keeps up to two runs, so two viewers at different positions do
  not restart each other; a third position replaces the least recently used
  run, and at most two runs encode at once across all tracks.
- ffmpeg accepts only audio container formats (`INPUT_FORMATS` in `app.py`), so a
  file disguised as a playlist cannot make it fetch other URLs. Track lookups
  run at most two at a time, and a probe that fails (other than a timeout) is
  not retried for 10 minutes.
- Results live in the ignored `media-cache/` directory, which is limited to
  2 GiB and 72 hours (`CACHE_MAX_MB`, `CACHE_TTL_HOURS`). Delete it at any time.
- The plugin lists external tracks in the regular audio menu. When an external
  track is chosen, the video keeps using the same GST task. hls.js receives an
  `EXT-X-MEDIA` audio rendition, and the plugin removes the embedded audio track
  from GST init and media segments so the main buffer is video-only. The plugin
  switches the hidden embedded track to AAC when one exists, to avoid
  transcoding. The choice is remembered per torrent, like embedded tracks.

hls.js 1.4.7 stalls when one audio group mixes a muxed rendition with an
external one. The master playlist therefore carries only the external
rendition, and switching back to an embedded track reloads the player. The plugin also
rewrites the variant's `CODECS` to the external codec, because hls.js creates the
audio SourceBuffer from it. If a GST fragment layout cannot be stripped, or the
external rendition fails for good (sidecar error, missing segment), the plugin
falls back to the embedded track; choosing the external track again prepares it
anew. External audio fragments retry a busy or restarting sidecar for up to a
minute first. A remembered voice is applied automatically only in the first 45
seconds after the first frame (90 seconds while an external rendition is being prepared); one found
later is announced and left in the menu instead of reloading the video.

When a switch reloads the video, readiness events restore the position and
playback settings even after a load of more than a minute. When the new playlist
is still shorter than the saved position, the plugin waits up to 90 seconds for it
to grow and then seeks; a seek by the viewer ends the wait. Until the
playlist covers it, progress keeps the position from before the switch. A manual retry can
reuse the original snapshot if the replacement failed before metadata arrived.

### Track menus

Audio and subtitle lists use native Select. Late tracks and status updates
preserve focus. Failed switches can return to the last working track.
[Direct tracks](mods/Tracks/README.md) default to the unified handler on
supported desktop browsers. TVs retain the existing default pending validation. Source labels remain available to
preferences and other plugins.

- Audio: a title from the voice-over's tag or folder, cleaned of extensions,
  release tags, language words and dots/underscores (`Rus_MVO_LostFilm.mka`
  reads `Многоголосая — LostFilm`), then a small line: language, `5.1`/`стерео`,
  codec and `внешняя`/`встроенная`. The voice remembered for the torrent comes
  first and is marked `★ для сериала`, then Russian, untagged, Ukrainian,
  English and the rest, otherwise in file order. An external voice being
  prepared shows `готовится… N с` on its item, and a failed one says so until
  it is chosen again.
- Subtitles: `Выкл.` first, then the group or language with `полные`,
  `надписи` (signs, forced, songs) or `полные, для слабослышащих` (SDH), the
  language, `ASS со стилями` for tracks drawn with their own styles, and
  `внешние`/`встроенные`.
- Online streams use the native list with readable names: the chosen voice for a
  single unnamed track, otherwise the language.
- Notices: one when the remembered voice is applied (`Озвучка: LostFilm — как
  в прошлой серии`), and one per voice when its external rendition fails and
  the embedded audio takes over.

## Intro skip

`intro-skip.js` starts playback immediately. Provider segments and ads
are preserved. Background lookups are scoped to the current episode and
cancelled on close. The default is a manual prompt for intros and recaps,
with a next-episode action at credits and support for post-credit scenes.
Automatic skipping requires trusted timing and matching duration. The
viewer has three seconds to cancel.

An episode can have several intros, for example a title card and a title
sequence. Each separate one gets its own prompt. An intro that lies almost
entirely inside the recap is treated as a mislabelled recap and dropped.

An intro or recap prompt takes the remote's focus and leaves after six seconds of
playback, or with the segment if that ends sooner; a strip shrinking from right to left over the button shows the time
left, and a pause or buffering stops it. An arrow hides the prompt early. While the segment
lasts, opening the player panel brings it back without a timer, one step above
the timeline. Back refuses it for the rest of the segment. The next-episode and
post-credits prompts have no timer and never act without a press.

When the server knows other parts of an episode but not its credits, the plugin asks
TheIntroDB for the credits alone. When nobody marked them, or the marks do not fit
this cut, the next-episode prompt appears for the last 30 seconds. The video length
must have stood still for 30 seconds first, because a GST playlist grows while it
encodes. Videos under five minutes get no such prompt. On the last playlist item
the button reads **Найти следующую серию** and opens the picker for the next episode
in the same voice, only when TMDB says that episode has aired. It returns for the
last 30 seconds after marked credits unless Back refused it.

The player journal (`docker logs lampa-media`) explains each button: `skip-timings`
lists the segments and who supplied them (`nobody`: no database knows the episode,
`failed`: one of them did not answer), `skip-prompt` tells what happened to a
button (`shown`, `pressed`, `auto`, `hidden`, `refused`, `expired`, `ended` with the segment; `guess` marks the
30-second one) and `skip-missed` why a segment had none (`length`: it does not fit
this cut or the length known so far, `menu …`: something else held the remote, `no next episode`, `off`). These
lines carry the TMDB id, season and episode, and need the audio plugin's reporter.

The authenticated `/homelab-sync/timings` endpoint caches up to 512
lookups across devices using SkipDB, IntroDB.app and AniSkip with ani.zip
mapping. TheIntroDB stays client-side. External lookups can disclose title
identifiers and episode numbers. Anime Skip is optional and requires a private server-side client ID.
See [timing source configuration](mods/HomelabSync/README.md).

## Torrent voices from audio tracks

The grouping buttons sit inside the expanded torrent section, or above
the torrent list when it stands alone. Left and Right move between modes.
OK applies the focused mode. The online list keeps its own grouping.
**По озвучкам** lists a release under each identified voice across qualities.
**По раздачам** lists each release once. An explicit voice choice can select
a single matching audio track in the torrent player after discovery finishes.
Conflicting matches, a different torrent or a later manual track choice disable
this automatic selection.

Expanding the torrent section can connect to peers and read parts of up to
three seeded releases without identified voices, sequentially. This setting
is per device in **Параметры**. Ordinary search and hovering do not initiate
these reads. Closing the section aborts background requests. A manual check
is available for seeded magnet links (at least three seeds), including releases
with unverified names.

The client requests `GET /homelab-media/voices` with a magnet link, title,
the `X-Homelab-Voices: 1` header and, for series, a season and episode.
TorrServer receives a cleaned magnet with the hash and permitted trackers,
without saving the torrent to its database. The sidecar waits up to 30 seconds
for metadata and probes audio tags and external tracks only for a single
matching video. Ambiguous files give no result. One probe runs at a time.
TorrServer removes idle releases separately. Cancelling a lookup stops the
probe, though a pending metadata request may take until its socket timeout.

Successful lookups are shared for 30 days in `/cache/voices.sqlite` on the
existing media cache mount. The bounded cache records the torrent hash,
season, episode, file ID, expiry, voice names and languages. It holds up to
4096 entries. Failed probes back off for 10 minutes. No history migration is needed.

## Provider statistics

`provider-stats.py collect` adds the `/lite/<provider>` requests of Traefik's
access log (`docker logs --timestamps`, Docker's write time is the cursor) to
daily per-provider counters (requests, errors, empty answers, answers slower
than 8 s); `report --days 7` names providers to disable in `init.conf`. Only
provider names and numbers are stored, under the ignored `cache/`. Run it hourly
(`provider-stats.service` / `.timer`, or a user crontab line where systemd
units cannot be installed).

A separate cursor reads client events from `docker logs lampa-media` (override
with `--media-container`). The playback table counts terminal HLS instances,
including HTTP 403 responses and failures after a main fragment was buffered.
The remaining columns split HLS failures by load stage and count stall and
failure alerts from the player. A reserve stream can still succeed. Events may
overlap or be rate limited, so these counts cannot measure a failure percentage.
Provider names come from the selected online row and are matched against recent
`/lite/` routes. Unmatched HLS sources appear as `?`. Player alerts without a provider have a separate
`-` row. On upgrade the collector reads up to seven days of retained alerts
to recover missing entries without counting named providers twice. No attempt
is made to infer the source from a proxy URL.
A missing media log leaves playback counters unchanged.

## Next episode warm-up

On a slow torrent the next episode waits for its head before GST and the
track probes can start. Once an episode has played 10 s within its last
7 minutes and its second half (paused, seeking or scrubbing does not count),
the plugin sends `POST /homelab-media/<hash>/<file id>/warm` for the next playlist
item, only when that item is another file of the same torrent and the browser
reports no data saver or cellular connection. The playing item is found by the
URL Lampa listed for it (`homelab_source_url`), or by its torrent and file. It
asks once per play of an episode (an audio switch or a retry keeps that play)
and remembers the last 50 files the sidecar accepted (2xx), until the page
reloads. A busy sidecar (429) is asked once more after 30 s, a failure (5xx or
network) once more after 10 s; then the play gives up. The window opens only
once `video.duration` has held the same finite value for 30 s, since a GST
EVENT playlist grows while the task encodes ahead. While an
external voice-over plays, it adds `?voice=<its file id>`. Each request is
logged as a `warm-next` event.

The sidecar refuses a request from another site's page (`Origin`), and a
torrent that `list` does not report as running: it never makes TorrServer
start a torrent. It accepts only a video of that torrent, runs one warm at a
time (429 otherwise) and warms a file at most once in 6 hours. A warm reads:

- the first `WARM_HEAD_MB` (8) MiB of the video with a range request, closed
  at that limit;
- whatever ffprobe reads for the embedded subtitle probe: the header, and in
  MKV also the attachments (fonts), tags and seek index it points to, which may
  sit at the end of the file;
- with `voice`, the head of that voice-over's file for the next episode (the
  candidate in the same folder), as the `/tracks` probe reads it. Without
  `voice`, no audio file is read.

Once the sidecar accepts a warm and the viewer has a remembered embedded voice, the
plugin also asks `/gst/probe` for the next file's tracks and keeps them for 30 minutes.
The next episode then starts with that voice's `audio` index. Without the answer, or with
no single match, it starts with the first track and switches, as before.

Results land in the probe caches, so the next episode's menus answer at once;
a probe that fails during a warm is not remembered, so the real start probes
again. A probe already running is joined, not repeated. Nothing is encoded.
TorrServer marks every file it streams as viewed; a warm removes that mark
again unless the file was viewed before (a start of that episode during the
warm marks it again on its next read).

## External ASS subtitles

Lampa draws subtitles as plain text in one box at the bottom, and Lampac turns
embedded ASS into WebVTT, so styled signs lose their font and position.
External `.ass`/`.ssa` files named after the video (for example
`YakuSub Studio/<video stem>.ass`) are rendered properly instead:

- `/homelab-media/<hash>/<file id>/tracks` also lists those files as `subtitles`,
  each with the fonts the release ships next to or below it (else any `fonts`
  or `шрифты` folder below the video).
- `/homelab-media/<hash>/<file id>/raw` returns the bytes of a subtitle (up to
  8 MiB) or font (up to 32 MiB) file of that torrent and caches them. Other
  files are refused.
- The image bundles [JASSUB](https://github.com/ThaUnknown/jassub) (libass in
  WebAssembly), pinned in `media/jassub/package-lock.json`, and serves it at
  `/homelab-media/jassub/`. It needs Chrome 80 or Safari 17 or newer.
- The plugin adds `<group>: полные/надписи (внешние)` items to the subtitle menu. Choosing one
  draws the file over the video with its own fonts; the choice is remembered
  per torrent. The encoding is detected from the BOM, then UTF-8, then
  Windows-1251.

Embedded text subtitles are drawn the same way. `/homelab-media/<hash>/<file
id>/embedded` lists the text streams, font attachments, duration and chapters
(the same cached header probe); `sub/<n>` reads a
stream from the playback position as it plays. SRT is converted to ASS (GST's
WebVTT of some SRT streams comes out empty); the plugin styles it from Lampa's
subtitle size, stroke and backdrop settings. Lampa's subtitle delay applies to
every drawn track.

While a track that has a counterpart is on screen, the player panel shows a
`Надп.`/`Полн.` button next to the subtitle menu (`S` on a keyboard does the
same). One press switches between signs only and full subtitles of the same
release: the other item of an external file, or the embedded track of the same
language (the same group first, else the nearest in the menu; a track without
a language pairs only within its group). A second press returns to the track
the first came from. It works like a
menu choice, so the new track is remembered for the torrent, and a notice names
it. Use it when a voice-over leaves parts untranslated.

Fonts a release attaches or ships are also copied once, by content hash, into
`media-fonts/` (ignored; `FONT_LIBRARY_DIR`, capped by
`FONT_LIBRARY_MAX_MB`). A release that names a font without attaching it gets
it from there (`/homelab-media/fonts/index.json`), before a metric-compatible
stand-in. Fonts copied in by hand count too when named `<32 hex>.ttf|otf|ttc`.
Create the directory as the Docker user before the first start, or Docker
creates it owned by root.

## Runtime setup

Create the ignored root-password file on the Docker host before starting the
root Compose project:

```bash
umask 077
openssl rand -hex 32 > lampa/config/passwd
```

## AI adapter

`lampa-ai-adapter` answers Lampa's AI search at `/ai/` and at the CUB-compatible
`/cub/red/api/ai/` path that Lampa's built-in AI client calls (stripped to
`/ai/` by Traefik). Both routes live on the Lampa host name, so they are
reachable only from the LAN and VPN, and share one Traefik rate limit (10 a
minute, burst 5). The adapter calls the model through `cli-proxy-api` and reads
TMDB through Lampac's `/tmdb` proxy. At most four requests use the model at a
time; the others, like failed ones, go to Lampac's own AI route.

It classifies a request as title identification or recommendations, looks up
title clues in TMDB and checks explicit type, year and exclusions. When the
catalog match is weak it runs one basic Tavily web search, which receives the
search phrase and returns up to five results. Titles and IMDb/TMDB IDs are
verified against TMDB before Lampa gets cards. If Tavily is unavailable, the
search still returns the cards already resolved in TMDB.

It reads three Docker secrets from the ignored files under `hermes/secrets/`,
each with the value on a single line:

- `cliproxy_api_key` (mode `0600`): a CLIProxyAPI client key (see
  `cliproxyapi/README.md`);
- `tmdb_api_key` (mode `0600`): the TMDB API key;
- `tavily_api_key` (mode `0644`): the Tavily API key, also mounted into Hermes
  (`hermes/compose.yaml`), which runs as UID `10000` and needs it readable
  (see `hermes/README.md`).

## Publishing

The service is published at:

```text
https://lampa.${DOCKER_DOMAIN}/
```

On first load the client is configured to use same-origin paths:

- `/torrserver` → the existing TorrServer;
- `/jacred` → JacRed torrent search;
- `/online.js` → Lampac online and anime providers.

The server-side bootstrap also enables Lampac's built-in Dorama section.

The bootstrap applies versioned defaults and respects disabled and pinned
entries. Inspect `window.homelabBootstrap.diagnostics()` for plugin versions,
outcomes, durations and repeat counts.
`window.homelabBootstrap.activeOperations()` returns local timer and request
counts for the common picker, playback status, audio and intro plugins.
Counts cover plugin-owned work, including the native torrent search and
pending player statistics. Fetch counters for sources and audio end on
headers or cancellation. Native FFprobe and response body reads are outside
these counts. No telemetry is sent by this diagnostic.
See [profile setup](mods/HomelabSync/README.md)
before upgrading the runtime.

## Account synchronization

The bootstrap installs `plugins/account-sync.js` alongside the playback plugin.
It asks Lampa's native CUB account code to pull bookmark and history changes
(`Account.Bookmarks.update`) and its timeline changelog (`Account.Timeline.update`)
on focus, return to the foreground, section navigation and player close, with
a once-per-minute freshness check while visible outside playback. Recent
native updates suppress redundant polling. CUB only receives local
playback progress from Premium accounts, so without Premium the timeline pull
brings nothing new; cross-device progress then comes from `HomelabSync`.

Event bursts are debounced. Attempts are spaced at least 15 seconds apart;
triggers inside that window, or while a request is in flight, are deferred and
run once rather than dropped. A backward system-clock jump resets the spacing.
A 30-second watchdog releases an attempt whose native callback never arrives
(Lampa's `Account.Api.clear()` silently drops pending CUB requests, for example
while typing in Search). Late callbacks from released attempts are ignored.

Open screens are refreshed only when folder membership changes: a card added,
removed or moved between bookmark folders. History and ordering changes, which
occur on every playback, do not reload screens. A native profile, read or clear
notification resets the comparison baseline; a native add/remove notification
updates only the card it names, so changes native code pulled silently (socket
or its 5-minute timer) are still refreshed.

Around a profile switch (profile selection, a different profile in the stored
account, or one noticed when a request completes) the plugin ignores its own
pending result, starts no new sync for up to 10 seconds while native code
reloads the profile, and takes the first list afterwards as the new baseline.
The HomelabSync owner guard rejects stale callbacks and defers queued
bookmark operations until the original account and profile are active again.
Keep Lampa open while such a change is waiting.

Synchronization still requires the user's account sync setting and a selected
profile. Android may suspend the client in the background; returning to the app
schedules a check.

## Intel runtime and updates

`runtime/Dockerfile` extends `ghcr.io/lampac-nextgen/lampac:latest` with the Intel
VA driver and VPL GPU runtime. Upstream includes the GStreamer QSV plugin and
VPL dispatcher, but the inspected image lacks these driver/runtime packages.
Lampac's hardware backend selects `qsvh264enc` after a successful startup probe;
VA-API support in another container is not sufficient.

The Lampac application and modules come from the upstream image. The build
recompiles `libe_sqlite3.so` with local symbol binding (`-Bsymbolic`) so a
globally loaded system SQLite cannot interpose incompatible WAL callbacks. It verifies
the SQLite source ID and compile options against the bundled library and stops
if upstream changes either; review the pinned amalgamation before updating it.
The isolated native regression is in `runtime/tests/sqlite_interposition.py`.

The Compose service exposes `/dev/dri/renderD128` and selects the `iHD` driver.
Before deployment, verify that the Lampac user or a supplementary group
can read and write the render device. Recheck permissions after a host change.

The derived image is also tagged `latest`, but upstream updates require an
explicit rebuild. Use the [controlled update workflow](UPDATE.md) to stage a
separately tagged candidate, check isolated startup, and retain a rollback
checkpoint before applying it in an idle maintenance window. The CLI itself
does not detect viewers; `lampac-auto-update.timer` runs it nightly at 04:40
`Europe/Sofia` only after Lampa has sent almost nothing for five minutes, as
described there.
Watchtower is disabled for this service because it cannot rebuild a derived
image; a plain `docker compose build` would retag `latest` and make the next
staged update refuse, so rebuild only through that workflow.

## Runtime safeguards and logs

hls.js keeps 30 seconds of played video (`BACK_BUFFER` in `src/torrserver-audio/`):
without a limit a heavy stream holds about 150 MB, too much for a TV box.

The browser GST plugin bounds recovery to 180 seconds, including hls.js loader
retries. Init segments do not count as successful playback, and only manifest,
level and main-fragment failures start the deadline; a paused video with frames
buffered ahead is not failed by it. A terminal error
releases the owned server task and cancels its heartbeat, track probe and pending
restoration. Explicit Lampa pauses survive recovery even at 0:00; the initial
paused state of a video that has not started is not treated as a user pause.
Task discovery records a validated redirect ID even when the manifest response
fails. On release, its original in-flight lookup may finish within its 90-second
deadline solely to remove that owned task; no new start request is issued.
If a network failure hides the ID entirely, safe targeted removal is impossible
and the backend's inactivity handling remains the fallback. Invalid GST
manifests are reported as errors, never retried as native raw-video playback.
The plugin takes over a torrent only when Lampa's torrent player setting
(`player_torrent`) is an embedded one, the main player is not Samsung AVPlay or
Orsay, and the torrent menu's "run as" did not pick an external app; it then pins
the embedded player. Everything else keeps Lampa's own flow. Lampa's playlist is pointed at the item's
original URL, so Next/Previous stay on the right episode after the GST rewrite.
Lampa's own Playback info button stays hidden for these streams: it needs the
legacy TorrServer hash, which the plugin removes so that Lampa's legacy GST
heartbeat cannot reach another viewer's task.

`cpu_shares: 2048` gives playback relative CPU priority under contention.
There is no hard CPU, memory, or PID cap without measurements of concurrent
playback peaks. GST retains the existing 96 MiB forward and 32 MiB backward
segment-cache budgets per session, and freezes pipelines after five inactive
minutes. `maxTasks` stays at zero because a positive limit evicts an existing
session. Software fallback uses `x264Ultrafast`; hardware encoding ignores
this setting. These cache budgets do not bound all native or .NET memory.

`serilog: true` writes structured errors, including GST task/segment context,
to the private `logs/` bind mount. Lampac rolls files daily and retains 14 files.
The host `lampac-logrotate.timer` checks `app-*.log` every minute and copies and
truncates files larger than 10 MiB, keeping two archives per daily file with
delayed compression. Only generated `app-*.log.[0-9]*` archive files older than
14 days are expired, without following directory symlinks. This is approximately
420 MiB before compression across 14 daily files, plus growth between checks;
it is not a strict instantaneous quota. The private log directory is validated
before installation, and the timer refuses a symlink at that path.
Docker console logs use the `local` driver with three 10 MiB files.
Treat logs as private runtime data: upstream errors can contain source URLs
and viewer identifiers. Do not commit or publish them.

Lampac itself logs no requests. Traefik writes JSON access logs only for the
`lampa`, `lampa-media` and `lampa-gst-sessions` routers and the TorrServer
guard routers (`torrserver-foreign`, `torrserver-foreign-http`,
`lampa-torrserver-foreign`, `lampa-torrserver-gst-foreign`). Client addresses
are dropped and only the `Origin` and `Sec-Fetch-Site` headers are kept, so
`docker logs traefik` shows which online stream or GST session a viewer played
and which page a blocked TorrServer request came from. They share Traefik's three 10 MiB console log files,
which hold roughly days of playback, not a fixed period.

The plugin also reports player events to `POST /homelab-media/log`, and the
sidecar prints each as one `client {...}` JSON line with a UTC `ts`:

```bash
docker logs lampa-media 2>&1 | grep '^client '
```

`e` names the event: `play-start`, `play-stop` (`at`: the last position, `start`: ms until
the clock first moved, `provider` for online), `audio-switch` (`from`: the position
to restore), `audio-restored` (`how`, `restored`, `duration`) and
`subtitle-switch` (`auto` true for a remembered choice), `hls-error` (fatal
and notable load, buffer and parsing errors), `hls-recovery`, failed GST probe
or task, external audio lookup, preparation and fallback, and JASSUB
`ass-create`/`ass-destroy` with `why` (`mode`: Lampa or its menu set the
track; `preference`, `drawn`, `new-video`; `replace`, `off`, `failed`,
`clear`), `ass-failed` and `ass-fallback`. Each line carries the page session
`s`, the first 8 hash characters `h`, the file `f` and the position `t` in
seconds; URLs keep only their path and full hashes their prefix. The plugin
sends at most 30 events a minute. It also suppresses identical events within
5 s, except for online playback alerts and terminal HLS failures from separate
attempts. `dropped` on the next event counts both kinds of omission. The sidecar takes bodies up to 4 KiB of
JSON, 120 a minute in all. The `lampa-media-log` router limits each address
to 60 a minute (burst 30) and keeps these posts out of Traefik's access log.
Logging failures never affect playback.

`init.conf` disables VeoVeo: its upstream host `api.rstprgapipt.com` no longer
resolves. Aladin is disabled because its CDN returns HTTP 403 for some freshly
resolved streams.

Collaps is disabled because its CDN replaces video segments with an advertising
still once about two minutes of video are loaded faster than real time. The
player exceeds that limit whenever it fills its buffer.

The sample enables guest access for Rezka. FlixCDN stays at its disabled
default because its browser resolver can time out even when the catalog works.
MovPI, Vidsrc and Videasy are disabled after repeated timeouts resolving streams.
VidLink is disabled because its CDN refuses series and some films time out. Spectre
replaces Phantom by default. Both open browser sessions on resolution, so
the common picker skips background quality probes and next-episode prefetch
for these two sources. To switch back, swap their `enable` flags. A saved
voice belongs to its provider and may need to be selected again.

Lampac rereads in-place changes to `init.conf` without a restart. Release any
exclusive lock on the file before waiting for the reload. `git pull` can replace
the host file while the bind mount still points to the old one. Recreate `lampa`
to apply a change made that way.

The HTTP healthcheck requests `/version?type=hash` every 30 seconds with a
10-second curl limit (12-second check timeout) and 5 retries; failures in the
600-second start period, while a new version compiles its modules, do not count.
DeUnhealth restarts `lampa` once it turns unhealthy. The check verifies the HTTP
application, not GPU functionality or an individual stream.

Before the first deployment, create `logs/` with mode 0700 and ownership
matching Lampac and verify the render-device permissions. A normal deployment
builds only the sidecars: `docker compose build lampa-media lampa-ai-adapter`.
Never build `lampa` directly: that retags `homelab/lampac-intel:latest` and
makes the next staged update refuse. The Lampa runtime image changes only
through [UPDATE.md](UPDATE.md). Recreating `lampa` interrupts its active GST
sessions, so do it in an agreed playback window. The host log policy and
systemd units in this directory are installed on the Docker host separately.

Render the templates on the Docker host with `envsubst` (from `gettext-base`).
Use that host's deployment directory and account; the values below are examples.
Keep rendered files in `/etc`, outside the repository:

```bash
export HOMELAB_ROOT=/srv/homelab DEPLOY_USER=homelab
export DEPLOY_GROUP="$(id -gn "$DEPLOY_USER")"
test ! -L "$HOMELAB_ROOT/lampa/logs"
sudo install -d -m 0700 -o "$DEPLOY_USER" -g "$DEPLOY_GROUP" "$HOMELAB_ROOT/lampa/logs"
test "$(readlink -f "$HOMELAB_ROOT/lampa/logs")" = "$HOMELAB_ROOT/lampa/logs"
envsubst '${HOMELAB_ROOT} ${DEPLOY_USER} ${DEPLOY_GROUP}' < lampa/logrotate.conf.in |
  sudo tee /etc/logrotate-lampac.conf >/dev/null
envsubst '${HOMELAB_ROOT}' < lampa/lampac-logrotate.service.in |
  sudo tee /etc/systemd/system/lampac-logrotate.service >/dev/null
sudo install -m 0644 lampa/lampac-logrotate.timer /etc/systemd/system/
sudo logrotate --debug --state /var/lib/logrotate/lampac.status /etc/logrotate-lampac.conf
sudo systemd-analyze verify /etc/systemd/system/lampac-logrotate.service /etc/systemd/system/lampac-logrotate.timer
sudo systemctl daemon-reload
sudo systemctl enable --now lampac-logrotate.timer
```

## Verification

```bash
curl -fsS "https://lampa.${DOCKER_DOMAIN}/version?type=hash"
curl -fsS "https://lampa.${DOCKER_DOMAIN}/torrserver/echo"
curl -fsS "https://lampa.${DOCKER_DOMAIN}/online.js" | head
curl -fsS "https://lampa.${DOCKER_DOMAIN}/homelab-media/health"
```

Tests:

```bash
node --test lampa/tests/
(cd lampa/media && python3 -m unittest -q test_app)
```
