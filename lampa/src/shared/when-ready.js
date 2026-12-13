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
