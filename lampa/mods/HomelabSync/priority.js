// Built by tools/build.cjs from src/homelab-sync/priority.js: edit the sources there and rebuild.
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
  if (!window.appready) return whenReady('playback-priority', install);
  var L = window.Lampa, sync = window.HomelabSync;
  if (window.homelabPriority || !L || !L.PlayerVideo || !L.Player || !sync ||
      !L.Player.listener || !L.PlayerVideo.listener || !window.fetch || !window.AbortController ||
      typeof sync.url !== 'function' || typeof L.PlayerVideo.video !== 'function') return;
  window.homelabPriority = true;
  var timer, job, last = -Infinity;
  function sample() {
    var video, url, now = Date.now();
    try { video = L.PlayerVideo.video(); } catch (_) { return; }
    if (!video || video.paused || video.ended || job || (now >= last && now - last < 25000)) return;
    try { url = sync.url('/homelab-sync/playing'); } catch (_) { return; }
    if (!url) return;
    last = now;
    var ctrl = job = new window.AbortController();
    function done() { clearTimeout(timeout); if (job === ctrl) job = null; }
    var timeout = setTimeout(function () { ctrl.abort(); done(); }, 5000);
    try {
      window.fetch(url, {method: 'POST', signal: ctrl.signal, redirect: 'error', referrerPolicy: 'no-referrer'}).then(done, done);
    } catch (e) { done(); }
  }
  function stop() {
    clearInterval(timer); timer = null;
    if (job) { job.abort(); job = null; }
  }
  function start() {
    if (!timer) timer = setInterval(sample, 30000);
    sample();
  }
  L.Player.listener.follow('ready', start);
  L.PlayerVideo.listener.follow('playing', start);
  L.Player.listener.follow('destroy', stop);
  if (L.Player.opened && L.Player.opened()) start();
})();
