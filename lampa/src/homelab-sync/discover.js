(function install() {
  'use strict';
  // @include shared/when-ready.js
  // @include shared/card-actions.js
  if (!window.appready) return whenReady('discover', install);
  var L = window.Lampa, sync = window.HomelabSync, active;
  if (!L || !sync || !sync.scope || !sync.generation || !sync.subscribe || !sync.rows || !sync.extra || window.homelabDiscoverInstalled || !L.Api || !L.Api.sources || !L.Api.sources.tmdb ||
      !L.Select || !L.Select.closeAll || !L.Select.opened || !L.Menu || !L.Menu.addButton ||
      !L.Activity || !L.Activity.active || !L.Controller || !L.Router || !L.Listener || !window.$) return;
  window.homelabDiscoverInstalled = true;

  function list(value) { return Array.isArray(value) ? value : []; }
  function label(value) { return String(value || '').replace(/[<>{}]/g, '').trim().slice(0, 110); }
  function title(card) { return label(card.title || card.name); }
  function kind(card) { return card.media_type || (card.name || card.original_name ? 'tv' : 'movie'); }
  function key(card) { return kind(card) + '_' + card.id; }
  function valid(card) {
    return card && (!card.tmdb_id || +card.tmdb_id === +card.id) && !card.adult && /^(movie|tv)_[1-9]\d{0,9}$/.test(key(card)) && title(card) &&
      (!card.source || /^(tmdb|cub)$/.test(card.source));
  }
  function date(card) {
    var value = card.release_date || card.first_air_date || card.air_date;
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
  }
  function today() {
    var now = new Date();
    return [now.getFullYear(), ('0' + (now.getMonth() + 1)).slice(-2), ('0' + now.getDate()).slice(-2)].join('-');
  }
  function favorites(type) {
    if (!sync.scope()) return [];
    try { return list(L.Favorite.get({type: type})).filter(valid); } catch (_) { return []; }
  }
  function profile() {
    var seen = {}, started = {}, recent = [], episodes = {};
    if (!sync.scope()) return {seen: seen, started: started, seeds: [], episodes: episodes};
    favorites('viewed').forEach(function (card) { seen[key(card)] = true; });
    favorites('history').forEach(function (card) { started[key(card)] = true; });
    sync.rows().forEach(function (row) {
      if (!row || row.deleted) return;
      var extra = sync.extra(row), id = extra.card;
      if (!/^(tv|movie)_\d+$/.test(id)) return;
      var progress = row.duration > 0 ? 100 * row.position / row.duration : +row.percent;
      if (!(progress > 1)) return;
      started[id] = true;
      if (progress < 90) return;
      if (id.indexOf('movie_') === 0) seen[id] = true;
      else if (extra.episode > 0) episodes[id + '_' + extra.season + '_' + extra.episode] = true;
      recent.push({id: +id.split('_')[1], media_type: id.split('_')[0], title: label(extra.title), time: +new Date(row.watched_at) || 0});
    });
    recent.sort(function (a,b) { return b.time - a.time; });
    var indexed = {}, seeds = favorites('like').concat(recent, favorites('history')).filter(function (card) {
      if (indexed[key(card)]) return false;
      indexed[key(card)] = true;
      started[key(card)] = true;
      return true;
    });
    return {seen: seen, started: started, seeds: seeds, episodes: episodes};
  }

  // Every request belongs to one profile and one foreground selection.
  function current(job) {
    var scope = sync.scope(), generation = sync.generation();
    return active === job && job.scope === scope && job.generation === generation && job.owner === L.Activity.active();
  }
  function cancel(job) {
    if (active !== job) return;
    active = null;
    job.requests.forEach(function (xhr) { xhr.abort(); });
  }
  // The menu is already hidden here, so the remote needs a controller even when the profile changed.
  function release(job) {
    if (active !== job) return;
    cancel(job);
    L.Controller.toggle(job.controller);
  }
  var loading = [{title: 'Загрузка…', subtitle: 'Нажмите для отмены'}];
  function retry(run) { return [{title: 'Не удалось загрузить. Повторить', run: run}]; }
  function show(job, heading, items) {
    if (!current(job)) return;
    // The waiting menu is gone without Back or a choice: something else took the screen.
    if (job.menu && job.menu.waiting && !L.Select.opened()) return cancel(job);
    if (job.menu && L.Select.opened()) L.Select.closeAll();
    var menu = job.menu = {
      title: heading, items: items, nomark: true, waiting: items === loading,
      onBack: function () { release(job); },
      onSelect: function (item) {
        if (job.menu !== menu) return;
        if (!current(job)) return release(job);
        if (item.run) return item.run();
        cancel(job);
        L.Controller.toggle(item.card ? 'content' : job.controller);
        if (item.card) L.Router.call('full', Object.assign({}, item.card, {source: 'tmdb'}));
      }
    };
    L.Select.show(menu);
  }
  function begin(controller, heading) {
    if (active) cancel(active);
    var job = active = {controller: controller, owner: L.Activity.active(), requests: [], scope: sync.scope(), generation: sync.generation()};
    if (heading) show(job, heading, loading);
    return job;
  }
  if (L.Select.listener && L.Select.listener.follow) L.Select.listener.follow('preshow', function (e) {
    if (active && e.active !== active.menu) cancel(active);
  });
  sync.subscribe(function () {
    if (active && !current(active)) {
      var job = active;
      cancel(job);
      if (L.Select.opened()) L.Select.closeAll();
      if (L.Controller.enabled().name === 'select') L.Controller.toggle(job.controller);
    }
  });
  function tmdb(job, path) {
    return new Promise(function (resolve) {
      var timer = setTimeout(finish, 8000);
      function finish(result) { clearTimeout(timer); resolve(current(job) && result || {failed: true}); }
      if (!current(job)) return finish();
      try { L.Api.sources.tmdb.get(path, {}, finish, function () { finish(); }); } catch (_) { finish(); }
    });
  }
  // Only query the configured same-origin server. Never forward the sync query.
  function origin() {
    var base = window.homelabSyncConfig && window.homelabSyncConfig.url;
    if (!base) return '';
    try {
      var url = new window.URL(base, window.location.href);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password && window.location.origin === url.origin ? url.origin : '';
    } catch (_) { return ''; }
  }
  function local(job, path, timeout) {
    return new Promise(function (resolve) {
      var host = origin();
      if (!current(job) || !host || !window.XMLHttpRequest) return resolve(null);
      var xhr = new window.XMLHttpRequest();
      job.requests.push(xhr);
      xhr.onerror = xhr.onabort = xhr.ontimeout = function () { resolve(null); };
      xhr.onload = function () {
        if (xhr.status !== 200 || !current(job)) return resolve(null);
        try { resolve(JSON.parse(xhr.responseText)); } catch (_) { resolve(null); }
      };
      try { xhr.open('GET', host + path); xhr.timeout = timeout; xhr.send(); } catch (_) { resolve(null); }
    });
  }

  // This checks the local index only. It never opens a stream or promises playback.
  function availability(job, card) {
    var path = '/jacred/api/v1.0/torrents?exact=true&relased=' + date(card).slice(0,4) +
      '&search=' + encodeURIComponent(title(card)) + '&altname=' + encodeURIComponent(label(card.original_name || card.original_title));
    return local(job, path, 2600).then(function (rows) {
      if (!Array.isArray(rows)) return 'Каталог недоступен';
      var found = rows.some(function (r) {
        return r && +r.relased === +date(card).slice(0,4) && /^magnet:\?xt=urn:btih:/i.test(r.magnet) &&
          (kind(card) === 'tv' ? list(r.seasons).length > 0 || list(r.types).some(function (t) { return /serial/.test(t); })
            : !list(r.seasons).length && !list(r.types).some(function (t) { return /serial/.test(t); }));
      });
      return found ? 'Есть в JacRed' : 'В JacRed не найдено';
    });
  }
  function tonight(mode) {
    var job = begin('menu', 'Что посмотреть сегодня'), data = profile(), seeds = mode.seeds || data.seeds.slice(0,2);
    var options = [], known = {}, day = today(), fallback = false, failed = false;
    function again() { tonight(mode); }
    function add(card, reason) {
      if (!valid(card) || !date(card) || date(card) > day || known[key(card)] || data.seen[key(card)] || data.started[key(card)]) return;
      if (mode.genre && list(card.genre_ids).indexOf(mode.genre) < 0 && !list(card.genres).some(function (g) { return g && g.id === mode.genre; })) return;
      known[key(card)] = true;
      options.push({card: card, reason: reason});
    }
    var bookmarks = favorites('book').concat(favorites('wath'));
    function bookmark(card) { add(card, 'Из ваших закладок'); }
    if (!mode.ai) bookmarks.slice(0,2).forEach(bookmark);
    var searches = seeds.map(function (seed) {
      var path = kind(seed) + '/' + seed.id;
      if (mode.ai) return local(job, '/ai/generate/recommend/' + seed.id + '/' + kind(seed), 30000);
      return tmdb(job, path + '/recommendations');
    });
    Promise.all(searches).then(function (responses) {
      failed = responses.some(function (r) { return !r || r.failed; });
      var batches = responses.map(function (r) { return list(r && r.results); });
      for (var n = 0; n < 20; n++) batches.forEach(function (batch, i) {
        add(batch[n], title(seeds[i]) ? 'Похоже на «' + title(seeds[i]) + '»' : 'По вашей истории');
      });
      fallback = mode.ai && !options.length;
      bookmarks.forEach(bookmark);
      if (options.length >= 5) return;
      return tmdb(job, mode.genre ? 'discover/movie?with_genres=' + mode.genre : 'movie/popular').then(function (response) {
        failed = failed || !!response.failed;
        list(response.results).forEach(function (card) { add(card, mode.genre ? 'По настроению' : 'Популярно в TMDB'); });
      });
    }).then(function () {
      // At most two parallel index lookups, no provider probes or background scans.
      var picks = options.slice(0,5), index = 0;
      function checkNext() {
        var choice = picks[index++];
        if (!choice || !current(job)) return;
        return availability(job, choice.card).then(function (status) {
          choice.status = status;
          return checkNext();
        });
      }
      return Promise.all([checkNext(), checkNext()]).then(function () { return picks; });
    }).then(function (picks) {
      function rank(choice) { return choice.status === 'Есть в JacRed' ? 1 : 0; }
      var items = picks.sort(function (a,b) { return rank(b) - rank(a); }).map(function (choice) {
        return {title: title(choice.card) + ' · ' + date(choice.card).slice(0,4), subtitle: choice.reason + ' · ' + choice.status, card: choice.card};
      });
      show(job, fallback ? 'Без ИИ · Другие варианты' : mode.title, items.length ? items : failed ? retry(again) : [{title: 'Нет подходящих вариантов', subtitle: 'Попробуйте другую подборку'}]);
    }).catch(function () { show(job, mode.title, retry(again)); });
  }
  var icon = '<svg viewBox="0 0 24 24"><path stroke="currentColor" fill="none" stroke-width="2" d="M3 5h18v14H3zM10 9l5 3-5 3z"/></svg>';
  L.Menu.addButton(icon, 'Что посмотреть сегодня', function () {
    var job = begin('menu');
    var modes = [job.scope ? {title: 'Для меня', subtitle: 'По закладкам, избранному и истории'} : {title: 'Популярные фильмы', subtitle: 'Подборка TMDB без истории профиля'},
      {title: 'Посмеяться', genre: 35}, {title: 'Фантастика', genre: 878}, {title: 'Пощекотать нервы', genre: 53}];
    var seeds = profile().seeds.filter(function (seed) { return title(seed); }).slice(0,2);
    if (seeds.length && origin() && window.XMLHttpRequest) modes.push({title: 'Подборка с ИИ', ai: true, subtitle: 'Передать модели описания ' + seeds.map(function (s) { return '«' + title(s) + '»'; }).join(', '), seeds: seeds});
    modes.forEach(function (mode) { mode.run = function () { tonight(mode); }; });
    show(job, 'Что посмотреть сегодня', modes);
  }).attr('data-action', 'homelab_tonight');

  function order(card) {
    var job = begin('content', 'Порядок просмотра');
    var data = profile(), path = kind(card) + '/' + card.id, day = today();
    function failed() { show(job, 'Порядок просмотра', retry(function () { order(card); })); }
    function missing() { show(job, 'Порядок просмотра', [{title: 'В TMDB нет данных о коллекции'}]); }
    function episodes(season) {
      var number = season.season_number, heading = number ? 'Сезон ' + number : 'Спецвыпуски';
      show(job, heading, loading);
      return tmdb(job, path + '/season/' + number).then(function (group) {
        if (group.failed) return show(job, heading, retry(function () { episodes(season); }));
        var selected = false;
        var rows = list(group.episodes_original || group.episodes).filter(function (e) {
          return e && e.season_number === number && Number.isInteger(e.episode_number) && e.episode_number > 0;
        }).sort(function (a,b) { return a.episode_number - b.episode_number; }).map(function (e) {
          var watched = data.episodes[key(card) + '_' + number + '_' + e.episode_number];
          var released = date(e) && date(e) <= day, pick = !selected && !watched && released;
          if (pick) selected = true;
          return {title: (watched ? '✓ ' : pick ? '▶ ' : '') + 'Серия ' + e.episode_number,
            subtitle: (date(e) || 'Дата неизвестна') + (pick ? ' · Смотреть дальше' : ''), selected: !!pick,
            run: function () {
              if (!released) return show(job, heading, rows);
              cancel(job);
              L.Controller.toggle('content');
              var item = {card: key(card), season: number, episode: e.episode_number, advance: true};
              if (!window.HomelabSources || !window.HomelabSources.browse || !window.HomelabSources.browse(item, card)) L.Router.call('full', card);
            }};
        });
        show(job, heading, rows.length ? rows : [{title: 'Нет данных о сериях'}]);
      });
    }
    function display(parts, heading, tv) {
      var used = {}, next = false;
      var items = parts.filter(function (p) {
        if (!p || (tv ? !Number.isInteger(p.season_number) || p.season_number < 0 : !valid(p))) return false;
        var id = tv ? p.season_number : p.id;
        if (used[id]) return false;
        used[id] = true;
        return true;
      }).sort(function (a,b) { return (date(a) || '9999').localeCompare(date(b) || '9999'); }).map(function (p,i) {
        var seen = data.seen[key(p)], extra = '';
        if (tv) {
          var count = 0, prefix = key(card) + '_' + p.season_number + '_';
          Object.keys(data.episodes).forEach(function (id) { if (id.indexOf(prefix) === 0) count++; });
          seen = p.episode_count > 0 && count === p.episode_count;
          extra = ' · Серий просмотрено ' + count + '/' + (p.episode_count || '?');
        }
        var pick = !next && !seen && date(p) && date(p) <= day && (!tv || p.season_number > 0);
        if (pick) next = true;
        var name = tv ? (p.season_number === 0 ? 'Спецвыпуски' : 'Сезон ' + p.season_number) : title(p);
        return {title: (seen ? '✓ ' : pick ? '▶ ' : '') + (i+1) + '. ' + name,
          subtitle: (date(p) || 'Дата неизвестна') + extra + (pick ? ' · Смотреть дальше' : ''), selected: !!pick, card: tv ? null : p, run: tv ? function () { episodes(p); } : null};
      });
      if (!items.length) return missing();
      show(job, label(heading) + ' · По дате выхода', items);
    }
    tmdb(job, path).then(function (details) {
      if (details.failed) return failed();
      if (+details.id !== +card.id || (card.source === 'cub' && date(details) && date(card) && date(details) !== date(card))) return missing();
      if (kind(card) === 'tv') return display(list(details.seasons), title(card), true);
      var collection = details.belongs_to_collection;
      if (!collection || !/^[1-9]\d*$/.test(collection.id)) return missing();
      return tmdb(job, 'collection/' + collection.id).then(function (data) {
        if (data.failed) return failed();
        if (+data.id !== +collection.id || !list(data.parts).some(function (p) { return p && +p.id === +card.id; })) return missing();
        display(data.parts, data.name || collection.name, false);
      });
    }).catch(failed);
  }
  cardActions().add({order: 3, title: 'Порядок просмотра', run: order, fits: function (card) {
    var collection = card.belongs_to_collection;
    return !!valid(card) && (kind(card) === 'tv' || !!collection && /^[1-9]\d*$/.test(collection.id));
  }});
})();
