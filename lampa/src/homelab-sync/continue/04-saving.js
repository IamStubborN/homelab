  // ── Saving progress to the server while playing ──
  function writeKey(key, card) { return JSON.stringify([key, card]); }
  function showProgress() {
    items = (confirmed[scope] || []).slice();
    Object.keys(pending).forEach(function (id) {
      var write = pending[id];
      if (write.scope !== scope) return;
      var record = write.next || write.item;
      items = items.filter(function (item) { return item.card !== record.card; });
      items.unshift(record);
    });
  }
  // Pin the predecessor at playback start. A background read must never
  // authorize this player to overwrite another device's newer record.
  function cursorFor(card) {
    var write = pending[writeKey(scope, card)];
    if (write) return write.cursor;
    var current = items.find(function (item) { return item.card === card; });
    var revision = current && current.revision || '0';
    // ready flushes the tail of the previous episode after start. Both
    // sessions must follow that same acknowledgement chain.
    if (playing && playing.card === card && !playing.cursor.stale && playing.cursor.revision === revision) return playing.cursor;
    return {revision: revision};
  }
  // The player can take time to open. Capture its owner at create/start
  // (or earlier, on resume) and never adopt a delayed ready in another scope.
  var starts = new WeakMap(), previousEpisode = null;
  // The source picker may outlive the card or the original player.
  // Keep the selected predecessor, including any pending local saves.
  function sourceCursor(card, revision, work) {
    context();
    var start = work && starts.get(work);
    if (start) return {generation: start.generation, card: start.card, cursor: start.cursor};
    var current = cursorFor(card);
    if (revision && revision !== current.revision) current = {revision: revision};
    return {generation: generation, card: card, cursor: current};
  }
  function rememberStart(data, selected) {
    if (!data || typeof data !== 'object') return null;
    var key = context(), start = starts.get(data);
    // Native playlist switches can destroy the previous player before start.
    var previous = data.continue_play && (playing || previousEpisode);
    if (previous && previous.generation !== generation) return null;
    if (start && !selected) {
      if (start.generation === generation && previous && previous.card === start.card) start.cursor = previous.cursor;
      return start;
    }
    var movie = data.card;
    var card = movie && (movie.name || movie.original_name ? 'tv_' : 'movie_') + movie.id;
    if (!selected) selected = data.homelab_cursor;
    if (!selected && resumeIntent && resumeIntent.launched && resumeIntent.card === card) selected = resumeIntent.cursor;
    // After a profile change, an unowned automatic step cannot establish
    // a new save session. A deliberate start may do so.
    if (data.continue_play && generation > 1 && !selected && !previous) return null;
    if (selected && (selected.generation !== generation || selected.card !== card)) return null;
    var cursor = previous && previous.card === card ? previous.cursor : selected && selected.cursor;
    var cold = !cursor && !loadedOnce && data.homelab_resume_at == null && !data.continue_play &&
      !(data.timeline && data.timeline.time > 1) && !items.some(function (item) { return item.card === card; });
    start = {scope: key, generation: generation, card: card, cold: cold, url: sync.url('/homelab-sync/resume/v2'), cursor: cursor || cursorFor(card)};
    starts.set(data, start);
    if (cold && card) Promise.resolve().then(function () {
      if (start.generation === generation && start.cold && !loadedOnce && !reading && (!playing || playing.data === data)) load();
    });
    return start;
  }
  function playback(data) {
    var start = rememberStart(data);
    if (!start || start.generation !== generation) return null;
    start.played = true;
    return Object.assign({data: data, saved: -Infinity}, start);
  }
  function enqueue(key, url, record, cursor, checkpoint) {
    if (!url || cursor.stale) return false;
    var id = writeKey(key, record.card), write = pending[id];
    if (write) {
      if (write.cursor !== cursor) return false;
      // Retain the exact request until acknowledged, even on a timeout.
      if (write.body) write.next = record;
      else write.item = record;
    } else {
      pending[id] = {scope: key, url: url, item: record, cursor: cursor, attempt: 0, readyAt: 0, checkpoint: checkpoint};
    }
    journal(pending[id]);
    showProgress();
    return true;
  }
  function completeWrite(id, write, result) {
    var key = write.scope, card = write.item.card;
    delete pending[id];
    // A GET may have already observed this commit and a subsequent edit.
    // These are both server stamps, monotone for this card since v2.
    var current = confirmed[key].find(function (item) { return item.card === card; });
    if (result && !result.stale && current && current.revision && current.revision !== write.cursor.revision &&
        current.revision !== result.revision && current.observed > result.observed) result = {stale: true};
    if (result && !result.stale) {
      var saved = Object.assign({}, write.item, {revision: result.revision, observed: result.observed});
      write.cursor.revision = saved.revision;
      confirmed[key] = [saved].concat(confirmed[key].filter(function (item) { return item.card !== card; })).slice(0, 50);
      if (write.next) enqueue(key, write.url, write.next, write.cursor, write.checkpoint);
      if (scope === key && reading) reading.changed[card] = saved.observed;
    } else if (result) {
      // Drop dependent edits too. Only a new action may use the winner's version.
      write.cursor.stale = true;
      if (playing && playing.cursor === write.cursor && sync.scope() === key)
        L.Noty.show('Позиция изменилась на другом устройстве. Чтобы сохранять дальше, откройте видео заново.');
    } else if (write.next) enqueue(key, write.url, write.next, write.cursor, write.checkpoint);
    if (!pending[id]) journal(write, true);
    if (context() !== key) return;
    writeError = !result;
    readAt = -Infinity;
    showProgress(); persist();
    if (result && result.stale) {
      var previous = reading;
      if (previous) { reading = null; previous.abort.abort(); }
      load(function () { if (previous) previous.callbacks.forEach(function (callback) { callback(); }); });
    }
  }
  function drain() {
    if (sending) return;
    clearTimeout(writeTimer);
    var keys = Object.keys(pending).sort(function (a, b) { return pending[a].readyAt - pending[b].readyAt; });
    if (!keys.length) return;
    var id = keys[0], write = pending[id], wait = write.readyAt - Date.now();
    if (wait > 0) { writeTimer = setTimeout(drain, wait); return; }
    var abort = new AbortController(), timer = setTimeout(function () { abort.abort(); }, 10000);
    sending = write;
    if (!write.body) { write.body = requestBody(write); journal(write); }
    fetch(write.url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: write.body,
      signal: abort.signal, keepalive: true}).then(function (r) {
      if (!r.ok) { var error = new Error('save'); error.retryable = [401, 403, 408, 429].indexOf(r.status) >= 0 || r.status >= 500; throw error; }
      return r.json();
    }).then(function (body) {
      if (!body || !body.success || !body.stale && (!body.revision || !Number.isFinite(body.observed))) throw new Error('contract');
      completeWrite(id, write, body);
    }).catch(function (error) {
      if (error.retryable === false) completeWrite(id, write, null);
      else {
        write.attempt++;
        write.readyAt = Date.now() + ([5000, 15000, 60000][write.attempt - 1] || 300000);
        if (context() === write.scope) writeError = true;
      }
    }).then(function () { clearTimeout(timer); sending = null; publish(); drain(); });
  }
  function queue(state) {
    if (!state.last || state.queuedObserved >= state.last.observed) return;
    state.queuedObserved = state.last.observed;
    enqueue(state.scope, state.url, state.last, state.cursor);
    state.saved = Date.now(); drain();
  }
  // A user action stamped after the captured record and any native row, so
  // it wins locally at once. Server writes are ordered by revision.
  function stampFor(cardKey) {
    var previous = items.find(function (item) { return item.card === cardKey; });
    var native = sync.rows().reduce(function (max, row) { return sync.extra(row).card === cardKey && row.watched_at > max ? row.watched_at : max; }, 0);
    return Math.max(Date.now(), previous ? previous.observed + 1 : 0, native + 1);
  }
  function save(record) {
    return enqueue(context(), sync.url('/homelab-sync/resume/v2'), record, cursorFor(record.card));
  }
  // Dismissal is a server tombstone; a later viewing brings the card back.
  function dismiss(cardKey) {
    context();
    if (!/^(tv|movie)_\d+$/.test(cardKey)) return;
    if (save({card: cardKey, deleted: true, observed: stampFor(cardKey)})) { publish(); drain(); }
  }
  // Marking the shown episode (or movie) watched stores it at its end with the
  // captured source, so the row offers the next episode exactly as after a
  // real viewing. Only records with a server-valid captured source qualify.
  function watchedRecord(entry) {
    context();
    var base = entry && items.find(function (item) { return item.card === entry.card && !item.deleted; });
    if (!base || entry.deleted || entry.revision !== base.revision || base.timeline == null || String(entry.timeline) !== String(base.timeline) || !(base.duration > 0)) return null;
    var online = base.kind === 'online';
    if (online ? !base.online || !base.online.provider : !/^[a-f0-9]{40}$/i.test(base.torrent || '') || !(base.index > 0)) return null;
    // The captured online season index belongs to the captured season; the
    // server requires an online source, so another season cannot be marked.
    if (online && hasEpisode(entry) && entry.season !== base.season) return null;
    var record = Object.assign({}, base, {position: base.duration, duration: base.duration});
    if (hasEpisode(entry)) { record.season = entry.season; record.episode = entry.episode; }
    return record;
  }
  function markWatched(entry) {
    var record = watchedRecord(entry);
    if (!record) return false;
    record.observed = stampFor(record.card);
    if (!save(record)) return false;
    enrich(); return true;
  }
  function measure(state) {
    var data = state.data;
    if (state.external) {
      var road = data.timeline || {};
      return Number.isFinite(road.time) && road.duration > 0 && road.duration <= 86400 ? {position: road.time, duration: road.duration} : null;
    }
    var video = L.PlayerVideo.video();
    if (!video || video.seeking || video.rewind || !(video.duration > 0 && video.duration <= 86400) || !Number.isFinite(video.currentTime)) return null;
    return {position: video.currentTime, duration: video.duration};
  }
  // Row position for a movie resume; the resolver url stays in this session.
  function matchOf(match) {
    return {index: match.index || 0, count: match.count, text: match.text || '', translate: match.translate || '', voice_name: match.voice_name || ''};
  }
  // A hand start before the video reports anything: its stored position, if it is one to continue from.
  function again() { return !!(L.Storage.field && L.Storage.field('player_timecode') === 'again'); }
  function launchPoint(state) {
    var road = state.data.timeline;
    // In «start over» mode the stored position is not where playback goes.
    if (!state.launch || state.last || state.external || !road || again()) return null;
    return Number.isFinite(road.time) && road.time > 1 && road.percent < 90 && road.duration > 0 && road.duration <= 86400 ? {position: road.time, duration: road.duration} : null;
  }
  // After an audio switch the new playlist starts short and at zero until the player
  // can return to the target. Its time and length are not the viewing's: the audio plugin
  // names the position to keep (the target, or where the viewer went), the timeline the length.
  function restoring(state) {
    var audio = L.HomelabGstAudio, road = state.data.timeline || {};
    var at = !state.external && audio && typeof audio.restoring === 'function' ? audio.restoring(state.data) : null;
    if (at == null) return null;
    var length = Math.max(Number(road.duration) || 0, state.last && state.last.duration || 0);
    return {position: at, duration: length > at && length <= 86400 ? length : 0};
  }
  function snapshot(state, force, atStart) {
    if ((playing !== state && external !== state) || context() !== state.scope || (!state.external && state.data.homelab_resume_at != null && !state.applied)) return;
    var held = restoring(state);
    if (held && !held.duration) return;
    var data = state.data, movie = data.card;
    // Until Lampa has moved the video to the stored position it reports the start: keep the stored one.
    if (!atStart && !state.external && data.timeline && data.timeline.continued === false && !again()) return;
    var measured = atStart ? launchPoint(state) : held || measure(state) || launchPoint(state);
    if (!movie || !movie.id || !data.timeline || !measured) return;
    // Ids from other catalogues (Kinopoisk, anime plugins) are not TMDB ids.
    if (['tmdb', 'cub'].indexOf(String(movie.source || 'tmdb')) < 0) return;
    var hash = data.homelab_torrent_hash || data.torrent_hash, index = data.homelab_file_index;
    if (index == null && data.torrent_hash) { try { index = Number(new URL(data.url, window.location.href).searchParams.get('index')); } catch (_) {} }
    var online = data.homelab_online;
    if (online && (!window.HomelabOnlineResume || !window.HomelabOnlineResume.valid(online))) return;
    if (!online && (!/^[a-f0-9]{40}$/i.test(hash || '') || !Number.isInteger(index))) return;
    var tv = !!(movie.name || movie.original_name);
    if (tv && !(data.episode > 0)) return;
    var next = {card: (tv ? 'tv_' : 'movie_') + movie.id, title: plain(movie.name || movie.title), poster: movie.poster_path, backdrop: movie.backdrop_path,
      kind: online ? 'online' : 'torrent', online: online ? Object.assign({provider: online.provider, voice: online.voice, season_index: online.season_index}, typeof online.text === 'string' ? {text: online.text.slice(0, 200)} : {}, online.match ? {match: matchOf(online.match)} : {}) : null,
      torrent: online ? null : hash.toLowerCase(), index: online ? 0 : index, original: String(movie.original_title || movie.original_name || ''), date: movie.first_air_date || movie.release_date || null, timeline: String(data.timeline.hash), season: data.season || 0, episode: data.episode || 0,
      position: Math.max(0, measured.position), duration: measured.duration,
      tracks: L.HomelabGstAudio && L.HomelabGstAudio.preferences ? L.HomelabGstAudio.preferences(data) : data.homelab_track_preferences || {}};
    // A cold hand start can learn the initial predecessor only before
    // measuring anything. Resumes and retries always keep the selected one.
    if (state.cold) {
      state.cold = false; starts.get(data).cold = false;
      if (loadedOnce && !readError) state.cursor = starts.get(data).cursor = cursorFor(next.card);
    }
    if (!atStart) state.measured = true;
    var stamp = JSON.stringify(next);
    if (stamp !== state.stamp) {
      // An episode started by hand is the one being watched, even an earlier one than the record
      // (a playlist that went on overnight): stamp it past every record and native row of the card.
      var base = state.launch && !state.last ? stampFor(next.card) : Date.now();
      state.stamp = stamp; state.last = Object.assign(next, {observed: Math.max(base, state.last ? state.last.observed + 1 : 0)});
    }
    if (force || Date.now() - state.saved >= 15000) queue(state);
  }
  function detachRestore() {
    if (!restore) return;
    restore.video.removeEventListener('loadedmetadata', restore.apply); restore.video.removeEventListener('canplay', restore.apply); restore = null;
  }
  function consumeResume(data) {
    (data.homelab_resume_group ? data.homelab_resume_group.copies : [data]).forEach(function (work) {
      delete work.homelab_resume_at;
      delete work.homelab_resume_from_duration;
      delete work.homelab_resume_group;
    });
  }
  function bindResume(state) {
    detachRestore();
    if (!state || state.applied || state.data.homelab_resume_at == null) return;
    var video = L.PlayerVideo.video();
    function apply() {
      if (playing !== state || state.applied || context() !== state.scope || L.PlayerVideo.video() !== video || !(video.duration > 0)) return;
      var requested = state.data.homelab_resume_at, oldDuration = state.data.homelab_resume_from_duration;
      if (oldDuration > 0 && requested >= video.duration - 5) {
        requested = 0; L.Noty.show('Эта версия короче сохранённой позиции. Воспроизведение начнётся сначала');
      } else if (oldDuration > 0 && Math.abs(oldDuration - video.duration) > Math.max(30, oldDuration * .03)) {
        L.Noty.show('Длительность версии отличается. Проверьте позицию воспроизведения');
      }
      var at = Math.max(0, Math.min(requested, video.duration - .1));
      if (window.HomelabPlayerCare) at = window.HomelabPlayerCare.resume(state.data, at);
      try {
        video.currentTime = at; state.applied = true;
        Object.assign(state.data.timeline, {continued: true, waiting_for_user: false, time: at, duration: video.duration, percent: at / video.duration * 100});
        consumeResume(state.data);
        detachRestore();
      } catch (_) {}
    }
    restore = {video: video, apply: apply}; video.addEventListener('loadedmetadata', apply); video.addEventListener('canplay', apply); apply();
  }
  // A resumed start zeroes the episode's shared timeline so Lampa does not seek on its own (bindResume does).
  // When the player fails or closes before that seek, the zero would stay on the episode list and send the
  // next start from the beginning: put the requested position back and redraw it.
  function unresume(state) {
    var data = state && state.data, road = data && data.timeline;
    if (!road || state.applied || state.external || data.homelab_resume_at == null) return;
    // The position was measured against the resumed version's duration; the episode's road may hold another version's.
    var at = data.homelab_resume_at, duration = data.homelab_resume_from_duration > 0 ? data.homelab_resume_from_duration : road.duration;
    // Done with this start either way: a later playlist step back to it is an ordinary native continue.
    consumeResume(data);
    if (!(at > 0) || (road.time || 0) > 0) return;
    road.time = at; road.percent = duration > 0 ? Math.min(99, at / duration * 100) : 0;
    if (!(road.duration > 0) && duration > 0) road.duration = duration;
    if (typeof L.Timeline.update === 'function') { try { L.Timeline.update(road); } catch (_) {} }
  }
  // External players (Android, webOS, Apple TV) read the start position from
  // the timeline before 'external'; the inner player gets it from bindResume.
  L.Player.listener.follow('create', function (event) {
    var data = event && event.data;
    var start = rememberStart(data);
    if (!start || start.generation !== generation) return;
    // A list that stays open launches the same work again by hand. That is a
    // new action: follow the current record, not the one from its first launch.
    // A start still waiting for the first read already adopts what that read brings.
    if (!data.continue_play && data.homelab_resume_at == null && start.played && !start.cold)
      rememberStart(data, {generation: generation, card: start.card, cursor: cursorFor(start.card)});
    if (data.homelab_resume_at == null || !data.timeline) return;
    // A timeline edit in the torrent file menu takes precedence over the
    // pending seek. Both file references share the native timeline.
    var group = data.homelab_resume_group, initial = group && group.initial;
    if (initial) {
      group.initial = null;
      if (Object.keys(initial).some(function (key) { return initial[key] !== data.timeline[key]; })) return consumeResume(data);
    }
    data.homelab_external_start = true;
    var duration = data.homelab_resume_from_duration || data.timeline.duration;
    data.timeline.time = data.homelab_resume_at;
    if (duration > 0) data.timeline.percent = Math.min(100, data.homelab_resume_at / duration * 100);
  });
  L.Player.listener.follow('start', function (data) {
    rememberStart(data);
    if (!data || !data.homelab_external_start || !data.timeline) return;
    delete data.homelab_external_start; data.timeline.time = 0; data.timeline.percent = 0;
  });
  L.Player.listener.follow('external', function (data) {
    var state = playback(data);
    if (!state) return;
    if (resumeIntent) { clearTimeout(resumeIntent.timer); resumeIntent = null; }
    ready();
    if (playing) { clearTimeout(playing.pause); queue(playing); playing = null; }
    delete data.homelab_external_start;
    if (data.homelab_resume_group) consumeResume(data);
    external = state; external.external = true; external.at = Date.now();
    snapshot(external, true);
  });
  // Returning from an external player updates the native timeline.
  if (L.Timeline.listener && typeof L.Timeline.listener.follow === 'function') L.Timeline.listener.follow('update', function (event) {
    var state = external, road = event && event.data && event.data.road, timeline = state && state.data.timeline;
    if (!state || !road || !timeline || Date.now() - state.at > DAY || String(event.data.hash) !== String(timeline.hash)) return;
    timeline.time = road.time; timeline.duration = road.duration; timeline.percent = road.percent;
    snapshot(state, true);
  });
  L.Player.listener.follow('ready', function (data) {
    var state = playback(data);
    if (!state) return;
    if (resumeIntent) { clearTimeout(resumeIntent.timer); resumeIntent = null; }
    ready();
    external = null;
    if (playing) { if (playing.data !== data) unresume(playing); queue(playing); }
    // Playlist steps (the next episode, also automatic ones) carry continue_play; a start by hand does not.
    previousEpisode = null; playing = state; playing.launch = !!data && !data.continue_play && data.homelab_resume_at == null;
    bindResume(playing);
    if (playing.launch) snapshot(playing, true, true);
  });
  L.PlayerVideo.listener.follow('loadeddata', function () { bindResume(playing); });
  L.PlayerVideo.listener.follow('timeupdate', function () { if (playing) snapshot(playing, false); });
  L.PlayerVideo.listener.follow('pause', function () {
    var state = playing; if (!state) return;
    clearTimeout(state.pause); state.pause = setTimeout(function () { snapshot(state, true); }, 500);
  });
  L.Player.listener.follow('destroy', function () {
    if (playing) {
      clearTimeout(playing.pause); unresume(playing); queue(playing);
      previousEpisode = {generation: generation, card: playing.card, cursor: playing.cursor};
    }
    playing = null; detachRestore(); publish();
  });
  function checkpointPlayback() {
    var state = playing;
    // During a playlist switch the video may still belong to the previous
    // episode. Only refresh a measurement already made by this player.
    if (!state || !state.measured) return;
    snapshot(state, true);
    if (playing === state) queue(state);
  }
  if (window.addEventListener) {
    window.addEventListener('online', resumeWrites);
    window.addEventListener('pagehide', checkpointPlayback);
  }
  if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', function () {
    if (document.hidden) checkpointPlayback();
  });
  sync.subscribe(function () {
    context();
    // TimeCode and the resume ledger can finish in either order. The
    // network cooldown must never suppress a local change.
    if (history() !== publishedIndex) {
      publish();
      if (!L.Player.opened()) enrich(true);
      persist();
    }
    if (!L.Player.opened()) load();
  });
