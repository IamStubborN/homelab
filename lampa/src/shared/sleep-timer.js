// Sleep timer of the player: an item of its settings menu. It closes the player, so the
// position is saved, the stream is released and the TV can go to standby by itself.
function sleepTimer(eligible) {
  var sleep = null, clock = null, waiting = null, blocked = null, WARN = 60000, GONE = 30000;
  if (!L.Select || !L.Select.listener || !L.Player.opened || !L.Player.close) return;
  function left() { return Math.max(1, Math.ceil((sleep.until - Date.now()) / 60000)); }
  function state() {
    return !sleep ? 'Выключен' : sleep.episode ? 'После этой серии' : 'Осталось ' + left() + ' мин';
  }
  function set(value) {
    clearInterval(clock); sleep = value;
    if (value) clock = setInterval(check, 1000);
  }
  function stop() {
    if (!sleep) return;
    // The player is closed for a moment between episodes and sources: stop it when it opens.
    if (!L.Player.opened()) { sleep.due = true; return; }
    set(null);
    blocked = waiting && {item: waiting, until: Date.now() + 60000}; waiting = null;
    L.Player.close();
    // The first call only closes the window with the playback details, if it is open.
    if (L.Player.opened()) L.Player.close();
    L.Noty.show('Таймер сна: просмотр остановлен');
  }
  function check() {
    var now = Date.now();
    if (now >= sleep.until) sleep.due = true;
    if (L.Player.opened()) sleep.closed = 0;
    else if (!sleep.closed) sleep.closed = now;
    if (sleep.due && !sleep.closed) return stop();
    if (sleep.closed && (sleep.episode || sleep.due) && now - sleep.closed > GONE) return set(null);
    if (!sleep.warned && sleep.until - now <= WARN) {
      sleep.warned = true;
      if (L.Player.opened()) L.Noty.show('Таймер сна: просмотр остановится через минуту');
    }
  }
  function back() { L.Controller.toggle(L.Platform && L.Platform.screen('mobile') ? 'player' : 'player_panel'); }
  function choose(parent) {
    var data = L.Player.playdata(), series = data && (data.episode || L.PlayerPlaylist && L.PlayerPlaylist.get().length > 1);
    var items = [{title: 'Выключен', selected: !sleep}];
    if (series) items.push({title: 'После этой серии', episode: true, selected: !!(sleep && sleep.episode)});
    [15, 30, 45, 60, 90, 120].forEach(function (minutes) {
      items.push({title: minutes + ' минут', minutes: minutes, selected: !!(sleep && sleep.minutes === minutes)});
    });
    L.Select.show({title: 'Таймер сна', items: items, onBack: function () { L.Select.show(parent); }, onSelect: function (item) {
      set(item.episode ? {episode: true} : item.minutes ? {minutes: item.minutes, until: Date.now() + item.minutes * 60000} : null);
      back();
      L.Noty.show('Таймер сна: ' + (item.minutes ? 'остановка через ' + item.minutes + ' минут' : state().toLowerCase()));
    }});
  }
  L.Select.listener.follow('preshow', function (e) {
    var items = e && e.active && e.active.items;
    // Lampa has no hook for this menu: its own items are known by their method.
    if (!Array.isArray(items) || !L.Player.opened() || !eligible(L.Player.playdata()) ||
        !items.some(function (item) { return item.method === 'speed'; })) return;
    var own = items.filter(function (item) { return item.method === 'homelab_sleep'; })[0];
    if (own) { own.subtitle = state(); return; }
    var select = e.active.onSelect, at = items.map(function (item) { return item.method; }).indexOf('speed') + 1;
    items.splice(at, 0, {title: 'Таймер сна', subtitle: state(), method: 'homelab_sleep'});
    e.active.onSelect = function (item) { if (item.method === 'homelab_sleep') choose(e.active); else select.apply(this, arguments); };
  });
  // Lampa starts the next episode from this very event, so it must not reach the player.
  document.addEventListener('ended', function (e) {
    if (!sleep || !sleep.episode || e.target !== L.PlayerVideo.video() || !eligible(L.Player.playdata())) return;
    e.stopImmediatePropagation(); stop();
  }, true);
  // TV players send no DOM event: the next episode has just been started, close it.
  L.PlayerVideo.listener.follow('ended', function () {
    if (sleep && sleep.episode) setTimeout(stop, 0);
  });
  // The link of the next episode may still be loading when the player is closed: Lampa would
  // start it on arrival, and its callback would mark the episode as watched.
  if (L.PlayerPlaylist && L.PlayerPlaylist.listener) L.PlayerPlaylist.listener.follow('select', function (e) {
    waiting = typeof e.item.url === 'function' && L.Player.playdata() !== e.item ? e.item : null;
  });
  L.Player.listener.follow('start', function () { waiting = null; });
  L.Player.listener.follow('create', function (e) {
    if (!blocked || e.data !== blocked.item) return;
    var item = blocked.item, callback = item.callback, late = Date.now() < blocked.until;
    blocked = null;
    if (!late) return;
    if (callback) item.callback = function () { item.callback = callback; };
    e.abort();
  });
}
