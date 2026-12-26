  // Row hints are separate from save cursors. A versioned item, a newer
  // TimeCode observation or a new schedule invalidates just its own tile.
  var useHome = window.homelabSyncConfig && window.homelabSyncConfig.homeRows === 1;
  var projection = {}, offlineNative = [], offlineOverrides = [];
  function cachedOverrides(value) {
    if (!Array.isArray(value)) return [];
    return value.slice(0, 100).filter(function (row) {
      return row && /^(tv|movie)_\d+$/.test(row.card) && Number.isFinite(row.watched_at) &&
        (row.deleted || Number.isFinite(row.position) && Number.isFinite(row.duration));
    }).map(function (row) {
      return {hash: row.hash, watched_at: row.watched_at, position: row.position, duration: row.duration,
        deleted: !!row.deleted, extra: JSON.stringify({card: row.card, season: row.season, episode: row.episode})};
    });
  }
  function fingerprint(item) {
    return JSON.stringify([item.revision, item.observed, item.position, item.duration,
      item.season, item.episode, item.seasons, item.aired, item.nextAired]);
  }
  function homeQuery() {
    var native = [], schedules = {}, count = 0, captured = {};
    items.forEach(function (item) { captured[item.card] = true; });
    merged().filter(candidate).sort(function (a, b) { return b.observed - a.observed; }).forEach(function (item) {
      if (!captured[item.card] && native.length < 300) native.push(compact(item));
      if (hasEpisode(item) && watched(item) && (item.seasons || item.aired) && count < 300) {
        schedules[item.card] = {seasons: item.seasons, aired: item.aired, nextAired: item.nextAired};
        count++;
      }
    });
    return {native: native, schedules: schedules};
  }
  function candidate(item) {
    return !item.deleted && item.duration > 0 && (watched(item) ? hasEpisode(item) : item.position > 1);
  }
  function compact(item) {
    return {card: item.card, position: item.position, duration: item.duration, observed: item.observed,
      season: item.season, episode: item.episode};
  }
  function readRows(job, url) {
    var options = {signal: job.abort.signal, cache: 'no-store'};
    function legacy() {
      return fetch(url, options).then(function (r) { if (!r.ok) throw new Error('resume'); return r.json(); });
    }
    if (!useHome) return legacy();
    job.query = homeQuery();
    return fetch(sync.url('/homelab-sync/home'), Object.assign({}, options, {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(job.query)
    })).then(function (r) {
      job.responded = true;
      if (r.status === 404 || r.status === 405) useHome = false;
      if (!r.ok) throw new Error('home');
      return r.json();
    }).then(function (data) {
      if (!data || data.version !== 1 || !Array.isArray(data.items) ||
          !Array.isArray(data.watching) || !Array.isArray(data.fresh)) throw new Error('home contract');
      return data;
    }).catch(function (error) {
      if (!job.responded || reading !== job || job.abort.signal.aborted) throw error;
      job.query = null;
      return legacy();
    });
  }
  function project(job, data, result) {
    projection = {};
    if (!job.query) return;
    var plan = {};
    // The full ledger contains hidden and finished cards as well. Keep
    // them available for local changes even when outside the top twenty.
    ['watching', 'fresh'].forEach(function (line) {
      data[line].forEach(function (tile) {
        if (!tile || !/^(tv|movie)_\d+$/.test(tile.card)) return;
        var next = tile.next;
        if (next && (!Number.isInteger(next.episode) || next.episode < 1 ||
            next.season !== undefined && !Number.isInteger(next.season))) return;
        plan[tile.card] = {fresh: line === 'fresh', next: next && {season: next.season || 0, episode: next.episode}};
      });
    });
    job.query.native.concat(result).forEach(function (item) {
      if (job.changed[item.card]) return;
      var tile = plan[item.card];
      if (!tile && (!watched(item) || !job.query.schedules[item.card] || data.watching.length + data.fresh.length >= 20)) return;
      projection[item.card] = {stamp: fingerprint(Object.assign({}, item, job.query.schedules[item.card])), tile: tile};
    });
  }
  // A raw scope can contain the Lampac query. Older versions used it
  // verbatim. Read that cache once and migrate it on the next write.
  function cacheOwner(key) {
    if (!key || !L.Utils.hash || key.indexOf('=') < 0) return key;
    return 'p-' + L.Utils.hash(key) + '-' + L.Utils.hash(key.split('').reverse().join(''));
  }
  function profileCache() {
    var value;
    try { value = L.Storage.get(CACHE, null); } catch (_) {}
    if (!value || !value.scope) return [];
    var others = Array.isArray(value.others) ? value.others : [];
    return [value].concat(others).filter(function (entry) { return entry && typeof entry.scope === 'string'; })
      .map(function (entry) { return Object.assign({}, entry, {scope: cacheOwner(entry.scope), others: undefined}); });
  }
