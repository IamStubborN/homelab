#!/usr/bin/env bash
# Run one JacRed HTTP job (crontab or manual).
# Usage: run-job.sh <name> <url> <max_time>
# JacRed returns status tokens, counts or per-category reports. Long jobs may start work in the
# background and return immediately; curl still has an overall --max-time.
# Overlap protection: flock on LOCK_DIR/<job>.lock.
set -euo pipefail

JOB_NAME="${1:?usage: run-job.sh <name> <url> <max_time>}"
JOB_URL="${2:?usage: run-job.sh <name> <url> <max_time>}"
MAX_TIME="${3:?usage: run-job.sh <name> <url> <max_time>}"
LOCK_DIR="${LOCK_DIR:-/tmp/jacred-cron-locks}"
CONNECT_TIMEOUT="${CURL_CONNECT_TIMEOUT:-10}"
# This directory uses the existing persistent log mount. Never back off saves
# or maintenance; these counters only govern new crawler HTTP submissions.
BACKOFF_DIR="${JACRED_BACKOFF_DIR:-/var/log/jacred/.scheduler-backoff}"

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

if ! [[ "$MAX_TIME" =~ ^[1-9][0-9]*$ ]]; then
  log "ERROR: max_time must be a positive integer, got: ${MAX_TIME}"
  exit 1
fi

# Backup timers use Europe/Sofia time, like this crontab. Reserve the daily
# config/app-backup hour (04:00) and the monthly Sunday guest-backup window.
# This gates new submissions only: JacRed has no supported live crawl pause.
case "$JOB_NAME" in
  rutracker-quick|*-parse|*-ParseAllTask|*-ParseLatest|*-ParseShows|*-UpdateTasksParse|parseall-resume)
    read -r local_day local_hour < <(date '+%u %H')
    local_hour=$((10#$local_hour))
    if (( local_hour == 4 || (local_day == 7 && local_hour >= 8 && local_hour < 12) )); then
      log "SKIP ${JOB_NAME}: reserved backup window; existing crawl/backoff unchanged"
      exit 0
    fi
    ;;
esac

mkdir -p "$LOCK_DIR"
LOCK_FILE="${LOCK_DIR}/${JOB_NAME}.lock"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  log "SKIP ${JOB_NAME}: previous run still active"
  exit 0
fi

playback_active() {
  local marker="${JACRED_PRIORITY_DIR:-/run/lampa-priority}/playback-active" mtime now
  [[ -f "$marker" && ! -L "$marker" ]] || return 1
  mtime=$(stat -c %Y "$marker" 2>/dev/null) || return 1
  now=$(date +%s)
  [[ "$mtime" =~ ^[0-9]{1,12}$ ]] && (( mtime <= now && now - mtime < 90 ))
}

case "$JOB_NAME" in
  rutracker-quick)
    if (( local_hour >= 22 )); then exit 0; fi
    source "$(dirname "$0")/quick-gate.sh"
    ;;
  # Only skip frequent incremental jobs. Preserve daily and weekly work.
  kinozal-parse|rutor-parse|bitru-parse|nnmclub-parse|megapeer-parse|torrentby-parse|toloka-parse|\
  selezen-parse|animelayer-parse|rudub-parse|subsplease-parse|anidub-parse|aniliberty-parse|\
  lostfilm-parse|anibelka-parse|knaben-parse)
    if playback_active; then
      log "SKIP $JOB_NAME: playback active, retry at next normal slot"
      exit 0
    fi
    ;;
esac

backoff_file=""
failures=0
next_attempt=0
case "$JOB_NAME" in
  *-parse|*-ParseAllTask|*-ParseLatest|*-ParseShows)
    mkdir -p "$BACKOFF_DIR"
    backoff_file="${BACKOFF_DIR}/${JOB_NAME}"
    if [[ -f "$backoff_file" ]]; then
      read -r failures next_attempt < "$backoff_file" || true
      if ! [[ "$failures" =~ ^[0-3]$ && "$next_attempt" =~ ^[0-9]{1,12}$ ]]; then
        failures=0
        next_attempt=0
      fi
    fi
    if (( $(date +%s) < next_attempt )); then
      log "SKIP ${JOB_NAME}: failure backoff until epoch ${next_attempt}"
      exit 0
    fi
    ;;
esac

record_failure() {
  [[ -n "$backoff_file" ]] || return 0
  failures=$(( failures < 3 ? failures + 1 : 3 ))
  local delay=$(( 21600 << (failures - 1) ))
  next_attempt=$(( $(date +%s) + delay ))
  local state_tmp
  state_tmp="$(mktemp "${backoff_file}.XXXXXX")"
  printf '%s %s\n' "$failures" "$next_attempt" > "$state_tmp"
  mv -f "$state_tmp" "$backoff_file"
  log "BACKOFF ${JOB_NAME}: failures=${failures} delay=${delay}s next=${next_attempt}"
}

log "START ${JOB_NAME} url=${JOB_URL} max_time=${MAX_TIME}s"
start_ts="$(date +%s)"

# Body on stdout; HTTP code via -w. Overall --max-time prevents infinite hangs.
tmp="$(mktemp)"
trap 'rm -f "$tmp" "${tmp}.code" "${tmp}.err"' EXIT

http_code="000"
curl_rc=0
if curl -sS --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
  -o "$tmp" -w '%{http_code}' "$JOB_URL" >"${tmp}.code" 2>"${tmp}.err"; then
  http_code="$(tr -d '\n' <"${tmp}.code")"
  body="$(tr -d '\r' <"$tmp")"
else
  curl_rc=$?
  err="$(tr '\n' ' ' <"${tmp}.err" 2>/dev/null || true)"
  http_code="$(tr -d '\n' <"${tmp}.code" 2>/dev/null || echo 000)"
  # curl exit 28 = operation timeout
  if [[ "$curl_rc" -eq 28 ]]; then
    body="TIMEOUT after ${MAX_TIME}s${err:+: ${err}}"
  else
    body="curl-error${err:+: ${err}}"
  fi
fi

body="${body//$'\n'/ }"
body="${body#"${body%%[![:space:]]*}"}"
body="${body%"${body##*[![:space:]]}"}"

elapsed="$(( $(date +%s) - start_ts ))"

if (( curl_rc != 0 )); then
  if (( curl_rc == 28 )); then
    log "TIMEOUT ${JOB_NAME}: ${body} (http=${http_code} ${elapsed}s)"
  else
    log "FAILED ${JOB_NAME}: transport error (curl=${curl_rc} http=${http_code} ${elapsed}s)"
  fi
  record_failure
  exit 1
fi

# An accepted asynchronous job is not proof of crawler completion. Failures
# inside that job remain the application's responsibility; do not cancel it.
reply="${body,,}"
if [[ ! "$http_code" =~ ^2[0-9][0-9]$ || "$reply" =~ ^(error|fail|failed|failure|login[[:space:]]+(error|failed))([[:space:]:]|$) || "$reply" == "config missing" || "$reply" == "takelogin == null" ]]; then
  log "FAILED ${JOB_NAME}: HTTP/application error (http=${http_code} ${elapsed}s)"
  record_failure
  exit 1
fi

# Recognize explicit acknowledgements, not merely HTTP 2xx. Rutor
# uses category - page / bool; Rutracker uses category - page - bool.
# False can mean an empty listing, blocked HTML or a failed upstream fetch.
# Require every reported result to be True before clearing earlier failures.
if [[ "$JOB_NAME" == megapeer-* && "$reply" == paused ]]; then
  log "SKIP ${JOB_NAME}: MegaPeer cooldown active, backoff unchanged"
  exit 0
fi
if [[ "$JOB_NAME" == torrentby-* && "$reply" == paused ]]; then
  log "SKIP ${JOB_NAME}: TorrentBy cooldown active, backoff unchanged"
  exit 0
fi
if [[ "$JOB_NAME" == rutracker-* && "$reply" == paused ]]; then
  log "SKIP ${JOB_NAME}: RuTracker access pause active, backoff unchanged"
  exit 0
fi
positive=false
case "$reply" in
  ok|scheduled) positive=true ;;
  work|work_login|disabled|syncapi|idle)
    # A previous day's cooldown can cover both daily start slots. Keep one
    # owed start, even when the previous cycle has zero pending forums.
    if [[ "$JOB_NAME" == rutracker-quick && "${4:-}" != due &&
          "$JOB_URL" == "$quick_base" && ( "$reply" == idle || "$reply" == work ) ]]; then
      defer_quick
    fi
    log "SKIP ${JOB_NAME}: ${reply}; backoff unchanged (http=${http_code} ${elapsed}s)"
    exit 0
    ;;
esac
case "$JOB_NAME" in
  rutracker-quick)
    if [[ "$reply" == scheduled ]]; then
      rm -f "$quick_marker"
      log "ACCEPTED ${JOB_NAME}: background job submitted"
      exit 0
    fi
    positive=false
    ;;
  kinozal-parse)
    # The legacy list of attempted sections also appeared on failed pages.
    positive=false
    if [[ "$reply" == "ok categories=25" ]]; then
      positive=true
    elif [[ "$reply" =~ ^partial[[:space:]]categories=([1-9]|1[0-9]|2[0-4])$ ]]; then
      log "PARTIAL ${JOB_NAME}: completed ${BASH_REMATCH[1]}/25 categories; backoff unchanged (http=${http_code} ${elapsed}s)"
      exit 2
    fi
    ;;
  megapeer-parse)
    positive=false
    if [[ "$reply" =~ ^ok[[:space:]]categories=7[[:space:]]parsed=[1-9][0-9]{0,5}$ ]]; then
      positive=true
    fi
    ;;
  torrentby-parse)
    positive=false
    if [[ "$reply" =~ ^ok[[:space:]]categories=9[[:space:]]parsed=[1-9][0-9]{0,5}$ ]]; then
      positive=true
    fi
    ;;
  rudub-parse)
    positive=false
    if [[ "$reply" =~ ^ok[[:space:]]parsed=([1-9][0-9]{0,5})[[:space:]]changed=(0|[1-9][0-9]{0,5})$ ]] &&
       (( BASH_REMATCH[2] <= BASH_REMATCH[1] )); then
      positive=true
    fi
    ;;
  anibelka-parse)
    # ParseAsync appends one line per section, even when it later throws.
    # An empty report can also return "ok". Only acknowledge the full page.
    positive=false
    if [[ "$reply" == "32 - 0 33 - 0 34 - 0 36 - 0 37 - 0" ]]; then
      positive=true
    fi
    ;;
  rutor-parse|rutracker-parse)
    if [[ "$reply" =~ ^[0-9]+[[:space:]]+-[[:space:]]+[0-9]+[[:space:]]+[/\-][[:space:]]+true([[:space:]]+[0-9]+[[:space:]]+-[[:space:]]+[0-9]+[[:space:]]+[/\-][[:space:]]+true)*$ ]]; then
      positive=true
    fi
    ;;
  mazepa-parse)
    [[ "$reply" =~ ^ok[[:space:]]+[0-9]+$ ]] && positive=true
    ;;
  bitru-parse)
    [[ "$reply" =~ ^saved[[:space:]]+[1-9][0-9]*$ ]] && positive=true
    ;;
  knaben-parse)
    if [[ "$reply" =~ ^fetched=([0-9]+)[[:space:]]+\+[0-9]+[[:space:]]+~[0-9]+[[:space:]]+=[0-9]+[[:space:]]+failed=([0-9]+)$ ]]; then
      fetched="${BASH_REMATCH[1]}"
      failed="${BASH_REMATCH[2]}"
      if [[ "$failed" =~ [1-9] ]]; then
        # Missing magnets or failed per-item downloads do not prove job failure.
        log "UNKNOWN ${JOB_NAME}: reported item failures; backoff unchanged (http=${http_code} ${elapsed}s)"
        exit 2
      fi
      # Zero fetched also covers an invalid API response in this endpoint.
      [[ "$fetched" =~ [1-9] ]] && positive=true
    fi
    ;;
  ultradox-ParseLatest)
    # Only listingOk pages are included in this endpoint's report.
    [[ "$reply" =~ ^[a-z-]+[[:space:]]+-[[:space:]]+[0-9]+([[:space:]]+[a-z-]+[[:space:]]+-[[:space:]]+[0-9]+)*$ ]] && positive=true
    ;;
esac
if [[ "$positive" != true ]]; then
  log "UNKNOWN ${JOB_NAME}: no explicit success; backoff unchanged (http=${http_code} ${elapsed}s)"
  exit 2
fi
if [[ -n "$backoff_file" && -f "$backoff_file" ]]; then
  rm -f -- "$backoff_file"
fi
log "SUCCESS ${JOB_NAME}: acknowledged response; backoff cleared (http=${http_code} ${elapsed}s)"
exit 0
