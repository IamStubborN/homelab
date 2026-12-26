// Built by tools/build.cjs from src/homelab-sync/online.js: edit the sources there and rebuild.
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
  if (!window.appready) return whenReady('online', install);
  var L = window.Lampa, sync = window.HomelabSync;
  if (window.HomelabOnlineResume || !L || !sync || !L.Component || !L.Component.get || !L.Component.add || !L.Activity || !L.Activity.push || !L.Activity.active) return;
  var pending = null, sequence = 0, attempts = 0, specialWorks = typeof WeakMap === 'function' ? new WeakMap() : null, specialTimer;
  var specialSupport = specialWorks && L.PlayerPlaylist && L.PlayerPlaylist.listener && L.Timeline && L.Utils &&
    [L.PlayerPlaylist.listener.follow, L.PlayerPlaylist.listener.send, L.PlayerPlaylist.get, L.Player.playlist, L.Player.playdata, L.Player.opened, L.Player.close, L.Timeline.view, L.Timeline.link, L.Timeline.render, L.Utils.hash].every(function (fn) { return typeof fn === 'function'; });
  function special(file) { return file && file.season === 0 && Number.isInteger(file.episode) && file.episode > 0; }
  function refreshSpecials(work) { var refresh = specialWorks && work && specialWorks.get(work); if (refresh) refresh(); }
  function valid(source) {
    var season = source && source.season_index === undefined ? 0 : source && source.season_index;
    return source && /^[a-z0-9_.-]{1,80}$/i.test(source.provider) && typeof source.voice === 'string' && source.voice.length <= 200 && Number.isInteger(season) && season >= 0 && season <= 999 &&
      (source.text === undefined || source.text === null || typeof source.text === 'string' && source.text.length <= 200) &&
      (source.match === undefined || source.match === null || validMatch(source.match));
  }
  function short(value) { return value === undefined || value === null || typeof value === 'string' && value.length <= 200; }
  // A movie row position from the picker (url only for this session) or a capture.
  function validMatch(match) {
    // The server omits a zero index on read.
    var index = match && match.index === undefined ? 0 : match && match.index;
    return typeof match === 'object' && Number.isInteger(index) && index >= 0 && index < 10000 &&
      (match.count === undefined || Number.isInteger(match.count) && match.count > index && match.count <= 10000) &&
      (match.url === undefined || typeof match.url === 'string' && match.url.length <= 4000) &&
      short(match.text) && short(match.translate) && short(match.voice_name);
  }
  function clean(value) { return String(value || '').trim(); }
  // Native movie rows show the title for quality-only or default labels.
  function movieText(file, movie) {
    var text = clean(file && file.text);
    return /\d+p/i.test(text) || text === 'По умолчанию' ? clean(movie && (movie.title || movie.name)) : text;
  }
  // Movie rows of some providers carry a release tag ("WEB-DL", "2160p") in
  // voice_name and the dub in translate/text, so both identify a movie row.
  function rowText(file) { return String(file && (file.translate || file.text) || '').slice(0, 200); }
  function rowMatches(item, file, provider) {
    var source = item.online;
    if (provider !== source.provider || clean(file.voice_name) !== clean(source.voice)) return false;
    if (item.card.indexOf('movie_') === 0) return !source.text || rowText(file) === source.text;
    return source.text === undefined || source.text === null || clean(file.translate) === source.text;
  }
  function cancel() { if (pending) { pending.cancelled = true; clearTimeout(pending.timer); pending = null; } }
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
  // Arrows, page and channel keys, Back.
  var LEAVING = [37, 38, 39, 40, 33, 34, 4, 5, 29460, 29461, 427, 428, 8, 27, 88, 461, 10009];
  // Navigation, a click or touch in the opened component hands control to the user.
  // An impatient second OK, volume or a modifier does not.
  function interrupted(event) {
    if (event && event.type !== 'mousedown' && event.type !== 'touchstart' && LEAVING.indexOf(event.code) < 0) return;
    var intent = pending;
    if (!intent || intent.opening || intent.finished || Date.now() - intent.created < 500 || L.Activity.active() !== intent.activity) return;
    cancel();
    if (!intent.focus) L.Noty.show('Автозапуск отменён');
  }
  if (L.Keypad && L.Keypad.listener && typeof L.Keypad.listener.follow === 'function') L.Keypad.listener.follow('keydown', interrupted);
  if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') ['mousedown', 'touchstart'].forEach(function (name) { document.addEventListener(name, interrupted, true); });
  function live(intent, object) { return !intent.cancelled && !intent.finished && sync.scope() === intent.scope && L.Activity.active() === object && !L.Player.opened(); }
  function fail(intent, reason) {
    if (pending !== intent || !live(intent, intent.activity)) return;
    intent.finished = true; clearTimeout(intent.timer);
    if (typeof intent.failed === 'function') intent.failed(reason);
  }
  function sameFile(item, file) {
    return item.card.indexOf('movie_') === 0 || Number.isInteger(file.season) && file.season >= 0 && Number.isInteger(file.episode) && file.episode > 0 && file.season === item.season && file.episode === item.episode;
  }
  function setPosition(work, position, duration) {
    if (!Number.isFinite(position)) return;
    work.homelab_resume_at = position;
    if (duration > 0) work.homelab_resume_from_duration = duration;
    if (work.timeline) { work.timeline.percent = 0; work.timeline.time = 0; }
  }
  // Only the empty catalog reply is a miss. Preserve messages, access prompts and RCH.
  function rezkaMiss(json) {
    return json && !json.rch && json.accsdb === true && json.msg === '';
  }
  function rezkaEnglishTitle(movie) {
    var tmdb = L.Api && L.Api.sources && L.Api.sources.tmdb;
    var tv = !!movie.name, id = movie.tmdb_id || ((!movie.source || movie.source === 'tmdb') && movie.id);
    var original = movie.original_title || movie.original_name;
    var year = String(movie.release_date || movie.first_air_date || '').slice(0, 4);
    if (!tmdb || typeof tmdb.get !== 'function' || !/^[1-9]\d*$/.test(id) || !/^\d{4}$/.test(year) ||
        !original || !movie.original_language || /^(en|ru)(-|$)/i.test(movie.original_language)) return Promise.resolve();
    return new Promise(function (resolve) {
      var timer = setTimeout(finish, 3500);
      function finish(data) {
        clearTimeout(timer);
        var title = data && (tv ? data.name : data.title);
        var date = data && (tv ? data.first_air_date : data.release_date);
        if (!data || +data.id !== +id || String(date).slice(0, 4) !== year ||
            (tv ? data.original_name : data.original_title) !== original ||
            typeof title !== 'string' || !/[a-z]/i.test(title) || title.length > 250 ||
            title.trim() === original) return resolve();
        resolve(title.trim());
      }
      try { tmdb.get((tv ? 'tv/' : 'movie/') + id, {langs: 'en-US'}, finish, function () { finish(); }); }
      catch (_) { finish(); }
    });
  }
  function wrap() {
    var Original = L.Component.get('lampac');
    if (typeof Original !== 'function') return false;
    if (Original.homelabOnlineResume) return true;
    function Component(object) {
      var comp = new Original(object), provider = object.balanser || '', intent = pending && object.homelab_online_intent === pending.id ? pending : null;
      if (![comp.toPlayElement, comp.startSource, comp.getChoice, comp.replaceChoice, comp.draw, comp.getFileUrl, comp.destroy].every(function (fn) { return typeof fn === 'function'; })) return comp;
      var source = comp.startSource, play = comp.toPlayElement, draw = comp.draw, resolve = comp.getFileUrl, destroy = comp.destroy;
      // Reopen the catalog with the same search term without changing the card
      // used for history, timeline hashes or other providers.
      var rezkaEntry = intent ? intent.item.online : object.homelab_provider;
      var rezkaScope = sync.scope(), rezkaRoot, rezkaTried = false;
      if (rezkaEntry && rezkaEntry.provider === 'rezka' && typeof comp.requestParams === 'function') {
        var requestParams = comp.requestParams;
        comp.requestParams = function () {
          var raw = requestParams.apply(comp, arguments);
          rezkaRoot = null;
          if (object.clarification || rezkaScope !== sync.scope()) return raw;
          var url = new URL(raw, window.location.href);
          if (url.pathname !== '/lite/rezka' || url.searchParams.has('href') || url.origin !== new URL(sync.url('/lite/events')).origin) return raw;
          if (intent && intent.rezkaTitle) {
            url.searchParams.set('original_title', intent.rezkaTitle);
            return url.href;
          }
          if (!rezkaTried) rezkaRoot = url;
          return raw;
        };
      }
      // Lampac names the provider it could not reach; when its server itself did not answer (a
      // restart, a lost network) no provider was chosen yet and the text read «Поиск на (undefined)».
      if (typeof comp.noConnectToServer === 'function' && typeof comp.render === 'function') {
        var unreachable = comp.noConnectToServer;
        comp.noConnectToServer = function (error) {
          var result = unreachable.apply(comp, arguments);
          try {
            var line = comp.render().find('.online-empty__time');
            if (!(error && error.accsdb) && /\((?:undefined)?\)/.test(String(line.text() || ''))) line.text('Сервер Lampac не ответил. Вернитесь назад и откройте источник снова через минуту');
          } catch (_) {}
          return result;
        };
      }
      var playedFiles = typeof WeakMap === 'function' ? new WeakMap() : null;
      var selection = null, specials = null, disposed = false, requestId = 0, resolveTimer, afterMenu, drawn = null, rows = [], lastPlayed = null;
      // «Все источники» can open a provider without a known voice. This request is
      // never an autoplay intent. Only the user's first explicit Enter owns it.
      var menu = object.homelab_provider;
      if (menu) delete object.homelab_provider;
      function currentMenu(target) {
        var movie = object.movie;
        return target && !disposed && movie && target.scope === sync.scope() && L.Activity.active() === object &&
          target.provider === provider && target.card === (movie.name ? 'tv_' : 'movie_') + movie.id;
      }
      function menuTarget(file, api) {
        if (!currentMenu(menu) || !drawn || drawn.indexOf(file) < 0 || file.similar || file.method === 'link' || !sameFile(menu, file)) return null;
        // A movie page can contain separate parts of a collection. In a
        // provider-only menu we have no row identity to distinguish them.
        if (!object.movie.name && (drawn.length !== 1 || file.episode > 0)) return null;
        // Re-read Continue at Enter, then pin time and predecessor together
        // for the whole resolver delay, even when the viewer sought backwards.
        if (!menu.linked || !api || typeof api.find !== 'function') return menu;
        var saved = api.find(menu.card);
        if (!saved || saved.card !== menu.card || saved.advance || !sameFile(menu, saved)) return null;
        if (saved.observed && menu.observed && saved.observed < menu.observed) return menu;
        return Object.assign({}, menu, {position: saved.position, duration: saved.duration,
          cursor: typeof api.cursor === 'function' ? api.cursor(saved.card, saved.revision) : null});
      }
      var prefetchOwner = {scope: sync.scope(), active: true};
      function retirePlaylist() {
        cancelSpecial();
        specials = null;
        prefetchOwner.active = false;
        if (prefetchOwner.cancel) prefetchOwner.cancel();
        prefetchOwner = {scope: sync.scope(), active: !disposed};
      }
      // Lampac's Back lands on the row last focused (the one started), even after the player went
      // on through the playlist: point it at the episode that played last instead.
      function cancelSpecial() {
        requestId++; clearTimeout(resolveTimer);
        if (afterMenu) { L.Select.listener.remove('hide', afterMenu); afterMenu = null; }
      }
      function played(work) {
        var movie = object.movie;
        if (!disposed && work && movie && movie.name && work.card === movie && Number.isInteger(work.episode) && work.episode > 0) { lastPlayed = work; place = work.season + ':' + work.episode; }
      }
      function returned() {
        cancelSpecial();
        if (prefetchOwner.cancel) prefetchOwner.cancel();
        var work = lastPlayed; lastPlayed = null;
        if (disposed || !work || L.Activity.active() !== object) return;
        var voice = work.voice_name || work.homelab_online && work.homelab_online.voice || '';
        var playedFile = playedFiles && playedFiles.get(work);
        var row = rows.find(function (entry) { return entry.file === playedFile; }) || rows.find(function (entry) {
          var file = entry.file;
          return file.season === work.season && file.episode === work.episode && (!voice || !file.voice_name || file.voice_name === voice) &&
            (!work.homelab_online || !work.homelab_online.text || clean(file.translate) === work.homelab_online.text);
        }), html = row && row.html;
        // Lampac remembers a row as «last» on hover:focus; the player hands focus back right after destroy.
        if (html && typeof html.trigger === 'function') html.trigger('hover:focus');
      }
      L.Player.listener.follow('start', played);
      L.Player.listener.follow('destroy', returned);
      // Lampac scrolls the list to the episode last started on this device (its local choice).
      // Household progress knows the newest one from any device: open the list there, and move a
      // list left open (a TV in standby) until the viewer navigates it.
      // seen: newest progress time handled; place: the episode the list was last put on (opened,
      // played or moved to). A list moves only to a different episode, so saves from a TV that is
      // still playing the same episode, or this TV's own progress after Back, never pull focus again.
      var seen = 0, place = '', seenScope = sync.scope(), unsubscribe = typeof sync.subscribe === 'function' ? sync.subscribe(refreshed) : null;
      var manual = false, keypad = L.Keypad && L.Keypad.listener;
      function takeControl() {
        if (manual || disposed || !rows.length || L.Activity.active() !== object || L.Player.opened()) return;
        var controller = L.Controller.enabled && L.Controller.enabled();
        if (controller && controller.name === 'content') manual = true;
      }
      function navigate(event) {
        // Arrows and page keys, including the Samsung and LG codes handled by Lampa.
        if (event.enabled !== false && [37, 38, 39, 40, 33, 34, 4, 5, 29460, 29461, 427, 428].indexOf(event.code) >= 0) takeControl();
      }
      if (keypad && keypad.follow && keypad.remove) keypad.follow('keydown', navigate);
      function newest(regular) {
        var movie = object.movie, key = movie && movie.name && Number.isInteger(movie.id) ? 'tv_' + movie.id : '', best = null;
        if (!key || typeof sync.rows !== 'function') return null;
        sync.rows().forEach(function (row) {
          var x = sync.extra(row);
          if (row.deleted || x.card !== key || !Number.isInteger(x.season) || !(x.episode > 0) || regular && x.season < 1) return;
          if (!best || row.watched_at > best.at) best = {season: x.season, episode: x.episode, at: row.watched_at || 0};
        });
        return best;
      }
      function openAtNewest() {
        if (menu && (!currentMenu(menu) || !object.movie.name || !drawn || !drawn.some(function (file) { return sameFile(menu, file); }))) return;
        var last = menu || newest(); if (!last) return;
        seen = Math.max(seen, last.at || 0); place = last.season + ':' + last.episode;
        var choice = comp.getChoice(provider) || {}, view = Object.assign({}, choice.episodes_view || {});
        if (view[last.season] === last.episode) return;
        view[last.season] = last.episode;
        comp.replaceChoice({episodes_view: view}, provider);
      }
      // Lampac picks the season by its position in the provider's season list, stored per device.
      // Before it reads that choice, point it at the household's newest season. A Continue launch
      // brings its own season, and a season picked in the filter loads its episodes directly.
      // Season ids can be opaque, even a small integer. Use them only when
      // the list's explicit season numbers do not contradict that numbering.
      function seasonOf(item) {
        if (Number.isInteger(item.season)) return item.season;
        var title = String(item.name || item.text || ''), match = /^\s*(\d+)\s*сезон/i.exec(title) || /(?:сезон|season)\s*(\d+)/i.exec(title) || /[?&]s=(\d+)(?:&|$)/.exec(String(item.url || ''));
        return match ? +match[1] : null;
      }
      function seasonId(item) { return Number.isInteger(item.id) && item.id >= 0 && item.id < 1000 ? item.id : null; }
      // Once per opened list: a later season list (a voice switch, a replay) keeps a season picked here.
      var seasonPlaced = false;
      function openSeason(str) {
        if (seasonPlaced || intent && !intent.finished && !intent.cancelled || typeof comp.parseJsonDate !== 'function') return;
        if (menu && (!currentMenu(menu) || !object.movie.name || manual)) return;
        var items = comp.parseJsonDate(str, '.videos__item');
        if (!Array.isArray(items) || items.length < 2 || items.some(function (item) { return !item || item.method !== 'link' || item.similar; })) return;
        seasonPlaced = true;
        var seasons = items.map(seasonOf), last = menu || newest();
        if (!seasons.some(function (value, i) { return value !== null && seasonId(items[i]) !== null && seasonId(items[i]) !== value; })) {
          seasons = seasons.map(function (value, i) { return value === null ? seasonId(items[i]) : value; });
        }
        // A special the provider does not list: go by the newest regular episode.
        if (!menu && last && seasons.indexOf(last.season) < 0 && last.season === 0) last = newest(true);
        var index = last ? seasons.indexOf(last.season) : -1;
        if (index < 0 || seasons.lastIndexOf(last.season) !== index) return;
        var choice = comp.getChoice(provider) || {};
        if (choice.season !== index) comp.replaceChoice({season: index}, provider);
      }
      if (typeof comp.parse === 'function') {
        var parse = comp.parse;
        comp.parse = function (str) {
          // A resume from history has no transient lookup title. Retry only
          // the initial catalog response, never a season or voice selection.
          if (rezkaRoot && !disposed && typeof comp.request === 'function') {
            var root = rezkaRoot, json;
            rezkaRoot = null;
            try { json = JSON.parse(str); } catch (_) {}
            if (rezkaMiss(json)) {
              rezkaTried = true;
              return rezkaEnglishTitle(object.movie).then(function (title) {
                // Remote input cancels autoplay, but the live catalog still needs its response.
                if (disposed || rezkaScope !== sync.scope() || L.Activity.active() !== object || provider !== 'rezka') return;
                if (!title) return parse.call(comp, str);
                root.searchParams.set('original_title', title);
                comp.request(root.href);
              });
            }
          }
          if (!disposed) try { openSeason(str); } catch (_) {}
          return parse.apply(this, arguments);
        };
      }
      function refreshed() {
        if (disposed) return;
        if (sync.scope() !== seenScope) {
          retirePlaylist();
          seenScope = sync.scope(); seen = 0; place = ''; manual = false; selection = null; menu = null;
          if (intent) { intent.cancelled = true; intent.armed = false; clearTimeout(intent.timer); }
        }
        if (menu || manual || L.Activity.active() !== object || L.Player.opened()) return;
        // Leave the list alone while a menu or filter is over it; the next pull retries.
        if (!L.Controller.enabled || L.Controller.enabled().name !== 'content') return;
        var last = newest(); if (!last || last.at <= seen) return;
        seen = last.at;
        var key = last.season + ':' + last.episode; if (key === place) return;
        var row = rows.filter(function (entry) { return +entry.file.season === last.season && +entry.file.episode === last.episode; })[0], html = row && row.html;
        if (!html || typeof html.trigger !== 'function') return;
        place = key;
        // collectionFocus moves the navigator and itself sends hover:focus (Lampac then records «last»).
        if (typeof L.Controller.collectionFocus !== 'function') return html.trigger('hover:focus');
        var root = typeof html.closest === 'function' ? html.closest('.scroll') : null;
        L.Controller.collectionFocus(html[0] || html, root && root[0] || html[0] || html);
      }
      function owns(batch) { return !disposed && specials === batch && sync.scope() === batch.scope && L.Activity.active() === object && provider === batch.provider; }
      function specialRoad(file) {
        var movie = object.movie, hash = L.Utils.hash([0, '', file.episode, movie.original_title || movie.original_name].join(''));
        return file.timeline && String(file.timeline.hash) === String(hash) ? file.timeline : L.Timeline.view(hash, L.Timeline.link(movie, 0, file.episode));
      }
      function specialViewed(file, html, data, batch) {
        if (!L.Template || typeof L.Template.get !== 'function' || typeof L.Storage.cache !== 'function' || !html || typeof html.find !== 'function' || !data || typeof file.mark !== 'function' || typeof file.voice_name !== 'string') return;
        var legacy = data.hash_behold;
        if (typeof legacy !== 'number' && typeof legacy !== 'string') return;
        var records = batch.marks || (batch.marks = new WeakMap()), record = records.get(file);
        if (record && file.mark === record.mark) { record.html = html; return record.paint(); }
        var original = file.mark, movie = object.movie, hash = L.Utils.hash([0, '', file.episode, movie.original_title || movie.original_name, file.voice_name].join(''));
        record = {html: html};
        function viewed() { var values = L.Storage.get('online_view', []); return Array.isArray(values) ? values : []; }
        record.paint = function () {
          record.html.find('.online-prestige__viewed').remove();
          if (viewed().indexOf(hash) !== -1) record.html.find('.online-prestige__img').append('<div class="online-prestige__viewed">' + L.Template.get('icon_viewed', {}, true) + '</div>');
        };
        file.mark = record.mark = function () {
          if (!owns(batch)) return;
          var existed = viewed().indexOf(legacy) !== -1, store = L.Storage.set;
          L.Storage.set = function (name) {
            var args = Array.prototype.slice.call(arguments);
            if (name === 'online_view') args[2] = true;
            return store.apply(this, args);
          };
          try { original.apply(this, arguments); } finally { L.Storage.set = store; }
          if (!owns(batch)) return;
          var values = viewed().filter(function (value) { return existed || value !== legacy; });
          if (values.indexOf(hash) === -1) values.push(hash);
          L.Storage.set('online_view', values.slice(-5000));
          if (!existed && typeof L.Storage.remove === 'function') L.Storage.remove('online_view', legacy);
          record.paint();
        };
        file.unmark = function () {
          if (!owns(batch)) return;
          L.Storage.set('online_view', viewed().filter(function (value) { return value !== hash; }));
          if (typeof L.Storage.remove === 'function') L.Storage.remove('online_view', hash);
          record.paint();
        };
        records.set(file, record); record.paint();
      }
      function lazyPeer(file, batch) {
        var cell = comp.toPlayElement(file), marked = cell.callback;
        cell.callback = function () {
          if (!owns(batch) || L.Player.playdata() !== cell) return;
          if (typeof marked === 'function') marked();
          if (cell.subtitles_call && typeof comp.loadSubtitles === 'function') comp.loadSubtitles(cell.subtitles_call);
        };
        // Native select locks all function URLs until it destroys the player.
        // Leave this row inert and re-send select only with a resolved string.
        cell.url = null;
        hide(cell, 'homelab_special', function load() {
          if (!owns(batch) || !L.Player.opened() || L.PlayerPlaylist.get() !== batch.playlist) return;
          cancelSpecial();
          var token = requestId, previous = L.Player.playdata(), settled = false;
          function current() { return token === requestId && owns(batch) && L.Player.opened() && L.Player.playdata() === previous && L.PlayerPlaylist.get() === batch.playlist; }
          function unavailable() {
            if (settled || !current()) return;
            settled = true; clearTimeout(resolveTimer);
            offerRecovery();
          }
          function offerRecovery() {
            if (!current()) return;
            var title = 'Спецвыпуск ' + episodeLabel(0, file.episode) + ' недоступен', picker = window.HomelabSources;
            if (!L.Select || typeof L.Select.show !== 'function') return L.Noty.show(title);
            if (L.Select.opened && L.Select.opened()) {
              var events = L.Select.listener;
              if (!events || !events.follow || !events.remove) return L.Noty.show(title);
              // Native hide precedes onBack/onSelect and may reveal another stacked menu.
              afterMenu = function () {
                events.remove('hide', afterMenu); afterMenu = null;
                resolveTimer = setTimeout(offerRecovery, 0);
              };
              events.follow('hide', afterMenu);
              return;
            }
            var items = [{title: 'Повторить', action: 'retry'}];
            if (picker && typeof picker.recover === 'function') {
              items.push({title: 'Другой источник', action: 'source'}, {title: 'Другая озвучка', action: 'voice'});
            }
            items.push({title: 'Остаться в плеере', action: 'stay'}, {title: 'Выйти', action: 'exit'});
            function finish(item) {
              // A profile change invalidates actions, but Back must still release our controller.
              if (L.Player.opened() && L.Player.playdata() === previous && L.Controller.enabled().name === 'select' &&
                  !(L.Select.opened && L.Select.opened())) L.Controller.toggle('player');
              if (!current()) return;
              cancelSpecial();
              if (!item || item.action === 'stay') return;
              if (item.action === 'retry') return load();
              if (item.action === 'exit') return L.Player.close();
              if (!picker.recover(previous, {target: cell, position: 0, duration: 0, otherVoice: item.action === 'voice'}, false)) L.Noty.show(title);
            }
            L.Select.show({title: title, items: items, onSelect: finish, onBack: function () { finish(); }});
          }
          resolveTimer = setTimeout(unavailable, 30000);
          try {
            var source = cell.homelab_next, cached = source && source.cached;
            if (source) source.cached = null;
            if (cached && Date.now() - cached.at <= PREFETCH_TTL) resolved(cached.data, cached.data);
            else resolve.call(comp, file, resolved, true);
          } catch (_) { unavailable(); }
          function resolved(stream, metadata) {
            if (settled || !current()) return;
            if (!stream || typeof stream.url !== 'string' || !stream.url) return unavailable();
            metadata = metadata || {};
            cell.url = stream.url; cell.headers = metadata.headers || stream.headers;
            cell.quality = metadata.quality || file.qualitys;
            cell.segments = metadata.segments || file.segments; cell.subtitles = stream.subtitles || file.subtitles;
            cell.subtitles_call = metadata.subtitles_call || stream.subtitles_call;
            cell.hls_manifest_timeout = metadata.hls_manifest_timeout || stream.hls_manifest_timeout;
            if (stream.vast && stream.vast.url) ['url', 'msg', 'region', 'platform', 'screen'].forEach(function (name) { cell['vast_' + name] = stream.vast[name]; });
            cell.isonline = true;
            if (typeof comp.orUrlReserve === 'function') comp.orUrlReserve(cell);
            if (typeof comp.setDefaultQuality === 'function') comp.setDefaultQuality(cell);
            settled = true; clearTimeout(resolveTimer);
            L.PlayerPlaylist.listener.send('select', {playlist: batch.playlist, position: batch.playlist.indexOf(cell), item: cell});
          }
        });
        return cell;
      }
      function rememberSpecial(work, file, batch) {
        specialWorks.set(work, function () {
          if (!owns(batch) || !L.Player.opened() || L.Player.playdata() !== work) return;
          clearTimeout(specialTimer);
          specialTimer = setTimeout(function () {
            if (!owns(batch) || !L.Player.opened() || L.Player.playdata() !== work) return;
            var shown = L.PlayerPlaylist.get();
            if (!Array.isArray(shown) || shown.length !== 1 || shown[0] !== work) return;
            if (!batch.playlist) {
              var files = batch.files.filter(function (entry) { return clean(entry.voice_name) === clean(file.voice_name) && clean(entry.translate) === clean(file.translate); }).slice().sort(function (a, b) { return a.episode - b.episode; });
              if (files.length < 2) return;
              batch.files = files;
              batch.playlist = files.map(function (entry) { return entry === file ? work : lazyPeer(entry, batch); });
            } else batch.playlist[batch.files.indexOf(file)] = work;
            L.Player.playlist(batch.playlist);
          }, 0);
        });
      }
      comp.startSource = function () {
        selection = null; drawn = null; rows = [];
        return Promise.resolve(source.apply(comp, arguments)).then(function (result) {
          provider = L.Storage.get('active_balanser', '');
          if (selection && selection.provider !== provider) selection = null;
          if (menu && menu.provider !== provider) menu = null;
          return result;
        });
      };
      comp.toPlayElement = function (file) {
        var work = play.apply(comp, arguments), movie = object.movie, choice = comp.getChoice(provider);
        var identity = {provider: provider, voice: String(file.voice_name || choice.voice_name || ''), season_index: choice.season || 0};
        if (movie && !movie.name && rowText(file)) identity.text = rowText(file);
        // A drawn row with no translation is distinct from a legacy record with no text field.
        if (movie && movie.name && (drawn || clean(file.translate))) identity.text = clean(file.translate).slice(0, 200);
        // Record the row position for a later resume (never its resolver url).
        var position = movie && !movie.name && drawn ? drawn.indexOf(file) : -1;
        if (position >= 0) identity.match = {index: position, count: drawn.length, text: movieText(file, movie).slice(0, 200), translate: clean(file.translate).slice(0, 200), voice_name: clean(file.voice_name).slice(0, 200)};
        var point = selection && selection.file === file && selection.menu;
        var canSave = valid(identity), canSeek = currentMenu(point) && sameFile(point, file);
        if (movie && Number.isInteger(movie.id) && ['tmdb', 'cub'].indexOf(movie.source || 'tmdb') >= 0 && (canSave || canSeek)) {
          work.card = movie;
          // A long voice name cannot be saved, but explicit playback can
          // still seek once without inventing a truncated online identity.
          if (canSave) work.homelab_online = identity;
          if (movie.name && playedFiles) playedFiles.set(work, file);
          // Lampac builds the whole playlist after resolving the chosen row.
          if (selection && selection.cursor) hide(work, 'homelab_cursor', selection.cursor);
          // The quality the provider page names for this row: the quality log keys rows by it.
          work.homelab_claimed = listedQualities(file)[0] || 0;
          if (specialSupport && movie.name && special(file) && specials && specials.files.indexOf(file) >= 0) {
            work.timeline = specialRoad(file); rememberSpecial(work, file, specials);
          }
          if (canSeek) {
            selection.menu = null;
            if (point.position > 0) setPosition(work, point.position, point.duration);
          }
          if (intent && !intent.positionApplied && sameFile(intent.item, file) && intent.chosen === file &&
            (intent.opening && live(intent, object) || intent.armed && sync.scope() === intent.scope && L.Activity.active() === object)) {
            intent.positionApplied = true;
            if (intent.cursor) hide(work, 'homelab_cursor', intent.cursor);
            setPosition(work, intent.item.position, intent.fromDuration);
          }
        }
        // A resolver row keeps its source so the next episode can be fetched ahead (see prefetch below).
        if (movie && movie.name && file && file.method === 'call' && typeof file.url === 'string') hide(work, 'homelab_next', {file: file, comp: comp, owner: prefetchOwner, provider: provider});
        // Native rows show only the TMDB episode name; the player and its
        // playlist also need the number.
        if (movie && movie.name && Number.isInteger(file.episode) && file.episode > 0 && typeof work.title !== 'function') {
          var text = String(work.title || '').trim(), prefix = episodePrefix(text);
          var season = file.season;
          if (prefix && prefix.episode === file.episode && (prefix.season === null || season == null || prefix.season === +season)) {
            if (season == null) season = prefix.season;
            text = prefix.name;
          }
          var label = episodeLabel(season, file.episode);
          work.title = text ? label + ' · ' + text : label;
        }
        return work;
      };
      function inCurrentDraw(file) {
        // Older providers can omit onRender or call it without the row element.
        if (!rows.length) return drawn && drawn.indexOf(file) >= 0;
        return rows.some(function (row) { return row.file === file; });
      }
      comp.getFileUrl = function (file, callback) {
        cancelSpecial();
        var args = Array.prototype.slice.call(arguments), guarded = intent && !intent.cancelled && intent.opening && !intent.finished;
        var chosen = selection && selection.file === file ? selection : null;
        if (guarded || chosen) args[1] = function () {
          if (guarded && !live(intent, object)) return;
          if (chosen && (disposed || selection !== chosen || chosen.provider !== provider || chosen.scope !== sync.scope() ||
            L.Activity.active() !== object || !inCurrentDraw(file) || chosen.menu && !currentMenu(chosen.menu))) return;
          callback.apply(this, arguments);
        };
        return resolve.apply(comp, args);
      };
      if (typeof comp.setDefaultQuality === 'function') {
        var defaultQuality = comp.setDefaultQuality;
        comp.setDefaultQuality = function (work) {
          defaultQuality.apply(comp, arguments);
          if (intent && intent.quality && work.quality) Object.keys(work.quality).some(function (key) {
            if (qualityHeight(key) !== intent.quality) return false;
            // Preserve the choice and original maximum before reducing the native map.
            work.homelab_selected = intent.quality;
            work.homelab_available = listedQualities({quality: work.quality});
            work.homelab_offered = Math.max(work.homelab_offered || 0, work.homelab_available[0] || 0);
            work.url = work.quality[key];
            // Native Player.play applies the global default again for multi-quality maps.
            var chosen = {}; chosen[key] = work.quality[key]; work.quality = chosen; return true;
          });
        };
      }
      comp.draw = function (items, params) {
        retirePlaylist(); drawn = Array.isArray(items) ? items : null; selection = null; rows = [];
        var list = rows;
        if (!manual) try { openAtNewest(); } catch (_) {}
        params = Object.assign({}, params || {});
        var shown = params.onRender;
        params.onRender = function (file, html) {
          if (file && html) {
            list.push({file: file, html: html});
            if (file.episode && typeof html.on === 'function') html.on('mousemove mousedown touchstart wheel', takeControl);
          }
          var result = shown ? shown.apply(this, arguments) : undefined;
          // Rows whose real quality is known show it instead of the source's claim.
          if (file && html && window.HomelabQuality) try { window.HomelabQuality.decorate(object.movie, provider, comp.getChoice(provider), file, html); } catch (_) {}
          return result;
        };
        var args = Array.prototype.slice.call(arguments); args[1] = params;
        var batch = specials = specialSupport && object.movie.name && items.some(special) ? {files: items.filter(special), scope: sync.scope(), provider: provider, playlist: null} : null;
        // A manual selection (including a retry after auto-resume failed)
        // owns its version from Enter, before the provider resolves the URL.
        var entered = params.onEnter;
        if (typeof entered === 'function') params.onEnter = function (file) {
          if (list !== rows || disposed) return;
          if (intent && intent.armed && file !== intent.chosen) intent.armed = false;
          // The viewer started a row before the saved one was found: nothing may start over it.
          if (intent && pending === intent && !intent.opening && !intent.finished) cancel();
          var movie = object.movie, api = window.homelabContinue;
          var target = menuTarget(file, api);
          menu = null;
          var cursor = intent && !intent.cancelled && !intent.positionApplied && intent.chosen === file && (intent.armed || intent.opening && !intent.finished) && intent.cursor;
          if (target) cursor = target.cursor;
          if (!cursor && movie && api && typeof api.cursor === 'function') cursor = api.cursor((movie.name ? 'tv_' : 'movie_') + movie.id);
          selection = {scope: sync.scope(), provider: provider, file: file, cursor: cursor, menu: target};
          return entered.apply(this, arguments);
        };
        if (!batch && (!intent || intent.finished || intent.cancelled)) return draw.apply(comp, args);
        var rendered = params.onRender, round = null;
        // Native rendering is one synchronous loop per draw; decide after it,
        // so a saved voice that is not the first row (movies) still matches.
        params.onRender = function (file, html, data) {
          if (batch && owns(batch) && special(file)) {
            file.timeline = specialRoad(file);
            if (html && typeof html.find === 'function') html.find('.online-prestige__timeline').empty().append(L.Timeline.render(file.timeline));
            specialViewed(file, html, data, batch);
          }
          if (rendered) rendered.apply(this, arguments);
          if (!intent || intent.finished || intent.cancelled || intent.opening) return;
          if (!round) {
            var current = round = {match: null, matches: 0, mismatch: false, known: false, rows: []};
            setTimeout(function () { if (round === current) round = null; decide(current); }, 0);
          }
          if (Number.isInteger(file.season) && file.season >= 0 && Number.isInteger(file.episode) && file.episode > 0) round.known = true;
          round.rows.push({file: file, html: html, data: data});
          if (!sameFile(intent.item, file)) return;
          var pick = intent.episodeMatch;
          if (!rowMatches(intent.item, file, provider) || pick && listedQualities(file).join(',') !== pick.qualities) {
            round.mismatch = true; return;
          }
          // URLs are session-only. If they rotate, require a unique native voice, translation and quality.
          var exact = !!(pick && pick.url && file.url === pick.url);
          if (pick && pick.requireUrl && !exact) { round.mismatch = true; return; }
          if (exact && !round.exact) { round.exact = true; round.matches = 0; }
          if (round.exact && !exact) return;
          round.matches++;
          if (round.matches === 1) round.match = {file: file, html: html, data: data};
        };
        // Movie rows: exact url (this session), else the same position on an
        // identical page, each confirmed by translation/text.
        function confirmed(file, match) {
          var tag = clean(match.voice_name), voice = clean(file.voice_name);
          var dub = clean(match.translate), current = clean(file.translate);
          var text = movieText(file, object.movie), label = clean(match.text);
          // A title substituted for a resolution is never evidence of a dub.
          if (tag && voice && tag !== voice) return false;
          if (dub) {
            if (current) return current === dub;
            if (voice && voice !== tag) return voice === dub;
            return voice === dub || text === dub && text !== clean(object.movie.title);
          }
          if (tag && !voice && current !== tag && text !== tag) return false;
          return !label || text === label;
        }
        function movieRow(result, match) {
          if (provider !== intent.item.online.provider) return {reason: 'changed'};
          if (match.url) {
            var byUrl = result.rows.filter(function (row) { return row.file.url === match.url; });
            if (byUrl.length > 1) return {reason: 'ambiguous'};
            if (byUrl.length === 1) return confirmed(byUrl[0].file, match) ? {row: byUrl[0]} : {reason: 'changed'};
          }
          var at = result.rows.find(function (row) { return items.indexOf(row.file) === (match.index || 0); });
          if (at && (match.count === undefined || match.count === items.length) && confirmed(at.file, match)) return {row: at};
          var similar = result.rows.filter(function (row) { return (clean(match.translate) || clean(match.text)) && confirmed(row.file, match); });
          if (similar.length > 1) return {reason: 'ambiguous'};
          return similar.length ? {row: similar[0]} : {reason: 'changed'};
        }
        function decide(result) {
          if (!intent || !live(intent, object) || intent.opening) return;
          var match = intent.item.card.indexOf('movie_') === 0 && intent.item.online.match;
          if (match) {
            var found = movieRow(result, match);
            if (!found.row) return fail(intent, found.reason);
            result = {match: found.row, matches: 1};
          }
          if (!result.match) {
            if (result.mismatch) fail(intent, 'changed');
            else if (result.known && intent.item.card.indexOf('tv_') === 0) fail(intent, 'missing');
            return;
          }
          if (result.matches > 1) return fail(intent, 'ambiguous');
          // Continue lands on the saved voice and episode; the user starts it.
          if (intent.focus) {
            intent.finished = true; intent.armed = true; intent.chosen = result.match.file; clearTimeout(intent.timer);
            var row = result.match.html, target = row && row[0] || row, root = row && typeof row.closest === 'function' ? row.closest('.scroll') : null;
            if (target && typeof L.Controller.collectionFocus === 'function' && (!L.Controller.enabled || L.Controller.enabled().name === 'content')) L.Controller.collectionFocus(target, root && root[0] || target);
            return;
          }
          if (typeof params.onEnter !== 'function') return;
          intent.opening = true; intent.chosen = result.match.file;
          params.onEnter(result.match.file, result.match.html, result.match.data);
        }
        return draw.call(comp, items, params);
      };
      comp.destroy = function () {
        disposed = true; retirePlaylist(); rows = []; lastPlayed = null;
        if (keypad && keypad.follow && keypad.remove) keypad.remove('keydown', navigate);
        if (typeof unsubscribe === 'function') unsubscribe();
        if (typeof L.Player.listener.remove === 'function') { L.Player.listener.remove('start', played); L.Player.listener.remove('destroy', returned); }
        if (intent && !intent.finished) { intent.cancelled = true; clearTimeout(intent.timer); }
        return destroy.apply(comp, arguments);
      };
      if (intent) {
        // Native choices are movie/provider scoped; seed only the requested source.
        // The voice name selects the matching voice button; providers without
        // buttons reset it before display(), and movie rows are still
        // confirmed by translation/text/match.
        comp.replaceChoice({season: intent.item.online.season_index, voice_url: '', voice_name: intent.item.online.voice}, intent.item.online.provider);
      }
      return comp;
    }
    Component.homelabOnlineResume = true;
    L.Component.add('lampac', Component);
    return true;
  }
  function resume(item, movie, failed, options) {
    cancel();
    if (!valid(item.online) || !wrap()) return false;
    // Explorer supplies a "film not found" title when a TV card has only name.
    movie = Object.assign({}, movie);
    if (movie.name) movie.title = movie.name;
    item = Object.assign({}, item, {online: Object.assign({}, item.online, {season_index: item.online.season_index === undefined ? 0 : item.online.season_index})});
    var api = window.homelabContinue;
    var cursor = options && options.cursor || api && typeof api.cursor === 'function' && api.cursor(item.card, item.revision);
    var intent = pending = {id: ++sequence, cursor: cursor, item: item, scope: sync.scope(), cancelled: false, failed: failed, episodeMatch: options && options.episodeMatch, quality: options && options.quality, fromDuration: options && options.fromDuration, focus: !!(options && options.focus), created: Date.now()};
    if (item.online.provider === 'rezka' && options && options.rezkaTitle) intent.rezkaTitle = options.rezkaTitle;
    intent.timer = setTimeout(function () { fail(intent, 'timeout'); }, 60000);
    var activity = intent.activity = {component: 'lampac', movie: movie, title: 'Онлайн', url: '', search: movie.title || movie.name,
      search_one: movie.title || movie.name, search_two: movie.original_title || movie.original_name, page: 1,
      lampac_custom_select: item.online.provider, homelab_online_intent: intent.id};
    L.Activity.push(activity);
    return true;
  }
  function select(row, movie, selection, quality, recovery) {
    if (recovery && recovery.scope !== sync.scope()) return false;
    var item = {card: (movie.name ? 'tv_' : 'movie_') + movie.id, season: selection.season, episode: selection.episode, position: recovery ? recovery.position : null,
      online: {provider: row.provider, voice: row.identityVoice, season_index: row.seasonIndex}};
    var episodeMatch = movie.name && row.match && row.match.episode ? row.match : null;
    if (episodeMatch) {
      item.online.voice = episodeMatch.voice_name;
      item.online.text = episodeMatch.translate;
    }
    if (!movie.name && row.match && validMatch(row.match)) item.online.match = row.match;
    return resume(item, movie, function (reason) { L.Noty.show(reason === 'changed' ? 'Вариант изменился. Выберите озвучку в источнике' : reason === 'ambiguous' ? 'Подходит несколько вариантов. Выберите нужный в источнике' : 'Источник не ответил. Выберите другой вариант'); }, {episodeMatch: episodeMatch, rezkaTitle: row.rezkaTitle, quality: quality, fromDuration: recovery && recovery.duration, cursor: recovery && recovery.cursor});
  }
  function hide(target, name, value) {
    try { Object.defineProperty(target, name, {value: value, writable: true, configurable: true, enumerable: false}); } catch (_) { target[name] = value; }
  }
  // Next episode without a pause: Lampac resolves a "call" episode only when it is chosen, behind a
  // loading screen. In the last minutes of the current episode its stream is fetched quietly the
  // same way, so Next or the automatic switch starts at once. Lampac's own resolver is not used
  // ahead of time: it shows a loading overlay and marks the episode watched before it is played.
  var PREFETCH_BEFORE = 150, PREFETCH_TTL = 10 * 60000;
  function lampacUrl(raw) {
    var auth = new URL(sync.url('/lite/events')), url = new URL(raw, auth.origin);
    if (url.origin !== auth.origin || url.pathname.indexOf('/lite/') !== 0) return '';
    ['uid', 'token', 'account_email', 'profile_id'].forEach(function (key) { if (auth.searchParams.has(key) && !url.searchParams.has(key)) url.searchParams.set(key, auth.searchParams.get(key)); });
    var uid = L.Storage.get('lampac_unic_id', ''), nws = L.Storage.get('lampac_nws_id', ''), email = L.Storage.get('account_email', '');
    if (uid && !url.searchParams.has('uid')) url.searchParams.set('uid', uid);
    if (email && !url.searchParams.has('account_email')) url.searchParams.set('account_email', email);
    if (nws && !url.searchParams.has('nws_id')) url.searchParams.set('nws_id', nws);
    return url.href;
  }
  function prefetchNext() {
    if (!L.Player.opened() || !L.PlayerVideo || typeof L.PlayerVideo.video !== 'function' || !L.PlayerPlaylist || typeof L.PlayerPlaylist.position !== 'function') return;
    var video = L.PlayerVideo.video(), duration = video && video.duration, current = video && video.currentTime;
    if (!(duration > 0) || !(duration - current <= PREFETCH_BEFORE)) return;
    var list = L.PlayerPlaylist.get(), next = Array.isArray(list) && list[L.PlayerPlaylist.position() + 1], source = next && next.homelab_next;
    if (!source || source.provider === 'phantom' || source.provider === 'spectre' || !source.owner.active || source.owner.scope !== sync.scope()) return;
    if (source.cached && Date.now() - source.cached.at > PREFETCH_TTL) {
      source.cached = null; next.homelab_fetching = false;
    }
    // A stream fetched too long ago may have expired: hand the row back to Lampac's resolver and fetch again.
    if (next.homelab_lazy && typeof next.url === 'string' && Date.now() - next.homelab_fetched > PREFETCH_TTL) { next.url = next.homelab_lazy; next.homelab_lazy = null; next.homelab_fetching = false; }
    if (typeof next.url !== 'function' && !(next.homelab_special && next.url === null) || next.homelab_fetching) return;
    var lazy = next.url, address = '', headers = {}, key = L.Storage.get('kit_aesgcmkey', '');
    try { address = lampacUrl(source.file.url); } catch (_) {}
    if (!address || typeof fetch !== 'function') return;
    if (key) headers['X-Kit-AesGcm'] = key;
    hide(next, 'homelab_fetching', true);
    var owner = source.owner, abort = typeof AbortController === 'function' ? new AbortController() : null;
    if (owner.cancel) owner.cancel();
    function cancel() {
      clearTimeout(timer);
      owner.cancel = null;
      if (abort) abort.abort();
    }
    owner.cancel = cancel;
    var timer = setTimeout(cancel, 15000);
    fetch(address, {headers: headers, cache: 'no-store', signal: abort ? abort.signal : undefined}).then(function (response) { if (!response.ok) throw new Error('stream'); return response.json(); }).then(function (json) {
      if (owner.cancel !== cancel || !owner.active || owner.scope !== sync.scope()) return;
      clearTimeout(timer); owner.cancel = null;
      // Only a plain answer for the same, still unresolved row; anything else stays with Lampac.
      if (!L.Player.opened() || L.PlayerPlaylist.get() !== list || next.url !== lazy || !json || json.rch || typeof json.url !== 'string' || !json.url) return;
      // A playable string bypasses the Special's ownership check in native select.
      // Keep the result private until the same profile actually chooses this row.
      if (next.homelab_special) { source.cached = {data: json, at: Date.now()}; return; }
      var file = source.file, comp = source.comp;
      next.url = json.url; next.quality = json.quality || file.qualitys; next.segments = json.segments || file.segments;
      next.subtitles = json.subtitles || file.subtitles; next.subtitles_call = json.subtitles_call;
      if (json.headers) next.headers = json.headers;
      if (json.hls_manifest_timeout) next.hls_manifest_timeout = json.hls_manifest_timeout;
      if (comp && typeof comp.orUrlReserve === 'function') comp.orUrlReserve(next);
      if (comp && typeof comp.setDefaultQuality === 'function') comp.setDefaultQuality(next);
      hide(next, 'homelab_lazy', lazy); hide(next, 'homelab_fetched', Date.now());
    }).catch(function () { clearTimeout(timer); if (owner.cancel === cancel) owner.cancel = null; });
  }
  if (L.PlayerVideo && L.PlayerVideo.listener && typeof L.PlayerVideo.listener.follow === 'function') L.PlayerVideo.listener.follow('timeupdate', prefetchNext);
  window.HomelabOnlineResume = {resume: resume, select: select, cancel: cancel, valid: valid};
  L.Player.listener.follow('ready', function (work) {
    if (pending) { pending.finished = true; clearTimeout(pending.timer); }
    refreshSpecials(work);
  });
  if (specialSupport) {
    L.PlayerPlaylist.listener.follow('select', function (event) {
      var cell = event && event.item;
      if (cell && cell.url === null && cell.homelab_special) cell.homelab_special();
    });
    L.PlayerPlaylist.listener.follow('set', function () { refreshSpecials(L.Player.playdata()); });
    L.Player.listener.follow('destroy', function () { clearTimeout(specialTimer); });
  }
  function ready() { if (!wrap() && ++attempts < 120) setTimeout(ready, 500); }
  ready();
})();

// Load the independent picker from the existing read-only plugins directory.
(function () {
  var L = window.Lampa, config = window.homelabSyncConfig;
  if (window.homelabSourcesLoading || window.HomelabSources || !L || !L.Utils || typeof L.Utils.putScriptAsync !== 'function' || !config || !config.url) return;
  window.homelabSourcesLoading = true;
  // The server stamps each plugin with its modification time; the fallback covers an older server.
  var assets = config.assets || {}, version = function (value) { return /^[0-9a-f]{1,32}$/.test(value || '') ? value : '20261108d'; };
  L.Utils.putScriptAsync([config.url + '/plugins/homelab/common-sources.js?v=' + version(assets.sources), config.url + '/plugins/homelab/playlist-thumbnails.js?v=' + version(assets.thumbnails)], function () { window.homelabSourcesLoading = false; });
})();
