  // ── The «Все источники» screen ──
  // Where a title stands. The home row (list) is capped and drops snoozed series, so ask for this card.
  // A caught-up series has no next episode to continue: its newest watched one is the place to open.
  function viewing(movie) {
    var api = window.homelabContinue, card = (movie.name ? 'tv_' : 'movie_') + movie.id, item = null, best = null;
    try {
      if (api) item = typeof api.find === 'function' ? api.find(card) : api.list().find(function (entry) { return entry && entry.card === card; });
      if (item || !movie.name || typeof sync.rows !== 'function') return item || null;
      sync.rows().forEach(function (row) {
        var x = sync.extra(row);
        if (row.deleted || x.card !== card || !Number.isInteger(x.season) || x.season < 0 || !(x.episode > 0)) return;
        if (!best || (row.watched_at || 0) > best.observed) best = {card: card, season: x.season, episode: x.episode, observed: row.watched_at || 0, position: 0, duration: 0};
      });
      // Synced rows carry no voice. A finished record keeps it, without a position to seek to.
      var last = best && typeof api.last === 'function' ? api.last(card) : null;
      if (last && last.online && last.season === best.season && last.episode === best.episode) { best.kind = last.kind; best.online = last.online; }
    } catch (_) {}
    return best;
  }
  // The opening episode: an explicit one, else the last watched season and episode, else S1E1.
  function initialSelection(object, movie) {
    var saved = viewing(movie);
    var season = Number.isInteger(object.season) && object.season >= 0 ? object.season : saved && Number.isInteger(saved.season) && saved.season >= 0 ? saved.season : 1;
    return {season: season, episode: saved && saved.season === season && saved.episode || 1};
  }
  // TMDB image paths go into CSS url(): anything but a plain path is dropped.
  function imagePath(path) { return typeof path === 'string' && /^\/[A-Za-z0-9_.\-\/]{1,200}$/.test(path) ? path : ''; }
  // @include shared/card-metadata.js
  // @include shared/episode-label.js
  // @include shared/season-split.js
  // Only short-lived season metadata, never the activity, viewing or provider data.
  var seasonCache = [];
  function Common(object) {
    var self = this, movie = movieCard(object.movie), tv = !!movie.name;
    var recovery = object.homelab_recovery, pref = preferences();
    if (recovery && recovery.scope !== sync.scope()) recovery = null;
    var start = object.homelab_start;
    if (start && start.scope !== sync.scope()) start = null;
    var browsing = object.homelab_browse === sync.scope() && object.homelab_browse !== undefined;
    var preparation = null, linked = false;
    var origin = recovery || start;
    var selection = origin ? {season: origin.season, episode: origin.episode} : initialSelection(object, movie);
    var root = $('<div class="homelab-common layer--wheight"></div>'), art = $('<div class="homelab-common-art"></div>'), head = $('<div class="homelab-common-head"></div>');
    var status = $('<div class="homelab-common-status" aria-live="polite"></div>'), statusText = $('<div class="homelab-common-status-text"></div>'), bar = $('<div class="homelab-common-bar"></div>'), barFill = $('<div class="homelab-common-bar-fill"></div>');
    var main = $('<div class="homelab-common-main"></div>'), body = $('<div class="homelab-common-list"></div>'), scroll = new L.Scroll({over: true}), hint = $('<div class="homelab-common-hint hide"></div>');
    var detail = $('<div class="homelab-common-detail hide"></div>'), picking = null, PICK = 'homelab_common_pick';
    var search, last = null, kind = recovery ? 'online' : 'all', q = recovery ? 0 : pref.quality, subsOnly = !recovery && pref.subs, tiles = {}, models = {}, shown = 20, visibleItems = [], order = [], locked = false, restoringFocus = false, more = null, torrentsOpen = null, toggled = false, rerank = null, fresh = 0, freshKeys = {}, sequence = '', sequenceKeys = [], reorderAt = 0, dead = false, started = false, refresh, uiIntent = 0, currentScope = sync.scope();
    // Grouped by voice, recovery too: its providers mostly carry the same voice, so one card leads to all of them.
    // Focus follows the recommendation until the first user action.
    var byRelease = false, grouped = true, untouched = true, placeholder = null, placeholderState = '', retry = null;
    // A single backdrop behind the title, playback action and scrolling voice list.
    var title = $('<div class="homelab-common-heading"></div>');
    var facts = $('<div class="homelab-common-facts"></div>'), part = $('<span class="homelab-common-part"></span>');
    var strip = $('<div class="homelab-common-eps hide"></div>'), stripPage = 0;
    status.append($('<div class="homelab-common-spinner"></div>')).append(statusText).append(bar.append(barFill));
    function renderTitle() {
      title.text(movie.title || movie.name || 'Все источники');
      title.toggleClass('is-long', title.text().length > 18);
      facts.empty();
      if (tv) facts.append(part);
      var year = String(movie.release_date || movie.first_air_date || '').slice(0, 4), rating = Number(movie.vote_average);
      var genres = movie.genres.map(function (genre) { return genre && typeof genre.name === 'string' ? genre.name.toLowerCase() : ''; }).filter(Boolean).slice(0, 2).join(' · ');
      [/^\d{4}$/.test(year) ? year : '', rating > 0 ? '★ ' + rating.toFixed(1) : '', genres].forEach(function (fact) { if (fact) facts.append($('<div class="homelab-common-year"></div>').text(fact)); });
      var backdrop = imagePath(movie.backdrop_path);
      if (backdrop && L.Api && L.Api.img) art.css('background-image', 'url("' + L.Api.img(backdrop, 'w1280') + '")');
    }
    head.append(title).append(facts);
    renderTitle();
    var filters = $('<div class="homelab-common-filters"></div>');
    filters.append($('<div class="homelab-common-path"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M2 8l10-5 10 5-10 5zM2 13l10 5 10-5M2 17l10 5 10-5"/></svg><span>Смотреть</span>Все источники</div>'));
    var episodes = tv && !recovery ? button('', 'homelab-common-filter', function () {
      if (strip.hasClass('is-expanded')) return collapseStrip();
      strip.addClass('is-expanded');
      stripPage = selection.episode; drawStrip();
      last = strip[0].querySelectorAll('.is-current')[0] || episodes[0];
      focus(false);
    }) : null;
    var episodeText = $('<span></span>');
    if (episodes) filters.append(episodes.append(episodeText));
    var otherButton = button('', 'homelab-common-filter homelab-common-other-voices hide', otherVoices); filters.append(otherButton);
    // Torrent-only lists have no disclosure to opt in to a check.
    var batchRequested = false;
    var checkButton = button('Проверить раздачи', 'homelab-common-filter homelab-common-check-releases hide', function () {
      batchRequested = !batchRequested; locked = true; last = this; draw();
    });
    filters.append(checkButton);
    var summary = button('', 'homelab-common-summary', function () { openSettings(); }), summaryText = $('<span class="homelab-common-summary-text"></span>');
    summary.append($('<span class="homelab-common-summary-icon"></span>')).append(summaryText).append($('<span class="homelab-common-summary-go"></span>').text('›'));
    filters.append(summary); root.append(art).append(filters).append(strip).append(head);
    // The hero: the top recommendation; the list continues under it.
    var recommendation = '', hoveredKey = '', torrentsFirst = false, onlineDeadline = 0, readyAt = 0, recommendationTimer;
    var waiting = $('<div class="homelab-common-wait hide" role="status"></div>').text('Подбираем источник…');
    root.append(waiting);
    var heroBox = $('<div class="homelab-common-herobox hide"></div>'); root.append(heroBox);
    // A finger scroll started between rows fixes the order like a touch on a row.
    scroll.render().on('touchmove', function () { locked = true; });
    body.appendTo(scroll.body()); main.append(scroll.render()); root.append(main).append($('<div class="homelab-common-footer"></div>').append(hint).append(status)).append(detail);
    var recoveryLabel = recovery ? $('<div class="homelab-common-recovery"></div>') : null;
    // Recovery banner: the kept voice and the one caveat; the hero says what resumes where.
    function recoveryText() {
      if (!recoveryLabel) return;
      recoveryLabel.empty().append($('<span class="homelab-common-recovery-voice' + (recovery.voice ? '' : ' is-none') + '"></span>').text(recovery.voice ? 'Озвучка: ' + voiceLabel(recovery.voice) : 'Выберите озвучку'));
      if (!recovery.next) recoveryLabel.append($('<span class="homelab-common-recovery-note"></span>').text('тайминги версий могут отличаться'));
    }
    if (recoveryLabel) { head.after(recoveryLabel); recoveryText(); }
    function active() { return !dead && L.Activity.active() === object; }
    // The list owns focus only while both panels are closed.
    function ownList() { return L.Controller.own(self) && !settingsOpen && !picking; }
    // With nothing focused yet: the top of the list, else the parameters (never the episode strip by accident).
    function focus(background) { restoringFocus = !!background; L.Controller.collectionSet(root, false, true); L.Controller.collectionFocus(last && root[0].contains(last) ? last : listNodes()[0] || summary[0], root, true); restoringFocus = false; }
    function touch() { untouched = false; hoveredKey = ''; }
    function button(text, cls, fn) {
      return $('<div class="selector ' + cls + '"></div>').text(text).on('hover:focus', function () {
        last = this;
        if (!strip[0].contains(this)) strip.removeClass('is-expanded');
        showHints(null, this === summary[0] ? 'Параметры' : 'Выбрать');
        if (!restoringFocus && body[0].contains(this)) scroll.update(this, true);
      }).on('hover:hover hover:touch', touch).on('hover:enter', function () { touch(); fn.apply(this, arguments); });
    }
    function choose(titleText, values, onSelect) {
      values = values.map(function (value) {
        var item = Object.assign({}, value), html = $('<div class="selectbox-item selector"></div>');
        html.append($('<div class="selectbox-item__title"></div>').text(item.title || ''));
        html.append($('<div class="selectbox-item__subtitle"></div>').text(item.subtitle || ''));
        item.html = html; return item;
      });
      // Native Select hides itself before onSelect. Restore the list first:
      // a later toggle to content would close Torrent.start's loading modal.
      var intent = uiIntent;
      function restore() {
        if (!active() || intent !== uiIntent || sync.scope() !== currentScope) return false;
        L.Controller.toggle('content'); return true;
      }
      L.Select.show({title: titleText, items: values, onSelect: function (value) { if (restore()) onSelect(value); }, onBack: restore});
    }
    function resetList() {
      Object.keys(tiles).forEach(function (key) { tiles[key].remove(); }); tiles = {}; models = {};
      recommendation = ''; readyAt = 0; hoveredKey = ''; torrentsFirst = false; locked = false; order = []; shown = 20; last = null; fresh = 0; freshKeys = {}; sequence = ''; sequenceKeys = []; scroll.reset();
    }
    // OK expands the torrent group below online voices. Torrent-only results remain visible.
    function section(count, open) {
      var tile = tiles['section:torrents'];
      if (!tile) tile = tiles['section:torrents'] = button('', 'homelab-common-section', function () {
        last = this; torrentsOpen = !sectionOpen; toggled = true; batchRequested = torrentsOpen && autoVoices();
        locked = true; draw();
      });
      if (!tile.hasClass('is-torrent')) {
        tile.addClass('is-torrent').append(rowIcon()).append($('<span class="homelab-common-voice"></span>').text('Торренты'))
          .append($('<span class="homelab-common-count"></span>')).append($('<span class="homelab-common-disclosure"></span>'));
      }
      tile.find('.homelab-common-count').text(plural(count, ['раздача', 'раздачи', 'раздач']));
      tile.find('.homelab-common-disclosure').text(open ? '⌃' : '›');
      tile.attr('aria-expanded', String(open));
      return tile;
    }
    // Keep the display choice inside the torrent list. Each segment has its
    // own click target, while vertical navigation treats the pair as one row.
    function torrentDisplay(count, standalone) {
      var key = 'section:display', row = tiles[key];
      if (!row) {
        row = tiles[key] = $('<div class="homelab-common-display"></div>');
        row.append($('<span class="homelab-common-display-title"></span>'));
        var tabs = $('<div class="homelab-common-view" role="group" aria-label="Группировка торрентов"></div>');
        ['По озвучкам', 'По раздачам'].forEach(function (label, i) {
          var tab = button(label, 'homelab-common-tab', function () {
            last = this;
            if (byRelease === !!i) return;
            byRelease = !!i; draw();
          }).attr('role', 'button');
          tab[0].homelabMode = i;
          tabs.append(tab);
        });
        row.append(tabs);
      }
      row.find('.homelab-common-display-title').text(standalone ? 'Торренты · ' + plural(count, ['раздача', 'раздачи', 'раздач']) : 'Группировка');
      Array.prototype.forEach.call(row[0].querySelectorAll('.homelab-common-tab'), function (tab) {
        var selected = tab.homelabMode === Number(byRelease);
        $(tab).toggleClass('selected', selected).attr('aria-pressed', String(selected));
      });
    }
    function modeTab(node) { return node && typeof node.homelabMode === 'number'; }
    var sectionOpen = false, voicesOpen = null;
    // Recovery keeps the voice: its sources are the list, other voices fold below.
    function voicesSection(count, open) {
      var tile = tiles['section:voices'];
      if (!tile) tile = tiles['section:voices'] = button('', 'homelab-common-section', function () { voicesOpen = !voicesShown; locked = true; draw(); });
      tile.text((open ? '▾ Другие озвучки · ' : '▸ Другие озвучки · ') + count + (open ? '' : ' — показать'));
      return tile;
    }
    var voicesShown = false;
    // Voices whose quality nobody checked fold below the checked ones.
    var checkedKeys = {}, uncheckedOpen = true, uncheckedShown = true;
    function uncheckedSection(count, open) {
      var tile = tiles['section:unchecked'];
      if (!tile) tile = tiles['section:unchecked'] = button('', 'homelab-common-section', function () { uncheckedOpen = !uncheckedShown; locked = true; draw(); });
      tile.text((open ? '▾ Ещё ' : '▸ Ещё ') + plural(count, ['озвучка', 'озвучки', 'озвучек']) + ' · качество не проверено');
      return tile;
    }
    var unknownOpen = null, unknownShown = false;
    function unknownSection(count) {
      var tile = tiles['section:unknown'];
      if (!tile) tile = tiles['section:unknown'] = button('', 'homelab-common-section homelab-common-unknown', function () {
        last = this; unknownOpen = !unknownShown; locked = true; draw();
      });
      tile.text((unknownShown ? '▾ ' : '▸ ') + 'Другие источники (' + count + ')').attr('aria-expanded', String(unknownShown));
    }
    function sourceMode() { return grouped && !!(recovery && recovery.voice); }
    // The voice this title is being watched in (Continue): its card leads, from the source that played it.
    function watchedVoice() {
      var item = recovery ? null : viewing(movie);
      var voice = item && item.kind === 'online' && item.online && sourceVoice(item.online, movie);
      var canon = voice ? canonVoice(voice) : null;
      return canon && canon.key ? {key: 'voice:' + canon.key, provider: item.online.provider, cursor: progressCursor(item.card, item.revision), label: canon.label, season: item.season || 0, episode: item.episode || 0, position: Number(item.position) || 0, duration: Number(item.duration) || 0} : null;
    }
    var mine = watchedVoice();
    function otherVoices() {
      if (!recovery || !active() || sync.scope() !== currentScope) return;
      recovery.voice = ''; recoveryText(); locked = false; order = []; shown = 20; last = null; scroll.reset(); updateSummary(); draw();
      if (ownList()) focus(true);
    }
    function matchLabel(tile, row) {
      tile.find('.homelab-common-match').toggleClass('hide', !recovery || !recovery.voice || voiceMatch(recovery.voice, row.identityVoice) !== 1);
    }
    function seasonTitle(value) { return value === 0 ? 'Спецвыпуски' : 'Сезон ' + value; }
    // Keep an explicit label for settings even when a season or quality is selected.
    function updateSummary() {
      var parts = [];
      if (tv) part.text(episodeLabel(selection.season, selection.episode));
      if (episodes) episodeText.text(part.text() + '  ▾');
      if (!recovery && kind !== 'all') parts.push(kind === 'torrent' ? 'Торренты' : 'Онлайн');
      if (q) parts.push(qualityLabel(q));
      if (subsOnly) parts.push('Субтитры');
      if (!grouped) parts.push('все источники');
      summaryText.text(['Параметры'].concat(parts).join(' · '));
    }
    // Keep episode positions stable until the user actually changes pages.
    function seasonEntry(season) { return Array.isArray(movie.seasons) ? movie.seasons.find(function (entry) { return entry && entry.season_number === season; }) : null; }
    var seasonJob = null, seasonRetry = null, seasonMenuReady = null, seasonAttempts = 0;
    function knownCount() {
      var entry = seasonEntry(selection.season);
      return entry && Number.isInteger(entry.episode_count) && entry.episode_count >= selection.episode ? Math.min(entry.episode_count, 999) : 0;
    }
    function cacheSeasons() {
      if (!tv || recovery) return;
      var now = Date.now();
      seasonCache = seasonCache.filter(function (item) { return item.scope === currentScope && item.until > now; });
      var cached = seasonCache.find(function (item) { return item.id === movie.id; });
      if (!knownCount()) {
        if (cached && !(movie.seasons && movie.seasons.length)) movie.seasons = cached.seasons;
        return;
      }
      var seasons = movie.seasons.filter(validSeason).map(function (entry) {
        return {season_number: entry.season_number, episode_count: entry.episode_count, name: entry.name};
      });
      if (cached) seasonCache.splice(seasonCache.indexOf(cached), 1);
      seasonCache.push({id: movie.id, scope: currentScope, until: now + 900000, seasons: seasons});
      if (seasonCache.length > 32) seasonCache.shift();
    }
    function validSeason(entry) {
      return entry && Number.isInteger(entry.season_number) && entry.season_number >= 0 && entry.season_number <= 9999;
    }
    // The card brings the seasons of TMDB: one of them may be several for Lampa and the sources.
    function checkSplit() {
      if (!tv || recovery || seasonJob || !Array.isArray(movie.seasons)) return;
      splitCard(movie, selection, function (data) {
        if (data === movie || dead || sync.scope() !== currentScope) return;
        movie.seasons = data.seasons; movie.number_of_seasons = data.number_of_seasons;
        cacheSeasons(); drawStrip();
        if (settingsOpen) { renderSettings(); focusSetting(); }
      });
    }
    function stopSeasons() {
      if (seasonJob) clearTimeout(seasonJob.timer);
      clearTimeout(seasonRetry);
      seasonRetry = seasonJob = seasonMenuReady = null;
    }
    function askSeasons(menu, force) {
      if (!tv || recovery || !active() || sync.scope() !== currentScope) return;
      if (menu) seasonMenuReady = menu;
      if (seasonJob || !menu && !force && (knownCount() || seasonAttempts >= 2)) return;
      clearTimeout(seasonRetry);
      var job = seasonJob = {};
      seasonAttempts++;
      function finish(data) {
        if (seasonJob !== job || !active() || sync.scope() !== currentScope) return;
        clearTimeout(job.timer); seasonJob = null;
        var seasons = data && +data.id === movie.id && Array.isArray(data.seasons) && data.seasons.filter(validSeason);
        if (seasons && seasons.length) {
          var previous = movie.seasons, hadCount = knownCount();
          movie.seasons = seasons;
          if (hadCount && !knownCount()) movie.seasons = previous;
          cacheSeasons();
          drawStrip();
          if (settingsOpen) { renderSettings(); focusSetting(); }
        }
        var ready = seasonMenuReady;
        seasonMenuReady = null;
        if (!knownCount() && seasonAttempts < 2) seasonRetry = setTimeout(askSeasons, 1500);
        if (ready) ready(movie);
      }
      job.timer = setTimeout(finish, 5000);
      var tmdb = L.Api.sources && L.Api.sources.tmdb;
      if (tmdb && typeof tmdb.get === 'function') tmdb.get('tv/' + movie.id, {}, function (data) { splitCard(data, selection, finish); }, function () { finish(); });
      else finish();
    }
    var narrowStrip = tv && !recovery && window.matchMedia && window.matchMedia('(max-width:600px)');
    function resizeStrip() {
      if (dead || !strip.hasClass('is-expanded')) return;
      if (last && last.homelabEpisode > 0) stripPage = last.homelabEpisode;
      drawStrip();
    }
    if (narrowStrip && narrowStrip.addListener) narrowStrip.addListener(resizeStrip);
    // Positive numbers identify episodes, negative numbers identify the season and page controls.
    function drawStrip(keep) {
      if (!tv || recovery) return;
      var count = knownCount(), limit = count || selection.episode;
      var size = (narrowStrip ? narrowStrip.matches : window.innerWidth <= 600) ? 10 : 20;
      var center = Math.min(stripPage || selection.episode, limit);
      var from = count ? Math.floor((center - 1) / size) * size + 1 : selection.episode, to = Math.min(limit, from + size - 1);
      var focused = keep || (last && strip[0].contains(last) ? last.homelabEpisode : 0), target = null;
      var top = $('<div class="homelab-common-eps-top"></div>'), grid = $('<div class="homelab-common-eps-grid"></div>');
      var seasonButton = button(seasonTitle(selection.season), 'homelab-common-season', function () { seasonMenu(); });
      seasonButton[0].homelabEpisode = -1;
      top.append(seasonButton);
      var counter = episodeLabel(selection.season, selection.episode) + (count ? ' из ' + count : ' · Количество серий уточняется');
      top.append($('<span class="homelab-common-eps-total"></span>').text(counter));
      if (count && from > 1) top.append(stripArrow('‹', from - 1, 'Предыдущие серии'));
      if (to < limit) top.append(stripArrow('›', to + 1, 'Следующие серии'));
      for (var ep = from; ep <= to; ep++) grid.append(episodeTile(ep, limit));
      strip.empty().removeClass('hide').append(top).append(grid);
      refreshEpisodeProgress();
      Array.prototype.forEach.call(strip[0].querySelectorAll('.selector'), function (node) { if (focused && node.homelabEpisode === focused) target = node; });
      if (focused && ownList()) {
        last = target || grid[0].querySelectorAll('.is-current')[0] || grid[0].querySelectorAll('.selector')[0] || seasonButton[0];
        focus(true);
      }
    }
    function collapseStrip() {
      seasonMenuReady = null;
      strip.removeClass('is-expanded');
      last = episodes[0]; focus(false);
    }
    function showEpisode(ep) {
      if (!active() || !strip.hasClass('is-expanded')) return;
      var tiles = strip[0].querySelectorAll('.homelab-common-ep');
      for (var i = 0; i < tiles.length; i++) {
        if (tiles[i].homelabEpisode === ep) return L.Controller.collectionFocus(tiles[i], root, true);
      }
      stripPage = ep;
      drawStrip(ep);
    }
    function stripArrow(text, ep, label) {
      var arrow = button(text, 'homelab-common-eps-arrow', function () { showEpisode(ep); }).attr('aria-label', label);
      arrow[0].homelabEpisode = text === '‹' ? -2 : -3;
      return arrow;
    }
    function seasonProgress() {
      var api = window.homelabContinue;
      if (api && typeof api.episodeProgress === 'function') return api.episodeProgress('tv_' + movie.id, selection.season);
      // Older sync bundles only know one viewing. Never infer earlier episodes.
      var seen = viewing(movie), episode = seen && (seen.advance || seen), result = {};
      if (episode && episode.season === selection.season && episode.episode > 0) {
        result[episode.episode] = seen.advance ? 100 : seen.duration > 0 ? 100 * seen.position / seen.duration : 0;
      }
      return result;
    }
    function refreshEpisodeProgress() {
      if (!tv || recovery) return;
      var progress = seasonProgress();
      Array.prototype.forEach.call(strip[0].querySelectorAll('.homelab-common-ep'), function (node) {
        var percent = progress[node.homelabEpisode] || 0;
        if (node.homelabPercent === percent) return;
        node.homelabPercent = percent;
        var tile = $(node), bar = node.querySelectorAll('.homelab-common-ep-bar')[0];
        tile.toggleClass('is-watched', percent >= 90);
        if (percent > 0 && percent < 90) {
          var fill = bar ? $(bar) : $('<span class="homelab-common-ep-bar"></span>').appendTo(tile);
          fill.css('width', Math.max(1, Math.round(percent)) + '%');
        } else if (bar) $(bar).remove();
      });
    }
    function episodeTile(ep, limit) {
      var cls = 'homelab-common-ep' + (ep === selection.episode ? ' is-current' : '');
      var tile = button(String(ep), cls, function () {
        if (!active()) return;
        if (strip.hasClass('is-expanded')) collapseStrip();
        if (ep === selection.episode) return;
        selection.episode = ep; untouched = true; restart();
      });
      tile[0].homelabEpisode = ep;
      tile[0].homelabLimit = limit;
      tile.attr('aria-label', 'Серия ' + ep).attr('aria-current', ep === selection.episode ? 'true' : 'false');
      return tile;
    }
    function seasonMenu(preferred) {
      var token = ++uiIntent, marked = Number.isInteger(preferred) ? preferred : selection.season;
      function complete(data) {
        if (!active() || token !== uiIntent || !ownList() || sync.scope() !== currentScope) return;
        var seasons = data && Array.isArray(data.seasons) ? data.seasons : [];
        var values = seasons.filter(validSeason).map(function (entry) {
          return {title: entry.name || seasonTitle(entry.season_number), value: entry.season_number, selected: entry.season_number === marked};
        });
        if (!values.length) return L.Noty.show('Не удалось получить список сезонов');
        movie.seasons = seasons;
        choose('Сезон', values, function (value) { selection.season = value.value; selection.episode = 1; untouched = true; restart(); });
      }
      if (Array.isArray(movie.seasons) && movie.seasons.length) return complete(movie);
      askSeasons(complete);
    }
    // The list of a season picked in the panel but not yet searched: choosing an episode applies both.
    function episodeMenu(wanted) {
      var season = wanted ? wanted.season : selection.season, marked = wanted ? wanted.episode : selection.episode, token = ++uiIntent, from = selection.season;
      L.Api.sources.tmdb.get('tv/' + movie.id + '/season/' + season, {}, function (data) {
        if (!active() || token !== uiIntent || from !== selection.season || !ownList() || sync.scope() !== currentScope) return;
        choose('Серия', (data.episodes || []).map(function (episode) { return {title: episodeLabel(season, episode.episode_number) + (episode.name ? ' · ' + episode.name : ''), value: episode.episode_number, selected: episode.episode_number === marked}; }), function (value) { selection.season = season; selection.episode = value.value; untouched = true; restart(); });
      }, function () { if (active()) L.Noty.show('Не удалось получить список серий'); });
    }
    // ── Parameters and extended filters ──
    var SETTINGS = 'homelab_common_settings', panel = $('<div class="homelab-common-settings hide"></div>'), panelList = $('<div class="homelab-common-settings-list"></div>');
    var settingsOpen = false, settingIndex = 0, settingRows = [], pending = null;
    panel.append($('<div class="homelab-common-settings-title"></div>').text('Параметры')).append(panelList)
      .append($('<div class="homelab-common-settings-hint"></div>').text('↑↓ выбор · ←→ значение · ОК — список · Назад — закрыть'));
    root.append(panel);
    // A click (mouse, touch) outside the panel closes it, as Back does; the click that opened it (on the chip) bubbles here too.
    root.on('click', function (event) {
      if (picking && event && event.target && !detail[0].contains(event.target)) stopPick();
      if (settingsOpen && event && event.target && !panel[0].contains(event.target) && !summary[0].contains(event.target)) closeSettings();
    });
    function seasonList() {
      var known = Array.isArray(movie.seasons) ? movie.seasons.map(function (entry) { return entry && entry.season_number; }).filter(function (value) { return Number.isInteger(value) && value >= 0 && value <= 9999; }) : [];
      if (!known.length && Number.isInteger(movie.number_of_seasons) && movie.number_of_seasons > 0) for (var i = 1; i <= Math.min(movie.number_of_seasons, 999); i++) known.push(i);
      if (known.indexOf(pending.season) < 0) known.push(pending.season);
      return known.sort(function (a, b) { return a - b; });
    }
    function episodeList() {
      var entry = Array.isArray(movie.seasons) && movie.seasons.find(function (value) { return value && value.season_number === pending.season; }), count = entry && Number.isInteger(entry.episode_count) ? Math.min(entry.episode_count, 999) : 0, list = [];
      for (var i = 1; i <= count; i++) list.push(i);
      if (list.indexOf(pending.episode) < 0) list.push(pending.episode);
      return list.sort(function (a, b) { return a - b; });
    }
    function reorder() { recommendation = ''; hoveredKey = ''; shown = 20; torrentsFirst = false; locked = false; order = []; scroll.reset(); }
    function settingEntries() {
      var list = [];
      if (tv && !recovery) {
        list.push({label: 'Сезон', values: seasonList().map(function (value) { return {value: value, title: seasonTitle(value)}; }), current: pending.season,
          set: function (value) { pending.season = value; pending.episode = 1; }, enter: function (wanted) { seasonMenu(wanted.season); }, edge: true});
        list.push({label: 'Серия', values: episodeList().map(function (value) { return {value: value, title: episodeLabel(pending.season, value)}; }), current: pending.episode,
          set: function (value) { pending.episode = value; }, enter: episodeMenu, edge: true});
      }
      list.push({label: 'Что искать', values: [['all', 'Всё'], ['online', 'Онлайн'], ['torrent', 'Торренты']].filter(function (value) { return !recovery || value[0] !== 'torrent'; }).map(function (value) { return {value: value[0], title: value[1]}; }),
        current: kind, set: function (value) { kind = value; reorder(); }});
      list.push({label: 'Качество', values: [0, 2160, 1080, 720].map(function (value) { return {value: value, title: value ? qualityLabel(value) : 'Любое'}; }),
        current: q, set: function (value) { q = value; if (!recovery) pref = preferences({quality: value}); reorder(); }});
      list.push({label: 'Показывать', values: [{value: true, title: 'По озвучкам'}, {value: false, title: 'Все источники'}], current: grouped,
        set: function (value) { grouped = value; resetList(); }});
      list.push({label: 'Субтитры', values: [{value: false, title: 'Неважно'}, {value: true, title: 'Только с субтитрами'}], current: subsOnly,
        set: function (value) { subsOnly = value; if (!recovery) pref = preferences({subs: value}); reorder(); }});
      if (!recovery) list.push({label: 'Проверять раздачи', note: 'При раскрытии раздела TorrServer подключится максимум к трём раздачам',
        values: [{value: false, title: 'Нет'}, {value: true, title: 'Да'}], current: autoVoices(), set: autoVoices});
      if (recovery && recovery.voice) list.push({button: 'Другие озвучки', enter: otherVoices});
      list.push({button: 'Обновить поиск', refresh: true});
      return list;
    }
    function currentIndex(entry) { for (var i = 0; i < entry.values.length; i++) if (entry.values[i].value === entry.current) return i; return 0; }
    function renderSettings() {
      settingRows = settingEntries(); settingIndex = Math.max(0, Math.min(settingIndex, settingRows.length - 1)); panelList.empty();
      settingRows.forEach(function (entry, index) {
        var row = $('<div class="selector homelab-common-setting' + (entry.button ? ' is-button' : '') + '"></div>');
        if (entry.button) row.text(entry.button);
        else {
          var values = $('<div class="homelab-common-setting-values"></div>'), at = currentIndex(entry), from = entry.values.length > 5 ? Math.max(0, Math.min(at - 2, entry.values.length - 5)) : 0;
          entry.values.slice(from, from + 5).forEach(function (value, offset) {
            // A tap on a value picks it; the row's own OK still steps or opens the full list.
            values.append($('<span class="homelab-common-setting-value' + (from + offset === at ? ' selected' : '') + '"></span>').text(value.title).on('click', function (event) {
              event.stopPropagation(); settingIndex = index;
              if (value.value === entry.current) return;
              entry.set(value.value); updateSummary(); draw(); renderSettings(); focusSetting();
            }));
          });
          if (from + 5 < entry.values.length) values.append($('<span class="homelab-common-setting-more"></span>').text('…'));
          row.append($('<div class="homelab-common-setting-label"></div>').text(entry.label)).append(values);
          if (entry.note) row.append($('<div class="homelab-common-setting-note"></div>').text(entry.note));
        }
        row.on('hover:focus', function () { settingIndex = index; }).on('hover:enter', function () { settingIndex = index; activateSetting(); });
        entry.node = row; panelList.append(row);
      });
    }
    function focusSetting() {
      var entry = settingRows[settingIndex];
      if (!entry) return;
      L.Controller.collectionSet(panel, false, true); L.Controller.collectionFocus(entry.node[0], panel, true);
      var box = panelList[0], top = entry.node[0].offsetTop, bottom = top + entry.node[0].offsetHeight;
      if (top < box.scrollTop) box.scrollTop = top;
      else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
    }
    function stepSetting(direction, closes) {
      var entry = settingRows[settingIndex];
      if (!entry) return;
      var next = entry.values ? currentIndex(entry) + direction : -1;
      if (!entry.values || next < 0 || next >= entry.values.length) { if (closes && !entry.edge) closeSettings(); return; }
      entry.set(entry.values[next].value); updateSummary(); draw(); renderSettings(); focusSetting();
    }
    // OK on a value row: the full list where there is one (seasons, episodes), else the next value.
    function activateSetting() {
      var entry = settingRows[settingIndex];
      if (!entry) return;
      if (entry.refresh) { closeSettings(false, true); if (!search.rows.length) untouched = true; restart(true); return; }
      if (entry.enter) { var wanted = pending; closeSettings(true); entry.enter(wanted); return; }
      var next = (currentIndex(entry) + 1) % entry.values.length;
      entry.set(entry.values[next].value); updateSummary(); draw(); renderSettings(); focusSetting();
    }
    function openSettings() {
      if (!active() || settingsOpen || picking) return;
      touch(); settingsOpen = true; pending = {season: selection.season, episode: selection.episode}; settingIndex = 0;
      panel.removeClass('hide'); root.addClass('is-settings'); renderSettings();
      L.Controller.toggle(SETTINGS);
    }
    // Closing applies a changed episode; discard drops it (a full season or episode list replaces it).
    // quiet: apply the episode but leave the search to the caller.
    function closeSettings(discard, quiet) {
      if (!settingsOpen) return;
      var wanted = pending; settingsOpen = false; pending = null; panel.addClass('hide'); root.removeClass('is-settings');
      if (!discard && wanted && (wanted.season !== selection.season || wanted.episode !== selection.episode)) {
        selection.season = wanted.season; selection.episode = wanted.episode; untouched = true;
        if (!quiet) restart();
      }
      // A filter change may have removed the focused card: return to the top of the list, not the header.
      if (!last || !inList(last) || !visibleNode(last)) last = listNodes()[0] || last;
      if (active()) L.Controller.toggle('content');
    }
    function openNative(row, item) {
      var point = resumePoint(item), title = movie.name || movie.title;
      if (!recovery && !browsing) {
        var saved = viewing(movie);
        point = selectedEpisode(saved) && saved.online && saved.online.provider === row.provider ? browsePoint(saved, movie, progressCursor(saved.card, saved.revision)) : null;
      }
      var menu = {scope: currentScope, provider: row.provider, card: (tv ? 'tv_' : 'movie_') + movie.id,
        season: selection.season, episode: selection.episode, linked: browsing ? linked : !!point && !recovery,
        observed: point && point.observed, position: point && point.position, duration: point && point.duration, cursor: point && point.cursor};
      // Some providers expose only their own picker, with no episode identifiers.
      if (tv) L.Noty.show('Выберите ' + episodeLabel(menu.season, menu.episode) + ' в источнике');
      else if (!row.native) L.Noty.show('Выберите озвучку в источнике');
      pushPicker({component: 'lampac', movie: Object.assign({}, movie, {title: title}), title: 'Онлайн', search: title, search_one: title,
        search_two: movie.original_title || movie.original_name, page: 1, lampac_custom_select: row.provider}, {homelab_provider: menu});
    }
    // A user may seek backwards or switch provider without closing this screen.
    // Time, duration and the write predecessor always come from the same viewing.
    function selectedEpisode(point) {
      return point && (!tv || point.season === selection.season && point.episode === selection.episode);
    }
    function refreshPoint() {
      if (!browsing || !active() || currentScope !== sync.scope()) return;
      var api = window.homelabContinue, key = (tv ? 'tv_' : 'movie_') + movie.id;
      var entry = api && typeof api.find === 'function' ? api.find(key) : viewing(movie);
      if (entry && entry.card === key && selectedEpisode(entry)) {
        if (selectedEpisode(start) && start.observed && entry.observed && entry.observed < start.observed) return;
        start = browsePoint(entry, movie, progressCursor(key, entry.revision));
        linked = true;
      } else if (linked) {
        // Finished, dismissed, or superseded by another episode while away.
        start = null;
        linked = false;
      }
    }
    function resumePoint(item) {
      if (recovery) return recovery;
      if (browsing) return selectedEpisode(start) ? start : null;
      if (!item || !item.mine || !mine || !(mine.position > 30) || !Number.isFinite(mine.position)) return null;
      if (tv && (mine.season !== selection.season || mine.episode !== selection.episode)) return null;
      var point = {scope: currentScope, position: mine.position, duration: mine.duration};
      if (mine.cursor) point.cursor = mine.cursor;
      return point;
    }
    function open(row, item) {
      if (!active() || sync.scope() !== currentScope) return;
      refreshPoint();
      // Another voice is a choice made in the "Другие озвучки" fold (or after clearing the voice); the failed provider never is.
      if (recovery && (row.native || row.kind !== 'online' || row.provider === recovery.excludeProvider || recovery.voice && !sourceMode() && !voiceMatch(recovery.voice, row.identityVoice))) return;
      // Online handoffs push an activity, whose pause() cancels the search; a refused handoff keeps it running.
      if (row.kind === 'torrent') {
        cancel(); draw();
        var release = Object.assign({}, row.release, {title: row.release.Title, poster: movie.img || (movie.poster_path ? L.Api.img(movie.poster_path) : '')});
        var cursor = progressCursor((tv ? 'tv_' : 'movie_') + movie.id);
        var point = start && resumePoint(item);
        clearTorrentSelection();
        var operation = torrentSelection = {owner: object, scope: currentScope, cursor: point && point.cursor || cursor, point: point,
          tv: tv, season: selection.season, episode: selection.episode, voiceKey: item.torrentVoice && item.torrentVoice.key || '', hash: magnetKey(voiceLink(release))};
        L.Torrent.back(function () {
          if (torrentSelection !== operation) return;
          clearTorrentSelection();
          if (active()) self.start();
        });
        launchTorrent(operation, release, movie);
      } else if (row.native || !directIdentity(row, tv)) {
        // The bridge only accepts bounded identities; open the provider natively rather than claim it is loading.
        openNative(row, item);
      } else if (!window.HomelabOnlineResume || !window.HomelabOnlineResume.select(row, movie, selection, q || recovery && recovery.quality, resumePoint(item))) {
        L.Noty.show('Онлайн-источник ещё загружается. Повторите выбор');
      }
    }
    function rowSubtitles(row) {
      if (row.subtitles !== undefined) return row.subtitles;
      if (row.release && !row.described) row.described = describeRelease(row.release);
      return row.described && row.described.subtitles || null;
    }
    function hasSubtitles(row, voice) {
      return !!rowSubtitles(row) || labelsFor(row, voice).some(function (label) { return label.subs; });
    }
    // File-level subtitles are shared. Label-level qualifiers only apply to the selected voice.
    function subtitleLanguagesOf(rows, voice) {
      var langs = [], found = false;
      function add(value) {
        found = true;
        (value || '').split(' · ').forEach(function (lang) { if (lang && langs.indexOf(lang) < 0) langs.push(lang); });
      }
      rows.forEach(function (row) {
        var subtitles = rowSubtitles(row);
        if (subtitles) add(subtitles.langs);
        labelsFor(row, voice).forEach(function (label) { if (label.subs) add(label.subLang); });
      });
      return found ? langs.join(' · ') : null;
    }
    function subtitleNote(row, voice) {
      var langs = subtitleLanguagesOf([row], voice);
      return langs === null ? '' : 'субтитры' + (langs ? ' ' + langs : '');
    }
    function qualityClass(value) { return value >= 2160 ? 'is-uhd' : value >= 1080 ? 'is-hd' : value ? 'is-sd' : 'is-none'; }
    function gigabytes(release) { var size = Number(release.Size || release.size); return size > 0 ? (size / 1073741824).toFixed(1).replace('.', ',') + ' ГБ' : ''; }
    // Lampa starts an online stream in the profile's default quality when the source lists it, else in the best one.
    // Without an explicit quality that is the picture to announce; a complete list without the default proves the best plays.
    function playedHeight(row) {
      var best = row.qualities[0] || 0, usual = parseInt(L.Storage.field('video_quality_default'), 10);
      if (row.kind !== 'online' || q || recovery && recovery.quality || !(usual >= 360) || usual >= best) return best;
      return (row.available || row.qualities).indexOf(usual) >= 0 || !row.listed ? usual : best;
    }
    function betterNote(row) { return playedHeight(row) < (row.qualities[0] || 0) ? 'есть ' + qualityLabel(row.qualities[0]) : ''; }
    // What a card shows; the signature lets draw() skip unchanged cards instead of rebuilding them.
    function view(item, hero) {
      var row = item.best, count = item.rows.length, best = row.qualities[0] || 0, played = playedHeight(row), better = row.unavailable ? '' : betterNote(row);
      if (item.key === 'native') {
        var names = item.rows.map(function (entry) { return entry.providerName; }).filter(function (name, index, all) { return all.indexOf(name) === index; });
        var nativeModel = {voice: 'Открыть в источниках', details: plural(names.length, SOURCES) + ': ' + names.slice(0, 4).join(', ') + (names.length > 4 ? '…' : '') + ' · выбор внутри источника',
          badges: [], cls: 'is-native', note: '', quality: '', qcls: 'is-none'};
        nativeModel.sig = [nativeModel.voice, nativeModel.details].join('|');
        return nativeModel;
      }
      if (item.nativeOne) {
        var oneModel = {voice: row.providerName, details: row.voice === 'Выбрать в источнике' ? 'Выбрать озвучку' : row.voice, badges: [], cls: 'is-native', note: '', quality: '', qcls: 'is-none'};
        oneModel.sig = ['one', oneModel.voice, oneModel.details].join('|');
        return oneModel;
      }
      if (item.source) {
        var sourceModel = {voice: sourceName(row), badges: [], cls: 'is-online is-source', note: ''};
        sourceModel.details = [shownVoice(row), row.unavailable ? 'Не отдаёт видео' : !best ? 'Качество уточняется' : better].filter(Boolean).join(' · ');
        var sourceLangs = subtitleLanguagesOf([row]);
        if (sourceLangs !== null) sourceModel.badges.push([sourceLangs || 'субтитры', 'is-subs']);
        if (row.unavailable) { sourceModel.quality = 'нет видео'; sourceModel.qcls = 'is-off'; sourceModel.cls += ' is-unavailable'; }
        else if (best) { sourceModel.quality = qualityLabel(played); sourceModel.qcls = qualityClass(played); }
        else { sourceModel.quality = '—'; sourceModel.qcls = 'is-none'; }
        sourceModel.cls += ' has-' + sourceModel.qcls.slice(3);
        if (!row.unavailable && best) sourceModel.note = row.verified === 'play' ? 'по просмотру' : row.measured ? 'проверено' : row.doubtful ? 'заявлено, не проверено' : 'заявлено';
        sourceModel.measured = !!row.measured;
        return finishModel(sourceModel, item, hero);
      }
      var voice = !grouped ? (row.release ? row.voice : studioFirst(row.voice)) : row.kind === 'torrent' ? (item.torrentVoice && studioFirst(item.torrentVoice.label) || (byRelease ? row.release.Title : row.voice)) : shownVoice(row) || row.voice;
      if (voice === UNNAMED) voice = row.providerName;
      var label = item.torrentVoice || (!row.release && row.canon);
      if (grouped && label && label.subs && label.studio && STUDIOS[label.studio]) voice += ' · Субтитры' + (label.subLang ? ' ' + label.subLang : '');
      var langs = subtitleLanguagesOf(item.rows, item.torrentVoice);
      var model = {voice: voice, badges: [], cls: row.kind === 'torrent' ? 'is-torrent' : 'is-online', note: ''};
      model.details = (row.identityVoice === UNNAMED ? 'Озвучка не указана' : row.providerName) + ' · ' + (count > 1 ? 'ещё ' + plural(count - 1, row.kind === 'torrent' ? ['раздача', 'раздачи', 'раздач'] : item.key.indexOf('unnamed:') === 0 ? ['видео', 'видео', 'видео'] : SOURCES) : row.kind === 'torrent' ? 'Торрент' : 'Онлайн');
      if (row.release) {
        var described = row.described || (row.described = describeRelease(row.release)), size = gigabytes(row.release), seeds = Number(row.release.Seeders);
        if (Number.isFinite(seeds)) model.badges.push([plural(seeds, ['сид', 'сида', 'сидов']), seeds >= MIN_SEEDS ? 'is-seeds' : 'is-dead']);
        if (size) model.badges.push([size, '']);
        if (described.codec) model.badges.push([described.codec, '']);
        if (described.languages) model.badges.push([described.languages, '']);
        if (byRelease) model.details = described.title + ' · ' + row.providerName;
        else if (described.voices.length > 1 && item.torrentVoice) {
          var others = releaseLabels(row).filter(function (label) { return label.key !== item.torrentVoice.key; }).map(function (label) { return studioFirst(label.label); });
          if (others.length) model.details += ' · ' + others.slice(0, 2).join(', ');
        }
        if (tv) model.details += ' · Выбор серии в раздаче';
        if (row.voiceProbe === 'pending') model.details = 'Определяю озвучки…';
        else if (row.voiceProbe === 'failed') model.details = 'Не удалось определить озвучки · Можно повторить';
        else if (row.voiceProbe === 'done' && !described.voices.length) model.details = 'Названия озвучек не найдены';
        else if (!described.voices.length && canReadVoices(row)) model.details = 'Можно определить озвучки · ' + model.details;
      } else if (row.unavailable) model.details += ' · Не отдаёт видео';
      else if (!best) model.details += row.native ? ' · Качество неизвестно · Открыть источник' : ' · Качество уточняется';
      else if (better) model.details += ' · ' + better;
      // Subtitle tracks (an online file, a release's streams or title), or a subtitled voice: the CC mark carries the word.
      if (langs !== null) model.badges.push([langs || 'субтитры', 'is-subs']);
      if (row.unavailable) { model.quality = 'нет видео'; model.qcls = 'is-off'; model.cls += ' is-unavailable'; }
      else if (best) { model.quality = qualityLabel(played); model.qcls = qualityClass(played); }
      else { model.quality = '—'; model.qcls = 'is-none'; }
      model.cls += ' has-' + model.qcls.slice(3);
      if (!row.unavailable && best && row.kind === 'online') {
        model.note = row.verified === 'play' ? 'по просмотру' : row.measured ? 'проверено' : row.doubtful ? 'заявлено, не проверено' : 'заявлено';
        // The source said more than its stream has.
        if (row.measured && row.claimed > best) model.note += ' · заявлено ' + qualityLabel(row.claimed);
      }
      model.measured = !!row.measured;
      if (item.mine) model.cls += ' is-mine';
      return finishModel(model, item, hero);
    }
    // OK plays the best source of a named voice. Only a card with nothing definite to play opens its list:
    // unnamed uploads, twin files, an identity the bridge refuses, or no source with video.
    function choiceLabel(item) {
      var row = item.best;
      if (!grouped || item.source || row.native || row.release) return '';
      return unnamedOnline(row) || row.unavailable || !directIdentity(row, tv) || row.match && row.match.requireUrl ? 'Выбрать источник' : '';
    }
    function technicalDetails(row, voice) {
      var details = [row.soundWarning, row.release && voiceTech(row.release.Title).format];
      labelsFor(row, voice).forEach(function (label) { details.push(label.warning, label.format); });
      return details.filter(function (value, index) { return value && details.indexOf(value) === index; }).join(' · ');
    }
    function primaryAction(item, point) {
      // A release opens Lampa's file list, so it does not promise playback.
      return choiceLabel(item) || (item.best.release ? 'Открыть раздачу' : point && point.position > 0 ? 'Продолжить' : 'Смотреть');
    }
    function finishModel(model, item, hero) {
      var tech = technicalDetails(item.best, item.torrentVoice);
      if (tech) model.badges.unshift([tech, soundPenalty(rankedRow(item.best, item.torrentVoice)) ? 'is-warn' : '']);
      model.choice = choiceLabel(item);
      if (hero) {
        model.cls += ' is-hero';
        var point = resumePoint(item), at = point && point.position, duration = point && point.duration;
        model.action = primaryAction(item, point);
        if (at > 0) {
          model.time = L.Utils.secondsToTime(at).replace(/^00:/, '');
          if (duration > at) {
            model.time += ' · Осталось ' + Math.ceil((duration - at) / 60) + ' мин';
            model.progress = Math.max(1, Math.round(at / duration * 100));
          }
        }
      }
      model.sig = [model.voice, model.details, model.quality, model.qcls, model.note, model.measured, model.cls, model.badges.join(','), model.action, model.time, model.progress].join('|');
      return model;
    }
    function fill(tile, model) {
      if (tile.data('sig') === model.sig) return;
      tile.data('sig', model.sig);
      // Swap only the modifier classes so Lampa's own focus class survives.
      tile.removeClass(tile.data('cls') || '').addClass(model.cls).data('cls', model.cls);
      tile.find('.homelab-common-action').text(model.action || '');
      tile.find('.homelab-common-action-icon').html(model.choice ? '<svg viewBox="0 0 24 24"><path stroke="currentColor" stroke-width="2" d="M2 5h3m3 0h14M2 12h3m3 0h14M2 19h3m3 0h14"/></svg>' : PLAY);
      tile.attr('aria-label', [model.voice, model.action || model.choice].filter(Boolean).join(' · '));
      tile.find('.homelab-common-time').text(model.time || '').toggleClass('hide', !model.time);
      tile.find('.homelab-common-progress').toggleClass('hide', !model.progress).find('.homelab-common-progress-fill').css('width', (model.progress || 0) + '%');
      tile.find('.homelab-common-voice').text(model.voice);
      tile.find('.homelab-common-details').text(model.details);
      var badges = tile.find('.homelab-common-badges').empty().toggleClass('hide', !model.badges.length);
      model.badges.forEach(function (badge) { badges.append($('<span class="homelab-common-badge ' + badge[1] + '"></span>').text(badge[0])); });
      var badge = tile.find('.homelab-common-q'); badge.removeClass(badge.data('cls') || '').addClass(model.qcls).data('cls', model.qcls).text(model.quality);
      var note = tile.find('.homelab-common-q-note').toggleClass('hide', !model.note).toggleClass('is-measured', !!model.measured).empty();
      if (model.measured) note.append($('<span class="homelab-common-check"></span>').html(CHECK));
      if (model.note) note.append($('<span></span>').text(model.note));
    }
    function rowIcon() {
      return $('<div class="homelab-common-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 10v4m4-8v12m5-15v18m5-13v8m4-6v4"/><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg></div>');
    }
    function card(key) {
      var tile = $('<div class="selector homelab-common-result"></div>'), text = $('<div class="homelab-common-text"></div>'), side = $('<div class="homelab-common-quality"></div>');
      var play = $('<div class="homelab-common-play"></div>').append($('<span class="homelab-common-action-icon"></span>')).append($('<span class="homelab-common-action"></span>'));
      text.append($('<div class="homelab-common-name"></div>').append($('<span class="homelab-common-voice"></span>')).append($('<span class="homelab-common-tag">ваша</span>')))
        .append($('<div class="homelab-common-line"></div>').append($('<span class="homelab-common-details"></span>')).append($('<span class="homelab-common-badges hide"></span>')));
      side.append($('<div class="homelab-common-q"></div>')).append($('<div class="homelab-common-q-note hide"></div>'));
      // The play action and its adjacent source information share a single remote focus.
      function disclose(event) {
        event.stopPropagation();
        if (picking || settingsOpen || !active() || !models[key]) return;
        last = tile[0];
        if (models[key].nativeOne) { touch(); open(models[key].best, models[key]); }
        else startPick();
      }
      var arrow = $('<span class="homelab-common-disclosure" role="button" aria-label="Источники">›</span>').on('click', disclose);
      var meta = $('<div class="homelab-common-meta"></div>').on('click', function (event) {
        if (heroBox[0].contains(tile[0])) disclose(event);
      });
      meta.append(text.append(side).append(arrow))
        .append($('<div class="homelab-common-progress hide"></div>').append($('<div class="homelab-common-progress-fill"></div>')))
        .append($('<div class="homelab-common-time hide"></div>'))
        .append($('<div class="homelab-common-match hide"></div>').text('Та же студия · проверьте версию'));
      tile.append(play).append(rowIcon()).append(meta);
      tile.on('hover:focus', function () {
        last = this; if (!restoringFocus) { hoveredKey = ''; locked = true; if (body[0].contains(this)) scroll.update(this, true); else scroll.reset(); }
        strip.removeClass('is-expanded');
        showHints(models[key]);
      })
        .on('hover:hover hover:touch', function () { locked = true; touch(); hoveredKey = key; })
        .on('mouseleave', function () { if (hoveredKey === key) hoveredKey = ''; })
        .on('hover:enter', function () {
          var item = models[key];
          if (!item || picking || settingsOpen || !active()) return;
          touch(); last = tile[0];
          if (choiceLabel(item) || key === 'native') startPick();
          else open(item.best, item);
        })
        .on('hover:long', function () { touch(); if (models[key]) sourceMenu(models[key]); });
      return tile;
    }
    // One source of a card, as the detail panel and the source menu name it.
    function shownVoice(row) { return studioFirst(row.canon && row.canon.label || row.identityVoice); }
    function sourceName(entry) {
      if (entry.release || entry.native) return entry.providerName;
      // What sets this source's track apart within the card: «Дублированный HDrezka» under HDRezka reads «Дублированный».
      var identity = entry.canon && entry.canon.label || entry.identityVoice || '';
      var type = TYPES.find(function (pair) { return pair[0] === identity; });
      // Match whole aliases, never a prefix such as «Оригинал» in «Оригинальный».
      // Keep edition tags and track numbers. Resolution has its own column.
      var voice = String(entry.voice || '').replace(/[\s·,|()[\]\-–]+/g, ' ').trim();
      var label = identity.replace(/[\s·,|()[\]\-–]+/g, ' ').trim();
      var at = (' ' + voice + ' ').toLowerCase().indexOf(' ' + label.toLowerCase() + ' ');
      if (label && at >= 0) voice = voice.slice(0, at) + ' ' + voice.slice(at + label.length);
      var extra = voice.split(' ').filter(function (word) {
        return word && !(type && type[1].test(word.toLowerCase())) && !/^(?:\d{3,4}[pi]|4[kк])$/i.test(word);
      }).join(' ');
      return entry.providerName + (extra ? ' · ' + extra : '');
    }
    // A compact label must not make two files of one provider indistinguishable.
    function sourceNames(rows) {
      function repeated(names) { return names.map(function (name) { return names.indexOf(name) !== names.lastIndexOf(name); }); }
      var names = rows.map(sourceName), twins = repeated(names);
      var full = rows.map(function (row) { return row.providerName + ' · ' + studioFirst(row.voice); }), same = repeated(full);
      return names.map(function (name, index) {
        return !twins[index] ? name : same[index] ? rows[index].providerName + ' · ' + rows[index].voice : full[index];
      });
    }
    function rowLine(row) {
      if (row.unavailable) return 'Не отдаёт видео';
      if (row.native) return 'Открыть в источнике';
      var note = subtitleNote(row), subtitles = note ? ' · ' + note : '';
      if (!row.qualities.length) return 'Качество уточняется' + subtitles;
      return (betterNote(row) ? qualityLabel(playedHeight(row)) + ' · ' + betterNote(row) : row.qualities.map(qualityLabel).join(' / ')) + (row.kind === 'online' ? (row.verified === 'play' ? ' · по просмотру' : row.measured ? ' · проверено' : ' · заявлено') + (row.measured && row.claimed > (row.qualities[0] || 0) ? ' (заявлено ' + qualityLabel(row.claimed) + ')' : '') : '') + subtitles;
    }
    function releaseLine(entry, voice) {
      var seeds = Number(entry.release.Seeders);
      return [entry.qualities.length ? qualityLabel(entry.qualities[0]) : '', Number.isFinite(seeds) ? plural(seeds, ['сид', 'сида', 'сидов']) : '', gigabytes(entry.release), technicalDetails(entry, voice), voice ? voice.label : entry.described.voices.join(', '), subtitleNote(entry, voice), entry.providerName].filter(Boolean).join(' · ');
    }
    // ── Detail panel: the focused card's sources and how far their quality can be trusted ──
    function verdict(item) {
      var row = item.best, best = row.unavailable ? 0 : row.qualities[0] || 0;
      if (row.unavailable) return ['is-bad', 'Источник не отдаёт видео'];
      if (row.measured && row.claimed > best) return ['is-warn', 'Заявлено ' + qualityLabel(row.claimed) + ', поток ' + qualityLabel(best)];
      if (row.verified === 'play') return ['is-ok', '✓ Подтверждено просмотром'];
      if (row.measured) return ['is-ok', '✓ Проверено по потоку'];
      if (best) return ['', row.doubtful ? 'Заявлено источником, который часто завышает' : 'Заявлено источником, ещё не проверено'];
      return ['', 'Качество уточняется'];
    }
    function sourceValue(entry) {
      if (entry.unavailable) return ['is-bad', 'нет видео'];
      if (entry.native) return ['', 'выбор в источнике'];
      if (entry.release) { var seeds = Number(entry.release.Seeders); return [Number.isFinite(seeds) && seeds < MIN_SEEDS ? 'is-bad' : '', [entry.qualities.length ? qualityLabel(entry.qualities[0]) : '', Number.isFinite(seeds) ? plural(seeds, ['сид', 'сида', 'сидов']) : '', gigabytes(entry.release)].filter(Boolean).join(' · ')]; }
      var best = entry.qualities[0] || 0;
      if (!best) return ['', 'уточняется'];
      if (entry.measured && entry.claimed > best) return ['is-warn', [qualityLabel(playedHeight(entry)), betterNote(entry)].filter(Boolean).join(' · ') + ' · заявлено ' + qualityLabel(entry.claimed)];
      return [entry.measured ? 'is-ok' : '', [qualityLabel(playedHeight(entry)), betterNote(entry)].filter(Boolean).join(' · ') + (entry.verified === 'play' ? ' · по просмотру' : entry.measured ? ' · проверено' : ' · заявлено')];
    }
    function showHints(item, action) {
      var row = item && item.best;
      var choice = row && choiceLabel(item);
      var point = row && resumePoint(item);
      var ok = action || choice || (!row ? 'Выбрать' : row.native ? 'Открыть источник' : primaryAction(item, point));
      var right = !row ? '' : choice || (row.native || !grouped ? 'Подробнее' : row.release ? 'Раздачи' : 'Источники');
      var key = ok + right;
      if (hint.data('keys') === key) return;
      hint.data('keys', key).empty();
      function addKey(label, text) {
        hint.append($('<kbd></kbd>').text(label)).append($('<span></span>').text(text));
      }
      if (right === ok) {
        hint.append($('<kbd></kbd>').text('ОК'));
        addKey('→', right);
      } else {
        addKey('ОК', ok);
        if (right) addKey('→', right);
      }
      addKey('↑↓', 'Выбор');
    }
    function sourceDetails(entry) {
      var stats = entry.rating, parts = [], available = entry.available || entry.qualities;
      if (localPenalty(entry)) parts.push('Недавняя ошибка на этом устройстве');
      var tech = technicalDetails(entry); if (tech) parts.push(tech);
      if (available.length) parts.push('Доступно ' + available.map(qualityLabel).join(' / '));
      if (stats) {
        var score = reliability(entry), errors = stats.errors || {};
        if (!stats.neutral) parts.push('Надёжность ' + (score > 0 ? '+' : '') + score);
        if (stats.total) {
          parts.push('Успешно ' + stats.successes + '/' + stats.total);
          if (stats.startupMs != null) parts.push('Старт ' + (stats.startupMs / 1000).toFixed(1).replace('.', ',') + ' с');
          if (stats.stalls) parts.push('Остановок ' + stats.stalls);
          if (errors.source) parts.push('Ошибок источника ' + errors.source);
          if (stats.at) parts.push('Последняя проверка ' + new Date(stats.at).toLocaleDateString('ru-RU'));
        }
        if (errors.decode) parts.push('Ошибок декодирования ' + errors.decode);
      }
      return parts.join(' · ');
    }
    function showDetail(item, state, names) {
      var row = item.best, model = view(item, false);
      var said = verdict(item), langs = subtitleLanguagesOf(item.rows);
      var subs = langs !== null ? langs || 'есть' : '';
      var kindLabel = item.source ? shownVoice(row) : 'Онлайн · ' + plural(item.rows.length, SOURCES);
      var stamp = JSON.stringify([model.qcls, model.quality, model.voice, kindLabel, said, subs, row.key,
        item.rows.map(function (entry, index) { return [entry.key, entry.match && entry.match.url, names[index], sourceValue(entry), sourceDetails(entry)]; })]);
      if (state.stamp === stamp) return null;
      state.stamp = stamp;
      detail.empty().removeClass('hide');
      var top = $('<div class="homelab-common-detail-top"></div>'), named = $('<div class="homelab-common-detail-name"></div>');
      state.ring = $('<div class="homelab-common-ring"></div>');
      top.append(state.ring);
      named.append($('<div class="homelab-common-detail-voice"></div>').text(model.voice));
      named.append($('<div class="homelab-common-detail-kind"></div>').text(kindLabel));
      detail.append(top.append(named));
      state.verdict = $('<div class="homelab-common-verdict"></div>');
      detail.append(state.verdict);
      if (subs) detail.append($('<div class="homelab-common-detail-subs"></div>').text('Субтитры: ' + subs));
      state.info = $('<div class="homelab-common-reliability"></div>');
      detail.append(state.info);
      detail.append($('<div class="homelab-common-detail-label"></div>').text('Источники'));
      var list = $('<div class="homelab-common-sources"></div>');
      detail.append(list).append($('<div class="homelab-common-keys"></div>').text('ОК — смотреть этот источник · ← назад'));
      return list;
    }
    function describeSource(state, entry) {
      var said = verdict({best: entry}), height = playedHeight(entry);
      state.ring.removeClass('is-uhd is-hd is-sd is-none is-off').addClass(entry.unavailable ? 'is-off' : qualityClass(height))
        .text(entry.unavailable ? 'нет видео' : qualityLabel(height) || '—');
      state.verdict.removeClass('is-ok is-warn is-bad').addClass(said[0]).text(said[1]);
      state.info.text([entry.unavailable ? '' : betterNote(entry), sourceDetails(entry)].filter(Boolean).join(' · '));
    }
    function sourceLine(entry, best, name) {
      var value = sourceValue(entry), line = $('<div class="homelab-common-source' + (best ? ' is-best' : '') + '"></div>');
      return line.append($('<span class="homelab-common-source-name"></span>').text(name)).append($('<span class="homelab-common-source-value ' + value[0] + '"></span>').text(value[1]));
    }
    // Every result has the same Right action, even before a second source arrives.
    function startPick() {
      var key = ''; Object.keys(tiles).forEach(function (name) { if (tiles[name][0] === last) key = name; });
      var item = key && models[key];
      if (!item || item.section) return false;
      touch(); locked = true;
      if (item.best.release || item.best.native) { sourceMenu(item); return true; }
      var state = {key: key, index: 0};
      renderPick(state, item);
      if (detail[0].offsetParent === null) { detail.addClass('hide'); sourceMenu(item); return true; }
      picking = state;
      detail.addClass('is-picking'); root.addClass('is-picking');
      L.Controller.toggle(PICK);
      return true;
    }
    // Changing the advertised resolution or movie index changes a row key.
    // Only fall back to a provider/voice match if it identifies one file.
    function sameSource(rows, previous) {
      if (!previous) return null;
      if (rows.indexOf(previous) >= 0) return previous;
      if (!previous.match) {
        var exact = rows.find(function (entry) { return entry.key === previous.key; });
        if (exact || !previous.provider) return exact;
      }
      var matches = rows.filter(function (entry) { return entry.provider === previous.provider; });
      if (previous.match && previous.match.episode) {
        matches = matches.filter(function (entry) {
          var match = entry.match;
          return match && match.episode && match.voice_name === previous.match.voice_name &&
            match.translate === previous.match.translate &&
            (match.qualities === previous.match.qualities || !previous.match.qualities && match.url && match.url === previous.match.url);
        });
      }
      if (previous.match && previous.match.url) {
        var files = matches.filter(function (entry) { return entry.match && entry.match.url === previous.match.url; });
        if (files.length === 1) return files[0];
      }
      if (previous.match && previous.match.requireUrl) return null;
      matches = matches.filter(function (entry) { return entry.identityVoice === previous.identityVoice && entry.tag === previous.tag; });
      return matches.length === 1 ? matches[0] : null;
    }
    function renderPick(state, item) {
      var previous = state.item && state.item.rows[state.index];
      var selected = previous ? sameSource(item.rows, previous) : item.best;
      if (!selected) {
        stopPick();
        L.Noty.show('Список изменился. Выберите источник заново');
        return false;
      }
      var scrollTop = state.list ? state.list[0].scrollTop : 0;
      state.item = item;
      if (search) search.probe(item.rows, true);
      var names = sourceNames(item.rows), list = showDetail(item, state, names);
      if (!list) return false;
      state.nodes = [];
      state.index = item.rows.indexOf(selected);
      item.rows.forEach(function (entry, index) {
        var line = sourceLine(entry, entry === item.best, names[index]).addClass('selector');
        line.on('hover:focus hover:hover', function () {
          state.index = index; describeSource(state, state.item.rows[index]);
          // The list clips its overflow: keep the focused source in view.
          var box = list[0], top = this.offsetTop - box.offsetTop, bottom = top + this.offsetHeight;
          if (top < box.scrollTop) box.scrollTop = top; else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
        }).on('hover:enter', function () {
          if (state !== picking || state.nodes[index] !== line[0]) return;
          var selected = state.item.rows[index];
          touch(); stopPick();
          if (search.rows.indexOf(selected) >= 0) open(selected, state.item);
          else L.Noty.show('Список изменился. Выберите источник заново');
        });
        state.nodes.push(line[0]); list.append(line);
      });
      state.list = list; list[0].scrollTop = scrollTop;
      describeSource(state, item.rows[state.index]);
      return true;
    }
    function focusPick() {
      if (!picking) return L.Controller.toggle('content');
      L.Controller.collectionSet(detail, false, true); L.Controller.collectionFocus(picking.nodes[picking.index], detail, true);
    }
    function stepPick(delta) { if (picking && picking.nodes[picking.index + delta]) { picking.index += delta; focusPick(); } }
    // quiet: the panel is being redrawn or hidden anyway; only the state goes.
    function stopPick(quiet) {
      if (!picking) return;
      var on = L.Controller.enabled && L.Controller.enabled();
      picking = null; detail.removeClass('is-picking').addClass('hide').empty(); root.removeClass('is-picking');
      // The keys go back to the list whenever they are still in the panel.
      if ((!quiet || on && on.name === PICK) && active()) L.Controller.toggle('content');
    }
    function leavePick() { if (picking) stopPick(); else L.Controller.toggle('content'); }
    // Long press: every source behind the card, or every release of a torrent group.
    function sourceMenu(item) {
      var row = item.best, items = [];
      if (search) search.probe(item.rows, true);
      if (item.key === 'native' || row.native) item.rows.forEach(function (entry) { items.push({title: entry.providerName, subtitle: entry.voice, open: entry}); });
      else if (row.release && (item.rows.length > 1 || item.torrentVoice)) item.rows.forEach(function (entry) { items.push({title: String(entry.release.Title).slice(0, 160), subtitle: releaseLine(entry, item.torrentVoice) + (entry === row ? (entry === item.rows[0] ? ' · лучшая' : ' · выбрана') : ''), open: entry, selected: entry === row}); });
      else if (row.release) {
        items.push({title: row.release.Title, subtitle: releaseLine(row, item.torrentVoice), noenter: true}, {title: 'Смотреть', open: row});
      }
      else {
        var names = sourceNames(item.rows);
        item.rows.forEach(function (entry, index) {
          items.push({title: names[index] + (entry === row && item.rows.length > 1 ? ' · лучший' : ''), subtitle: [rowLine(entry), sourceDetails(entry)].filter(Boolean).join(' · '), open: entry, selected: entry === row});
        });
      }
      if (row.release) item.rows.forEach(function (entry, index) {
        if (canReadVoices(entry)) items.push({title: 'Определить озвучки', subtitle: 'TorrServer подключится к раздаче и прочитает сведения о дорожках' +
          (item.rows.length > 1 ? ' · №' + (index + 1) + ' · ' + entry.release.Title : ''), voices: entry});
      });
      var heading = item.key === 'native' || row.native ? row.providerName || 'Открыть в источнике' : row.release ? (item.rows.length > 1 ? plural(item.rows.length, ['раздача', 'раздачи', 'раздач']) : 'Раздача') : (item.rows.length > 1 ? plural(item.rows.length, SOURCES) + ' · ' : '') + shownVoice(row);
      var owner = search, intent = uiIntent;
      choose(heading, items, function (value) {
        if (!active() || owner !== search || intent !== uiIntent || sync.scope() !== currentScope) return;
        if (value.voices) {
          locked = true;
          if (!owner.voices(value.voices)) L.Noty.show('Проверка уже идёт или раздача изменилась');
          else draw();
        }
        if (value.open) {
          var current = models[item.key], selected = current && sameSource(current.rows, value.open);
          if (selected && search.rows.indexOf(selected) >= 0) open(selected, current);
          else L.Noty.show('Список изменился. Выберите источник заново');
        }
      });
    }
    function showPlaceholder(state, loading) {
      if (state === placeholderState) { if (placeholder) body.append(placeholder); return; }
      placeholderState = state; retry = null; if (placeholder) { placeholder.remove(); placeholder = null; }
      if (!state) return;
      if (loading) {
        placeholder = $('<div class="homelab-common-skeletons"></div>');
        for (var i = 0; i < 4; i++) placeholder.append($('<div class="homelab-common-skeleton"></div>'));
      } else {
        placeholder = $('<div class="homelab-common-empty"></div>');
        // Nothing was found because nothing answered: name the failure, not the title.
        var none = !search.rows.length, failed = none && search.errors.length;
        placeholder.append($('<div class="homelab-common-empty-title"></div>').text(failed ? 'Не удалось выполнить поиск' : recovery ? 'Других подходящих источников нет' : 'Ничего не нашлось'));
        placeholder.append($('<div class="homelab-common-empty-hint"></div>').text(failed ? search.errors.join(' · ') : subsOnly ? 'Вариантов с субтитрами нет — снимите фильтр в «Параметрах»' : q ? 'В качестве ' + qualityLabel(q) + ' вариантов нет — выберите «Любое» в «Параметрах»' : kind !== 'all' ? 'Попробуйте «Всё» в «Параметрах»' : 'Источники могли не успеть ответить'));
        if (none) {
          retry = button('Повторить поиск', 'homelab-common-retry', function () { untouched = true; restart(true); });
          placeholder.append(retry);
        }
      }
      body.append(placeholder);
    }
    function checkedHD(row) {
      return !!(row.measured || row.verified === 'play') && rankQuality(row) >= 1080 && !row.unavailable && !soundPenalty(row);
    }
    // Only the primary action uses this order. Keep the online list and the
    // order within each torrent group independent of the recommendation.
    function priority(item) {
      var row = item.best;
      if (item.other || row.native || row.unavailable) return Infinity;
      if (item.mine) return 0;
      if (row.release) {
        if (!releaseLabels(row).length) return 6;
        return seeded(row) ? 3 : 5;
      }
      if (unnamedOnline(row)) return 4;
      return checkedHD(row) ? 1 : 2;
    }
    function readyToPlay(item) { return priority(item) < 3 && !choiceLabel(item); }
    function recommend(items) {
      clearTimeout(recommendationTimer);
      var wasWaiting = !waiting.hasClass('hide');
      waiting.addClass('hide');
      if (recovery) return items.length && priority(items[0]) < Infinity ? items[0] : null;
      var best = null, level = Infinity;
      items.forEach(function (item) {
        var next = priority(item);
        if (next < level) { level = next; best = item; }
      });
      // Do not turn a late answer into a different button under the pointer.
      if (locked) {
        var current = items.find(function (item) { return item.key === recommendation; });
        if (current && priority(current) < Infinity) return current;
        if (!recommendation) {
          // Preserve the vertical space above a list already in use.
          if (torrentsFirst || wasWaiting && items.length) waiting.text('Выберите источник').removeClass('hide');
          return null;
        }
      }
      var delay = onlineDeadline - Date.now();
      // A button that is ready to play keeps its voice: OK now starts it at once. Only the saved voice may
      // take its place; a chooser, a torrent or an unnamed upload still gives way to a named stream.
      // For two seconds, until the first key, a sharper named voice (no less verified) may still replace it.
      var shownItem = items.find(function (item) { return item.key === recommendation; });
      if (shownItem && readyToPlay(shownItem) && level > 0) {
        if (!untouched || Date.now() - readyAt >= 2000) return shownItem;
        return items.reduce(function (chosen, item) {
          return readyToPlay(item) && priority(item) <= priority(chosen) && playedHeight(item.best) > playedHeight(chosen.best) &&
            compareRows(item.best, chosen.best) < 0 ? item : chosen;
        }, shownItem);
      }
      if (kind === 'all' && search.onlinePending && level >= 3 && delay > 0) {
        waiting.text('Подбираем источник…').removeClass('hide');
        recommendationTimer = setTimeout(function () {
          if (active() && currentScope === sync.scope()) draw();
        }, delay);
        return null;
      }
      if (best && !readyAt && readyToPlay(best)) readyAt = Date.now();
      return best;
    }
    function draw() {
      if (dead || !search || sync.scope() !== currentScope) return;
      // Re-read each time: playing another voice from here makes it the watched one on return.
      refreshPoint();
      mine = watchedVoice();
      // Groups merge while results stream in; a focused row that disappears
      // hands focus to the row now in its place, never to the filters above.
      var focusedKey = '', focusedIndex = -1;
      Object.keys(tiles).forEach(function (key) { if (tiles[key][0] === last) focusedKey = key; });
      if (focusedKey) focusedIndex = sequenceKeys.indexOf(focusedKey);
      var candidates = search.rows.filter(function (row) { return (kind === 'all' || row.kind === kind) && (!q || row.kind === 'online' && !row.qualities.length || (row.available || row.qualities).indexOf(q) >= 0) && (!subsOnly || hasSubtitles(row)) && (!recovery || !row.native && row.kind === 'online' && row.provider !== recovery.excludeProvider && (!recovery.excludeVoice || !voiceMatch(recovery.excludeVoice, row.identityVoice))); });
      var exact = recovery && recovery.voice ? candidates.filter(function (row) { return voiceMatch(recovery.voice, row.identityVoice) === 2; }).length : 0;
      function rank(a, b, tie) {
        var match = recovery && recovery.voice ? voiceMatch(recovery.voice, b.identityVoice) - voiceMatch(recovery.voice, a.identityVoice) : 0;
        return match || compareRows(a, b, tie);
      }
      var available = candidates.filter(function (row) { return !recovery || !recovery.voice || voiceMatch(recovery.voice, row.identityVoice) > 0; }).sort(function (a, b) { return rank(rankedRow(a), rankedRow(b)); });
      var showOther = !sourceMode() && recovery && recovery.voice && candidates.length > 0 && (!exact || last === otherButton[0]);
      otherButton.text('Другие озвучки · ' + candidates.length).toggleClass('hide', !showOther);
      var byVoice = function (list) { return groupRows(list, byRelease, subsOnly && hasSubtitles).map(function (item) {
        if (!recovery && !item.best.release && !item.best.native && !unnamedOnline(item.best) && !checkedHD(item.best)) {
          var checked = item.rows.find(checkedHD);
          if (checked) { item.rows.splice(item.rows.indexOf(checked), 1); item.rows.unshift(checked); item.best = checked; }
        }
        // The watched voice plays from the source it played from, while that source still has the video.
        if (mine && item.key === mine.key) {
          var same = item.rows.find(function (entry) { return entry.provider === mine.provider && !entry.unavailable; });
          if (same && same !== item.best) { item.rows.splice(item.rows.indexOf(same), 1); item.rows.unshift(same); item.best = same; }
          item.mine = !!item.best && !item.best.unavailable;
        }
        return item;
      }).sort(function (a, b) {
        if (!!a.mine !== !!b.mine) return a.mine ? -1 : 1;
        // Uploads without a named voice (VK, Rutube) are a last resort, however many of them there are.
        var unnamedA = unnamedOnline(a.best), unnamedB = unnamedOnline(b.best);
        if (unnamedA !== unnamedB) return unnamedA ? 1 : -1;
        return rank(rankedRow(a.best, a.torrentVoice), rankedRow(b.best, b.torrentVoice), function () { return b.rows.length - a.rows.length || (b.best.measured ? 1 : 0) - (a.best.measured ? 1 : 0); });
      }); };
      var groups = sourceMode() ? available.map(function (row) { return {key: 'row:' + row.key, rows: [row], best: row, source: true}; })
        .concat(byVoice(candidates.filter(function (row) { return !voiceMatch(recovery.voice, row.identityVoice); })).map(function (item) { item.other = true; return item; }))
        : grouped ? byVoice(available) : available.map(function (row) {
          var watched = mine && row.provider === mine.provider && !row.unavailable && groupKey(row) === mine.key;
          return {key: 'row:' + row.key, rows: [row], best: row, mine: !!watched};
        });
      var byKey = {}; groups.forEach(function (item) { byKey[item.key] = item; });
      // A lookup can rename a focused torrent card or merge it into an existing voice.
      // Keep OK on the actual release under the cursor, even if another has more seeds.
      var focusedRow = models[focusedKey] && models[focusedKey].best;
      // A pointer can rest on another row without taking keyboard focus.
      // Keep the displayed chooser even when a late probe confirms playback.
      function preserve(key) {
        var previous = models[key], item = byKey[key];
        if (!previous || !previous.best || !item) return;
        var same = sameSource(item.rows, previous.best);
        // The saved provider still wins when it answers late.
        if (item.mine && item.best.provider === mine.provider && previous.best.provider !== mine.provider) return;
        if (same && !same.unavailable) item.best = same;
      }
      if (locked) {
        preserve(focusedKey);
        if (hoveredKey && hoveredKey !== focusedKey) preserve(hoveredKey);
      }
      if (grouped && focusedRow && focusedRow.release) {
        var target = byKey[focusedKey];
        if (!target || target.rows.indexOf(focusedRow) < 0) target = groups.find(function (item) { return item.rows.indexOf(focusedRow) >= 0; });
        if (target && target.rows.indexOf(focusedRow) >= 0) {
          target.best = focusedRow;
          if (focusedKey !== target.key) {
            order = order.filter(function (key) { return key !== target.key; })
              .map(function (key) { return key === focusedKey ? target.key : key; });
            focusedKey = target.key;
          }
        }
      }
      var loading = search.onlinePending || search.torrentPending, now = Date.now();
      // Untouched lists re-rank at most once a second while results stream in; once the user moved, rows keep their places.
      if (!locked && (!loading || !order.length || now - reorderAt >= 1000)) { order = groups.map(function (item) { return item.key; }); reorderAt = now; freshKeys = {}; }
      else {
        if (!locked) { clearTimeout(rerank); rerank = setTimeout(function () { rerank = null; draw(); }, reorderAt + 1000 - now); }
        order = order.filter(function (key) { return !!byKey[key]; });
        groups.forEach(function (item) { if (order.indexOf(item.key) < 0) { order.push(item.key); if (locked) freshKeys[item.key] = true; } });
      }
      var items = order.map(function (key) { return byKey[key]; }), torrents = [];
      // The hero is the top playable item; it sits above the list, which goes on from the next one.
      // A torrent list already under the pointer must stay in place when
      // slower online results arrive. Append those results after the list.
      if (locked && !recommendation && visibleItems[0] && visibleItems[0].key === 'section:display' && !modeTab(last)) torrentsFirst = true;
      var heroItem = recommend(items);
      recommendation = heroItem ? heroItem.key : '';
      if (!grouped && heroItem && heroItem !== items[0]) {
        items.splice(items.indexOf(heroItem), 1);
        items.unshift(heroItem);
      }
      var releaseCount = available.filter(function (row) { return row.kind === 'torrent'; }).length;
      if (grouped && !sourceMode()) {
        var rest = items.filter(function (item) { return item !== heroItem; });
        torrents = rest.filter(function (item) { return item.best.kind === 'torrent'; });
        var online = rest.filter(function (item) { return item.best.kind !== 'torrent' && !item.best.native; }), natives = rest.filter(function (item) { return item.best.native; });
        var unknown = online.filter(function (item) { return unnamedOnline(item.best); });
        online = online.filter(function (item) { return !unnamedOnline(item.best); });
        // Checked voices lead; the rest fold away once there are enough checked ones. Membership holds once the user moved.
        if (!locked) { checkedKeys = {}; online.forEach(function (item) { if (isChecked(item)) checkedKeys[item.key] = true; }); }
        var checked = online.filter(function (item) { return checkedKeys[item.key]; }), unchecked = online.filter(function (item) { return !checkedKeys[item.key]; }), list = online;
        if (checked.length >= 2 && unchecked.length) {
          uncheckedShown = !!uncheckedOpen;
          list = [{key: 'label:checked', label: 'Проверенные · ' + plural(checked.length, ['озвучка', 'озвучки', 'озвучек'])}].concat(checked, [{key: 'section:unchecked', section: true, rows: unchecked}], uncheckedShown ? unchecked : []);
        }
        var hasNamed = online.length || heroItem && heroItem.best.kind === 'online' && !unnamedOnline(heroItem.best);
        var hasStreams = hasNamed || unknown.length;
        // A provider-only menu belongs with other alternatives, but it does
        // not count as a playable stream for collapsing the torrent list.
        natives.forEach(function (item) { item.rows.forEach(function (row) {
          var key = 'native:' + row.provider;
          if (byKey[key]) return;
          byKey[key] = {key: key, rows: [row], best: row, nativeOne: true};
          unknown.push(byKey[key]);
        }); });
        // Keep the list heading separate from the primary action, even with no torrents.
        if (online.length && list[0] === online[0]) list.unshift({key: 'label:online', label: heroItem && heroItem.best.kind === 'online' ? 'Другие озвучки' : 'Онлайн'});
        if (unknown.length) {
          if (unknownOpen === null && locked && unknown.some(function (item) { return item.key === focusedKey || item.key === hoveredKey; })) unknownOpen = true;
          unknownShown = unknownOpen === null ? !hasNamed : unknownOpen;
          // Keep the rows already in use before late streams and named voices.
          var split = list.length;
          if (locked && unknownShown) {
            var positions = Object.create(null), end = sequenceKeys.length + 1;
            sequenceKeys.forEach(function (key, index) { positions[key] = index + 1; });
            unknown.sort(function (a, b) { return (positions[a.key] || end) - (positions[b.key] || end); });
            var prior = positions['section:unknown'];
            if (prior) {
              split = 0;
              while (split < list.length && positions[list[split].key] < prior) split++;
            }
          }
          var alternatives = [{key: 'section:unknown', section: true, rows: unknown}].concat(unknownShown ? unknown : []);
          if (split && split < list.length && !list[split].label) alternatives.push({key: 'label:late', label: 'Ещё озвучки'});
          list = list.slice(0, split).concat(alternatives, list.slice(split));
        }
        var fold = !torrentsFirst && kind === 'all' && torrents.length && (hasStreams || toggled);
        // Never fold away a torrent the user reached before online results arrived.
        if (fold && torrentsOpen === null && (modeTab(last) || locked && torrents.some(function (item) { return item.key === focusedKey; }))) torrentsOpen = true;
        sectionOpen = !!torrentsOpen;
        if (fold) list.push({key: 'section:torrents', section: true, rows: torrents});
        if (releaseCount && (!fold || sectionOpen)) {
          var block = [{key: 'section:display', section: true}].concat(torrents);
          list = torrentsFirst ? block.concat(list) : list.concat(block);
        }
        items = (heroItem ? [heroItem] : []).concat(list);
      }
      if (sourceMode()) {
        var others = items.filter(function (item) { return item.other; });
        items = items.filter(function (item) { return !item.other; });
        voicesShown = voicesOpen === null ? !items.length && !loading : voicesOpen;
        if (others.length) items = items.concat([{key: 'section:voices', section: true, rows: others}], voicesShown ? others : []);
      }
      var canCheck = grouped && !recovery && releaseCount && autoVoices();
      var hasSection = items.some(function (item) { return item.key === 'section:torrents'; });
      var showCheck = canCheck && !hasSection && (batchRequested || available.some(function (row) {
        return row.release && !row.described.voices.length && !row.voiceProbe && canReadVoices(row);
      }));
      if (!canCheck || hasSection && !sectionOpen) batchRequested = false;
      search.autoVoices(batchRequested, available);
      var progress = search.voiceProgress(), checking = progress.done < progress.total;
      checkButton.toggleClass('hide', !showCheck).text(!batchRequested ? 'Проверить раздачи' : checking ? 'Остановить проверку' : 'Проверка завершена');
      if (last === checkButton[0] && !showCheck) last = hasSection && tiles['section:torrents'] ? tiles['section:torrents'][0] : null;
      visibleItems = items; models = byKey;
      // New rows the user can see: not those folded away.
      fresh = items.filter(function (item) { return freshKeys[item.key]; }).length;
      var real = function (item) { return !item.section && !item.label; };
      showPlaceholder(items.length ? '' : loading ? 'loading' : 'empty:' + q + ':' + kind + ':' + subsOnly + ':' + search.rows.length + ':' + search.errors.join(), loading);
      // Late online rows may push the user's selection beyond the current page.
      // Keep the expanded controls and their first release together as well.
      var anchor = modeTab(last) ? 'section:display' : focusedKey;
      var anchorIndex = anchor ? items.findIndex(function (item) { return item.key === anchor; }) : -1;
      var keepThrough = anchorIndex + 1;
      if (anchor === 'section:display' || anchor === 'section:torrents' && sectionOpen) {
        keepThrough = Math.max(keepThrough, items.findIndex(function (item) { return item.key === 'section:display'; }) + 2);
      }
      if (keepThrough > shown) shown = Math.ceil(keepThrough / 20) * 20;
      var wanted = {}, page = items.slice(0, shown), keys = [];
      search.probe(page.filter(real).map(function (item) { return item.best; }));
      var heroKey = heroItem && page[0] === heroItem ? heroItem.key : '';
      page.forEach(function (item) {
        wanted[item.key] = true; keys.push(item.key);
        if (item.label) { (tiles[item.key] || (tiles[item.key] = $('<div class="homelab-common-label"></div>'))).text(item.label); return; }
        if (item.key === 'section:voices') { voicesSection(item.rows.length, voicesShown); return; }
        if (item.key === 'section:unchecked') { uncheckedSection(item.rows.length, uncheckedShown); return; }
        if (item.key === 'section:unknown') { unknownSection(item.rows.length); return; }
        if (item.key === 'section:display') { torrentDisplay(releaseCount, !hasSection); return; }
        if (item.section) { section(releaseCount, sectionOpen); return; }
        var tile = tiles[item.key] || (tiles[item.key] = card(item.key));
        fill(tile, view(item, item.key === heroKey));
        matchLabel(tile, item.best);
      });
      Object.keys(tiles).forEach(function (key) { if (!wanted[key]) { tiles[key].remove(); delete tiles[key]; } });
      if (modeTab(last) && !wanted['section:display']) last = tiles['section:torrents'] ? tiles['section:torrents'][0] : null;
      heroBox.toggleClass('hide', !heroKey);
      // Re-append only when the sequence changed: moving a focused node replays Lampa's focus animation.
      var seq = heroKey + '#' + keys.join('\n'), moved = seq !== sequence;
      if (moved) { sequence = seq; sequenceKeys = keys; keys.forEach(function (key) { (key === heroKey ? heroBox : body).append(tiles[key]); }); }
      var heirChanged = false;
      if (focusedKey && tiles[focusedKey]) last = tiles[focusedKey][0];
      else if (focusedKey) {
        // The row now in its place, never a heading.
        var at = Math.max(0, Math.min(focusedIndex, page.length - 1)), heir = null;
        for (var i = at; i < page.length && !heir; i++) if (real(page[i]) || page[i].section && page[i].key !== 'section:display') heir = page[i];
        for (var j = at - 1; j >= 0 && !heir; j--) if (real(page[j]) || page[j].section && page[j].key !== 'section:display') heir = page[j];
        last = heir && tiles[heir.key] ? tiles[heir.key][0] : null; heirChanged = true;
      }
      if (items.length > shown) {
        if (!more) more = button('', 'homelab-common-more', function () {
          var first = visibleItems[shown]; shown += 20; draw();
          if (first && tiles[first.key] && ownList()) {
            var next = tiles[first.key][0];
            if (first.key === 'section:display') next = next.querySelectorAll('.homelab-common-tab')[Number(byRelease)];
            L.Controller.collectionFocus(next, root, true);
          }
        });
        more.text('Показать ещё · ' + (items.length - shown));
        if (moved || !body[0].contains(more[0]) || body[0].lastElementChild !== more[0]) { body.append(more); moved = true; }
      } else if (more) { more.remove(); more = null; moved = true; }
      drawStatus(loading, items.filter(real), available, exact);
      hint.toggleClass('hide', !items.length);
      if (focusedKey && models[focusedKey]) showHints(models[focusedKey]);
      var firstCard = keys.filter(function (key) { return key.indexOf('section:') !== 0 && key.indexOf('label:') !== 0; })[0], top = firstCard && tiles[firstCard] ? tiles[firstCard][0] : null;
      // The card being chosen from was regrouped away: leave the panel for the list.
      if (picking && !models[picking.key]) stopPick();
      if (picking && renderPick(picking, models[picking.key]) && active() && L.Controller.enabled().name === PICK) focusPick();
      if (ownList()) {
        var before = last;
        if (untouched && (top || retry)) last = top || retry[0];
        if (moved || heirChanged || last !== before || !last) focus(true);
        if (moved && anchorIndex >= 0 && anchorIndex !== focusedIndex && !untouched && last && body[0].contains(last)) scroll.update(last, true);
      }
    }
    function isChecked(item) { return !item.best.unavailable && (!!item.best.measured || item.best.verified === 'play'); }
    function drawStatus(loading, items, rows, exact) {
      var voices = rows.filter(function (row) { return row.kind === 'online' && !row.native && !unnamedOnline(row); }), releases = rows.filter(function (row) { return row.kind === 'torrent'; }).length;
      var top = rows.reduce(function (max, row) { return Math.max(max, row.unavailable ? 0 : row.qualities[0] || 0); }, 0), counted = {};
      voices.forEach(function (row) { counted[row.canon && row.canon.key || row.identityVoice] = true; });
      var summaryLine = [Object.keys(counted).length ? plural(Object.keys(counted).length, ['озвучка', 'озвучки', 'озвучек']) : '', top ? 'до ' + qualityLabel(top) : '', releases ? plural(releases, ['раздача', 'раздачи', 'раздач']) : ''].filter(Boolean).join(' · ');
      var found = grouped ? summaryLine || plural(items.length, VARIANTS) : plural(rows.length, VARIANTS), parts = [], providers = search.providers || {total: 0, done: 0};
      if (loading) {
        parts.push(search.onlinePending && providers.total ? 'Ищу: ' + providers.done + ' из ' + plural(providers.total, ['источника', 'источников', 'источников']) : 'Ищем варианты…');
        if (search.onlinePending && !providers.total) parts.push('опрашиваем онлайн-источники');
        if (search.torrentPending) parts.push('торренты ищутся');
        if (rows.length) parts.push('найдено ' + found);
      } else {
        parts.push(rows.length ? 'Найдено: ' + found : 'Ничего не найдено');
        if (search.checking()) parts.push('проверяем качество');
        if (search.interrupted) parts.push('Поиск прерван: «Параметры» → «Обновить поиск»');
        if (search.cachedAt) { var minutes = Math.floor((Date.now() - search.cachedAt) / 60000); parts.push(minutes ? 'обновлено ' + minutes + ' мин назад' : 'обновлено только что'); }
        if (fresh) parts.push('ниже ещё ' + plural(fresh, ['новый', 'новых', 'новых']));
        if (recovery && recovery.voice && !exact && rows.length) parts.push('Точного совпадения нет; показаны похожие озвучки');
      }
      var progress = search.voiceProgress();
      if (batchRequested && progress.done < progress.total) parts.push('Проверяю раздачи · ' + progress.done + ' из ' + progress.total);
      statusText.text(parts.concat(search.errors).join(' · '));
      status.toggleClass('is-loading', loading).toggleClass('has-errors', !!search.errors.length || !!search.interrupted && !loading);
      // Online answers drive the bar; the last stretch waits for torrents.
      var share = search.onlinePending ? (providers.total ? providers.done / providers.total : 0) * 0.85 + 0.05 : 0.92;
      barFill.css('transform', 'scaleX(' + share.toFixed(3) + ')').css('-webkit-transform', 'scaleX(' + share.toFixed(3) + ')');
    }
    function changed() { if (!refresh) refresh = setTimeout(function () { refresh = null; draw(); }, 150); }
    function cancel() {
      clearTimeout(recommendationTimer);
      stopSeasons();
      if (preparation) {
        clearTimeout(preparation.timer);
        preparation = null;
      }
      batchRequested = false; uiIntent++; clearTimeout(refresh); refresh = null; clearTimeout(rerank); rerank = null; if (search) search.cancel();
    }
    // Render the cached card first. The shared TMDB transport has no per-request
    // abort, so invalidate only this screen's callback on Back or profile change.
    function prepare() {
      if (preparation) return;
      var job = preparation = {};
      summary.addClass('hide');
      if (episodes) episodes.addClass('hide');
      showPlaceholder('metadata', true);
      status.addClass('is-loading');
      statusText.text('Ищем варианты…');
      hint.addClass('hide');
      // An empty collection only clears the previous poster's Enter/long
      // target when the controller allows an empty screen.
      L.Controller.add('content', {link: self, invisible: true, toggle: function () { L.Controller.collectionSet(root, false, true); },
        back: function () { cancel(); L.Activity.backward(); }});
      L.Controller.toggle('content');
      function finish(data) {
        if (preparation !== job || !active() || currentScope !== sync.scope()) return;
        clearTimeout(job.timer); preparation = null;
        var full = withMetadata(movie, data);
        if (full) {
          movie = movieCard(full); object.movie = movie;
          renderTitle();
        }
        summary.removeClass('hide');
        if (episodes) episodes.removeClass('hide');
        seasonAttempts = 1;
        prepared = true;
        self.start();
      }
      job.timer = setTimeout(finish, 5000);
      var tmdb = L.Api.sources && L.Api.sources.tmdb;
      if (!tmdb || typeof tmdb.get !== 'function') return finish();
      tmdb.get((tv ? 'tv/' : 'movie/') + movie.id + '?append_to_response=external_ids,keywords', {}, finish, function () { finish(); });
    }
    function restart(fresh) {
      // Keep focus on the episode shortcut until the first result arrives.
      var shortcut = episodes && last === episodes[0];
      var keep = last && strip[0].contains(last) ? last.homelabEpisode : 0;
      // The same episode searched again: what is already found stays until the new answers replace it.
      var known = fresh === true && search && search.key === searchKey(movie, selection, !recovery) && search.found();
      cancel(); currentScope = sync.scope(); resetList();
      onlineDeadline = Date.now() + 2000;
      if (fresh) seasonAttempts = 0;
      toggled = false; torrentsOpen = null; unknownOpen = null;
      if (shortcut) last = episodes[0];
      stopPick(true); body.empty(); heroBox.empty().addClass('hide'); more = null; placeholder = null; placeholderState = ''; retry = null; detail.addClass('hide'); updateSummary(); stripPage = 0; drawStrip(keep); askSeasons(null, fresh);
      var options = {torrents: !recovery, fresh: fresh === true, known: known}, warmed = fresh === true ? null : adoptWarm(searchKey(movie, selection, options.torrents));
      if (warmed) { search = warmed; search.follow(changed); }
      else { search = new Search(Object.assign({}, movie), selection, changed, options); search.start(); }
      draw();
    }
    function visibleNode(node) { return node.offsetParent !== null; }
    // The hero and the list are one column: Up/Down walk it in order.
    function listNodes() { return Array.prototype.filter.call(heroBox[0].querySelectorAll('.selector'), visibleNode).concat(Array.prototype.filter.call(body[0].querySelectorAll('.selector'), visibleNode)); }
    function inList(node) { return heroBox[0].contains(node) || body[0].contains(node); }
    function move(dx, dy) {
      touch();
      var all = Array.prototype.filter.call(root[0].querySelectorAll('.selector'), visibleNode), list = listNodes();
      var from = last && root[0].contains(last) && visibleNode(last) ? last : all[0]; if (!from) return;
      // Left/Right follow episode numbers across row and page boundaries.
      if (dx && strip.hasClass('is-expanded') && from.homelabEpisode > 0) {
        var next = from.homelabEpisode + dx;
        if (next < 1 || dx < 0 && !knownCount()) L.Controller.collectionFocus(strip[0].querySelectorAll('.homelab-common-season')[0], root, true);
        else if (next <= from.homelabLimit) showEpisode(next);
        return true;
      }
      if (dx && modeTab(from)) {
        var tab = tiles['section:display'][0].querySelectorAll('.homelab-common-tab')[from.homelabMode + dx];
        if (tab) L.Controller.collectionFocus(tab, root, true);
        return true;
      }
      if (dy) list = list.filter(function (node) { return !modeTab(node) || (modeTab(from) ? node === from : node.homelabMode === Number(byRelease)); });
      var index = list.indexOf(from);
      // Inside the single-column list, Up/Down follow list order (the tile's focus handler scrolls it into view).
      if (index >= 0 && dy && list[index + dy]) return L.Controller.collectionFocus(list[index + dy], root, true);
      if (index >= 0 && dy > 0) return;
      if (index < 0 && dy > 0 && list.length && !strip.hasClass('is-expanded')) return L.Controller.collectionFocus(list[0], root, true);
      if (index >= 0 && dx < 0) return L.Controller.toggle('menu');
      var view = scroll.render(true).getBoundingClientRect();
      var a = from.getBoundingClientRect(), x = a.left + a.width / 2, y = a.top + a.height / 2, best, distance = Infinity;
      all.forEach(function (node) {
        if (node === from) return; var b = node.getBoundingClientRect(), px = b.left + b.width / 2, py = b.top + b.height / 2;
        // List entries are reachable from outside only while visible; scrolled-out tiles may sit behind the header.
        if (list.indexOf(node) >= 0 && (index >= 0 || body[0].contains(node) && !(py >= view.top && py <= view.bottom))) return;
        if (dx && (px - x) * dx <= 1 || dy && (py - y) * dy <= 1) return;
        // Left and Right stay in their row (the episode strip, the chips).
        if (dx && Math.abs(py - y) > Math.max(a.height, b.height) / 2) return;
        // Up/Down take the nearest row first (the expanded strip before the toolbar), then the closest node in it.
        var along = dx ? Math.abs(px - x) : Math.abs(py - y), across = dx ? Math.abs(py - y) : Math.abs(px - x), score = dx ? along + across * 4 : along * 10 + across;
        if (score < distance) { distance = score; best = node; }
      });
      if (best) { L.Controller.collectionFocus(best, root, true); return true; }
      if (dy < 0) L.Controller.toggle('head');
      else if (dx < 0) L.Controller.toggle('menu');
      return false;
    }
    var prepared = !browsing || !!(movie.imdb_id || movie.kinopoisk_id);
    this.create = function () { updateSummary(); };
    this.render = function (js) { return js ? root[0] : root; };
    this.start = function () {
      if (!active()) return;
      if (sync.scope() !== currentScope || object.homelab_browse !== undefined && !browsing) { cancel(); return L.Activity.backward(); }
      if (!prepared) {
        refreshPoint();
        return prepare();
      }
      if (settingsOpen) { settingsOpen = false; pending = null; panel.addClass('hide'); root.removeClass('is-settings'); }
      stopPick(true);
      L.Controller.add('content', {link: self, invisible: true, toggle: function () { focus(locked && last && inList(last)); }, up: function () { move(0, -1); }, down: function () { move(0, 1); }, left: function () { move(-1, 0); },
        right: function () {
          if (last && (strip[0].contains(last) || modeTab(last))) { move(1, 0); return; }
          if (last && last !== summary[0] && filters[0].contains(last) && move(1, 0)) return;
          if (!startPick()) openSettings();
        },
        back: function () {
          if (strip.hasClass('is-expanded')) return collapseStrip();
          cancel(); L.Activity.backward();
        }
      });
      L.Controller.add(PICK, {link: self, invisible: true, toggle: focusPick, up: function () { stepPick(-1); }, down: function () { stepPick(1); },
        left: leavePick, right: function () {}, back: leavePick});
      L.Controller.add(SETTINGS, {link: self, invisible: true, toggle: focusSetting, up: function () { if (settingIndex > 0) { settingIndex--; focusSetting(); } },
        down: function () { if (settingIndex < settingRows.length - 1) { settingIndex++; focusSetting(); } }, left: function () { stepSetting(-1, true); }, right: function () { stepSetting(1); }, back: function () { closeSettings(); }});
      L.Controller.toggle('content');
      if (!started) { started = true; cacheSeasons(); restart(); checkSplit(); }
      else { askSeasons(); search.resumeVoices(); refreshEpisodeProgress(); draw(); }
    };
    this.pause = cancel;
    this.stop = function () {};
    var unsubscribe = sync.subscribe(function () { if (sync.scope() !== currentScope) { cancel(); if (active()) L.Activity.backward(); } });
    var resumeApi = window.homelabContinue;
    var unsubscribeProgress = (browsing || tv && !recovery) && resumeApi && typeof resumeApi.subscribe === 'function' && resumeApi.subscribe(function () {
      if (!started || !active() || currentScope !== sync.scope()) return;
      refreshEpisodeProgress();
      if (browsing) changed();
    });
    this.destroy = function () {
      if (typeof unsubscribeProgress === 'function') unsubscribeProgress();
      if (torrentSelection && torrentSelection.owner === object) clearTorrentSelection();
      if (narrowStrip && narrowStrip.removeListener) narrowStrip.removeListener(resizeStrip);
      dead = true; cancel(); unsubscribe(); scroll.destroy(); root.remove();
    };
  }
