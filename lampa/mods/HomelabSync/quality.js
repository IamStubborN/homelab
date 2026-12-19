// Built by tools/build.cjs from src/homelab-sync/quality.js: edit the sources there and rebuild.
(function install() {
  'use strict';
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
  if (!window.appready) return whenReady('quality', install);
  // Sources often name a quality their stream does not have (a "4K" row that plays 720p). This keeps,
  // on the server and for every device, the height a manifest probe or a playback really showed for
  // a provider's voice on a title, and how often each provider claims more than it delivers.
  var L = window.Lampa, sync = window.HomelabSync;
  if (window.HomelabQuality || !L || !sync || !window.fetch || typeof Promise !== 'function') return;
  var HEIGHTS = [360, 480, 576, 720, 1080, 1440, 2160], cache = {}, TTL = 5 * 60000;
  // Quality labels and picture sizes, the same in every plugin.
  // "4K", "UHD", "1080p", "720i", "WEB-DL 2160p" → 2160, 1080, 720, 2160; anything else → 0.
  function qualityHeight(label) {
    var text = String(label || '');
    if (/\b(4k|uhd)\b/i.test(text)) return 2160;
    // «1080 серия» is an episode number, not a picture size.
    var match = /(?:^|\D)(2160|1440|1080|720|576|480|360)(?!(?:-?[яй])?\s*(?:серия|эпизод|выпуск|episode)(?!\s*\d{1,2}(?:\D|$)))(?:p|i|\D|$)/i.exec(text);
    return match ? +match[1] : 0;
  }
  // A decoded or announced picture size → its quality. Width first: cinema crops (1920x800) still count as 1080p.
  function pictureHeight(width, height) {
    var steps = [[3800, 2160], [2500, 1440], [1800, 1080], [1200, 720], [1000, 576], [800, 480]];
    for (var i = 0; i < steps.length; i++) if (width >= steps[i][0] || height >= steps[i][1] * 0.9) return steps[i][1];
    return width || height ? 360 : 0;
  }
  // 2160 → "4K", 1080 → "1080p", 0 → "".
  function qualityLabel(value) { return value === 2160 ? '4K' : value ? value + 'p' : ''; }
  // A TV page can name a studio on its button and repeat the same translation
  // (e.g. "Дубляж") across studios, or carry several translations under one button.
  function episodeFactVoice(voice, translate) {
    voice = String(voice || '').trim();
    translate = String(translate || '').trim();
    if (!translate || translate === voice) return voice;
    return (voice ? voice + ' · ' + translate : translate).slice(0, 200);
  }
  // Heights a provider page names for a file, best first: its quality map, a tag in its text, else maxquality.
  // Lampa's online screen moves the map to "qualitys" and leaves the first label in "quality".
  function listedQualities(file) {
    var map = [file.quality, file.qualitys].filter(function (value) { return value && typeof value === 'object'; })[0] || {};
    var found = Object.keys(map).map(qualityHeight).filter(Boolean);
    var named = qualityHeight(file.text || file.Title || file.title) || qualityHeight(file.info && file.info.quality);
    if (named) found.push(named);
    if (!found.length) {
      named = qualityHeight(file.maxquality) || qualityHeight(typeof file.quality === 'string' && file.quality) ||
        qualityHeight(file.translate) || qualityHeight(file.voice_name);
      if (named) found.push(named);
    }
    return found.filter(function (q, i) { return found.indexOf(q) === i; }).sort(function (a, b) { return b - a; });
  }
  function cardOf(movie) {
    if (!movie || !Number.isInteger(movie.id) || movie.id <= 0 || ['tmdb', 'cub'].indexOf(String(movie.source || 'tmdb')) < 0) return '';
    return (movie.name || movie.original_name ? 'tv_' : 'movie_') + movie.id;
  }
  // One row per provider voice and the quality its page names: two variants of one voice (4K and 1080p) stay apart.
  function key(provider, season, voice, claimed) { return String(provider || '').toLowerCase() + '|' + (season || 0) + '|' + String(voice || '').trim().toLowerCase() + '|' + (claimed || 0); }
  function evict(card) {
    var entry = cache[card];
    delete cache[card];
    if (entry && entry.abort) entry.abort.abort();
  }
  if (typeof sync.subscribe === 'function') sync.subscribe(function () {
    var scope = sync.scope();
    Object.keys(cache).forEach(function (card) { if (cache[card].scope !== scope) evict(card); });
  });
  function peek(movie) {
    var entry = cache[cardOf(movie)];
    return entry && entry.scope === sync.scope() && Date.now() - entry.at < TTL ? entry.promise : Promise.resolve(null);
  }
  function load(movie) {
    var card = cardOf(movie), url = card && sync.url('/homelab-sync/quality');
    if (!url) return Promise.resolve(null);
    var scope = sync.scope(), entry = cache[card];
    if (entry && entry.scope === scope && Date.now() - entry.at < TTL) return entry.promise;
    evict(card);
    var abort = window.AbortController ? new window.AbortController() : null, options = {cache: 'no-store'};
    if (abort) options.signal = abort.signal;
    var promise = fetch(url + '&card=' + encodeURIComponent(card), options).then(function (response) {
      if (!response.ok) throw new Error('quality'); return response.json();
    }).then(function (data) {
      if (!data || data.version !== 1 || typeof data.rows !== 'object' || typeof data.providers !== 'object') throw new Error('contract');
      if (!cache[card] || cache[card].promise !== promise || sync.scope() !== scope) return null;
      cache[card].abort = null;
      return data;
    }).catch(function () { if (cache[card] && cache[card].promise === promise) delete cache[card]; return null; });
    var keys = Object.keys(cache);
    if (keys.length >= 100) evict(keys[0]);
    cache[card] = {scope: scope, abort: abort, at: Date.now(), promise: promise};
    return promise;
  }
  // A provider claims more than it delivers on at least a third of at least three checked rows.
  function doubtful(data, provider) {
    var stats = data && data.providers && data.providers[String(provider || '').toLowerCase()];
    return !!stats && (stats.total || 0) >= 3 && (stats.inflated || 0) * 3 >= stats.total;
  }
  function rating(data, provider) {
    var stats = data && data.providers && data.providers[String(provider || '').toLowerCase()] || {};
    var total = stats.samples || 0, neutral = total < 3 || !(Date.now() - stats.at < 30 * 86400000);
    return {score: neutral ? 0 : stats.score || 0, neutral: neutral, total: total, successes: stats.successes || 0,
      startupMs: stats.startupMs == null ? null : stats.startupMs, stalls: stats.stalls || 0,
      errors: stats.errors || {source: 0, decode: 0}, at: stats.at || 0};
  }
  function fact(data, provider, season, voice, claimed) {
    var row = data && data.rows && data.rows[key(provider, season, voice, claimed)];
    return row && HEIGHTS.indexOf(row.height) >= 0 ? row : null;
  }
  function report(movie, provider, season, voice, claimed, measured, source, details) {
    var card = cardOf(movie), url = card && sync.url('/homelab-sync/quality');
    details = details || {};
    var failure = source === 'error' && measured === 0 && ['source', 'decode'].indexOf(details.error) >= 0;
    if (source === 'error' ? !failure : HEIGHTS.indexOf(measured) < 0) return;
    if (!url || typeof voice !== 'string' || voice.length > 200 || !/^[a-z0-9_.-]{1,80}$/i.test(provider || '')) return;
    var body = {version: 2, card: card, provider: provider, season: season || 0, voice: voice, claimed: HEIGHTS.indexOf(claimed) >= 0 ? claimed : 0, measured: measured, source: source};
    if (failure) body.error = details.error;
    if (Array.isArray(details.available)) body.available = details.available.filter(function (h, i, list) { return HEIGHTS.indexOf(h) >= 0 && list.indexOf(h) === i; });
    if (source === 'play') {
      body.selected = details.selected || 0;
      body.startupMs = details.startupMs;
      body.stalls = details.stalls || 0;
    }
    // Let existing readers finish. A late write cannot own a newer request.
    var entry = cache[card];
    fetch(url, {method: 'POST', cache: 'no-store', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}).then(function (response) {
      if (response.ok && entry && cache[card] === entry) return entry.promise.then(function () {
        if (cache[card] === entry) delete cache[card];
      });
    }).catch(function () {});
  }
  // Native online rows: the voice a row plays under, as the resume identity names it.
  function rowVoice(movie, file, choice) {
    var voice = String(file && file.voice_name || choice && choice.voice_name || '');
    if (movie && movie.name) return episodeFactVoice(voice, file && file.translate);
    return String(file && (file.translate || file.text) || '').trim().slice(0, 200) || voice;
  }
  function decorate(movie, provider, choice, file, html) {
    if (!html || typeof html.find !== 'function' || !file) return;
    var season = movie && movie.name ? file.season : 0;
    load(movie).then(function (data) {
      var listed = listedQualities(file)[0] || 0, known = fact(data, provider, season, rowVoice(movie, file, choice), listed), badge = html.find('.online-prestige__quality');
      if (!known || !badge.length) return;
      var claimed = Math.max(listed, qualityHeight(badge.text()));
      badge.text(qualityLabel(known.height) + (claimed > known.height ? ' · заявлено ' + qualityLabel(claimed) : ' ✓'))
        .attr('title', known.source === 'play' ? 'Качество по просмотру' : 'Качество проверено по потоку');
    });
  }
  // Playback: the largest decoded picture over 90 s of actual play, for the top quality the source
  // offered (a lower quality the user picked says nothing about the source). With an adaptive stream
  // only time on its top variant counts: on a slow network the player may never climb that far.
  var PLAYED = 90000, STEP = 5000, watch = null;
  function selectedTop(work) {
    if (work.homelab_selected && work.homelab_selected < Math.max(work.homelab_offered || 0, work.homelab_claimed || 0)) return false;
    var map = work.quality && typeof work.quality === 'object' ? work.quality : null, labels = map ? Object.keys(map) : [];
    if (!labels.length) return true;
    var top = labels.reduce(function (best, label) { return qualityHeight(label) > qualityHeight(best) ? label : best; }, labels[0]);
    var url = typeof work.url === 'string' ? work.url : '';
    var current = labels.filter(function (label) { return map[label] === url; })[0];
    // A url that matches no entry (a proxy, a switch inside the player) may be any quality.
    return labels.length === 1 || !!current && qualityHeight(current) >= qualityHeight(top);
  }
  function ready(state, video) {
    if (window.navigator && window.navigator.onLine === false) return false;
    if (!video || video.paused || video.seeking || video.ended || !selectedTop(state.work)) return false;
    if (video.readyState < 3 || !(video.videoHeight > 0)) {
      if (state.startupMs != null && !state.waiting) state.stalls++;
      state.waiting = true;
      return false;
    }
    if (state.startupMs == null) state.startupMs = Math.max(0, Math.min(300000, Date.now() - state.start));
    state.waiting = false;
    return true;
  }
  // An adaptive stream can start quickly on a low rendition. Only the time
  // spent on the highest rendition can certify a maximum, even on native HLS.
  function topVariant(work, video) {
    if (typeof work.homelab_levels === 'function') {
      try {
        var levels = work.homelab_levels();
        return levels && levels.top > 0 && levels.current >= levels.top;
      } catch (error) { return false; }
    }
    var adaptive = /\.(?:m3u8|mpd)|^blob:|mpegurl|dash\+xml/i;
    return !adaptive.test(work.url) && !adaptive.test(video.currentSrc) && !adaptive.test(video.src) && !adaptive.test(work.type);
  }
  function tick(state) {
    if (watch !== state) return;
    state.timer = setTimeout(function () { tick(state); }, STEP);
    if (!L.Player.opened() || L.Player.playdata() !== state.work) return stop(state);
    var video = L.PlayerVideo && typeof L.PlayerVideo.video === 'function' ? L.PlayerVideo.video() : null;
    if (!ready(state, video) || !topVariant(state.work, video)) return;
    state.played += STEP; state.best = Math.max(state.best, pictureHeight(video.videoWidth, video.videoHeight));
    if (state.played >= PLAYED) {
      stop(state);
      // The key and the verdict use the height the provider page named, as the picker sees it.
      report(state.work.card, state.online.provider, state.season, state.voice, state.work.homelab_claimed || 0, state.best, 'play', {
        available: state.work.homelab_available || listedQualities({quality: state.work.quality}), selected: state.work.homelab_selected,
        startupMs: state.startupMs, stalls: Math.min(100, state.stalls)
      });
    }
  }
  function stop(state) { if (state && watch === state) { clearTimeout(state.timer); watch = null; } }
  L.Player.listener.follow('start', function (work) {
    stop(watch);
    var online = work && work.homelab_online, movie = work && work.card;
    if (!online || !cardOf(movie) || !L.PlayerVideo) return;
    var voice = movie.name ? episodeFactVoice(online.voice, online.text) : online.text || online.voice;
    watch = {work: work, online: online, voice: String(voice || ''), season: movie.name ? work.season || 0 : 0, played: 0, best: 0, start: Date.now(), stalls: 0};
    var state = watch; state.timer = setTimeout(function () { tick(state); }, STEP);
  });
  L.Player.listener.follow('destroy', function () { stop(watch); });
  if (L.PlayerVideo && L.PlayerVideo.listener && typeof L.PlayerVideo.listener.follow === 'function') {
    L.PlayerVideo.listener.follow('timeupdate', function () {
      if (watch && L.Player.playdata() === watch.work && typeof L.PlayerVideo.video === 'function') ready(watch, L.PlayerVideo.video());
    });
    L.PlayerVideo.listener.follow('error', function (event) {
      var state = watch;
      if (!state || !event || !event.fatal || L.Player.playdata() !== state.work) return;
      stop(state);
      var video = typeof L.PlayerVideo.video === 'function' && L.PlayerVideo.video();
      // Code 2 is a network failure. Code 3 can mean a device codec issue.
      if (video && video.error && video.error.code === 3 && selectedTop(state.work))
        report(state.work.card, state.online.provider, state.season, state.voice, state.work.homelab_claimed || 0, 0, 'error', {error: 'decode'});
    });
  }
  window.HomelabQuality = {peek: peek, rating: rating, load: load, fact: fact, doubtful: doubtful, report: report, decorate: decorate, key: key};
})();
