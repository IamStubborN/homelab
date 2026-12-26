(function install() {
  'use strict';
  // Public methods exist before native storage, favorites and menu are initialized.
  // @include shared/when-ready.js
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
