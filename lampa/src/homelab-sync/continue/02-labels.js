  // ── Labels and the row list: next episode, progress text, metadata ──
  // Lampa marks an episode watched at 90%; Continue then offers the next one.
  function nextEpisode(item, seasons) {
    if (!Number.isInteger(item.season) || item.season < 0 || !(item.episode > 0)) return null;
    var count = seasons && seasons[item.season];
    if (!seasons || !(count > 0) || item.episode < count) return seasons && seasons[item.season] === 0 ? null : {season: item.season, episode: item.episode + 1};
    if (item.season === 0) return null;
    var following = Object.keys(seasons).map(Number).filter(function (n) { return n > item.season && seasons[n] > 0; }).sort(function (a, b) { return a - b; })[0];
    return following ? {season: following, episode: 1} : null;
  }
  function watched(item) { return item.duration > 0 && item.position / item.duration >= .9; }
  // @include shared/remaining.js
  // @include shared/episode-label.js
  // @include shared/season-split.js
  function hasEpisode(item) { return item.card.indexOf('tv_') === 0 && Number.isInteger(item.season) && item.season >= 0 && item.episode > 0; }
  function percentOf(item) { return item.advance || !(item.duration > 0) ? 0 : Math.max(0, Math.min(100, item.position / item.duration * 100)); }
  function progressText(item) {
    var label = item.card.indexOf('tv_') === 0 ? episodeLabel(item.season, item.episode) : '';
    if (item.replay) return label + ' · Сначала';
    if (item.advance) return (item.fresh ? 'Новая серия: ' : 'Следующая: ') + (label || 'серия');
    return (label ? label + ' · ' : '') + remaining(item.position, item.duration);
  }
  function sourceLabel(item) {
    if (item.kind === 'online' && item.online && item.online.provider) {
      var name = plain(item.online.provider).slice(0, 14);
      return name.charAt(0).toUpperCase() + name.slice(1);
    }
    return item.kind !== 'online' && item.torrent ? 'Торрент' : '';
  }
  function advance(item, next, fresh) {
    var value = Object.assign({}, item, {season: next.season, episode: next.episode, position: 0, advance: {season: item.season, episode: item.episode}});
    if (fresh) value.fresh = true;
    // The source of the last season does not open the next one; its voice is still the wanted one.
    if (next.season !== item.season && value.online) { value.heard = value.online; delete value.online; }
    return value;
  }
  // «Новая» is about this very episode: a newer one further on does not make it new.
  // HomeStore.Read applies the same rule to the dates it is sent.
  function airedSince(item, next) {
    var known = [item.aired, item.nextAired].filter(function (ep) { return ep && ep.season === next.season && ep.episode === next.episode; })[0];
    return !!known && next.season > 0 && Date.parse(known.date + 'T00:00:00Z') > item.observed;
  }
  // The schedule names only the last aired episode. Another next one needs its own
  // date, unless even the last one is older than the viewing.
  function undated(item) {
    var next = watched(item) && item.aired && item.seasons && item.seasons[item.season] !== undefined && nextEpisode(item, item.seasons), aired = item.aired;
    if (!next || !(next.season > 0) || !(Date.parse(aired.date + 'T00:00:00Z') > item.observed)) return null;
    if (next.season > aired.season || next.season === aired.season && next.episode >= aired.episode) return null;
    var known = item.nextAired;
    return known && known.season === next.season && known.episode === next.episode ? null : next;
  }
  function displayItem(item) {
    if (!item || !candidate(item)) return;
    var pref = seriesPreference(item);
    if (pref && pref.replay) return replayEntry(item, pref.replay);
    var plan = projection[item.card];
    if (plan && plan.stamp === fingerprint(item)) {
      if (!plan.tile) return;
      return plan.tile.next ? advance(item, plan.tile.next, plan.tile.fresh && (!item.aired || airedSince(item, plan.tile.next))) : item;
    }
    if (!watched(item)) return item;
    var seasons = item.seasons, next = nextEpisode(item, seasons);
    if (!next) return;
    // Source numbering can split a season that TMDB lists as a single season.
    var aired = (!seasons || seasons[item.season] !== undefined) && item.aired;
    // TMDB lists announced episodes too: an episode that has not aired yet is nothing to continue.
    if (aired && next.season !== 0 && (next.season > aired.season || next.season === aired.season && next.episode > aired.episode)) return;
    return advance(item, next, aired && airedSince(item, next));
  }
  function findEntry(cardKey) {
    return displayItem(merged().find(function (item) { return item.card === cardKey; }));
  }
  function list() {
    var result = merged().filter(function (item) {
      var pref = seriesPreference(item);
      return !pref || pref.replay;
    }).map(displayItem).filter(Boolean);
    return result.sort(function (a, b) { return (b.fresh ? 1 : 0) - (a.fresh ? 1 : 0) || b.observed - a.observed; }).slice(0, 20);
  }
  var metadataTimers = {}, metadataDirty = false;
  function enrich(withRead) {
    if (!L.Api.sources || !L.Api.sources.tmdb || !L.Api.sources.tmdb.get) return;
    var key = context(), owner = generation, now = Date.now(), busy = false, dirty = false;
    // Hidden series need a new schedule too. Limit title lookups to visible cards.
    function queueTitles() {
      list().forEach(function (item) {
        if (!item.title && !(resolving[item.card] > Date.now())) enqueueLookup(item);
      });
    }
    queueTitles();
    // A viewing in the other numbering of a split season needs its own schedule, asked once per episode.
    function otherNumbers(item) {
      var known = metadata[item.card] || remembered[item.card], counts = known && known.seasons, episode = item.season + ':' + item.episode;
      if (!counts || resolving[item.card] === Infinity || rechecked[item.card] === episode) return false;
      if (known.split ? !(item.season === 1 && item.episode > counts[1]) : !(item.season > 1 && counts[1] > 0 && !counts[2])) return false;
      rechecked[item.card] = episode;
      return true;
    }
    var schedules = merged().filter(function (item) {
      return !item.deleted && hasEpisode(item) && (watched(item) || (seriesPreference(item) || {}).aired) && (!(resolving[item.card] > now) || otherNumbers(item));
    });
    // Check schedules separately from visible titles. Rotate through large
    // histories before retrying previously queried series.
    schedules.sort(function (a, b) { return (resolving[a.card] || 0) - (resolving[b.card] || 0) || b.observed - a.observed; })
      .slice(0, 20).forEach(enqueueLookup);
    function enqueueLookup(item) {
      resolving[item.card] = Infinity; metadataQueue.push(item);
    }
    function work() {
      if (busy || context() !== key || owner !== generation) return;
      busy = true;
      while (metadataRunning < 4 && metadataQueue.length) {
        (function (item) {
          metadataRunning++;
          var settled = false;
          metadataTimers[item.card] = setTimeout(function () { complete(); }, 10000);
          function complete(data) {
            if (context() !== key || owner !== generation) return;
            if (settled) return;
            settled = true;
            clearTimeout(metadataTimers[item.card]); delete metadataTimers[item.card];
            resolving[item.card] = Date.now() + 60000;
            if (data) {
              var value = {};
              if (data.name || data.title) value.title = plain(data.name || data.title);
              if (data.poster_path) value.poster = data.poster_path;
              if (data.backdrop_path) value.backdrop = data.backdrop_path;
              if (Array.isArray(data.seasons)) {
                value.seasons = {}; value.split = !!data.homelab_dates;
                data.seasons.forEach(function (season) { if (season && Number.isInteger(season.season_number) && Number.isInteger(season.episode_count)) value.seasons[season.season_number] = season.episode_count; });
              }
              var aired = data.last_episode_to_air;
              if (aired && Number.isInteger(aired.season_number) && Number.isInteger(aired.episode_number) && /^\d{4}-\d{2}-\d{2}$/.test(aired.air_date || ''))
                value.aired = {season: aired.season_number, episode: aired.episode_number, date: aired.air_date};
              if (value.title || value.seasons || value.aired) {
                metadata[item.card] = Object.assign({}, remembered[item.card], metadata[item.card], value);
                // Only a known schedule earns a long freshness window.
                // A title-only lookup before completion did not check it.
                if (value.seasons && value.aired && (item.title || value.title)) resolving[item.card] = Date.now() + 6 * 3600000;
                else if (value.title && !item.advance && !watched(item)) resolving[item.card] = 0;
                mergeCache = null;
                dirty = metadataDirty = true;
                // A changed schedule may expose an untitled card while other
                // requests are still queued. Those requests can all fail.
                if (value.seasons || value.aired) queueTitles();
              }
            }
            // The queued item may be a tile already moved on to its next episode.
            var next = data && undated(merged().find(function (entry) { return entry.card === item.card; }) || item);
            if (!next) { metadataRunning--; return work(); }
            // A split season has all its dates; TMDB does not know its numbers.
            var dates = data.homelab_dates;
            var answered = false;
            metadataTimers[item.card] = setTimeout(function () { dated(); }, 10000);
            if (dates) return dated({air_date: dates[next.season + ':' + next.episode]});
            try { L.Api.sources.tmdb.get(item.card.replace('_', '/') + '/season/' + next.season + '/episode/' + next.episode, {}, dated, function () { dated(); }); }
            catch (_) { dated(); }
            // Show the title and poster now. The slot stays taken until the date arrives.
            work();
            function dated(ep) {
              if (answered || context() !== key || owner !== generation) return;
              answered = true;
              clearTimeout(metadataTimers[item.card]); delete metadataTimers[item.card];
              if (ep && /^\d{4}-\d{2}-\d{2}$/.test(ep.air_date || '')) {
                metadata[item.card] = Object.assign({}, metadata[item.card], {nextAired: {season: next.season, episode: next.episode, date: ep.air_date}});
                mergeCache = null; dirty = metadataDirty = true;
              } else if (!ep) resolving[item.card] = Date.now() + 3600000;
              metadataRunning--; work();
            }
          }
          try { L.Api.sources.tmdb.get(item.card.replace('_', '/'), {}, function (data) {
            splitCard(data, merged().find(function (entry) { return entry.card === item.card; }) || item, function (value, failed) {
              // Without the split its season numbers would mislead: keep the known schedule and ask again.
              complete(failed ? Object.assign({}, value, {seasons: null, last_episode_to_air: null}) : value);
            });
          }, function () { complete(); }); }
          catch (_) { complete(); }
        })(metadataQueue.shift());
      }
      busy = false;
      if (dirty) {
        dirty = false;
        publish();
      }
      if (!metadataRunning && metadataDirty && !initial && owner === generation) persist();
    }
    var initial = withRead;
    work();
    initial = false;
  }
