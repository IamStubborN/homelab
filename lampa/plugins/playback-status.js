// Lampa.Player status card for homelab playback. Lampa's extension list marks a file without the text "Lampa." as not a plugin.
(function (setTimeout, clearTimeout) {
  'use strict';
  var L = window.Lampa, $ = window.jQuery;
  if (!L || !$ || window.homelabPlaybackStatus || !L.Player || !L.Player.listener || !L.PlayerVideo || !L.PlayerVideo.listener || !L.PlayerPanel || !L.Noty) return;
  if (![L.Player.playdata, L.Player.listener.follow, L.PlayerVideo.video,
    L.PlayerVideo.listener.follow, L.PlayerPanel.render, L.Noty.show, L.Player.opened].every(function (fn) { return typeof fn === 'function'; })) return;
  window.homelabPlaybackStatus = {version: 17, penalty: penalty};
  // The native loader covers fast starts. Explain a longer wait before attempting recovery.
  var BUFFER_DELAY = 5000, FROZEN = 3000, HUNG = 30000, ESCALATE = 15000, STATS_EVERY = 2000, CTRL = 'homelab_playback_card';
  var state = null, boundAudio = null, retryButton = null, sourceButton = null, voiceButton = null, card = null;
  var boot = window.homelabBootstrap;
  var monitor = boot && boot.monitor && boot.monitor('playback-status', function () { return state && state.statAsked; });
  if (monitor) { setTimeout = monitor.setTimeout; clearTimeout = monitor.clearTimeout; }
  function scope() { return window.HomelabSync ? window.HomelabSync.scope() : L.Timeline.filename(); }
  function valid(s) { return state === s && L.Player.opened() && L.Player.playdata() === s.work && scope() === s.scope; }
  function currentVideo(s) { return valid(s) && s.video && s.video === L.PlayerVideo.video(); }
  function canChoose(s) { return s.work.card && Number.isInteger(s.work.card.id) && (!s.work.card.name || Number.isInteger(s.work.season) && s.work.season >= 0 && Number.isInteger(s.work.episode) && s.work.episode > 0) && window.HomelabSources && typeof window.HomelabSources.recover === 'function'; }
  function switching(s) {
    var audio = L.HomelabGstAudio;
    return audio && typeof audio.switching === 'function' && audio.switching(s.work);
  }
  function localTracks(s) {
    if (s.work.homelab_online) return null;
    var audio = L.HomelabGstAudio;
    if (audio && typeof audio.canChooseAudio === 'function' && typeof audio.chooseAudio === 'function' && audio.canChooseAudio(s.work)) return audio;
    // GST also uses the native button, even for an empty or single-track menu.
    if (audio && typeof audio.canRetry === 'function' && audio.canRetry(s.work)) return null;
    var panel = L.PlayerPanel.render(), button = panel && panel.find('.player-panel__tracks');
    return button && button.length && !button.hasClass('hide') && !(s.trackCount < 2) ? button : null;
  }
  function voiceShown(s) { return s.actionable && !switching(s) && (canChoose(s) || localTracks(s)); }
  function chooseVoice() {
    var s = state;
    if (!s || !valid(s) || !voiceShown(s)) return;
    var local = localTracks(s);
    if (!local) return recover(false, false, true);
    if (local === L.HomelabGstAudio) local.chooseAudio(s.work);
    else local.trigger('hover:enter');
  }
  function gstRetry(s) {
    var audio = L.HomelabGstAudio; if (!audio || typeof audio.retryCurrent !== 'function') return false;
    return typeof audio.canRetry === 'function' ? !!audio.canRetry(s.work) : true;
  }
  function canRetry(s) { return s.work.homelab_online && canChoose(s) || !s.work.homelab_online && gstRetry(s); }
  // Retry would discard the GST plugin's own recovery while it is running.
  function retryShown(s) { return s.actionable && s.phase !== 'recovering' && !switching(s) && canRetry(s); }
  function sourceShown(s) { return (s.actionable || s.escalated) && canChoose(s); }
  function torrentHash(work) { var hash = work.homelab_torrent_hash || work.torrent_hash || ''; return /^[a-f0-9]{40}$/i.test(hash) ? hash : ''; }
  function controller() { var c = L.Controller && typeof L.Controller.enabled === 'function' && L.Controller.enabled(); return c && c.name || ''; }
  // Keep only device-local provider counters. No titles, URLs or account identifiers.
  var healthKey = 'homelab_playback_health_v1', health = {}, autoUntil = 0;
  try { health = JSON.parse(window.localStorage.getItem(healthKey)) || {}; } catch (_) {}
  if (typeof health !== 'object' || Array.isArray(health)) health = {};
  function saveHealth() {
    try { window.localStorage.setItem(healthKey, JSON.stringify(health)); } catch (_) {}
  }
  function penalty(provider) {
    var entry = health['p:' + provider];
    return entry && entry.until > Date.now() ? Number(entry.count) || 0 : 0;
  }
  function record(s, failed) {
    var online = s.work.homelab_online, provider = online && online.provider;
    if (!provider || !/^[a-z0-9_.-]{1,80}$/i.test(provider) || s.outcome === failed) return;
    if (failed && (offline() || s.video && s.video.error && s.video.error.code === 1)) return;
    s.outcome = failed;
    var key = 'p:' + provider;
    if (!failed && !health[key]) return;
    if (failed) health[key] = {count: Math.min(3, penalty(provider) + 1), until: Date.now() + 3600000};
    else delete health[key];
    Object.keys(health).forEach(function (k) {
      if (k !== 'automatic' && !(health[k] && health[k].until > Date.now())) delete health[k];
    });
    saveHealth();
  }
  function offline() { return window.navigator && window.navigator.onLine === false; }
  function pickerAvailable(s) {
    var api = window.HomelabSources;
    return canChoose(s) && api.Search && api.directIdentity && api.sourceVoice && api.voiceMatch && api.compareRows &&
      L.Select && L.Select.show && window.HomelabOnlineResume && window.HomelabOnlineResume.select;
  }
  function stopLookup(s) {
    clearTimeout(s.autoTimer);
    clearTimeout(s.lookupTimer);
    if (s.lookup) { var old = s.lookup; s.lookup = null; old.cancel(); }
  }
  function switchRow(s, row) {
    if (!valid(s) || switching(s)) return;
    capture(s);
    var snapshot = {position: s.observed ? s.position : resumeAt(s), duration: s.duration, selectedRow: row};
    if (!window.HomelabSources.recover(s.work, snapshot, false)) L.Noty.show('Не удалось сменить источник');
  }
  function playbackKey(work) {
    return [work.card && work.card.id, work.season, work.episode, work.homelab_online && work.homelab_online.provider].join('|');
  }
  var SHORT_LIST = 12;
  function voiceKey(row) {
    var api = window.HomelabSources, name = String(row.identityVoice || '').trim(), canon = api.canonVoice && api.canonVoice(name);
    if (!name || name === 'Без названия' || canon && canon.key === '') return '';
    return canon && canon.key || name.toLowerCase();
  }
  function unnamed(row) { return !voiceKey(row); }
  function shortList(rows, same) {
    var seen = {}, named = rows.some(function (row) { return !unnamed(row); });
    return rows.filter(same).concat(rows.filter(function (row) { return !same(row); })).filter(function (row) {
      var key = row.provider + '|' + voiceKey(row);
      if (seen[key] || named && unnamed(row)) return false;
      return seen[key] = true;
    }).slice(0, SHORT_LIST);
  }
  // Only our own notice: another one may have replaced it.
  var SEARCHING = 'Ищем другие источники…';
  function hideSearching() {
    var noty = typeof L.Noty.render === 'function' && L.Noty.render();
    if (noty && noty.length && noty.find('.noty__text').text() === SEARCHING) noty.removeClass('noty--visible');
  }
  function showAlternatives(s, rows, key, same) {
    function back() { s.sourceMenu = false; if (valid(s)) L.Controller.toggle('player'); }
    function label(value) { return String(value || '').replace(/[<>&]/g, '').slice(0, 100); }
    function item(row) {
      return {title: label(row.providerName || row.provider) + (penalty(row.provider) ? ' · Недавняя ошибка' : ''),
        subtitle: (unnamed(row) ? 'Озвучка не указана' : label(row.identityVoice)) + (row.qualities && row.qualities[0] ? ' · ' + Number(row.qualities[0]) + 'p' : ''), index: rows.indexOf(row)};
    }
    // The full screen has every row: here one per voice and source, the current voice first.
    rows = shortList(rows, same);
    var own = rows.filter(same), others = rows.filter(function (row) { return !same(row); }), items = [];
    if (own.length) items = [{title: 'Та же озвучка', separator: true}].concat(own.map(item));
    items.push({title: 'Все источники и озвучки', action: 'all'});
    if (own.length && others.length) items.push({title: 'Другие озвучки', separator: true});
    items = items.concat(others.map(item));
    // Lampa focuses the selected item first.
    if (rows.length) items.find(function (entry) { return entry.index === 0; }).selected = true;
    items.push({title: 'Автосмена при ошибке · ' + (health.automatic ? 'Вкл' : 'Выкл'), subtitle: 'Только та же озвучка. На этом устройстве', action: 'auto'},
      {title: 'Сбросить историю ошибок на устройстве', action: 'reset'});
    s.sourceMenu = true;
    hideSearching();
    L.Select.show({nomark: true, title: rows.length ? 'Другой источник' : 'Других онлайн-вариантов не найдено', items: items, onBack: back, onSelect: function (item) {
      back();
      if (!valid(s) || key !== playbackKey(s.work)) return;
      if (item.action === 'auto') { health.automatic = !health.automatic; saveHealth(); L.Noty.show(health.automatic ? 'Автосмена включена' : 'Автосмена выключена'); }
      else if (item.action === 'reset') { health = {automatic: !!health.automatic}; saveHealth(); L.Noty.show('История ошибок сброшена'); }
      else if (item.action === 'all') switchRow(s, null);
      else if (rows[item.index]) switchRow(s, rows[item.index]);
    }});
  }
  function canAuto(s) {
    return health.automatic === true && valid(s) && s.phase === 'failed' && s.work.homelab_online &&
      Date.now() >= autoUntil && !offline() && !menuOpen() && !s.sourceMenu && !s.dismissed &&
      !switching(s) && (controller() === CTRL || controller() === 'player') && !(window.document && window.document.hidden);
  }
  function alternatives(automatic) {
    var s = state;
    if (!s || !valid(s) || switching(s)) return;
    if (!pickerAvailable(s)) { if (!automatic) recover(false); return; }
    if (automatic && (!canAuto(s) || s.lookup)) return;
    stopLookup(s);
    var api = window.HomelabSources, work = s.work, movie = work.card, source = work.homelab_online;
    var voice = api.sourceVoice(source, movie), origin = controller(), key = playbackKey(work);
    if (automatic) {
      // Free-form labels can be identical even for unrelated translations.
      var studio = voice && api.canonVoice && api.canonVoice(voice).studio;
      if (!studio || studio.indexOf('text:') === 0) return;
    }
    function matching(row) { return voice && api.voiceMatch(voice, row.identityVoice) === 2; }
    function same(row) { return !!voice && !unnamed(row) && api.voiceMatch(voice, row.identityVoice) > 0; }
    function finish() {
      if (s.lookup !== search) return;
      var rows = search.rows.filter(function (row) {
        return row.kind === 'online' && !row.native && !row.unavailable && row.provider &&
          api.directIdentity(row, movie.name) && (!source || row.provider !== source.provider) && (!movie.name || row.match && row.match.episode);
      });
      stopLookup(s);
      if (!valid(s) || key !== playbackKey(s.work) || switching(s)) return;
      if (menuOpen()) {
        if (!automatic) L.Noty.show('Другие источники найдены. Откройте список ещё раз');
        return;
      }
      rows.sort(function (a,b) { return Number(!!matching(b)) - Number(!!matching(a)) || api.compareRows(a,b); });
      if (!automatic) {
        // The remote may have moved to the timeline, the footer or a skip button meanwhile.
        if (controller() === origin || /^(player(_.*)?|homelab_intro)$/.test(controller()) || controller() === CTRL) showAlternatives(s, rows, key, same);
        else L.Noty.show('Другие источники найдены. Откройте список ещё раз');
        return;
      }
      var target = rows.find(function (row) { return matching(row) && !penalty(row.provider); });
      if (!target || !canAuto(s)) return;
      // Survive a replacement player and prevent a chain of failed alternatives.
      autoUntil = Date.now() + 120000;
      L.Noty.show('Пробуем другой источник с той же озвучкой');
      switchRow(s, target);
    }
    var search = s.lookup = new api.Search(Object.assign({}, movie),
      {season: movie.name ? work.season : 0, episode: movie.name ? work.episode : 1},
      function () { if (!search.onlinePending) finish(); }, {torrents: false});
    if (!automatic) L.Noty.show(SEARCHING);
    s.lookupTimer = setTimeout(finish, 10000);
    search.start();
  }
  function panel() {
    if (retryButton) return;
    var p = L.PlayerPanel.render(); if (!p || !p.length) return;
    retryButton = $('<div class="button selector hide homelab-playback-retry"><svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 4a8 8 0 1 1-8 8H2a10 10 0 1 0 3-7L2 2v7h7L6.5 6.5A8 8 0 0 1 12 4z"/></svg><div class="tooltip">Повторить</div></div>').on('hover:enter', function () { recover(true); });
    sourceButton = $('<div class="button selector hide homelab-playback-source"><svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 6h12V3l6 4-6 4V8H3zm18 12H9v3l-6-4 6-4v3h12z"/></svg><div class="tooltip">Другой источник</div></div>').on('hover:enter', function () { alternatives(false); });
    voiceButton = $('<div class="button selector hide homelab-playback-voice"><svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 9h4l5-5v16l-5-5H3zm12-2a6 6 0 0 1 0 10l-1-2a4 4 0 0 0 0-6zm3-3a10 10 0 0 1 0 16l-1-2a8 8 0 0 0 0-12z"/></svg><div class="tooltip">Другая озвучка</div></div>').on('hover:enter', chooseVoice);
    p.find('.player-panel__subs').after(voiceButton).after(sourceButton).after(retryButton);
  }
  function toggle(button, show) {
    if (!button) return;
    var focused = !show && button.hasClass('focus') && !button.hasClass('hide');
    button.toggleClass('hide', !show);
    // A hidden selector keeps the remote's focus otherwise.
    if (focused && L.Controller && typeof L.Controller.collectionFocus === 'function') {
      var p = L.PlayerPanel.render(), target = p && p.find('.player-panel__playpause');
      if (target && target.length) L.Controller.collectionFocus(target[0], p);
    }
  }
  function actions(s, show) {
    toggle(retryButton, show && retryShown(s));
    toggle(voiceButton, show && voiceShown(s));
    toggle(sourceButton, (show || s.escalated || (s.phase === 'playing' || s.phase === 'ready') && pickerAvailable(s)) && canChoose(s));
  }

  // The compact wait message and the recovery menu share the same live region.
  var CSS = '.homelab-playback-card{position:fixed;left:0;right:0;top:50%;-webkit-transform:translateY(-50%);transform:translateY(-50%);padding:0 1em;text-align:center;pointer-events:none}' +
    '.homelab-playback-card__box{display:-webkit-inline-box;display:-webkit-inline-flex;display:inline-flex;-webkit-box-align:start;-webkit-align-items:flex-start;align-items:flex-start;width:32em;max-width:100%;box-sizing:border-box;padding:1.5em;text-align:left;background-color:#262829;border-radius:1em;pointer-events:auto;-webkit-animation:homelab-playback-in .2s ease-out;animation:homelab-playback-in .2s ease-out}' +
    '.homelab-playback-card__icon{-webkit-flex-shrink:0;flex-shrink:0;width:2.2em;height:2.2em;margin-right:1.2em}' +
    '.homelab-playback-card__icon svg{display:block;width:100%;height:100%}' +
    '.homelab-playback-card__spin{-webkit-animation:homelab-playback-spin 1s linear infinite;animation:homelab-playback-spin 1s linear infinite}' +
    '.homelab-playback-card--alert .homelab-playback-card__icon{color:#d8c39a}' +
    '.homelab-playback-card__body{-webkit-box-flex:1;-webkit-flex-grow:1;flex-grow:1;min-width:0}' +
    '.homelab-playback-card__title{font-size:1.5em;font-weight:400;line-height:1.3}' +
    '.homelab-playback-card__detail,.homelab-playback-card__hint{font-size:1.1em;font-weight:300;line-height:1.4;margin-top:.5em}' +
    '.homelab-playback-card__detail{opacity:.5}' +
    '.homelab-playback-card__bar{position:relative;height:.2em;margin-top:1em;border-radius:5em;background-color:rgba(255,255,255,.1);overflow:hidden}' +
    '.homelab-playback-card__fill{height:100%;width:0;border-radius:5em;background-color:#fff;-webkit-transition:width .6s ease-out;transition:width .6s ease-out}' +
    '.homelab-playback-card--alert .homelab-playback-card__fill{background-color:#d8c39a}' +
    '.homelab-playback-card--alert .homelab-playback-card__box{display:inline-block;position:relative;width:28em;max-height:92vh;overflow-y:auto;padding:1.35em;background:#202328;box-shadow:0 .7em 3em rgba(0,0,0,.4)}' +
    '.homelab-playback-card--alert .homelab-playback-card__icon{position:absolute;top:1.4em;left:1.35em;width:1.55em;height:1.55em;margin:0}' +
    '.homelab-playback-card--alert .homelab-playback-card__title{padding-left:1.58em;font-size:1.35em;font-weight:600}' +
    '.homelab-playback-card--alert .homelab-playback-card__detail{font-size:1.06em;opacity:.91;margin-top:.7em}' +
    '.homelab-playback-card--alert .homelab-playback-card__hint{font-size:.96em;opacity:.7;margin-top:.25em;overflow-wrap:break-word}' +
    '.homelab-playback-card__actions{margin-top:1.1em}' +
    '.homelab-playback-card__actions .simple-button{box-sizing:border-box;width:100%;margin:.38em 0 0;padding:.6em 1em;min-height:2.9em;height:auto;border-radius:.58em;font-size:1.12em;line-height:1.25;cursor:pointer}' +
    '.homelab-playback-card__actions .simple-button:not(.focus){background:rgba(255,255,255,.075)}' +
    '.homelab-playback-card__actions .simple-button>svg{width:1.18em;height:1.18em;flex-shrink:0}' +
    '.homelab-playback-card__actions .simple-button>span{margin:0 0 0 .85em}' +
    '.homelab-playback-card__actions .homelab-playback-card__exit:not(.focus){background:transparent;color:#c5c8cf}' +
    '@media(max-height:480px){.homelab-playback-card--alert .homelab-playback-card__box{font-size:.88em}.homelab-playback-card__actions{margin-top:.65em}.homelab-playback-card__actions .simple-button{min-height:2.5em;margin-top:.25em}}' +
    // The card's own spinner is the one wait mark while it is shown.
    '.homelab-card-wait .player-video__loader{visibility:hidden!important}' +
    // Once playback has begun, Lampa's own spinner waits as long as the card.
    '.homelab-played .player-video.video--load .player-video__loader{-webkit-animation:homelab-loader-wait 5s step-end;animation:homelab-loader-wait 5s step-end}' +
    '@-webkit-keyframes homelab-loader-wait{from,to{visibility:hidden}}@keyframes homelab-loader-wait{from,to{visibility:hidden}}' +
    '@-webkit-keyframes homelab-playback-spin{to{-webkit-transform:rotate(360deg)}}@keyframes homelab-playback-spin{to{transform:rotate(360deg)}}' +
    '@-webkit-keyframes homelab-playback-in{from{opacity:0}to{opacity:1}}@keyframes homelab-playback-in{from{opacity:0}to{opacity:1}}';
  var ICON = {
    wait: '<svg class="homelab-playback-card__spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-opacity=".15" stroke-width="2"/><path d="M12 2a10 10 0 0 1 10 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    alert: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1 5h2v7h-2zm0 9h2v2h-2z"/></svg>'
  };
  function action(name, label, path) {
    var button = $('<div class="simple-button selector hide homelab-playback-card__' + name + '" role="button">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>' +
      '<span>' + label + '</span></div>');
    button.on('hover:focus', function () {
      // Short screens may show only part of the list. Scroll just the dialog.
      var box = card.box[0], row = button[0];
      if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
      else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight)
        box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
    });
    return button;
  }
  function buttons() { return card ? [card.retry, card.source, card.voice, card.exit].filter(function (b) { return !b.hasClass('hide'); }) : []; }
  function preferred() {
    // After a retry that did not help, the other source is the better default.
    if (state && state.attempts && !card.source.hasClass('hide')) return card.source;
    return buttons()[0];
  }
  function toPanel() { if (state) state.autoFocus = false; if (typeof L.PlayerPanel.toggle === 'function') L.PlayerPanel.toggle(); else L.Controller.toggle('player'); }
  function moveFocus(step) {
    var list = buttons(), index = -1;
    list.forEach(function (b, i) { if (b.hasClass('focus')) index = i; });
    var next = list[index + step];
    // The edges hand the remote to the panel instead of trapping it.
    if (next) L.Controller.collectionFocus(next[0], card.actions); else toPanel();
  }
  function release() { if (controller() === CTRL && L.Player.opened()) L.Controller.toggle('player'); }
  // Back on the card is the player's Back: it leaves the player.
  function dismiss() {
    if (state) { state.dismissed = true; state.autoFocus = false; }
    hideCard(); if (controller() === CTRL) L.Controller.toggle('player');
    if (controller() === 'player' && typeof L.Controller.back === 'function') L.Controller.back();
  }
  function menuOpen() { return !!(L.Select && typeof L.Select.opened === 'function' && L.Select.opened()); }
  function cardView() {
    if (card) return card;
    var root = typeof L.Player.render === 'function' && L.Player.render(); if (!root || !root.length) return null;
    $('head').append($('<style></style>').text(CSS));
    card = {root: $('<div class="homelab-playback-card hide"></div>'), box: $('<div class="homelab-playback-card__box"></div>'),
      icon: $('<div class="homelab-playback-card__icon"></div>'), title: $('<div class="homelab-playback-card__title"></div>'),
      detail: $('<div class="homelab-playback-card__detail hide"></div>'), hint: $('<div class="homelab-playback-card__hint hide"></div>'),
      bar: $('<div class="homelab-playback-card__bar hide"></div>'), fill: $('<div class="homelab-playback-card__fill"></div>'),
      actions: $('<div class="homelab-playback-card__actions hide"></div>'),
      retry: action('retry', 'Повторить', 'M3 4v6h6 M3.5 10a8.5 8.5 0 1 1 2 7.5').on('hover:enter', function () { recover(true); }),
      source: action('source', 'Другой источник', 'M2 7l10-5 10 5-10 5z M3 12l9 4.5 9-4.5 M3 17l9 4.5 9-4.5').on('hover:enter', function () { recover(false); }),
      voice: action('voice', 'Другая озвучка', 'M3 10v4 M7.5 6v12 M12 2v20 M16.5 7v10 M21 10v4').on('hover:enter', chooseVoice),
      exit: action('exit', 'Выйти', 'M10 4H4v16h6 M10 12h11 M16 7l5 5-5 5').on('hover:enter', function () {
        if (!state || !valid(state) || !state.actionable) return;
        if (typeof L.Player.close === 'function') L.Player.close(); else dismiss();
      }),
      player: root, visible: false, text: {}, timer: null, statTimer: null, layout: ''};
    var body = $('<div class="homelab-playback-card__body"></div>');
    card.box.attr('role', 'status').attr('aria-live', 'polite');
    card.actions.append(card.retry).append(card.source).append(card.voice).append(card.exit);
    card.bar.append(card.fill);
    body.append(card.title).append(card.detail).append(card.bar).append(card.hint).append(card.actions);
    card.box.append(card.icon).append(body); card.root.append(card.box); root.append(card.root);
    if (L.Controller && typeof L.Controller.add === 'function') L.Controller.add(CTRL, {
      toggle: function () {
        // Whatever returns here after the actions are gone goes to the player.
        if (!card.visible || !buttons().length) return L.Controller.toggle('player');
        L.Controller.collectionSet(card.actions); L.Controller.collectionFocus(preferred()[0], card.actions);
      },
      up: function () { moveFocus(-1); }, down: function () { moveFocus(1); },
      left: function () { moveFocus(-1); }, right: function () { moveFocus(1); },
      gone: function () { [card.retry, card.source, card.voice, card.exit].forEach(function (b) { b.removeClass('focus'); }); },
      back: dismiss
    });
    // Lampa's menus stack above the player; the card steps aside meanwhile.
    if (L.Select && L.Select.listener && typeof L.Select.listener.follow === 'function') ['toggle', 'fullshow', 'hide', 'close'].forEach(function (name) {
      L.Select.listener.follow(name, function () { setTimeout(render, 0); });
    });
    return card;
  }
  function line(node, key, value) {
    if (card.text[key] === value) return;
    card.text[key] = value;
    node.text(value); if (key !== 'title') node.toggleClass('hide', !value);
  }
  function plural(n, one, few, many) { var a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 10 || b >= 20) ? few : many; }
  function rate(bytes) {
    var mb = bytes / 1048576;
    if (mb >= 1) return (mb < 10 ? mb.toFixed(1).replace('.', ',') : Math.round(mb)) + ' МБ/с';
    return Math.round(bytes / 1024) + ' КБ/с';
  }
  // TorrServer /cache: peers, download speed and how much is read ahead of GST.
  function statsText(data) {
    var torrent = data && typeof data === 'object' && (data.Torrent || data); if (!torrent || typeof torrent !== 'object') return '';
    var parts = [], peers = parseInt(torrent.active_peers, 10), speed = Number(torrent.download_speed);
    if (peers >= 0) parts.push(peers + ' ' + plural(peers, 'пир', 'пира', 'пиров'));
    if (torrent.download_speed !== undefined && speed >= 0 && isFinite(speed)) parts.push(rate(speed));
    var ahead = bufferOf(data);
    if (ahead >= 0) parts.push('буфер ' + ahead + '%');
    return parts.length ? 'Торрент: ' + parts.join(' · ') : '';
  }
  // Percent of the read-ahead window already downloaded in order from the reader; -1 when unknown.
  function bufferOf(data) {
    var reader = data && data.Readers && data.Readers[0], pieces = data && data.Pieces;
    if (!reader || !pieces || !(Number(reader.End) > Number(reader.Reader))) return -1;
    var from = Number(reader.Reader), end = Number(reader.End), at = from;
    while (at < end && pieces[at] && pieces[at].Completed) at++;
    return Math.round((at - from) * 100 / (end - from));
  }
  // TorrServer reads ahead on its own, whether or not the player consumes: the bar shows it, the stall check ignores it.
  function noteBuffer(s, ahead) { s.buffer = ahead; }
  // Lampa's own TorrServer cache request; only while a card is on screen.
  function stopStats(s) {
    clearTimeout(card.statTimer); card.statTimer = null;
    if (s) { s.statAsked = null; s.stats = ''; s.buffer = -1; }
  }
  function pollStats(s) {
    var ts = L.Torserver;
    if (!card || card.statTimer || !s.hash || !ts || typeof ts.cache !== 'function' || typeof ts.url === 'function' && !ts.url()) return;
    (function poll() {
      if (!valid(s) || !card.visible || s.phase === 'failed') return stopStats(s);
      card.statTimer = setTimeout(poll, STATS_EVERY);
      // Lampa's shared TorrServer request can be aborted without callbacks.
      if (s.statAsked && Date.now() - s.statAsked.at < 6000) return;
      var asked = s.statAsked = {at: Date.now()};
      function done(data) { if (s.statAsked !== asked) return; s.statAsked = null; if (!valid(s) || !card.visible || s.phase === 'failed') return; s.stats = statsText(data); noteBuffer(s, bufferOf(data)); render(); }
      try { ts.cache(s.hash, done, function () { if (s.statAsked === asked) s.statAsked = null; }); } catch (error) { s.statAsked = null; }
    })();
  }
  function hideCard() {
    if (!card) return;
    clearTimeout(card.timer); card.timer = null;
    stopStats(state);
    if (card.visible) { card.visible = false; card.root.addClass('hide'); }
    card.player.removeClass('homelab-card-wait');
    release();
  }
  function kindOf(s) {
    if (switching(s)) return 'switching';
    if (s.phase === 'failed') return 'failed';
    if (s.actionable) return 'stall';
    if (s.phase === 'playing' || s.phase === 'ready' || !s.stuck || s.userPaused && s.playedOnce) return '';
    if (s.phase === 'recovering') return 'recovering';
    return s.phase === 'preparing' || !s.playedOnce ? 'preparing' : 'buffering';
  }
  function elapsedText(ms) { var sec = Math.max(1, Math.floor(ms / 1000)); return sec < 60 ? sec + ' с' : Math.floor(sec / 60) + ' мин ' + sec % 60 + ' с'; }
  function sourceLabel(s) {
    var work = s.work, online = work.homelab_online;
    if (!online) return s.hash ? 'Торрент' : '';
    var id = online.provider;
    var name = typeof id === 'string' && /^[a-z][a-z0-9_-]{0,29}$/i.test(id) ? id.charAt(0).toUpperCase() + id.slice(1) : 'Онлайн';
    // Match the exact stream. Release titles and advertised maxima can differ.
    var playing = s.video && (s.video.currentSrc || s.video.src);
    if (s.usedReserve || playing && absolute(playing) !== absolute(work.url)) return name;
    var quality = Object.keys(work.quality || {}).filter(function (key) {
      return /^(?:[0-9]{3,4}p|4K)$/i.test(key) && typeof work.url === 'string' && work.quality[key] === work.url;
    });
    return name + (quality.length === 1 ? ' · ' + quality[0] : '');
  }
  function failureReason(s) {
    var video = s.video, code = video && video.error && video.error.code;
    if (code === 2) return 'Прервалось соединение с источником.';
    if (code === 3) return 'Плеер не смог декодировать видео.';
    if (code === 4 || video && video.networkState === 3) return 'Плеер не смог открыть поток.';
    return s.playedOnce ? 'Воспроизведение прервалось.' : 'Плеер не смог загрузить данные.';
  }
  function content(s, kind, elapsed, retry, source) {
    if (kind === 'switching') {
      var audio = L.HomelabGstAudio, returning = typeof audio.returning === 'function' && audio.returning(s.work);
      return {title: (returning ? 'Возвращаем прежнюю озвучку… ' : 'Переключаем озвучку… ') + elapsedText(elapsed), detail: s.stats, hint: ''};
    }
    if (kind === 'preparing') return {title: 'Подготовка видео… ' + elapsedText(elapsed), detail: s.stats || (s.hash ? 'Подключаемся к раздаче' : 'Загружаем видео'),
      hint: elapsed < ESCALATE ? '' : s.escalated ? 'Загрузка затянулась. Можно выбрать другой источник' : 'Ждём данные от источника'};
    if (kind === 'buffering') return {title: 'Буферизация… ' + elapsedText(elapsed), detail: s.stats,
      hint: elapsed < ESCALATE ? '' : s.video && s.video.seeking ? 'Перемотка занимает больше времени, чем обычно' : 'Ждём данные от источника'};
    if (kind === 'recovering') return {title: 'Восстановление… ' + elapsedText(elapsed), detail: s.stats || 'Поток перезапускается автоматически', hint: ''};
    if (kind === 'failed') return {title: 'Не удалось воспроизвести', detail: failureReason(s), hint: sourceLabel(s)};
    var title = s.seekStuck ? 'Перемотка не завершилась' : s.playedOnce ? 'Воспроизведение остановилось' : 'Видео не загружается';
    return {title: title, detail: s.stats || (s.seekStuck ? 'Плеер не перешёл к выбранной позиции' : 'Нет прогресса за 30 с'),
      hint: retry && source ? 'Повторите или выберите другой источник' : retry ? 'Попробуйте повторить' : source ? 'Выберите другой источник' : 'Закройте и откройте видео заново'};
  }
  // The player's state when an alert first shows, for `docker logs lampa-media`: no URL, no title.
  function diagnose(s, kind) {
    var audio = L.HomelabGstAudio, video = s.video;
    if (!audio || typeof audio.report !== 'function') return;
    try {
      var ranges = video && video.buffered, end = ranges && ranges.length ? ranges.end(ranges.length - 1) : 0;
      var fields = {kind: kind, seekStuck: !!s.seekStuck, played: !!s.playedOnce, rs: video ? video.readyState : -1, ns: video ? video.networkState : -1,
        ahead: Math.round((end - (video ? video.currentTime : 0)) * 10) / 10, paused: !!(video && video.paused), seeking: !!(video && video.seeking), torrent: s.stats || ''};
      if (video && video.error && [1, 2, 3, 4].indexOf(video.error.code) >= 0) fields.mediaCode = video.error.code;
      // The log keeps flat short strings: the hls.js trail goes as up to five
      // `ev1`… chunks of its newest events.
      var trail = s.work && typeof s.work.homelab_hls_trail === 'function' ? s.work.homelab_hls_trail() : null;
      if (trail) {
        fields.hms = trail.ms; fields.herr = trail.err; fields.hstart = trail.start;
        var chunks = [], line = '';
        trail.events.forEach(function (event) {
          if (line && (line + ' | ' + event).length > 150) { chunks.push(line); line = ''; }
          line = line ? line + ' | ' + event : event;
        });
        if (line) chunks.push(line);
        chunks.slice(-5).forEach(function (chunk, index) { fields['ev' + (index + 1)] = chunk; });
      }
      audio.report('playback-stall', fields, s.work);
    } catch (error) {}
  }
  function render() {
    var s = state, c = card;
    if (!c) return;
    c.player.toggleClass('homelab-played', !!(s && valid(s) && s.playedOnce));
    clearTimeout(c.timer); c.timer = null;
    if (!s || !valid(s)) return hideCard();
    var kind = kindOf(s), now = Date.now(), waiting = kind === 'preparing' || kind === 'buffering' || kind === 'recovering' || kind === 'switching';
    if (kind !== s.kind) {
      if (waiting || !kind) s.since = now;
      if (kind === 'failed' || kind === 'stall') diagnose(s, kind);
      s.kind = kind; s.dismissed = false; s.offered = false; s.autoFocus = false;
      if (s.escalated) { s.escalated = false; actions(s, s.actionable); }
    }
    // A menu takes the remote; the card gets it back when the menu closes to the bare player.
    if (menuOpen()) s.offered = false;
    if (!kind || s.dismissed || menuOpen()) return hideCard();
    var elapsed = now - s.since;
    if (kind === 'preparing' && !s.escalated && elapsed >= ESCALATE && canChoose(s)) { s.escalated = true; actions(s, s.actionable); }
    var delay = kind === 'recovering' || kind === 'switching' ? 700 : BUFFER_DELAY;
    if (waiting && elapsed < delay) { hideCard(); c.timer = setTimeout(render, delay - elapsed); return; }
    var retry = retryShown(s), source = sourceShown(s), voice = voiceShown(s), text = content(s, kind, elapsed, retry, source);
    var layout = (waiting ? 'wait' : 'alert') + (retry ? ':retry' : '') + (source ? ':source' : '') + (voice ? ':voice' : '') + (s.actionable ? ':exit' : ''), changed = c.layout !== layout;
    line(c.title, 'title', text.title); line(c.detail, 'detail', text.detail || ''); line(c.hint, 'hint', text.hint);
    var ahead = kind !== 'failed' && s.buffer > 0 ? s.buffer : -1; // an empty track reads as a stray line
    c.bar.toggleClass('hide', ahead < 0); if (ahead >= 0) c.fill.css('width', ahead + '%');
    if (changed) {
      if (c.layout.split(':')[0] !== layout.split(':')[0]) {
        c.icon.html(waiting ? ICON.wait : ICON.alert); c.root.toggleClass('homelab-playback-card--alert', !waiting);
      }
      c.retry.toggleClass('hide', !retry); c.source.toggleClass('hide', !source); c.voice.toggleClass('hide', !voice);
      c.exit.toggleClass('hide', !s.actionable); c.actions.toggleClass('hide', !s.actionable && !source);
      c.layout = layout;
    }
    if (!c.visible) { c.visible = true; c.root.removeClass('hide'); c.box[0].scrollTop = 0; }
    // One spinner: while the card is up, it alone marks the wait (its own icon, or the alert).
    c.player.addClass('homelab-card-wait');
    if (waiting) c.timer = setTimeout(render, 1000 - elapsed % 1000);
    if (kind === 'failed') stopStats(s); else pollStats(s);
    var name = controller();
    if (!s.actionable && !source) { if (name === CTRL) L.Controller.toggle('player'); return; }
    if (name === CTRL) { if (changed) L.Controller.toggle(CTRL); return; }
    // Take the remote only from the bare player: in the panel the user may be
    // seeking away from a broken spot, and the panel has the same actions.
    if (!s.offered && name === 'player') { s.offered = true; s.autoFocus = true; L.Controller.toggle(CTRL); }
  }

  // The panel, a menu or a skip button may have held the remote when the alert appeared.
  if (L.Controller && L.Controller.listener && typeof L.Controller.listener.follow === 'function') L.Controller.listener.follow('toggle', function (event) {
    var s = state;
    if (event.name !== 'player' || !s || !s.actionable || !card || !card.visible) return;
    setTimeout(function () {
      if (state !== s || !s.actionable || !card.visible || controller() !== 'player') return;
      s.offered = false;
      render();
    }, 0);
  });

  function capture(s) {
    if (!currentVideo(s)) return;
    var at = s.video.currentTime, duration = s.video.duration, audio = L.HomelabGstAudio;
    // After a track switch the new playlist may still be too short for the position it returns to.
    var target = audio && typeof audio.restoring === 'function' ? audio.restoring(s.work) : null;
    if (target !== null) { s.position = target; s.started = s.observed = true; return; }
    if (isFinite(at) && (at > 0 || s.video.readyState >= 1 && (s.video.seeking || s.started))) { s.position = Math.max(0, at); s.started = s.observed = true; }
    if (isFinite(duration) && duration > 0) s.duration = duration;
  }
  // Lampa's Timeline resume rules, for a failure before anything was observed.
  function resumeAt(s) {
    var at = Number(s.work.homelab_resume_at); if (at > 0) return at;
    var tl = s.work.timeline, mode = L.Storage && typeof L.Storage.field === 'function' ? L.Storage.field('player_timecode') : '';
    if (!tl || mode === 'again' || tl.continued_bloc) return 0;
    var duration = s.duration || Number(tl.duration) || 0, percent = Number(tl.percent), exact = parseFloat(tl.time + '');
    if (!(exact > 0 && (!duration || exact < duration))) exact = duration ? Math.round(duration * percent / 100) : 0;
    if (!(exact > 10 && percent < 90)) return 0;
    return duration && exact > duration - 15 ? Math.max(0, duration - 15) : exact;
  }
  // The same stream reloaded in the open player, as Lampa switches quality; an online m3u8 answers
  // with fresh proxy links, so this also outlives expired ones. A /proxy/ link is the CDN link itself
  // (Aladin, for one): once the CDN expires it, only a new lookup brings a working one.
  function absolute(url) { try { return new URL(url, window.location.href).href; } catch (error) { return url; } }
  function reload(s, at) {
    var V = L.PlayerVideo, url = s.work.url, P = L.Platform, old = V.video();
    if (typeof url !== 'string' || !url || typeof V.destroy !== 'function' || typeof V.url !== 'function') return false;
    if (/^(?:https?:\/\/[^\/]+)?\/proxy\//i.test(absolute(url))) return false;
    // TV players swap their own video objects; they keep the full lookup.
    if (P && typeof P.is === 'function' && (P.is('webos') || P.is('tizen') || P.is('orsay'))) return false;
    // Native fallback leaves work.url pointing to the failed primary. A blob URL
    // hides the actual HLS manifest, so remember this transition across rebinds.
    if (s.usedReserve) return false;
    var playing = old && String(old.currentSrc || old.src || '');
    if (playing && playing.indexOf('blob:') !== 0 && absolute(playing) !== absolute(url)) return false;
    // The point is restored here; Lampa's own continue would seek a second time.
    if (s.work.timeline) s.work.timeline.continued = true;
    s.reloaded = true;
    try { V.destroy(true); V.url(url, true); } catch (error) {
      // destroy(true) may already have moved the card to 'preparing'.
      if (valid(s)) set('failed');
      return false;
    }
    var video = V.video(), done = false;
    if (!video || typeof video.addEventListener !== 'function') return true;
    function seek() {
      if (done) return; done = true;
      if (typeof video.removeEventListener === 'function') video.removeEventListener('loadedmetadata', seek);
      if (at > 0 && valid(s) && V.video() === video && s.phase !== 'failed') try { video.currentTime = at; } catch (error) {}
    }
    video.addEventListener('loadedmetadata', seek);
    return true;
  }
  function recover(same, automatic, otherVoice) {
    // Before a stall, only a slow start may offer another source.
    var s = state; if (!s || !valid(s) || !s.actionable && !(s.escalated && !same)) return;
    stopLookup(s);
    if (same && !retryShown(s)) return;
    if (Date.now() - s.retryAt < 5000) { L.Noty.show('Перезапуск уже выполняется, подождите'); return; }
    s.retryAt = Date.now(); capture(s);
    var at = s.observed ? s.position : resumeAt(s);
    // First Retry of an online stream stays in the player; a second one looks the episode up again.
    if (same && s.work.homelab_online && !s.reloaded && reload(s, at)) {
      s.attempts++; s.stuck = true; bind(s); set('preparing'); arm(s); return;
    }
    // A full lookup can close the player. Only the user's buttons may request it.
    if (automatic) { s.retryAt = -Infinity; return; }
    if ((!same || s.work.homelab_online) && canChoose(s)) {
      if (same) s.attempts++;
      if (!window.HomelabSources.recover(s.work, {position: at, duration: s.duration, otherVoice: !!otherVoice}, same)) { s.retryAt = -Infinity; L.Noty.show('Откройте источник заново'); }
      return;
    }
    var audio = L.HomelabGstAudio;
    if (!audio || !audio.retryCurrent || !audio.retryCurrent()) { s.retryAt = -Infinity; L.Noty.show('Повторный запуск недоступен. Откройте видео заново'); }
    else { s.attempts++; s.stuck = true; s.buffer = -1; bind(s); set('preparing'); arm(s); }
  }
  function set(phase, stalled) {
    var s = state; if (!s || !valid(s)) return;
    if (phase === 'failed') { cancelStall(s); clearTimeout(s.frozen); clearTimeout(s.rebind); }
    if (phase !== 'playing') s.playSince = undefined;
    if (phase === 'failed' && s.phase !== 'failed' && !switching(s) && !s.work.url_reserve) {
      record(s, true);
      if (health.automatic && s.outcome === true) s.autoTimer = setTimeout(function () { if (valid(s)) alternatives(true); }, 2500);
    }
    s.phase = phase; s.actionable = !switching(s) && (phase === 'failed' || !!stalled);
    if (s.actionable) s.mark = s.video ? s.video.currentTime : 0;
    if (phase === 'playing' || phase === 'ready') { s.stuck = false; s.seekStuck = false; }
    actions(s, s.actionable);
    render();
  }
  function arm(s) {
    if (!currentVideo(s) || s.stall || s.phase === 'failed') return;
    var video = s.video, at = video.currentTime;
    s.stall = setTimeout(function () {
      s.stall = null;
      if (!currentVideo(s) || s.video !== video || s.userPaused || video.ended) return;
      // Before MANIFEST_LOADED hls.js leaves the element paused without data;
      // paused with playable data is a blocked autoplay, not a stall.
      // Players without pause events (Tizen AVPlay) report a user pause only
      // through paused after playback has started.
      if (window.document && window.document.hidden || video.paused && (s.started || video.readyState >= 3) || Math.abs(video.currentTime - at) > .5) return arm(s);
      if (video.seeking && s.hungSeek && s.hungSeek()) return;
      s.seekStuck = !!video.seeking;
      set(s.phase === 'recovering' ? 'recovering' : 'buffering', true);
    }, HUNG);
  }
  function cancelStall(s) { clearTimeout(s.stall); s.stall = null; }
  function unbind(s) {
    if (!s) return;
    cancelStall(s); clearTimeout(s.rebind); clearTimeout(s.frozen); s.nudging = false;
    // The Tizen AVPlay wrapper has no removeEventListener; currentVideo() guards stale events.
    if (s.video && typeof s.video.removeEventListener === 'function') Object.keys(s.events).forEach(function (name) { s.video.removeEventListener(name, s.events[name]); });
    s.video = null;
  }
  function bind(s) {
    if (!valid(s)) return;
    var video = L.PlayerVideo.video(); if (!video || s.video === video) return;
    unbind(s); s.video = video;
    // A replacement's initial zero is not a playback observation from the old video.
    s.started = false; s.userPaused = false; s.playedOnce = false; s.reserve = !!s.work.url_reserve; s.buffer = -1; s.seekSince = 0;
    function waiting() { if (currentVideo(s) && s.phase !== 'failed') { if (!s.stuck) { s.stuck = true; s.stuckAt = video.currentTime; } set(s.phase === 'recovering' ? 'recovering' : 'buffering', s.actionable); arm(s); } }
    // WebKit can freeze after a seek or a resume with data buffered and no waiting event:
    // the clock stands still while the player shows playback. Nudge it once, then treat it as buffering.
    function inBuffer(at) {
      var ranges = video.buffered;
      for (var i = 0; ranges && i < ranges.length; i++) if (ranges.start(i) <= at && at < ranges.end(i) - .5) return true;
      return false;
    }
    s.hungSeek = function () {
      if (s.phase === 'failed' || !inBuffer(video.currentTime) || video.ended || window.document && window.document.hidden) return;
      waiting(); s.seekStuck = true;
      set(s.phase === 'recovering' ? 'recovering' : 'buffering', true);
      // Only the first, in-player reload of an online stream is automatic; later ones are the user's call.
      if (s.work.homelab_online && !s.reloaded && !s.attempts && retryShown(s) && Date.now() - s.retryAt >= 5000) recover(true, true);
      return true;
    };
    function watch(nudged) {
      if (s.video !== video || s.phase === 'failed') return;
      if (!nudged) s.nudging = false;
      clearTimeout(s.frozen);
      var at = video.currentTime;
      s.frozen = setTimeout(function () {
        s.frozen = null;
        if (!currentVideo(s) || s.video !== video || window.document && window.document.hidden || video.paused || video.ended) return;
        // arm() handles pending seeks, including seeks with data already buffered.
        if (video.seeking) return;
        if (video.readyState < 3 || Math.abs(video.currentTime - at) > .2) return;
        if (nudged) return waiting();
        s.nudging = true;
        try { video.currentTime = at + .5; } catch (error) { s.nudging = false; waiting(); }
      }, FROZEN);
    }
    s.resumeHungSeek = function () {
      // A fresh script seek may queue its event behind play; only an observed old seek counts.
      if (!currentVideo(s) || !video.seeking || !s.seekSince || !inBuffer(video.currentTime) || Date.now() - s.seekSince < HUNG) return false;
      s.userPaused = false; return s.hungSeek();
    };
    function ready(phase) {
      // WebKit can signal playable data while the seek itself is still hung.
      if (!currentVideo(s) || video.seeking) return;
      cancelStall(s); capture(s);
      if (phase === 'playing') s.playedOnce = true;
      set(phase);
    }
    s.events = {waiting: waiting, stalled: waiting, playing: function () { ready('playing'); }, canplay: function () { if (s.phase !== 'failed') ready('ready'); },
      pause: function () { s.playSince = undefined; if (!video.ended) s.userPaused = true; cancelStall(s); if (currentVideo(s)) render(); },
      play: function () {
        s.userPaused = false;
        if (!currentVideo(s)) return;
        if (s.resumeHungSeek()) return;
        arm(s); render(); watch(false);
      },
      // A seek into missing torrent pieces may never complete.
      seeking: function () {
        if (!currentVideo(s)) return;
        s.seekSince = Date.now(); cancelStall(s); capture(s);
        // The nudge's own seek keeps its mark, so a second freeze is buffering, not another nudge.
        if (!video.paused) { waiting(); watch(s.nudging); }
      },
      seeked: function () {
        if (!currentVideo(s) || s.phase === 'failed') return;
        var nudged = s.nudging; s.nudging = false; s.seekSince = 0; capture(s);
        if (!video.paused && video.readyState < 3) waiting(); else if (!video.paused) { ready('playing'); watch(nudged); }
      },
      timeupdate: function () {
        if (!currentVideo(s)) return;
        capture(s);
        if (video.seeking) return;
        if (!video.paused && !video.ended && s.phase === 'playing' && s.outcome !== false && s.work.homelab_online) {
          if (s.playSince === undefined) { s.playSince = Date.now(); s.playFrom = video.currentTime; }
          if (Date.now() - s.playSince >= 10000 && video.currentTime > s.playFrom + 1) record(s, false);
        }
        if (s.actionable && s.phase !== 'failed' && Math.abs(video.currentTime - s.mark) > .5) return set(video.paused ? 'ready' : 'playing');
        // Some players resume without a playing event; progress alone ends the wait.
        if (s.stuck && !s.actionable && !video.paused && Math.abs(video.currentTime - s.stuckAt) > .5) {
          s.stuck = false; s.playedOnce = true;
          if (s.phase === 'preparing' || s.phase === 'buffering') set('playing'); else render();
        }
      },
      error: function () { if (currentVideo(s)) { capture(s); cancelStall(s); set('failed'); } }};
    Object.keys(s.events).forEach(function (name) { video.addEventListener(name, s.events[name]); });
    capture(s);
    if (video.readyState >= 3) set(video.paused ? 'ready' : 'playing');
    else { s.stuck = true; s.stuckAt = video.currentTime; arm(s); render(); }
  }
  function clear() {
    if (state) {
      stopLookup(state);
      if (state.sourceMenu && L.Select.closeAll) { L.Select.closeAll(); if (L.Player.opened()) L.Controller.toggle('player'); }
      unbind(state); state.phase = 'closed'; state.escalated = false; actions(state, false);
    }
    state = null;
    if (card) card.player.removeClass('homelab-played homelab-card-wait');
    hideCard();
  }
  var boundSync, unsubscribeSync;
  function bindSync() {
    var sync = window.HomelabSync;
    if (!sync || boundSync === sync || typeof sync.subscribe !== 'function') return;
    if (typeof unsubscribeSync === 'function') unsubscribeSync();
    boundSync = sync;
    unsubscribeSync = sync.subscribe(function () {
      if (sync === boundSync && state && scope() !== state.scope) clear();
    });
  }
  function start(work) {
    clear(); bindSync();
    if (!work || !work.homelab_online && !/^[a-f0-9]{40}$/i.test(work.homelab_torrent_hash || work.torrent_hash || '')) return;
    panel(); cardView();
    state = {work: work, scope: scope(), phase: 'preparing', retryAt: -Infinity, position: 0, observed: false, duration: 0, started: false, userPaused: false,
      reserve: !!work.url_reserve, stuck: true, stuckAt: 0, since: Date.now(), kind: '', attempts: 0, hash: work.homelab_online ? '' : torrentHash(work)};
    set('preparing');
  }
  function audioReady() {
    var audio = L.HomelabGstAudio;
    if (!audio || audio === boundAudio || !audio.subscribe) return;
    boundAudio = audio;
    audio.subscribe(function (event) {
      if (!state || !valid(state) || state.work !== event.work) return;
      if (event.type === 'switched') { cancelStall(state); set('ready'); return; }
      if (event.type === 'preparing') state.stuck = true;
      if (['preparing', 'recovering', 'failed'].indexOf(event.type) >= 0) { set(event.type); if (event.type !== 'failed') arm(state); }
      if (event.type === 'buffered' && state.phase === 'recovering') set('ready');
    });
  }
  L.Player.listener.follow('start', start);
  L.Player.listener.follow('ready', function (work) { if (!state || state.work !== work) start(work); if (state) bind(state); });
  L.Player.listener.follow('destroy', clear);
  L.PlayerVideo.listener.follow('tracks', function (event) {
    if (!state || !valid(state) || !event || !event.tracks) return;
    state.trackCount = event.tracks.length;
    if (state.actionable) { actions(state, true); render(); }
  });
  L.PlayerVideo.listener.follow('loadeddata', function () { if (state) bind(state); });
  // Native rewind announces intent before its delayed currentTime assignment queues 'seeking'.
  L.PlayerVideo.listener.follow('rewind', function () { if (state && currentVideo(state)) state.seekSince = 0; });
  L.PlayerVideo.listener.follow('destroy', function (event) { if (state) { unbind(state); state.trackCount = undefined; if (event && event.savemeta) { state.stuck = true; set('preparing'); var s = state; s.rebind = setTimeout(function () { if (valid(s)) bind(s); }, 0); } } });
  L.PlayerVideo.listener.follow('error', function (event) {
    // Lampa prints every hiccup the player recovers from by itself («details [bufferStalledError] fatal [false]»).
    // Its own listener runs first and shows the line, so hide it again; real failures keep theirs.
    if (event && event.fatal === false && L.PlayerInfo && typeof L.PlayerInfo.render === 'function') {
      var info = L.PlayerInfo.render(), line = info && info.find && info.find('.player-info__error');
      if (line && line.addClass) line.addClass('hide');
    }
    // Upstream Player handles a fatal error first by switching to url_reserve.
    if (state && state.reserve && !state.work.url_reserve) { state.reserve = false; state.usedReserve = true; return; }
    if (state && !state.video) bind(state);
    if (!state || !currentVideo(state) || !event || event.fatal === false || event.fatal !== true && !state.video.error) return;
    capture(state); cancelStall(state); set('failed');
  });
  bindSync();
  audioReady(); window.addEventListener('homelab:audio-ready', audioReady);
  // Lampa hides the panel after 3 s only while its buttons are not focused: once the remote went
  // down to them it stays over the picture. Like Plex, hide it after IDLE without a key, a click or
  // a touch while the video plays; a pause, a menu or our own failure buttons keep it.
  var IDLE = 10000, lastInput = Date.now(), idleTimer = null;
  function touched() { lastInput = Date.now(); }
  function idleCheck() {
    idleTimer = null;
    if (!L.Player.opened()) return;
    idleTimer = setTimeout(idleCheck, 1000);
    if (Date.now() - lastInput < IDLE || typeof L.PlayerPanel.visibleStatus !== 'function' || typeof L.PlayerPanel.toPlayer !== 'function' || !L.PlayerPanel.visibleStatus()) return;
    var video = L.PlayerVideo.video(), p = L.PlayerPanel.render();
    if (controller() !== 'player_panel' || !video || video.paused || state && (state.actionable || state.escalated) || p && p.hasClass && p.hasClass('panel--footer-open')) return;
    L.PlayerPanel.toPlayer();
  }
  if (L.Keypad && L.Keypad.listener && typeof L.Keypad.listener.follow === 'function') L.Keypad.listener.follow('keydown', touched);
  // Lampa gives the media keys (Play, Pause, Play/Pause, rewind) only to the bare 'player' controller:
  // with the bottom panel, its rewind row, footer or skip button open a TV remote's Play did nothing.
  // Keypad sends 'keydown' before it dispatches, so the active player controller borrows them in time.
  function media(run) {
    return function () { var work = L.Player.playdata(); if (L.Player.opened() && !(work && work.iptv)) run(); };
  }
  var MEDIA = {
    playpause: media(function () { L.PlayerVideo.playpause(); }), play: media(function () { L.PlayerVideo.play(); }),
    pause: media(function () { L.PlayerVideo.pause(); }),
    rewindForward: media(function () { L.PlayerVideo.rewind(true); }), rewindBack: media(function () { L.PlayerVideo.rewind(false); })
  };
  function lendMediaKeys() {
    var active = L.Controller && typeof L.Controller.enabled === 'function' && L.Controller.enabled(), target = active && active.controller, name = active && active.name || '';
    if (!target || typeof target !== 'object' || !L.Player.opened() || name === 'player_tv' || !(/^player_/.test(name) || name === CTRL)) return;
    if (!L.PlayerVideo || ['playpause', 'play', 'pause', 'rewind'].some(function (fn) { return typeof L.PlayerVideo[fn] !== 'function'; })) return;
    Object.keys(MEDIA).forEach(function (key) { if (!target[key]) target[key] = MEDIA[key]; });
  }
  if (L.Keypad && L.Keypad.listener && typeof L.Keypad.listener.follow === 'function') L.Keypad.listener.follow('keydown', lendMediaKeys);
  if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') ['mousedown', 'mousemove', 'touchstart', 'wheel'].forEach(function (name) { document.addEventListener(name, touched, true); });
  function watchIdle() { touched(); clearTimeout(idleTimer); idleTimer = setTimeout(idleCheck, 1000); }
  L.Player.listener.follow('start', watchIdle);
  L.Player.listener.follow('destroy', function () { clearTimeout(idleTimer); idleTimer = null; });
  // Native play/pause ignores input while its loader is active, so no video 'play' event reaches
  // the recovery above. Handle an explicit resume of a buffered hung seek before that gate.
  function resumeFromControl() {
    var s = state;
    return s && currentVideo(s) && s.work.homelab_online && canChoose(s) && s.phase !== 'recovering' && s.video.paused && s.resumeHungSeek();
  }
  var playpause = L.PlayerVideo.playpause;
  if (typeof playpause === 'function') L.PlayerVideo.playpause = function () {
    if (!resumeFromControl()) return playpause.apply(this, arguments);
  };
  // Clicking the video calls Lampa's private toggle rather than the public PlayerVideo method.
  var videoRoot = typeof L.PlayerVideo.render === 'function' && L.PlayerVideo.render();
  if (videoRoot && videoRoot[0] && typeof videoRoot[0].addEventListener === 'function') videoRoot[0].addEventListener('click', function (event) {
    if (typeof L.PlayerPanel.visibleStatus === 'function' && L.PlayerPanel.visibleStatus() && resumeFromControl()) event.stopImmediatePropagation();
  }, true);
  if (L.Player.opened()) { start(L.Player.playdata()); if (state) bind(state); watchIdle(); }
})(setTimeout, clearTimeout);
