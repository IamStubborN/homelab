    // Keep successful metadata in memory only. Menu entries, renderers,
    // preparation status and track choices always belong to one playback.
    var trackCache = new Map();

    function rememberTracks(key, data, ttl) {
      if (trackCache.size >= 60) trackCache.delete(trackCache.keys().next().value);
      trackCache.set(key, {data: data, expires: Date.now() + ttl});
    }

    function cancelLookups(state) {
      Object.keys(state.lookups || {}).forEach(function (name) { state.lookups[name].cancel(); });
    }

    function lookupTracks(state, name, url, accept) {
      var controller = new AbortController(), timer, retry;
      var key = state.fileKey && state.fileKey + ':' + name;
      var cached = key && trackCache.get(key);
      var job = state.lookups[name] = {cancel: cancel};
      function current() {
        return active === state && state.work === Lampa.Player.playdata() && state.lookups[name] === job;
      }
      function cancel() {
        clearTimeout(timer);
        clearTimeout(retry);
        delete state.lookups[name];
        controller.abort();
      }
      function failure(reason) {
        if (!current()) return;
        cancel();
        state.failures[name] = function () { lookupTracks(state, name, url, accept); };
        report(name === 'probe' ? 'gst-probe-failed' : name === 'embedded' ? 'ass-lookup-failed' : 'audio-lookup-failed',
          {reason: reason}, state.work);
        updateTrackMenu(state);
      }
      function request(attempt, busy) {
        if (!current()) return;
        timer = setTimeout(function () { failure('Timeout'); }, name === 'tracks' ? 60000 : 90000);
        audioFetch(url, {signal: controller.signal}).then(function (response) {
          if (!current()) return;
          // The sidecar can still be fetching the torrent's file list.
          if ((response.status === 429 || name === 'embedded' && response.status === 503) && busy > 0) {
            clearTimeout(timer);
            retry = setTimeout(function () { request(attempt, busy - 1); }, 5000);
            return;
          }
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.json().then(function (data) {
            if (!current()) return;
            clearTimeout(timer);
            accept(data);
            if (name === 'tracks' && data.pending) {
              if (attempt >= 20) return failure('Incomplete');
              retry = setTimeout(function () { request(attempt + 1, 1); }, 2000);
              return;
            }
            if (key) rememberTracks(key, data, 300000);
            delete state.lookups[name];
            updateTrackMenu(state);
          });
        }).catch(function (error) { failure(error.message); });
      }
      if (cached && cached.expires > Date.now()) {
        delete state.lookups[name];
        return accept(cached.data);
      }
      request(1, name === 'embedded' ? 3 : name === 'tracks' ? 1 : 0);
    }

    function retryTracks(work) {
      var state = active;
      if (!state || state.online || state.work !== work || Lampa.Player.playdata() !== work) return false;
      var failures = state.failures;
      state.failures = {};
      Object.keys(failures).forEach(function (name) { failures[name](); });
      updateTrackMenu(state);
      return Boolean(Object.keys(failures).length);
    }

    function embeddedAudio(data) {
      var tracks = data.Tracks || (data.tracks || []).map(function (track) {
        return {Type: track.type, Index: track.index === undefined ? 0 : track.index, Title: track.title, Language: track.language, Channels: track.channels, IsAAC: track.isAAC};
      });
      return tracks.filter(function (track) {
        return track.Type === 'audio' && Number.isInteger(track.Index) && track.Index >= 0;
      }).map(function (track) {
        return {
          index: track.Index, language: track.Language, gstTitle: track.Title || '',
          label: plain(track.Title || ('Audio ' + (track.Index + 1))),
          aac: Boolean(track.IsAAC), extra: {channels: track.Channels}
        };
      });
    }

    function externalAudio(data, base) {
      return (data.tracks || []).filter(function (track) {
        return Number.isInteger(track.file) && Number.isInteger(track.stream);
      }).map(function (track) {
        return {
          external: true, key: track.file + ':' + track.stream,
          url: base + track.file + '/' + track.stream + '/aac/audio.m3u8',
          codecs: EXTERNAL_CODECS,
          language: track.language, gstTitle: track.title || '', location: track.location || '', sourceCodec: track.codec || '',
          label: plain((track.title || track.location || 'Audio') + ' (внешняя)'),
          extra: {channels: track.channels}
        };
      });
    }

    function installCurrent() {
      var work = Lampa.Player.playdata();
      var url = masterUrl(work);
      if (active && active.work === work && (url || active.online)) return;
      clear();
      if (!url && work) return installOnline(work);
      if (!url || typeof window.fetch !== 'function' || typeof AbortController === 'undefined') return;
      var sidecar = work.homelab_torrent_hash && Number.isInteger(work.homelab_file_index);
      var state = active = {
        work: work, store: playbackStore || profileStore(), previousTracks: work.voiceovers,
        fileKey: sidecar && work.homelab_torrent_hash + ':' + work.homelab_file_index,
        lookups: {}, failures: {}, tracks: [], embeddedProxies: {}, embeddedBroken: {},
        // Counted from the first frame: a slow torrent start keeps the window open.
        autoUntil: Infinity, opened: Date.now()
      };
      watchAudioVideo(state, Lampa.PlayerVideo.video());
      report('play-start', {audio: Number(url.searchParams.get('audio') || 0)}, work);
      var stored = state.store.get(preferenceKey, {});
      state.preferences = Object.assign({}, work.homelab_track_preferences || stored && stored[String(work.homelab_torrent_hash || work.torrent_hash)]);
      var choice = work.homelab_torrent_voice;
      if (choice && !choice.overridden && typeof choice.matches === 'function' && !(work.homelab_track_preferences && work.homelab_track_preferences.audio) &&
          choice.hash === String(work.homelab_torrent_hash || work.torrent_hash).toLowerCase()) state.voiceChoice = choice;
      work.homelab_track_preferences = state.preferences;
      var probe = new URL(url.href);
      probe.pathname = probe.pathname.replace(/(?:master|start)\.m3u8$/, 'probe');
      probe.searchParams.delete('audio');
      probe.searchParams.delete('seconds');

      var embeddedReady = false, externalReady = !sidecar;
      function publish(list) {
        // Never replace a live choice, preparation or renderer on a partial reply.
        list.forEach(function (track) {
          if (state.tracks.some(function (known) {
            return track.external ? known.key === track.key : !known.external && known.index === track.index;
          })) return;
          state.tracks.push(track);
          offerTrack(state, track);
        });
        if (!state.tracks.length) return;
        var current = selectedTrack(state, masterUrl(work) || url);
        markSelected(state);
        work.voiceovers = arrangeMenu(state);
        Lampa.PlayerPanel.setTracks(state.menu);
        updateTrackMenu(state);
        // The same studio can have both an embedded and an external
        // rendition. A partial response cannot establish a unique match.
        var preferred;
        if (state.voiceChoice) {
          if (!embeddedReady || !externalReady || state.voiceChoice.overridden || !state.autoUntil) return;
          var matches = state.tracks.filter(state.voiceChoice.matches);
          if (matches.length !== 1) return;
          preferred = matches[0];
        } else preferred = matchingTrack(state.tracks, state.preferences.audio);
        if (!preferred || preferred === current || !state.autoUntil) return;
        if (Date.now() < state.autoUntil) {
          state.autoNotice = preferred;
          selectTrack(state, preferred, true);
        } else lateTrack(state, preferred);
      }
      lookupTracks(state, 'probe', probe.href, function (data) {
        var tracks = embeddedAudio(data);
        if (!tracks.length) throw new Error('Empty GST audio list');
        embeddedReady = true;
        publish(tracks);
      });
      ownStream(state, masterUrl(work) || url);
      if (!sidecar) return;
      var base = '/homelab-media/' + encodeURIComponent(work.homelab_torrent_hash) + '/';
      var file = new URL(base + work.homelab_file_index + '/', window.location.href).href;
      lookupTracks(state, 'tracks', file + 'tracks', function (data) {
        externalReady = !data.pending;
        publish(externalAudio(data, base));
        installAss(state, data);
      });
      if (assSupported()) lookupTracks(state, 'embedded', file + 'embedded', function (data) { installEmbedded(state, data); });
    }

