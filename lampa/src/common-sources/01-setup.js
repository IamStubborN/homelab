(function install(setTimeout, clearTimeout) {
  'use strict';
  // @include shared/when-ready.js
  if (!window.appready) return whenReady('sources', function () { install(setTimeout, clearTimeout); });
  var L = window.Lampa, sync = window.HomelabSync, $ = window.$;
  var COMPONENT = 'homelab_sources', PLAY = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';
  var CHECK = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>';
  if (window.HomelabSources || !L || !sync || !$) return;
  if (!window.fetch || typeof URL !== 'function' || !('searchParams' in URL.prototype) || typeof Promise !== 'function' || !L.Component || !L.Component.add || !L.Parser || !L.Parser.get || !L.Parser.clear || !L.Scroll || !L.Controller || !L.Controller.collectionFocus) {
    // Very old TV webviews keep a visible button that explains why instead of silently missing.
    window.HomelabSources = {unsupported: true};
    if (L.Listener && L.Noty) L.Listener.follow('full', function (event) {
      if (event.type === 'complite') addButton(event.data.movie, event.object.activity.render(), function () { L.Noty.show('«Все источники» недоступны на этом устройстве: браузер ТВ устарел. Используйте обычные источники'); });
    });
    return;
  }
  // probeCache: per page session, bounded. Measurements last 30 min, local 404/410 responses one minute.
  // paceAt: per-provider pacing, so one slow or strict provider never holds the others back.
  var parserOwner = null, paceAt = {}, probeCache = {keys: [], values: {}}, idsCache = {}, CATALOG_PARALLEL = 5, PACE = 350;
  var boot = window.homelabBootstrap;
  var monitor = boot && boot.monitor && boot.monitor('common-sources', function () { return parserOwner && parserOwner.torrentPending; });
  if (monitor) { setTimeout = monitor.setTimeout; clearTimeout = monitor.clearTimeout; }
  var sourceFetch = monitor ? monitor.fetch : fetch;
  function paced(provider) {
    if (!provider) return 0;
    var delay = Math.max(0, (paceAt[provider] || 0) - Date.now()); paceAt[provider] = Date.now() + delay + PACE; return delay;
  }
  // Tizen/webOS <= 5 lack AbortController; their fetch ignores the signal, and request() rejects on abort itself.
  function Abort() {
    if (window.AbortController) return new window.AbortController();
    var listeners = [], signal = {aborted: false, addEventListener: function (name, fn) { if (name === 'abort') listeners.push(fn); }};
    return {signal: signal, abort: function () { if (signal.aborted) return; signal.aborted = true; listeners.splice(0).forEach(function (fn) { fn(); }); }};
  }
  function always(promise, fn) { return promise.then(function (value) { fn(); return value; }, function (error) { fn(); throw error; }); }
