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
    function back() { L.Controller.toggle(ctx.restore); }
    var choices = [{title: 'Прочитать', mode: 'text'}, {title: 'Прослушать с кадрами', mode: 'listen'},
      {title: 'Персонажи и актёры', mode: 'cast'}, {title: 'Задать вопрос', mode: 'ask'},
      {title: 'Пересказ или вопрос с ИИ', mode: 'ai'}];
    function run(mode, ai) {
      if (!valid(ctx)) return;
      if (mode !== 'ask') return show(ctx, mode, ai);
      if (!L.Input || !L.Input.edit) return L.Noty.show('Клавиатура недоступна');
      L.Input.edit({title: 'Вопрос о просмотренных сериях', value: '', nosave: true}, function (value) {
        if (!valid(ctx)) return;
        back();
        var question = String(value || '').trim();
        if (question.length > 400) { L.Noty.show('Максимум 400 символов'); return menu(ctx); }
        if (!question) return menu(ctx);
        // Input.edit also calls back with partial text on Back.
        L.Select.show({title: ai ? 'Отправить вопрос и описания серий ИИ?' : 'Найти ответ в описаниях серий?',
          items: [{title: 'Отмена'}, {title: ai ? 'Отправить ИИ' : 'Найти ответ', send: true}],
          onBack: function () { menu(ctx); }, onSelect: function (choice) {
            if (!valid(ctx)) return;
            back();
            if (choice.send) show(ctx, mode, ai, question); else menu(ctx);
          }});
      });
    }
    L.Select.show({title: 'Что было ранее · ' + ctx.watched.length + ' сер. · до ' + label(ctx.watched[ctx.watched.length - 1]),
      items: choices, onBack: back, onSelect: function (item) {
        if (!valid(ctx)) return;
        back();
        if (item.mode !== 'ai') return run(item.mode, false);
        var notice = 'Модель получит описания просмотренных серий, роли и ваш вопрос, если он задан.';
        L.Select.show({title: 'Разрешить отправку данных ИИ на один запрос?', items: [
          {title: 'Отмена', mode: 'cancel'}, {title: 'Пересказ с ИИ', subtitle: notice, mode: 'text'},
          {title: 'Вопрос с ИИ', subtitle: notice, mode: 'ask'}],
          onBack: function () { menu(ctx); }, onSelect: function (selected) {
            if (!valid(ctx)) return;
            back();
            if (selected.mode === 'cancel') menu(ctx); else run(selected.mode, true);
          }});
      }});
  }
  function attach(card, render) {
    if (!card || !card.name || !(+card.id > 0) || card.source && card.source !== 'tmdb' ||
        !render || render.find('.view--homelab-recap').length) return;
    var button = $('<div class="full-start__button selector view--homelab-recap"><svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 5h18v2H3zm0 6h12v2H3zm0 6h8v2H3zm13-6 6 4-6 4z"/></svg><span>Что было ранее</span></div>');
    button.on('hover:enter', function () {
      var owner = sync.scope(), watched = completed(+card.id);
      if (!owner || !watched.length) return L.Noty.show('В истории нет завершённых серий.');
      var ctx = {owner: owner, activity: L.Activity.active(), restore: L.Controller.enabled().name,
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

    });
    render.find('.buttons--container').append(button);
  }
  L.Listener.follow('full', function (event) {
    if (event.type === 'complite' && event.data && event.object && event.object.activity) attach(event.data.movie, event.object.activity.render());
  });
  var active = L.Activity.active();
  if (active && active.component === 'full' && active.activity) attach(active.card, active.activity.render());
})();
