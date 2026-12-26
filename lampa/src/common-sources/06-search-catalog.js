    // ── Search: provider catalog pages, seasons and voices ──
    function voiceSeen(source, seasonIndex, text) {
      var key = source.key + ':' + seasonIndex + ':' + voiceKey(text);
      if (voicesSeen[key]) return true;
      voicesSeen[key] = true; return false;
    }
    function enqueue(source, url, state, lane) {
      var absolute;
      try { absolute = address(url, false); } catch (_) { fallback(source); return; }
      var key = source.key + ':' + absolute;
      if (visited[key] || !live()) return;
      visited[key] = true;
      // ponytail: cap catalog traversal per provider; remaining choices stay available natively.
      if ((sourceCount[source.key] || 0) >= 32) { fallback(source, 'Другие варианты в источнике'); return; }
      sourceCount[source.key] = (sourceCount[source.key] || 0) + 1;
      pendingBy[source.key] = (pendingBy[source.key] || 0) + 1;
      (lane ? voiceQueue : queue).push({source: source, url: absolute, state: state}); pump();
    }
    function retryRezka(job, json) {
      if (job.source.key !== 'rezka' || !job.state.root || !rezkaMiss(json)) return fallback(job.source);
      var url = new URL(job.url);
      if (url.pathname !== '/lite/rezka' || url.searchParams.has('href')) return fallback(job.source);
      return rezkaEnglishTitle(movie).then(function (title) {
        if (!live()) return;
        if (!title) return fallback(job.source);
        url.searchParams.set('original_title', title);
        job.source.rezkaTitle = title;
        enqueue(job.source, url.href, {seasonIndex: 0, voice: ''});
      });
    }
    function catalog(job, text) {
      var source = job.source, state = job.state, json;
      try { json = JSON.parse(text); } catch (_) {}
      if (json && (json.rch || json.accsdb)) return retryRezka(job, json);
      var items = nodes(text, '.videos__item'), voices = nodes(text, '.videos__button');
      var files = items.filter(function (file) { return file.method === 'play' || file.method === 'call'; });
      if (files.length) {
        var active = voices.find(function (voice) { return voice.active; });
        var voice = active ? active.text : state.voice || '';
        if (voice) voiceSeen(source, state.seasonIndex, voice);
        if (state.voice && state.voice !== voice) voiceSeen(source, state.seasonIndex, state.voice);
        var matching = files.filter(function (file) { return !movie.name || Number.isInteger(file.season) && file.season >= 0 && Number.isInteger(file.episode) && file.episode > 0 && file.season === selection.season && file.episode === selection.episode; });
        var labels = {}, episodeFiles = {};
        // A rights-holder notice stands where the voice should ("Заблокировано правообладателем!"): nothing plays behind
        // it, though the page's other voices still get asked below.
        if (BLOCKED.test(voice)) matching = [];
        matching.forEach(function (file) {
          if (BLOCKED.test(file.voice_name || '') || BLOCKED.test(file.translate || '')) return;
          var index = files.indexOf(file), translate = typeof file.translate === 'string' ? file.translate.trim() : '';
          var tag = typeof file.voice_name === 'string' ? file.voice_name.trim() : '';
          var nativeVoice = voice || tag, identityVoice = UNNAMED;
          var row = {kind: 'online', provider: source.key, providerName: source.name, seasonIndex: state.seasonIndex,
            qualities: listedQualities(voice ? Object.assign({}, file, {voice_name: voice}) : file), listed: hasHeights(file), subtitles: onlineSubtitles(file)};
          if (source.rezkaTitle) row.rezkaTitle = source.rezkaTitle;
          var qualities = row.qualities.join(',');
          var tech = voiceTech([voice, tag, translate, file.text].join(' '));
          if (!row.qualities.length && tech.height) row.qualities.push(tech.height);
          row.available = row.qualities.slice();
          row.claimed = row.qualities[0] || 0;
          // Native voice buttons select a page. Each file on it can still have its own translation.
          var names = movie.name ? [episodeVoice(nativeVoice, translate), tag] : [voice, translate, file.text, tag];
          // "Не требуется" alone does not establish either the audio language or the original.
          var original = movie.original_language === 'ru' && [voice, tag, translate, file.text].some(function (name) { return voiceText(normalized(name)) === 'не требуется'; }) &&
            [file.audio_language, file.audio, voice, tag, translate].some(function (value) { return /^(?:ru|rus|рус|русский|russian)$/.test(normalized(value)); });
          if (original) names.unshift('Оригинал · Русский');
          names.some(function (name) {
            if (!name || ITEM_TAG.test(name)) return false;
            var canon = canonVoice(name);
            if (!canon.key && !canon.subs && !canon.lang) return false;
            if (!movie.name && (namesFilm(name) || titleLike(voiceText(normalized(name))))) return false;
            identityVoice = name; row.canon = canon; return true;
          });
          row.canon = Object.assign(row.canon || {key: '', label: UNNAMED, subs: false}, tech);
          row.key = source.key + ':' + state.seasonIndex + ':' + index + ':' + nativeVoice + ':' + identityVoice + ':' + row.qualities.join(',');
          row.factVoice = movie.name ? episodeFactVoice(nativeVoice, translate) : (translate || file.text || '').slice(0, 200);
          var url = typeof file.url === 'string' ? file.url : '';
          if (movie.name) {
            // Keep the original quality signature even if a probe corrects the displayed heights.
            row.match = {episode: true, url: url, voice_name: nativeVoice, translate: translate, qualities: qualities};
            // If one identical sibling disappears before draw, its survivor is not a safe fallback.
            var signature = JSON.stringify([nativeVoice, translate, qualities]);
            if (episodeFiles[signature]) episodeFiles[signature].requireUrl = row.match.requireUrl = true;
            episodeFiles[signature] = row.match;
          } else {
            // Lampac replaces labels containing a resolution with the movie title before draw().
            var filmText = /\d+p/i.test(file.text) || file.text === 'По умолчанию' ? movie.title : file.text;
            row.tag = tag && tag !== identityVoice ? tag : '';
            row.match = {index: index, count: files.length, url: url, text: filmText || '', translate: translate, voice_name: nativeVoice};
          }
          var label = identityVoice + (row.tag ? ' · ' + row.tag : '');
          labels[label] = (labels[label] || 0) + 1;
          row.voice = labels[label] > 1 ? label + ' · вариант ' + labels[label] : label;
          row.identityVoice = identityVoice;
          if (add(row)) probeable(row, file.method === 'play' ? topStream(file, row.claimed) : file.url);
        });
        if (!matching.length && !voices.length) fallback(source, 'Уточнить серию в источнике');
        voices.forEach(function (choice) { if (!choice.active && choice.url && choice.text && !voiceSeen(source, state.seasonIndex, choice.text)) enqueue(source, choice.url, {seasonIndex: state.seasonIndex, voice: choice.text}, 1); });
      } else {
        var folders = items.filter(function (item) { return item.method === 'link' && !item.similar; });
        var selected = folders.findIndex(function (folder) {
          var number = Number.isInteger(folder.season) ? folder.season : (String(folder.text).match(/\d+/) || [])[0];
          return number != null && +number === selection.season;
        });
        if (selected < 0 && folders.length === 1 && (!movie.name || selection.season === 1)) selected = 0;
        if (selected >= 0) enqueue(source, folders[selected].url, {seasonIndex: selected, voice: state.voice});
        else fallback(source, movie.name ? 'Уточнить сезон в источнике' : 'Выбрать фильм в источнике');
      }
    }
    var discoveryDone = false;
    function settle() {
      self.onlinePending = live() && (!discoveryDone || running > 0 || queue.length > 0 || voiceQueue.length > 0);
      // A provider has answered once none of its catalog pages is queued or running.
      var keys = Object.keys(discovered); self.providers = {total: keys.length, done: keys.filter(function (key) { return !pendingBy[key]; }).length};
      probeNext(); notify();
    }
    function firstFree(list) { for (var i = 0; i < list.length; i++) if ((runningBy[list[i].source.key] || 0) < 2) return i; return -1; }
    function pump() {
      if (!live()) return;
      while (running < CATALOG_PARALLEL && (queue.length || voiceQueue.length)) {
        if (preparing && preparedPages >= 2) break;
        if (Date.now() >= deadline) { queue.splice(0).concat(voiceQueue.splice(0)).forEach(function (job) { pendingBy[job.source.key]--; failedProviders[job.source.key] = true; fallback(job.source, 'Другие варианты в источнике'); }); break; }
        // At most two pages per provider at once, so one slow provider cannot hold every slot.
        var list = queue, index = firstFree(queue);
        if (index < 0) { list = voiceQueue; index = firstFree(voiceQueue); }
        if (index < 0) break;
        (function (job) {
          if (preparing) preparedPages++;
          var key = job.source.key; running++; runningBy[key] = (runningBy[key] || 0) + 1;
          always(request(job.url, false, 0, key).then(function (text) { return catalog(job, text); }).catch(function () { if (live()) { failedProviders[key] = true; fallback(job.source); } }), function () { running--; runningBy[key]--; pendingBy[key]--; pump(); settle(); });
        })(list.splice(index, 1)[0]);
      }
      settle();
    }
    function sources(rows) {
      (Array.isArray(rows) ? rows : []).forEach(function (source) {
        var key = String(source.balanser || source.name && source.name.split(' ')[0] || '').toLowerCase();
        if (!/^[a-z0-9_.-]{1,80}$/i.test(key) || discovered[key] || source.show === false || !source.url) return;
        discovered[key] = true;
        var value = {key: key, name: String(source.name || key).replace(/\s*~.*$/, '').replace(/\s+-\s+(?:\d{3,4}p|4k|uhd|hd)$/i, '') || key};
        // Zetflix opens a browser to resolve movie streams even for a catalog request.
        if (key === 'zetflix' && !movie.name) { fallback(value, 'Открыть в источнике'); return; }
        try { enqueue(value, address(source.url, true), {root: true, seasonIndex: 0, voice: ''}); } catch (_) { fallback(value); }
      });
    }
    function poll(memkey, seen) {
      // The live window starts with polling itself, as in native Lampac, not when the picker opened.
      if (preparing && pollUntil) { pendingPoll = function () { poll(memkey, seen); }; return; }
      if (!pollUntil) pollUntil = Date.now() + 15000;
      request(server('/lifeevents').href + '&memkey=' + encodeURIComponent(memkey) + '&seen=' + seen, true, 4000).then(function (text) {
        var json = JSON.parse(text); sources(json.online);
        if (!json.ready && Date.now() < pollUntil) later(function () { poll(memkey, (json.online || []).length); }, 750);
        else { discoveryDone = true; settle(); }
      }).catch(function () { if (Date.now() < pollUntil) later(function () { poll(memkey, seen); }, 1000); else { discoveryDone = true; self.errors.push('Не все онлайн-источники ответили'); settle(); } });
    }
    function online() {
      request(server('/lite/events').href + '&life=true', true).then(function (text) {
        var data = JSON.parse(text);
        if (data.life && data.memkey) poll(data.memkey, 0);
        else { sources(data); discoveryDone = true; settle(); }
      }).catch(function () { discoveryDone = true; self.errors.push('Онлайн-поиск недоступен'); settle(); });
    }
    function torrents() {
      if (options.torrents === false || !L.Storage.field('parser_use') || window.lampa_settings && window.lampa_settings.torrents_use === false) return;
      parserOwner = self; parserPending = true; self.torrentPending = true;
      function done(result, failed) {
        if (!live() || parserOwner !== self || !parserPending) return;
        parserPending = false; clearTimeout(parserTimer);
        if (failed) self.errors.push(NO_TORRENTS);
        (result && Array.isArray(result.Results) ? result.Results : []).forEach(function (release) {
          var magnet = release.MagnetUri || release.Link;
          if (!magnet || typeof release.Title !== 'string' || movie.name && !covers(release, selection)) return;
          var described = describeRelease(release);
          var row = {key: 'torrent:' + (release.hash || magnet), kind: 'torrent', voice: described.title, providerName: release.Tracker || 'Торрент', qualities: listedQualities(release), release: release, described: described,
            canon: described.voices.length ? canonVoice(described.voices[0]) : {key: '', label: described.title, subs: false}};
          var lookupKey = releaseKey(release);
          row.soundWarning = voiceTech(releaseFields(release.Title, true)).warning;
          var cached = cachedVoices(lookupKey);
          if (cached) applyReleaseVoices(row, cached);
          if (voiceBusy && voiceBusy === lookupKey) row.voiceProbe = 'pending';
          add(row);
        });
        self.torrentPending = false; notify();
      }
      parserTimer = setTimeout(function () { if (live() && parserOwner === self && parserPending) { L.Parser.clear(); done(null, true); } }, 45000);
      var name = movie.title || movie.name || '', original = movie.original_title || movie.original_name || name;
      try { L.Parser.get({movie: movie, search: original, search_one: name, search_two: original, page: 1}, function (json) { done(json); }, function () { done(null, true); }); }
      catch (_) { done(null, true); }
    }
    this.cancel = function () {
      if (alive && started && (self.onlinePending || self.torrentPending)) self.interrupted = true;
      voiceEnabled = false;
      alive = false; timers.forEach(clearTimeout); clearTimeout(parserTimer); requests.forEach(function (abort) { abort.abort(); }); queue = []; voiceQueue = []; probeQueue = [];
      if (parserOwner === self && parserPending) L.Parser.clear();
      if (parserOwner === self) parserOwner = null;
      parserPending = false;
      self.onlinePending = false; self.torrentPending = false;
    };
    // Returning from playback leaves a cancelled catalog on screen. Enable manual checks
    // on those rows without waking its old requests, timers or probes.
    var voiceBusy = '', voiceEnabled = true, autoOwners = [], autoTimer, autoAbort;
    var batch = null, attempted = 0;
    function releaseKey(release) {
      var hash = magnetKey(voiceLink(release));
      return hash && hash + (movie.name ? ':' + selection.season + ':' + selection.episode : ':movie');
    }
    this.resumeVoices = function () { voiceEnabled = true; };
    // Only an explicit expansion can start the batch. A redraw, prefetch or
    // collapse/reopen cannot replenish its three-slot budget.
    this.autoVoices = function (owner, enabled, rows) {
      var index = autoOwners.findIndex(function (entry) { return entry.owner === owner; });
      if (enabled) autoOwners[index < 0 ? autoOwners.length : index] = {owner: owner, rows: rows || self.rows};
      if (!enabled && index >= 0) autoOwners.splice(index, 1);
      if (!autoOwners.length) {
        clearTimeout(autoTimer); autoTimer = null;
        if (autoAbort) autoAbort.abort();
      } else scheduleVoice();
    };
    this.voiceProgress = function () {
      if (!autoOwners.length || !batch) return {done: 0, total: 0};
      return {done: attempted - (autoAbort ? 1 : 0), total: batch.length};
    };
    function inSection(row) {
      return autoOwners.some(function (entry) { return entry.rows.indexOf(row) >= 0; });
    }
    function scheduleVoice() {
      if (!voiceEnabled || !autoOwners.length || voiceBusy || autoTimer || self.torrentPending || staging || scope !== sync.scope()) return;
      if (!batch) {
        var seen = {};
        batch = self.rows.filter(function (row) {
          if (!canReadVoices(row) || !inSection(row) || row.voiceProbe || row.described.voices.length) return false;
          var key = releaseKey(row.release);
          if (seen[key]) return false;
          seen[key] = true; return true;
        }).sort(compareRows).slice(0, 3);
      }
      if (attempted >= batch.length) return;
      autoTimer = setTimeout(function () {
        autoTimer = null;
        if (!voiceEnabled || !autoOwners.length || scope !== sync.scope() || voiceBusy) return;
        while (attempted < batch.length) {
          var row = batch[attempted++];
          if (inSection(row) && !row.voiceProbe && !row.described.voices.length && self.voices(row, true)) return;
        }
        changed(self);
      }, 350);
    }
    this.voices = function (row, automatic) {
      var key = row && row.release && releaseKey(row.release);
      if (!key || !voiceEnabled || scope !== sync.scope() || voiceBusy) return false;
      function matches(entry) { return entry.release && releaseKey(entry.release) === key; }
      row = self.rows.find(matches);
      if (!row || !canReadVoices(row)) return false;
      var release = row.release, link = voiceLink(release);
      function updateRows(state, value) {
        var rows = self.rows.concat(staging || []);
        if (rows.indexOf(row) < 0) rows.push(row);
        rows.forEach(function (entry) {
          if (!matches(entry)) return;
          if (value) applyReleaseVoices(entry, value);
          else entry.voiceProbe = state;
        });
      }
      var cached = cachedVoices(key);
      if (cached) { updateRows('done', cached); changed(self); scheduleVoice(); return true; }
      var abort = Abort(), timer = setTimeout(function () { abort.abort(); }, 90000), url = new URL('/homelab-media/voices', window.location.href);
      url.searchParams.set('link', link); url.searchParams.set('title', String(release.Title).slice(0, 150));
      if (movie.name) {
        url.searchParams.set('season', selection.season);
        url.searchParams.set('episode', selection.episode);
      }
      if (automatic) autoAbort = abort;
      voiceBusy = key; updateRows('pending'); requests.push(abort);
      function strings(list) { return list.filter(function (item) { return typeof item === 'string' && item.trim(); }).slice(0, 24); }
      function finish(data) {
        voiceBusy = ''; autoAbort = null; clearTimeout(timer); requests = requests.filter(function (entry) { return entry !== abort; });
        if (!voiceEnabled || scope !== sync.scope() || automatic && !autoOwners.length) { updateRows(''); return; }
        if (data && Number.isInteger(data.file_id) && Array.isArray(data.voices) && Array.isArray(data.languages)) {
          var tracks = Array.isArray(data.tracks) ? data.tracks.filter(function (tag) {
            return tag && typeof tag.title === 'string' && typeof tag.language === 'string';
          }).slice(0, 48) : strings(data.languages).map(function (language) { return {language: language}; });
          var value = {at: Date.now(), voices: strings(data.voices), tracks: tracks};
          var keys = Object.keys(releaseVoiceCache);
          if (keys.length >= 128) delete releaseVoiceCache[keys[0]];
          releaseVoiceCache[key] = value;
          updateRows('done', value);
        } else updateRows('failed');
        changed(self); scheduleVoice();
      }
      // Old TV fetch implementations ignore abort, so settle synchronously and ignore late answers.
      abort.signal.addEventListener('abort', function () { finish(null); }, {once: true});
      sourceFetch(url.href, {signal: abort.signal, credentials: 'same-origin', cache: 'no-store', headers: {'X-Homelab-Voices': '1'}}).then(function (response) {
        if (!response.ok) throw new Error('voices');
        return response.text().then(function (text) { return JSON.parse(text); });
      }).catch(function () { return null; }).then(function (data) { if (!abort.signal.aborted) finish(data); });
      changed(self);
      return true;
    };
    this.activate = function () {
      if (!preparing || !live()) return;
      preparing = false; deadline = Date.now() + 60000;
      torrents();
      if (pendingPoll) { pollUntil = 0; pendingPoll(); pendingPoll = null; }
      pump();
    };
    this.start = function () {
      started = true;
      loadFacts();
      var kept = !options.fresh && cachedSearch(cacheKey);
      if (kept) {
        self.cachedAt = kept.at; self.rows = kept.rows.slice();
        if (Date.now() - kept.at < (kept.retrySoon ? RETRY : SEARCH_FRESH)) {
          probeUrls = kept.urls;
          self.rows.forEach(function (row) {
            var target = probeUrls[row.key];
            if (row.unavailable && target && !probeCached(target.key)) row.unavailable = false;
          });
          discoveryDone = true; self.onlinePending = false; self.torrentPending = false; changed(self); return;
        }
        // Keep the entire old list stable until both lanes settle, including its focused source.
        staging = []; previousUrls = kept.urls;
      }
      if (options.known) { stale = options.known.rows; self.rows = stale.slice(); probeUrls = Object.assign({}, options.known.urls); }
      if (!preparing) torrents();
      // External ids are remembered per card; with one id already known the wait is short.
      var idKey = (movie.name ? 'tv:' : 'movie:') + movie.id, ids = Promise.resolve();
      function applyIds(data) { ['imdb_id', 'kinopoisk_id', 'tmdb_id'].forEach(function (key) { if (!movie[key] && (typeof data[key] === 'string' || Number.isInteger(data[key]))) movie[key] = data[key]; }); }
      if (idsCache[idKey]) applyIds(idsCache[idKey]);
      if (!movie.imdb_id || !movie.kinopoisk_id) ids = request(server('/externalids').href + '&id=' + encodeURIComponent(movie.id) + '&serial=' + (movie.name ? 1 : 0), false, movie.imdb_id || movie.kinopoisk_id ? 1500 : 4000).then(function (text) {
        var data = JSON.parse(text); if (data && typeof data === 'object') { idsCache[idKey] = data; applyIds(data); }
      }).catch(function () {});
      ids.then(function () { if (live()) online(); }); notify();
    };
  }
