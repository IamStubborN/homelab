  // Device-local display preferences. Keep actual history and the synced resume
  // cursor intact so an accidental correction is reversible without a write.
  var seriesKey = 'homelab_continue_series', seriesOwner, seriesGeneration, seriesPrefs, wakeTimer, seriesRevision = 0;
  function preferences() {
    // merged() or the menu owner guard has already updated the scope.
    if (seriesGeneration === generation && seriesPrefs) return seriesPrefs;
    var owner = cacheOwner(scope);
    seriesGeneration = generation;
    clearTimeout(wakeTimer);
    seriesOwner = owner;
    seriesPrefs = {};
    var saved;
    try { saved = L.Storage.get(seriesKey, []); } catch (_) {}
    if (Array.isArray(saved)) saved.forEach(function (entry) {
      if (entry && entry.owner === owner && /^tv_\d+$/.test(entry.card) && entry.value) seriesPrefs[entry.card] = entry.value;
    });
    scheduleWake();
    return seriesPrefs;
  }
  function scheduleWake() {
    clearTimeout(wakeTimer);
    var now = Date.now(), soon;
    Object.keys(seriesPrefs).forEach(function (id) {
      var end = seriesPrefs[id].until;
      if (end > now && (!soon || end < soon)) soon = end;
    });
    if (soon) wakeTimer = setTimeout(function () { scheduleWake(); publish(); }, Math.min(soon - now, 2147483647));
  }
  function setPreference(id, value) {
    var prefs = preferences();
    seriesRevision++;
    if (value) prefs[id] = value; else delete prefs[id];
    scheduleWake();
    try {
      var records = L.Storage.get(seriesKey, []);
      if (!Array.isArray(records)) records = [];
      records = records.filter(function (row) { return row && (row.owner !== seriesOwner || row.card !== id); });
      if (value && seriesOwner && seriesOwner.indexOf('=') < 0) records.push({owner: seriesOwner, card: id, value: value});
      L.Storage.set(seriesKey, records.slice(-200), true);
    } catch (_) { L.Noty.show('Настройка сохранена только до перезапуска'); }
    publish();
  }
  function seriesPreference(item) {
    if (!item || item.deleted || !hasEpisode(item)) return;
    var pref = preferences()[item.card];
    if (!pref || pref.observed !== item.observed) return;
    if (pref.replay) return pref;
    if (!(pref.until > Date.now())) return;
    // A wait saved before the season was split has the numbers of TMDB: only its term counts.
    var unsplit = item.split && pref.aired && pref.aired.season === 1 && pref.aired.episode > item.seasons[1];
    if (pref.aired && !unsplit && item.aired && item.aired.season > 0 && later(item.aired, pref.aired)) return;
    return pref;
  }
  function replayEntry(item, episode) {
    // The picker refreshes this entry whenever the screen regains focus.
    // Zero defers to native TimeCode, so explicitly request the first tenth
    // of a second and never reuse another episode’s source or timeline.
    return {card: item.card, title: item.title, poster: item.poster, backdrop: item.backdrop, original: item.original, date: item.date,
      revision: item.revision, observed: item.observed, season: episode.season, episode: episode.episode, position: .1, duration: 0, replay: true};
  }
  function recentEpisodes(item) {
    var entries = {}, index = history();
    function add(row, extra, at) {
      if (row.deleted || !(row.position > 1) || extra.card !== item.card || !hasEpisode(extra) || !Number.isFinite(at)) return;
      var key = extra.season + ':' + extra.episode;
      if (!entries[key] || entries[key].at < at) entries[key] = {season: extra.season, episode: extra.episode, at: at, position: row.position};
    }
    index.rows.forEach(function (row) { add(row, index.details.get(row), row.watched_at); });
    add(item, item, item.observed);
    return Object.keys(entries).map(function (key) { return entries[key]; }).sort(function (a,b) { return b.at - a.at; }).slice(0, 30);
  }
  function hiddenSeries() {
    return merged().filter(function (entry) {
      var pref = seriesPreference(entry);
      return pref && !pref.replay;
    });
  }
  function seriesMenu(item, sleep, alive, onApply) {
    var owner = context(), previous = L.Controller.enabled().name;
    function current() { return merged().find(function (entry) { return entry.card === item.card; }); }
    var base = current(), stamp = base && fingerprint(base), revision = seriesRevision, epoch = generation;
    if (!base || base.observed !== item.observed) return;
    function back() { L.Controller.toggle(previous); }
    function valid() { var now = current(); return alive() && context() === owner && generation === epoch && revision === seriesRevision && now && fingerprint(now) === stamp; }
    function apply(value) {
      if (!valid()) return;
      onApply(value);
      setPreference(item.card, Object.assign({observed: base.observed}, value));
      if (value.aired) enrich(false);
    }
    var options = [{title: 'На неделю', days: 7}, {title: 'На 30 дней', days: 30}];
    if (base.season > 0) options.push({title: 'До выхода новой серии', subtitle: 'По расписанию TMDB, максимум 30 дней', next: true});
    if (sleep) options = recentEpisodes(base).map(function (row) {
      return {title: episodeLabel(row.season, row.episode), subtitle: 'Смотрели до ' + L.Utils.secondsToTime(row.position),
        replay: {season: row.season, episode: row.episode}};
    });
    if (!options.length) return L.Noty.show('Нет истории серий');
    L.Select.show({title: sleep ? 'С какой серии начать заново?' : 'Отложить на этом устройстве', items: options,
      onBack: back, onSelect: function (choice) {
        back();
        if (!choice || !valid()) return;
        if (choice.next) {
          var tmdb = L.Api.sources && L.Api.sources.tmdb;
          var settled = false, timer = setTimeout(finish, 10000);
          function finish(data) {
            if (settled) return;
            settled = true; clearTimeout(timer);
            if (!valid()) return;
            var ep = data && data.last_episode_to_air;
            if (!ep || !Number.isInteger(ep.season_number) || !(ep.season_number > 0) || !Number.isInteger(ep.episode_number) || !(ep.episode_number > 0))
              return L.Noty.show('Расписание недоступно. Выберите срок вручную');
            apply({until: Date.now() + 30 * DAY, aired: {season: ep.season_number, episode: ep.episode_number}});
          }
          try { tmdb.get(item.card.replace('_','/'), {}, function (data) { splitCard(data, base, function (value, failed) { finish(failed ? null : value); }); }, function () { finish(); }); } catch (_) { finish(); }
          return;
        }
        if (!sleep) return apply({until: Date.now() + choice.days * DAY});
        L.Select.show({title: 'Вернуться к ' + choice.title + '?', onBack: back, items: [
          {title: 'Отмена'}, {title: 'Начать серию сначала', subtitle: 'История сохранится. Отменить можно в меню карточки', confirm: true}
        ], onSelect: function (answer) {
          back();
          if (answer && answer.confirm) apply({replay: choice.replay});
        }});
      }});
  }
  function recoverSeries(id) {
    var base = merged().find(function (entry) { return entry.card === id && candidate(entry) && hasEpisode(entry); });
    if (!base) return L.Noty.show('Нет истории серий');
    var active = L.Activity && L.Activity.active && L.Activity.active();
    seriesMenu(base, true, function () { return !active || L.Activity.active() === active; }, function () {
      L.Noty.show('Серия возвращена в «Продолжить просмотр»');
    });
  }
