  // One device-local entry per owner and card. Never store the route, headers,
  // playback object or authorization query. Recompute the route on owner entry.
  function outboxPrefix(key, url) {
    return key && url && L.Utils.hash ? 'homelab_resume_v2_' + cacheOwner(key + '=' + url.split('?')[0]) + '_' : '';
  }
  var recordFields = ['card', 'title', 'poster', 'backdrop', 'kind', 'online', 'provider', 'voice', 'season_index',
    'text', 'match', 'translate', 'voice_name', 'count', 'original', 'date', 'torrent', 'index', 'timeline',
    'season', 'episode', 'position', 'duration', 'observed', 'tracks', 'audio', 'subtitles', 'language', 'external', 'off', 'deleted'];
  function recordJSON(item) {
    return JSON.stringify(item, function (name, value) {
      if (name && recordFields.indexOf(name) < 0) return undefined;
      if (typeof value === 'string' && /:\/\/|[?&](?:token|uid|account_email|api_key)=/i.test(value)) return '';
      return value;
    });
  }
  function journal(write, remove) {
    var prefix = outboxPrefix(write.scope, write.url);
    if (!prefix) return;
    try {
      var store = window.localStorage, name = prefix + write.item.card;
      if (!store) return;
      // An old reply from a different tab must not clear a newer checkpoint.
      if (write.checkpoint !== undefined && store.getItem(name) !== write.checkpoint) return;
      if (remove) {
        if (write.checkpoint !== undefined) store.removeItem(name);
        return;
      }
      var data = JSON.stringify({base: write.cursor.revision, item: JSON.parse(recordJSON(write.item)),
        next: write.next && JSON.parse(recordJSON(write.next)), sent: !!write.body});
      store.setItem(name, data);
      write.checkpoint = data;
    } catch (_) {
      // Storage disabled or full. Keep the existing in-memory retry chain.
    }
  }
  function restoreWrites(key) {
    var url = sync.url('/homelab-sync/resume/v2'), prefix = outboxPrefix(key, url);
    if (!prefix) return;
    try {
      var store = window.localStorage;
      if (!store) return;
      for (var i = 0; i < store.length; i++) {
        var name = store.key(i);
        if (!name || name.indexOf(prefix) !== 0) continue;
        var card = name.slice(prefix.length), id = writeKey(key, card);
        if (pending[id]) continue;
        var raw = store.getItem(name), data;
        try { data = JSON.parse(raw); } catch (_) { continue; }
        if (!data || typeof data.base !== 'string' || !/^(0|L?[0-9A-F]{64})$/.test(data.base) ||
            !accepted(data.item) || data.item.card !== card ||
            (data.next && (!data.sent || !accepted(data.next) || data.next.card !== card))) continue;
        var write = pending[id] = {scope: key, url: url, item: JSON.parse(recordJSON(data.item)),
          next: data.next && JSON.parse(recordJSON(data.next)), cursor: {revision: data.base},
          attempt: 0, readyAt: 0, checkpoint: raw};
        if (data.sent) write.body = requestBody(write);
      }
    } catch (_) {}
    drain();
  }
  function requestBody(write) {
    var item = JSON.parse(recordJSON(write.item));
    item.baseRevision = write.cursor.revision;
    return JSON.stringify(item);
  }
  function resumeWrites() {
    var key = context();
    Object.keys(pending).forEach(function (id) {
      if (pending[id].scope === key) pending[id].readyAt = 0;
    });
    drain();
  }
