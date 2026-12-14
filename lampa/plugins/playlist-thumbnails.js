// Built by tools/build.cjs from src/playlist-thumbnails.js: edit the sources there and rebuild.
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
  if (!window.appready) return whenReady('playlist', install);
  var L = window.Lampa, sync = window.HomelabSync;
  if (window.homelabPlaylistThumbnails || !L || !sync || !L.PlayerPlaylist || !L.PlayerPlaylist.listener || !L.Player || !L.Player.listener || !L.Api) return;
  if (![L.PlayerPlaylist.listener.follow, L.PlayerPlaylist.get, L.PlayerPlaylist.position, L.Player.listener.follow, L.Player.playlist, L.Player.playdata, L.Player.opened, L.Api.seasons, L.Api.img, sync.scope].every(function (fn) { return typeof fn === 'function'; })) return;
  // A still that arrives within FALLBACK_DELAY is painted directly (one native re-render, no backdrop flash).
  // LOOKUP_TIMEOUT is a safety net above Lampa's own 10 s TMDB request timeout; a still that still arrives later is applied.
  // Season maps expire (airing shows gain stills); misses retry sooner. Waiters per pending lookup are capped.
  var FALLBACK_DELAY = 1500, LOOKUP_TIMEOUT = 15000, MISS_TTL = 5 * 60 * 1000, HIT_TTL = 6 * 60 * 60 * 1000, LIMIT = 32, WAITERS = 8, MAX_PENDING = 4;
  var cache = {}, uses = 0, cacheScope = sync.scope(), generation = 0, paint, ready, delay;
  // Native set() reuses the same playlist on episode changes and image refreshes.
  // Never transfer its timelines to the profile that happens to be active at repaint.
  var owners = new WeakMap();
  function owned(list, scope) {
    if (!owners.has(list)) owners.set(list, scope);
    return owners.get(list) === scope;
  }
  function usable(value) { return typeof value === 'string' && !!value.trim() && !/(?:\/w\d+)?(?:null|undefined)(?:[?#].*)?$/i.test(value); }
  function image(path) { return typeof path === 'string' && /^\/[^/]/.test(path) && usable(path) ? L.Api.img(path, 'w300') : ''; }
  function live(playlist, scope, epoch) { return epoch === generation && sync.scope() === scope && L.Player.opened() && L.PlayerPlaylist.get() === playlist; }
  function repaint(playlist, scope, epoch) {
    clearTimeout(paint);
    paint = setTimeout(function () { if (live(playlist, scope, epoch)) L.Player.playlist(playlist); }, 0);
  }
  // Invalidates callbacks of the current playback; the metadata cache survives episode switches.
  function reset() { closeCinema(); generation++; clearTimeout(paint); clearTimeout(ready); clearTimeout(delay); }
  function forget() {
    Object.keys(cache).forEach(function (key) { clearTimeout(cache[key].timer); });
    cache = {}; cacheScope = sync.scope();
  }
  function tmdbId(card) {
    var source = card.source || 'tmdb', id = source === 'tmdb' || source === 'cub' ? card.id : card.tmdb_id;
    return typeof id === 'number' && id > 0 && id % 1 === 0 ? id : 0;
  }
  function evict() {
    var keys = Object.keys(cache).filter(function (key) { return cache[key].value; });
    if (Object.keys(cache).length < LIMIT || !keys.length) return;
    keys.sort(function (a, b) { return cache[a].used - cache[b].used; });
    clearTimeout(cache[keys[0]].timer); delete cache[keys[0]];
  }
  // Only persist TMDB paths, never signed provider URLs or the raw account scope.
  function localKey(name) {
    var scope = sync.scope() || (L.Timeline && L.Timeline.filename && L.Timeline.filename()) || '';
    var hash = 0;
    for (var i = 0; i < scope.length; i++) hash = (hash * 31 + scope.charCodeAt(i)) | 0;
    return 'homelab_playlist_' + name + '_' + hash;
  }
  function savedFrames() {
    try { return L.Storage.get(localKey('frames'), {}) || {}; } catch (_) { return {}; }
  }
  function remember(key, map) {
    try {
      var frames = savedFrames(), paths = {};
      Object.keys(map).forEach(function (num) {
        var path = map[num].still_path;
        if (typeof path === 'string' && /^\/[a-zA-Z0-9._-]+$/.test(path) && image(path)) paths[num] = path;
      });
      if (!Object.keys(paths).length) return;
      var merged = Object.assign({}, frames[key], paths);
      if (JSON.stringify(merged) === JSON.stringify(frames[key])) return;
      delete frames[key]; frames[key] = merged;
      while (Object.keys(frames).length > LIMIT) delete frames[Object.keys(frames)[0]];
      L.Storage.set(localKey('frames'), frames);
    } catch (_) {}
  }
  function protectedMode() {
    try { if (sync.preferences && sync.preferences.get) return !!sync.preferences.get('spoilers', false); } catch (_) {}
    try { return !!L.Storage.get(localKey('spoilers'), false); } catch (_) { return false; }
  }
  function saveMode(value) {
    try { if (sync.preferences && sync.preferences.set) return sync.preferences.set('spoilers', value); } catch (_) {}
    try { L.Storage.set(localKey('spoilers'), value); } catch (_) {}
  }
  // A timed-out lookup reports {} but keeps its
  // waiters, so a still that arrives later is still delivered.
  function wait(job, done, epoch) {
    // Waiters of an earlier playback can never paint again; drop them and keep only the newest few.
    job.waiters = job.waiters.filter(function (waiter) { return waiter.epoch === epoch; }).slice(1 - WAITERS);
    job.waiters.push({done: done, epoch: epoch});
  }
  function stills(id, number, done, epoch) {
    var key = id + ':' + number, job = cache[key];
    if (job && job.expires < Date.now()) { clearTimeout(job.timer); delete cache[key]; job = null; }
    if (job) {
      job.used = ++uses;
      if (!job.value || job.timedOut) wait(job, done, epoch);
      if (job.value) done(job.value);
      return;
    }
    // Do not queue all the seasons traversed during a fast scroll. The active
    // panel retries its latest focus when a slot is freed.
    if (Object.keys(cache).filter(function (name) { return !cache[name].value; }).length >= MAX_PENDING) return false;
    evict();
    job = cache[key] = {waiters: [], used: ++uses, expires: Infinity};
    wait(job, done, epoch);
    job.timer = setTimeout(function () {
      if (cache[key] !== job || job.value) return;
      job.value = {}; job.timedOut = true; job.expires = Date.now() + MISS_TTL;
      job.waiters.slice().forEach(function (waiter) { waiter.done(job.value); });
      if (cinema) cinema.retry();
    }, LOOKUP_TIMEOUT);
    function complete(map, found) {
      if (cache[key] !== job || (job.value && !job.timedOut)) return;
      clearTimeout(job.timer);
      if (found && cacheScope === sync.scope()) remember(key, map);
      job.value = map; job.timedOut = false; job.expires = Date.now() + (found ? HIT_TTL : MISS_TTL);
      job.waiters.splice(0).forEach(function (waiter) { waiter.done(map); });
      if (cinema) cinema.retry();
    }
    try {
      L.Api.seasons({id: id, source: 'tmdb'}, [number], function (data) {
        var season = data && data[number], map = {}, found = false;
        ((season && season.episodes) || []).forEach(function (episode) {
          var episodeNumber = episode && +episode.episode_number;
          if (episodeNumber > 0) {
            map[episodeNumber] = {still_path: episode.still_path, name: episode.name, runtime: episode.runtime};
            if (image(episode.still_path)) found = true;
          }
        });
        complete(map, found);
      });
    } catch (_) { complete({}, false); }
  }
  function cardOf(item, work) { return item.card && typeof item.card === 'object' ? item.card : work && work.card; }
  // Lampa also supplies episode coordinates on the timeline. Keep these reads
  // separate from the source objects, which native playback reuses on selection.
  function coordinate(entry, key) {
    if (!entry) return null;
    var value = entry[key] === undefined && entry.timeline ? entry.timeline[key] : entry[key];
    return value !== null && value !== '' && Number.isInteger(+value) && +value >= 0 ? +value : null;
  }
  // Display only. A missing season is different from season zero (specials).
  function episodeLabel(season, episode) {
    if (!/^\d+$/.test(episode) || +episode < 1) return '';
    return (/^\d+$/.test(season) ? 'S' + (+season) + ' ' : '') + 'E' + (+episode);
  }
  // Only a standalone label or a prefix followed by our title separator.
  // Never strip an unrelated number from an episode name.
  function episodePrefix(title) {
    if (typeof title !== 'string') return null;
    var match = /^(?:(?:[SСC](\d+)\s*(?:·\s*)?)?[EЕ](\d+)|(?:Сезон (\d+) · )?Серия (\d+)|Спецвыпуск (\d+)|(\d+) серия)(?: · |$)/i.exec(title);
    if (!match) return null;
    var season = match[1] || match[3];
    return {season: season ? +season : match[5] ? 0 : null, episode: +(match[2] || match[4] || match[5] || match[6]), name: title.slice(match[0].length)};
  }
  function titlePrefix(entry) {
    if (!entry) return null;
    var card = entry.card;
    if (card && (card.media_type === 'movie' || card.title && !card.name && !card.original_name && card.media_type !== 'tv')) return null;
    return episodePrefix(entry.title);
  }
  function seasonOf(entry) {
    var season = coordinate(entry, 'season');
    if (season !== null) return season;
    var prefix = titlePrefix(entry);
    return prefix ? prefix.season : null;
  }
  function episodeOf(entry) {
    var episode = coordinate(entry, 'episode');
    if (episode > 0) return episode;
    var prefix = titlePrefix(entry);
    return prefix ? prefix.episode : null;
  }
  function isEpisode(entry) { return seasonOf(entry) > 0 || episodeOf(entry) > 0; }
  function original(entry) {
    return usable(entry.thumbnail) && (!entry.homelab_thumbnail || entry.thumbnail !== entry.homelab_thumbnail_url) ? entry.thumbnail : '';
  }
  function assign(entry, url, type) {
    entry.thumbnail = entry.homelab_thumbnail_url = url;
    entry.homelab_thumbnail = type;
  }
  function backgrounds(entry, card, frames) {
    card = card || {};
    var number = seasonOf(entry);
    var season = number !== null && Array.isArray(card.seasons) && card.seasons.find(function (s) { return s && sameNumber(s.season_number, number); });
    var saved = frames[tmdbId(card) + ':' + number] || {};
    return [image(saved[episodeOf(entry)]), season && image(season.backdrop_path), season && image(season.poster_path),
      image(card.backdrop_path), card.background_image, image(card.poster_path), card.img].filter(usable);
  }
  // Writes known stills into every item of that season, replacing missing thumbnails and earlier
  // backdrop fallbacks, so later native sets already draw the right image. Returns changed items.
  function fill(playlist, id, number, map, work) {
    var changed = [];
    playlist.forEach(function (entry) {
      var card = entry && seasonOf(entry) === number && cardOf(entry, work), url;
      if (!card || typeof card !== 'object' || tmdbId(card) !== id) return;
      if (original(entry)) return;
      url = image((map[episodeOf(entry)] || {}).still_path);
      if (!url || entry.thumbnail === url) return;
      assign(entry, url, 'still'); changed.push(entry);
    });
    return changed;
  }
  function decorate(event) {
    if (!L.Player.opened()) return;
    if (cacheScope !== sync.scope()) { reset(); forget(); }
    var playlist = event.playlist, scope = cacheScope, epoch = generation;
    if (!Array.isArray(playlist) || L.PlayerPlaylist.get() !== playlist) return;
    var item = playlist[event.position + 1], work = L.Player.playdata();
    // On the last episode there is no Next card; stills still serve the list.
    if (!item) return listStills(playlist, playlist[event.position], work, scope, epoch);
    var season = seasonOf(item);
    if ((usable(item.thumbnail) && item.homelab_thumbnail !== 'fallback') || season === null || !episodeOf(item)) return;
    var card = cardOf(item, work);
    if (!card || typeof card !== 'object') return;
    var id = tmdbId(card), resolved = false, timer;
    function fallback() {
      if (!live(playlist, scope, epoch) || item.homelab_thumbnail || original(item)) return;
      var url = backgrounds(item, card, savedFrames())[0];
      if (!url) return;
      assign(item, url, 'fallback');
      repaint(playlist, scope, epoch);
    }
    if (!id) return fallback();
    stills(id, season, function (map) {
      resolved = true;
      if (!live(playlist, scope, epoch)) return;
      var changed = fill(playlist, id, season, map, work);
      if (item.homelab_thumbnail !== 'still') return fallback();
      clearTimeout(timer);
      if (changed.indexOf(item) >= 0) repaint(playlist, scope, epoch);
    }, epoch);
    if (!resolved) timer = delay = setTimeout(fallback, FALLBACK_DELAY);
  }
  function listStills(playlist, item, work, scope, epoch) {
    var season = seasonOf(item), card = season !== null && isEpisode(item) && cardOf(item, work), id = card && typeof card === 'object' ? tmdbId(card) : 0;
    if (!id || playlist.every(function (entry) { return !entry || seasonOf(entry) !== season || usable(entry.thumbnail); })) return;
    stills(id, season, function (map) {
      if (live(playlist, scope, epoch) && fill(playlist, id, season, map, work).length) repaint(playlist, scope, epoch);
    }, epoch);
  }
  // The native playlist is a Select of the playlist items. Each row gets its
  // saved progress (live for the current one), a watched mark and «Сейчас».
  // Time left as short Russian copy: "осталось 1 ч 5 мин".
  function remaining(position, duration) {
    var rest = Math.max(0, duration - position), minutes = Math.round(rest / 60);
    if (rest < 60) return 'осталось меньше минуты';
    if (minutes < 60) return 'осталось ' + minutes + ' мин';
    return 'осталось ' + Math.floor(minutes / 60) + ' ч' + (minutes % 60 ? ' ' + minutes % 60 + ' мин' : '');
  }
  function progress(entry) {
    var playing = false, road = entry.timeline && typeof entry.timeline === 'object' ? entry.timeline : {}, video, time = +road.time || 0, duration = +road.duration || 0;
    if (entry.selected && L.PlayerVideo && typeof L.PlayerVideo.video === 'function') {
      video = L.PlayerVideo.video();
      if (video && video.duration > 0 && isFinite(video.currentTime)) { time = video.currentTime; duration = video.duration; playing = true; }
    }
    // A native manual watch mark can have percent 95 and time zero before
    // the provider fills in duration. Live video, including a restart, wins.
    var percent = duration > 0 && (playing || time > 0) ? time / duration * 100 : +road.percent || 0;
    return {percent: Math.round(Math.max(0, Math.min(100, percent)) * 10) / 10, time: time, duration: duration};
  }
  function mark(row, entry, state, current) {
    if (!row || typeof row.find !== 'function' || !entry || typeof entry !== 'object') return;
    var $ = window.$, done = !current && state.percent >= 90;
    var title = row.find('.selectbox-item__title'), icon = row.find('.selectbox-item__icon'), host = icon.length ? icon : null;
    row.addClass('homelab-playlist-item');
    if (current) row.addClass('homelab-playlist-item--current');
    if (done) row.addClass('homelab-playlist-item--watched');
    var text = current ? (state.duration > 0 ? remaining(state.time, state.duration) : '') : done ? 'Просмотрено' : state.percent > 1 ? (state.duration > 0 ? remaining(state.time, state.duration) : Math.round(state.percent) + '%') : '';
    var line = $('<div class="homelab-playlist-state"></div>');
    if (current) line.append($('<span class="homelab-playlist-now"></span>').text('Сейчас'));
    if (text) line.append($('<span></span>').text(current ? (text ? ' ' + text : '') : text));
    if (current || text) title.after(line);
    if (current || !done && state.percent > 1) {
      var bar = $('<div class="homelab-playlist-bar"><div></div></div>');
      bar.find('div').css('width', state.percent + '%');
      if (host) host.append(bar); else line.after(bar);
    }
    if (done && host) host.append($('<div class="homelab-playlist-done"></div>'));
  }
  if (window.$ && typeof window.$ === 'function') {
    window.$('head').append(window.$('<style></style>').text(
      '.selectbox.homelab-playlist .selectbox__layer{background:linear-gradient(90deg,transparent 25%,rgba(8,10,14,.45));backdrop-filter:none;-webkit-backdrop-filter:none}' +
      '.selectbox.homelab-playlist .selectbox__content{width:38em;max-width:48vw;height:100%;max-height:100%;border-radius:0;background:linear-gradient(150deg,#202836,#0d0f13 42%);color:#fafafa}' +
      '@media(max-width:480px){.selectbox.homelab-playlist .selectbox__content{left:auto;right:0}.selectbox.homelab-playlist .selectbox__body{max-height:75vh!important}}' +
      '.homelab-playlist .selectbox__head{padding:1em 1.3em .6em;display:block}' +
      '.homelab-playlist .selectbox__title{text-align:left;font-size:1.35em;font-weight:600}' +
      '.homelab-playlist-controls{font-size:.88em;margin-top:.65em}' +
      '.homelab-playlist-controls .selector{display:block;padding:.42em .8em;border-radius:.55em;background:rgba(255,255,255,.09);margin:.3em 0;cursor:pointer}' +
      '.homelab-playlist .homelab-playlist-item{display:flex;align-items:center;padding:.65em .8em;margin:.2em .6em;border-radius:.65em;box-sizing:border-box;font-size:1em}' +
      '.homelab-playlist .homelab-playlist-item--current{background:rgba(255,255,255,.12)}' +
      '.homelab-playlist .homelab-playlist-item.focus,.homelab-playlist-controls .selector.focus{background:#fff;color:#0d0f13}' +
      '.homelab-playlist .homelab-playlist-item .selectbox-item__icon{position:relative;flex:0 0 9.6em;width:9.6em;height:5.4em;margin-right:1em;border-radius:.5em;overflow:hidden;background:linear-gradient(140deg,#414758,#171c25)}' +
      '.homelab-playlist-item .selectbox-item__icon:before{content:"▶";position:absolute;left:45%;top:37%;color:rgba(255,255,255,.5)}' +
      '.homelab-playlist-item.homelab-playlist-mask .selectbox-item__icon:before{content:"•••";left:40%}' +
      '.homelab-playlist-item .selectbox-item__icon>img.homelab-playlist-image{position:absolute;left:0;top:0;width:100%;height:100%;max-width:none;max-height:none;object-fit:cover}' +
      '.homelab-playlist-image:not([src]),.player-next.homelab-playlist-mask .player-next__episode-title,.player-next.homelab-playlist-mask .player-next__thumbnail{display:none}' +
      '.homelab-playlist .selectbox-item__icon+div{min-width:0}' +
      '.homelab-playlist .selectbox-item__title{font-size:1.06em;line-height:1.2;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}' +
      '.homelab-playlist-meta{font-size:.85em;margin-top:.35em;opacity:.76}' +
      '.homelab-playlist-meta:empty{display:none}' +
      '.homelab-playlist-bar,.homelab-playlist-done{z-index:1}' +
      '@media(max-width:900px){.selectbox.homelab-playlist .selectbox__content{max-width:68vw}}' +
      '@media(max-width:540px){.selectbox.homelab-playlist .selectbox__content{max-width:95vw}.homelab-playlist .homelab-playlist-item .selectbox-item__icon{flex-basis:7.2em;width:7.2em;height:4.05em;margin-right:.65em}.homelab-playlist .homelab-playlist-item{font-size:.9em}}' +
      '.homelab-playlist-item.homelab-playlist-item--current.selected::after{display:none}' +
      '.homelab-playlist-item.selected:not(.nomark){padding-right:2em}' +
      '.homelab-playlist-item--watched .selectbox-item__title{opacity:.6}' +
      '.homelab-playlist-state{font-size:.85em;margin-top:.35em;opacity:.75}' +
      '.homelab-playlist-now{display:inline-block;padding:.1em .5em;border-radius:.3em;background:#fff;color:#000;font-size:.85em;margin-right:.3em}' +
      '.homelab-playlist-item.focus .homelab-playlist-now{background:#000;color:#fff}' +
      '.homelab-playlist-bar{height:.25em;margin-top:.5em;border-radius:1em;background:rgba(255,255,255,.3);overflow:hidden}' +
      '.selectbox-item__icon .homelab-playlist-bar{position:absolute;left:.35em;right:.35em;bottom:.35em;margin:0;width:auto;height:.25em}' +
      '.homelab-playlist-bar div{height:100%;background:#fff;border-radius:1em}' +
      '.homelab-playlist-done{position:absolute;top:.3em;right:.3em;width:1.3em;height:1.3em;border-radius:50%;background:rgba(0,0,0,.65)}' +
      '.homelab-playlist-done:after{content:"";position:absolute;left:.47em;top:.25em;width:.3em;height:.6em;border-right:.15em solid #fff;border-bottom:.15em solid #fff;-webkit-transform:rotate(45deg);transform:rotate(45deg)}'
    ));
  }
  // The native Select binds thumbnail URLs eagerly and capitalizes titles in place.
  // Project only its display fields. OK must return the original object, including
  // function-valued URLs, callback, timeline and the source-specific play options.
  var cinema;
  function closeCinema() {
    if (!cinema) return;
    clearTimeout(cinema.timer);
    if (cinema.observer) cinema.observer.disconnect();
    if (cinema.html) cinema.html.removeClass('homelab-playlist');
    if (cinema.controls) cinema.controls.remove();
    cinema = null;
  }
  function prepare(active) {
    var list = active.items, work = L.Player.playdata(), select = active.onSelect;
    var index = currentIndex(list, work), scope = sync.scope(), epoch = generation;
    if (index < 0) index = L.PlayerPlaylist.position();
    var rows = [], seasons = [], requested = {}, frames = savedFrames(), hidden = protectedMode();
    var personal = owned(list, scope), focus = index, waiting = false;
    var panel = cinema = {active: active, mount: mount, retry: function () {
      if (!waiting || panel.timer) return;
      panel.timer = setTimeout(function () {
        panel.timer = null;
        if (valid()) near(focus);
      }, 0);
    }};
    function valid() { return cinema === panel && live(list, scope, epoch); }
    function render(row) {
      var entry = row.entry, episode = episodeOf(entry) || row.index + 1;
      var season = row.season, meta = row.metadata || {};
      var label = row.episodic ? episodeLabel(season, episode) : '';
      var mask = row.episodic && hidden && !row.current && row.state.percent < 90;
      var prefix = row.episodic && titlePrefix(entry);
      var name = prefix && prefix.episode === episode && (prefix.season === null || prefix.season === season) ? prefix.name : String(entry.title || '');
      var duration = row.state.duration || +entry.duration || +meta.runtime * 60;
      row.title.text(mask ? label : name || meta.name || label);
      var detail = row.title.text() === label ? '' : label;
      if (duration > 0 && isFinite(duration)) detail += (detail ? ' · ' : '') + Math.ceil(duration / 60) + ' мин';
      row.meta.text(detail);
      row.node.toggleClass('homelab-playlist-mask', mask);
      if (!row.loaded) return;
      row.urls = mask ? [] : [original(entry), image(meta.still_path), entry.homelab_thumbnail === 'still' && entry.thumbnail]
        .concat(backgrounds(entry, row.card, frames)).filter(function (url, i, all) {
          return usable(url) && all.indexOf(url) === i && row.failed.indexOf(url) < 0;
        });
      nextImage(row);
    }
    function nextImage(row) {
      var url = row.urls.shift();
      if (!url) row.img.removeAttr('src');
      else if (row.img.attr('src') !== url) row.img.attr('src', url);
    }
    function load(row) {
      if (!row) return;
      if (!row.loaded) { row.loaded = true; render(row); }
      if (!row.key || requested[row.key] || (hidden && !row.current && row.state.percent < 90)) return;
      requested[row.key] = true;
      var accepted = stills(tmdbId(row.card), row.season, function (map) {
        if (!valid()) return;
        // Keep only matching episodes on the panel. Full maps belong to the bounded cache.
        rows.forEach(function (other) {
          if (other.key !== row.key) return;
          other.metadata = map[episodeOf(other.entry)];
          if (other.loaded) render(other);
        });
      }, epoch);
      if (accepted === false) { delete requested[row.key]; waiting = true; }
    }
    var seasonIndex = 0, jump;
    function near(i) {
      focus = i; waiting = false;
      load(rows[i]);
      for (var n = 1; n <= 4; n++) { load(rows[i + n]); load(rows[i - n]); }
      if (jump && rows[i]) {
        for (var j = 0; j < seasons.length; j++) if (seasons[j].index <= i) seasonIndex = j;
        jump.text('К сезону ' + seasons[(seasonIndex + 1) % seasons.length].season + '  ↓');
      }
    }
    function mount(html) {
      panel.html = html.addClass('homelab-playlist');
      var $ = window.$, head = html.find('.selectbox__head');
      panel.controls = $('<div class="homelab-playlist-controls"></div>');
      head.append(panel.controls);
      var toggle = $('<div class="selector homelab-playlist-spoilers"></div>');
      function caption() { toggle.text('Скрывать спойлеры · ' + (hidden ? 'Вкл' : 'Выкл')); }
      caption();
      panel.preference = function (value) {
        if (hidden === value || !valid()) return;
        hidden = value; caption();
        rows.forEach(render);
        near(focus);
      };
      panel.controls.append(toggle.on('hover:enter', function () {
        if (!valid()) return;
        panel.preference(!hidden);
        saveMode(hidden); maskNext(hidden);
      }));
      if (seasons.length > 1) {
        jump = $('<div class="selector homelab-playlist-season"></div>');
        panel.controls.append(jump.on('hover:enter', function () {
          if (valid()) L.Controller.collectionFocus(seasons[(seasonIndex + 1) % seasons.length].node, html);
        }));
      }
      if (window.IntersectionObserver) {
        panel.observer = new window.IntersectionObserver(function (entries) {
          if (!valid()) return;
          entries.forEach(function (item) { if (item.isIntersecting) load(rows[item.target.homelabIndex]); });
        }, {root: html.find('.selectbox__body')[0], rootMargin: '100px'});
        rows.forEach(function (row) { panel.observer.observe(row.node[0]); });
      }
      near(index);
    }
    active.homelab_playlist = true;
    active.items = list.map(function (entry, i) {
      if (personal) entry.selected = i === index;
      return {title: '', icon: '', template: 'selectbox_icon', selected: personal && i === index, number: i};
    });
    active.onSelect = function (item, node) {
      if (!live(list, scope, epoch)) return;
      if (!personal) {
        if (active.onBack) active.onBack();
        if (L.Noty && L.Noty.show) L.Noty.show('Откройте сериал заново в текущем профиле');
        return;
      }
      if (select) return select.call(this, list[item.number], node);
    };
    active.onDraw = function (node, item) {
      var i = item.number, entry = list[i], $ = window.$;
      var card = cardOf(entry, work) || {}, episodic = isEpisode(entry), season = episodic ? seasonOf(entry) : null;
      var row = rows[i] = {node: node, entry: entry, card: card, episodic: episodic, current: item.selected,
        state: personal ? progress(entry) : {time: 0, duration: 0, percent: 0}, season: season, index: i,
        key: tmdbId(card) && season !== null && episodeOf(entry) ? tmdbId(card) + ':' + season : '', failed: [],
        title: node.find('.selectbox-item__title'), meta: $('<div class="homelab-playlist-meta"></div>'),
        img: $('<img class="homelab-playlist-image" alt="">')};
      if (season !== null && (!seasons.length || seasons[seasons.length - 1].season !== season)) seasons.push(row);
      node[0].homelabIndex = i;
      node.on('hover:focus', function () {
        // Profile notifications close this panel synchronously. Only callbacks
        // and explicit actions need to re-read the account from storage.
        if (typeof sync.subscribe === 'function' ? cinema === panel && scope === cacheScope : valid()) near(i);
      });
      mark(node, entry, row.state, row.current);
      row.title.after(row.meta);
      node.find('.selectbox-item__icon').append(row.img.on('error', function () {
        if (!valid() || !row.img.attr('src')) return;
        row.failed.push(row.img.attr('src')); nextImage(row);
      }));
      render(row);
    };
  }
  if (L.Select && L.Select.listener && typeof L.Select.listener.follow === 'function') {
    L.Select.listener.follow('preshow', function (event) {
      closeCinema();
      var active = event && event.active;
      if (!active || !L.Player.opened() || !Array.isArray(active.items) || active.items !== L.PlayerPlaylist.get()) return;
      // PlayerPlaylist is also used for trailers. Leave non-episode menus native.
      if (active.items.some(isEpisode)) prepare(active);
    });
    L.Select.listener.follow('fullshow', function (event) {
      if (!cinema || event.active !== cinema.active || !event.html) return;
      cinema.mount(event.html);
      // Size before the native first scroll to the current episode.
      if (L.Layer && typeof L.Layer.update === 'function') L.Layer.update(event.html);
    });
    L.Select.listener.follow('hide', function (event) {
      if (cinema && event.active === cinema.active) closeCinema();
    });
  }
  function maskNext(hidden) {
    if (!L.Player.opened() || !L.PlayerPanel || !L.PlayerPanel.render) return;
    var list = L.PlayerPlaylist.get(), next = list[L.PlayerPlaylist.position() + 1];
    L.PlayerPanel.render().find('.player-next').toggleClass('homelab-playlist-mask', !!(hidden && isEpisode(next) && (!owned(list, sync.scope()) || progress(next).percent < 90)));
  }
  // Lampa finds the playing item by URL, then by season and episode. Lampac starts an episode
  // with its chosen quality URL and some providers carry no numbers, so undefined == undefined
  // picked the first item: the playlist opened on episode 1 and Next pointed to episode 2.
  function sameNumber(a, b) { return a !== undefined && a !== null && a !== '' && +a === +b; }
  function currentIndex(list, work) {
    if (!work) return -1;
    var urls = [work.url, work.homelab_source_url].filter(function (url) { return typeof url === 'string' && url; });
    if (work.quality && typeof work.quality === 'object') Object.keys(work.quality).forEach(function (key) {
      var value = work.quality[key]; if (typeof value === 'string' && value) urls.push(value); else if (value && typeof value.url === 'string') urls.push(value.url);
    });
    var episode = episodeOf(work), season = seasonOf(work), hasNumbers = episode > 0 && season !== null;
    function numbered(entry) { return episodeOf(entry) === episode && seasonOf(entry) === season; }
    var byUrl = list.filter(function (entry) { return entry && typeof entry.url === 'string' && urls.indexOf(entry.url) >= 0 && (!hasNumbers || !episodeOf(entry) || numbered(entry)); });
    if (byUrl.length === 1) return list.indexOf(byUrl[0]);
    var byNumber = hasNumbers ? list.filter(function (entry) { return entry && numbered(entry); }) : [];
    if (byNumber.length === 1) return list.indexOf(byNumber[0]);
    var title = typeof work.title === 'string' && work.title ? work.title : '', byTitle = title ? list.filter(function (entry) { return entry && entry.title === title; }) : [];
    return byTitle.length === 1 ? list.indexOf(byTitle[0]) : -1;
  }
  var correcting = false;
  function locate(event) {
    if (correcting || !L.Player.opened() || typeof L.PlayerPlaylist.url !== 'function' || typeof L.PlayerPlaylist.set !== 'function') return false;
    var list = event && event.playlist;
    if (!Array.isArray(list) || L.PlayerPlaylist.get() !== list) return false;
    var index = currentIndex(list, L.Player.playdata()), entry = list[index];
    if (index < 0 || index === event.position || typeof entry.url !== 'string' || !entry.url) return false;
    // Lampa matches by URL first: a duplicated URL could not hold the corrected position.
    if (list.some(function (other) { return other !== entry && other && other.url === entry.url; })) return false;
    // Point Lampa at the playing item and announce the list again: the Next card, Prev/Next
    // and the playlist's focus all follow the corrected position.
    correcting = true;
    try { L.PlayerPlaylist.url(entry.url); L.PlayerPlaylist.set(list); } finally { correcting = false; }
    return true;
  }
  // Keep the compact S/E code. Strip the redundant legacy «Серия» prefix.
  function plainNext() {
    maskNext(protectedMode());
    var title = L.PlayerPanel && typeof L.PlayerPanel.render === 'function' ? L.PlayerPanel.render().find('.player-next__episode-title') : window.$('.player-next__episode-title');
    if (!title || !title.length) return;
    for (var i = 0; i < title.length; i++) {
      var node = window.$(title[i]), text = String(node.text() || ''), plain = text.replace(/^(?:Серия|Спецвыпуск) \d+ · /, '');
      if (plain !== text) node.text(plain);
    }
  }
  // Lampa shows the playlist button for any non-empty list; a movie is a list of one, so the button only repeats it.
  function soloButton(playlist) {
    var panel = L.PlayerPanel && typeof L.PlayerPanel.render === 'function' ? L.PlayerPanel.render() : null;
    var box = panel && panel.find('.player-panel__playlist-buttons');
    if (box && box.length && Array.isArray(playlist) && playlist.length < 2) box.addClass('hide');
  }
  // The same one-row menu also opens from the panel's Down key; the request goes through PlayerPanel.listener.send.
  var panelEvents = L.PlayerPanel && L.PlayerPanel.listener, panelSend = panelEvents && panelEvents.send;
  if (typeof panelSend === 'function') panelEvents.send = function (name) {
    if (name === 'playlist' && L.PlayerPlaylist.get().length < 2) return;
    return panelSend.apply(this, arguments);
  };
  L.PlayerPlaylist.listener.follow('set', function (event) {
    if (Array.isArray(event.playlist) && event.playlist.length) owned(event.playlist, sync.scope());
    try { soloButton(event.playlist); } catch (_) {}
    if (locate(event)) return;
    try { plainNext(); } catch (_) {}
    decorate(event);
  });
  L.Player.listener.follow('ready', function () {
    // The first set of a playback happens before the player is opened; correct the position here.
    clearTimeout(ready); ready = setTimeout(function () {
      var event = {playlist: L.PlayerPlaylist.get(), position: L.PlayerPlaylist.position()};
      if (!locate(event)) { try { plainNext(); } catch (_) {} decorate(event); }
    }, 0);
  });
  if (sync.preferences && typeof sync.preferences.subscribe === 'function') sync.preferences.subscribe(function () {
    var hidden = protectedMode();
    if (cinema && cinema.preference) cinema.preference(hidden);
    maskNext(hidden);
  });
  if (typeof sync.subscribe === 'function') sync.subscribe(function () {
    if (cacheScope === sync.scope()) return;
    if (cinema && L.Select.close) L.Select.close();
    reset(); forget();
    maskNext(protectedMode());
  });
  L.Player.listener.follow('destroy', reset);
  window.homelabPlaylistThumbnails = true;
})();
