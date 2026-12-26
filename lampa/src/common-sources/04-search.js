  // @include shared/rezka-title.js
  // ── Search: the catalog walk across providers (one closure, continued in 05 and 06) ──
  var UNNAMED = 'Без названия', NO_TORRENTS = 'Торрент-поиск недоступен', SEARCH_FRESH = 120000, SEARCH_TTL = 600000, RETRY = 60000, runningSearches = {}, searchCache = {keys: [], values: {}};
  // One search per profile, title, episode and torrent lane: the cache and a prefetched search share it.
  function searchKey(movie, selection, torrents) { return [sync.scope(), movie.name ? 'tv' : 'movie', movie.id, selection.season, selection.episode, torrents === false ? 0 : 1].join('|'); }
  function cachedSearch(key) {
    var entry = searchCache.values[key];
    return entry && Date.now() - entry.at < SEARCH_TTL ? entry : null;
  }
  // Each screen owns a subscription. Closing one cannot cancel another screen's identical search.
  function Search(movie, selection, changed, options) {
    options = options || {};
    var self = this, scope = sync.scope(), key, run, closed = false;
    var initial = {rows: [], errors: [], onlinePending: false, torrentPending: false, interrupted: false, providers: {total: 0, done: 0}};
    function update() { if (!closed) changed(self); }
    ['rows', 'errors', 'providers', 'cachedAt', 'onlinePending', 'torrentPending', 'interrupted'].forEach(function (name) {
      Object.defineProperty(self, name, {get: function () { return (run || initial)[name]; }});
    });
    this.follow = function (fn) { changed = fn; };
    this.alive = function () { return !closed && run && run.alive(); };
    this.found = function () { return run && run.rows.length ? run.found() : null; };
    this.checking = function () { return self.alive() ? run.checking() : 0; };
    this.probe = function (rows, lazy) { if (self.alive()) run.probe(rows, lazy); };
    this.voices = function (row) { return !closed && run.voices(row); };
    this.autoVoices = function (enabled, rows) { if (!closed && run) run.autoVoices(update, enabled, rows); };
    this.voiceProgress = function () { return run ? run.voiceProgress() : {done: 0, total: 0}; };
    this.resumeVoices = function () {
      if (!closed || !run) return;
      closed = false; run.listeners.push(update); run.resumeVoices();
    };
    this.activate = function () { if (self.alive()) { run.activate(); run.watch(); } };
    this.start = function () {
      if (run || closed) return;
      if (!scope || scope !== sync.scope() || !sync.url('/lite/events')) {
        closed = true;
        initial.errors.push('Профиль ещё не загружен. Повторите поиск позже');
        changed(self); return;
      }
      key = self.key = searchKey(movie, selection, options.torrents);
      run = runningSearches[key];
      if (run) {
        run.listeners.push(update);
        if (!options.warm) self.activate();
        update(); return;
      }
      run = runningSearches[key] = new SearchRun(movie, selection, function (session) {
        if (session.complete()) {
          session.unwatch();
          if (runningSearches[key] === session) delete runningSearches[key];
        }
        session.listeners.slice().forEach(function (fn) { fn(); });
      }, options);
      run.listeners = [update];
      run.start();
      // Individual fetches have timeouts, but a stalled callback can strand the whole run.
      // Bound the shared search (not each subscriber), leaving completed results on screen.
      run.watch();
    };
    this.cancel = function () {
      if (closed) return;
      closed = true; if (!run) return;
      run.listeners.splice(run.listeners.indexOf(update), 1);
      run.autoVoices(update, false);
      if (run.listeners.length) return;
      if (runningSearches[key] === run) delete runningSearches[key];
      run.cancel();
    };
  }
  function SearchRun(movie, selection, changed, options) {
    // The episode selector is mutable, including during cancellation of its previous search.
    selection = Object.assign({}, selection);
    movie = movieCard(movie); options = options || {};
    function titleLike(text) {
      var value = normalized(text);
      if (!value || ITEM_TAG.test(String(text).trim()) || /(?:^|\s)(?:19|20)\d\d(?:\s|$)/.test(value) || /(?:^|\s)(?:4k|4к|uhd|hdr|2160p?|1080p?|720p?|web ?dl|webrip|bdrip|hdrip)(?:\s|$)/.test(value)) return true;
      return [movie.title, movie.original_title, movie.name, movie.original_name].some(function (name) {
        var known = normalized(name); return known.length >= 3 && (value === known || value.indexOf(known + ' ') === 0);
      });
    }
    // Uploads (VK Видео and the like) label a file with the film's own name: "🎬Интерстеллар (2014) - 4K UHD".
    function namesFilm(text) {
      var value = ' ' + normalized(text) + ' ';
      return [movie.title, movie.original_title].some(function (name) { var known = normalized(name); return known.length >= 4 && value.indexOf(' ' + known + ' ') >= 0; });
    }
    // Two lanes: first pages of every provider go before alternate-voice pages, so all providers show up early.
    var self = this, scope = sync.scope(), alive = true, queue = [], voiceQueue = [], requests = [], timers = [], running = 0, discovered = {}, seenRows = {}, visited = {}, voicesSeen = {};
    var sourceCount = {}, deadline = Date.now() + 60000, pollUntil = 0, parserTimer, parserPending = false, started = false;
    var pendingBy = {}, runningBy = {}, finishedAt = null;
    this.rows = []; this.onlinePending = true; this.torrentPending = false; this.errors = []; this.interrupted = false; this.providers = {total: 0, done: 0};
    this.checking = function () { return alive ? probeQueue.length + probing : 0; };
    function live() { return alive && sync.scope() === scope; }
    var cacheKey = searchKey(movie, selection, options.torrents);
    var preparing = !!options.warm, preparedPages = 0, pendingPoll, staging = null, previousUrls, stale = null, failedProviders = {}, retrySoon = false;
    this.alive = live;
    this.complete = function () { return !preparing && !self.onlinePending && !self.torrentPending; };
    // Persist only in this page's memory. The resolver URLs never enter preferences or history.
    function remember() {
      if (!started || !self.complete() || self.interrupted || !alive) return;
      if (staging) {
        if (!self.errors.length) { self.rows = staging; self.cachedAt = null; }
        else probeUrls = previousUrls;
        previousUrls = null;
        staging = null;
      }
      if (stale) {
        // Rows nobody confirmed go only where their search, and their own provider, answered.
        var torrentsFailed = self.errors.indexOf(NO_TORRENTS) >= 0, onlineFailed = self.errors.length > (torrentsFailed ? 1 : 0), old = stale;
        self.rows = self.rows.filter(function (row) { return old.indexOf(row) < 0 || (row.kind === 'torrent' ? torrentsFailed : onlineFailed || failedProviders[row.provider]); });
        stale = null;
      }
      if (self.cachedAt != null || self.errors.length || finishedAt != null) return;
      if (searchCache.keys.indexOf(cacheKey) < 0) { searchCache.keys.push(cacheKey); if (searchCache.keys.length > 20) delete searchCache.values[searchCache.keys.shift()]; }
      finishedAt = Date.now();
      searchCache.values[cacheKey] = {at: finishedAt, rows: self.rows.slice(), urls: probeUrls, retrySoon: retrySoon};
    }
    var watchdog;
    this.unwatch = function () { clearTimeout(watchdog); watchdog = null; };
    this.watch = function () {
      // Warm searches may wait indefinitely for the viewer to open the picker.
      if (preparing || watchdog != null || !live() || self.complete()) return;
      watchdog = setTimeout(function () {
        if (!alive || self.complete()) return;
        var current = live();
        self.cancel();
        if (runningSearches[cacheKey] === self) delete runningSearches[cacheKey];
        if (!current) return;
        if (window.HomelabPlayerCare) window.HomelabPlayerCare.timeout();
        changed(self);
      }, 90000);
      timers.push(watchdog);
    };
    function notify() { if (live()) { remember(); changed(self); } }
    function later(fn, delay) { var timer = setTimeout(function () { if (live()) fn(); }, delay); timers.push(timer); }
    // Household quality log (HomelabSync): heights a probe or a playback really showed, per provider voice.
    var facts = null, Q = window.HomelabQuality && typeof window.HomelabQuality.load === 'function' ? window.HomelabQuality : null;
    function factSeason() { return movie.name ? selection.season : 0; }
    function known(row) {
      if (!facts || row.native || row.kind !== 'online') return;
      if (Q.rating) row.rating = Q.rating(facts, row.provider);
      var fact = Q.fact(facts, row.provider, factSeason(), row.factVoice || '', row.claimed || 0);
      if (fact && Array.isArray(fact.available)) row.available = heights(row.available.concat(fact.available));
      if (row.measured) {
        row.available = withLowerQualities(row.qualities, row.available);
        return;
      }
      if (fact && fact.height) measuredQualities(row, [fact.height], fact.source);
      else row.doubtful = !!row.claimed && Q.doubtful(facts, row.provider);
    }
    function loadFacts() {
      if (!Q) return;
      Q.load(movie).then(function (data) {
        if (!live() || !data) return;
        facts = data; self.rows.forEach(known);
        if (staging) staging.forEach(known);
        notify();
      }).catch(function () {});
    }
    this.found = function () { return {rows: self.rows.slice(), urls: probeUrls}; };
    // A manual refresh starts from the rows on screen: a new answer replaces its old row in place.
    function renew(row) {
      var index = stale ? self.rows.findIndex(function (entry) { return entry.key === row.key; }) : -1;
      if (index >= 0) self.rows[index] = row;
      return index >= 0;
    }
    function add(row) { if (!live() || seenRows[row.key]) return; seenRows[row.key] = true; known(row); if (!renew(row)) (staging || self.rows).push(row); if (!staging) notify(); return true; }
    function server(path) {
      var address = sync.url(path); if (!address) throw new Error('identity'); return new URL(address);
    }
    function address(raw, metadata) {
      var auth = server('/lite/events'), url = new URL(raw, auth.origin);
      // Identity/header material belongs only to this Lampac instance.
      if (url.origin !== auth.origin || !/^\/(?:lite\/|lifeevents$|externalids$)/.test(url.pathname)) throw new Error('origin');
      ['uid', 'token', 'account_email', 'profile_id'].forEach(function (key) { if (auth.searchParams.has(key)) url.searchParams.set(key, auth.searchParams.get(key)); });
      var uid = L.Storage.get('lampac_unic_id', ''), nws = L.Storage.get('lampac_nws_id', '');
      if (uid && !url.searchParams.has('uid')) url.searchParams.set('uid', uid);
      if (nws) url.searchParams.set('nws_id', nws);
      if (metadata) {
        var params = {id: movie.id, title: movie.title || movie.name || '', original_title: movie.original_title || movie.original_name || '', serial: movie.name ? 1 : 0,
          original_language: movie.original_language || '', year: String(movie.release_date || movie.first_air_date || '').slice(0, 4), source: movie.source || 'tmdb', clarification: 0, similar: false};
        ['imdb_id', 'kinopoisk_id', 'tmdb_id'].forEach(function (key) { if (movie[key]) params[key] = movie[key]; });
        if (movie.keywords && movie.keywords.results && movie.keywords.results.some(function (k) { return k.name === 'anime'; })) params.anime = 1;
        Object.keys(params).forEach(function (key) { url.searchParams.set(key, params[key]); });
      }
      return url.href;
    }
    // Keep cancellation in the race until the body is read. Some TV fetch
    // implementations ignore the signal once they have returned the headers.
    function fetchPage(url, headers, own, delay, timeout, read) {
      var abort = Abort(), timer = setTimeout(function () { abort.abort(); }, timeout);
      requests.push(abort);
      var fetching = new Promise(function (resolve, reject) {
        var wait;
        function start() {
          if (!live() || abort.signal.aborted) return reject(new Error('cancelled'));
          sourceFetch(url, {signal: abort.signal, credentials: own ? 'same-origin' : 'omit', cache: 'no-store', headers: headers}).then(function (response) {
            if (!live() || abort.signal.aborted) throw new Error('cancelled');
            return read(response, abort.signal);
          }).then(resolve, reject);
        }
        abort.signal.addEventListener('abort', function () { clearTimeout(wait); reject(new Error('cancelled')); }, {once: true});
        if (delay) wait = setTimeout(start, delay);
        else start();
      });
      return always(fetching, function () {
        clearTimeout(timer); requests = requests.filter(function (entry) { return entry !== abort; });
        // A probe may have stopped at headers or at its byte limit.
        abort.abort();
      });
    }
    function request(raw, metadata, timeout, provider) {
      if (!live()) return Promise.reject(new Error('cancelled'));
      var url;
      try { url = address(raw, metadata); } catch (error) { return Promise.reject(error); }
      var headers = {}, kit = L.Storage.get('kit_aesgcmkey', ''); if (kit) headers['X-Kit-AesGcm'] = kit;
      return fetchPage(url, headers, true, paced(provider), timeout || 8000, function (response) {
        if (!response.ok) throw new Error('request');
        return response.text();
      });
    }
    function fallback(source, label) {
      if (!label) retrySoon = true;
      add({key: 'source:' + source.key, kind: 'online', provider: source.key, providerName: source.name, voice: label || 'Выбрать в источнике', native: true, qualities: []});
    }
