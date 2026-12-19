  // ── Grouping rows into voice cards ──
  function plural(n, forms) {
    var a = n % 10, b = n % 100;
    return n + ' ' + (a === 1 && b !== 11 ? forms[0] : a >= 2 && a <= 4 && (b < 12 || b > 14) ? forms[1] : forms[2]);
  }
  var SOURCES = ['источник', 'источника', 'источников'], VARIANTS = ['вариант', 'варианта', 'вариантов'];
  // A probe replaces the description. Cache the parsed labels only for its lifetime.
  function releaseLabels(row) {
    var description = row.described;
    if (!description) return [];
    if (!description.labels) description.labels = description.voices.map(canonVoice).filter(function (voice) { return voice.key; });
    return description.labels;
  }
  function labelsFor(row, voice) {
    if (!row.release) return row.canon ? [row.canon] : [];
    var labels = releaseLabels(row);
    return voice ? labels.filter(function (label) { return label.key === voice.key; }) : labels;
  }
  // Sorting must use the selected track of this particular release, even if the
  // same studio has a clean track in another release. Keep search rows intact.
  function rankedRow(row, voice) {
    if (!row.release) return row;
    var ranked = Object.create(row);
    ranked.canon = labelsFor(row, voice).find(function (label) { return label.warning; }) || null;
    return ranked;
  }
  // Inside one voice: playable first, then the highest quality, a measured height over a declared one.
  function bestFirst(a, b) {
    var match = (a.unavailable ? 1 : 0) - (b.unavailable ? 1 : 0); if (match) return match;
    match = seeded(b) - seeded(a); if (match) return match;
    match = localPenalty(a) - localPenalty(b); if (match) return match;
    match = rankQuality(b) - rankQuality(a); if (match) return match;
    match = soundPenalty(a) - soundPenalty(b); if (match) return match;
    match = reliability(b) - reliability(a); if (match) return match;
    if (a.release && b.release) { match = (Number(b.release.Seeders) || 0) - (Number(a.release.Seeders) || 0); if (match) return match; }
    match = (b.measured ? 1 : 0) - (a.measured ? 1 : 0);
    return match || String(a.providerName).localeCompare(String(b.providerName)) || a.key.localeCompare(b.key);
  }
  function unnamedOnline(row) {
    return row.kind === 'online' && !row.native && (row.identityVoice === UNNAMED || !(row.canon || canonVoice(row.identityVoice)).key);
  }
  function groupKey(row) {
    if (row.native) return 'native';
    if (row.identityVoice === UNNAMED) return 'unnamed:' + row.provider;
    var canon = row.canon || canonVoice(row.identityVoice);
    return canon.key ? 'voice:' + canon.key : 'row:' + row.key;
  }
  // Keep the search row shared across voices: probing a release updates every card.
  // The chosen voice belongs to the group, never to the shared row.
  function groupRows(rows, byRelease, includeVoice) {
    var groups = [], byKey = {};
    function add(key, row, voice) {
      if (!byKey[key]) {
        byKey[key] = {key: key, rows: [], torrentVoice: voice};
        groups.push(byKey[key]);
      }
      var list = byKey[key].rows;
      if (list[list.length - 1] !== row) list.push(row);
    }
    rows.forEach(function (row) {
      if (row.kind !== 'torrent') return add(groupKey(row), row);
      var labels = releaseLabels(row);
      if (byRelease || !labels.length) return add('row:' + row.key, row);
      labels.forEach(function (voice) {
        if (!includeVoice || includeVoice(row, voice)) add('torrent:' + voice.key, row, voice);
      });
    });
    groups.forEach(function (group) {
      group.rows.sort(function (a, b) { return bestFirst(rankedRow(a, group.torrentVoice), rankedRow(b, group.torrentVoice)); });
      group.best = group.rows[0];
    });
    return groups;
  }
