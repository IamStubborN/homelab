(function (setTimeout, clearTimeout) {
  'use strict';
  // Use one overlay for provider and community timestamps, including late arrivals.
  if (window.homelabIntroSkip) return;
  var TIMEOUT = 6000, SHOWN = 6000, RETRY = 30000, GROWTH = 15000, HIT = 12 * 3600 * 1000, MISS = 6 * 3600 * 1000, LIMIT = 300, END = 86400, TAIL = 30;
  var INTRODB = 'https://api.theintrodb.org/v2/media', SKIPDB = 'https://api.skipdb.tv/api/segments', ANIZIP = 'https://api.ani.zip/mappings', ANISKIP = 'https://api.aniskip.com/v2/skip-times/';

  function install() {
    var L = window.Lampa;
    if (window.homelabIntroSkip || !L || !L.Player || !L.Player.listener || typeof L.Player.listener.follow !== 'function' ||
        typeof L.Player.play !== 'function' || typeof window.fetch !== 'function') return;
    var cache = {}, pending = {}, mal = {}, imdb = {};
    var boot = window.homelabBootstrap;
    var monitor = boot && boot.monitor && boot.monitor('intro-skip');
    if (monitor) { setTimeout = monitor.setTimeout; clearTimeout = monitor.clearTimeout; }
    var prefetch = null, active = null;
    window.homelabIntroSkip = {version: 7, lookup: lookup, cache: cache};

    function tmdbId(card) {
      if (!card || typeof card !== 'object') return 0;
      var source = card.source || 'tmdb', id = +(source === 'tmdb' || source === 'cub' ? card.id : card.tmdb_id);
      return id > 0 && id % 1 === 0 ? id : 0;
    }
    // Lampa also fills title and original_title on every series card, so only the series fields tell them apart.
    function serial(card) { return !!card && (!!card.name || !!card.original_name || card.number_of_seasons > 0); }
    function anime(card) {
      var genres = (card.genre_ids || []).concat((card.genres || []).map(function (genre) { return genre && genre.id; }));
      return genres.indexOf(16) >= 0 && (card.original_language === 'ja' || (card.origin_country || []).indexOf('JP') >= 0);
    }
    function number(value) { if (typeof value !== 'number' && typeof value !== 'string') return 0; value = +value; return value > 0 && value % 1 === 0 ? value : 0; }
    function target(data) {
      if (!data || typeof data !== 'object' || data.iptv) return null;
      var card = data.card, id = tmdbId(card), season = number(data.season), episode = number(data.episode);
      if (!id || !serial(card) || !season || !episode) return null;
      return {key: id + ':' + season + ':' + episode + ':' + (card.imdb_id || ''), id: id, season: season, episode: episode, anime: anime(card), imdb: card.imdb_id};
    }
    function cached(key) {
      var entry = cache[key];
      if (!entry) return undefined;
      if (Date.now() >= entry.until) { delete cache[key]; return undefined; }
      return entry.value;
    }
    function remember(key, value, ttl) {
      var keys = Object.keys(cache);
      if (keys.length >= LIMIT) keys.sort(function (a, b) { return cache[a].until - cache[b].until; }).slice(0, keys.length - LIMIT + 1).forEach(function (old) { delete cache[old]; });
      cache[key] = {value: value, until: Date.now() + (ttl || (value ? HIT : MISS))};
    }
    function get(job, url, done) {
      var controller = typeof AbortController === 'function' ? new AbortController() : null, finished = false;
      var complete = monitor && monitor.begin();
      var timer = setTimeout(function () { if (controller) controller.abort(); job.broken = true; finish(null); }, TIMEOUT);
      function finish(value) { if (finished) return; finished = true; clearTimeout(timer); if (complete) complete(); if (value == null) job.failed = true; done(value); }
      job.cancel.push(function () {
        if (finished) return;
        finished = true; clearTimeout(timer); if (complete) complete();
        if (controller) controller.abort();
      });
      window.fetch(url, controller ? {signal: controller.signal, credentials: 'omit'} : {credentials: 'omit'}).then(function (response) {
        // 404 is how a database says that it does not know the episode.
        if (!response.ok && response.status !== 404) job.broken = true;
        return response.ok ? response.json() : null;
      }).then(finish, function () { job.broken = true; finish(null); });
    }
    // Only the provider-specific parser may supply an open boundary.
    function span(start, end, scale) {
      if (typeof start !== 'number' || typeof end !== 'number') return null;
      start /= scale; end /= scale;
      return start >= 0 && end <= END && end - start >= 3 && !(start === 0 && end === END) ? {start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10} : null;
    }
    // TheIntroDB lists each kind as an array, SkipDB gives the best match of each kind or null.
    function timed(segments) {
      var skip = [];
      if (!segments || typeof segments !== 'object') return skip;
      ['recap', 'intro', 'credits', 'outro', 'preview'].forEach(function (name) {
        var tail = name === 'credits' || name === 'outro' || name === 'preview', list = segments[name];
        (Array.isArray(list) ? list : list ? [list] : []).forEach(function (item) {
          // An open start is only trusted for a recap; an open end only for the tail of the episode.
          if (!item || typeof item !== 'object' || (item.start_ms == null && name !== 'recap') || (item.end_ms == null && !tail)) return;
          var part = span(item.start_ms == null ? 0 : item.start_ms, item.end_ms == null ? END * 1000 : item.end_ms, 1000);
          if (part) { part.type = tail ? 'credits' : name; skip.push(part); }
        });
      });
      return skip;
    }
    function aniskip(answer) {
      var skip = [];
      (answer && answer.found && Array.isArray(answer.results) ? answer.results : []).forEach(function (item) {
        var interval = item && item.interval, part = interval && span(interval.startTime, interval.endTime, 1);
        if (!part || !/^(op|mixed-op|ed|mixed-ed|recap)$/.test(item.skipType)) return;
        part.type = item.skipType === 'recap' ? 'recap' : /ed$/.test(item.skipType) ? 'credits' : 'intro';
        skip.push(part);
      });
      return skip;
    }
    // AniSkip numbers episodes per MAL entry; ani.zip maps one TMDB show to one MAL entry with
    // TVDB numbering. Only an episode whose MAL number, season and episode all agree (the first
    // season of that entry) is safe to ask about: a guess would skip real content.
    function malEpisode(job, item, done) {
      function pick(map) {
        var key = map && map.id ? Object.keys(map.episodes).filter(function (name) {
          var episode = map.episodes[name];
          return episode && +episode.seasonNumber === item.season && +episode.episodeNumber === item.episode && +name === item.episode;
        })[0] : '';
        done(key && number(key) ? {id: map.id, episode: number(key)} : null);
      }
      if (mal[item.id] !== undefined) return pick(mal[item.id]);
      get(job, ANIZIP + '?themoviedb_id=' + item.id, function (answer) {
        var id = answer && answer.mappings && number(answer.mappings.mal_id);
        if (!answer) return done(null);
        mal[item.id] = id && answer.episodes && typeof answer.episodes === 'object' ? {id: id, episodes: answer.episodes} : null;
        pick(mal[item.id]);
      });
    }
    function cancelLookup(key) {
      var job = pending[key];
      delete pending[key];
      job.cancel.forEach(function (cancel) { cancel(); });
    }
    function aggregateBase() {
      var sync = window.HomelabSync, config = window.homelabSyncConfig;
      if (!config || config.timings !== 1 || !sync || typeof sync.url !== 'function') return '';
      return sync.url('/homelab-sync/timings');
    }
    function matches(answer, item) {
      return answer && (answer.tmdb_id == null || number(answer.tmdb_id) === item.id) &&
        (answer.season == null || number(answer.season) === item.season) &&
        (answer.episode == null || number(answer.episode) === item.episode);
    }
    function lookup(item, done) {
      var known = cached(item.key);
      if (known !== undefined) return done(known);
      if (pending[item.key]) return pending[item.key].waiting.push(done);
      var job = pending[item.key] = {waiting: [done], cancel: []};
      function finish(skip, from) {
        if (pending[item.key] !== job) return;
        var value = skip && skip.length ? {skip: skip, from: from} : null;
        cancelLookup(item.key);
        if (!job.failed) remember(item.key, value, job.empty ? RETRY : 0);
        job.waiting.forEach(function (fn) { fn(value, job.empty, job.broken); });
      }
      // TheIntroDB and SkipDB are asked together; the first in that order with timestamps wins.
      var answers = [undefined, undefined];
      function settle(index, skip) {
        answers[index] = skip || [];
        if (answers[0] && answers[0].length) return finish(answers[0], 'TheIntroDB');
        if (!answers[0] || !answers[1]) return;
        if (answers[1].length || !item.anime) return finish(answers[1], 'SkipDB');
        malEpisode(job, item, function (episode) {
          if (!episode) return finish(null);
          get(job, ANISKIP + episode.id + '/' + episode.episode + '?types[]=op&types[]=ed&types[]=recap&types[]=mixed-op&types[]=mixed-ed&episodeLength=0', function (answer) { finish(aniskip(answer), 'AniSkip'); });
        });
      }
      var base = aggregateBase();
      if (base) return imdbId(job, item, function (id) {
        var url = base + '&id=' + item.id + '&season=' + item.season + '&episode=' + item.episode +
          '&anime=' + (item.anime ? 1 : 0) + (id ? '&imdb=' + id : '') + '&duration=' + (item.duration || 0);
        get(job, url, aggregate);
      });
      function aggregate(answer) {
        if (!answer) return fallback();
        if (answer.version !== 1 || answer.id !== item.id || answer.season !== item.season ||
            answer.episode !== item.episode || !Array.isArray(answer.segments)) return finish(null);
        // TheIntroDB is device-only. Keep its results out of the server cache.
        // HTTP 200 with no segments also covers transient upstream failures.
        if (!answer.segments.length) { job.empty = true; return fallback(); }
        var parts = [];
        answer.segments.forEach(function (segment) {
          if (!segment || !/^(intro|recap|credits|postcredits)$/.test(segment.type)) return;
          // Lampac leaves default values out of its JSON: no start means the first second.
          var part = span(segment.start === undefined ? 0 : segment.start, segment.end, 1);
          if (!part) return;
          part.type = segment.type;
          if (typeof segment.source === 'string') part.source = segment.source;
          part.duration = answer.duration;
          part.trusted = segment.trusted === true && typeof answer.duration === 'number' && answer.duration > 0;
          parts.push(part);
        });
        // The server trims credits at the start of a confirmed scene. A separate
        // manual next-episode prompt can begin only after that scene has ended.
        var scene = parts.find(function (p) { return p.type === 'postcredits' && p.trusted; });
        if (scene && scene.end < answer.duration && parts.some(function (p) {
          return p.type === 'credits' && p.end === scene.start;
        })) parts.push({type: 'credits', start: scene.end, end: answer.duration});
        finish(parts, 'server');
      }
      function fallback() {
        get(job, introUrl(item), function (result) {
          var parts = matches(result, item) && timed(result) || [], credits = onlyCredits(parts);
          // A longer cut may bring server parts without credits: these are known already.
          if (credits.length) remember(creditsKey(item), credits);
          finish(parts, 'TheIntroDB');
        });
      }
      get(job, introUrl(item), function (answer) { settle(0, matches(answer, item) && timed(answer)); });
      imdbId(job, item, function (id) {
        if (!id) return settle(1, null);
        get(job, SKIPDB + '?imdb_id=' + id + '&season=' + item.season + '&episode=' + item.episode, function (answer) { settle(1, matches(answer, item) && (!answer.imdb_id || answer.imdb_id === id) && timed(answer.segments)); });
      });
    }
    function introUrl(item) { return INTRODB + '?tmdb_id=' + item.id + '&season=' + item.season + '&episode=' + item.episode; }
    function creditsKey(item) { return 'credits:' + item.id + ':' + item.season + ':' + item.episode; }
    function onlyCredits(parts) { return parts.filter(function (part) { return part.type === 'credits'; }); }
    // The server knows other parts of this episode but not its credits: TheIntroDB, which only a
    // device may ask, often does. The found parts are not kept waiting for it.
    function lookupCredits(item, done) {
      var key = creditsKey(item), known = cached(key);
      if (known !== undefined) return done(known);
      if (pending[key]) return pending[key].waiting.push(done);
      var job = pending[key] = {waiting: [done], cancel: []};
      get(job, introUrl(item), function (answer) {
        if (pending[key] !== job) return;
        cancelLookup(key);
        var parts = onlyCredits(matches(answer, item) && timed(answer) || []);
        var value = parts.length ? parts : null;
        remember(key, value, job.broken ? RETRY : 0);
        job.waiting.forEach(function (fn) { fn(value); });
      });
    }
    // SkipDB knows shows by IMDb id: the card's own, else Lampac's TMDB lookup, once per show.
    function imdbId(job, item, done) {
      function valid(id) { return typeof id === 'string' && /^tt\d{7,8}$/.test(id) ? id : ''; }
      if (valid(item.imdb)) return done(item.imdb);
      if (imdb[item.id] !== undefined) return done(imdb[item.id]);
      var sync = window.HomelabSync, url = sync && typeof sync.url === 'function' ? sync.url('/externalids') : '';
      if (!url) return done('');
      get(job, url + '&id=' + item.id + '&serial=1', function (answer) {
        var id = valid(answer && answer.imdb_id);
        if (id) imdb[item.id] = id;
        else job.failed = true;
        done(id);
      });
    }
    function usable(segments) { return segments && typeof segments === 'object' && Array.isArray(segments.skip) && segments.skip.length; }
    // Lampa 3.4 copies all segment arrays into the timeline at start. Its automatic
    // seek scans only skip and ad. A 'skiped' flag is lost when it remaps duration_ms,
    // so expose skip under a display-only name while it takes that copy.
    var staged;
    function restore() {
      var pending = staged;
      staged = null;
      if (pending && pending.work.segments === pending.copy) pending.work.segments = pending.original;
      return pending;
    }
    function stage(data) {
      if (!usable(data.segments) || !$ || !C || !C.add || !V || !V.video || !V.to || !L.Player.render) return;
      var original = data.segments;
      var copy = Object.assign({}, original, {skip: [], homelab: original.skip});
      // Android and URL launchers serialize before 'external'. Native Lampa
      // enumerates the arrays directly, so only JSON clients see the original.
      Object.defineProperty(copy, 'toJSON', {value: function () { return original; }});
      staged = {work: data, original: original, copy: copy};
      data.segments = copy;
    }
    function providerMode() {
      var sync = window.HomelabSync, prefs = sync && sync.preferences;
      if (prefs && prefs.get) {
        var mode = prefs.get('player_segments_skip', '');
        return typeof mode === 'string' ? mode : '';
      }
      return L.Storage && L.Storage.get && L.Storage.get('player_segments_skip', '');
    }
    function providerParts(segments, duration) {
      var parts = [], reference = Number(segments.duration_ms) / 1000;
      segments.skip.forEach(function (segment) {
        var part = segment && span(segment.start, segment.end, 1);
        if (!part || segment.skiped) return;
        part.type = part.start >= duration * 0.7 || part.end >= duration - 15 ? 'credits' :
          segment.type === 'recap' ? 'recap' : 'intro';
        part.duration = reference;
        part.trusted = reference > 0 && part.end <= duration / 2 && part.end - part.start <= 300;
        parts.push(part);
      });
      return parts;
    }
    function scope() {
      var sync = window.HomelabSync;
      return sync && typeof sync.scope === 'function' ? sync.scope() : '';
    }
    function cancelSession(keep) {
      restore();
      if (active) { clearTimeout(active.retry); clearTimeout(active.growth); }
      active = null; hide(); clearTimeout(prefetch); prefetch = null;
      Object.keys(pending).forEach(function (key) { if (!keep || keep.key !== key) cancelLookup(key); });
    }

    function automatic(value) {
      var sync = window.HomelabSync, prefs = sync && sync.preferences;
      if (prefs && prefs.get && prefs.set) {
        if (typeof value === 'boolean') prefs.set('intro_auto', value);
        return prefs.get('intro_auto', false) === true;
      }
      // A synchronization scope can contain an account identifier or token.
      var owner = scope();
      if (owner && (!L.Utils || !L.Utils.hash)) return false;
      var key = 'homelab_intro_auto_' + (owner ? L.Utils.hash(owner) : 'local');
      if (typeof value === 'boolean' && L.Storage && L.Storage.set) L.Storage.set(key, value);
      return !!(L.Storage && L.Storage.get && String(L.Storage.get(key, false)) === 'true');
    }
    if (L.SettingsApi && L.SettingsApi.addParam) L.SettingsApi.addParam({
      component: 'player', param: {type: 'button', name: 'homelab_intro_auto'},
      field: {name: 'Автопропуск заставок и повторов', description: 'Только для проверенных меток. На отмену есть 3 секунды. Метки от SkipDB, IntroDB, AniSkip и TheIntroDB. Если подключён Anime Skip, его метки доступны для ручного пропуска.'},
      onRender: function (item) {
        var label = window.jQuery('<div class="settings-param__value"></div>').appendTo(item);
        function update(enabled) { label.text(enabled ? 'Включён' : 'Выключен'); }
        update(automatic());
        item.on('hover:enter', function () { update(automatic(!automatic())); });
      }
    });

    var $ = window.jQuery, C = L.Controller, control = 'homelab_intro', prompt;
    if ($) $('<style>' +
      '.player-panel__timeline-segment--homelab{background:#a5d15f}' +
      '.homelab-intro{position:absolute;z-index:10;right:4%;bottom:18%;max-width:92%;min-height:44px;padding:.82em 1.24em;' +
      'border:1px solid rgba(255,255,255,.32);border-radius:.52em;font:inherit;font-weight:700;background:#20232b;color:#fff;' +
      'box-shadow:0 .3em 1.3em rgba(9,14,22,.55);cursor:pointer;overflow:hidden;opacity:.92;' +
      '-webkit-transform-origin:right bottom;transform-origin:right bottom;-webkit-transition:-webkit-transform .15s,bottom .3s;transition:transform .15s,bottom .3s}' +
      '.homelab-intro.focus,.homelab-intro:hover{background:#fbfaf7;color:#121419;opacity:1;-webkit-transform:scale(1.08);transform:scale(1.08)}' +
      // Above the open player panel, where Lampa puts its own skip button.
      '.player--panel-visible .homelab-intro{bottom:12em}' +
      '.homelab-intro__text{position:relative}' +
      '.homelab-intro__time{position:absolute;left:0;top:0;width:100%;height:100%;background:currentColor;opacity:.24;pointer-events:none;' +
      '-webkit-transform-origin:left center;transform-origin:left center;-webkit-animation:homelab-intro-time 6s linear both;animation:homelab-intro-time 6s linear both}' +
      '.homelab-intro--paused .homelab-intro__time{-webkit-animation-play-state:paused;animation-play-state:paused}' +
      '@-webkit-keyframes homelab-intro-time{from{-webkit-transform:scaleX(1)}to{-webkit-transform:scaleX(0)}}' +
      '@keyframes homelab-intro-time{from{transform:scaleX(1)}to{transform:scaleX(0)}}' +
      '</style>').appendTo('head');
    // One line per fact and playback in the player journal, so a missing button can be explained later.
    function log(state, name, fields, key) {
      var audio = L.HomelabGstAudio;
      key = name + ':' + key;
      if (!state || state.logged[key] || !audio || typeof audio.report !== 'function') return;
      state.logged[key] = true;
      try {
        audio.report(name, Object.assign({id: state.item.id, season: state.item.season, episode: state.item.episode}, fields), state.work);
      } catch (error) {}
    }
    function logTimings(state, from) {
      var text = state.parts.filter(function (part) { return !part.guess; }).map(function (part) {
        return part.type + ' ' + part.start + '-' + (part.end === END ? 'end' : part.end) + (part.source ? ' ' + part.source : '');
      }).join(', ') || 'none';
      log(state, 'skip-timings', {from: from, parts: text, length: state.duration}, from + text);
    }
    function logPrompt(state, part, how) {
      log(state, 'skip-prompt', {type: part.type, start: part.start, how: how, guess: part.guess}, part.type + part.start + how);
    }
    // Only for a segment whose button has not been on screen.
    function logMissed(state, part, why) {
      if (!part.dismissed && !state.logged['skip-prompt:' + part.type + part.start + 'shown'])
        log(state, 'skip-missed', {type: part.type, start: part.start, why: why}, part.type + part.start + why);
    }
    function controller() { return C && C.enabled && (C.enabled() || {}).name; }
    // The segment ran out under its button.
    function ended() {
      var video = prompt && V.video();
      if (video && live(prompt.state) && video.currentTime >= prompt.part.end) logPrompt(prompt.state, prompt.part, 'ended');
      hide();
    }
    function dismiss() {
      if (prompt) prompt.part.dismissed = true;
      hide();
    }
    // Out of the way, not refused: the open player panel brings it back.
    function tuck(how) {
      if (prompt) {
        prompt.part.tucked = true;
        logPrompt(prompt.state, prompt.part, typeof how === 'string' ? how : 'hidden');
      }
      hide();
    }
    function forward(command) {
      return function (event) {
        tuck();
        if (controller() === 'player') C.trigger(command, event);
      };
    }
    // Pausing keeps the prompt and stops its time.
    function playback(command) {
      var leave = forward(command);
      return function (event) {
        if (typeof V[command] !== 'function') return leave(event);
        V[command]();
      };
    }
    function panelOpen() {
      var panel = L.PlayerPanel;
      return !!(panel && panel.visibleStatus && panel.visibleStatus());
    }
    function beside(name) { return name === 'player' || name === 'player_panel' || name === 'player_rewind' || name === 'player_footer'; }
    if (C && C.add) C.add(control, {
      toggle: function () {
        if (!prompt) return;
        var root = L.Player.render();
        C.collectionSet(root);
        C.collectionFocus(prompt.button[0], root);
      },
      gone: function (to) {
        if (!prompt) return;
        prompt.part.manual = true;
        if (prompt.docked && beside(to)) return prompt.button.removeClass('focus');
        prompt.part.left = null;
        prompt.state.returnFocus = true;
        hide(true);
      },
      pause: playback('pause'), playpause: playback('playpause'), play: playback('play'), stop: forward('stop'),
      rewindBack: forward('rewindBack'), rewindForward: forward('rewindForward'),
      back: function () { if (prompt) logPrompt(prompt.state, prompt.part, 'refused'); dismiss(); }, left: tuck, right: tuck,
      up: function () {
        var docked = prompt && prompt.docked;
        tuck();
        if (!docked) L.PlayerPanel.toggle();
      },
      down: function () { tuck(); L.PlayerPanel.toggle(); }
    });
    // Lampa leaves the panel upwards to its own skip button only, so lead it to this one.
    function reach(name) {
      var api = (C.enabled() || {}).controller;
      if (!api || api.homelabIntro || typeof api.up !== 'function') return;
      var up = api.up;
      api.homelabIntro = true;
      api.up = function () {
        if (prompt && prompt.docked && (name === 'player_rewind' || L.PlayerPanel.render().hasClass('panel--norewind'))) return C.toggle(control);
        return up.apply(this, arguments);
      };
    }
    if (C && C.listener && C.listener.follow) C.listener.follow('toggle', function (event) {
      if (event.name === 'player_rewind' || event.name === 'player_panel') reach(event.name);
      if (!active) return;
      if (prompt && prompt.docked && event.name !== control && !beside(event.name)) hide(true);
      // A paused video may never emit another timeupdate after a menu closes.
      if (event.name === 'player' && active.returnFocus) {
        active.returnFocus = false;
        draw(active);
      } else if (event.name !== 'player' && beside(event.name)) draw(active, true);
    });
    if (L.PlayerPanel && L.PlayerPanel.listener && L.PlayerPanel.listener.follow) L.PlayerPanel.listener.follow('visible', function (event) {
      if (!active) return;
      if (event.status) draw(active, true);
      else if (prompt && prompt.docked) hide();
    });
    function hide(leaving) {
      if (!prompt) return;
      clearTimeout(prompt.timer);
      clearTimeout(prompt.clock);
      prompt.button.remove();
      prompt = null;
      if (!leaving && controller() === control) C.toggle('player');
    }
    function live(state) {
      if (active !== state || state.owner !== scope() || L.Player.playdata() !== state.work) return false;
      var current = target(state.work);
      return current && state.item.key === current.key &&
        (state.provider ? state.provider === state.work.segments && providerMode() !== 'none' : !usable(state.work.segments));
    }
    function load(state, duration, retrying) {
      clearTimeout(state.retry);
      var item = Object.assign({}, state.item);
      state.duration = item.duration = duration;
      if (duration) item.key += ':' + duration;
      state.request = item.key;
      lookup(item, function (value, empty, failed) {
        if (!live(state) || state.request !== item.key) return;
        if (!value) {
          setParts(state, []);
          logTimings(state, failed ? 'failed' : 'nobody');
          if (state.started) draw(state);
          if (empty && !retrying) state.retry = setTimeout(function () {
            if (live(state) && state.duration === duration) load(state, duration, true);
          }, RETRY);
          return;
        }
        setParts(state, value.skip.map(function (part) { return Object.assign({}, part); }));
        logTimings(state, value.from);
        if (value.from === 'server' && !value.skip.some(function (part) { return part.type === 'credits'; })) {
          state.asking = true;
          lookupCredits(item, function (credits) {
            state.asking = false;
            if (!credits || !live(state) || state.request !== item.key) return;
            if (credits.some(function (part) { return fits(part, V.video()); })) dropGuess(state);
            credits.forEach(function (part) {
              state.parts.push(carryRefusal(state, Object.assign({}, part, {source: 'TheIntroDB'})));
            });
            logTimings(state, value.from);
            if (state.started) draw(state);
          });
        }
        if (state.started) draw(state);
      });
    }
    // New timings for the same playback must not bring back what the viewer refused.
    function setParts(state, parts) {
      state.refused = state.refused.concat(state.parts.filter(function (part) { return part.dismissed || part.manual || part.tucked || part.left != null; }));
      parts.forEach(function (part) {
        state.refused.forEach(function (old) {
          if (old.type !== part.type || old.start >= part.end || part.start >= old.end) return;
          if (old.dismissed) part.dismissed = true;
          if (old.manual) part.manual = true;
          if (old.tucked) part.tucked = true;
          if (old.left != null) part.left = old.left;
        });
      });
      // A reload without usable credits keeps the guessed button and the remote on it.
      if (!parts.some(function (part) { return part.type === 'postcredits' || part.type === 'credits' && fits(part, V.video()); }))
        parts = parts.concat(state.parts.filter(function (part) { return part.guess; }));
      state.parts = parts;
    }
    function roundedDuration(seconds) { return Math.round(seconds * 10) / 10; }
    function fits(part, video) {
      if (!video || !isFinite(video.currentTime) || !isFinite(video.duration) || !(video.duration > 0)) return false;
      var tail = part.type === 'credits';
      // Credits may end at the rounded duration sent to the server. Keep seek targets strict.
      if (part.end > video.duration && !(tail && (part.end === END || part.end === roundedDuration(video.duration)))) return false;
      return tail ? part.start >= video.duration / 2 && part.start < video.duration : part.end - part.start <= video.duration / 2;
    }
    function within(part, video) { return video.currentTime >= part.start && video.currentTime < part.end; }
    function inside(part, video) { return fits(part, video) && within(part, video); }
    function dropGuess(state) {
      state.parts = state.parts.filter(function (part) {
        if (part.guess && (part.dismissed || part.tucked)) state.refused.push(part);
        return !part.guess;
      });
      if (prompt && prompt.part.guess) hide();
    }
    // Credits that arrive on their own must not bring back a button the viewer put away.
    function carryRefusal(state, part) {
      state.refused.forEach(function (old) {
        if (old.type !== part.type || old.start >= part.end || part.start >= old.end) return;
        if (old.dismissed) part.dismissed = true;
        if (old.tucked) part.tucked = true;
      });
      return part;
    }
    // Nobody marked the credits: offer the next episode for the last TAIL seconds. A GST playlist
    // grows while it encodes, so its end counts only after the length has stood still for a while.
    function guessTail(state, video) {
      if (!video) return;
      var length = video.duration, now = Date.now();
      // The end of a stream can trim its length a little: that is not growth.
      if (length < state.length && length >= state.length - 2) state.length = length;
      if (!(Math.abs(state.length - length) <= 0.5)) {
        state.length = length;
        state.steady = now;
        dropGuess(state);
      }
      if (!(length >= 300) || !(video.currentTime >= length - TAIL) || now - state.steady < 30000 || pending[state.request] || state.asking) return;
      if (state.parts.some(function (part) {
        // Past the last playlist item a scene after the credits must not lose the search button.
        if (part.type === 'credits' && !canNext() && !part.dismissed && video.currentTime >= part.end) return false;
        return part.type === 'credits' ? fits(part, video) : part.type === 'postcredits' && video.currentTime < part.end;
      })) return;
      if (!canNext() && !following(state)) return;
      var start = roundedDuration(length - TAIL);
      state.parts.push(carryRefusal(state, {type: 'credits', start: start, end: END, guess: true}));
    }
    function trusted(part, video) { return part.trusted && Math.abs(part.duration - video.duration) <= 2; }
    function autoEnabled(state) {
      var mode = state.provider && providerMode();
      return mode ? mode === 'auto' : automatic();
    }
    function canNext() {
      var list = L.PlayerPlaylist;
      return list && list.next && list.canNext && list.canNext();
    }
    function episodes(data, key) {
      var list = data && data[key] && data[key].episodes;
      return Array.isArray(list) ? list.filter(function (entry) { return entry && number(entry.episode_number); }) : [];
    }
    function aired(entry) {
      var now = new Date(), today = now.getFullYear() + '-' + ('0' + (now.getMonth() + 1)).slice(-2) + '-' + ('0' + now.getDate()).slice(-2);
      return /^\d{4}-\d{2}-\d{2}$/.test(entry.air_date || '') && entry.air_date <= today;
    }
    // The playlist holds only what this release or source has. Past its last item, the episode TMDB
    // lists next is offered once it has aired. Null while the answer is on its way, false for none.
    function following(state) {
      var item = state.item, card = state.work.card, api = window.HomelabSources;
      if (state.following !== undefined) return state.following;
      state.following = false;
      if (!card.name || card.id !== item.id || !api || typeof api.recover !== 'function' || !L.Api || typeof L.Api.seasons !== 'function' || !(item.season > 0)) return false;
      function ask(number, pick) {
        state.following = null;
        L.Api.seasons({id: item.id, source: 'tmdb'}, [number], function (data) {
          if (!live(state)) return;
          state.following = false;
          pick(episodes(data, number));
        });
      }
      function found(number, entry) {
        if (!entry || !aired(entry)) return;
        state.following = {season: number, episode: +entry.episode_number};
        guessTail(state, V.video());
        draw(state);
      }
      function at(list, episode) { return list.find(function (entry) { return +entry.episode_number === episode; }); }
      try {
        ask(item.season, function (list) {
          if (!at(list, item.episode)) return;
          if (list.some(function (entry) { return +entry.episode_number > item.episode; })) return found(item.season, at(list, item.episode + 1));
          ask(item.season + 1, function (next) { found(item.season + 1, at(next, 1)); });
        });
      } catch (error) { state.following = false; }
      return null;
    }
    // The picker keeps the voice; the source itself may have the episode too, so it is not excluded.
    function findFollowing(state) {
      var api = window.HomelabSources, work = state.work, audio = L.HomelabGstAudio, voice = '';
      if (work.homelab_online) voice = typeof api.sourceVoice === 'function' ? api.sourceVoice(work.homelab_online, work.card) : '';
      else if (audio && typeof audio.preferences === 'function') voice = ((audio.preferences(work) || {}).audio || {}).title || '';
      if (!api.recover(work, {position: 0, duration: 0, target: {card: work.card, season: state.following.season, episode: state.following.episode,
        homelab_track_preferences: {audio: {title: voice}}}}, false) && L.Noty) L.Noty.show('Не удалось открыть поиск следующей серии');
    }
    function valid(p) {
      return prompt === p && live(p.state) && inside(p.part, V.video());
    }
    function manual(p) {
      clearTimeout(p.timer);
      p.timer = null;
      p.text.text(p.label);
      if (p.docked || p.part.type === 'credits') return;
      // A short segment ends before the usual time: the strip must end with it.
      var video = V.video(), rest = Math.max(0, p.part.end - video.currentTime) * 1000 / (video.playbackRate || 1);
      if (p.part.left == null) p.part.left = p.part.shown = Math.min(SHOWN, rest);
      p.part.left = Math.min(p.part.left, rest);
      p.at = p.moved = Date.now();
      strip(p, p.part.shown || SHOWN, p.part.left);
      expire(p);
    }
    // The strip shrinks from right to left over the button.
    function strip(p, total, left) {
      if (p.strip) p.strip.remove();
      var delay = (left - total) / 1000 + 's', length = total / 1000 + 's';
      p.strip = $('<span class="homelab-intro__time" style="-webkit-animation-duration:' + length + ';animation-duration:' + length +
        ';-webkit-animation-delay:' + delay + ';animation-delay:' + delay + '"></span>').appendTo(p.button);
    }
    function expire(p) {
      if (prompt !== p) return;
      if (!valid(p)) return ended();
      // Only playback counts: a stalled stream is not paused, its time just stands still.
      var now = Date.now(), video = V.video();
      if (p.seen !== video.currentTime) { p.seen = video.currentTime; p.moved = now; }
      var paused = !!(video.paused || video.seeking || now - p.moved > 500);
      if (!p.paused && !paused) p.part.left -= now - p.at;
      p.at = now;
      if (p.paused !== paused) { p.paused = paused; p.button.toggleClass('homelab-intro--paused', paused); }
      // Taking the remote back closes the panel, so wait for one opened by mouse or touch.
      if (p.part.left <= 0 && !panelOpen()) return tuck(p.part.end - video.currentTime <= 0.5 ? 'ended' : 'expired');
      p.clock = setTimeout(function () { expire(p); }, p.part.left > 0 ? Math.min(p.part.left, 200) : 200);
    }
    // New timings or a seek back must not start a refused countdown again.
    function refuseAuto(p) { p.part.manual = true; manual(p); }
    function activate(p) {
      if (prompt !== p) return;
      if (!valid(p) || (p.scene && (V.video().currentTime >= p.to || !trusted(p.scene, V.video())))) return hide();
      if (p.timer) return refuseAuto(p);
      logPrompt(p.state, p.part, p.due ? 'auto' : 'pressed');
      dismiss();
      // Watching the scene is not a refusal of what comes after it.
      if (p.scene) p.part.dismissed = false;
      if (p.next) { if (canNext()) L.PlayerPlaylist.next(); }
      else if (p.find) findFollowing(p.state);
      else V.to(p.to);
    }
    function countdown(p) {
      if (prompt !== p) return;
      if (!valid(p)) return hide();
      var video = V.video();
      if (controller() !== control || !trusted(p.part, video) || video.paused || video.seeking || !autoEnabled(p.state)) return refuseAuto(p);
      var left = p.deadline - Date.now();
      if (left <= 0) { p.timer = null; p.due = true; return activate(p); }
      p.text.text('Автопропуск через ' + Math.ceil(left / 1000) + ' с · Отменить');
      p.timer = setTimeout(function () { countdown(p); }, Math.min(left, 1000));
    }
    function draw(state, dockOnly) {
      if (!$ || !L.Player.render || !V.video || !V.to) return hide();
      var video = V.video(), part = state.parts.find(function (p) {
        if (p.dismissed || p.type === 'postcredits' || !video || !within(p, video)) return false;
        if (fits(p, video)) return true;
        logMissed(state, p, 'length');
        return false;
      });
      if (part && !live(state)) logMissed(state, part, 'off');
      if (!part || !live(state)) return ended();
      var where = controller(), docked = panelOpen() && beside(where) && (part.tucked || where !== 'player');
      // The same segment from reloaded timings keeps its button and the remote on it.
      if (prompt && part.type !== 'credits' && prompt.part.type === part.type &&
          prompt.part.start === part.start && prompt.part.end === part.end) prompt.part = part;
      if (prompt && prompt.part === part && (!prompt.scene || video.currentTime < prompt.to) &&
          (where === control || prompt.docked === docked)) return;
      hide();
      if (!docked && (dockOnly || part.tucked || controller() !== 'player')) {
        if (!dockOnly && !part.tucked) logMissed(state, part, 'menu ' + controller());
        return;
      }
      var label = part.type === 'intro' ? 'Пропустить заставку' : 'Пропустить повтор', to = part.end, next = false, find = false;
      if (part.type === 'credits') {
        var scene = state.parts.find(function (p) {
          return p.type === 'postcredits' && trusted(p, video) && p.start > part.start && p.end > video.currentTime && p.end <= video.duration;
        });
        if (scene && scene.start <= video.currentTime) return;
        if (scene) { label = 'Сцена после титров'; to = scene.start; }
        else if (canNext()) { label = 'Следующая серия'; next = true; }
        else if (following(state)) { label = 'Найти следующую серию'; find = true; }
        else if (state.following === null) return;
        else return logMissed(state, part, 'no next episode');
      }
      var button = $('<button type="button" class="homelab-intro' + (docked ? ' homelab-intro--docked' : '') + ' selector"></button>').appendTo(L.Player.render());
      var text = $('<span class="homelab-intro__text"></span>').appendTo(button);
      var p = prompt = {state: state, button: button, text: text, docked: docked, paused: false, part: part, label: label, next: next, find: find, to: to, scene: scene};
      button.on('hover:enter', function () { activate(p); });
      logPrompt(state, part, 'shown');
      if (docked) return manual(p);
      var auto = !part.manual && part.type !== 'credits' && trusted(part, video) && autoEnabled(state);
      if (!auto) manual(p);
      C.toggle(control);
      if (auto && prompt === p) {
        p.deadline = Date.now() + 3000;
        strip(p, 3000, 3000);
        countdown(p);
      }
    }

    var boundSync, unsubscribeSync;
    function bindSync() {
      var sync = window.HomelabSync;
      if (!sync || boundSync === sync || typeof sync.subscribe !== 'function') return;
      if (typeof unsubscribeSync === 'function') unsubscribeSync();
      boundSync = sync;
      var profile = scope();
      unsubscribeSync = sync.subscribe(function () {
        var current = scope();
        if (sync === boundSync && profile !== current) { profile = current; cancelSession(); }
      });
    }
    bindSync();
    L.Player.listener.follow('create', function (event) {
      bindSync();
      var item = target(event && event.data);
      cancelSession(item);
      if (item) stage(event.data);
    });
    // The first fatal event can switch to a reserve source.
    var V = L.PlayerVideo, boundAudio, unsubscribeAudio;
    if (V && V.listener && typeof V.listener.follow === 'function') V.listener.follow('timeupdate', function (event) {
      var state = active;
      if (!state || !event || !(event.duration > 0) || !isFinite(event.duration)) return;
      state.started = true;
      // 'start' precedes PlayerVideo.url(), so the previous video's duration can
      // still be visible there. Wait for this player's own metadata.
      if (state.duration === undefined || (state.duration > 0 && Math.abs(state.duration - event.duration) > 2)) {
        // A GST playlist grows while it encodes ahead. Its timings stay, manual only (the cut no
        // longer matches), and are asked for again every GROWTH ms at most: the server drops an
        // intro that does not fit the length known so far, so waiting for the final one could miss it.
        var first = state.duration === undefined, grown = event.duration > state.duration;
        clearTimeout(state.retry);
        if (!grown) {
          clearTimeout(state.growth); state.growth = 0;
          hide();
          setParts(state, []);
          if (state.request && pending[state.request]) cancelLookup(state.request);
          state.request = '';
        }
        if (state.provider) {
          state.duration = event.duration;
          setParts(state, providerParts(state.provider, event.duration));
          logTimings(state, 'source');
        } else if (first || !grown) load(state, roundedDuration(event.duration));
        else {
          state.duration = roundedDuration(event.duration);
          if (!state.growth) state.growth = setTimeout(function () {
            state.growth = 0;
            if (live(state)) load(state, state.duration);
          }, GROWTH);
        }
      }
      guessTail(state, V.video && V.video());
      if (state.parts.length) draw(state);
    });
    if (V && V.listener && typeof V.listener.follow === 'function') V.listener.follow('error', function (event) {
      if (!active || !event || event.fatal === false) return;
      if (typeof L.Player.playdata === 'function' && L.Player.playdata() !== active.work) return;
      if (active.reserve && !active.work.url_reserve) { active.reserve = false; return; }
      var video = typeof V.video === 'function' && V.video();
      if (!active.work.url_reserve && (event.fatal === true || video && video.error)) cancelSession();
    });
    function bindAudio() {
      var audio = L.HomelabGstAudio;
      if (!audio || boundAudio === audio || typeof audio.subscribe !== 'function') return;
      if (typeof unsubscribeAudio === 'function') unsubscribeAudio();
      boundAudio = audio;
      unsubscribeAudio = audio.subscribe(function (event) {
        // HLS reports exhausted retries before Lampa switches to url_reserve.
        if (boundAudio === audio && active && event.work === active.work && event.type === 'failed' && !active.work.url_reserve) cancelSession();
      });
    }
    if (typeof window.addEventListener === 'function') window.addEventListener('homelab:audio-ready', bindAudio);

    // Look up the next episode while this one plays, so it starts without the wait.
    L.Player.listener.follow('destroy', function () { cancelSession(); });
    L.Player.listener.follow('external', function () { cancelSession(); });
    L.Player.listener.follow('start', function (data) {
      bindSync();
      var item = target(data), owner = scope(), imported = restore();
      cancelSession(item);
      if (!item) return;
      active = {work: data, item: item, owner: owner, reserve: !!data.url_reserve, parts: [], refused: [], logged: {}, provider: imported && imported.work === data && imported.original === data.segments ? data.segments : null};
      if (!active.provider && usable(data.segments)) active.duration = 0; // Native-only provider in unsupported players.
      else if (!active.provider && !aggregateBase()) load(active, 0);
      bindAudio();
      // Server results are keyed by actual duration. A duration-zero query cannot warm that cache.
      if (aggregateBase()) return;
      // Some providers set the playlist after 'start'.
      prefetch = setTimeout(function () {
        prefetch = null;
        if (!active || active.work !== data || scope() !== owner || aggregateBase()) return;
        var list = L.PlayerPlaylist && typeof L.PlayerPlaylist.get === 'function' ? L.PlayerPlaylist.get() : [];
        var next = (Array.isArray(list) ? list : []).find(function (entry) {
          return entry && number(entry.season) === item.season && number(entry.episode) === item.episode + 1;
        });
        var nextItem = next && target({card: next.card || data.card, season: next.season, episode: next.episode});
        if (nextItem && nextItem.id === item.id && !usable(next.segments)) lookup(nextItem, function () {});
      }, 20000);
    });
  }
  install();
  var listener = window.Lampa && window.Lampa.Listener;
  if (!window.homelabIntroSkip && listener && typeof listener.follow === 'function' && window.homelabIntroSkipPending !== listener) {
    window.homelabIntroSkipPending = listener;
    listener.follow('app', function (event) {
      if (event.type !== 'ready' || window.homelabIntroSkipPending !== listener) return;
      delete window.homelabIntroSkipPending;
      install();
    });
  }
})(setTimeout, clearTimeout);
