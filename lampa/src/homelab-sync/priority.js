(function install() {
  'use strict';
  // @include shared/when-ready.js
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
