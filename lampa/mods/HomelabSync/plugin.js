(function install() {
  'use strict';
  // Public methods exist before native storage, favorites and menu are initialized.
  if (!window.appready) {
    var listener = window.Lampa && window.Lampa.Listener;
    if (!listener || typeof listener.follow !== 'function' || window.homelabSyncPending === listener) return;
    window.homelabSyncPending = listener;
    listener.follow('app', function (event) {
      if (event.type !== 'ready' || window.homelabSyncPending !== listener) return;
      delete window.homelabSyncPending;
      install();
    });
    return;
  }
  if (window.HomelabSync) return;
  var L = window.Lampa, config = window.homelabSyncConfig;
  function unavailable() {
    console.warn('Homelab history disabled: incompatible extension API');
    if (L && L.Noty && L.Noty.show) L.Noty.show('История дома: несовместимая версия API');
  }
  if (!L || !config || config.version !== 1 || !L.Reguest || !L.Storage ||
      !L.Storage.cache || !L.Storage.set || !L.Storage.listener || !L.Timeline ||
      !L.Timeline.filename || !L.Timeline.read || !L.Timeline.listener || !L.Player ||
      !L.Player.opened || !L.Player.listener || !L.Listener || !L.Listener.follow || !L.Account || !L.Utils) return unavailable();

  // The old Continue plugin persisted only acknowledged records. Its exact
  // scope can establish prior use of this route, not authorship of every item.
  function confirmedCache(items) {
    if (!Array.isArray(items) || !items.length || items.length > 50) return false;
    var seen = Object.create(null), live = false;
    return items.every(function (item) {
      if (!item || typeof item.card !== 'string' || !/^(tv|movie)_[1-9]\d{0,10}$/.test(item.card) || seen[item.card] ||
          typeof item.revision !== 'string' || !/^L?[A-F0-9]{64}$/.test(item.revision) || 'baseRevision' in item ||
          !Number.isSafeInteger(item.observed) || item.observed <= 0) return false;
      seen[item.card] = true;
      if (item.deleted === true) return !item.kind && !item.timeline && !item.online && !item.torrent;
      if (item.deleted !== undefined && item.deleted !== false) return false;
      if (typeof item.timeline !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(item.timeline) ||
          !Number.isFinite(item.duration) || item.duration <= 0 || item.duration > 86400 ||
          !Number.isFinite(item.position) || item.position < 0 || item.position > item.duration + 1 ||
          item.card.indexOf('tv_') === 0 && (!Number.isInteger(item.episode) || item.episode < 1 || item.episode > 99999 ||
            !Number.isInteger(item.season) || item.season < 0 || item.season > 9999)) return false;
      live = true;
      if (item.kind === 'torrent') return !item.online && typeof item.torrent === 'string' &&
        /^[a-f0-9]{40}$/.test(item.torrent) && Number.isInteger(item.index) && item.index > 0 && item.index <= 999999;
      var source = item.online;
      return item.kind === 'online' && !item.torrent && !item.index && source &&
        typeof source.provider === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(source.provider) &&
        typeof source.voice === 'string' && source.voice.length <= 200;
    }) && live;
  }
  function isMain(profile) {
    return !!profile && (profile.main === true || profile.main === 1 || profile.main === '1');
  }
  function migrateLegacyRoute() {
    var checked = 'homelab_legacy_route_checked', mapping = 'homelab_legacy_cub_account';
    if (L.Storage.get(checked, false)) return;
    // A later login, cache refresh, or manual unbinding must never trigger this.
    L.Storage.set(checked, true, true);
    if (L.Storage.get(mapping, '') !== '' || !config.uid || config.token || L.Storage.get('lampac_profile_id', '')) return;
    var permit = L.Account.Permit || {}, account = permit.account || {}, profile = account.profile;
    if (!permit.access || !isMain(profile) ||
        !/^[1-9]\d*$/.test(account.id) || !/^[1-9]\d*$/.test(profile.id)) return;
    var file = L.Timeline.filename();
    if (file !== (permit.sync ? 'file_view_' + profile.id : 'file_view') || typeof L.Storage.keys !== 'function') return;
    var keys = L.Storage.keys();
    if (!Array.isArray(keys) || keys.some(function (key) { return /^homelab_(owner_|preferences_|language_owner)/.test(key); })) return;
    var cache = L.Storage.get('homelab_continue_cache', null);
    var expected = file + '::uid=' + encodeURIComponent(config.uid) + ':cub:' + JSON.stringify([account.id, profile.id]);
    if (!cache || cache.scope !== expected || Object.keys(cache).sort().join(',') !== 'items,metadata,scope' ||
        !cache.metadata || typeof cache.metadata !== 'object' || Array.isArray(cache.metadata) || !confirmedCache(cache.items)) return;
    // The old cache identifies a server route, never the owner of the
    // unscoped native file used when CUB synchronization is disabled.
    L.Storage.set(checked, 'auto', true);
    L.Storage.set(mapping, String(account.id), true);
  }
  try { migrateLegacyRoute(); } catch (_) { /* Unavailable storage requires manual mapping. */ }

  var rows = [], area = '', listeners = [], request, timer, lastPull = -Infinity, enabled = true;
  var repairing = false, lastError = '', repairTimer, last = null, cursor = null, cursorKey = '', fullAt = -Infinity, incremental = true;
  // Fresh results are shared by every caller; a failure may be retried sooner.
  var FRESH = 10000, RETRY = 3000, FULL = 6 * 3600000;
  var generation = 0;
  function context() {
    var account = L.Storage.get('account', {}), permit = L.Account.Permit || {};
    var cub = permit.account || {}, profile = permit.access && cub.profile;
    var manual = String(L.Storage.get('lampac_profile_id', '') || '');
    var mapped = String(L.Storage.get('homelab_legacy_cub_account', '') || '');
    var signed = !!permit.access;
    // The old shared area has no ownership information. Never claim it on first login.
    if (signed && (!profile || !profile.id || !/^\d+$/.test(profile.id) || !/^\d+$/.test(cub.id))) return null;
    var legacy = mapped === (signed ? String(cub.id) : 'guest');
    var sharedFile = legacy && signed && !permit.sync && L.Storage.get('homelab_legacy_route_checked', '') === 'auto';
    var owner = signed ? 'cub-' + cub.id + '-' + profile.id : 'guest';
    var scope = legacy ? manual : (manual ? manual + '-' : '') + owner;
    if (legacy && signed && !isMain(profile)) scope = manual ? manual + '-cub-' + profile.id : String(profile.id);
    var query = [];
    if (config.token) query.push('token=' + encodeURIComponent(config.token));
    else if (config.uid) query.push('uid=' + encodeURIComponent(config.uid));
    else if (account.email) query.push('account_email=' + encodeURIComponent(account.email));
    else {
      var uid = L.Storage.get('lampac_unic_id', '');
      if (!uid) return null;
      query.push('uid=' + encodeURIComponent(uid));
    }
    if (scope) query.push('profile_id=' + encodeURIComponent(scope));
    var file = L.Timeline.filename();
    var suffix = signed ? ':cub:' + JSON.stringify([cub.id, profile.id]) : '';
    var previous = manual || (permit.sync && profile && !isMain(profile) ? profile.id : '');
    var hash = L.Utils.hash || function () { return 'local'; };
    return { key: file + ':' + scope + ':' + query[0] + suffix, file: file, scope: scope,
      previous: file + ':' + previous + ':' + query[0] + suffix,
      owner: 'p' + hash(query[0]) + '_' + owner + '_' + encodeURIComponent(scope),
      legacy: legacy && (!signed || isMain(profile)), legacyFile: legacy && !sharedFile && (!signed || permit.sync || isMain(profile)), canImport: !signed || !!permit.sync,
      url: config.url + '/timecode/dump?' + query.join('&'), query: query.join('&') };
  }
  // Lampa keeps native lists in shared slots, even for signed-in accounts
  // with CUB sync disabled. Restore the selected owner's copy before read().
  function switchSlot(file, owner, legacy, empty) {
    var tag = 'homelab_owner_' + file, previous = L.Storage.get(tag, '');
    var saved = L.Storage.get(file, null);
    // get() can return an in-memory default cached during Timeline.init.
    // The native dump tests value(), which checks persisted storage instead.
    if (previous === owner) {
      if (L.Storage.value && !L.Storage.value(file)) L.Storage.set(file, saved || empty, true);
      return;
    }
    if (saved && (previous || !legacy)) {
      L.Storage.set(tag + '_' + (previous || 'unassigned'), saved, true);
      saved = null;
    }
    if (!saved) {
      var fallback = legacy ? L.Storage.get(tag + '_unassigned', empty) : empty;
      L.Storage.set(file, L.Storage.get(tag + '_' + owner, fallback), true);
    }
    if (saved && L.Storage.value && !L.Storage.value(file)) L.Storage.set(file, saved, true);
    L.Storage.set(tag, owner, true);
  }
  function prepareNative(ctx) {
    var owner = ctx ? ctx.owner : 'unresolved', legacy = ctx && ctx.legacy;
    switchSlot('favorite', owner, legacy, {});
    switchSlot('online_view', owner, legacy, []);
    switchSlot('torrents_view', owner, legacy, []);
    if (L.Favorite && typeof L.Favorite.read === 'function') L.Favorite.read(true);
    if (!ctx) return;
    // Create a missing profile file before native imports seed it from the
    // shared file. read(true) rebuilds the native index without an echo.
    switchSlot(ctx.file, ctx.owner, ctx.legacyFile, {});
    L.Timeline.read(true);
  }
  function publish() { listeners.slice().forEach(function (fn) { fn(); }); }
  function current() {
    var ctx = context(), key = ctx ? ctx.key : '';
    if (key !== area) {
      generation++;
      rows = []; area = key; cursor = null; cursorKey = area; last = null; fullAt = lastPull = -Infinity;
      clearTimeout(pushTimer); clearTimeout(timer); clearTimeout(repairTimer);
      repairTimer = null; repull = false; lastError = '';
      if (playing) stopProgress();
      if (request) cancelRead();
      prepareNative(ctx);
      switchPreferences(ctx);
      // A caller can observe Permit before account listeners run. Publish here,
      // once per transition, including silent profile_check updates.
      publish();
      schedule();
    }
    return ctx;
  }
  var defaults = {player_segments_skip: 'user', language: 'ru', tmdb_lang: 'ru', subtitles_start: false, subtitles_lang: 'auto',
    video_quality_default: '2160', online_balanser: 'kinobase'};
  var tracks = 'homelab_gst_track_preferences';
  var owners = Object.create(null), activePreferences, observers = [];
  function own(object, key) { return Object.prototype.hasOwnProperty.call(object, key); }
  function clone(value) { return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value; }
  function cleanSetting(key, value) {
    if (key === 'language' || key === 'tmdb_lang' || key === 'subtitles_lang') {
      if (typeof value === 'string' && /^[a-zA-Z_-]{2,16}$/.test(value)) return value;
    } else if (key === 'player_segments_skip') {
      if (value === 'user' || value === 'auto' || value === 'none') return value;
    } else if (key === 'video_quality_default') {
      if (/^(360|480|720|1080|1440|2160)$/.test(value)) return String(value);
    } else if (key === 'online_balanser') {
      if (typeof value === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(value)) return value;
    } else if (key === 'subtitles_start' || key === 'intro_auto' || key === 'spoilers') {
      if (typeof value === 'boolean' || value === 'true' || value === 'false') return value === true || value === 'true';
    } else if (key === 'sources' && value && [0, 720, 1080, 2160].indexOf(value.quality) >= 0 && typeof value.subs === 'boolean') {
      return {quality: value.quality, subs: value.subs};
    } else if (key === tracks && value && typeof value === 'object' && !Array.isArray(value)) {
      var result = {};
      Object.keys(value).slice(-50).forEach(function (id) {
        if (!/^([a-fA-F0-9]{40}|online:(movie|tv)_\d{1,12})$/.test(id)) return;
        var item = value[id], choices = {};
        ['audio', 'subtitles'].forEach(function (type) {
          var choice = item && item[type];
          if (!choice || typeof choice !== 'object') return;
          if (choice.off) choices[type] = {off: true};
          else choices[type] = {title: String(choice.title || '').slice(0, 200),
            language: String(choice.language || '').replace(/[^\w. -]/g, '').slice(0, 32), external: !!choice.external};
        });
        if (Object.keys(choices).length) result[id] = choices;
      });
      return result;
    }
  }
  function sanitized(data) {
    var values = {};
    Object.keys(data || {}).forEach(function (key) {
      var value = cleanSetting(key, data[key]);
      if (value !== undefined) values[key] = value;
    });
    // The native menu has three modes. Older clients only store the toggle.
    if (own(values, 'player_segments_skip')) values.intro_auto = values.player_segments_skip === 'auto';
    else if (own(values, 'intro_auto')) values.player_segments_skip = values.intro_auto ? 'auto' : 'user';
    return values;
  }
  function setting(store, key, fallback) {
    return store && own(store.values, key) ? clone(store.values[key]) : fallback;
  }
  // Native language selection silently writes both fields then reloads.
  // Some TVs skip pagehide, so compare against the previous owner's mirror
  // on startup too. Never import another profile's current language.
  var languageOwner = 'homelab_language_owner';
  function captureLanguage(store) {
    if (!store || L.Storage.get(languageOwner, '') !== store.key) return;
    var changed = false;
    ['language', 'tmdb_lang'].forEach(function (key) {
      var value = cleanSetting(key, L.Storage.get(key, ''));
      if (value === undefined || setting(store, key, defaults[key]) === value) return;
      store.dirty[key] = store.values[key] = value;
      delete store.seed[key];
      changed = true;
    });
    if (changed) { saveSettings(store); queueSettings(store); }
  }
  function applyPreferences(store) {
    if (store !== activePreferences) return;
    Object.keys(defaults).forEach(function (key) {
      var value = setting(store, key, defaults[key]);
      var previous = cleanSetting(key, L.Storage.get(key, ''));
      if (previous === value) return;
      L.Storage.set(key, value, true);
      if (key === 'language' && previous && store && L.Noty && L.Noty.show) {
        L.Noty.show('Язык изменён. Перезапустите Lampa для полного обновления интерфейса.');
      }
    });
    var owner = store ? store.key : '';
    if (L.Storage.get(languageOwner, '') !== owner) L.Storage.set(languageOwner, owner, true);
    observers.slice().forEach(function (fn) { fn(); });
  }
  function saveSettings(store) {
    L.Storage.set(store.key, {values: store.values, dirty: store.dirty, seed: store.seed}, true);
  }
  function edit(store, key, value) {
    var clean = cleanSetting(key, value);
    if (!store || clean === undefined) return false;
    if (JSON.stringify(store.values[key]) === JSON.stringify(clean)) return true;
    var changes = {};
    changes[key] = clean;
    changes = sanitized(changes);
    Object.keys(changes).forEach(function (name) {
      store.dirty[name] = store.values[name] = changes[name];
      delete store.seed[name];
    });
    saveSettings(store); applyPreferences(store);
    queueSettings(store);
    return true;
  }
  function queueSettings(store) {
    if (!store || !window.fetch || !window.AbortController || store.timer || store.busy) return;
    store.timer = setTimeout(function () { store.timer = null; syncSettings(store); }, 300);
  }
  function syncSettings(store) {
    if (store.busy) return;
    var dirty = Object.keys(store.dirty).length, initial = !dirty && store.loaded && Object.keys(store.seed).length;
    var patch = dirty ? store.dirty : initial ? store.seed : null;
    if (!patch && (store !== activePreferences || document.hidden || L.Player.opened())) return;
    var controller = new window.AbortController(), job = store.busy = {controller: controller, write: !!patch};
    var options = {cache: 'no-store', signal: controller.signal};
    if (patch) {
      options.method = 'POST'; options.body = JSON.stringify(patch);
      options.headers = {'Content-Type': 'application/json'};
      patch = JSON.parse(options.body);
    }
    job.timeout = setTimeout(function () { controller.abort(); }, 10000);
    window.fetch(store.url + (initial ? '&initial=1' : ''), options).then(function (response) {
      if (!response.ok) throw new Error('preferences');
      return response.json();
    }).then(function (data) {
      if (store.busy !== job || controller.signal.aborted) return;
      if (!data || data.version !== 1 || !data.values || typeof data.values !== 'object') throw new Error('preferences');
      var received = sanitized(data.values);
      if (patch && !initial) Object.keys(patch).forEach(function (key) {
        if (JSON.stringify(store.dirty[key]) === JSON.stringify(patch[key])) delete store.dirty[key];
      });
      Object.keys(received).forEach(function (key) { delete store.seed[key]; });
      store.loaded = true;
      var before = JSON.stringify(store.values);
      store.values = Object.assign({}, store.values, received, store.dirty);
      if (before !== JSON.stringify(store.values) || patch) saveSettings(store);
      if (before !== JSON.stringify(store.values)) applyPreferences(store);
      clearTimeout(job.timeout); store.busy = null;
      if (Object.keys(store.dirty).length || Object.keys(store.seed).length) queueSettings(store);
    }).catch(function () {
      clearTimeout(job.timeout);
      if (store.busy === job) store.busy = null; // Persisted edits retry on the next foreground check.
    });
  }
  function switchPreferences(ctx) {
    var old = activePreferences;
    captureLanguage(old);
    if (old && old.busy && !old.busy.write) {
      var job = old.busy; old.busy = null;
      clearTimeout(job.timeout); job.controller.abort();
      if (Object.keys(old.dirty).length) queueSettings(old);
    }
    if (!ctx) { activePreferences = null; applyPreferences(null); return; }
    var store = owners[ctx.owner];
    if (!store) {
      var key = 'homelab_preferences_v1_' + ctx.owner, cached = L.Storage.get(key, null);
      var values = sanitized(cached && cached.values), seed = sanitized(cached && cached.seed);
      if (!cached) {
        var original = L.Storage.get('homelab_preferences_original', null);
        if (!original) {
          original = {};
          Object.keys(defaults).concat(tracks).forEach(function (name) {
            // Storage.get may cache the native menu's default auto without
            // any user selection. Import only a physically saved choice.
            var raw = name === 'player_segments_skip' && L.Storage.value ? L.Storage.value(name) : L.Storage.get(name, '');
            var value = cleanSetting(name, raw);
            if (value !== undefined) original[name] = value;
          });
          L.Storage.set('homelab_preferences_original', original, true);
          // First-run LangChoice runs before plugins and writes this pair.
          if (original.language && original.tmdb_lang === original.language) {
            seed.language = seed.tmdb_lang = original.language;
          }
        }
        if (ctx.legacy && !L.Storage.get('homelab_preferences_migrated', false)) {
          seed = sanitized(original);
          L.Storage.set('homelab_preferences_migrated', true, true);
        }
        if (L.Utils.hash) {
          var source = cleanSetting('sources', L.Storage.get('homelab_sources_preferences_' + L.Utils.hash(ctx.previous), null));
          if (source) seed.sources = source;
        }
        values = Object.assign({}, seed);
      }
      store = owners[ctx.owner] = {key: key, values: values, dirty: sanitized(cached && cached.dirty), seed: seed,
        url: config.url + '/homelab-sync/preferences?' + ctx.query};
      if (!cached) saveSettings(store);
      else captureLanguage(store);
    }
    activePreferences = store;
    applyPreferences(store);
    queueSettings(store);
  }
  var preferences = {
    get: function (key, fallback) { current(); return setting(activePreferences, key, fallback); },
    set: function (key, value) { current(); return edit(activePreferences, key, value); },
    bind: function () {
      current();
      var store = activePreferences;
      return { get: function (key, fallback) { return setting(store, key, fallback); },
        set: function (key, value) { return edit(store, key, value); } };
    },
    subscribe: function (fn) {
      observers.push(fn);
      return function () { observers = observers.filter(function (value) { return value !== fn; }); };
    }
  };
  function extra(row) {
    var value = {};
    try { value = JSON.parse(row.extra || '{}') || {}; } catch (error) {}
    var identity = /^(tv)-(\d+)-s(\d+)e(\d+)$/.exec(row.id || '');
    if (identity) { value.card = 'tv_' + identity[2]; value.season = +identity[3]; value.episode = +identity[4]; }
    if (!value.card && /^\d+_(tv|movie)$/.test(row.card || '')) value.card = row.card.split('_').reverse().join('_');
    return value;
  }
  function repair() {
    clearTimeout(repairTimer); repairTimer = null;
    if (repairing || !enabled) return;
    var ctx = current();
    if (!ctx || !ctx.canImport) return;
    var viewed = L.Storage.cache(ctx.file, 10000, {}), changed = false, claims = {};
    rows.forEach(function (row) {
      if (!row.hash) return;
      var card = row.card || extra(row).card;
      claims[row.hash] = claims[row.hash] === undefined ? card : claims[row.hash] === card ? card : false;
    });
    rows.forEach(function (row) {
      if (!row.hash || !claims[row.hash]) return;
      var old = viewed[row.hash], metadata = extra(row);
      if (old && old.card && metadata.card && old.card !== metadata.card) return;
      if (old && (old.updated || 0) > row.watched_at) return;
      var road = Object.assign({}, old, metadata, {
        time: row.deleted ? 0 : row.position, duration: row.duration,
        percent: row.deleted ? 0 : row.percent, updated: row.watched_at, profile: row.profile || 0
      });
      if (row.id) road.id = row.id;
      if (JSON.stringify(old) === JSON.stringify(road)) return;
      viewed[row.hash] = road; changed = true;
    });
    if (!changed) return;
    repairing = true;
    try { L.Storage.set(ctx.file, viewed, true); L.Timeline.read(); }
    finally { repairing = false; }
  }
  // Native batches (CUB changelog, dump reads) emit one Timeline event per row.
  function scheduleRepair() { if (!repairing && !repairTimer) repairTimer = setTimeout(repair, 50); }
  function rowKey(row) { return row.id ? 'i:' + row.id : 'h:' + row.card + '|' + row.hash; }
  function merge(changes) {
    var map = {}, order = [];
    rows.forEach(function (row) { var key = rowKey(row); if (!map[key]) order.push(key); map[key] = row; });
    changes.forEach(function (row) {
      // A web-created row gains an identity on its first native write.
      if (row.id) delete map['h:' + row.card + '|' + row.hash];
      var key = rowKey(row); if (!(key in map)) order.push(key); map[key] = row;
    });
    rows = order.filter(function (key) { return map[key]; }).map(function (key) { return map[key]; });
  }
  function validRows(list) {
    return list.every(function (row) {
      return row && Number.isFinite(row.watched_at) && Number.isFinite(row.position) &&
        Number.isFinite(row.duration) && Number.isFinite(row.percent);
    });
  }
  function cancelRead() {
    var previous = request;
    request = null;
    previous.net.clear();
    finish(previous, new Error('profile'));
  }
  function pull(done) {
    done = done || function () {};
    if (!enabled) return done(new Error('incompatible'));
    var ctx = current();
    if (!ctx) return done(new Error('identity'));
    if (request && request.ctx.url === ctx.url && request.ctx.key === ctx.key) { request.callbacks.push(done); return; }
    if (!request && last && last.key === ctx.key && Date.now() >= last.at && Date.now() - last.at < (last.error ? RETRY : FRESH)) return done(last.error ? new Error(last.error) : undefined);
    if (request) cancelRead();
    var pending = { ctx: ctx, net: new L.Reguest(), callbacks: [done], pages: 0 };
    request = pending; lastPull = Date.now(); pending.net.timeout(10000);
    fetchPage(pending);
  }
  function fetchPage(pending) {
    var ctx = pending.ctx, full = !incremental || cursor === null || cursorKey !== ctx.key || Date.now() - fullAt > FULL;
    var url = full ? ctx.url : config.url + '/timecode/changelog?since=' + encodeURIComponent(cursor) + '&' + ctx.query;
    pending.net.silent(url, function (dump) {
      if (request !== pending) return;
      var now = current();
      if (request !== pending) return;
      if (!now || now.key !== ctx.key || now.url !== ctx.url) return finish(pending, new Error('profile'));
      if (!dump || !Array.isArray(dump.rows)) {
        if (dump && dump.success === false) return finish(pending, new Error('access'));
        // Older Lampac without a changelog: fall back to full dumps.
        if (!full) { incremental = false; return fetchPage(pending); }
        enabled = false; unavailable(); return finish(pending, new Error('incompatible'));
      }
      if (!validRows(dump.rows)) { enabled = false; unavailable(); return finish(pending, new Error('incompatible')); }
      if (full) { rows = dump.rows.slice(); fullAt = Date.now(); } else merge(dump.rows);
      cursor = Number.isFinite(dump.version) ? dump.version : null; cursorKey = ctx.key;
      if (!full && dump.truncated === true && cursor !== null && ++pending.pages < 20) return fetchPage(pending);
      repair(); finish(pending); publish();
    }, function (xhr) {
      if (request !== pending) return;
      var status = xhr && xhr.status;
      // An older Lampac answers the unknown changelog route with a client error.
      if (!full && status >= 400 && status < 500 && [401, 403, 429].indexOf(status) < 0) { incremental = false; return fetchPage(pending); }
      finish(pending, new Error('network'));
    });
  }
  function finish(pending, error) {
    if (request === pending) request = null;
    lastError = error && error.message !== 'profile' ? error.message : '';
    if (!error || error.message !== 'profile') last = { key: pending.ctx.key, at: Date.now(), error: lastError };
    pending.callbacks.splice(0).forEach(function (callback) { callback(error); });
    // A websocket notice that came while this request was already out needs one more pull.
    if (repull && !request) { repull = false; last = null; pushTimer = setTimeout(function () { if (!document.hidden && !L.Player.opened()) pull(); }, 0); }
    if (error && error.message !== 'profile') publish();
  }
  function schedule() {
    clearTimeout(timer);
    if (!enabled || document.hidden || L.Player.opened()) return;
    if (Date.now() < lastPull) lastPull = -Infinity;
    timer = setTimeout(function () { if (!document.hidden && !L.Player.opened()) pull(); }, Math.max(300, 15000 - (Date.now() - lastPull)));
  }
  var repull = false;
  window.HomelabSync = {
    preferences: preferences,
    loaded: function () { current(); return !!last && !last.error; },
    generation: function () { current(); return generation; },
    profileId: function () { var ctx = current(); return ctx ? ctx.scope : null; },
    ownerKey: function () { var ctx = current(); return ctx ? ctx.owner : ''; },
    canImport: function () { var ctx = current(); return !!ctx && ctx.canImport; },
    pull: pull, rows: function () { current(); return rows.slice(); }, extra: extra,
    scope: function () { var ctx = current(); return ctx ? ctx.key : ''; },
    error: function () { return lastError; },
    url: function (path) { var ctx = current(); return ctx ? ctx.url.replace('/timecode/dump?', path + '?') : null; },
    subscribe: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (value) { return value !== fn; }); }; }
  };
  // Lampac's websocket announces another device's progress write ('timecode', never sent back to
  // its author): pull it now instead of on the next minute tick, so open lists follow at once.
  var pushTimer;
  document.addEventListener('lwsEvent', function (event) {
    var detail = event && event.detail;
    if (!detail || detail.name !== 'timecode') return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      if (!enabled || document.hidden || L.Player.opened()) return;
      if (request) { repull = true; return; }
      last = null; pull();
    }, 1000);
  });
  // Lampa saves playback progress every 2 minutes and on close only. A pause, a hidden app or a
  // TV put to standby would leave other devices up to 2 minutes behind (or on the previous
  // episode): save at those moments and every 30 s while the position moves.
  var playing = null, savedTime = null, saveTimer = null, pauseTimer = null, SAVE = 30000;
  function stopProgress() {
    playing = null; clearTimeout(pauseTimer); clearTimeout(saveTimer);
  }
  function saveProgress() {
    if (playing) current(); // The native handler writes into whichever profile is active now.
    var road = playing && playing.timeline;
    if (!road || typeof road.handler !== 'function' || road.stop_recording || road.waiting_for_user || !(road.duration > 0) || !isFinite(road.duration) || !(road.time > 0)) return;
    if (savedTime !== null && Math.abs(road.time - savedTime) < 5) return;
    savedTime = road.time;
    road.handler(road.percent, road.time, road.duration);
  }
  function saveLoop() {
    clearTimeout(saveTimer);
    saveTimer = playing ? setTimeout(function () { saveProgress(); saveLoop(); }, SAVE) : null;
  }
  // Until playback restores the stored position the timeline still holds that stored copy: count
  // it as saved, so nothing is written (with a fresh stamp) before the position really moves.
  L.Player.listener.follow('start', function (work) {
    current();
    playing = work || null;
    savedTime = playing && playing.timeline ? playing.timeline.time : null;
    saveLoop();
  });
  L.Player.listener.follow('destroy', stopProgress);
  if (L.PlayerVideo && L.PlayerVideo.listener && typeof L.PlayerVideo.listener.follow === 'function') {
    // Seeks and the native resume also pause for a moment: save only a pause that lasts, once.
    L.PlayerVideo.listener.follow('pause', function () {
      if (!playing) return;
      var work = playing; clearTimeout(pauseTimer);
      pauseTimer = setTimeout(function () {
        var video = typeof L.PlayerVideo.video === 'function' ? L.PlayerVideo.video() : null;
        if (playing === work && !(video && video.paused === false)) saveProgress();
      }, 1000);
    });
  }
  document.addEventListener('visibilitychange', function () { if (document.hidden) saveProgress(); });
  window.addEventListener('pagehide', function () { captureLanguage(activePreferences); saveProgress(); });
  L.Timeline.listener.follow('read', scheduleRepair);
  L.Timeline.listener.follow('update', scheduleRepair);
  function profileChanged() { current(); }
  function foreground() {
    profileChanged();
    if (!document.hidden) queueSettings(activePreferences);
    schedule();
  }
  L.Storage.listener.follow('change', function (e) {
    if (['account', 'account_use', 'lampac_profile_id', 'lampac_unic_id', 'homelab_legacy_cub_account'].indexOf(e.name) !== -1) profileChanged();
    else if (own(defaults, e.name)) {
      var bootstrap = window.homelabBootstrap;
      if (bootstrap && typeof bootstrap.initializing === 'function' && bootstrap.initializing()) return;
      preferences.set(e.name, e.value);
    }
  });
  if (L.Account.listener && typeof L.Account.listener.follow === 'function') {
    L.Account.listener.follow('profile_select', profileChanged);
    L.Account.listener.follow('profile_check', profileChanged);
  }
  document.addEventListener('visibilitychange', foreground);
  window.addEventListener('focus', foreground);
  window.addEventListener('pageshow', foreground);
  window.addEventListener('online', foreground);
  L.Listener.follow('activity', function (e) {
    if (e.type === 'start' && (!last || Date.now() - last.at >= 60000)) schedule();
  });
  L.Player.listener.follow('destroy', foreground);
  setInterval(function () {
    if (document.hidden || L.Player.opened()) return;
    profileChanged();
    Object.keys(owners).forEach(function (key) {
      var store = owners[key];
      if (store === activePreferences || Object.keys(store.dirty).length) queueSettings(store);
    });
    if (!last || last.error || Date.now() < last.at || Date.now() - last.at >= 60000) schedule();
  }, 60000);
  current();
  schedule();
})();

// Keep explicit viewed removals ahead of native WorkerArray's delayed additions.
(function installCubViewedGuard() {
  'use strict';
  var L = window.Lampa;
  if (!window.appready) {
    var listener = window.Lampa && window.Lampa.Listener;
    if (!listener || typeof listener.follow !== 'function' || window.homelabViewedPending === listener) return;
    window.homelabViewedPending = listener;
    listener.follow('app', function (event) {
      if (event.type !== 'ready' || window.homelabViewedPending !== listener) return;
      delete window.homelabViewedPending;
      installCubViewedGuard();
    });
    return;
  }
  if (window.homelabCubViewedGuard || !L || !L.Socket || typeof L.Socket.send !== 'function' || !L.Storage || typeof L.Storage.get !== 'function' || !L.Storage.listener || typeof L.Storage.listener.follow !== 'function' || !L.Account || !L.Account.Permit) return;
  function scope() {
    var account = L.Storage.get('account', {}), profile = account && account.profile;
    return L.Account.Permit.sync && account && typeof account.token === 'string' && account.token && profile && (typeof profile.id === 'string' || typeof profile.id === 'number') ? JSON.stringify([account.token, String(profile.id)]) : '';
  }
  ['online_view', 'torrents_view'].forEach(function (field) {
    var send = L.Socket.send, origins = new Map(), removed = new Map(), generation = 0, cleaned = -1, area, previous;
    function primitive(value) { return typeof value === 'string' && value.length <= 10000 || typeof value === 'number' && Number.isFinite(value); }
    function values(value) { return Array.isArray(value) ? value.slice(-5000).filter(primitive) : []; }
    function present() { return new Set(values(L.Storage.get(field, []))); }
    function current() {
      var next = scope();
      if (next !== area) { area = next; previous = present(); removed.clear(); cleaned = -1; }
      return next;
    }
    function remember(map, value, record) {
      map.delete(value); map.set(value, record);
      // Native viewed history is capped at 5000; evicted metadata stays unknown.
      if (map.size > 5000) map.delete(map.keys().next().value);
    }
    current();
    L.Storage.listener.follow('change', function (event) {
      var area = current();
      if (event.name !== field) return;
      var next = new Set(values(event.value));
      if (area) next.forEach(function (value) { if (!previous.has(value)) remember(origins, value, {scope: area, generation: ++generation}); });
      previous = next;
    });
    L.Socket.send = function (method, data) {
      var params = data && data.params;
      if (method === 'storage' && params && params.name === field && params.id === null) {
        var area = current(), value = params.value, origin = origins.get(value);
        if (params.clean === true) {
          if (area) { removed.clear(); cleaned = generation; }
        } else if (primitive(value)) {
          if (params.remove === true) {
            if (area) remember(removed, value, true);
          } else {
            if (origin && origin.scope !== area) return;
            if (area && (removed.has(value) || origin && origin.generation <= cleaned)) {
              if (!present().has(value)) return;
              removed.delete(value);
            }
          }
        }
      }
      return send.apply(this, arguments);
    };
  });
  window.homelabCubViewedGuard = true;
})();
