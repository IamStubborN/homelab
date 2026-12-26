  // ── Row order and parsing provider pages ──
  // Torrents: enough seeds to stream is a threshold; above it the picture quality decides, then the seeds.
  var MIN_SEEDS = 3;
  function seeded(row) { return row.release && (Number(row.release.Seeders) || 0) >= MIN_SEEDS ? 1 : 0; }
  // An unchecked claim of a provider known to inflate its quality ranks as unknown until a probe checks it.
  function rankQuality(row) { return row.doubtful && !row.measured ? 0 : row.qualities[0] || 0; }
  function soundPenalty(row) { return row.soundWarning || row.canon && row.canon.warning ? 1 : 0; }
  function localPenalty(row) {
    var status = window.homelabPlaybackStatus;
    return row.kind === 'online' && status && status.penalty ? status.penalty(row.provider) : 0;
  }
  function reliability(row) { return row.rating && !row.rating.neutral ? row.rating.score || 0 : 0; }
  // tie (optional) breaks equal-quality rows before the name order; groups use it for their source count.
  function compareRows(a, b, tie) {
    var match = (a.unavailable ? 1 : 0) - (b.unavailable ? 1 : 0); if (match) return match;
    function group(row) { return row.native ? 2 : row.kind === 'online' ? 0 : 1; }
    match = group(a) - group(b); if (match) return match;
    if (a.release && b.release) { match = seeded(b) - seeded(a); if (match) return match; }
    match = localPenalty(a) - localPenalty(b); if (match) return match;
    match = rankQuality(b) - rankQuality(a); if (match) return match;
    match = soundPenalty(a) - soundPenalty(b); if (match) return match;
    match = reliability(b) - reliability(a); if (match) return match;
    if (a.release && b.release) { match = (Number(b.release.Seeders) || 0) - (Number(a.release.Seeders) || 0); if (match) return match; }
    match = tie ? tie(a, b) : 0;
    return match || String(a.providerName).localeCompare(String(b.providerName)) || a.key.localeCompare(b.key);
  }
  // @include shared/quality.js
  function heights(list) {
    return list.filter(function (q, i) { return q && list.indexOf(q) === i; }).sort(function (a, b) { return b - a; });
  }
  // The source gave its whole quality map, not just a maximum.
  function hasHeights(file) {
    return [file.quality, file.qualitys].some(function (map) { return !!map && typeof map === 'object' && Object.keys(map).some(qualityHeight); });
  }
  function hlsQualities(text) {
    var list = [];
    String(text).replace(/RESOLUTION=(\d+)x(\d+)/gi, function (all, width, height) { list.push(pictureHeight(+width, +height)); return all; });
    return heights(list);
  }
  // Measuring the top stream caps inflated claims, but says nothing against lower options.
  function withLowerQualities(list, previous) {
    return heights(list.concat((previous || []).filter(function (q) { return q < list[0]; })));
  }
  function measuredQualities(row, list, source) {
    row.qualities = withLowerQualities(list, row.available || row.qualities);
    row.available = row.qualities.slice();
    row.measured = true; row.verified = source; row.doubtful = false;
  }
  function covers(release, selection) {
    var seasons = release.info && release.info.seasons;
    if (Array.isArray(seasons) && seasons.length && seasons.every(function (n) { return (typeof n === 'number' || typeof n === 'string' && n.trim() !== '') && Number.isInteger(+n) && +n >= 0; }) && seasons.map(Number).indexOf(selection.season) < 0) return false;
    var title = release.Title || '', match = /(?:^|[\s.\[(_-])S(\d{1,2})(?:\s*[-–]\s*S?(\d{1,2}))?(?:E(\d{1,3})(?:\s*[-–]\s*E?(\d{1,3}))?)?/i.exec(title);
    if (match) return selection.season >= +match[1] && selection.season <= +(match[2] || match[1]) && (!match[3] || selection.episode >= +match[3] && selection.episode <= +(match[4] || match[3]));
    match = /сезон[ыа]?\s*:?\s*(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?/i.exec(title);
    if (!match) match = /(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*сезон/i.exec(title);
    return !match || selection.season >= +match[1] && selection.season <= +(match[2] || match[1]);
  }
  function nodes(text, selector) {
    // A detached template keeps provider HTML inert: never append it to the UI.
    var template = document.createElement('template'); template.innerHTML = text;
    return Array.prototype.map.call(template.content.querySelectorAll(selector), function (node) {
      try {
        var data = JSON.parse(node.getAttribute('data-json'));
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
        data.text = node.textContent.trim() || (typeof data.text === 'string' ? data.text.trim() : ''); data.active = node.classList.contains('active');
        if (node.getAttribute('s')) data.season = +node.getAttribute('s');
        if (node.getAttribute('e')) data.episode = +node.getAttribute('e');
        return data;
      } catch (_) { return null; }
    }).filter(Boolean);
  }
  function movieCard(value) {
    var movie = Object.assign({}, value);
    // The native Jackett parser maps genres even for partial catalogue cards.
    if (!Array.isArray(movie.genres)) movie.genres = [];
    if (movie.name) movie.title = movie.name;
    return movie;
  }
