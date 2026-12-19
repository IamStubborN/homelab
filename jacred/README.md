# JacRed resource budget

Background crawling may share resources with routing and interactive services.
JacRed is limited to 0.6 CPU and the dedicated `solverr-crawl` pool to 0.5 CPU.
Both use `cpu_shares: 256` to yield under contention. The interactive Solverr
pool retains its existing budget. These are CPU budgets, not request limits.

The private `jacred/config/init.yaml` should contain:

```yaml
tracks: true
tracksconcurrency: 1
```

`tracksconcurrency` limits background TorrServer metadata analyses, not user
playback. JacRed defaults to two analyses; one reduces simultaneous
background torrent caches. Keep the existing `tsuri` and tracker settings.

The image entrypoint copies `/app/config/init.yaml` to `/app/init.yaml` on
startup. The application polls the latter every ten seconds. For a change
without a restart, update both copies while preserving all other settings,
then verify `data.tracksconcurrency` from `GET /api/v1.0/config` is `1`.
That endpoint contains secrets: never print or save the complete response.
Existing analyses finish using their old semaphore; new work uses the new
limit, so the transition can briefly overlap.

Solverr's `SESSION_MAX` bounds idle retained sessions per browser engine; it is
not a strict concurrent-request limit. `solverr-crawl` uses `SESSION_MAX=2`, a
five-minute idle TTL and a 15-second reaper interval; the interactive `solverr`
keeps 4, 15 minutes and 30 seconds. `solverr-crawl`'s healthcheck calls
`/health` with exec-form curl. Low idle retention is containment, not a fix for
active browser fanout or incomplete cleanup; it can also increase browser
creation when hosts alternate. During idle cleanup JacRed checks the session
list in the owning pool before sending a destroy request. An already missing
session is closed locally. An unavailable or malformed list leaves cleanup
pending for a later tick.

The private configuration sets `Kinozal.reqMinute: 1` in both configuration
copies. This spaces listing attempts by 60 seconds; it
does not impose a global browser semaphore or limit every detail request.

Kinozal incremental parsing reports the number of completed category pages.
Only `ok categories=25` clears scheduler backoff. Partial completion preserves
backoff, and zero completions or an exception count as a failure. Category
completion does not count new releases.

## Crawl recovery and counters

The local build pins JacRed 3.21.1 and applies `build/crawl-recovery.patch`
and `build/overlay/`. The entrypoint, web UI and runtime stage are
built from the same pinned upstream source, because its published image is no
longer public.
Build both JacRed and its scheduler when upgrading this pair.

Background browser operations share one slot. A browser outage starts a
60-second cooldown. A full scan retries the same page after about 1, 2, 4, 8,
16 and 16 minutes, one second longer than the cooldown at least. Then it spends
one of the page's three failures and defers the job. Pages that failed before
go last in the next run, so one page cannot hold back the others. A browser
session that crashed, or timed out repeatedly, is destroyed before its next
use. Full scans retain pending pages during outages. Weekly Kinozal and RuTracker
map updates allow one retry per affected request within the job deadline.
If the dependency remains unavailable, the job is deferred until a later
run. A scheduler acknowledgement only confirms submission.

In `GET /cron/maintenance/ParseAllStatus`, settled pages include verified
successes, skips after three page failures and legacy unverified outcomes.
Do not edit checkpoint JSON under a running process or start a new cycle
as automatic recovery.

Read `GET /cron/maintenance/CrawlMetrics?days=30` on the private network.
Totals cover today and the preceding UTC calendar days, clamped to 1–35.
Counters begin at installation. The daily ledger in
`Data/temp/crawl-metrics.json` survives normal container recreation.
Check `unavailable` before using totals. Storage failures may leave gaps.

| Scope | Counters |
| --- | --- |
| solver | `queueWaits` counts acquisitions after contention, `queueWaitMs` sums wait time, `backoffBlocks` counts requests stopped during cooldown. |
| tracker and background job | `started` counts launches and `retries` counts repeated attempts. Multiple retries can belong to one outage. |
| job outcomes | `completed` without retry, `recoveredJobs` after retry, `partial` for detected incomplete work, `deferred` after dependency failure, `failed` and `cancelled` for other terminations. |

A recovery measures completion of a job within its requested scope. It
does not measure saved releases. Outcomes are recorded on the completion
date. Jobs spanning midnight or interrupted by restarts may leave unmatched
starts. Incremental RuDub requests report their own counts below.

Measure current cache use and playback demand before imposing a hard memory
limit; idle memory changes alone do not establish a leak. Keep dated production
measurements and the selected resource budgets in private operator records.

## RuTracker incremental refresh

The scheduler submits `/cron/rutracker/Quick` at 00:20 and 02:20 local time.
The second start covers a missed submission. Later calls use `resumeOnly=true`
and never create a new cycle. The 60-second timeout covers submission only.
`ACCEPTED` means the worker was scheduled. The worker shares its lock with
manual Parse. The previous synchronous endpoint remains available. A stale
`rutracker-parse` backoff file does not govern the new job.

The scheduler also probes QuickStatus every five minutes outside the 04:00,
22:00 and 23:00 hours and Sunday 08:00–11:59 local time. An expired
`RetryAfterUtc` with pending work permits a resume. A playback marker defers
regular and catch-up submissions. A daily start deferred today can be
submitted again when playback ends. The status probe itself only reads JacRed.

Keep `Data/temp/rutracker-quick.json` on the persistent mount. Each finished
forum has an atomic checkpoint. Unvisited forums take priority after a restart.
A daily start can replace yesterday's cycle once every forum had a turn
and no interrupted topic lists remain. Each forum gets up to two regular
passes. An unavailable Solverr before any progress defers work. The second such
failure in a row of one forum spends its attempt, or ends its continuation, so
a page that always breaks the browser cannot freeze the cycle. A rate limit, access denial, challenge or future
Retry-After on a failed response stops the pass immediately. Three consecutive
transient topic failures within one forum or three unusable forums also
trigger a pause. A topic without a magnet next to indexed rows does not count.
While a rate limit, access denial or challenge pauses Quick, the weekly map
refresh and the full scan answer `paused`.

When a pause interrupts a topic list, the checkpoint retains only outstanding
topic IDs. The regular pass consumes one attempt. A forum can continue up to
twice per cycle even after its final regular attempt. Each continuation reads
the current listing, skips completed IDs and processes untouched topics before
failed ones. New IDs wait for a fresh pass. A missing ID leaves the forum
incomplete. An interrupted cycle can delay a fresh daily cycle. A process
killed before the atomic checkpoint may replay work from the last checkpoint.
Older checkpoints lack IDs and cannot reconstruct skipped topics.

QuickStatus exposes `interruptedForums` and `remainingTopics` for current
work. The latter includes failed topics awaiting retry. `resumedPasses`,
`resumeLimitHits` and `disappearedTopics` count continuations, exhausted
continuation budgets and IDs absent from the final listing. Topic IDs stay
in the checkpoint and are excluded from these metrics.

The next eligible scheduled run resumes after 2, 4 or 8 hours of backoff.
A longer Retry-After can extend this to 24 hours. The level survives restarts
and resets when a forum completes successfully. The 20-hour worker limit is
cooperative and can overrun while an outstanding browser request settles.

The checkpoint retains each forum's last complete success across cycles.
Within the same attempt count, process incomplete forums first, ordered by
oldest success with unknown dates first. Interleave a previous-cycle success
after two incomplete forums when available. `unknownFreshness` counts forums
with no recorded success timestamp and `oldestSuccessUtc` is the oldest known
one. Existing checkpoints begin with unknown dates.

Incremental work keeps the regular Solverr pool. Quick adds 250, 750 or
1500 ms before each fetch when responses fail or take at least 15 seconds.
At 45 seconds the penalty increases two levels. Three successful responses
under five seconds lower it one level. A playback marker at
`/run/lampa-priority/playback-active` modified within 90 seconds adds 1500 ms
independently. The configured topic delay always applies. `paceLevel` and
`extraDelayMs` reflect the response penalty. `addedDelayMs` includes both
penalties, while `playbackWaits` counts requests slowed for playback.
The delays apply to Quick only, including a pass already in progress.

Weekly map updates keep the separate crawl pool. Check `/cron/rutracker/QuickStatus`
on the private network for completed, pending and exhausted forums. ListingMs
and TopicMs include HTTP wait time. Requests counts topic fetches, and
missingAttempts accumulates failed topics even if later recovered. Check
`counters["rutracker:Quick"]` in CrawlMetrics and the tracker log for
completed, partial, deferred and cancelled runs. A completed scan can contain
only cached entries. Verify new releases separately through search.

QuickStatus also reports `missingReasons` for the cycle. Check the same
counters in CrawlMetrics or the per-forum counts in the tracker log.
`emptyResponse`, `challenge`, `unexpectedPage` and `noMagnet` distinguish
an empty response, a detected access check, an unknown page and a topic
without a magnet. `unrecognizedMagnet` indicates an unsupported anchor,
`invalidMagnet` a rejected URI, and `ambiguousMagnet` conflicting hashes.
`legacy` covers misses recorded by earlier versions without a reason.
Counters count attempts, including those recovered on retry.

Check `pauseReason`, `pauseLevel` and `RetryAfterUtc` for deferrals.
`listingFailures` groups failed forum listings separately. `unvisitedTopics`
counts rows skipped when a forum was interrupted, including repeat skips.
`responseSignals` counts failed response size ranges and host or path changes.
For unrecognized pages and listings with no parsed rows, `listing_shapeX`
and `topic_shapeX` group common markup using one hexadecimal digit. Add 1
for forms, 2 for scripts, 4 for tables and 8 for links. Other bounded signals
identify row or post markers and text suggesting maintenance, removed or
locked topics or a CAPTCHA. These hints can match unrelated page text and
do not decide whether to pause or remove a topic. No response text, URLs,
HTML attributes or content hashes are included in these counters.
For failed pages, the same listing or topic prefix with `browserError` marks
a browser network error document. The optional `browserTls`, `browserDns`,
`browserTimeout` and `browserConnection` hints narrow the likely cause.
They do not change the pause decision.
For failed documents, counters such as `listing_html522` and `topic_html502`
require a numeric error title and a matching heading or Cloudflare error
panel within the first 32,768 characters. Supported codes are 403, 429,
500, 502–504 and 520–526. These are HTML hints only. They neither establish
the original HTTP status nor change retry limits or pauses.
CrawlMetrics prefixes listing and pause reasons with `listing_` and `pause_`.
An HTTP 200 from Solverr may contain a rate limit page, a login form or an
empty document. Reasons such as `rateLimit` can come from page content.
They do not establish the upstream HTTP status. `emptyBody` means Solverr
returned blank content, `emptyShell` means an empty HTML document, and
`emptyResponse` means no usable content or more specific evidence reached
the parser.

A failed topic keeps its existing database entry and leaves the forum
incomplete. The parser accepts reordered attributes on magnet-link anchors
and validates the link with MonoTorrent before updating the entry.
The synchronous Parse endpoint reports listing success only. Use QuickStatus
to check incremental topic coverage.

## MegaPeer

The MegaPeer patch keeps the original catalogue keys for search and uses
verified HTTPS for outgoing requests. A single queue covers listings and
metadata across incremental, map, full and latest jobs. It permits at most
five requests per minute, respects lower positive limits and spaces listing
requests by 30, 60 and 90 seconds in rotation. The incremental timeout is
105 minutes to allow metadata downloads for a cold cache. The map refresh
has a 25-minute budget before the scheduled full crawl.

The first HTTP 403 (including Cloudflare 1006), 429 or challenge pauses jobs
for 72 hours. Other listing or network failures pause them for one hour.
Keep `Data/temp/megapeer-resume.json` on the persistent mount. On a corrupt
file the client suspends requests. An expired deadline allows the next
eligible job to try again. A pause preserves pending pages and does not
disable existing search or incoming synchronization. In a full scan an HTTP
404, 410 or 5xx answer or an unreadable page spends one of that page's three
failures. The deadline is a local
retry policy. Only the site operator controls an IP denial.

Check `megapeer.paused`, `megapeer.resumeUtc` and `counters.megapeer` in
CrawlMetrics. The log distinguishes `cloudflare1006`, HTTP status codes,
network errors and unreadable pages. On HTTP 403 both a plain rejection and
a Cloudflare error label in the first 16 KiB of HTML can identify code 1006.
Other 403 responses keep the same cooldown. Check `tlsError` for TLS handshake
failures and `transportError` for other network failures.
A missing individual file (404/410)
or invalid metadata leaves the page incomplete and allows other items to
proceed. The normal per-page failure budget applies to those item errors.
Only `ok categories=7 parsed=N` with N positive confirms an incremental scan.
The counts include already indexed rows. Check the newest date and a new ID
in search before declaring freshness restored.

## TorrentBy

On the first JacRed startup without `Data/temp/torrentby-resume.json`, the
tracker waits 72 hours before allowing a request. This is a local retry policy.
The provider may still require verification after that interval. Keep the
deadline file on the same persistent Data mount. A corrupted file suspends
the crawler until repaired. Search and incoming synchronization remain
available under the existing tracker settings.

`GET /cron/maintenance/CrawlMetrics?days=30` includes the current
`torrentby.paused` and `torrentby.resumeUtc` outside the historical counters.
The next eligible scheduled job checks the origin after the deadline. The
first CAPTCHA or HTTP 403/429 stops the scan and sets a fresh 72-hour pause.
Transport failures and unrecognized listing pages cause a one-hour pause.
Other scheduler delays and backup windows still apply. The tracker uses
verified HTTPS with no cookies, redirects or solver. All four entry points
share one request slot and wait at least 7.5 seconds after each response.
A slower positive `reqMinute` setting takes precedence.

Under `counters.torrentby`, `captcha` counts detected challenges, `denied`
counts 403/429 responses and `pausedJobs` counts suppressed jobs. Check
`tlsError` for .NET secure connection failures, `transportError` for other
transport failures and `invalidPage` for unrecognized documents. TLS failures
keep the one-hour delay. A separate curl probe may fail on an incomplete
chain that .NET can complete using issuer downloads. Check the application
counters before attributing a probe failure to an import. The scheduler accepts
`ok categories=9 parsed=N` only for positive N. `completeRefreshes` counts
completed incremental scans. Check the newest release date in the tracker
log and a new ID in search to establish freshness.

The weekly map refresh starts at 00:30 on Thursday and has a 90-minute
budget. The full crawl follows at 02:05. Rejected listings leave the previous
map intact. A block or network error leaves the page's failure budget alone. An
HTTP 404, 410 or 5xx answer or an unreadable page spends one of three failures
and puts that page last in the next run.
The scheduler treats `paused` as a skip and preserves its own backoff.

## Network

JacRed has no API key, and `GET /api/v1.0/config` returns tracker passwords
and cookies to anyone who reaches port 9117 directly (Traefik refuses it from
outside). JacRed therefore stays off the shared `proxy` network and lives on
`jacred` with only its clients: `lampa` (Lampac's parser), `solverr`,
`solverr-crawl`, `jacred-cron`, Traefik (the `/jacred` route) and
`gluetun-torrserver` (`tsuri`, for track analyses). The network is not
internal, so crawling keeps its Internet access. Create it once with
`docker network create jacred` before the first `docker compose up`.

## Background schedule

The scheduler uses `Europe/Sofia` from the root `TIMEZONE` setting. Times
below follow local daylight saving time; they are not fixed UTC times.

| Task | Sofia local time |
| --- | --- |
| Resume incomplete JacRed cycles | Monday–Saturday 00:10; Sunday 14:10 |
| Rutor full-cycle start | Monday 01:00 |
| NNMClub full-cycle start | Tuesday 01:00 |
| Megapeer full-cycle start | Wednesday 01:00 |
| TorrentBy full-cycle start | Thursday 02:05 |
| Toloka full-cycle start | Friday 01:00 |
| Anibelka full-cycle start | Saturday 01:00 |

Most incremental refreshes run every four to six hours; Kinozal's runs every
six hours. Rutracker/Kinozal/Ultradox full-cycle starts, Cloudflare warmups and
archive backfills are disabled: these trackers' archives are already in the
database and new torrents also arrive through `syncapi`, while a full cycle
would re-crawl the whole archive through Solverr for weeks.
JSON checkpoints save every five minutes; logs rotate every 15 minutes.
There are no tracker starts at 22:00–23:59 and no new Sunday full-cycle start.

The incremental AniBelka job has a 30-minute HTTP deadline. Its endpoint
keeps working after a client disconnect. Only a complete default page report
for all five sections clears previous failures. Check the application log for
actual item counts. A partial report or a bare `ok` is inconclusive.

The RuDub job requests one public listing page at 02:40, 08:40, 14:40
and 20:40 subject to the backup windows below. Before enabling the scheduler,
set `Rudub.host` to the current HTTPS catalogue origin in private configuration
and clear any obsolete `alias`. Keep `rudub` in `synctrackers` and out of
`disable_trackers`. This importer sends no account credentials and follows
no redirects. It checks each season and downloads 1080p and 2160p metadata
only. A refresh covers recent listings, not the historical archive.

A successful response is `ok parsed=N changed=M` with N positive and
0 ≤ M ≤ N. An unchanged catalogue can have M equal to zero. A missing
listing, a failed season or invalid torrent metadata prevents success.
Already indexed releases are retained when the remote site fails.

SubsPlease `ParseShows` walks its show catalogue 200 shows per run (JacRed's
maximum, about 50 minutes) and runs daily at 02:25, so the whole catalogue of
about 1,250 shows is revisited every week. It reads the public JSON API with
pauses and needs no browser solver, so it is not a heavy job.

AniLiberty's refresh reads the latest API page every four
hours. Search returns only trackers listed in `synctrackers`, so a locally
crawled tracker must be listed there too (and not in `disable_trackers`) for
its torrents to appear. To backfill its whole catalogue once (about 63 pages,
eight minutes), request
`/cron/aniliberty/parse?parseFrom=1&parseTo=<total_pages>` through
`run-job.sh`.

The HTTP runner skips new crawler submissions daily at **04:00–04:59** and
on Sundays at **08:00–11:59** (`Europe/Sofia`, like the backup timers). They
reserve the daily configuration/application-backup hour and additional time
for the monthly guest backup. Incremental refreshes retry
at their next normal cron slot; skips do not change failure backoff. Saves,
log rotation and the report-only maintenance check keep running. The Sunday
resume runs at 14:10 so it does not start new work just before the weekly
backup chain.

This is a conservative schedule guard, **not active-backup detection**. Manual
or delayed backups outside these windows are not covered, and an existing
asynchronous crawl is not paused. No Docker socket, host credentials or SSH
access is granted to the scheduler. Review these windows when backup
timers change.

This is a start schedule, not a strict work window. `ParseAllTask` starts
asynchronous work; existing cycles can continue into the daytime or backup
window. The HTTP runner lock does not cover the lifetime of that work. Changing
the scheduler does not interrupt, restart, or erase existing crawl checkpoints.
JacRed also resumes pending work after application startup. Keep resource
limits in place and measure actual overlap instead of assuming all crawling
ends before the backup starts.

### HTTP job outcomes

`scheduler/run-job.sh` distinguishes protocol acknowledgements from crawler
completion. `SUCCESS` (exit 0) clears crawler submission backoff only for an
explicit positive response: `ok` / `scheduled`, Mazepa's `ok N`, Bitru's
`saved N` with N > 0, Knaben's nonzero `fetched` with `failed=0`, all-True
Rutor/Rutracker category reports, or Ultradox ParseLatest listing
reports. Asynchronous acknowledgements do not prove ingestion completed.

Transport errors, non-2xx HTTP, and explicit application errors (including
login or missing configuration) return exit 1.
Only crawler submission jobs accumulate backoff: 6, 12, then 24 hours, capped
at 24 hours. Saves, maintenance and resume jobs do not acquire backoff.

`UNKNOWN` (exit 2) leaves both the failure count and next-attempt timestamp
unchanged. This includes any False or mixed True/False report, empty/HTML or
unrecognized responses, Bitru `no items`, Knaben's all-zero counts or positive
item failure count (including partially successful crawls), category
reports without explicit results, and the structured ResumeParseAll report.
`work`, `work_login`, `disabled`, `syncapi`, and `idle` are `SKIP` (exit 0),
also preserving backoff. Unknown is neither a confirmed failure nor success;
the next normal cron slot can retry once existing backoff has expired.

Rutor's False conflates failed
fetches and unrecognized listings with potentially empty pages. Some endpoints
also swallow internal errors and return `ok`; the scheduler cannot recover
information absent from the HTTP response. Inspect application logs and crawl
checkpoints for those cases. The runner does not log raw response bodies for
unknown results.

Deploy from the root Compose project after validating its full configuration:

```sh
docker compose config --quiet
docker compose build jacred-cron
docker compose up -d --no-deps jacred-cron
make check-runtime
```

Do not restart JacRed or its browser dependencies for a schedule-only change.
Verify the installed `/etc/crontabs/root`, container health, and root-project
ownership afterward.

## LostFilm

LostFilm needs the browser session cookie of a LostFilm account. Run
`jacred/set-lostfilm-cookie.sh` from a workstation: it reads the cookie without
echo, sends it over SSH stdin into the private `init.yaml`, moves `lostfilm`
from `disable_trackers` to `synctrackers`, and hot-reloads JacRed. Run it again
to renew an expired cookie: it then replaces only the `cookie:` line. Without a
valid cookie every episode logs `expand failed (no magnets)`. The refresh
reads LostFilm's new-episodes page every four hours. JacRed has no LostFilm
login by password, upstream included, so the cookie cannot renew itself.

`lostfilm-auth-check.sh` runs 28 minutes after each refresh. When at least
half of the run's items failed to resolve to magnets, it sends one Telegram
message (the disk-watchdog bot and chat) and another once LostFilm recovers.
An undelivered message is sent again after the next refresh.
Its state is `data/log/.scheduler-backoff/lostfilm-auth`.
