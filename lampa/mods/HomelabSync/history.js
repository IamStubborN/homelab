// Built by tools/build.cjs from src/homelab-sync/history.js: edit the sources there and rebuild.
(function install() {
  'use strict';
  // Public methods exist before native storage, favorites and menu are initialized.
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
  if (!window.appready) return whenReady('history', install);
  var L = window.Lampa, sync = window.HomelabSync;
  if (!sync || window.homelabHistoryInstalled) return;
  if (!L.Maker || !L.Maker.make || !L.Component || !L.Component.add || !L.Menu ||
      !L.Menu.addButton || !L.Select || !L.Select.listener || !L.Select.opened || !L.Select.closeAll ||
      !L.Controller || !L.Controller.toggle || !L.Background || !L.Utils.cardImgBackground || !L.Utils.secondsToTimeHuman || !L.Noty || !L.Activity || !L.Activity.own || !L.Account.Api ||
      !L.Account.Api.watchHistory || !L.Account.Api.watchHistoryCard || !L.Api || !L.Api.sources || !L.Api.sources.tmdb ||
      !L.Api.sources.tmdb.get || !L.Router || !L.Router.call || !window.$) {
    console.warn('Homelab history screen disabled: incompatible extension API');
    return;
  }
  window.homelabHistoryInstalled = true;
  $('head').append($('<style></style>').text(
    '.homelab-history-tools{width:auto!important;max-width:13em;padding:0 .9em;border-radius:1em;background:rgba(255,255,255,.12);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.homelab-history-tools.focus{background:#fff;color:#111}' +
    '.homelab-history-progress{font-size:.95em;padding:.3em 0;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.homelab-history-when{font-size:.85em;opacity:.6;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.homelab-history-bar{position:absolute;left:.7em;right:.7em;bottom:.7em;height:.3em;border-radius:1em;background:rgba(255,255,255,.3);overflow:hidden;z-index:1;pointer-events:none}' +
    '.homelab-history-bar div{height:100%;border-radius:1em;background:#fff}' +
    '.homelab-history-bar.hide{display:none}' +
    '.homelab-history-summary{font-size:1.15em;padding:.8em 0}' +
    '.homelab-history-event{padding:.9em 1em;margin:.4em 0;border-radius:.6em;background:rgba(255,255,255,.06);line-height:1.4}' +
    '.homelab-history-event.focus,.homelab-history-event.selected{background:#fff;color:#000}' +
    '.homelab-history-event__head{display:-webkit-box;display:-webkit-flex;display:flex;-webkit-box-align:center;-webkit-align-items:center;align-items:center}' +
    '.homelab-history-event__title{-webkit-box-flex:1;-webkit-flex:1;flex:1;font-size:1.1em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.homelab-history-event__time{margin-left:1em;opacity:.6;-webkit-flex-shrink:0;flex-shrink:0}' +
    '.homelab-history-event__state{font-size:.9em;opacity:.7;margin-top:.2em}' +
    '.homelab-history-event__state:empty{display:none}' +
    '.homelab-history-event--watched .homelab-history-event__title:before{content:"";display:inline-block;width:.3em;height:.65em;margin:0 .6em .15em .1em;border-right:.15em solid currentColor;border-bottom:.15em solid currentColor;-webkit-transform:rotate(45deg);transform:rotate(45deg)}' +
    '.homelab-history-event .homelab-history-track{height:.25em;margin-top:.5em;border-radius:1em;background:rgba(255,255,255,.25);overflow:hidden}' +
    '.homelab-history-event.focus .homelab-history-track{background:rgba(0,0,0,.2)}' +
    '.homelab-history-track.hide{display:none}' +
    '.homelab-history-track div{height:100%;background:#fff}' +
    '.homelab-history-event.focus .homelab-history-track div{background:#000}'
  ));
  var panel, nextOptions = {}, metadata = {}, cachedPages = {}, cacheScope = '';
  var icon = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 3a9 9 0 1 1-8.5 12h2.2A7 7 0 1 0 5 10h3l-4 4-4-4h3a9 9 0 0 1 9-7m-1 4h2v5l4 2-1 1.7-5-3z"/></svg>';
  function label(value) { return $('<div></div>').text(value); }
  // Same wording as the Continue row: «S1 E29 · осталось 12 мин», «вчера».
  var DAY = 86400000, MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  function plural(n, forms) { var a = Math.abs(n) % 100, b = a % 10; return forms[a > 10 && a < 20 ? 2 : b === 1 ? 0 : b > 1 && b < 5 ? 1 : 2]; }
  function daysAgo(stamp) {
    var today = new Date(Date.now()), then = new Date(stamp);
    today.setHours(0, 0, 0, 0); then.setHours(0, 0, 0, 0);
    return Math.round((today.getTime() - then.getTime()) / DAY);
  }
  function calendar(stamp) {
    var date = new Date(stamp);
    return date.getDate() + ' ' + MONTHS[date.getMonth()] + (date.getFullYear() !== new Date(Date.now()).getFullYear() ? ' ' + date.getFullYear() : '');
  }
  function ago(stamp) {
    if (!(stamp > 0)) return '';
    var diff = Date.now() - stamp, days = daysAgo(stamp);
    if (diff < 60000) return 'только что';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' мин назад';
    if (days <= 0) return 'сегодня';
    if (days === 1) return 'вчера';
    return days < 7 ? days + ' ' + plural(days, ['день', 'дня', 'дней']) + ' назад' : calendar(stamp);
  }
  function dayTitle(stamp) { var days = daysAgo(stamp); return days <= 0 ? 'Сегодня' : days === 1 ? 'Вчера' : calendar(stamp); }
  function clock(stamp) { var date = new Date(stamp); return date.getHours() + ':' + ('0' + date.getMinutes()).slice(-2); }
  // Time left as short Russian copy: "осталось 1 ч 5 мин".
  function remaining(position, duration) {
    var rest = Math.max(0, duration - position), minutes = Math.round(rest / 60);
    if (rest < 60) return 'осталось меньше минуты';
    if (minutes < 60) return 'осталось ' + minutes + ' мин';
    return 'осталось ' + Math.floor(minutes / 60) + ' ч' + (minutes % 60 ? ' ' + minutes % 60 + ' мин' : '');
  }
  // Display only. A missing season is different from season zero (specials).
  function episodeLabel(season, episode) {
    if (!/^\d+$/.test(episode) || +episode < 1) return '';
    return (/^\d+$/.test(season) ? 'S' + (+season) + ' ' : '') + 'E' + (+episode);
  }
  function percentOf(row) { var value = row.duration > 0 ? row.position / row.duration * 100 : +row.percent || 0; return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10; }
  function stateText(row) { var percent = percentOf(row); return percent >= 90 ? 'просмотрено' : row.duration > 0 ? remaining(row.position, row.duration) : Math.round(percent) + '%'; }
  var PAGE = 20;
  function cardKey(card) { return (card.original_name || card.name ? 'tv_' : 'movie_') + card.id; }
  function episodeKey(event) { return event.season != null && event.episode != null ? event.season + ':' + event.episode : 'movie'; }
  function indexRows(rows) {
    var index = {};
    rows.forEach(function (row) {
      if (row.deleted) return;
      var extra = sync.extra(row), key = extra.card;
      if (!/^(tv|movie)_\d+$/.test(key)) return;
      var group = index[key] || (index[key] = {events: []});
      var event = {season: extra.season, episode: extra.episode, watched_at: row.watched_at, row: row};
      if (!group.last || group.last.watched_at < event.watched_at) group.last = event;
      if (percentOf(row) > 1) group.events.push(event);
    });
    return index;
  }
  function summary(card, group, events) {
    if (card.homelab_key.indexOf('tv_') === 0) {
      var episodes = {};
      (group ? group.events : []).concat(card.watch_history && card.watch_history.episodes || [], events || []).forEach(function (event) {
        var key = episodeKey(event);
        if (key !== 'movie') episodes[key] = true;
      });
      return 'Серии: ' + Object.keys(episodes).length + (card.number_of_episodes ? ' из ' + card.number_of_episodes : '');
    }
    var last = group && group.last.row;
    return last ? Math.round(percentOf(last)) + '% · ' + L.Utils.secondsToTimeHuman(last.position) : 'Просмотр';
  }
  function describe(card, group, flags) {
    var last = group && group.last, percent = last ? percentOf(last.row) : 0;
    var episode = last && last.episode > 0 ? episodeLabel(last.season, last.episode) + ' · ' : '';
    card.homelab_last = Math.max(last && last.watched_at || 0, card.watch_history && card.watch_history.watched_at || 0);
    card.homelab_summary = summary(card, group);
    card.homelab_watched = flags.watched || percent >= 90;
    card.homelab_line = {text: flags.watched ? '✓ Просмотрено' : last ? episode + stateText(last.row) : '', percent: percent >= 90 ? 0 : percent};
    return card;
  }
  function capital(text) { return text ? text.charAt(0).toUpperCase() + text.slice(1) : text; }
  function when(card) {
    var time = ago(card.homelab_last), tv = !!(card.original_name || card.name);
    return tv ? card.homelab_summary + (time ? ' · ' + time : '') : time || card.homelab_summary;
  }
  // Grid card: newest position, watched count with relative time, poster bar.
  function paintCard(entry) {
    var card = entry.card, line = card.homelab_line;
    entry.line.text(capital(line.text) || card.homelab_summary);
    entry.when.text(line.text ? when(card) : ago(card.homelab_last));
    entry.bar.toggleClass('hide', !(line.percent > 0)); entry.bar.find('div').css('width', line.percent + '%');
  }
  function resetScope() {
    var scope = sync.scope();
    if (scope !== cacheScope) { cachedPages = {}; metadata = {}; nextOptions = {}; cacheScope = scope; closePanel(); }
    return scope;
  }
  // Scope may contain credentials. Never write it into a storage key or value.
  function storageKey(scope) {
    if (!scope || !L.Utils.hash) return '';
    return 'homelab_history_' + L.Utils.hash(scope) + '_' + L.Utils.hash(scope.split('').reverse().join(''));
  }
  function historyData(scope, options, current) {
    var key = storageKey(sync.ownerKey ? sync.ownerKey() : scope), flags = readFlags();
    function readFlags() { return key && L.Storage.get(key, {}) || {}; }
    function flagsChanged() {
      var latest = readFlags();
      if (JSON.stringify(flags) === JSON.stringify(latest)) return false;
      flags = latest;
      return true;
    }
    var index = {}, previous, cub = {}, cubPage = 0, total = 1, oldestCub = Infinity, shown = {};
    function update() {
      var rows = sync.rows();
      // pull callbacks and subscribers can receive the very same snapshot.
      if (previous && previous.length === rows.length && rows.every(function (row, i) { return previous[i] === row; })) return;
      previous = rows;
      index = indexRows(rows);
    }
    function mark(id, name, enabled) {
      if (!current() || !key) return false;
      // Another retained activity may have edited this profile since we opened.
      var next = Object.assign({}, readFlags()), item = Object.assign({}, next[id]);
      if (enabled) item[name] = true; else delete item[name];
      if (item.hidden || item.watched) next[id] = item; else delete next[id];
      try { L.Storage.set(key, next, true, function () { L.Noty.show('Не удалось записать историю в хранилище устройства'); }); } catch (_) { return false; }
      flags = next;
      return true;
    }
    function fetchCub(done) {
      var page = ++cubPage;
      function receive(data) {
        if (!current()) return;
        total = data.total_pages || page;
        (data.results || []).forEach(function (card) {
          var id = cardKey(card);
          if (card.watch_history) oldestCub = Math.min(oldestCub, card.watch_history.watched_at || 0);
          if (/^(tv|movie)_\d+$/.test(id) && !cub[id]) cub[id] = card;
        });
        done();
      }
      L.Account.Api.watchHistory({page: page, group: 'card'}, function (data) {
        if (!current()) return;
        cachedPages[page] = data; receive(data);
      }, function () { receive(cachedPages[page] || {}); });
    }
    function describeCard(card) { return describe(card, index[card.homelab_key], flags[card.homelab_key] || {}); }
    function remainingCards(allDays) {
      var cards = [];
      Object.keys(Object.assign({}, cub, index)).forEach(function (id) {
        var flag = flags[id] || {}, tv = id.indexOf('tv_') === 0;
        if ((!allDays && shown[id]) || !!flag.hidden !== !!options.hidden || (options.type && options.type !== (tv ? 'tv' : 'movie'))) return;
        var card = Object.assign({source: 'tmdb'}, metadata[id], cub[id], {homelab_key: id, id: +id.split('_')[1]});
        if (metadata[id] && !(card.title || card.name || card.original_name)) Object.assign(card, metadata[id], {homelab_key: id, id: +id.split('_')[1]});
        describeCard(card);
        if (!allDays && options.day && options.day !== dayKey(card)) return;
        if (options.status === 'unknown' && (index[id] || card.homelab_watched) ||
            options.status === 'watched' && !card.homelab_watched ||
            options.status === 'progress' && (card.homelab_watched || !card.homelab_line.percent)) return;
        cards.push(card);
      });
      return cards.sort(function (a, b) {
        return (a.homelab_last - b.homelab_last) * (options.oldest ? 1 : -1) || a.homelab_key.localeCompare(b.homelab_key);
      });
    }
    function dayKey(card) { return String(new Date(card.homelab_last).setHours(0, 0, 0, 0)); }
    // A cached page or a batch of already named cards can complete synchronously.
    // Drain those in a loop and resume only when an asynchronous lookup returns.
    function repeatWhile(more, step, done) {
      function drain() {
        var waiting;
        function resume() {
          if (waiting) drain();
          else ready = true;
        }
        while (current() && more()) {
          var ready = false;
          step(resume);
          if (!ready) { waiting = true; return; }
        }
        if (current()) done();
      }
      drain();
    }
    function days(done) {
      repeatWhile(function () { return cubPage < total; }, fetchCub, function () { listDays(done); });
    }
    function listDays(done) {
      var groups = {}, items = [{title: 'Все даты', action: ''}];
      remainingCards(true).forEach(function (card) {
        var day = dayKey(card);
        if (!groups[day]) {
          groups[day] = {action: day, selected: options.day === day, count: 0};
          items.push(groups[day]);
        }
        groups[day].title = dayTitle(card.homelab_last) + ' · ' + (++groups[day].count);
      });
      done(items);
    }
    function resolve(cards, done) {
      var pending = cards.filter(function (card) { return !(card.title || card.name || card.original_name); });
      var next = 0, running = 0, draining = false;
      function worker() {
        if (draining || !current()) return;
        draining = true;
        while (running < 4 && next < pending.length && current()) {
          running++;
          (function (item) {
            var id = item.homelab_key;
            function complete(value) {
              if (!current()) return;
              if (value) {
                metadata[id] = value;
                Object.assign(item, value, {homelab_key: id, id: +id.split('_')[1]});
              }
              if (id.indexOf('tv_') === 0) {
                item.name = item.name || 'Сериал #' + item.id;
                item.original_name = item.original_name || item.name;
              } else item.title = item.title || 'Фильм #' + item.id;
              describeCard(item);
              running--; worker();
            }
            L.Api.sources.tmdb.get(id.replace('_', '/'), {}, complete, function () { complete(); });
          })(pending[next++]);
        }
        draining = false;
        if (!running && current()) done();
      }
      worker();
    }
    function read(page, done) {
      // A filtered or short CUB page may end before our 20th newest
      // position. Advance until later CUB groups cannot displace it.
      var cards, visible = [], offset = 0, query = (options.query || '').toLowerCase();
      function needPage() {
        if (cubPage >= total) return false;
        if (!cubPage || options.oldest || query) return true;
        cards = remainingCards();
        return cards.length < PAGE || oldestCub > cards[PAGE - 1].homelab_last;
      }
      function batch(next) {
        // Keep all four workers available even with one empty slot. Unconsumed
        // matches stay in the metadata cache for the next page, in original order.
        var part = cards.slice(offset, offset + Math.max(query ? 4 : 1, PAGE - visible.length));
        resolve(part, function () {
          for (var i = 0; i < part.length && visible.length < PAGE; i++) {
            var card = part[i];
            offset++;
            shown[card.homelab_key] = true;
            if (!query || [card.name, card.title, card.original_name, card.original_title, card.id].join(' ').toLowerCase().indexOf(query) >= 0)
              visible.push(card);
          }
          next();
        });
      }
      function finish() {
        var more = query ? (offset < cards.length ? 1 : 0) : Math.ceil((cards.length - offset) / PAGE);
        done({results: visible, page: page, total_pages: page + Math.max(cubPage < total ? 1 : 0, more)});
      }
      repeatWhile(needPage, fetchCub, function () {
        if (!cards || cubPage >= total) cards = remainingCards();
        repeatWhile(function () { return visible.length < PAGE && offset < cards.length; }, batch, finish);
      });
    }
    return {read: read, days: days, flagsChanged: flagsChanged, update: update, describe: describeCard, mark: mark, flags: function (id) { return flags[id] || {}; },
      group: function (id) { return index[id]; }};
  }
  function closePanel() {
    var previous = panel;
    panel = null;
    if (previous && previous.unsubscribe) previous.unsubscribe();
    if (previous && previous.visible && L.Select.opened()) L.Select.closeAll();
  }
  function showPanel(card, owner, data, change) {
    closePanel();
    var state = panel = {owner: owner, data: data, change: change, card: card, events: [], scope: sync.scope()};
    var api = window.homelabContinue;
    // The resume ledger may arrive after both TimeCode and CUB. Reuse the
    // displayed events without issuing another request or cancelling a pending one.
    if (api && typeof api.subscribe === 'function') state.unsubscribe = api.subscribe(function () {
      if (state.visible && ownsPanel(state)) renderPanel(state);
    });
    refreshPanel(state);
  }
  function eventNode() {
    var node = $('<div class="homelab-history-event selector"></div>');
    var head = $('<div class="homelab-history-event__head"></div>');
    var title = label('').addClass('homelab-history-event__title'), time = label('').addClass('homelab-history-event__time');
    var text = label('').addClass('homelab-history-event__state'), bar = $('<div class="homelab-history-track"><div></div></div>');
    node.append(head.append(title).append(time)).append(text).append(bar);
    return {html: node, noenter: true, update: function (line) {
      title.text(line.title); time.text(line.time); text.text(line.text);
      node.toggleClass('homelab-history-event--watched', line.percent >= 90);
      bar.toggleClass('hide', line.percent <= 1 || line.percent >= 90);
      bar.find('div').css('width', line.percent + '%');
    }};
  }
  function eventLines(group, events) {
    // A season/episode alone is not an event identity. Keep CUB repeats, and
    // collapse only matching observations from the two sources.
    var saved = {}, matches = {};
    function key(event) { return episodeKey(event) + '/' + event.watched_at; }
    var list = events.map(function (event) {
      var copy = Object.assign({}, event);
      matches[key(event)] = copy;
      return copy;
    });
    if (group) group.events.forEach(function (event) {
      var stamp = key(event);
      if (matches[stamp]) matches[stamp].row = event.row;
      else if (!saved[stamp]) list.push(event);
      saved[stamp] = true;
    });
    return list.sort(function (a, b) { return b.watched_at - a.watched_at; }).map(function (event) {
      var name = episodeKey(event), row = event.row;
      var identity = event.id != null ? 'cub_' + event.id : row ? 'position_' + name + '/' + (row.id || row.hash) : 'watch_' + key(event);
      return {id: identity, day: dayTitle(event.watched_at), title: episodeLabel(event.season, event.episode) || 'Просмотр',
        time: clock(event.watched_at), text: row ? capital(stateText(row)) : '', percent: row ? percentOf(row) : 0};
    });
  }
  // Navigation first in both home rows and the household history panel.
  function titleActions(tv, episode) {
    return [
      {action: 'source', title: 'Все источники', subtitle: (episode ? episode + ' · ' : '') + 'Все озвучки, источники и торренты'},
      {action: 'open', title: 'Открыть карточку', subtitle: tv ? 'Описание, сезоны и актёры' : 'Описание и актёры'}
    ];
  }

  // Lampa reuses the Select header. Only style its replaceable text node so
  // opening a different menu restores the native title without a global hook.
  function drawActionTitle(scroll) {
    if (!scroll || typeof scroll.render !== 'function') return;
    var root = scroll.render(true);
    var menu = root && root.closest && root.closest('.selectbox');
    var heading = menu && menu.querySelector('.selectbox__title');
    if (!heading || !heading.textContent) return;
    var text = heading.textContent, label = document.createElement('span');
    label.textContent = text;
    label.title = text;
    label.style.cssText = 'display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;line-height:1.22;max-height:2.44em';
    if (text.length > 32) label.style.fontSize = '.72em';
    heading.textContent = '';
    heading.appendChild(label);
  }
  function knownEpisode(item) {
    return item && /^\d+$/.test(item.season) && /^\d+$/.test(item.episode) && +item.episode > 0;
  }
  function historyTarget(card, group, events, resume) {
    var last = group && group.last, tv = card.homelab_key.indexOf('tv_') === 0;
    var target = {card: card.homelab_key, title: card.name || card.title, original: card.original_name || card.original_title,
      poster: card.poster_path, backdrop: card.backdrop_path};
    if (!tv && resume) return resume;
    if (tv) {
      var history = card.watch_history || {}, latest;
      function consider(event, stamp) {
        if (knownEpisode(event) && (!latest || +stamp > latest.watched_at)) {
          latest = {season: +event.season, episode: +event.episode, watched_at: +stamp || 0};
        }
      }
      // Continue has already reconciled TimeCode with the captured source.
      // CUB's episode inventory has no chronological ordering.
      if (!resume) consider(last, last && last.watched_at);
      consider(history.last || history, history.watched_at);
      events.forEach(function (event) { consider(event, event.watched_at); });
      // A late observation of the completed episode must not undo auto-advance.
      if (resume && (!latest || !(latest.watched_at > resume.observed) || episodeKey(latest) === episodeKey(resume) ||
          resume.advance && episodeKey(latest) === episodeKey(resume.advance))) return resume;
      if (!latest) return target;
      target.season = latest.season; target.episode = latest.episode;
      if (!last || !knownEpisode(last) || +last.season !== target.season || +last.episode !== target.episode) return target;
    }
    if (last && last.row && percentOf(last.row) < 90) {
      target.position = last.row.position; target.duration = last.row.duration;
    }
    return target;
  }
  function resumeEntry(id) {
    var api = window.homelabContinue;
    if (!api || typeof api.resume !== 'function') return;
    if (typeof api.find === 'function') return api.find(id);
    if (typeof api.list === 'function') return api.list().filter(function (entry) { return entry.card === id; })[0];
  }
  function panelChoices(state) {
    var id = state.card.homelab_key, resume = resumeEntry(id);
    if (resume && id.indexOf('tv_') === 0) {
      if (!knownEpisode(resume)) resume = null;
      else resume = Object.assign({}, resume, {season: +resume.season, episode: +resume.episode});
    }
    return {resume: resume, source: historyTarget(state.card, state.data.group(id), state.events, resume)};
  }
  function ownsPanel(state) { return panel === state && state.scope === sync.scope() && L.Activity.own(state.owner); }
  function refreshPanel(state, fresh) {
    var seq = state.sequence = (state.sequence || 0) + 1;
    function fetched() {
      if (!ownsPanel(state) || state.sequence !== seq) return;
      state.data.update();
      L.Account.Api.watchHistoryCard(state.card.homelab_key, function (events) { received(events, false); }, function () { received(state.events, true); });
    }
    function received(events, cubError) {
      if (!ownsPanel(state) || state.sequence !== seq || (state.selection ? !state.visible : L.Select.opened())) return;
      state.events = events;
      state.cubError = cubError;
      renderPanel(state);
    }
    if (fresh) fetched(); else sync.pull(fetched);
  }
  function renderPanel(state) {
    var id = state.card.homelab_key, events = state.events;
    var group = state.data.group(id), flags = state.data.flags(id);
    var lines = eventLines(group, events);
    var choices = panelChoices(state), resumable = choices.resume, target = choices.source;
    var title = summary(state.card, group, events), warning = sync.error() ? 'Прогресс не обновлён: показаны последние полученные данные' : state.cubError ? 'История CUB не обновлена: показаны последние полученные события' : '';
    var subtitle = knownEpisode(target) ? episodeLabel(target.season, target.episode) : '';
    var resumeSubtitle = knownEpisode(resumable) ? episodeLabel(resumable.season, resumable.episode) : '';
    var layout = JSON.stringify([warning, !!resumable, subtitle, resumeSubtitle, lines.map(function (line) { return [line.id, line.day]; })]);
    if (state.visible && state.layout === layout) {
      state.summary.text(title);
      lines.forEach(function (line, i) { state.nodes[i].update(line); });
      return;
    }
    state.layout = layout;
    state.summary = label(title).addClass('homelab-history-summary');
    var items = [{html: state.summary, noenter: true}], day;
    if (warning) items.unshift({html: label(warning), noenter: true});
    items = items.concat(titleActions(id.indexOf('tv_') === 0, subtitle));
    if (/^tv_\d+$/.test(id) && window.homelabContinue && typeof window.homelabContinue.recoverSeries === 'function')
      items.push({title: 'Я уснул', subtitle: 'Выбрать серию из истории', action: 'recover-series'});
    if (resumable) items.push({title: 'Продолжить', subtitle: resumeSubtitle, resume: true, action: 'resume'});
    items.push({title: flags.watched ? 'Снять отметку просмотра' : 'Отметить просмотренным', subtitle: 'Только в «Истории дома» на этом устройстве', action: 'mark', enabled: !flags.watched});
    items.push({title: flags.hidden ? 'Вернуть в историю' : 'Скрыть из истории', action: flags.hidden ? 'restore' : 'hide'});
    state.nodes = lines.map(function (line) {
      if (line.day !== day) { day = line.day; items.push({title: day, separator: true}); }
      var node = eventNode();
      node.action = line.id; node.update(line); items.push(node);
      return node;
    });
    if (state.visible) {
      items.forEach(function (item) { if (state.focus && item.action === state.focus) item.selected = true; });
      if (L.Select.opened()) L.Select.closeAll();
    }
    var selection = state.selection = {title: 'История дома · ' + (state.card.name || state.card.title || ''), items: items, nomark: true, onFullDraw: drawActionTitle,
      onFocus: function (item) { state.focus = item.action; },
      onBack: function () { if (state.selection === selection && ownsPanel(state)) { closePanel(); L.Controller.toggle('content'); } },
      onSelect: function (item) {
        if (state.selection !== selection || !ownsPanel(state)) return;
        var current;
        if (item.resume || item.action === 'source') {
          state.data.update();
          current = panelChoices(state)[item.action];
          // Native Select closes before onSelect. Show a changed episode
          // for confirmation, but silently accept a newer position on this one.
          if (!current || episodeKey(current) !== episodeKey(choices[item.action])) {
            state.focus = item.action;
            return renderPanel(state);
          }
        }
        closePanel(); L.Controller.toggle('content');
        if (item.action === 'recover-series') window.homelabContinue.recoverSeries(id);
        else if (item.resume) window.homelabContinue.resume(current);
        else if (item.action === 'source' && window.homelabContinue && typeof window.homelabContinue.resume === 'function') window.homelabContinue.resume(current, {choose: true});
        else if (item.action === 'open' || item.action === 'source') L.Router.call('full', state.card);
        else state.change(id, item.action, item.enabled);
      }
    };
    L.Select.show(state.selection);
  }
  function selectState(event) { if (panel) panel.visible = event.active === panel.selection; }
  L.Select.listener.follow('fullshow', selectState);
  L.Select.listener.follow('toggle', selectState);
  function History(object) {
    var comp = L.Maker.make('Category', object, function (helper) { return helper.MASK.base; });
    var destroyed = false, loading = false, page = 1, labels = {}, button, keyboard;
    var scope = resetScope(), obsolete = false, containerStyle;
    var generation = sync.generation && sync.generation();
    var options = Object.assign({}, nextOptions), data = historyData(scope, options, current);
    object.page = 1;
    function current() { return !destroyed && !obsolete && scope === sync.scope() && (!sync.generation || generation === sync.generation()); }
    function read(done) {
      loading = true;
      data.update();
      data.read(page, function (result) {
        loading = false;
        comp.total_pages = result.total_pages;
        done(result);
      });
    }
    function reload() {
      if (!current()) return;
      nextOptions = options;
      comp.next_wait = true;
      if (comp.activity && typeof comp.activity.refresh === 'function') comp.activity.refresh();
      else L.Noty.show('Откройте «Историю дома» заново');
    }
    function choose(title, items, done) {
      if (!current() || !L.Activity.own(comp) || L.Select.opened()) return;
      closePanel();
      var state = panel = {owner: comp, scope: scope};
      function finish(item) {
        if (panel !== state || !current()) return;
        closePanel(); L.Controller.toggle('content');
        if (item) done(item.action);
      }
      state.selection = {title: title, items: items, onSelect: finish, onBack: function () { finish(); }};
      L.Select.show(state.selection);
    }
    function change(id, action, enabled) {
      function apply() {
        if (!data.mark(id, action === 'mark' ? 'watched' : 'hidden', action === 'mark' ? enabled : action === 'hide')) return L.Noty.show('Не удалось сохранить изменение');
        if (action === 'restore') options.hidden = false;
        reload();
      }
      if (action === 'restore' || action === 'mark') return apply();
      if (action !== 'hide') return;
      choose('Скрыть из «Истории дома»?', [
        {title: 'Отмена', action: 'cancel'},
        {title: 'Скрыть на этом устройстве', subtitle: 'Позиция, «Продолжить» и CUB сохранятся. Вернуть можно в разделе «Скрытые».', action: 'confirm'}
      ], function (answer) { if (answer === 'confirm') apply(); });
    }
    function controls() {
      var items = [
        {title: 'Поиск в истории', action: 'search'},
        {title: 'По дням', action: 'days'},
        {title: 'Сбросить фильтры', action: 'reset'},
        {title: options.hidden ? 'Показать историю' : 'Скрытые', action: 'hidden'},
        {title: 'Тип', separator: true},
        {title: 'Фильмы', action: 'movie', selected: options.type === 'movie'},
        {title: 'Сериалы', action: 'tv', selected: options.type === 'tv'},
        {title: 'Фильм или последняя серия', separator: true},
        {title: 'В процессе', action: 'progress', selected: options.status === 'progress'},
        {title: 'Просмотрено', action: 'watched', selected: options.status === 'watched'},
        {title: 'Без сохранённой позиции', action: 'unknown', selected: options.status === 'unknown'},
        {title: 'По дате просмотра', separator: true},
        {title: 'Сначала новые', action: 'newest', selected: !options.oldest},
        {title: 'Сначала старые', action: 'oldest', selected: !!options.oldest}
      ];
      choose('История дома' + (options.query ? ' · ' + options.query : ''), items, function (action) {
        if (action === 'days') {
          if (loading) return L.Noty.show('Загружаем историю…');
          loading = true;
          data.days(function (days) {
            loading = false;
            choose('По дате последнего просмотра', days, function (day) { options.day = day; reload(); });
          });
          return;
        }
        if (action === 'search') {
          if (!L.Input || !L.Input.edit) return L.Noty.show('Клавиатура недоступна');
          return keyboard = L.Input.edit({title: 'Поиск в истории', value: options.query || '', nosave: true}, function (query) {
            keyboard = null;
            if (!current() || !L.Activity.own(comp)) return;
            L.Controller.toggle('content');
            options.query = query.trim(); reload();
          });
        }
        if (action === 'reset' || action === 'hidden') options = {hidden: action === 'hidden' && !options.hidden};
        else if (action === 'movie' || action === 'tv') options.type = options.type === action ? '' : action;
        else if (action === 'progress' || action === 'watched' || action === 'unknown') options.status = options.status === action ? '' : action;
        else options.oldest = action === 'oldest';
        reload();
      });
    }
    function removeTools() {
      if (button) button.remove();
      button = null;
      if (keyboard && keyboard.listener && keyboard.listener.send) keyboard.listener.send('back', {});
      keyboard = null;
    }
    function repaint() {
      data.update();
      Object.keys(labels).forEach(function (key) {
        var entry = labels[key], card = data.describe(entry.card);
        var stamp = JSON.stringify([card.homelab_summary, card.homelab_line, ago(card.homelab_last)]);
        if (stamp === entry.stamp) return;
        entry.stamp = stamp; paintCard(entry);
      });
    }
    // Background polls repaint visible progress in place; rebuilding the
    // activity would reset TV focus, scroll and pagination.
    var unsubscribe = sync.subscribe(function () {
      if (destroyed || obsolete) return;
      if (resetScope() !== scope || !current()) {
        // Category may still append queued chunks and reattach virtual pages.
        // Hide their container until this slide is rebuilt, even if it is paused.
        obsolete = true;
        labels = {}; removeTools();
        unsubscribe();
        try {
          if (containerStyle) containerStyle.display = 'none';
        } catch (error) {
          try { comp.render(true).style.display = 'none'; }
          catch (ignored) { console.warn('Homelab history container could not be hidden'); }
        }
        // Some clients lack slide refresh. Leave the old screen hidden until reopened.
        try {
          if (comp.activity && typeof comp.activity.refresh === 'function') comp.activity.refresh();
        } catch (error) { console.warn('Homelab history slide refresh failed'); }
        return;
      }
      if (loading || !L.Activity.own(comp)) return;
      repaint();
      if (panel && panel.card && panel.owner === comp && panel.visible) refreshPanel(panel, true);
    });
    comp.use({
      onStart: function () {
        if (!current() || !scope) return;
        if (data.flagsChanged()) return reload();
        repaint();
        if (!L.Head || !L.Head.addElement) return;
        removeTools();
        var text = options.hidden ? 'Скрытые' : options.query || (options.type || options.status || options.oldest || options.day ? 'Фильтры •' : 'Поиск и фильтры');
        button = $('<div class="head__action selector homelab-history-tools"></div>').text(text);
        L.Head.addElement(button, controls);
      },
      // Lampa replaces Category.start with Empty.start on a zero-result page.
      onEmpty: function () {
        if (this.empty_class && this.empty_class.use) this.empty_class.use({
          onStart: function () { if (current() && data.flagsChanged()) reload(); }
        });
      },
      onPause: removeTools,
      onCreate: function () {
        if (!current()) return;
        // Lampa attaches the slide after construction. Capture a hideable container
        // now, before requesting personal data, even if a later teardown drops body.
        var self = this, container = comp.body;
        if ((!container || !container.style) && typeof comp.render === 'function') container = comp.render(true);
        containerStyle = container && container.style;
        if (!containerStyle) {
          obsolete = true; unsubscribe();
          self.empty();
          console.warn('Homelab history disabled: missing category container');
          return;
        }
        if (!scope) { self.empty(); return; }
        if (comp.params) comp.params.empty = {
          title: options.hidden ? 'Скрытых записей нет' : 'Здесь пока пусто',
          descr: ['hidden', 'query', 'type', 'status', 'day', 'oldest'].some(function (name) { return options[name]; }) ?
            'Измените фильтры или проверьте скрытые записи.' : 'Фильмы и серии появятся здесь после просмотра на любом устройстве дома.',
          buttons: [{title: 'Поиск и фильтры', onEnter: controls}]
        };
        loading = true;
        sync.pull(function (error) {
          if (!current()) return;
          if (error && sync.rows().length) L.Noty.show('История не обновлена: показаны последние полученные данные');
          if (error && !sync.rows().length) L.Noty.show('Прогресс временно недоступен');
          read(function (data) {
            if (data.results.length) self.build(data); else self.empty();
          });
        });
      },
      onNext: function (resolve, reject) {
        if (!current() || loading) { object.page = page; return reject(); }
        page++;
        read(resolve);
      },
      onInstance: function (item, card) {
        item.use({
          onCreate: function () {
            if (!current()) return;
            var root = $(this.render()), entry = {card: card, line: label('').addClass('homelab-history-progress'), when: label('').addClass('homelab-history-when'),
              bar: $('<div class="homelab-history-bar"><div></div></div>')};
            entry.stamp = JSON.stringify([card.homelab_summary, card.homelab_line, ago(card.homelab_last)]);
            labels[card.homelab_key] = entry; paintCard(entry);
            root.append(entry.line).append(entry.when); root.find('.card__view').append(entry.bar);
          },
          onEnter: function () { if (current()) showPanel(card, comp, data, change); },
          onFocus: function () { if (current()) L.Background.change(L.Utils.cardImgBackground(card)); }
        });
      },
      onDestroy: function () { destroyed = true; labels = {}; removeTools(); if (panel && panel.owner === comp) closePanel(); unsubscribe(); }
    });
    return comp;
  }
  L.Component.add('homelab_history', History);
  L.Menu.addButton(icon, 'История дома', function () {
    nextOptions = {};
    L.Activity.push({ component: 'homelab_history', title: 'История дома', page: 1 });
  }).attr('data-action', 'homelab_history');
})();
