  // ── Entry points: the card button, Continue resume and playback recovery ──
  function addButton(movie, render, unsupported) {
    if (!movie || !render || render.find('.view--homelab-sources').length) return;
    var container = render.find('.buttons--container'); if (!container.length) return;
    var button = $('<div class="full-start__button selector view--homelab-sources">' + PLAY + '<span>Общий</span></div>');
    button.on('hover:enter', unsupported || function (_, context) {
      L.Activity.push({component: COMPONENT, title: 'Общий', movie: movie, season: context && context.season, page: 1});
    }); container.prepend(button);
  }
  // The native Watch button is also auto-focused. Only a directional key on this
  // card, mouse hover or touch authorises preparation. JacRed belongs to the picker.
  var warm = null, warmOwner = null, warmTimer = 0, warmScope, navigationOwner;
  function cancelWarm() {
    clearTimeout(warmTimer); warmOwner = null; navigationOwner = null;
    if (warm) { warm.cancel(); warm = null; }
  }
  if (L.Keypad && L.Keypad.listener) L.Keypad.listener.follow('keydown', function (event) {
    if (!warmOwner) return;
    navigationOwner = event && event.enabled !== false && [37, 38, 39, 40, 4, 29460, 5, 29461].indexOf(event.code) >= 0 ? L.Activity.active() : null;
    // Lampa dispatches focus synchronously during Controller.move.
    setTimeout(function () { navigationOwner = null; }, 0);
  });
  if (sync.subscribe) sync.subscribe(function () { if (warmOwner && sync.scope() !== warmScope) cancelWarm(); });
  function adoptWarm(key) {
    var found = warm && warm.key === key && warm.alive() ? warm : null;
    if (found) warm = null;
    cancelWarm();
    if (found) found.activate();
    return found;
  }
  function prefetch(card, owner, render) {
    cancelWarm();
    if (!card || !Number.isInteger(card.id) || card.id <= 0 || !owner) return;
    var movie = movieCard(card), selection = initialSelection({}, movie), key = searchKey(movie, selection, true);
    var button = render.find('.button--play'), known = cachedSearch(key), Q = window.HomelabQuality;
    if (Q && Q.peek) Q.peek(movie).then(function (facts) {
      if (!facts || !known || !Q.rating || warmOwner !== owner || sync.scope() !== warmScope) return;
      known.rows.forEach(function (row) { if (row.provider) row.rating = Q.rating(facts, row.provider); });
    });
    warmOwner = owner; warmScope = sync.scope();
    function intent() {
      if (warmOwner !== owner || warm || button.hasClass('button--kinopoisk')) return;
      clearTimeout(warmTimer);
      warmTimer = setTimeout(function () {
        if (L.Activity.active() !== owner || warmOwner !== owner || sync.scope() !== warmScope || L.Player.opened()) return;
        // A ready snapshot already covers the first paint. Its refresh waits for entry.
        if (cachedSearch(key)) return;
        warm = new Search(movie, selection, function () {}, {warm: true});
        warm.start();
      }, 250);
    }
    // Lampa unbinds jQuery handlers on .button--play when it groups the buttons.
    // Its custom events do not bubble, so listen on the button itself.
    if (!button.length || !button[0].addEventListener) return;
    button[0].addEventListener('hover:hover', intent);
    button[0].addEventListener('hover:touch', intent);
    button[0].addEventListener('hover:focus', function () { if (navigationOwner === owner) intent(); });
  }
  // A trailer played from the card is not a screen change; it stops the prefetch as well.
  if (L.Player && L.Player.listener) L.Player.listener.follow('start', cancelWarm);
  L.Listener.follow('activity', function (event) {
    if (!event || (event.type !== 'init' && event.type !== 'start') || event.component === COMPONENT) return;
    if (event.object !== warmOwner) cancelWarm();
  });
  // The provider button selects a page, while translate describes a file on it.
  // Keep the same variant in the catalog, watched marker and recovery picker.
  function episodeVoice(button, translate) {
    if (!translate || translate === button) return button;
    var page = canonVoice(button), file = canonVoice(translate);
    var useFile = file.studio || !page.studio && (file.key || file.subs || !page.key && !page.subs && file.lang);
    var name = useFile ? translate : button, selected = useFile ? file : page, other = useFile ? page : file;
    if (other.lang && other.lang !== 'RU' && !selected.lang && selected.studio) name = other.lang + ' · ' + name;
    if (other.type && !selected.type) name += ' · ' + other.type;
    else if (!useFile && file.type && file.type !== page.type) name = file.type + ' · ' + name;
    if (other.subs && !selected.subs) name += ' · ' + (other.subLang ? other.subLang + ' ' : '') + 'SUB';
    return name;
  }
  // Movie rows carry the dub in match.translate/text; their voice_name is often a release tag (WEB-DL) that matches no row.
  function sourceVoice(source, card) {
    var match = source && source.match || {}, pick = function (value) { return typeof value === 'string' ? value.trim() : ''; };
    var voice = pick(source && source.voice);
    if (ITEM_TAG.test(voice)) voice = '';
    if (card && card.name) voice = episodeVoice(voice, pick(source && source.text));
    if (card && !card.name) {
      var text = pick(match.text) || pick(source && source.text);
      if (text && (text === card.title || text === card.original_title)) text = '';
      voice = pick(match.translate) || text || voice;
    }
    return /^(неизвестно|оригинал|по умолчанию|дублированный|озвучка источника)$/i.test(voice) || ITEM_TAG.test(voice) ? '' : voice;
  }
  // Lampa copies the active movie with Arrays.extend before rendering each
  // torrent file. Attach the selection to the finished work and its playlist
  // copy here, keeping it out of torrent metadata and history.
  var torrentSelection = null;
  // The matcher travels with this playlist only. A later manual choice
  // disables it for every episode without retaining the picker activity.
  function torrentVoice(hash, key) {
    return {hash: hash, matches: function (track) {
      var title = track.gstTitle;
      if (track.external && track.location && (!title || title === track.location)) title = track.location.split(' / ').pop();
      var voice = canonVoice(audioVoice(title, track.language));
      return !!voice.key && !voice.subs && voice.key === key;
    }};
  }
  L.Listener.follow('torrent_file', function (event) {
    var selection = torrentSelection;
    if (!selection || !event || event.type !== 'render' || L.Activity.active() !== selection.owner) return;
    var element = event.element, list = element && element.playlist, resumeGroup;
    [element, list && list[list.length - 1]].forEach(function (work) {
      if (!work) return;
      if (selection.cursor) Object.defineProperty(work, 'homelab_cursor', {value: selection.cursor, configurable: true});
      if (!selection.hash || selection.hash !== String(work.torrent_hash).toLowerCase()) return;
      var point = selection.point;
      if (point && point.position > 0 && (selection.tv ? work.season === point.season && work.episode === point.episode : !work.episode && event.items && event.items.length === 1)) {
        // The modal and playlist share a timeline. Whichever plays first consumes both seeks.
        if (!resumeGroup) {
          var road = work.timeline || {};
          resumeGroup = {copies: [], initial: {updated: road.updated, time: road.time, duration: road.duration, percent: road.percent}};
        }
        resumeGroup.copies.push(work);
        Object.defineProperty(work, 'homelab_resume_group', {value: resumeGroup, configurable: true});
        work.homelab_resume_at = point.position;
        if (point.duration > 0) work.homelab_resume_from_duration = point.duration;
      }
      if (!selection.voiceKey || selection.voiceKey.indexOf(':subs:') >= 0) return;
      if (!selection.voice) selection.voice = torrentVoice(selection.hash, selection.voiceKey);
      Object.defineProperty(work, 'homelab_torrent_voice', {value: selection.voice, configurable: true});
    });
  });
  function progressCursor(card, revision, work) {
    var api = window.homelabContinue;
    return api && typeof api.cursor === 'function' ? api.cursor(card, revision, work) : undefined;
  }
  // Lampa persists enumerable activity fields. Scope, cursor and playback
  // position belong only to the live screen, including during recovery.
  function pushPicker(activity, transient) {
    Object.keys(transient).forEach(function (name) {
      Object.defineProperty(activity, name, {value: transient[name], configurable: true});
    });
    L.Activity.push(activity);
  }
  function canBrowse(item, movie) {
    return item && movie && Number.isInteger(movie.id) && item.card === (movie.name ? 'tv_' : 'movie_') + movie.id && !L.Player.opened();
  }
  function browsePoint(item, movie, cursor) {
    return {scope: sync.scope(), cursor: cursor, season: movie.name ? item.season : 0, episode: movie.name ? item.episode : 1,
      observed: item.observed || 0,
      position: !item.advance && item.position > 0 && Number.isFinite(item.position) ? item.position : 0,
      duration: !item.advance && item.duration > 0 && Number.isFinite(item.duration) ? item.duration : 0};
  }
  function browse(item, movie, cursor) {
    if (!canBrowse(item, movie)) return false;
    var state = {homelab_browse: sync.scope()};
    if (!movie.name || Number.isInteger(item.season) && item.season >= 0 && Number.isInteger(item.episode) && item.episode > 0) {
      state.homelab_start = browsePoint(item, movie, cursor);
    }
    var active = L.Activity.active();
    if (active && active.component === COMPONENT && active.homelab_browse === state.homelab_browse &&
        active.movie && active.movie.id === movie.id && !!active.movie.name === !!movie.name) {
      var before = active.homelab_start, next = state.homelab_start;
      if (!before && !next || before && next && before.season === next.season && before.episode === next.episode) return true;
    }
    pushPicker({component: COMPONENT, title: 'Общий', movie: movie, page: 1}, state);
    return true;
  }
  function resumeSource(item, movie, cursor) {
    if (!canBrowse(item, movie)) return false;
    if (movie.name && (!Number.isInteger(item.season) || item.season < 0 || !Number.isInteger(item.episode) || item.episode <= 0)) return false;
    var voice = sourceVoice(item.online, movie);
    pushPicker({component: COMPONENT, title: 'Выбор источника', movie: movie}, {homelab_recovery: {
      scope: sync.scope(), cursor: cursor || progressCursor(item.card, item.revision), season: movie.name ? item.season : 0, episode: item.episode || 1, voice: voice, excludeProvider: '',
      position: Number.isFinite(item.position) ? Math.max(0, item.position) : 0,
      duration: Number.isFinite(item.duration) ? item.duration : 0, quality: preferences().quality
    }});
    return true;
  }
  function recover(work, snapshot, sameProvider) {
    if (!snapshot || !work || !work.card || !Number.isInteger(work.card.id) || L.Player.playdata() !== work || !L.Player.opened() || typeof L.Player.close !== 'function') return false;
    if (snapshot.target) {
      if (!snapshot.target.card || snapshot.target.card.id !== work.card.id || !!snapshot.target.card.name !== !!work.card.name) return false;
      work = snapshot.target;
    }
    if (work.card.name && (!Number.isInteger(work.season) || work.season < 0 || !Number.isInteger(work.episode) || work.episode <= 0)) return false;
    var scope = sync.scope(), activity = L.Activity.active(), source = work.homelab_online, movie = Object.assign({}, work.card), pref = preferences();
    var tracks = L.HomelabGstAudio && L.HomelabGstAudio.preferences ? L.HomelabGstAudio.preferences(work) : work.homelab_track_preferences;
    var voice = sourceVoice(source, work.card) || sourceVoice({voice: tracks && tracks.audio && tracks.audio.title}, work.card);
    var cursor = progressCursor((movie.name ? 'tv_' : 'movie_') + movie.id, null, work);
    var context = {scope: scope, cursor: cursor, season: work.card.name ? work.season : 0, episode: +work.episode || 1, voice: voice, excludeProvider: source && source.provider || '',
      position: Number.isFinite(snapshot.position) ? Math.max(0, snapshot.position) : 0, duration: Number.isFinite(snapshot.duration) ? snapshot.duration : 0, quality: qualityHeight(Object.keys(work.quality || {}).length === 1 ? Object.keys(work.quality)[0] : '') || pref.quality};
    if (snapshot.otherVoice) { context.excludeVoice = voice; context.voice = ''; }
    var modal = L.Modal, torrentModal = modal && modal.opened && modal.opened() && modal.render && modal.render().find('.torrent-files').length ? modal.render()[0] : null;
    L.Player.close();
    if (torrentModal && sync.scope() === scope && !L.Player.opened() && L.Activity.active() === activity && modal.opened() && modal.render()[0] === torrentModal) modal.close();
    setTimeout(function () {
      if (sync.scope() !== scope || L.Activity.active() !== activity || L.Player.opened()) return;
      var adapter = window.HomelabOnlineResume;
      if (sameProvider && source && adapter && adapter.valid(source)) {
        if (!adapter.resume({card: (movie.name ? 'tv_' : 'movie_') + movie.id, online: Object.assign({}, source), season: context.season, episode: context.episode, position: context.position}, movie,
          function () { L.Noty.show('Источник не ответил. Выберите другой вариант'); }, {quality: context.quality, fromDuration: context.duration, cursor: cursor})) L.Noty.show('Откройте источник заново');
      } else pushPicker({component: COMPONENT, title: 'Другой источник', movie: movie}, {homelab_recovery: context});
    }, 0);
    return true;
  }
