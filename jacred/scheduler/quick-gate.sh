# Sourced by run-job.sh under the same submission lock as regular Quick jobs.
# A local status probe never itself contacts the tracker. Use the regular
# endpoint only to replace a daily submission missed today.
quick_marker="$BACKOFF_DIR/quick-deferred"
today=$(date +%F)
quick_base=${JOB_URL%%\?*}
deferred=""
if [[ -f "$quick_marker" ]]; then
  read -r day mode < "$quick_marker" || true
  if [[ "$day" == "$today" && "$mode" =~ ^(start|resume)$ ]]; then
    deferred=$mode
  else
    rm -f "$quick_marker"
  fi
fi

defer_quick() {
  mkdir -p "$BACKOFF_DIR"
  if [[ "$JOB_URL" == "$quick_base" || "$deferred" == start ]]; then
    deferred=start
  else
    deferred=resume
  fi
  printf '%s %s\n' "$today" "$deferred" > "$quick_marker"
}

if playback_active; then
  if [[ "${4:-}" != due ]]; then
    defer_quick
    log "SKIP $JOB_NAME: playback active, deferred until quiet"
  fi
  exit 0
fi

if [[ "${4:-}" == due ]]; then
  if ! status=$(curl -fsS --connect-timeout "$CONNECT_TIMEOUT" --max-time 10 --max-filesize 65536 "${quick_base}Status"); then
    log "SKIP $JOB_NAME: status unavailable"
    exit 0
  fi
  if [[ -n "$deferred" ]] && jq -e --arg day "$today" --arg deferred "$deferred" '
      .pending == 0 and (.day == $day or $deferred == "resume")
    ' <<<"$status" >/dev/null 2>&1; then
    rm -f "$quick_marker"
    exit 0
  fi
  # The worker independently checks the exact deadline, daily budget and lock.
  if ! jq -e --arg deferred "$deferred" --argjson epoch "$(date +%s)" '
      .running == false and (.pending | type == "number") and
      ($deferred == "start" or .pending > 0) and
      (if .RetryAfterUtc == null then $deferred != ""
       else (.RetryAfterUtc | sub("\\.[0-9]+Z$";"Z") | fromdateiso8601) < $epoch end)
    ' <<<"$status" >/dev/null 2>&1; then
    exit 0
  fi
  JOB_URL="${quick_base}?resumeOnly=true"
  if [[ "$deferred" == start ]]; then JOB_URL=$quick_base; fi
fi
