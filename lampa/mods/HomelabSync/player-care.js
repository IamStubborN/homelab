// Built by tools/build.cjs from src/homelab-sync/player-care.js: edit the sources there and rebuild.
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
  if (!window.appready) return whenReady('player-care', install);
  var L = window.Lampa, sync = window.HomelabSync;
  if (window.HomelabPlayerCare || !L || !L.Player || !L.Player.listener || !L.PlayerVideo ||
      !L.PlayerVideo.listener || !L.PlayerVideo.video || !L.Storage || !L.SettingsApi || !L.SettingsApi.addParam ||
      !window.addEventListener || !window.document || !document.addEventListener) return;

  var modeKey = 'homelab_rewind_mode', diagnosticsKey = 'homelab_diagnostics', exits = 'homelab_player_exits_v1';
  var work, pause, intent = -Infinity, owner, counts, timer, lastTick, recording = false;
  function setting(key, fallback) {
    try { return L.Storage.get(key, fallback); } catch (_) { return fallback; }
  }
  function mode() { return setting(modeKey, 'both'); }
  function scope() { return sync && sync.scope && sync.scope(); }
  function video() { return L.PlayerVideo.video(); }
  function eligible(data) {
    return data && !data.iptv && !data.live && !data.trailer && !data.is_live;
  }
  function playable(v) {
    return v && v.duration > 0 && v.duration <= 86400 && !v.seeking && !v.rewind && !v.error && !v.ended && v.readyState >= 2;
  }
  function seconds(ms, returning) {
    if (returning && ms >= 6 * 3600000) return 20;
    return ms >= 900000 ? 15 : ms >= 300000 ? 7 : ms >= 120000 ? 5 : ms >= 30000 ? 3 : 0;
  }
  function target(at, by) {
    // Don't jump all the way back into a title sequence at the start of playback.
    return by && at >= by + 5 ? at - by : at;
  }

  // A short-lived record of the last exits, separate from the authoritative position.
  // Never store the playback URL, scope, position, title or credentials.
  function key(data) {
    var hash = data && data.timeline && data.timeline.hash, id = scope();
    return id && hash && L.Utils && L.Utils.hash ? String(L.Utils.hash(id + '|' + hash)) : '';
  }
  function recent() {
    var list = JSON.parse(window.localStorage.getItem(exits) || '[]');
    return Array.isArray(list) ? list.filter(function (r) {
      return r && typeof r.id === 'string' && typeof r.at === 'number' && Date.now() - r.at < 7 * 86400000;
    }).slice(0, 20) : [];
  }
  function leave() {
    try {
      if (!work || work.handoff || mode() !== 'both' || owner !== scope() || !work.progress) return;
      var id = key(work.data);
      if (!id) return;
      var list = recent().filter(function (r) { return r.id !== id; });
      list.unshift({id: id, at: Date.now()});
      window.localStorage.setItem(exits, JSON.stringify(list.slice(0, 20)));
    } catch (_) {} finally { work = pause = null; intent = -Infinity; }
  }
  function resume(data, at) {
    try {
      if (!eligible(data) || mode() !== 'both' || data.continue_play) return at;
      var id = key(data), list = recent(), delay = 0;
      if (!id) return at;
      list = list.filter(function (item) {
        if (item.id !== id) return true;
        delay = Date.now() - item.at;
        return false;
      });
      if (delay > 0) window.localStorage.setItem(exits, JSON.stringify(list));
      return target(at, seconds(delay, true));
    } catch (_) { return at; }
  }

  // Only an explicit control immediately followed by native pause qualifies.
  // Quality/track menus and buffering can pause the element on their own.
  function input(e) {
    if (!work || pause || document.hidden) return;
    var active = L.Controller && L.Controller.enabled && L.Controller.enabled();
    var code = e.keyCode, node = e.target, hotkey = [19, 32, 74, 179, 10252].indexOf(code) !== -1;
    if (!active || !/^player(_panel)?$/.test(active.name)) return;
    if (e.type === 'keydown' && (hotkey || (code === 13 && (active.name === 'player' ||
        document.querySelector('.player-panel__playpause.focus')))) ||
        e.type === 'click' && node && (node === video() || node.closest && node.closest('.player-panel__playpause'))) intent = Date.now();
  }
  function reset() { pause = null; intent = -Infinity; }
  document.addEventListener('keydown', input, true);
  document.addEventListener('click', input, true);
  document.addEventListener('visibilitychange', function () { reset(); lastTick = Date.now(); });
  L.Player.listener.follow('start', function (data) {
    reset(); owner = scope(); work = eligible(data) ? {data: data, progress: false, started: recording ? Date.now() : null} : null;
  });
  L.Player.listener.follow('destroy', leave);
  L.Player.listener.follow('external', function () { work = null; reset(); });
  var player = L.PlayerVideo.listener;
  player.follow('timeupdate', function (e) {
    if (work && !work.progress && e && e.current > 1 && playable(video())) work.progress = true;
  });
  player.follow('canplay', function () {
    if (!work || !recording || work.started == null) return;
    var elapsed = Date.now() - work.started;
    if (elapsed >= 0 && elapsed < 600000) counts.startMs = elapsed;
    work.started = null;
  });
  player.follow('pause', function () {
    var now = Date.now(), entered = now - intent;
    reset();
    if (!work || document.hidden || entered < 0 || entered > 750 || mode() === 'off') return;
    var v = video();
    if (playable(v) && v.paused) pause = {v: v, at: v.currentTime, time: now, src: v.currentSrc};
  });
  player.follow('play', function () {
    var mark = pause;
    reset();
    if (!mark || !work || document.hidden || owner !== scope() || mode() === 'off') return;
    var v = video();
    if (v !== mark.v || !playable(v) || v.paused || v.currentSrc !== mark.src || Math.abs(v.currentTime - mark.at) > 1) return;
    var at = target(mark.at, seconds(Date.now() - mark.time, false));
    if (at < mark.at) try { v.currentTime = at; } catch (_) {}
  });
  ['rewind', 'destroy', 'loadeddata', 'error', 'ended'].forEach(function (name) { player.follow(name, reset); });

  // Diagnostics are opt-in, bounded and in-memory. Never inspect error objects or payloads.
  function count(key) { if (recording) counts[key] = Math.min(99999, counts[key] + 1); }
  function clear() { counts = {js: 0, slow: 0, playback: 0, timeout: 0}; }
  function tick() {
    var now = Date.now();
    if (!document.hidden && now - lastTick >= 3500) count('slow');
    lastTick = now;
  }
  function diagnostics(value) {
    clearInterval(timer); clear();
    if (work) work.started = null;
    recording = value === 'on';
    if (recording) { lastTick = Date.now(); timer = setInterval(tick, 1000); }
  }
  function resources() {
    var text = counts.startMs == null ? '' : ' · До готовности видео — ' + counts.startMs + ' мс';
    try {
      var memory = window.performance && window.performance.memory;
      if (memory && memory.usedJSHeapSize > 0) text += ' · JS — ' + Math.round(memory.usedJSHeapSize / 1048576) + ' МиБ';
    } catch (_) {}
    return text;
  }
  window.addEventListener('error', function () { count('js'); });
  window.addEventListener('unhandledrejection', function () { count('js'); });
  player.follow('error', function () { count('playback'); });
  diagnostics(setting(diagnosticsKey, 'off'));
  window.HomelabPlayerCare = {
    resume: resume,
    timeout: function () { count('timeout'); },
    // The following destroy is part of an in-player source change, not a viewing break.
    handoff: function (data) { if (work && data === work.data) work.handoff = true; }
  };

  L.SettingsApi.addParam({
    component: 'player', param: {name: modeKey, type: 'select', default: 'both',
      values: {both: 'Пауза и продолжение', pause: 'Только пауза', off: 'Выключено'}},
    field: {name: 'Умная перемотка', description: 'После паузы от 30 секунд повторить 3–15 секунд. При возврате через «Продолжить просмотр» — до 20 секунд.'},
    onChange: function () { reset(); try { window.localStorage.removeItem(exits); } catch (_) {} }
  });
  L.SettingsApi.addParam({
    component: 'player', param: {name: diagnosticsKey, type: 'select', default: 'off', values: {off: 'Выключена', on: 'Включена'}},
    field: {name: 'Диагностика на устройстве', description: 'Только счётчики за текущий сеанс. Отключение очищает их. Данные не отправляются.'},
    onChange: diagnostics
  });
  L.SettingsApi.addParam({
    component: 'player', param: {name: 'homelab_diagnostic_counts', type: 'button'},
    field: {name: 'Показать счётчики диагностики'},
    onRender: function (item) {
      item.on('hover:enter', function () {
        L.Noty.show(recording ? 'Ошибки JS — ' + counts.js + ' · Задержки интерфейса — ' + counts.slow +
          ' · Ошибки плеера — ' + counts.playback + ' · Поиски по тайм-ауту — ' + counts.timeout + resources() : 'Диагностика выключена');
      });
    }
  });
})();
