// Homelab defaults injected into the generated Lampac Lampa bootstrap.
var lampainit_invc = window.homelabBootstrap || {};

(function () {
  'use strict';

  if (window.homelabBootstrap) return;
  window.homelabBootstrap = lampainit_invc;

  var readyForPlugins = false;
  var watchingPlayer = false;
  var playerRegistered = false;
  var torrentServerChecked = false;
  var checkingTorrentServer = false;

  function quietPluginSuccess() {
    var noty = Lampa.Noty, lang = Lampa.Lang;
    if (!noty || typeof noty.show !== 'function' || !lang || typeof lang.translate !== 'function' || noty.show.homelabQuietPluginSuccess) return;
    var show = noty.show;
    function quiet(text) {
      if (text === lang.translate('plugins_add_success')) return;
      return show.apply(this, arguments);
    }
    quiet.homelabQuietPluginSuccess = true;
    noty.show = quiet;
  }

  function configureTorrentPlayer() {
    var android = Lampa.Platform && Lampa.Platform.is('android');
    if (android && !playerRegistered && Lampa.Params && Lampa.Params.select) {
      playerRegistered = true;
      Lampa.Params.select('player_torrent', {
        inner: '#{settings_param_player_inner}', android: 'Android'
      }, 'android');
    }
    // Browser/embedded players need HLS for codecs unsupported by WebView.
    // Keep direct torrent streams for users choosing an external Android player.
    setChanged('torrserver_gts', !android || Lampa.Storage.field('player_torrent') === 'inner');
    if (!watchingPlayer && Lampa.Storage.listener) {
      watchingPlayer = true;
      Lampa.Storage.listener.follow('change', function (event) {
        if (event.name === 'player_torrent') configureTorrentPlayer();
      });
    }
    if (!android || Lampa.Storage.field('player_torrent') !== 'inner') {
      torrentServerChecked = false;
      return;
    }
    if (!readyForPlugins || torrentServerChecked || checkingTorrentServer ||
        !Lampa.Torserver || typeof Lampa.Torserver.connected !== 'function') return;
    torrentServerChecked = true;
    if (Lampa.Torserver.gstWork && Lampa.Torserver.gstWork()) return;
    // Saved torrent hashes skip Lampa's connection check. Discover GStreamer
    // once before playback, without repeatedly clearing TorServer's requests.
    checkingTorrentServer = true;
    Lampa.Torserver.connected(function () {
      checkingTorrentServer = false;
    }, function () {
      checkingTorrentServer = false;
    });
  }

  function setChanged(key, value) {
    var saved = Lampa.Storage.get(key, null);
    // Lampa may read a persisted scalar back as a string after a restart.
    if (saved == null || String(saved) !== String(value)) Lampa.Storage.set(key, value);
  }

  function migrateSettings() {
    var storage = Lampa.Storage;
    var version = Number(storage.get('homelab_settings_version', 0)) || 0;
    // In current Lampa remove() is for sync lists, erase() clears the scalar
    // in memory, localStorage and the IndexedDB reserve.
    var erase = storage.erase || storage.remove;
    if (version < 1 && erase) {
      ['prowlarr_url', 'prowlarr_key'].forEach(function (key) {
        if (storage.get(key, '') !== '') erase.call(storage, key);
      });
      storage.set('homelab_settings_version', 1);
    }
    // Once per device: seek by 10 s instead of Lampa's 20. A later choice in the player settings stays.
    if (version < 2) {
      storage.set('player_rewind', '10');
      storage.set('homelab_settings_version', 2);
    }
    // Once per device: no viewers' clips from Lampa's Shots over the player timeline.
    if (version < 3) {
      storage.set('shots_in_player', 'false');
      storage.set('homelab_settings_version', 3);
    }
  }

  var restored = {};
  var initializing = false;
  lampainit_invc.initializing = function () { return initializing; };
  function rememberFirstRunChoices() {
    var storage = Lampa.Storage;
    if (String(storage.get('lampac_initiale', 'false')) === 'true') return false;
    ['source', 'video_quality_default', 'proxy_tmdb', 'poster_size'].forEach(function (key) {
      // get() can return a cached default, value() reads the persisted choice.
      var value = storage.value ? storage.value(key) : storage.get(key, '');
      if (value !== '' && value != null) restored[key] = storage.get(key, '');
    });
    return true;
  }

  function applyRuntimeSettings() {
    quietPluginSuccess();
    // The reserve can contain a newer backup than the early localStorage view.
    var storageReady = readyForPlugins || !Lampa.Storage.task;
    if (storageReady) migrateSettings();
    var origin = window.location.origin;
    setChanged('torrserver_url', origin + '/torrserver');
    setChanged('internal_torrclient', true);
    setChanged('torrserver_use_link', 'one');
    setChanged('torrserver_savedb', true);
    setChanged('jackett_url', origin + '/jacred');
    setChanged('jackett_key', '');
    setChanged('parser_use', 'true');
    setChanged('parser_torrent_type', 'jackett');
    setChanged('parse_in_search', 'true');

    // Seed only missing preferences. HomelabSync owns subsequent profile changes.
    var defaults = {parse_timeout: '30', online_balanser: 'kinobase', video_quality_default: '2160'};
    if (storageReady) Object.keys(defaults).forEach(function (key) {
      if (Lampa.Storage.get(key, '') === '') Lampa.Storage.set(key, defaults[key]);
    });
    configureTorrentPlayer();
  }

  // Retired homelab plugins, the known obsolete third-party plugin host (the old malformed marker `la,padocker` never
  // matched a URL) and YummyAnime (1.3 MB from GitHub on every start, removed by the user's decision).
  function retired(plugin) {
    var url = plugin && plugin.url;
    if (typeof url !== 'string') return false;
    var origin = window.location.origin;
    return url.indexOf('stunnorm') !== -1 || [origin + '/plugins/homelab/chapter-gallery.js', origin + '/plugins/homelab/seek-previews.js',
      'https://yummyanime.github.io/yummy-lampa-plugin/stable/index.js'].indexOf(url) !== -1;
  }

  // Lampa reads its stored plugin list to load it before the registry is ready, so a retired entry left there by an
  // older client or a restored backup fails to load once (and says so) before installPlugins can remove it. Drop such
  // entries from storage on the first hook, ahead of that read.
  function dropRetiredFromStorage() {
    if (!Lampa.Storage || typeof Lampa.Storage.get !== 'function') return;
    var stored = Lampa.Storage.get('plugins', '[]');
    if (!Array.isArray(stored)) return;
    var kept = stored.filter(function (plugin) { return !retired(typeof plugin === 'string' ? {url: plugin} : plugin); });
    if (kept.length !== stored.length) Lampa.Storage.set('plugins', kept);
  }

  var extensions = {
    'account-sync': 'Account sync',
    'torrserver-audio': 'TorrServer audio tracks',
    'chapters': 'Главы',
    'trackpad': 'Жесты тачпада',
    'playback-status': 'Состояние воспроизведения',
    'intro-skip': 'Пропуск заставок'
  };

  // CUB's own plugin: the only place where Lampa shows the owner's collections. CUB serves and updates it.
  var collections = {url: 'https://cub.best/plugin/collections', status: 1, name: 'Коллекции', author: 'CUB'};

  // Only local managed scripts participate. Keep versions, path tokens,
  // account parameters and unknown query fields separate. Lampa generates
  // a fresh reset value on every call, even for the same plugin.
  function identify(raw) {
    if (typeof raw !== 'string') return;
    try {
      var url = new URL(raw, window.location.origin + '/');
      if (url.origin !== window.location.origin) return;
      var match = url.pathname.match(/^\/(privateinit|tracks|tmdbproxy|cubproxy|online|dorama|timecode|homelab-sync)(?:\.js|\/js\/.+)$/) ||
        url.pathname.match(/^\/plugins\/homelab\/(account-sync|torrserver-audio|chapters|trackpad|playback-status|intro-skip|common-sources|playlist-thumbnails)\.js$/);
      if (!match) return;
      url.hash = '';
      url.searchParams.delete('reset');
      if (url.searchParams.sort) url.searchParams.sort();
      var version = url.searchParams.get('v') || url.searchParams.get('version');
      var assets = window.homelabSyncConfig && window.homelabSyncConfig.assets;
      var known = assets && (version === assets.sources || version === assets.thumbnails);
      var safe = known && /^[a-f0-9]{1,32}$/.test(version) || /^\d{1,4}(?:\.\d{1,4}){0,3}$/.test(version);
      var script = {id: match[1], key: url.href, version: !version ? 'default' : safe ? version : 'custom'};
      if (script.id === 'common-sources' || script.id === 'playlist-thumbnails') {
        // online.js supplies a build stamp. Registered choices survive a new
        // build but apply only to the same origin, path and authorization.
        url.searchParams.delete('v');
        url.searchParams.delete('version');
        script.asset = url.href;
      }
      return script;
    } catch (e) { return; }
  }

  var loads = Object.create(null);
  var scheduled = Object.create(null);
  var guarded = {};
  lampainit_invc.diagnostics = function () {
    return Object.keys(loads).map(function (key) {
      var item = loads[key];
      return {id: item.id, version: item.version, result: item.result,
        durationMs: Math.max(0, (item.end || Date.now()) - item.start), repeats: item.repeats};
    });
  };

  // Opt in inside each plugin closure. Never replace the host's timers or fetch.
  // Counters describe work still awaited by that plugin, even on clients where
  // abort cannot stop the underlying transport. Do not retain request metadata.
  var monitors = Object.create(null);
  lampainit_invc.activeOperations = function () {
    return Object.keys(monitors).map(function (id) { return monitors[id].snapshot(); });
  };
  lampainit_invc.monitor = function (id, nativePending) {
    if (['common-sources', 'playback-status', 'torrserver-audio', 'intro-skip'].indexOf(id) < 0) return;
    if (monitors[id]) return monitors[id];
    var timers = [], requests = 0;
    function settled(timer) {
      var index = timers.indexOf(timer);
      if (index >= 0) timers.splice(index, 1);
    }
    function begin() {
      var pending = true;
      requests++;
      return function () {
        if (pending) requests--;
        pending = false;
      };
    }
    return monitors[id] = {
      snapshot: function () {
        return {id: id, timers: timers.length, requests: requests + (nativePending && nativePending() ? 1 : 0)};
      },
      setTimeout: function (callback, delay) {
        var timer = setTimeout(function () { settled(timer); callback(); }, delay);
        timers.push(timer);
        return timer;
      },
      clearTimeout: function (timer) { settled(timer); clearTimeout(timer); },
      begin: begin,
      fetch: function (url, options) {
        var result = window.fetch(url, options), signal = options && options.signal;
        var done = begin();
        if (signal && signal.aborted) done();
        else if (signal && signal.addEventListener) signal.addEventListener('abort', done, {once: true});
        function finish() {
          done();
          if (signal && signal.removeEventListener) signal.removeEventListener('abort', done);
        }
        result.then(finish, finish);
        return result;
      }
    };
  };

  function schedule(method, raw, script, pickerBatch) {
    var previous = loads[script.key];
    // Lampac's sequential fallback immediately follows Plugins.add and
    // uses bare registry URLs. Suppress only the matching scheduled copy.
    if (method === 'putScript' && scheduled[script.key]) {
      scheduled[script.key].repeats++;
      delete scheduled[script.key];
      return false;
    }

    // Only strip the exact Lampa addPluginParams suffix when looking up
    // a registry entry. Never use this reduced key for async requests.
    var original = raw.replace(/[?&](?:email=[^&]*&)?logged=(?:true|false)&reset=[^&]+&origin=[^&]*$/, '');
    var entry = original === raw ? script : identify(original) || script;
    var plugins = Lampa.Plugins;
    var pushed = method === 'putScriptAsync' && plugins && plugins.loaded &&
      plugins.loaded().indexOf(original) !== -1;
    if (previous && (previous.result === 'loaded' || previous.result === 'loading')) {
      if (pushed) scheduled[entry.key] = previous;
      previous.repeats++;
      return false;
    }
    script.start = Date.now();
    script.result = 'loading';
    script.repeats = previous ? previous.repeats + 1 : 0;
    loads[script.key] = script;
    var automatic = script.asset && pickerBatch && original === raw && !pushed;
    var registered = plugins && plugins.get && plugins.get().find(function (plugin) {
      if (!automatic && plugin.status != 0) return false;
      var saved = identify(plugin.url);
      return saved && (automatic ? saved.asset === script.asset : saved.key === entry.key);
    });
    if (registered) {
      script.result = registered.status == 0 ? 'disabled' : 'registered';
      script.end = script.start;
      return false;
    }
    if (pushed) scheduled[entry.key] = script;
    return true;
  }

  // Several native onerror handlers assign the same placeholder even when
  // the placeholder itself failed. Leave other errors and listeners alone.
  function guardImage(img) {
    if (!img || img.tagName !== 'IMG') return;
    var failed = img.onerror;
    if (typeof failed !== 'function' || failed.homelabImageGuard) return;
    function onError() {
      if (this.src === new URL('./img/img_broken.svg', document.baseURI).href) return;
      return failed.apply(this, arguments);
    }
    onError.homelabImageGuard = true;
    img.onerror = onError;
  }

  function guardImages() {
    if (typeof document === 'undefined') return;
    // Guard on the first error. A card may be removed before its fallback fails.
    if (!guarded.imageErrors && document.addEventListener) {
      guarded.imageErrors = true;
      document.addEventListener('error', function (event) { guardImage(event.target); }, true);
    }
    // Detached player footers never dispatch an error through document.
    var utils = Lampa.Utils, load = utils && utils.imgLoad;
    if (typeof load !== 'function' || guarded.imgLoad) return;
    guarded.imgLoad = true;
    utils.imgLoad = function (image) {
      var result = load.apply(this, arguments);
      guardImage(image && (image[0] || image));
      return result;
    };
  }

  function guardLoader(method) {
    var utils = Lampa.Utils;
    if (!utils || !utils[method] || guarded[method]) return;
    var load = utils[method];
    guarded[method] = true;
    utils[method] = function (items, complete, error, success, logs) {
      var pending = Object.create(null);
      // The flag stays set until completion. Scope the registry policy to
      // online.js's paired request so a concurrent native load can still run.
      var pickerBatch = method === 'putScriptAsync' && window.homelabSourcesLoading &&
        items.length === 2 && items.every(function (raw) {
          var script = identify(raw);
          return script && script.asset;
        });
      var keep = items.filter(function (raw) {
        var script = identify(raw);
        if (!script) return true;
        if (!schedule(method, raw, script, pickerBatch)) return false;
        pending[raw] = script;
        return true;
      });
      if (!keep.length && items.length) {
        if (complete) complete();
        return;
      }
      if (!Object.keys(pending).length) return load.call(this, keep, complete, error, success, logs);
      function finish(result, callback) {
        return function (url) {
          if (pending[url]) {
            pending[url].result = result;
            pending[url].end = Date.now();
          }
          if (callback) return callback.apply(this, arguments);
        };
      }
      return load.call(this, keep, complete, finish('error', error), finish('loaded', success), logs);
    };
  }

  function installPlugins() {
    var plugins = Lampa.Plugins;
    if (!plugins || typeof plugins.get !== 'function') return;
    var changed = false;
    plugins.get().slice().forEach(function (plugin) {
      if (!retired(plugin) || typeof plugins.remove !== 'function') return;
      plugins.remove(plugin);
      changed = true;
    });

    // Lampac owns built-ins and HomelabSync. Add only our extra entries.
    // Respect restored records, including disabled or explicitly pinned versions.
    Object.keys(extensions).forEach(function (id) {
      var existing = plugins.get().find(function (entry) {
        if (entry.url === window.location.origin + '/plugins/homelab/' + id + '.js') return true;
        var script = identify(entry.url);
        return script && script.id === id;
      });
      if (!existing) {
        plugins.add({url: window.location.origin + '/plugins/homelab/' + id + '.js',
          status: 1, name: extensions[id], author: 'Homelab'});
        changed = true;
      } else if (existing.status == 1 && plugins.push && plugins.loaded &&
          plugins.loaded().indexOf(existing.url) === -1 &&
          (!plugins.awaits || plugins.awaits().indexOf(existing.url) === -1)) {
        plugins.push(existing);
      }
    });
    // Any CUB mirror counts, and so does an entry disabled on this device.
    if (!plugins.get().some(function (entry) { return /\/plugin\/collections(?:[?#]|$)/.test(entry.url); })) {
      plugins.add(collections);
      changed = true;
    }
    if (changed && plugins.save) plugins.save();
  }

  lampainit_invc.appload = function appload() {
    guardImages();
    guardLoader('putScriptAsync');
    guardLoader('putScript');
    dropRetiredFromStorage();
    applyRuntimeSettings();

    // The first hook runs before Lampa opens its IndexedDB. Defer all plugin
    // writes until appready, while still applying playback/storage settings.
    if (!readyForPlugins) return;
    installPlugins();
  };

  // Lampac calls this hook after Lampa has initialized its database and
  // plugin registry. Reuse the idempotent setup so persisted settings and
  // plugins are applied at the correct lifecycle stage as well.
  lampainit_invc.appready = function appready() {
    readyForPlugins = true;
    var first = rememberFirstRunChoices();
    // HomelabSync may already be listening on a restored device. Neither
    // Lampac's temporary quality nor its restoration is a personal edit.
    initializing = true;
    try {
      lampainit_invc.appload();
    } finally {
      // Both hooks run synchronously. Release the guard even if Lampac
      // aborts startup before calling first_initiale.
      if (first) Promise.resolve().then(function () { initializing = false; });
      else initializing = false;
    }
  };

  // Lampac writes its own defaults *after* appready on a clean start.
  lampainit_invc.first_initiale = function first_initiale() {
    try {
      Object.keys(restored).forEach(function (key) { setChanged(key, restored[key]); });
      applyRuntimeSettings();
    } finally {
      restored = {};
      initializing = false;
    }
  };
})();
