(function install() {
  'use strict';
  // @include shared/when-ready.js
  // @include shared/card-actions.js
  // @include shared/season-split.js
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
