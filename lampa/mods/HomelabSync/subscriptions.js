// Built by tools/build.cjs from src/homelab-sync/subscriptions.js: edit the sources there and rebuild.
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
  // One visible «Дополнительно» button per card for the actions of several plugins. It stays out of
  // .buttons--container: Lampa lists video sources from there and hashes the one it starts first.
  function cardActions() {
    if (window.homelabCardActions) return window.homelabCardActions;
    var L = window.Lampa, entries = [], cards = [];
    function fitting(state) {
      return entries.filter(function (entry) { try { return entry.fits(state.card); } catch (_) { return false; } });
    }
    function front(state) { var now = L.Activity.active(); return !!now && now.activity === state.activity; }
    // Lampa binds its focus memory only to the buttons it drew itself.
    function remember(state) { if (state.start) state.start.last = state.button[0]; }
    function back(state) {
      if (!front(state)) return;
      remember(state);
      L.Controller.toggle('content');
    }
    function refresh(state) {
      var hidden = !fitting(state).length, button = state.button;
      if (hidden === state.hidden) return;
      state.hidden = hidden;
      button.toggleClass('hide', hidden);
      if (!front(state) || L.Controller.enabled().name !== 'full_start') return;
      if (!hidden && L.Controller.collectionAppend) L.Controller.collectionAppend(button);
      else if (button.hasClass('focus')) L.Controller.toggle('content');
    }
    function open(state) {
      remember(state);
      refresh(state);
      var items = fitting(state).map(function (entry) { return {title: entry.title, entry: entry}; });
      if (!items.length) return;
      L.Select.show({title: 'Дополнительно', items: items, onBack: function () { back(state); }, onSelect: function (item) {
        // Select is hidden by now. Hand control back first, so an action that only
        // shows a notice never leaves the remote in a closed menu.
        back(state);
        if (front(state)) item.entry.run(state.card);
      }});
    }
    function attach(card, activity, link) {
      var render = card && activity && activity.render(), row = render && render.find('.full-start-new__buttons');
      if (!row || !row.length || row.find('.view--homelab-more').length) return;
      var button = $('<div class="full-start__button selector view--homelab-more hide"><svg viewBox="0 0 24 24"><path stroke="currentColor" fill="none" stroke-width="2" d="M4 6h10M4 12h10M4 18h6m8-3v6m-3-3h6"/></svg><span>Дополнительно</span></div>');
      var state = {card: card, activity: activity, button: button, hidden: true, start: link && link.items && link.items[0]};
      button.on('hover:focus hover:hover hover:touch', function () { remember(state); });
      button.on('hover:enter', function () { open(state); });
      var options = row.find('.button--options');
      if (options.length) options.before(button); else row.append(button);
      cards.push(state);
      refresh(state);
    }
    function refreshAll() { cards.forEach(refresh); }
    L.Listener.follow('full', function (e) {
      if (e.type === 'complite' && e.data && e.object) attach(e.data.movie, e.object.activity, e.link);
    });
    L.Listener.follow('activity', function (e) {
      if (e.type === 'destroy') cards = cards.filter(function (state) { return !e.object || state.activity !== e.object.activity; });
      else if (e.type === 'start') refreshAll();
    });
    // A finished episode reaches the synced history after the player has closed.
    if (window.HomelabSync && window.HomelabSync.subscribe) window.HomelabSync.subscribe(refreshAll);
    // The card may have been opened before the plugins loaded.
    var now = L.Activity.active();
    if (now && now.component === 'full' && now.activity) {
      var link = now.activity.component, movie;
      try { movie = link.props.get('movie'); } catch (_) {}
      attach(movie || now.card, now.activity, link);
    }
    return window.homelabCardActions = {add: function (entry) {
      entries.push(entry);
      entries.sort(function (a, b) { return a.order - b.order; });
      refreshAll();
    }};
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
  if (!window.appready) return whenReady('subscriptions', install);
  var L = window.Lampa, sync = window.HomelabSync;
  if (!L || !sync || !sync.ownerKey || !sync.scope || !window.$ || window.homelabSubscriptions ||
      !L.Storage || !L.Utils || !L.Utils.hash || !L.Listener || !L.Menu || !L.Menu.addButton ||
      !L.Controller || !L.Router || !L.Router.call || !L.Select || !L.Noty || !L.Player || !L.Player.opened || !L.Activity || !L.Activity.active) return;

  // A local calendar per profile. Never persist search rows, URLs, credentials or provider names.
  var hour = 3600000, job, panel, limit = 60, nextCheck = 0, wake, menuButton;
  function key() {
    var id = sync.ownerKey();
    return id && 'homelab_releases_v1_' + L.Utils.hash(id) + '_' + L.Utils.hash(id.split('').reverse().join(''));
  }
  function clean(value) { return typeof value === 'string' ? value.replace(/[<>&\u0000-\u001f]/g, ' ').trim().slice(0, 150) : ''; }
  function day(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return '';
    var d = new Date(value + 'T00:00:00Z');
    return isFinite(+d) && d.toISOString().slice(0, 10) === value ? value : '';
  }
  function today(ago) {
    var d = new Date(Date.now() - (ago || 0) * 24 * hour);
    return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  function id(item) { return item.card + '/' + item.season + '/' + item.episode; }
  function list() {
    var k = key(), items = k && L.Storage.get(k, []);
    return Array.isArray(items) ? items.filter(function (item) {
      return item && /^(movie|tv)_\d+$/.test(item.card) && clean(item.title) && Number.isInteger(item.season) && Number.isInteger(item.episode);
    }).slice(0, limit) : [];
  }
  function find(item) { return list().find(function (other) { return id(item) === id(other); }); }
  function save(item, remove) {
    var k = key(), items = list().filter(function (other) { return id(other) !== id(item); });
    if (!k || !remove && items.length >= limit) return false;
    if (!remove) items.push(item);
    try { L.Storage.set(k, items, true); } catch (_) { return false; }
    badge();
    return true;
  }
  // The count is drawn by CSS: Lampa's menu editor remembers items by their text.
  function badge() {
    var count = list().filter(function (item) { return item.found && !item.seen; }).length;
    if (menuButton) menuButton.find('.menu__text').attr('data-homelab-count', count || null);
  }
  function title(item) {
    return clean(item.title) + (item.season ? ' · ' + item.season + ' сезон, ' + item.episode + ' серия' : '');
  }
  function movie(item) {
    var card = {id: Number(item.card.split('_')[1]), source: 'tmdb'};
    card[item.season ? 'name' : 'title'] = item.title;
    card[item.season ? 'first_air_date' : 'release_date'] = item.premiere;
    card[item.season ? 'original_name' : 'original_title'] = item.original;
    return card;
  }
  function episode(ep) {
    return ep && Number.isInteger(ep.season_number) && ep.season_number > 0 && Number.isInteger(ep.episode_number) && ep.episode_number > 0;
  }
  function target(card, ep) {
    return {card: (card.name ? 'tv_' : 'movie_') + card.id, title: clean(card.name || card.title),
      original: clean(card.original_name || card.original_title), premiere: day(card.first_air_date || card.release_date),
      date: day(ep ? ep.air_date : card.name ? '' : card.release_date),
      season: ep ? ep.season_number : card.name ? 1 : 0, episode: ep ? ep.episode_number : 1};
  }
  function matches(item, row) {
    if (!row || row.native || row.unavailable || row.doubtful && !row.measured) return false;
    // Season packs are not evidence of availability of a particular episode.
    if (row.kind !== 'online' && (row.kind !== 'torrent' || item.season || !(row.release && +row.release.Seeders > 0))) return false;
    if (item.height && !(row.qualities || []).some(function (n) { return n >= item.height; })) return false;
    if (!item.voice) return true;
    var sources = window.HomelabSources, voices = row.kind === 'torrent' && row.described ? row.described.voices : [];
    return [row.canon].concat((voices || []).map(sources.canonVoice)).some(function (v) {
      return v && !v.subs && (item.voice === 'Дубляж' ? v.type === item.voice : v.studio && v.studio === sources.canonVoice(item.voice).studio);
    });
  }
  function cancel() {
    var old = job;
    job = null;
    if (old) { clearTimeout(old.timer); if (old.search) old.search.cancel(); }
  }
  function current(run) {
    if (job !== run) return false;
    var entry = find(run.item);
    if (!entry || run.scope !== sync.scope() || entry.revision !== run.item.revision || L.Player.opened()) { cancel(); return false; }
    return true;
  }
  function check(item, manual) {
    var sources = window.HomelabSources, tmdb = L.Api && L.Api.sources && L.Api.sources.tmdb;
    if (!sources || !sources.Search || !sources.canonVoice || L.Player.opened()) {
      if (manual) L.Noty.show('Проверка сейчас недоступна');
      return;
    }
    cancel();
    var run = job = {item: item, scope: sync.scope()};
    // A cancelled scan must not claim the six-hour success window.
    item.attempt = Date.now();
    save(item);
    if (manual) L.Noty.show('Проверяем все источники');
    function finish(found, message) {
      if (!current(run)) return;
      cancel();
      if (!message || found) {
        item.checked = Date.now();
        item.failures = 0;
        if (!found) save(item);
      } else if (!manual) {
        // An unfinished scan says nothing about availability: ask again, but less often during an outage.
        item.failures = (item.failures || 0) + 1;
        item.failed = Date.now();
        save(item);
      }
      if (!manual) nextCheck = Date.now() + 20 * 60000;
      if (found) {
        var notify = !item.found;
        item.found = Date.now();
        if (notify) item.seen = false;
        save(item);
        if (notify || manual) L.Noty.show('Найден вариант · ' + title(item));
      } else if (manual) L.Noty.show(message || 'Подходящая версия пока не найдена');
    }
    var started = false;
    function search(data) {
      if (started || !current(run)) return;
      started = true;
      if (data) {
        var date = day(item.season ? data.air_date : data.release_date);
        if (date) { item.date = date; if (!item.season) item.premiere = date; save(item); }
      }
      if (!manual && item.date && item.date > today()) return finish(false);
      clearTimeout(run.timer);
      run.timer = setTimeout(function () { finish(false, 'Поиск не завершён, повторите позже'); }, 65000);
      try {
        run.search = new sources.Search(movie(item), {season: item.season || 1, episode: item.episode}, function (scan) {
          if (!current(run) || scan.onlinePending || scan.torrentPending) return;
          finish(scan.rows.some(function (row) { return matches(item, row); }), scan.interrupted || (scan.errors || []).length ? 'Проверены не все источники' : '');
        }, {torrents: !item.season});
        run.search.start();
      } catch (_) { finish(false, 'Проверка недоступна'); }
    }
    run.timer = setTimeout(function () { search(); }, 6000);
    var route = item.card.replace('_', '/') + (item.season ? '/season/' + item.season + '/episode/' + item.episode : '');
    if (tmdb && tmdb.get) {
      // TMDB has no such episode when Lampa split its season; the split season has it.
      try {
        tmdb.get(route, {}, search, function () {
          if (!(item.season > 1)) return search();
          tmdb.get(item.card.replace('_', '/') + '/season/' + item.season, {}, function (data) {
            search((data && data.episodes || []).filter(function (ep) { return ep.episode_number === item.episode; })[0]);
          }, function () { search(); });
        });
      } catch (_) { search(); }
    } else search();
  }
  // Counted from the last unfinished scan: one cancelled by navigation only waits out the short cooldown.
  function retryAfter(item) { return [0, 20 * 60000, hour, 6 * hour][Math.min(item.failures || 0, 3)]; }
  // At most one due subscription per foreground tick, never during playback.
  function tick() {
    if (job || Date.now() < nextCheck || document.hidden || L.Player.opened() || !sync.scope()) return;
    var active = L.Activity.active();
    if (!active || active.component !== 'main') return;
    var due = list().filter(function (item) {
      return !item.found && Date.now() - (item.attempt || 0) >= 120000 && Date.now() - (item.failed || 0) >= retryAfter(item) && Date.now() - (item.checked || 0) >= (item.date > today() ? 24 : 6) * hour;
    }).sort(function (a,b) { return (a.attempt || 0) - (b.attempt || 0); });
    if (due.length) {
      nextCheck = Date.now() + 120000;
      check(due[0], false);
    }
  }
  function choose(label, items, next, back) {
    var state = panel = {scope: sync.scope(), back: back || 'content'};
    items.forEach(function (item) {
      var html = $('<div class="selectbox-item selector"></div>');
      html.append($('<div class="selectbox-item__title"></div>').text(item.title));
      if (item.subtitle) html.append($('<div class="selectbox-item__subtitle"></div>').text(item.subtitle));
      item.html = html;
    });
    function restore() {
      if (panel !== state) return false;
      panel = null;
      L.Controller.toggle(state.back);
      return state.scope === sync.scope();
    }
    L.Select.show({title: label, items: items, nomark: true, onSelect: function (v) { if (restore()) next(v); }, onBack: restore});
  }
  function edit(item) {
    choose('Минимальное качество', [0,720,1080,2160].map(function (n) {
      return {title: n ? n + 'p и выше' : 'Любое качество', height: n};
    }), function (q) {
      choose('Озвучка', ['', 'Дубляж', 'LostFilm', 'HDrezka Studio', 'RuDub', 'Red Head Sound', 'AniLibria', 'AniDUB'].map(function (name) {
        return {title: name || 'Любая озвучка', voice: name};
      }), function (v) {
        var entry = Object.assign({}, item, {height: q.height, voice: v.voice, checked: 0, attempt: 0, failures: 0, failed: 0, found: 0, seen: false, revision: Date.now()});
        if (!save(entry)) return L.Noty.show('Не удалось сохранить. Лимит календаря — ' + limit);
        L.Noty.show('Добавлено в «Ожидаю» на этом устройстве');
        if (!entry.date || entry.date <= today()) check(entry, false);
      });
    });
  }
  function actions(item) {
    var choices = [{title: 'Открыть карточку', action: 'open'}, {title: 'Посмотреть все источники', action: 'browse'},
      {title: 'Проверить сейчас', action: 'check'}, {title: 'Изменить условия', action: 'edit'}, {title: 'Удалить из календаря', action: 'remove'}];
    choose(title(item), choices, function (v) {
      if (v.action === 'open') return L.Router.call('full', movie(item));
      if (v.action === 'browse') {
        var sources = window.HomelabSources;
        if (!sources || !sources.browse || !sources.browse(item, movie(item))) L.Noty.show('Откройте источники из карточки');
      } else if (v.action === 'check') check(item, true);
      else if (v.action === 'edit') edit(item);
      else if (v.action === 'remove') {
        if (job && id(job.item) === id(item)) cancel();
        L.Noty.show(save(item, true) ? 'Подписка удалена' : 'Не удалось сохранить изменения');
      }
    });
  }
  function calendar() {
    var entries = list().sort(function (a,b) { return !!b.found - !!a.found || (a.date || '9999').localeCompare(b.date || '9999'); });
    if (!entries.length) return L.Noty.show('В карточке фильма или сериала нажмите «Дополнительно» и выберите «Ждать выхода»');
    entries.forEach(function (item) { if (item.found && !item.seen) { item.seen = true; save(item); } });
    choose('Ожидаю · календарь', entries.map(function (item) {
      var date = item.date ? (item.season ? 'Эфир ' : 'Премьера ') + item.date.split('-').reverse().join('.') : 'Дата неизвестна';
      return {title: title(item), subtitle: [date, item.height ? item.height + 'p+' : 'Любое качество', item.voice,
        item.found ? 'Вариант найден ' + day(new Date(item.found).toISOString().slice(0,10)).split('-').reverse().join('.') : 'Ожидание'].filter(Boolean).join(' · '), item: item};
    }), function (v) { actions(v.item); }, 'menu');
  }
  // Other catalogs keep the TMDB number next to their own.
  function own(card) {
    if (card.source && card.source !== 'tmdb' && card.source !== 'cub') {
      if (!Number.isInteger(card.tmdb_id)) return null;
      card = Object.assign({}, card, {id: card.tmdb_id});
    }
    return Number.isInteger(card.id) && card.id > 0 && clean(card.name || card.title) ? card : null;
  }
  function saved(card) {
    var name = target(card).card;
    return list().filter(function (item) { return item.card === name; });
  }
  // Something is still to come: a premiere, new episodes, or for half a year after
  // the last one a better quality or the right voice. A saved wait stays reachable.
  function awaited(card) {
    card = own(card);
    if (!card) return false;
    if (saved(card).length) return true;
    var last = card.name ? (card.last_episode_to_air || {}).air_date : card.release_date;
    if (day(last) && last >= today(180)) return true;
    if (card.name) return !!episode(card.next_episode_to_air) || !/^cancell?ed$|^ended$/i.test(card.status || '');
    return !day(last) && !/^released$/i.test(card.status || '');
  }
  function subscribe(card) {
    card = own(card);
    if (!key()) return L.Noty.show('Профиль ещё не загружен');
    function select(item) { var entry = find(item); if (entry) actions(entry); else edit(item); }
    var episodes = card.name && [card.next_episode_to_air, card.last_episode_to_air].filter(episode);
    if (!episodes) return select(target(card));
    var scope = sync.scope(), active = L.Activity.active();
    // Sources are searched by their own season numbers.
    splitCard(card, null, function (card, failed) {
      if (sync.scope() !== scope || L.Activity.active() !== active) return;
      if (failed) return L.Noty.show('Расписание недоступно. Попробуйте позже');
      episodes = [card.next_episode_to_air, card.last_episode_to_air].filter(episode);
      var items = episodes.map(function (ep) { return target(card, ep); });
      saved(card).forEach(function (item) { if (!items.some(function (other) { return id(other) === id(item); })) items.push(item); });
      if (!items.length) return L.Noty.show('Нет данных о следующей или последней серии. Попробуйте позже');
      choose('За какой серией следить?', items.map(function (item) {
        return {title: title(item), subtitle: item.date || 'Дата неизвестна', item: item};
      }), function (v) { select(v.item); });
    });
  }
  window.homelabSubscriptions = {calendar: calendar};
  cardActions().add({order: 2, title: 'Ждать выхода', fits: awaited, run: subscribe});
  $('head').append('<style>.menu__text[data-homelab-count]:after{content:" · " attr(data-homelab-count)}</style>');
  menuButton = L.Menu.addButton('<svg viewBox="0 0 24 24"><path d="M3 5h18v16H3zM7 2v6m10-6v6M3 10h18" stroke="currentColor" fill="none" stroke-width="2"/></svg>', 'Ожидаю', calendar).attr('data-action', 'homelab_releases');
  badge();
  if (sync.subscribe) sync.subscribe(function () {
    badge();
    if (job && job.scope !== sync.scope()) cancel();
    if (panel && panel.scope !== sync.scope()) {
      var back = panel.back;
      panel = null;
      if (L.Select.closeAll) L.Select.closeAll();
      // closeAll() hides the menu but leaves the remote on it.
      if (L.Controller.enabled().name === 'select') L.Controller.toggle(back);
    }
  });
  // HomelabSources and the native torrent UI share one parser. Yield on navigation.
  L.Listener.follow('activity', function (e) {
    if (e.type !== 'init' && e.type !== 'start') return;
    if (job) cancel();
    clearTimeout(wake);
    if (e.type === 'start') wake = setTimeout(tick, 30000);
  });
  if (L.Player.listener) L.Player.listener.follow('start', cancel);
  wake = setTimeout(tick, 30000);
  if (typeof setInterval === 'function') setInterval(tick, 120000);
})();
