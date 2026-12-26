// Built by tools/build.cjs from src/homelab-sync/recap.js: edit the sources there and rebuild.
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
  if (!window.appready) return whenReady('recap', install);
  var L = window.Lampa, sync = window.HomelabSync, panel;
  if (window.homelabRecap || !sync || !sync.scope || !sync.rows || !sync.extra || !L || !L.Listener ||
      !L.Activity || !L.Select || !L.Modal || !L.Modal.listener || !L.Controller || !L.Noty || !window.$ || !window.fetch) return;
  window.homelabRecap = true;

  // Newer rewinds and deletions override older completed rows. Never fill gaps.
  function completed(id) {
    var latest = {};
    sync.rows().forEach(function (row) {
      var ep = sync.extra(row);
      if (!ep || ep.card !== 'tv_' + id || !Number.isInteger(ep.season) || ep.season < 0 || ep.season > 9999 ||
          !Number.isInteger(ep.episode) || ep.episode < 1 || ep.episode > 99999) return;
      var key = ep.season + ':' + ep.episode, at = +row.watched_at || 0;
      var done = !row.deleted && row.duration > 0 && row.position / row.duration >= .9;
      if (!latest[key] || latest[key].at < at || (latest[key].at === at && !done))
        latest[key] = {at: at, done: done, season: ep.season, episode: ep.episode};
    });
    return Object.keys(latest).filter(function (key) { return latest[key].done; }).map(function (key) {
      var ep = latest[key];
      return {season: ep.season, episode: ep.episode};
    }).sort(function (a, b) { return a.season - b.season || a.episode - b.episode; });
  }

  // Only the configured server may receive viewing data. Never forward the sync query.
  function endpoint() {
    var config = window.homelabSyncConfig, base = config && config.url;
    if (!base) return '';
    try {
      var url = new window.URL(base, window.location.href);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.origin !== window.location.origin) return '';
      return url.origin + '/ai/recap';
    } catch (_) { return ''; }
  }
  function post(path, body, session, audio) {
    var abort = window.AbortController && new window.AbortController(), timer;
    function cancel() { if (abort) abort.abort(); }
    session.cancel = cancel;
    function clear() { clearTimeout(timer); if (session.cancel === cancel) session.cancel = null; }
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () { cancel(); reject(new Error('timeout')); }, 45000);
    });
    var req = window.fetch(session.endpoint + path, {method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      headers: {'Content-Type': 'application/json'}, signal: abort ? abort.signal : undefined, body: JSON.stringify(body)
    }).then(function (response) {
      if (!response.ok) throw new Error(String(response.status));
      return audio ? response.blob() : response.json();
    });
    return Promise.race([req, timeout]).then(function (data) { clear(); return data; }, function (error) { clear(); throw error; });
  }

  function stop(s) {
    s.seq++;
    s.paused = false;
    if (s.cancel) s.cancel();
    if (s.audio) {
      s.audio.onended = s.audio.onerror = null;
      s.audio.pause();
      s.audio.removeAttribute('src');
      window.URL.revokeObjectURL(s.url);
      s.audio = null;
    }
    if (s.voice) {
      s.voice.onend = s.voice.onerror = null;
      window.speechSynthesis.cancel();
      s.voice = null;
    }
  }

  function close(s) {
    if (panel !== s) return;
    stop(s);
    s.data = null;
    s.body.empty();
    // Lampa keeps hidden modals in a stack. They cannot be removed by calling
    // close() on the covering modal. Leave a working Back action for restoration.
    if (!s.front) {
      s.stale = true;
      line(s.body, 'Пересказ закрыт. Нажмите «Назад».');
      return;
    }
    panel = null;
    L.Modal.close();
    if (s.activity === L.Activity.active() && (!L.Modal.opened || !L.Modal.opened())) L.Controller.toggle(s.restore);
  }
  L.Modal.listener.follow('close', function (e) {
    if (panel && e.active === panel.modal) { stop(panel); panel = null; }
  });
  function focus(e) {
    if (!panel) return;
    panel.front = e.active === panel.modal;
    if (!panel.front) close(panel);
  }
  L.Modal.listener.follow('fullshow', focus);
  L.Modal.listener.follow('toggle', focus);

  function valid(s) {
    return s.owner === sync.scope() && s.endpoint === endpoint() && s.activity === L.Activity.active() &&
      s.signature === JSON.stringify(completed(s.id));
  }
  if (sync.subscribe) sync.subscribe(function () {
    var s = panel;
    if (s && !valid(s)) close(s);
  });
  function line(body, text) {
    return $('<div style="line-height:1.55;white-space:pre-wrap;margin:.5em 0;overflow-wrap:anywhere"></div>').text(String(text || '')).appendTo(body);
  }
  function picture(body, path, style) {
    if (!L.Api || !L.Api.img || typeof path !== 'string' || !/^\/[a-zA-Z0-9_-]+\.(jpg|png|webp)$/i.test(path)) return;
    $('<img alt="">').attr('style', style).on('error', function () { $(this).remove(); })
      .attr('src', L.Api.img(path, 'w500')).appendTo(body);
  }
  function label(ep) { return 'Сезон ' + ep.season + ' · Серия ' + ep.episode; }
  function play(s, index) {
    stop(s);
    var seq = s.seq, slides = s.data.slides, slide = slides[index];
    function live() { return panel === s && s.front && seq === s.seq && valid(s); }
    if (!live() || !slide) return;
    s.index = index;
    var body = s.body.empty();
    line(body, label(slide) + '   ·   ' + (index + 1) + ' / ' + slides.length);
    picture(body, slide.still_path, 'display:block;max-width:100%;max-height:30vh;border-radius:.5em;margin:auto');
    line(body, slide.text);
    var note = s.note = line(body, 'Подготовка звука…');
    function next() {
      if (!live()) return;
      if (index + 1 < slides.length) play(s, index + 1);
      else { stop(s); note.text('Пересказ завершён'); }
    }
    function failed() {
      if (live()) { stop(s); note.text('Озвучка недоступна. Листайте кнопкой «Далее».'); }
    }
    function fallback() {
      if (!live()) return;
      stop(s); seq = s.seq;
      try {
        var speech = window.speechSynthesis;
        var local = speech && speech.getVoices().filter(function (v) { return v.localService && /^ru\b/i.test(v.lang); })[0];
        if (!local || speech.speaking || speech.pending) return failed();
        var voice = s.voice = new window.SpeechSynthesisUtterance(slide.text);
        voice.voice = local; voice.lang = local.lang; voice.onend = next; voice.onerror = failed;
        note.text('Озвучка устройства'); speech.speak(voice);
      } catch (_) { failed(); }
    }
    post('/speech', {text: slide.text}, s, true).then(function (blob) {
      if (!live()) return;
      var audio = s.audio = new window.Audio();
      s.url = window.URL.createObjectURL(blob);
      audio.src = s.url;
      audio.onended = next;
      var attempt = seq;
      function unavailable() { if (attempt === s.seq) fallback(); }
      audio.onerror = unavailable;
      var started = audio.play();
      if (started && started.catch) started.catch(unavailable);
      note.text('Озвучка');
    }).catch(fallback);
  }

  function show(ctx, mode, ai, question) {
    if (!valid(ctx) || panel) return;
    var s = panel = Object.assign({}, ctx, {seq: 0, body: $('<div></div>'), front: true});
    line(s.body, 'Собираем описания просмотренных серий…');
    function back() {
      if (panel !== s || !s.front) return;
      close(s);
      if (valid(s) && !s.stale) menu(ctx);

    }
    s.modal = {title: 'Что было ранее', size: 'large', html: s.body, onBack: back};
    if (mode === 'listen') {
      s.modal.buttons_position = 'outside';
      s.modal.buttons = [
        {name: 'Пауза / пуск', onSelect: function () {
          if (!s.data || !s.front || !valid(s)) return;
          if (!s.audio && !s.voice) return play(s, s.index);
          if (s.audio) {
            if (s.paused) {
              var attempt = s.audio.play();
              if (attempt && attempt.catch) attempt.catch(function () {
                if (s.audio) { s.paused = true; s.note.text('Не удалось продолжить. Нажмите «Повторить».'); }
              });
            } else s.audio.pause();
          } else if (s.paused) window.speechSynthesis.resume();
          else window.speechSynthesis.pause();
          s.paused = !s.paused;
          s.note.text(s.paused ? 'Пауза' : 'Озвучка');
        }},
        {name: 'Повторить', onSelect: function () { if (s.data) play(s, s.index); }},
        {name: 'Далее', onSelect: function () { if (s.data && s.index + 1 < s.data.slides.length) play(s, s.index + 1); }},
        {name: 'Закрыть', onSelect: back}
      ];
    }
    L.Modal.open(s.modal);
    var body = {id: s.id, watched: s.watched};
    if (question) body.question = question;
    if (ai) body.ai = true;
    post('', body, s).then(function (data) {
      if (panel !== s || s.stale) return;
      if (!valid(s) || !s.front) return close(s);
      s.body.empty();
      if (ai && !data.ai) line(s.body, 'ИИ недоступен. Использованы фрагменты описаний.');
      if (data.partial) line(s.body, 'Для части просмотренных серий нет описаний.');
      if (mode === 'cast') {
        if (!data.cast.length) line(s.body, 'Нет данных о персонажах.');
        data.cast.forEach(function (person) {
          var row = $('<div style="display:flex;align-items:center;margin-bottom:.75em"></div>').appendTo(s.body);
          picture(row, person.profile_path, 'width:3.5em;border-radius:.3em;margin-right:1em');
          line(row, person.character + ' — ' + person.name);
        });
      } else if (mode === 'listen' && data.slides.length) {
        s.data = data; play(s, 0);
      } else {
        line(s.body, question ? data.answer || 'В описаниях нет ответа.' : data.text);
      }
    }).catch(function (error) {
      if (panel === s && !s.stale) line(s.body.empty(), error.message === '422' ? 'Нет описаний просмотренных серий.' : 'Не удалось получить пересказ. Попробуйте позже.');
    });
  }

  function menu(ctx) {
    if (!valid(ctx)) return;
    // Always first: a sync may invalidate ctx while a menu is open, and Select is hidden by then.
    function back() { L.Controller.toggle(ctx.restore); }
    var choices = [{title: 'Прочитать', mode: 'text'}, {title: 'Прослушать с кадрами', mode: 'listen'},
      {title: 'Персонажи и актёры', mode: 'cast'}, {title: 'Задать вопрос', mode: 'ask'},
      {title: 'Пересказ или вопрос с ИИ', mode: 'ai'}];
    function run(mode, ai) {
      if (!valid(ctx)) return;
      if (mode !== 'ask') return show(ctx, mode, ai);
      if (!L.Input || !L.Input.edit) return L.Noty.show('Клавиатура недоступна');
      L.Input.edit({title: 'Вопрос о просмотренных сериях', value: '', nosave: true}, function (value) {
        back();
        if (!valid(ctx)) return;
        var question = String(value || '').trim();
        if (question.length > 400) { L.Noty.show('Максимум 400 символов'); return menu(ctx); }
        if (!question) return menu(ctx);
        // Input.edit also calls back with partial text on Back.
        L.Select.show({title: ai ? 'Отправить вопрос и описания серий ИИ?' : 'Найти ответ в описаниях серий?',
          items: [{title: 'Отмена'}, {title: ai ? 'Отправить ИИ' : 'Найти ответ', send: true}],
          onBack: function () { back(); menu(ctx); }, onSelect: function (choice) {
            back();
            if (!valid(ctx)) return;
            if (choice.send) show(ctx, mode, ai, question); else menu(ctx);
          }});
      });
    }
    L.Select.show({title: 'Что было ранее · ' + ctx.watched.length + ' сер. · до ' + label(ctx.watched[ctx.watched.length - 1]),
      items: choices, onBack: back, onSelect: function (item) {
        back();
        if (!valid(ctx)) return;
        if (item.mode !== 'ai') return run(item.mode, false);
        var notice = 'Модель получит описания просмотренных серий, роли и ваш вопрос, если он задан.';
        L.Select.show({title: 'Разрешить отправку данных ИИ на один запрос?', items: [
          {title: 'Отмена', mode: 'cancel'}, {title: 'Пересказ с ИИ', subtitle: notice, mode: 'text'},
          {title: 'Вопрос с ИИ', subtitle: notice, mode: 'ask'}],
          onBack: function () { back(); menu(ctx); }, onSelect: function (selected) {
            back();
            if (!valid(ctx)) return;
            if (selected.mode === 'cancel') menu(ctx); else run(selected.mode, true);
          }});
      }});
  }
  function start(card) {
    var owner = sync.scope(), watched = completed(+card.id);
    if (!owner || !watched.length) return L.Noty.show('В истории нет завершённых серий.');
    var ctx = {owner: owner, activity: L.Activity.active(), restore: 'content',
      endpoint: endpoint(), signature: JSON.stringify(watched), id: +card.id};
    if (!ctx.endpoint) return L.Noty.show('Откройте Lampa с домашнего сервера для пересказа');
    // Autoplay may have continued after the viewer fell asleep. Never infer consent
    // to reveal a finale from playback progress alone.
    var choices = watched.map(function (episode, index) {
      return {title: label(episode), subtitle: 'Включая эту серию · до 24 серий из истории', end: index + 1};
    }).reverse();
    function back() { L.Controller.toggle(ctx.restore); }
    L.Select.show({title: 'До какой серии вы досмотрели? В списке просмотрено от 90%', items: choices, onBack: back,
      onSelect: function (choice) {
        back();
        if (!valid(ctx)) return;
        ctx.watched = watched.slice(Math.max(0, choice.end - 24), choice.end);
        menu(ctx);
      }});
  }
  cardActions().add({order: 1, title: 'Что было ранее', run: start, fits: function (card) {
    return !!card.name && +card.id > 0 && (!card.source || /^(tmdb|cub)$/.test(card.source)) && !!sync.scope() && completed(+card.id).length > 0;
  }});
})();
