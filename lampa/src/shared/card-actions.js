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
