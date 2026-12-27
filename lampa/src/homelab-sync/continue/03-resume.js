  // ── Opening a card: the captured source, the picker or the torrent files ──
  function card(item) {
    var tv = item.card.indexOf('tv_') === 0, result = {id: +item.card.split('_')[1], source: 'tmdb', poster_path: item.poster, backdrop_path: item.backdrop};
    result.title = plain(item.title || (tv ? 'Сериал #' : 'Фильм #') + result.id);
    if (tv) result.name = result.title;
    result.original_title = String(item.original || result[tv ? 'name' : 'title']);
    if (item.date) result[tv ? 'first_air_date' : 'release_date'] = item.date;
    if (tv) { result.original_name = result.original_title; result.number_of_seasons = Math.max(1, item.season || 0); }
    return result;
  }
  // @include shared/card-metadata.js
  function fullCard(item, data) { return withMetadata(card(item), data); }
  // Resumed torrents play in the embedded player, except on Android when Lampa's torrent player
  // is an external app (Vimu for HDR).
  function torrentPlayer() {
    var android = L.Platform && typeof L.Platform.is === 'function' && L.Platform.is('android');
    return android && L.Storage.field('player_torrent') === 'android' ? undefined : 'inner';
  }
  function releasePlaylist(item, data, value) {
    var files = (data.file_stats || []).filter(function (file) { return file && Number.isInteger(file.id) && file.id > 0 && typeof file.path === 'string'; });
    var videos = files.filter(function (file) { return /\.(asf|wmv|divx|avi|mp4|m4v|mov|3gp|3g2|mkv|trp|tp|mts|mpg|mpeg|dat|vob|rm|rmvb|m2ts|ts|webm)$/i.test(file.path); }).map(function (file) { return Object.assign({}, file); });
    videos.sort(function (a, b) {
      function key(path) { return path.replace(/\d+/g, function (n) { return n.length > 12 ? n : ('000000000000' + n).slice(-12); }); }
      return key(a.path).localeCompare(key(b.path));
    });
    L.Torserver.clearFileName(videos);
    return videos.filter(function (file) {
      if (file.id === item.index) return true;
      var parts = file.path.split('/'), name = parts.pop();
      return !parts.some(function (folder) { return /^(samples?|trailers?|трейлеры?|пробник)$/i.test(folder); })
        && !/(?:^|[. _-])(sample|trailer|трейлер|пробник)\.[^.]+$/i.test(name);
    }).map(function (file) {
      var selected = !item.advance && file.id === item.index;
      var info = L.Torserver.parse({movie: value, files: videos, filename: file.path_human, path: file.path, is_file: /\.(vob|m2ts)$/i.test(file.path)});
      var season = selected ? item.season : info.season, episode = selected ? item.episode : info.episode;
      var road = L.Timeline.view(selected ? item.timeline : info.hash,
        selected || info.by_title && (!info.serial || info.episode) ? L.Timeline.link(value, season, episode) : null);
      var stem = file.path.split('/').pop().replace(/\.[^.]+$/, ''), subtitleIndex = 0;
      var subtitles = files.filter(function (other) {
        return /\.(vtt|lrc|smi|ssa|ass|sub|srt|sbv|json)$/i.test(other.path) && other.path.split('/').pop().indexOf(stem) >= 0;
      }).map(function (other) {
        return {label: plain(other.path.split('/').slice(1, -1).join(' - ')), index: subtitleIndex++, url: L.Torserver.stream(other.path, item.torrent, other.id).replace('&preload', '&play')};
      });
      var work = {id: file.id, path: file.path, card: value, season: season, episode: episode,
        title: (episode > 0 ? episodeLabel(season, episode) + ' · ' : '') + plain(file.path_human), first_title: plain(item.title),
        torrent_hash: item.torrent, homelab_file_index: file.id, timeline: road,
        url: L.Torserver.stream(file.path, item.torrent, file.id), subtitles: subtitles.length ? subtitles : false, launch_player: torrentPlayer()};
      if (selected) {
        road.percent = 0; road.time = 0;
        work.homelab_resume_at = item.position; work.homelab_track_preferences = item.tracks || {};
        if (item.duration > 0) work.homelab_resume_from_duration = item.duration;
      }
      return work;
    });
  }
  // options.choose opens the source picker for the exact episode and position
  // instead of the captured source.
  function resume(item, options) {
    if (item.replay) options = {choose: true};
    var owner = L.Activity && typeof L.Activity.active === 'function' ? L.Activity.active() : null, busy = resumeIntent;
    // OK pressed again on the tile that is already opening.
    if (busy && !busy.launched && busy.owner === owner && busy.key === launchKey(item) && !(options && options.choose)) return;
    cancelResume();
    var key = context(), selected = sourceCursor(item.card, item.revision);
    if (L.Player.opened()) return L.Noty.show('Сначала закройте текущий просмотр');
    function owned(intent) {
      var valid = resumeIntent === intent && context() === key && !L.Player.opened() && (!L.Activity || typeof L.Activity.active !== 'function' || L.Activity.active() === owner);
      if (!valid && resumeIntent === intent) cancelResume();
      return valid;
    }
    function metadataFor(intent, done) {
      if (!L.Api.sources || !L.Api.sources.tmdb || typeof L.Api.sources.tmdb.get !== 'function') return done(null);
      L.Api.sources.tmdb.get(item.card.replace('_', '/') + '?append_to_response=external_ids,keywords', {}, function (movie) { done(fullCard(item, movie)); }, function () { done(null); });
    }
    // Without a usable captured source, offer the picker with the exact
    // episode and position instead of a bare card.
    function chooseSource(notice) {
      var intent = intentNew(item, owner), settled = false;
      function open(value) {
        if (settled || !owned(intent)) return;
        settled = true; cancelResume();
        if (notice) L.Noty.show(notice);
        var movie = value || card(item), picker = window.HomelabSources;
        delete movie.params;
        if (picker && typeof picker.resume === 'function' && picker.resume(item, movie, selected)) return;
        L.Router.call('full', movie);
      }
      intent.timer = setTimeout(function () { open(null); }, 5000);
      metadataFor(intent, open);
    }
    function onlineFailed(reason) {
      L.Noty.show(reason === 'changed' ? 'Сохранённая озвучка не найдена. Выберите вариант в списке' :
        reason === 'ambiguous' ? 'Подходит несколько вариантов. Выберите нужный в списке' :
        reason === 'missing' ? 'Сохранённая серия не найдена. Выберите сезон и серию в списке' : 'Источник не ответил. Выберите вариант в списке');
    }
    // The full picker owns its metadata request so Back works immediately.
    if (options && options.choose) {
      var picker = window.HomelabSources, base = card(item);
      if (picker && typeof picker.browse === 'function' && picker.browse(item, base, selected)) return;
      return L.Router.call('full', base);
    }
    // Lampa splits this season, the source watched so far may not: its next episode keeps counting.
    var unsplit = item.split && item.advance && item.advance.season !== item.season ? {season: item.advance.season, episode: item.advance.episode + 1} : null;
    var wanted = unsplit && item.heard ? Object.assign({}, item, unsplit, {online: item.heard}) : item;
    if (item.kind === 'online' && wanted.online) {
      var onlineIntent = intentNew(item, owner), settled = false;
      onlineIntent.card = item.card; onlineIntent.cursor = selected;
      var unavailable = function (value) {
        if (!owned(onlineIntent)) return;
        cancelResume();
        var movie = value || card(item), picker = window.HomelabSources;
        if (picker && typeof picker.resume === 'function' && picker.resume(item, movie, selected)) return;
        L.Router.call('full', movie);
      };
      var launchOnline = function (value) {
        if (settled || !owned(onlineIntent)) return;
        settled = true; clearTimeout(onlineIntent.timer); onlineIntent.launched = true; ready();
        var adapter = window.HomelabOnlineResume, launched = false;
        // Once the native component is shown the user stays there: a failure
        // only explains what to choose instead of navigating away.
        try { launched = adapter && adapter.resume(wanted, value || card(item), function (reason) {
          if (resumeIntent === onlineIntent) cancelResume();
          // This source ends here (another season numbering, a late episode): others may have the next one.
          var picker = window.HomelabSources;
          if ((reason === 'missing' || wanted !== item) && item.advance && picker && typeof picker.resume === 'function' && picker.resume(item, value || card(item), selected)) return;
          onlineFailed(reason);
        }, {cursor: selected}); } catch (_) {}
        if (L.Activity && typeof L.Activity.active === 'function') owner = L.Activity.active();
        if (!launched) unavailable(value);
      };
      if (!window.HomelabOnlineResume) { unavailable(); return; }
      onlineIntent.timer = setTimeout(function () { launchOnline(null); }, 5000);
      L.Api.sources.tmdb.get(item.card.replace('_', '/') + '?append_to_response=external_ids,keywords', {}, function (movie) { launchOnline(fullCard(item, movie)); }, function () { launchOnline(null); });
      return;
    }
    if (!item.torrent) return chooseSource(item.advance ? '' : 'Выберите источник для продолжения');
    var intent = intentNew(item, owner);
    intent.timer = setTimeout(fail, 8000);
    function fail() { if (!owned(intent)) return; cancelResume(); chooseSource('Раздача недоступна. Выберите источник для продолжения'); }
    var asked = 0, found = false;
    // The first answer about a sleeping torrent has no files yet and Lampa drops it silently:
    // ask again soon, then every 2 s, its request timeout (each request aborts the previous one).
    (function ask() {
      if (found || !owned(intent)) return;
      var turn = ++asked;
      L.Torserver.files(item.torrent, opened, function () { if (turn === asked && !found) fail(); });
      setTimeout(ask, turn === 1 ? 1000 : 2000);
    })();
    function opened(data) {
      if (found || !owned(intent)) return;
      found = true;
      var file = (data.file_stats || []).find(function (entry) { return entry.id === item.index && typeof entry.path === 'string'; });
      if (!file) return fail();
      function launch(value) {
        if (!owned(intent)) return;
        cancelResume();
        if (L.Player.opened()) return L.Noty.show('Сначала закройте текущий просмотр');
        var playlist = [];
        try { if (value) playlist = releasePlaylist(item, data, value); } catch (_) {}
        if (item.advance) {
          var find = function (ep) { return playlist.find(function (entry) { return entry.episode === ep.episode && (!Number.isInteger(entry.season) || entry.season === ep.season); }); };
          // Files without a season number count from the start, so their E1 is not the next part.
          var next = unsplit && find(unsplit) || find(item);
          if (!next) return chooseSource('Следующая серия не найдена в раздаче. Выберите источник');
          return offer(playlist, next);
        }
        var work = playlist.find(function (entry) { return entry.id === item.index; });
        if (!work) {
          value = card(item);
          var road = L.Timeline.view(item.timeline, L.Timeline.link(value, item.season, item.episode));
          road.percent = 0; road.time = 0;
          work = {card: value, season: item.season, episode: item.episode, title: plain(file.path.split('/').pop()),
            torrent_hash: item.torrent, homelab_file_index: item.index, timeline: road,
            url: L.Torserver.stream(file.path, item.torrent, item.index), homelab_resume_at: item.position, homelab_resume_from_duration: item.duration > 0 ? item.duration : undefined,
            homelab_track_preferences: item.tracks || {}, launch_player: torrentPlayer()};
          playlist = [work];
          L.Noty.show('Не удалось восстановить список серий. Доступна выбранная серия');
        }
        offer(playlist, work);
      }
      // The saved file (or the next episode) is what the user means: play it,
      // with the release's other files as the player playlist.
      function offer(playlist, chosen) {
        playlist.forEach(function (work) { rememberStart(work, selected); });
        L.Player.play(chosen); L.Player.playlist(playlist);
      }
      var stored = data.data;
      try { if (typeof stored === 'string') stored = JSON.parse(stored); } catch (_) { stored = null; }
      var value = fullCard(item, stored && stored.movie);
      if (value) return launch(value);
      clearTimeout(intent.timer);
      intent.timer = setTimeout(function () { launch(null); }, 2000);
      metadataFor(intent, launch);
    }
  }
