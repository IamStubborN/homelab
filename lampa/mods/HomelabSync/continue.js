// Built by tools/build.cjs from src/homelab-sync/continue: edit the sources there and rebuild.
(function install() {
  'use strict';
  // Public methods exist before native storage, favorites and menu are initialized.
  // Some clients inject both the saved and the configured plugin before app ready.
  function whenReady(key, install) {
    var listener = window.Lampa && window.Lampa.Listener;
    if (!listener || typeof listener.follow !== 'function') return;
    var waiting = window.homelabWaiting || (window.homelabWaiting = {});
    if (waiting[key] === listener) return;
    waiting[key] = listener;
    listener.follow('app', function (event) {
      if (event.type !== 'ready' || waiting[key] !== listener) return;
      delete waiting[key];
      install();
    });
  }
  if (!window.appready) return whenReady('resume', install);
  var L = window.Lampa, sync = window.HomelabSync;
  if (!L || !sync || !sync.url || window.homelabContinue) return;
  if (!L.Player || !L.Player.listener || !L.PlayerVideo || !L.PlayerVideo.listener || !L.Timeline || !L.Controller || !L.Api || !L.Utils || !L.Router || !L.Noty) return;
  if (![window.fetch, window.AbortController, L.ContentRows && L.ContentRows.add,
    L.Torserver && L.Torserver.files, L.Torserver && L.Torserver.stream,
    L.Torserver && L.Torserver.parse, L.Torserver && L.Torserver.clearFileName,
    L.Timeline.view, L.Timeline.link, L.Player.play, L.Player.playlist,
    L.PlayerVideo.video, L.Player.listener.follow, L.PlayerVideo.listener.follow,
    L.Scroll, L.Subscribe, L.Maker && L.Maker.make, L.Layer && L.Layer.visible, L.Controller.own, L.Controller.collectionSet, L.Controller.collectionFocus,
    L.Controller.add, L.Controller.toggle, L.Controller.enabled, L.Api.img, L.Router.call, L.Noty.show,
    L.Utils.secondsToTime, L.Player.opened, window.$,
    sync.scope, sync.pull, sync.rows, sync.extra, sync.subscribe].every(function (fn) { return typeof fn === 'function'; })) return;
  var items = [], scope = '', reading = null, readAt = -Infinity, listeners = [], playing = null, pending = {}, sending = null, restore = null, metadata = {}, resolving = {}, rechecked = {}, metadataQueue = [], metadataRunning = 0, resumeIntent = null, writeTimer = null, writeError = false, readError = false, external = null, loadedOnce = false;
  // Only confirmed versions enter the persistent cache. Optimistic updates
  // live in a separate local journal, with routes kept in memory only.
  var confirmed = Object.create(null), generation = 0;
  var CACHE = 'homelab_continue_cache', EPISODES = 'homelab_continue_episodes', DAY = 86400000, NEWER = 120000;
  // Titles, posters and season sizes from the last session, so the row
  // starts in its final look instead of repainting each tile as TMDB answers.
  var remembered = {}, lastKey = 0;
  // While a launch is being prepared Lampa's own loading layer holds the remote:
  // Back and arrows cancel, OK does nothing. Without it (an older Lampa) a notice
  // says the same and any key but OK, or a tap outside the row, cancels.
  var waiting = null;
  function interrupted(event) {
    var intent = resumeIntent, target = event && event.target;
    if (!intent || intent.launched || waiting && waiting.layer || Date.now() - intent.created < 500) return;
    if (event && [13, 29443, 117, 65385].indexOf(event.code) >= 0) return;
    if (target && target.closest && target.closest('.homelab-resume-card')) return;
    abandon();
  }
  if (L.Keypad && L.Keypad.listener && typeof L.Keypad.listener.follow === 'function') L.Keypad.listener.follow('keydown', function (event) { lastKey = Date.now(); interrupted(event); });
  if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') ['mousedown', 'touchstart'].forEach(function (name) { document.addEventListener(name, interrupted, true); });
  function wait(item) {
    ready();
    var text = 'Открываем ' + (item.title ? '«' + plain(item.title).slice(0, 60) + '»' : '…');
    waiting = {layer: !!(L.Loading && L.Loading.start && L.Loading.stop)};
    if (waiting.layer) L.Loading.start(abandon, text);
    else waiting.timer = setTimeout(function () { L.Noty.show(text); }, 500);
  }
  function ready() {
    var state = waiting;
    if (!state) return;
    waiting = null; clearTimeout(state.timer);
    if (!state.layer) return;
    // Stopping hands control back to the row. Keep whatever has taken it since.
    var name = L.Controller.enabled().name;
    L.Loading.stop();
    if (name !== 'loading') L.Controller.toggle(name);
  }
  function abandon() { cancelResume(); L.Noty.show('Запуск отменён'); }
  function launchKey(item) { return item.card + ':' + item.season + ':' + item.episode; }
  function intentNew(item, owner) {
    resumeIntent = {created: Date.now(), key: launchKey(item), owner: owner};
    wait(item);
    return resumeIntent;
  }
  function cancelResume() { if (window.HomelabOnlineResume) window.HomelabOnlineResume.cancel(); if (resumeIntent) clearTimeout(resumeIntent.timer); resumeIntent = null; ready(); }
  function plain(value) { return String(value || '').replace(/[<>"'`]/g, ''); }
  function context() {
    var key = sync.scope();
    if (scope !== key) {
      if (playing) {
        clearTimeout(playing.pause); detachRestore();
        queue(playing); playing = null;
      }
      scope = key; generation++;
      var saved = profileCache().find(function (entry) { return entry.scope === cacheOwner(key); }) || {};
      if (!confirmed[key]) confirmed[key] = Array.isArray(saved.items) ? saved.items.map(normal).filter(accepted) : [];
      offlineNative = Array.isArray(saved.native) ? saved.native.filter(accepted).map(compact) : [];
      offlineOverrides = cachedOverrides(saved.overrides);
      projection = saved.projection || {};
      Object.keys(metadataTimers).forEach(function (card) { clearTimeout(metadataTimers[card]); });
      metadataTimers = {}; metadataDirty = false; cacheStamp = null;
      restoreWrites(key);
      showProgress();
      remembered = cachedMetadata(saved); metadata = {}; resolving = {}; rechecked = {}; metadataQueue = []; metadataRunning = 0; readAt = -Infinity; writeError = false; readError = false; loadedOnce = false; external = null;
      if (reading) reading.abort.abort(); reading = null;
      cancelResume();
      publish();
    }
    return key;
  }
  var publishedIndex;
  function publish() {
    publishedIndex = history();
    listeners.slice().forEach(function (fn) { fn(); });
  }
  // The last server list is kept per scope so the main row renders at once.
  function cachedMetadata(value) {
    var result = {};
    if (!value.metadata || typeof value.metadata !== 'object') return result;
    Object.keys(value.metadata).forEach(function (card) {
      var entry = value.metadata[card], clean = {};
      if (!/^(tv|movie)_\d+$/.test(card) || !entry || typeof entry !== 'object') return;
      if (typeof entry.title === 'string') clean.title = plain(entry.title).slice(0, 200);
      ['poster', 'backdrop'].forEach(function (name) { if (typeof entry[name] === 'string' && /^\/[\w.-]+$/.test(entry[name])) clean[name] = entry[name]; });
      if (entry.seasons && typeof entry.seasons === 'object') {
        clean.seasons = {};
        Object.keys(entry.seasons).forEach(function (n) { if (/^\d{1,4}$/.test(n) && Number.isInteger(entry.seasons[n])) clean.seasons[n] = entry.seasons[n]; });
      }
      if (entry.split === true) clean.split = true;
      ['aired', 'nextAired'].forEach(function (name) {
        var aired = entry[name];
        if (aired && Number.isInteger(aired.season) && Number.isInteger(aired.episode) && /^\d{4}-\d{2}-\d{2}$/.test(aired.date || '')) clean[name] = {season: aired.season, episode: aired.episode, date: aired.date};
      });
      result[card] = clean;
    });
    return result;
  }
  var cacheStamp;
  function persist() {
    metadataDirty = false;
    var shown = (confirmed[scope] || []).slice(0, 50), kept = {};
    // Cards that only exist in Lampa's own history need their titles kept too.
    var native = [], plans = {}, captured = {}, visible = {};
    list().forEach(function (item) { visible[item.card] = true; });
    shown.forEach(function (item) { captured[item.card] = true; });
    var cards = merged().filter(candidate).sort(function (a, b) {
      return (visible[b.card] ? 1 : 0) - (visible[a.card] ? 1 : 0) || b.observed - a.observed;
    }).slice(0, 50);
    cards.forEach(function (item) {
      var value = metadata[item.card] || remembered[item.card];
      if (value) kept[item.card] = value;
      if (!captured[item.card] && !pending[writeKey(scope, item.card)]) native.push(compact(item));
      if (projection[item.card]) plans[item.card] = projection[item.card];
    });
    // Cache the winning TimeCode observations independently of the ledger.
    // Replaying them through the same merge rules also handles a newer save
    // arriving before the next TimeCode pull. Never persist optimistic edits.
    var snapshot = mergeCache;
    if (Object.keys(pending).some(function (id) { return pending[id].scope === scope; }))
      snapshot = combine(history(), shown);
    var overrides = snapshot.overrides.map(function (row) {
      var extra = snapshot.index.details.get(row);
      return {card: extra.card, season: extra.season, episode: extra.episode, hash: row.hash,
        watched_at: row.watched_at, position: row.position, duration: row.duration, deleted: !!row.deleted};
    });
    var saved = {scope: cacheOwner(scope), items: shown, metadata: kept, native: native, overrides: overrides, projection: plans};
    var stamp = JSON.stringify(saved);
    if (stamp === cacheStamp) return;
    saved.others = profileCache().filter(function (entry) { return entry.scope !== saved.scope; }).slice(0, 4);
    try { L.Storage.set(CACHE, saved, true); cacheStamp = stamp; } catch (_) {}
  }
  // Lampac omits default values such as a zero position.
  function normal(item) { return item && !item.deleted && item.position === undefined ? Object.assign({}, item, {position: 0}) : item; }
  function accepted(item) {
    if (!item || !/^(tv|movie)_\d+$/.test(item.card)) return false;
    return item.deleted === true ? Number.isFinite(item.observed) : Number.isFinite(item.position) && Number.isFinite(item.duration);
  }
  function load(done) {
    done = done || function () {};
    var key = context(), url = sync.url('/homelab-sync/resume');
    if (!url) return done();
    if (reading) { reading.callbacks.push(done); return; }
    if (Date.now() - readAt < 15000) return done();
    var job = reading = {changed: {}, abort: new AbortController(), callbacks: [done]}, timer = setTimeout(function () { job.abort.abort(); }, 10000);
    readAt = Date.now();
    readRows(job, url).then(function (data) {
      if (context() !== key || reading !== job) return;
      if (data.version !== 1 || !Array.isArray(data.items)) throw new Error('contract');
      var result = data.items.map(normal).filter(accepted).map(function (item) {
        // Lampac omits default-valued season=0 from captured Specials records.
        return item.card.indexOf('tv_') === 0 && item.season === undefined && !item.deleted && (item.kind === 'online' || item.kind === 'torrent') ? Object.assign({}, item, {season: 0}) : item;
      });
      // A read may have reached the server either before or after a concurrent
      // save. Compare only server-confirmed stamps, monotone per versioned card.
      result.forEach(function (item) {
        if (item.revision && item.observed > job.changed[item.card]) delete job.changed[item.card];
      });
      confirmed[key] = confirmed[key].filter(function (item) { return job.changed[item.card]; })
        .concat(result.filter(function (item) { return !job.changed[item.card]; })).slice(0, 50);
      showProgress();
      project(job, data, result);
      readError = false; loadedOnce = true;
      job.received = true; publish();
    }).catch(function () { if (context() === key && reading === job) { readError = true; loadedOnce = true; publish(); } }).then(function () {
      clearTimeout(timer);
      if (reading !== job) return;
      reading = null;
      enrich(job.received);
      if (job.received && context() === key) persist();
      job.callbacks.splice(0).forEach(function (callback) { callback(); });
    });
  }
  function later(next, old) {
    if (!Number.isInteger(next.season) || !(next.episode > 0)) return false;
    // Specials have no position in the regular order; recency decides.
    if (next.season === 0 || !Number.isInteger(old.season) || old.season === 0) return true;
    return next.season > old.season || next.season === old.season && next.episode > old.episode;
  }
  // TimeCode returns a shallow copy. Rows are replaced on changes, so reuse
  // the index for the two lines, overlay and every metadata callback.
  var historyIndex, mergeCache;
  function history() {
    var rows = sync.rows();
    if (offlineNative.length || offlineOverrides.length) {
      if (rows.length || sync.loaded && sync.loaded()) {
        offlineNative = []; offlineOverrides = []; historyIndex = null;
      } else rows = offlineOverrides;
    }
    if (historyIndex && historyIndex.owner === generation && rows.length === historyIndex.rows.length &&
        rows.every(function (row, i) { return row === historyIndex.rows[i]; })) return historyIndex;
    var episodes = {}, details = new WeakMap();
    rows.forEach(function (row) {
      var extra = sync.extra(row);
      details.set(row, extra);
      if (row.deleted || !/^tv_\d+$/.test(extra.card) || !Number.isInteger(extra.season) || !(extra.episode > 0)) return;
      var name = extra.card + ':' + extra.season, states = episodes[name] || (episodes[name] = {}), old = states[extra.episode];
      if (!old || old.at < row.watched_at) states[extra.episode] = {at: row.watched_at, percent: row.duration > 0 ? row.position / row.duration * 100 : +row.percent || 0};
    });
    return historyIndex = {rows: rows, owner: generation, details: details, episodes: episodes};
  }
  function merged() {
    context();
    var index = history();
    if (mergeCache && mergeCache.index === index && mergeCache.items === items) return mergeCache.values;
    mergeCache = combine(index, items);
    return mergeCache.values;
  }
  function combine(index, records) {
    var byCard = {}, captured = {}, natives = {}, overrides = [];
    records.forEach(function (item) { byCard[item.card] = Object.assign({}, item); captured[item.card] = true; });
    offlineNative.forEach(function (item) { if (!captured[item.card]) byCard[item.card] = item; });
    index.rows.forEach(function (row) {
      var extra = index.details.get(row), key = extra.card;
      if (!/^(tv|movie)_\d+$/.test(key || '')) return;
      var old = byCard[key];
      // Native TimeCode stamps even a stale paused player's close as new. For
      // the captured episode (or movie) a newer native row only moves the
      // position forward, when it is watched or clearly further, and keeps
      // the source. Another episode replaces the record (without its source)
      // only when it is a later episode, or any episode once a special is
      // involved, viewed at least a minute and stamped more than two minutes
      // after the capture: the native player saves every two minutes, so
      // an active viewing keeps stamping while an old close does not. A
      // dismissed card returns on any newer viewing.
      if (captured[key]) {
        if (old.deleted) {
          if (!row.deleted && row.watched_at > old.observed && row.position > 1 && (!natives[key] || natives[key].watched_at < row.watched_at)) natives[key] = row;
          return;
        }
        if (row.deleted && String(row.hash) === old.timeline && row.watched_at > old.observed) { old.deleted = true; overrides.push(row); return; }
        if (row.deleted || !(row.watched_at > old.observed) || !(row.position > 1) || natives[key] && natives[key].watched_at >= row.watched_at) return;
        var same = key.indexOf('movie_') === 0 || extra.season === old.season && extra.episode === old.episode;
        // Another cut of the same episode has its own positions.
        if (same && old.timeline != null && String(row.hash) !== old.timeline) return;
        if (same ? watched(row) || row.position > old.position + 30 :
          key.indexOf('tv_') === 0 && row.watched_at > old.observed + NEWER && row.position >= 60 && later(extra, old)) natives[key] = row;
        return;
      }
      if (old && old.observed >= row.watched_at) return;
      var same = old && row.hash != null && String(row.hash) === old.timeline && (key.indexOf('movie_') === 0 || old.season === extra.season && old.episode === extra.episode);
      byCard[key] = Object.assign({}, old ? {title: old.title, poster: old.poster, backdrop: old.backdrop} : {}, same ? old : {}, {card: key, season: Number.isInteger(extra.season) && extra.season >= 0 ? extra.season : undefined, episode: extra.episode || 0,
        position: row.position, duration: row.duration, observed: row.watched_at, deleted: row.deleted});
    });
    Object.keys(natives).forEach(function (key) {
      var row = natives[key], extra = index.details.get(row), old = byCard[key];
      overrides.push(row);
      if (!old.deleted && (key.indexOf('movie_') === 0 || extra.season === old.season && extra.episode === old.episode)) {
        byCard[key] = Object.assign(old, {position: row.position, duration: row.duration, observed: row.watched_at});
        return;
      }
      byCard[key] = {card: key, revision: old.revision, title: old.title, poster: old.poster, backdrop: old.backdrop, original: old.original, date: old.date,
        season: Number.isInteger(extra.season) && extra.season >= 0 ? extra.season : undefined, episode: extra.episode || 0,
        timeline: row.hash != null ? String(row.hash) : undefined, position: row.position, duration: row.duration, observed: row.watched_at};
    });
    var values = Object.keys(byCard).map(function (key) {
      var value = Object.assign({}, byCard[key], remembered[key] || {}, metadata[key] || {});
      // A viewing beyond the first part of a split season follows a source that does not split it.
      if (value.split && value.season === 1 && value.seasons && value.episode > value.seasons[1])
        ['split', 'seasons', 'aired', 'nextAired'].forEach(function (name) { delete value[name]; });
      return value;
    });
    return {index: index, items: records, values: values, overrides: overrides};
  }
  // Row hints are separate from save cursors. A versioned item, a newer
  // TimeCode observation or a new schedule invalidates just its own tile.
  var useHome = window.homelabSyncConfig && window.homelabSyncConfig.homeRows === 1;
  var projection = {}, offlineNative = [], offlineOverrides = [];
  function cachedOverrides(value) {
    if (!Array.isArray(value)) return [];
    return value.slice(0, 100).filter(function (row) {
      return row && /^(tv|movie)_\d+$/.test(row.card) && Number.isFinite(row.watched_at) &&
        (row.deleted || Number.isFinite(row.position) && Number.isFinite(row.duration));
    }).map(function (row) {
      return {hash: row.hash, watched_at: row.watched_at, position: row.position, duration: row.duration,
        deleted: !!row.deleted, extra: JSON.stringify({card: row.card, season: row.season, episode: row.episode})};
    });
  }
  function fingerprint(item) {
    return JSON.stringify([item.revision, item.observed, item.position, item.duration,
      item.season, item.episode, item.seasons, item.aired, item.nextAired]);
  }
  function homeQuery() {
    var native = [], schedules = {}, count = 0, captured = {};
    items.forEach(function (item) { captured[item.card] = true; });
    merged().filter(candidate).sort(function (a, b) { return b.observed - a.observed; }).forEach(function (item) {
      if (!captured[item.card] && native.length < 300) native.push(compact(item));
      if (hasEpisode(item) && watched(item) && (item.seasons || item.aired) && count < 300) {
        schedules[item.card] = {seasons: item.seasons, aired: item.aired, nextAired: item.nextAired};
        count++;
      }
    });
    return {native: native, schedules: schedules};
  }
  function candidate(item) {
    return !item.deleted && item.duration > 0 && (watched(item) ? hasEpisode(item) : item.position > 1);
  }
  function compact(item) {
    return {card: item.card, position: item.position, duration: item.duration, observed: item.observed,
      season: item.season, episode: item.episode};
  }
  function readRows(job, url) {
    var options = {signal: job.abort.signal, cache: 'no-store'};
    function legacy() {
      return fetch(url, options).then(function (r) { if (!r.ok) throw new Error('resume'); return r.json(); });
    }
    if (!useHome) return legacy();
    job.query = homeQuery();
    return fetch(sync.url('/homelab-sync/home'), Object.assign({}, options, {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(job.query)
    })).then(function (r) {
      job.responded = true;
      if (r.status === 404 || r.status === 405) useHome = false;
      if (!r.ok) throw new Error('home');
      return r.json();
    }).then(function (data) {
      if (!data || data.version !== 1 || !Array.isArray(data.items) ||
          !Array.isArray(data.watching) || !Array.isArray(data.fresh)) throw new Error('home contract');
      return data;
    }).catch(function (error) {
      if (!job.responded || reading !== job || job.abort.signal.aborted) throw error;
      job.query = null;
      return legacy();
    });
  }
  function project(job, data, result) {
    projection = {};
    if (!job.query) return;
    var plan = {};
    // The full ledger contains hidden and finished cards as well. Keep
    // them available for local changes even when outside the top twenty.
    ['watching', 'fresh'].forEach(function (line) {
      data[line].forEach(function (tile) {
        if (!tile || !/^(tv|movie)_\d+$/.test(tile.card)) return;
        var next = tile.next;
        if (next && (!Number.isInteger(next.episode) || next.episode < 1 ||
            next.season !== undefined && !Number.isInteger(next.season))) return;
        plan[tile.card] = {fresh: line === 'fresh', next: next && {season: next.season || 0, episode: next.episode}};
      });
    });
    job.query.native.concat(result).forEach(function (item) {
      if (job.changed[item.card]) return;
      var tile = plan[item.card];
      if (!tile && (!watched(item) || !job.query.schedules[item.card] || data.watching.length + data.fresh.length >= 20)) return;
      projection[item.card] = {stamp: fingerprint(Object.assign({}, item, job.query.schedules[item.card])), tile: tile};
    });
  }
  // A raw scope can contain the Lampac query. Older versions used it
  // verbatim. Read that cache once and migrate it on the next write.
  function cacheOwner(key) {
    if (!key || !L.Utils.hash || key.indexOf('=') < 0) return key;
    return 'p-' + L.Utils.hash(key) + '-' + L.Utils.hash(key.split('').reverse().join(''));
  }
  function profileCache() {
    var value;
    try { value = L.Storage.get(CACHE, null); } catch (_) {}
    if (!value || !value.scope) return [];
    var others = Array.isArray(value.others) ? value.others : [];
    return [value].concat(others).filter(function (entry) { return entry && typeof entry.scope === 'string'; })
      .map(function (entry) { return Object.assign({}, entry, {scope: cacheOwner(entry.scope), others: undefined}); });
  }
  // Device-local display preferences. Keep actual history and the synced resume
  // cursor intact so an accidental correction is reversible without a write.
  var seriesKey = 'homelab_continue_series', seriesOwner, seriesGeneration, seriesPrefs, wakeTimer, seriesRevision = 0;
  function preferences() {
    // merged() or the menu owner guard has already updated the scope.
    if (seriesGeneration === generation && seriesPrefs) return seriesPrefs;
    var owner = cacheOwner(scope);
    seriesGeneration = generation;
    clearTimeout(wakeTimer);
    seriesOwner = owner;
    seriesPrefs = {};
    var saved;
    try { saved = L.Storage.get(seriesKey, []); } catch (_) {}
    if (Array.isArray(saved)) saved.forEach(function (entry) {
      if (entry && entry.owner === owner && /^tv_\d+$/.test(entry.card) && entry.value) seriesPrefs[entry.card] = entry.value;
    });
    scheduleWake();
    return seriesPrefs;
  }
  function scheduleWake() {
    clearTimeout(wakeTimer);
    var now = Date.now(), soon;
    Object.keys(seriesPrefs).forEach(function (id) {
      var end = seriesPrefs[id].until;
      if (end > now && (!soon || end < soon)) soon = end;
    });
    if (soon) wakeTimer = setTimeout(function () { scheduleWake(); publish(); }, Math.min(soon - now, 2147483647));
  }
  function setPreference(id, value) {
    var prefs = preferences();
    seriesRevision++;
    if (value) prefs[id] = value; else delete prefs[id];
    scheduleWake();
    try {
      var records = L.Storage.get(seriesKey, []);
      if (!Array.isArray(records)) records = [];
      records = records.filter(function (row) { return row && (row.owner !== seriesOwner || row.card !== id); });
      if (value && seriesOwner && seriesOwner.indexOf('=') < 0) records.push({owner: seriesOwner, card: id, value: value});
      L.Storage.set(seriesKey, records.slice(-200), true);
    } catch (_) { L.Noty.show('Настройка сохранена только до перезапуска'); }
    publish();
  }
  function seriesPreference(item) {
    if (!item || item.deleted || !hasEpisode(item)) return;
    var pref = preferences()[item.card];
    if (!pref || pref.observed !== item.observed) return;
    if (pref.replay) return pref;
    if (!(pref.until > Date.now())) return;
    // A wait saved before the season was split has the numbers of TMDB: only its term counts.
    var unsplit = item.split && pref.aired && pref.aired.season === 1 && pref.aired.episode > item.seasons[1];
    if (pref.aired && !unsplit && item.aired && item.aired.season > 0 && later(item.aired, pref.aired)) return;
    return pref;
  }
  function replayEntry(item, episode) {
    // The picker refreshes this entry whenever the screen regains focus.
    // Zero defers to native TimeCode, so explicitly request the first tenth
    // of a second and never reuse another episode’s source or timeline.
    return {card: item.card, title: item.title, poster: item.poster, backdrop: item.backdrop, original: item.original, date: item.date,
      revision: item.revision, observed: item.observed, season: episode.season, episode: episode.episode, position: .1, duration: 0, replay: true};
  }
  function recentEpisodes(item) {
    var entries = {}, index = history();
    function add(row, extra, at) {
      if (row.deleted || !(row.position > 1) || extra.card !== item.card || !hasEpisode(extra) || !Number.isFinite(at)) return;
      var key = extra.season + ':' + extra.episode;
      if (!entries[key] || entries[key].at < at) entries[key] = {season: extra.season, episode: extra.episode, at: at, position: row.position};
    }
    index.rows.forEach(function (row) { add(row, index.details.get(row), row.watched_at); });
    add(item, item, item.observed);
    return Object.keys(entries).map(function (key) { return entries[key]; }).sort(function (a,b) { return b.at - a.at; }).slice(0, 30);
  }
  function hiddenSeries() {
    return merged().filter(function (entry) {
      var pref = seriesPreference(entry);
      return pref && !pref.replay;
    });
  }
  function seriesMenu(item, sleep, alive, onApply) {
    var owner = context(), previous = L.Controller.enabled().name;
    function current() { return merged().find(function (entry) { return entry.card === item.card; }); }
    var base = current(), stamp = base && fingerprint(base), revision = seriesRevision, epoch = generation;
    if (!base || base.observed !== item.observed) return;
    function back() { L.Controller.toggle(previous); }
    function valid() { var now = current(); return alive() && context() === owner && generation === epoch && revision === seriesRevision && now && fingerprint(now) === stamp; }
    function apply(value) {
      if (!valid()) return;
      onApply(value);
      setPreference(item.card, Object.assign({observed: base.observed}, value));
      if (value.aired) enrich(false);
    }
    var options = [{title: 'На неделю', days: 7}, {title: 'На 30 дней', days: 30}];
    if (base.season > 0) options.push({title: 'До выхода новой серии', subtitle: 'По расписанию TMDB, максимум 30 дней', next: true});
    if (sleep) options = recentEpisodes(base).map(function (row) {
      return {title: episodeLabel(row.season, row.episode), subtitle: 'Смотрели до ' + L.Utils.secondsToTime(row.position),
        replay: {season: row.season, episode: row.episode}};
    });
    if (!options.length) return L.Noty.show('Нет истории серий');
    L.Select.show({title: sleep ? 'С какой серии начать заново?' : 'Отложить на этом устройстве', items: options,
      onBack: back, onSelect: function (choice) {
        back();
        if (!choice || !valid()) return;
        if (choice.next) {
          var tmdb = L.Api.sources && L.Api.sources.tmdb;
          var settled = false, timer = setTimeout(finish, 10000);
          function finish(data) {
            if (settled) return;
            settled = true; clearTimeout(timer);
            if (!valid()) return;
            var ep = data && data.last_episode_to_air;
            if (!ep || !Number.isInteger(ep.season_number) || !(ep.season_number > 0) || !Number.isInteger(ep.episode_number) || !(ep.episode_number > 0))
              return L.Noty.show('Расписание недоступно. Выберите срок вручную');
            apply({until: Date.now() + 30 * DAY, aired: {season: ep.season_number, episode: ep.episode_number}});
          }
          try { tmdb.get(item.card.replace('_','/'), {}, function (data) { splitCard(data, base, function (value, failed) { finish(failed ? null : value); }); }, function () { finish(); }); } catch (_) { finish(); }
          return;
        }
        if (!sleep) return apply({until: Date.now() + choice.days * DAY});
        L.Select.show({title: 'Вернуться к ' + choice.title + '?', onBack: back, items: [
          {title: 'Отмена'}, {title: 'Начать серию сначала', subtitle: 'История сохранится. Отменить можно в меню карточки', confirm: true}
        ], onSelect: function (answer) {
          back();
          if (answer && answer.confirm) apply({replay: choice.replay});
        }});
      }});
  }
  function recoverSeries(id) {
    var base = merged().find(function (entry) { return entry.card === id && candidate(entry) && hasEpisode(entry); });
    if (!base) return L.Noty.show('Нет истории серий');
    var active = L.Activity && L.Activity.active && L.Activity.active();
    seriesMenu(base, true, function () { return !active || L.Activity.active() === active; }, function () {
      L.Noty.show('Серия возвращена в «Продолжить просмотр»');
    });
  }
  // ── Labels and the row list: next episode, progress text, metadata ──
  // Lampa marks an episode watched at 90%; Continue then offers the next one.
  function nextEpisode(item, seasons) {
    if (!Number.isInteger(item.season) || item.season < 0 || !(item.episode > 0)) return null;
    var count = seasons && seasons[item.season];
    if (!seasons || !(count > 0) || item.episode < count) return seasons && seasons[item.season] === 0 ? null : {season: item.season, episode: item.episode + 1};
    if (item.season === 0) return null;
    var following = Object.keys(seasons).map(Number).filter(function (n) { return n > item.season && seasons[n] > 0; }).sort(function (a, b) { return a - b; })[0];
    return following ? {season: following, episode: 1} : null;
  }
  function watched(item) { return item.duration > 0 && item.position / item.duration >= .9; }
  // Time left as short Russian copy: "осталось 1 ч 5 мин".
  function remaining(position, duration) {
    var rest = Math.max(0, duration - position), minutes = Math.round(rest / 60);
    if (rest < 60) return 'осталось меньше минуты';
    if (minutes < 60) return 'осталось ' + minutes + ' мин';
    return 'осталось ' + Math.floor(minutes / 60) + ' ч' + (minutes % 60 ? ' ' + minutes % 60 + ' мин' : '');
  }
  // Display only. A missing season is different from season zero (specials).
  function episodeLabel(season, episode) {
    if (!/^\d+$/.test(episode) || +episode < 1) return '';
    return (/^\d+$/.test(season) ? 'S' + (+season) + ' ' : '') + 'E' + (+episode);
  }
  // TMDB keeps some series, mostly anime, as one long season. Lampa splits it where more than
  // 90 days pass between episodes, and the sources number it the same way: E25 is S2 E1 there.
  // Give the card data that numbering. A viewing past the first part (S1 E30) follows a source
  // that does not split, so it keeps the numbers of TMDB. failed: the split could not be checked.
  function splitCard(data, viewing, done) {
    var seasons = data && Array.isArray(data.seasons) ? data.seasons : [], split = L.Utils && L.Utils.splitEpisodesIntoSeasons;
    var regular = seasons.filter(function (season) { return season && season.season_number > 0 && season.episode_count > 0; });
    var tmdb = L.Api && L.Api.sources && L.Api.sources.tmdb;
    if (typeof split !== 'function' || regular.length !== 1 || regular[0].season_number !== 1 || !tmdb || typeof tmdb.get !== 'function') return done(data);
    function number(a, b) { return a - b; }
    function apply(answer) {
      var all = answer && answer.episodes_original, parts = answer && answer.seasons_count > 1 && Array.isArray(all) ? split.call(L.Utils, all) : null;
      if (!parts || !parts[1] || viewing && viewing.season === 1 && viewing.episode > parts[1].length) return done(data);
      // Splitting keeps the order of the original numbers.
      var originals = all.map(function (ep) { return ep.episode_number; }).sort(number), placed = {}, dates = {}, at = 0;
      var numbers = Object.keys(parts).map(Number).sort(number);
      numbers.forEach(function (season) {
        parts[season].forEach(function (ep) {
          placed[originals[at++]] = ep;
          dates[season + ':' + ep.episode_number] = ep.air_date || '';
        });
      });
      function moved(ep) { return ep && ep.season_number === 1 && placed[ep.episode_number] || ep; }
      done(Object.assign({}, data, {
        seasons: seasons.filter(function (season) { return season && season.season_number === 0; }).concat(numbers.map(function (season) {
          return {season_number: season, episode_count: parts[season].length};
        })),
        number_of_seasons: numbers.length, homelab_dates: dates,
        last_episode_to_air: moved(data.last_episode_to_air), next_episode_to_air: moved(data.next_episode_to_air)
      }));
    }
    tmdb.get('tv/' + data.id + '/season/1', {}, apply, function () { done(data, true); });
  }
  function hasEpisode(item) { return item.card.indexOf('tv_') === 0 && Number.isInteger(item.season) && item.season >= 0 && item.episode > 0; }
  function percentOf(item) { return item.advance || !(item.duration > 0) ? 0 : Math.max(0, Math.min(100, item.position / item.duration * 100)); }
  function progressText(item) {
    var label = item.card.indexOf('tv_') === 0 ? episodeLabel(item.season, item.episode) : '';
    if (item.replay) return label + ' · Сначала';
    if (item.advance) return (item.fresh ? 'Новая серия: ' : 'Следующая: ') + (label || 'серия');
    return (label ? label + ' · ' : '') + remaining(item.position, item.duration);
  }
  function sourceLabel(item) {
    if (item.kind === 'online' && item.online && item.online.provider) {
      var name = plain(item.online.provider).slice(0, 14);
      return name.charAt(0).toUpperCase() + name.slice(1);
    }
    return item.kind !== 'online' && item.torrent ? 'Торрент' : '';
  }
  function advance(item, next, fresh) {
    var value = Object.assign({}, item, {season: next.season, episode: next.episode, position: 0, advance: {season: item.season, episode: item.episode}});
    if (fresh) value.fresh = true;
    // The source of the last season does not open the next one; its voice is still the wanted one.
    if (next.season !== item.season && value.online) { value.heard = value.online; delete value.online; }
    return value;
  }
  // «Новая» is about this very episode: a newer one further on does not make it new.
  // HomeStore.Read applies the same rule to the dates it is sent.
  function airedSince(item, next) {
    var known = [item.aired, item.nextAired].filter(function (ep) { return ep && ep.season === next.season && ep.episode === next.episode; })[0];
    return !!known && next.season > 0 && Date.parse(known.date + 'T00:00:00Z') > item.observed;
  }
  // The schedule names only the last aired episode. Another next one needs its own
  // date, unless even the last one is older than the viewing.
  function undated(item) {
    var next = watched(item) && item.aired && item.seasons && item.seasons[item.season] !== undefined && nextEpisode(item, item.seasons), aired = item.aired;
    if (!next || !(next.season > 0) || !(Date.parse(aired.date + 'T00:00:00Z') > item.observed)) return null;
    if (next.season > aired.season || next.season === aired.season && next.episode >= aired.episode) return null;
    var known = item.nextAired;
    return known && known.season === next.season && known.episode === next.episode ? null : next;
  }
  function displayItem(item) {
    if (!item || !candidate(item)) return;
    var pref = seriesPreference(item);
    if (pref && pref.replay) return replayEntry(item, pref.replay);
    var plan = projection[item.card];
    if (plan && plan.stamp === fingerprint(item)) {
      if (!plan.tile) return;
      return plan.tile.next ? advance(item, plan.tile.next, plan.tile.fresh && (!item.aired || airedSince(item, plan.tile.next))) : item;
    }
    if (!watched(item)) return item;
    var seasons = item.seasons, next = nextEpisode(item, seasons);
    if (!next) return;
    // Source numbering can split a season that TMDB lists as a single season.
    var aired = (!seasons || seasons[item.season] !== undefined) && item.aired;
    // TMDB lists announced episodes too: an episode that has not aired yet is nothing to continue.
    if (aired && next.season !== 0 && (next.season > aired.season || next.season === aired.season && next.episode > aired.episode)) return;
    return advance(item, next, aired && airedSince(item, next));
  }
  function findEntry(cardKey) {
    return displayItem(merged().find(function (item) { return item.card === cardKey; }));
  }
  function list() {
    var result = merged().filter(function (item) {
      var pref = seriesPreference(item);
      return !pref || pref.replay;
    }).map(displayItem).filter(Boolean);
    return result.sort(function (a, b) { return (b.fresh ? 1 : 0) - (a.fresh ? 1 : 0) || b.observed - a.observed; }).slice(0, 20);
  }
  var metadataTimers = {}, metadataDirty = false;
  function enrich(withRead) {
    if (!L.Api.sources || !L.Api.sources.tmdb || !L.Api.sources.tmdb.get) return;
    var key = context(), owner = generation, now = Date.now(), busy = false, dirty = false;
    // Hidden series need a new schedule too. Limit title lookups to visible cards.
    function queueTitles() {
      list().forEach(function (item) {
        if (!item.title && !(resolving[item.card] > Date.now())) enqueueLookup(item);
      });
    }
    queueTitles();
    // A viewing in the other numbering of a split season needs its own schedule, asked once per episode.
    function otherNumbers(item) {
      var known = metadata[item.card] || remembered[item.card], counts = known && known.seasons, episode = item.season + ':' + item.episode;
      if (!counts || resolving[item.card] === Infinity || rechecked[item.card] === episode) return false;
      if (known.split ? !(item.season === 1 && item.episode > counts[1]) : !(item.season > 1 && counts[1] > 0 && !counts[2])) return false;
      rechecked[item.card] = episode;
      return true;
    }
    var schedules = merged().filter(function (item) {
      return !item.deleted && hasEpisode(item) && (watched(item) || (seriesPreference(item) || {}).aired) && (!(resolving[item.card] > now) || otherNumbers(item));
    });
    // Check schedules separately from visible titles. Rotate through large
    // histories before retrying previously queried series.
    schedules.sort(function (a, b) { return (resolving[a.card] || 0) - (resolving[b.card] || 0) || b.observed - a.observed; })
      .slice(0, 20).forEach(enqueueLookup);
    function enqueueLookup(item) {
      resolving[item.card] = Infinity; metadataQueue.push(item);
    }
    function work() {
      if (busy || context() !== key || owner !== generation) return;
      busy = true;
      while (metadataRunning < 4 && metadataQueue.length) {
        (function (item) {
          metadataRunning++;
          var settled = false;
          metadataTimers[item.card] = setTimeout(function () { complete(); }, 10000);
          function complete(data) {
            if (context() !== key || owner !== generation) return;
            if (settled) return;
            settled = true;
            clearTimeout(metadataTimers[item.card]); delete metadataTimers[item.card];
            resolving[item.card] = Date.now() + 60000;
            if (data) {
              var value = {};
              if (data.name || data.title) value.title = plain(data.name || data.title);
              if (data.poster_path) value.poster = data.poster_path;
              if (data.backdrop_path) value.backdrop = data.backdrop_path;
              if (Array.isArray(data.seasons)) {
                value.seasons = {}; value.split = !!data.homelab_dates;
                data.seasons.forEach(function (season) { if (season && Number.isInteger(season.season_number) && Number.isInteger(season.episode_count)) value.seasons[season.season_number] = season.episode_count; });
              }
              var aired = data.last_episode_to_air;
              if (aired && Number.isInteger(aired.season_number) && Number.isInteger(aired.episode_number) && /^\d{4}-\d{2}-\d{2}$/.test(aired.air_date || ''))
                value.aired = {season: aired.season_number, episode: aired.episode_number, date: aired.air_date};
              if (value.title || value.seasons || value.aired) {
                metadata[item.card] = Object.assign({}, remembered[item.card], metadata[item.card], value);
                // Only a known schedule earns a long freshness window.
                // A title-only lookup before completion did not check it.
                if (value.seasons && value.aired && (item.title || value.title)) resolving[item.card] = Date.now() + 6 * 3600000;
                else if (value.title && !item.advance && !watched(item)) resolving[item.card] = 0;
                mergeCache = null;
                dirty = metadataDirty = true;
                // A changed schedule may expose an untitled card while other
                // requests are still queued. Those requests can all fail.
                if (value.seasons || value.aired) queueTitles();
              }
            }
            // The queued item may be a tile already moved on to its next episode.
            var next = data && undated(merged().find(function (entry) { return entry.card === item.card; }) || item);
            if (!next) { metadataRunning--; return work(); }
            // A split season has all its dates; TMDB does not know its numbers.
            var dates = data.homelab_dates;
            var answered = false;
            metadataTimers[item.card] = setTimeout(function () { dated(); }, 10000);
            if (dates) return dated({air_date: dates[next.season + ':' + next.episode]});
            try { L.Api.sources.tmdb.get(item.card.replace('_', '/') + '/season/' + next.season + '/episode/' + next.episode, {}, dated, function () { dated(); }); }
            catch (_) { dated(); }
            // Show the title and poster now. The slot stays taken until the date arrives.
            work();
            function dated(ep) {
              if (answered || context() !== key || owner !== generation) return;
              answered = true;
              clearTimeout(metadataTimers[item.card]); delete metadataTimers[item.card];
              if (ep && /^\d{4}-\d{2}-\d{2}$/.test(ep.air_date || '')) {
                metadata[item.card] = Object.assign({}, metadata[item.card], {nextAired: {season: next.season, episode: next.episode, date: ep.air_date}});
                mergeCache = null; dirty = metadataDirty = true;
              } else if (!ep) resolving[item.card] = Date.now() + 3600000;
              metadataRunning--; work();
            }
          }
          try { L.Api.sources.tmdb.get(item.card.replace('_', '/'), {}, function (data) {
            splitCard(data, merged().find(function (entry) { return entry.card === item.card; }) || item, function (value, failed) {
              // Without the split its season numbers would mislead: keep the known schedule and ask again.
              complete(failed ? Object.assign({}, value, {seasons: null, last_episode_to_air: null}) : value);
            });
          }, function () { complete(); }); }
          catch (_) { complete(); }
        })(metadataQueue.shift());
      }
      busy = false;
      if (dirty) {
        dirty = false;
        publish();
      }
      if (!metadataRunning && metadataDirty && !initial && owner === generation) persist();
    }
    var initial = withRead;
    work();
    initial = false;
  }
  // ── Opening a card: the captured source, the picker or the torrent files ──
  function card(item) {
    var tv = item.card.indexOf('tv_') === 0, result = {id: +item.card.split('_')[1], source: 'tmdb', poster_path: item.poster, backdrop_path: item.backdrop};
    result.title = plain(item.title || (tv ? 'Сериал #' : 'Фильм #') + result.id);
    if (tv) result.name = result.title;
    result.original_title = String(item.original || result[tv ? 'name' : 'title']);
    if (item.date) result[tv ? 'first_air_date' : 'release_date'] = item.date;
    if (tv) { result.original_name = result.original_title; result.number_of_seasons = Math.max(1, item.season || 0); }
    return result;
  }
  function withMetadata(base, data) {
    var tv = !!base.name;
    if (!data || +data.id !== base.id || !!(data.name || data.original_name || data.number_of_seasons) !== tv) return null;
    var original = data.original_title || (tv ? data.original_name : null);
    if (typeof original !== 'string' || !original || (tv && !(data.number_of_seasons > 0))) return null;
    var value = Object.assign({}, base, data, {id: base.id});
    // Native torrent hashes depend on the canonical title, including punctuation.
    value.original_title = original;
    if (tv) { value.original_name = data.original_name || original; value.title = value.name; }
    var ids = data.external_ids || {};
    ['imdb_id', 'kinopoisk_id', 'tmdb_id'].forEach(function (key) { if (!value[key] && ids[key]) value[key] = ids[key]; });
    delete value.params;
    return value;
  }
  function fullCard(item, data) { return withMetadata(card(item), data); }
  // Resumed torrents play in the embedded player, except on Android when Lampa's torrent player
  // is an external app (Vimu for HDR).
  function torrentPlayer() {
    var android = L.Platform && typeof L.Platform.is === 'function' && L.Platform.is('android');
    return android && L.Storage.field('player_torrent') === 'android' ? undefined : 'inner';
  }
  function releasePlaylist(item, data, value) {
    var files = (data.file_stats || []).filter(function (file) { return file && Number.isInteger(file.id) && file.id > 0 && typeof file.path === 'string'; });
    var videos = files.filter(function (file) { return /\.(asf|wmv|divx|avi|mp4|m4v|mov|3gp|3g2|mkv|trp|tp|mts|mpg|mpeg|dat|vob|rm|rmvb|m2ts|ts|webm)$/i.test(file.path); }).map(function (file) { return Object.assign({}, file); });
    videos.sort(function (a, b) {
      function key(path) { return path.replace(/\d+/g, function (n) { return n.length > 12 ? n : ('000000000000' + n).slice(-12); }); }
      return key(a.path).localeCompare(key(b.path));
    });
    L.Torserver.clearFileName(videos);
    return videos.filter(function (file) {
      if (file.id === item.index) return true;
      var parts = file.path.split('/'), name = parts.pop();
      return !parts.some(function (folder) { return /^(samples?|trailers?|трейлеры?|пробник)$/i.test(folder); })
        && !/(?:^|[. _-])(sample|trailer|трейлер|пробник)\.[^.]+$/i.test(name);
    }).map(function (file) {
      var selected = !item.advance && file.id === item.index;
      var info = L.Torserver.parse({movie: value, files: videos, filename: file.path_human, path: file.path, is_file: /\.(vob|m2ts)$/i.test(file.path)});
      var season = selected ? item.season : info.season, episode = selected ? item.episode : info.episode;
      var road = L.Timeline.view(selected ? item.timeline : info.hash,
        selected || info.by_title && (!info.serial || info.episode) ? L.Timeline.link(value, season, episode) : null);
      var stem = file.path.split('/').pop().replace(/\.[^.]+$/, ''), subtitleIndex = 0;
      var subtitles = files.filter(function (other) {
        return /\.(vtt|lrc|smi|ssa|ass|sub|srt|sbv|json)$/i.test(other.path) && other.path.split('/').pop().indexOf(stem) >= 0;
      }).map(function (other) {
        return {label: plain(other.path.split('/').slice(1, -1).join(' - ')), index: subtitleIndex++, url: L.Torserver.stream(other.path, item.torrent, other.id).replace('&preload', '&play')};
      });
      var work = {id: file.id, path: file.path, card: value, season: season, episode: episode,
        title: (episode > 0 ? episodeLabel(season, episode) + ' · ' : '') + plain(file.path_human), first_title: plain(item.title),
        torrent_hash: item.torrent, homelab_file_index: file.id, timeline: road,
        url: L.Torserver.stream(file.path, item.torrent, file.id), subtitles: subtitles.length ? subtitles : false, launch_player: torrentPlayer()};
      if (selected) {
        road.percent = 0; road.time = 0;
        work.homelab_resume_at = item.position; work.homelab_track_preferences = item.tracks || {};
        if (item.duration > 0) work.homelab_resume_from_duration = item.duration;
      }
      return work;
    });
  }
  // options.choose opens the source picker for the exact episode and position
  // instead of the captured source.
  function resume(item, options) {
    if (item.replay) options = {choose: true};
    var owner = L.Activity && typeof L.Activity.active === 'function' ? L.Activity.active() : null, busy = resumeIntent;
    // OK pressed again on the tile that is already opening.
    if (busy && !busy.launched && busy.owner === owner && busy.key === launchKey(item) && !(options && options.choose)) return;
    cancelResume();
    var key = context(), selected = sourceCursor(item.card, item.revision);
    if (L.Player.opened()) return L.Noty.show('Сначала закройте текущий просмотр');
    function owned(intent) {
      var valid = resumeIntent === intent && context() === key && !L.Player.opened() && (!L.Activity || typeof L.Activity.active !== 'function' || L.Activity.active() === owner);
      if (!valid && resumeIntent === intent) cancelResume();
      return valid;
    }
    function metadataFor(intent, done) {
      if (!L.Api.sources || !L.Api.sources.tmdb || typeof L.Api.sources.tmdb.get !== 'function') return done(null);
      L.Api.sources.tmdb.get(item.card.replace('_', '/') + '?append_to_response=external_ids,keywords', {}, function (movie) { done(fullCard(item, movie)); }, function () { done(null); });
    }
    // Without a usable captured source, offer the picker with the exact
    // episode and position instead of a bare card.
    function chooseSource(notice) {
      var intent = intentNew(item, owner), settled = false;
      function open(value) {
        if (settled || !owned(intent)) return;
        settled = true; cancelResume();
        if (notice) L.Noty.show(notice);
        var movie = value || card(item), picker = window.HomelabSources;
        delete movie.params;
        if (picker && typeof picker.resume === 'function' && picker.resume(item, movie, selected)) return;
        L.Router.call('full', movie);
      }
      intent.timer = setTimeout(function () { open(null); }, 5000);
      metadataFor(intent, open);
    }
    function onlineFailed(reason) {
      L.Noty.show(reason === 'changed' ? 'Сохранённая озвучка не найдена. Выберите вариант в списке' :
        reason === 'ambiguous' ? 'Подходит несколько вариантов. Выберите нужный в списке' :
        reason === 'missing' ? 'Сохранённая серия не найдена. Выберите сезон и серию в списке' : 'Источник не ответил. Выберите вариант в списке');
    }
    // The full picker owns its metadata request so Back works immediately.
    if (options && options.choose) {
      var picker = window.HomelabSources, base = card(item);
      if (picker && typeof picker.browse === 'function' && picker.browse(item, base, selected)) return;
      return L.Router.call('full', base);
    }
    // Lampa splits this season, the source watched so far may not: its next episode keeps counting.
    var unsplit = item.split && item.advance && item.advance.season !== item.season ? {season: item.advance.season, episode: item.advance.episode + 1} : null;
    var wanted = unsplit && item.heard ? Object.assign({}, item, unsplit, {online: item.heard}) : item;
    if (item.kind === 'online' && wanted.online) {
      var onlineIntent = intentNew(item, owner), settled = false;
      onlineIntent.card = item.card; onlineIntent.cursor = selected;
      var unavailable = function (value) {
        if (!owned(onlineIntent)) return;
        cancelResume();
        var movie = value || card(item), picker = window.HomelabSources;
        if (picker && typeof picker.resume === 'function' && picker.resume(item, movie, selected)) return;
        L.Router.call('full', movie);
      };
      var launchOnline = function (value) {
        if (settled || !owned(onlineIntent)) return;
        settled = true; clearTimeout(onlineIntent.timer); onlineIntent.launched = true; ready();
        var adapter = window.HomelabOnlineResume, launched = false;
        // Once the native component is shown the user stays there: a failure
        // only explains what to choose instead of navigating away.
        try { launched = adapter && adapter.resume(wanted, value || card(item), function (reason) {
          if (resumeIntent === onlineIntent) cancelResume();
          // This source ends here (another season numbering, a late episode): others may have the next one.
          var picker = window.HomelabSources;
          if ((reason === 'missing' || wanted !== item) && item.advance && picker && typeof picker.resume === 'function' && picker.resume(item, value || card(item), selected)) return;
          onlineFailed(reason);
        }, {cursor: selected}); } catch (_) {}
        if (L.Activity && typeof L.Activity.active === 'function') owner = L.Activity.active();
        if (!launched) unavailable(value);
      };
      if (!window.HomelabOnlineResume) { unavailable(); return; }
      onlineIntent.timer = setTimeout(function () { launchOnline(null); }, 5000);
      L.Api.sources.tmdb.get(item.card.replace('_', '/') + '?append_to_response=external_ids,keywords', {}, function (movie) { launchOnline(fullCard(item, movie)); }, function () { launchOnline(null); });
      return;
    }
    if (!item.torrent) return chooseSource(item.advance ? '' : 'Выберите источник для продолжения');
    var intent = intentNew(item, owner);
    intent.timer = setTimeout(fail, 8000);
    function fail() { if (!owned(intent)) return; cancelResume(); chooseSource('Раздача недоступна. Выберите источник для продолжения'); }
    var asked = 0, found = false;
    // The first answer about a sleeping torrent has no files yet and Lampa drops it silently:
    // ask again soon, then every 2 s, its request timeout (each request aborts the previous one).
    (function ask() {
      if (found || !owned(intent)) return;
      var turn = ++asked;
      L.Torserver.files(item.torrent, opened, function () { if (turn === asked && !found) fail(); });
      setTimeout(ask, turn === 1 ? 1000 : 2000);
    })();
    function opened(data) {
      if (found || !owned(intent)) return;
      found = true;
      var file = (data.file_stats || []).find(function (entry) { return entry.id === item.index && typeof entry.path === 'string'; });
      if (!file) return fail();
      function launch(value) {
        if (!owned(intent)) return;
        cancelResume();
        if (L.Player.opened()) return L.Noty.show('Сначала закройте текущий просмотр');
        var playlist = [];
        try { if (value) playlist = releasePlaylist(item, data, value); } catch (_) {}
        if (item.advance) {
          var find = function (ep) { return playlist.find(function (entry) { return entry.episode === ep.episode && (!Number.isInteger(entry.season) || entry.season === ep.season); }); };
          // Files without a season number count from the start, so their E1 is not the next part.
          var next = unsplit && find(unsplit) || find(item);
          if (!next) return chooseSource('Следующая серия не найдена в раздаче. Выберите источник');
          return offer(playlist, next);
        }
        var work = playlist.find(function (entry) { return entry.id === item.index; });
        if (!work) {
          value = card(item);
          var road = L.Timeline.view(item.timeline, L.Timeline.link(value, item.season, item.episode));
          road.percent = 0; road.time = 0;
          work = {card: value, season: item.season, episode: item.episode, title: plain(file.path.split('/').pop()),
            torrent_hash: item.torrent, homelab_file_index: item.index, timeline: road,
            url: L.Torserver.stream(file.path, item.torrent, item.index), homelab_resume_at: item.position, homelab_resume_from_duration: item.duration > 0 ? item.duration : undefined,
            homelab_track_preferences: item.tracks || {}, launch_player: torrentPlayer()};
          playlist = [work];
          L.Noty.show('Не удалось восстановить список серий. Доступна выбранная серия');
        }
        offer(playlist, work);
      }
      // The saved file (or the next episode) is what the user means: play it,
      // with the release's other files as the player playlist.
      function offer(playlist, chosen) {
        playlist.forEach(function (work) { rememberStart(work, selected); });
        L.Player.play(chosen); L.Player.playlist(playlist);
      }
      var stored = data.data;
      try { if (typeof stored === 'string') stored = JSON.parse(stored); } catch (_) { stored = null; }
      var value = fullCard(item, stored && stored.movie);
      if (value) return launch(value);
      clearTimeout(intent.timer);
      intent.timer = setTimeout(function () { launch(null); }, 2000);
      metadataFor(intent, launch);
    }
  }
  // One device-local entry per owner and card. Never store the route, headers,
  // playback object or authorization query. Recompute the route on owner entry.
  function outboxPrefix(key, url) {
    return key && url && L.Utils.hash ? 'homelab_resume_v2_' + cacheOwner(key + '=' + url.split('?')[0]) + '_' : '';
  }
  var recordFields = ['card', 'title', 'poster', 'backdrop', 'kind', 'online', 'provider', 'voice', 'season_index',
    'text', 'match', 'translate', 'voice_name', 'count', 'original', 'date', 'torrent', 'index', 'timeline',
    'season', 'episode', 'position', 'duration', 'observed', 'tracks', 'audio', 'subtitles', 'language', 'external', 'off', 'deleted'];
  function recordJSON(item) {
    return JSON.stringify(item, function (name, value) {
      if (name && recordFields.indexOf(name) < 0) return undefined;
      if (typeof value === 'string' && /:\/\/|[?&](?:token|uid|account_email|api_key)=/i.test(value)) return '';
      return value;
    });
  }
  function journal(write, remove) {
    var prefix = outboxPrefix(write.scope, write.url);
    if (!prefix) return;
    try {
      var store = window.localStorage, name = prefix + write.item.card;
      if (!store) return;
      // An old reply from a different tab must not clear a newer checkpoint.
      if (write.checkpoint !== undefined && store.getItem(name) !== write.checkpoint) return;
      if (remove) {
        if (write.checkpoint !== undefined) store.removeItem(name);
        return;
      }
      var data = JSON.stringify({base: write.cursor.revision, item: JSON.parse(recordJSON(write.item)),
        next: write.next && JSON.parse(recordJSON(write.next)), sent: !!write.body});
      store.setItem(name, data);
      write.checkpoint = data;
    } catch (_) {
      // Storage disabled or full. Keep the existing in-memory retry chain.
    }
  }
  function restoreWrites(key) {
    var url = sync.url('/homelab-sync/resume/v2'), prefix = outboxPrefix(key, url);
    if (!prefix) return;
    try {
      var store = window.localStorage;
      if (!store) return;
      for (var i = 0; i < store.length; i++) {
        var name = store.key(i);
        if (!name || name.indexOf(prefix) !== 0) continue;
        var card = name.slice(prefix.length), id = writeKey(key, card);
        if (pending[id]) continue;
        var raw = store.getItem(name), data;
        try { data = JSON.parse(raw); } catch (_) { continue; }
        if (!data || typeof data.base !== 'string' || !/^(0|L?[0-9A-F]{64})$/.test(data.base) ||
            !accepted(data.item) || data.item.card !== card ||
            (data.next && (!data.sent || !accepted(data.next) || data.next.card !== card))) continue;
        var write = pending[id] = {scope: key, url: url, item: JSON.parse(recordJSON(data.item)),
          next: data.next && JSON.parse(recordJSON(data.next)), cursor: {revision: data.base},
          attempt: 0, readyAt: 0, checkpoint: raw};
        if (data.sent) write.body = requestBody(write);
      }
    } catch (_) {}
    drain();
  }
  function requestBody(write) {
    var item = JSON.parse(recordJSON(write.item));
    item.baseRevision = write.cursor.revision;
    return JSON.stringify(item);
  }
  function resumeWrites() {
    var key = context();
    Object.keys(pending).forEach(function (id) {
      if (pending[id].scope === key) pending[id].readyAt = 0;
    });
    drain();
  }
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
  // ── The home screen row: «Продолжить просмотр» and «Новые серии» ──
  var audioBound;
  function audioReady() {
    var audio = L.HomelabGstAudio;
    if (!audio || audioBound === audio || !audio.subscribe) return;
    audioBound = audio; audio.subscribe(function (event) {
      if (event.type === 'preferences' && playing && playing.data === event.work) {
        var state = playing; clearTimeout(state.pause); state.pause = setTimeout(function () { snapshot(state, true); }, 500);
      }
    });
  }
  audioReady(); window.addEventListener('homelab:audio-ready', audioReady);
  var rowCount = 0;
  function episodeWindow(item, episodes) {
    var seen = {};
    var season = (Array.isArray(episodes) ? episodes : []).filter(function (ep) {
      if (!ep || ep.season_number !== item.season || !Number.isInteger(ep.episode_number) || ep.episode_number < 1 || seen[ep.episode_number]) return false;
      seen[ep.episode_number] = true; return true;
    }).slice().sort(function (a, b) { return a.episode_number - b.episode_number; });
    var index = season.findIndex(function (ep) { return ep.episode_number === item.episode; });
    return index < 0 ? [] : season.slice(index, index + 5);
  }
  // The focus overlay's episode list from the last session, so a focused
  // tile does not grow from one line to the list while the app starts.
  function storedWindow(item) {
    var value = null;
    try { value = L.Storage.get(EPISODES, null); } catch (_) {}
    var suffix = '|' + item.card + ':' + item.season + ':' + item.episode;
    var rows = value && (value[cacheOwner(scope) + suffix] || value[scope + suffix]);
    return Array.isArray(rows) ? rows.filter(function (row) { return row && Number.isInteger(row.episode_number); }).map(function (row) { return {episode_number: row.episode_number, name: plain(row.name).slice(0, 200)}; }) : [];
  }
  function storeWindow(item, rows) {
    var value = null;
    try { value = L.Storage.get(EPISODES, null); } catch (_) {}
    if (!value || typeof value !== 'object' || Array.isArray(value)) value = {};
    var owner = cacheOwner(scope), name = owner + '|' + item.card + ':' + item.season + ':' + item.episode, wanted = {};
    list().forEach(function (entry) { wanted[owner + '|' + entry.card + ':' + entry.season + ':' + entry.episode] = true; });
    // Other profiles keep their entries; this profile keeps only its row.
    Object.keys(value).forEach(function (key) { if ((key.indexOf(owner + '|') === 0 || key.indexOf(scope + '|') === 0) && !wanted[key]) delete value[key]; });
    if (Object.keys(value).length > 200) value = {};
    value[name] = rows.map(function (row) { return {episode_number: row.episode_number, name: plain(row.name).slice(0, 200)}; });
    try { L.Storage.set(EPISODES, value, true); } catch (_) {}
  }
  // One line of tiles: what is being watched ('continue') or episodes released since ('fresh').
  function ResumeLine(kind, focus) {
    var fresh = kind === 'fresh', self = this, bus = L.Subscribe(), html = window.$('<div class="homelab-resume-row' + (fresh ? ' homelab-resume-fresh hide' : '') + '"><div class="homelab-resume-title"></div><div class="homelab-resume-sync"></div></div>');
    html.find('.homelab-resume-title').text(fresh ? 'Новые серии' : 'Продолжить просмотр');
    var scroll = new L.Scroll({horizontal: true, step: 300}), last = null, stamp = '', destroyed = false, cards = [], byCard = {}, order = '', orderList = [], seasons = {}, seasonScope = sync.scope(), empty = null;
    function clearSeasons() { Object.keys(seasons).forEach(function (name) { clearTimeout(seasons[name].timer); }); seasons = {}; }
    function clearCards() { cards.splice(0).forEach(function (native) { native.destroy(); }); byCard = {}; order = ''; }
    scroll.onScroll = function () { L.Layer.visible(scroll.render(true)); };
    function episodes(item, done) {
      var name = item.card + ':' + item.season, key = sync.scope(), cached = seasons[name];
      if (cached) { if (cached.value) done(cached.value); else cached.waiters.push(done); return; }
      var job = seasons[name] = {waiters: [done]};
      function complete(value) {
        if (destroyed || sync.scope() !== key || job.value) return;
        clearTimeout(job.timer); job.value = value;
        job.waiters.splice(0).forEach(function (callback) { callback(value); });
      }
      job.timer = setTimeout(function () { complete([]); }, 10000);
      function fetchSeason() {
        if (destroyed || sync.scope() !== key || job.value) return;
        if (!L.Api.sources || !L.Api.sources.tmdb || typeof L.Api.sources.tmdb.get !== 'function') return complete([]);
        L.Api.sources.tmdb.get('tv/' + item.card.split('_')[1] + '/season/' + item.season, {}, function (data) {
          complete(data && Array.isArray(data.episodes) ? data.episodes : []);
        }, function () { complete([]); });
      }
      if (!L.TimeTable || typeof L.TimeTable.get !== 'function') return fetchSeason();
      L.TimeTable.get(card(item), function (rows) {
        if (destroyed || sync.scope() !== key || job.value) return;
        if (rows && rows[0] && rows[0].season_number === 1) {
          rows = typeof L.Utils.splitEpisodesIntoSeasons === 'function' ? L.Utils.splitEpisodesIntoSeasons(rows)[item.season] || [] : [];
        }
        if (episodeWindow(item, rows).length) complete(rows); else fetchSeason();
      });
    }

    this.use = function (module) { Object.keys(module).forEach(function (name) {
      if (/^on[A-Z]/.test(name)) bus.follow(name.slice(2).toLowerCase(), function (args) { module[name].apply(self, args || []); });
    }); };
    this.emit = function (name) { bus.send(name.toLowerCase(), [].slice.call(arguments, 1)); };
    function draw() {
      if (destroyed) return;
      if (seasonScope !== sync.scope()) { clearSeasons(); clearCards(); seasonScope = sync.scope(); stamp = ''; }
      var data = list().filter(function (item) { return !!item.fresh === fresh; }), index = history();
      var snapshots = data.map(function (item) { return JSON.stringify([item, index.episodes[item.card + ':' + item.season]]); });
      var next = JSON.stringify([snapshots, hiddenSeries().length, writeError || readError, loadedOnce]);
      if (next === stamp) return; stamp = next;
      var focused = L.Controller.own(self), nextOrder = JSON.stringify(data.map(function (item) { return item.card; })), changedOrder = nextOrder !== order, wanted = {};
      html.find('.homelab-resume-sync').text(!fresh && (writeError || readError) ? 'Нет связи с сервером. Показан последний сохранённый список' : '');
      html.toggleClass('hide', fresh && !data.length);
      data.forEach(function (item, i) {
        wanted[item.card] = true;
        var snapshot = snapshots[i], existing = byCard[item.card];
        if (existing) {
          if (existing.snapshot !== snapshot) { existing.snapshot = snapshot; existing.update(item); }
          return;
        }
        var alive = true, timer = null, loaded = false, displayed = [];
        var native = L.Maker.make('Card', card(item), function (mask) { return mask.only('Card', 'Icons', 'Release', 'Callback'); });
        native.use({onEnter: function () { resume(item); }, onFocus: function (target) {
          focus.card = item.card; last = target; scroll.update(last, true); self.emit('active');
        }, onDestroy: function () { alive = false; clearTimeout(timer); }});
        native.create();
        var tile = native.render().addClass('homelab-resume-card');
        var progress = window.$('<div class="card-watched homelab-resume-progress"><div class="card-watched__inner"><div class="card-watched__body"></div></div></div>');
        var bar = window.$('<div class="homelab-resume-bar"><div></div></div>'), badge = window.$('<div class="homelab-resume-badge"></div>');
        // Native progress of the other episodes of the shown season, so the
        // overlay can mark watched and started ones.
        function states() {
          var result = Object.assign({}, history().episodes[item.card + ':' + item.season]);
          if (item.advance && item.advance.season === item.season) result[item.advance.episode] = {at: Infinity, percent: 100};
          return result;
        }
        function track(percent) {
          var value = window.$('<div class="homelab-resume-track"><div></div></div>');
          value.find('div').css('width', percent + '%'); return value;
        }
        function paint(rows) {
          if (!alive || destroyed) return;
          displayed = rows;
          var body = progress.find('.card-watched__body').empty(), known = rows.length ? states() : {};
          (rows.length ? rows : [null]).forEach(function (episode) {
            var number = episode ? episode.episode_number : item.episode, current = !episode || number === item.episode;
            var state = current ? null : known[number], done = !!state && state.percent >= 90, percent = current ? percentOf(item) : state && !done ? state.percent : 0;
            var line = window.$('<div class="card-watched__item homelab-ep"><span></span></div>');
            if (current) line.addClass(item.advance ? 'homelab-ep--current homelab-ep--next' : 'homelab-ep--current');
            if (done) line.addClass('homelab-ep--watched');
            line.find('span').text(episode ? episodeLabel(item.season, number) + (episode.name ? ' · ' + plain(episode.name) : '') : progressText(item));
            if (current ? percent > 0 : percent > 1) line.append(track(Math.min(100, percent)));
            body.append(line);
          });
        }
        // Everything on the tile itself comes from the cached record: no
        // request is needed to show progress, source or time.
        function decorate() {
          var percent = percentOf(item), source = sourceLabel(item);
          bar.toggleClass('hide', !(percent > 0)); bar.find('div').css('width', percent + '%');
          badge.text(item.fresh ? 'Новая серия' : source).toggleClass('hide', !item.fresh && !source).toggleClass('is-new', !!item.fresh);
        }
        function lookupEpisodes() {
          if (!item.episode || !Number.isInteger(item.season) || item.season < 0 || loaded) return;
          clearTimeout(timer); timer = setTimeout(function () {
            if (!alive || destroyed || !tile.hasClass('focus')) return;
            var scope = sync.scope(), selected = item; loaded = true;
            episodes(selected, function (rows) {
              if (!alive || destroyed || sync.scope() !== scope || selected.season !== item.season || selected.episode !== item.episode) return;
              var shown = episodeWindow(item, rows);
              if (JSON.stringify(shown.map(function (row) { return [row.episode_number, plain(row.name)]; })) !== JSON.stringify(displayed.map(function (row) { return [row.episode_number, plain(row.name)]; }))) paint(shown);
              if (shown.length) storeWindow(item, shown);
            });
          }, 500);
        }
        tile.on('hover:focus hover:touch hover:hover', lookupEpisodes);
        tile.on('hover:long', function () { if (alive && !destroyed) menu(item); });
        tile.find('.card__view').append(progress).append(bar).append(badge);
        // No footer under the title: progress and source live on the poster.
        tile.find('.card__age').remove();
        tile.find('.card__icons-inner').append(window.$('<div class="card__icon icon--history"></div>'));
        decorate(); paint(hasEpisode(item) ? storedWindow(item) : []);
        byCard[item.card] = {native: native, snapshot: snapshot, update: function (value) {
          var previous = card(item), changedEpisode = item.season !== value.season || item.episode !== value.episode;
          item = value;
          var current = card(item);
          if (native.data) Object.assign(native.data, current);
          tile.find('.card__title').text(current.title);
          decorate();
          if (previous.poster_path !== current.poster_path) {
            // Re-emitting visible leaves an old native image timeout armed.
            // Keep the loader's existing handlers and update only its source.
            tile.find('.card__img').attr('src', typeof native.getPosterPath === 'function' ? native.getPosterPath() : current.poster_path ? L.Api.img(current.poster_path) : './img/img_broken.svg');
          }
          if (changedEpisode) { clearTimeout(timer); loaded = false; displayed = hasEpisode(item) ? storedWindow(item) : []; }
          paint(displayed);
          if (changedEpisode && tile.hasClass('focus')) lookupEpisodes();
        }};
      });
      Object.keys(byCard).forEach(function (card) { if (!wanted[card]) { byCard[card].native.destroy(); delete byCard[card]; } });
      cards = data.map(function (item) { return byCard[item.card].native; });
      if (empty) empty.text(emptyTitle());
      if (changedOrder) {
        order = nextOrder; orderList = data.map(function (item) { return item.card; }); scroll.clear(); empty = null;
        if (!cards.length && !fresh) { empty = window.$('<div class="homelab-resume-empty selector"></div>').text(emptyTitle()).on('hover:enter', restoreMenu); scroll.append(empty); }
        cards.forEach(function (native) { scroll.append(native.render(true)); });
        // Until the remote moved along the row, the cursor belongs at its start: the list from the server
        // reorders the cached one while the app starts, and the card that was first need not stay first.
        if (!fresh && !focus.moved && cards.length) { focus.card = data[0].card; if (typeof scroll.reset === 'function') scroll.reset(); }
        last = byCard[focus.card] ? byCard[focus.card].native.render(true) : cards.length ? cards[0].render(true) : null;
      }
      L.Layer.visible(scroll.render(true));
      // The last new episode left (watched, removed): hand focus back to the line above.
      if (focused && !cards.length && fresh) { last = null; return self.emit('up'); }
      if (focused && changedOrder) { quiet(); L.Controller.collectionSet(scroll.render(true)); L.Controller.collectionFocus(last || false, scroll.render(true)); }
    }
    // Long press (or remote hold) opens the card's actions. Removal keeps the
    // tombstone semantics; focus moves to a neighbour only when the card leaves.
    // Navigation first in both home rows and the household history panel.
    function titleActions(tv, episode) {
      return [
        {action: 'source', title: 'Все источники', subtitle: (episode ? episode + ' · ' : '') + 'Все озвучки, источники и торренты'},
        {action: 'open', title: 'Открыть карточку', subtitle: tv ? 'Описание, сезоны и актёры' : 'Описание и актёры'}
      ];
    }

    // Lampa reuses the Select header. Only style its replaceable text node so
    // opening a different menu restores the native title without a global hook.
    function drawActionTitle(scroll) {
      if (!scroll || typeof scroll.render !== 'function') return;
      var root = scroll.render(true);
      var menu = root && root.closest && root.closest('.selectbox');
      var heading = menu && menu.querySelector('.selectbox__title');
      if (!heading || !heading.textContent) return;
      var text = heading.textContent, label = document.createElement('span');
      label.textContent = text;
      label.title = text;
      label.style.cssText = 'display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;line-height:1.22;max-height:2.44em';
      if (text.length > 32) label.style.fontSize = '.72em';
      heading.textContent = '';
      heading.appendChild(label);
    }
    function emptyTitle() {
      return hiddenSeries().length ? 'Отложенные сериалы · нажмите ОК' : loadedOnce ? 'Здесь появятся незавершённые просмотры' : 'Загрузка…';
    }
    function restoreMenu() {
      var hidden = hiddenSeries(), owner = context(), previous = L.Controller.enabled().name;
      if (!hidden.length || !L.Select) return;
      function back() { L.Controller.toggle(previous); }
      L.Select.show({title: 'Вернуть в ряд', items: hidden.map(function (item) {
        return {title: plain(item.title) || episodeLabel(item.season, item.episode), card: item.card};
      }), onBack: back, onSelect: function (choice) {
        back();
        if (!destroyed && owner === context() && choice && hiddenSeries().some(function (item) { return item.card === choice.card; }))
          setPreference(choice.card, null);
      }});
    }
    function menu(item) {
      if (!L.Select || typeof L.Select.show !== 'function') return;
      var owner = context(), revision = cursorFor(item.card).revision;
      var previous = L.Controller.enabled().name, tv = item.card.indexOf('tv_') === 0, shown = tv ? episodeLabel(item.season, item.episode) : '';
      function back() { L.Controller.toggle(previous); }
      var options = titleActions(tv, shown);
      if (watchedRecord(item)) options.push({title: 'Отметить просмотренным', subtitle: tv ? (shown ? shown + ' · ' : '') + 'в ряду останется следующая' : 'Фильм уйдёт из ряда', action: 'watched'});
      if (hasEpisode(item)) {
        if (item.replay) options.push({title: 'Отменить возврат к серии', action: 'undo-replay'});
        else {
          options.push({title: 'Я уснул', subtitle: 'Выбрать серию из истории', action: 'sleep'});
          options.push({title: 'Отложить сериал', action: 'snooze'});
        }
      }
      if (hiddenSeries().length) options.push({title: 'Отложенные сериалы', action: 'restore'});
      options.push({title: 'Убрать из ряда', subtitle: 'Вернётся при следующем просмотре', action: 'remove', remove: true});
      L.Select.show({title: plain(item.title || 'Продолжить просмотр'), items: options, onFullDraw: drawActionTitle,
        onBack: back,
        onSelect: function (choice) {
          back();
          if (!choice || destroyed || context() !== owner) return;
          if (choice.action === 'open') { cancelResume(); return L.Router.call('full', card(item)); }
          if (choice.action === 'source') {
            var current = findEntry(item.card);
            if (!current) return L.Noty.show('Запись о просмотре больше недоступна');
            if (tv && (current.season !== item.season || current.episode !== item.episode)) return menu(current);
            return resume(current, {choose: true});
          }
          if (cursorFor(item.card).revision !== revision) return;
          var index = orderList.indexOf(item.card), neighbour = orderList[index + 1] || orderList[index - 1] || '';
          focus.moved = true;
          if (choice.action === 'restore') return restoreMenu();
          if (choice.action === 'sleep' || choice.action === 'snooze') return seriesMenu(item, choice.action === 'sleep',
            function () { return !destroyed; }, function (value) { focus.card = value.replay ? item.card : neighbour; });
          if (choice.action === 'undo-replay') return setPreference(item.card, null);
          if (choice.action === 'remove') { focus.card = neighbour; dismiss(item.card); return; }
          if (choice.action !== 'watched' || !markWatched(item)) return;
          focus.card = list().some(function (entry) { return entry.card === item.card && !!entry.fresh === fresh; }) ? item.card : neighbour;
          publish(); drain();
        }});
    }
    this.empty = function () { return !cards.length; };
    this.has = function (cardKey) { return !!byCard[cardKey]; };
    this.create = function () { scroll.body().addClass('homelab-resume-items mapping--line'); html.append(scroll.render()); listeners.push(draw); draw(); };
    this.render = function (js) { return js ? html[0] : html; };
    // Lampa restarts the card focus bounce whenever focus is set again; only
    // a remote press should bounce, not the reloads while the app starts.
    function quiet(on) { html.toggleClass('homelab-resume-quiet', on !== false && Date.now() - lastKey > 500); }
    function move(step) {
      var tiles = scroll.render(true).querySelectorAll('.selector'), index = Array.prototype.indexOf.call(tiles, last), next = index + step;
      if (next >= 0 && next < tiles.length) { focus.moved = true; quiet(false); L.Controller.collectionFocus(tiles[next], scroll.render(true)); }
      else if (step < 0) self.emit('left');
    }
    this.toggle = function () {
      L.Controller.add('homelab_resume', {link: self, toggle: function () {
        // Re-toggled by name (a menu closing) after its last tile left: go back up instead.
        if (fresh && !cards.length) return self.emit('up');
        if (!fresh && html.hasClass('hide')) return self.emit('down');
        quiet(); L.Controller.collectionSet(scroll.render(true)); L.Controller.collectionFocus(last || false, scroll.render(true)); self.emit('toggle'); self.emit('active');
      }, right: function () { move(1); },
      left: function () { move(-1); },
      up: function () { self.emit('up'); }, down: function () { self.emit('down'); }, back: function () { self.emit('back'); }});
      L.Controller.toggle('homelab_resume');
    };
    this.destroy = function () { destroyed = true; listeners = listeners.filter(function (fn) { return fn !== draw; }); clearCards(); clearSeasons(); scroll.destroy(); html.remove(); self.emit('destroy'); };
  }
  // The home screen row: «Продолжить просмотр», and under it «Новые серии» when there are any.
  // One configurable ContentRows entry, two possible vertical stops.
  function ResumeRow(main) {
    var self = this, bus = L.Subscribe(), html = window.$('<div class="homelab-resume-group"></div>');
    var focus = {card: ''}, watching = new ResumeLine('continue', focus), fresh = new ResumeLine('fresh', focus), destroyed = false;
    var outer = main && main.scroll, originalWheel, entering = 0;
    function current() {
      if (fresh.empty()) return watching;
      if (watching.empty() || L.Controller.own(fresh)) return fresh;
      return !L.Controller.own(watching) && fresh.has(focus.card) ? fresh : watching;
    }
    function layout() {
      if (destroyed) return;
      var onlyFresh = watching.empty() && !fresh.empty();
      var changed = watching.render().hasClass('hide') !== onlyFresh;
      watching.render().toggleClass('hide', onlyFresh);
      if (changed && L.Controller.own(fresh) && !fresh.empty()) reveal.call(fresh);
      if (onlyFresh && L.Controller.own(watching)) fresh.toggle();
    }
    function relay(name) { return function () { self.emit.apply(self, [name].concat([].slice.call(arguments))); }; }
    function reveal() {
      // Main's default onToggle targets the group, whose top never moves.
      if (outer && typeof outer.update === 'function') outer.update(this.render(true));
      else self.emit('toggle');
    }
    function down() {
      if (fresh.empty()) self.emit('down'); else fresh.toggle();
    }
    function up() {
      if (destroyed) return;
      if (watching.empty() && !fresh.empty()) return self.emit('up');
      // Removal can emit up before the two lines finish their shared layout pass.
      if (fresh.empty()) watching.render().removeClass('hide');
      watching.toggle();
    }
    watching.use({onDown: down, onUp: relay('up'), onBack: relay('back'), onLeft: relay('left'), onActive: relay('active'), onToggle: reveal});
    fresh.use({onUp: up, onDown: relay('down'), onBack: relay('back'), onLeft: relay('left'), onActive: relay('active'), onToggle: reveal});
    // Lampa routes vertical wheel events to Main, bypassing the row controller.
    // Keep its direction detection, horizontal scrolling and throttling intact.
    function wheel(step) {
      if (!destroyed && main.items[main.active] === self && !fresh.empty() && !watching.empty()) {
        if (step > 0 && current() === watching) return down();
        if (step < 0 && current() === fresh) return up();
      }
      entering = main.items[main.active] === self ? 0 : step;
      try { return originalWheel.apply(this, arguments); }
      finally { entering = 0; }
    }
    this.use = function (module) { Object.keys(module).forEach(function (name) {
      if (/^on[A-Z]/.test(name)) bus.follow(name.slice(2).toLowerCase(), function (args) { module[name].apply(self, args || []); });
    }); };
    this.emit = function (name) { bus.send(name.toLowerCase(), [].slice.call(arguments, 1)); };
    this.create = function () {
      rowCount++; watching.create(); fresh.create(); html.append(watching.render()).append(fresh.render());
      listeners.push(layout); layout();
      if (outer && Array.isArray(main.items) && typeof outer.onWheel === 'function') {
        originalWheel = outer.onWheel; outer.onWheel = wheel;
      }
    };
    this.render = function (js) { return js ? html[0] : html; };
    this.toggle = function () {
      if (entering < 0 && !fresh.empty()) fresh.toggle();
      else if (entering > 0 && !watching.empty()) watching.toggle();
      else current().toggle();
    };
    this.destroy = function () {
      destroyed = true; rowCount--;
      if (outer && outer.onWheel === wheel) outer.onWheel = originalWheel;
      listeners = listeners.filter(function (fn) { return fn !== layout; });
      watching.destroy(); fresh.destroy(); html.remove(); self.emit('destroy');
    };
  }
  window.$('head').append(window.$('<style></style>').text('.homelab-resume-row{padding:1em 0}' +
    '.homelab-resume-row.hide{display:none}' +
    '.homelab-resume-fresh{padding-top:0}' +
    '.homelab-resume-items{display:flex;align-items:stretch}' +
    // Native rows start 1.5em from the edge; em here follows each element's own font size.
    '.homelab-resume-title{white-space:normal;font-size:1.8em;margin:0 .8333em .8em}' +
    '.homelab-resume-sync{margin:-.5em 1.5em 1.2em;line-height:1.4;opacity:.7}' +
    '.homelab-resume-sync:empty{display:none}' +
    '.homelab-resume-card{flex-shrink:0}' +
    '.homelab-resume-card .card__title{line-height:1.3;height:2.6em;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}' +
    '.homelab-resume-bar{position:absolute;left:.7em;right:.7em;bottom:.7em;height:.3em;border-radius:1em;background:rgba(255,255,255,.3);overflow:hidden;z-index:1;pointer-events:none}' +
    '.homelab-resume-bar div{height:100%;border-radius:1em;background:#fff}' +
    '.homelab-resume-badge{position:absolute;top:.6em;right:.6em;max-width:45%;padding:.25em .55em;border-radius:.4em;background:rgba(0,0,0,.6);color:#fff;font-size:.8em;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;z-index:1;pointer-events:none}' +
    '.homelab-resume-bar.hide,.homelab-resume-badge.hide{display:none}' +
    '.homelab-resume-badge.is-new{background:#ffd66b;color:#000;font-weight:600}' +
    '.homelab-resume-progress .card-watched__inner{padding:.7em .8em .8em}' +
    '.homelab-resume-progress .card-watched__item.homelab-ep{margin-top:.55em;color:rgba(255,255,255,.65)}' +
    '.homelab-resume-progress .card-watched__item.homelab-ep--current{color:#fff;font-weight:600}' +
    '.homelab-resume-progress .card-watched__item.homelab-ep--watched{color:rgba(255,255,255,.45)}' +
    '.homelab-ep--watched>span:before{content:"";display:inline-block;width:.3em;height:.6em;margin:0 .55em .15em .15em;border-right:.15em solid currentColor;border-bottom:.15em solid currentColor;-webkit-transform:rotate(45deg);transform:rotate(45deg)}' +
    '.homelab-ep--next>span:before{content:"";display:inline-block;width:0;height:0;margin:0 .45em .05em .1em;border-left:.5em solid #fff;border-top:.32em solid transparent;border-bottom:.32em solid transparent}' +
    '.homelab-resume-track{height:.2em;background:rgba(255,255,255,.25);margin-top:.4em;border-radius:1em;overflow:hidden}' +
    '.homelab-resume-track div{height:100%;background:#fff}' +
    '.homelab-ep:not(.homelab-ep--current) .homelab-resume-track div{background:rgba(255,255,255,.55)}' +
    '.homelab-resume-empty{padding:1em 0;opacity:.7}' +
    '.homelab-resume-quiet .homelab-resume-card .card__view{-webkit-animation:none!important;animation:none!important}'));
  L.ContentRows.add({name: 'homelab_continue', title: 'Продолжить просмотр', index: 0, screen: ['main'],
    // Resolve at once from the cached list: Main waits for its whole first
    // batch of rows, so a slow Lampac must not hold the home screen.
    call: function (params) { return function (resolve) {
      context();
      resolve({title: 'Продолжить просмотр', results: [{}], params: {createInstance: function () { return new ResumeRow(params && params.activity && params.activity.component); }}});
      sync.pull(function () { load(); });
    }; }});
  // The merged record still names the actual viewing, before the home row
  // projects a completed episode onto the next one or hides the finale.
  function episodeProgress(cardKey, season) {
    var result = {};
    if (!/^tv_\d+$/.test(cardKey) || !Number.isInteger(season) || season < 0) return result;
    var current = merged().find(function (entry) { return entry.card === cardKey; });
    var known = history().episodes[cardKey + ':' + season] || {};
    Object.keys(known).forEach(function (number) {
      result[number] = Math.min(100, Math.max(0, known[number].percent));
    });
    if (current && !current.deleted && current.season === season && hasEpisode(current) && current.duration > 0) {
      result[current.episode] = percentOf(current);
    }
    return result;
  }
  // The actual last viewing of a card, also when the row has nothing left to offer
  // (a caught-up or postponed series). merged() holds one record per card, the newest.
  function lastViewing(cardKey) {
    return merged().find(function (entry) { return entry.card === cardKey && !entry.deleted; });
  }
  window.homelabContinue = {recoverSeries: recoverSeries, list: list, find: findEntry, last: lastViewing, episodeProgress: episodeProgress, cursor: sourceCursor, resume: resume, load: load, dismiss: dismiss,
    watched: function (entry) { if (markWatched(entry)) { publish(); drain(); return true; } return false; }, subscribe: function (fn) {
      listeners.push(fn);
      return function () { listeners = listeners.filter(function (listener) { return listener !== fn; }); };
    }};
  if (L.Utils.hash) context();
  // Plugins may finish loading after Main has already collected its rows.
  setTimeout(function () {
    var active = L.Activity && typeof L.Activity.active === 'function' ? L.Activity.active() : null;
    if (!rowCount && active && active.component === 'main' && typeof L.Activity.refresh === 'function' && !L.Player.opened() && (!L.Modal || !L.Modal.opened()) && (!L.Select || !L.Select.opened || !L.Select.opened())) L.Activity.refresh();
  }, 1000);
})();
