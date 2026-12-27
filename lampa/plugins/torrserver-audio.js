// Built by tools/build.cjs from src/torrserver-audio: edit the sources there and rebuild.
// Isolated browser playback and track preferences for Lampac GStreamer.
(function (setTimeout, clearTimeout) {
  'use strict';

  function installGstAudio() {
    if (Lampa.HomelabGstAudio || !Lampa.Player || !Lampa.PlayerVideo || !Lampa.PlayerPanel) return;
    var active = null;
    var boot = window.homelabBootstrap;
    var monitor = boot && boot.monitor && boot.monitor('torrserver-audio');
    if (monitor) { setTimeout = monitor.setTimeout; clearTimeout = monitor.clearTimeout; }
    var audioFetch = monitor ? monitor.fetch : function (url, options) { return window.fetch(url, options); };
    var pausedWork = null;
    var preferenceKey = 'homelab_gst_track_preferences';
    var phaseListeners = [];
    var retryWork = null;
    function phase(name, work) {
      phaseListeners.slice().forEach(function (fn) { try { fn({type: name, work: work}); } catch (_) {} });
    }

    // Playback events for `docker logs lampa-media`: a page session, the
    // torrent hash prefix, the file and the position, never a URL's query.
    // Repeats within a few seconds and bursts are counted, not sent, and a
    // failed report never reaches playback.
    var LOG_REPEAT_MS = 5000;
    var LOG_PER_MINUTE = 30;
    var NOTABLE_HLS = /Load(Error|TimeOut)$|^buffer(Stalled|Append|Full)Error$|ParsingError$/;
    var logSession = Math.random().toString(36).slice(2, 10);
    var logRecent = {};
    var logWindow = 0;
    var logCount = 0;
    var logDropped = 0;

    // A full torrent hash shortens to the prefix every event carries.
    function shortHashes(text) {
      return text.replace(/[0-9a-f]{40}/gi, function (hash) { return hash.slice(0, 8); });
    }

    function logText(value) {
      // A message may quote a URL whose query carries a token.
      return shortHashes(String(value).replace(/\?\S*/g, '')).slice(0, 160);
    }

    function logPath(url) {
      if (!url) return null;
      try { return shortHashes(new URL(url, window.location.href).pathname).slice(0, 160); } catch (error) { return null; }
    }

    function report(name, fields, work) {
      try {
        if (typeof window.fetch !== 'function') return;
        var event = {e: name};
        Object.keys(fields || {}).forEach(function (key) {
          var value = fields[key];
          if (value === undefined || value === null || value === '') return;
          event[key] = typeof value === 'number' || typeof value === 'boolean' ? value : logText(value);
        });
        work = work || (active && active.work) || Lampa.Player.playdata();
        // Attribute only the explicit online selection. A proxy URL cannot identify a provider.
        if (name === 'online-hls-failed' || (name === 'playback-stall' && work && work.homelab_online)) {
          var provider = work && work.homelab_online && work.homelab_online.provider;
          event.provider = typeof provider === 'string' && /^[a-z0-9][a-z0-9_.-]{0,39}$/i.test(provider) ? provider.toLowerCase() : '?';
        }
        var hash = work && (work.homelab_torrent_hash || work.torrent_hash);
        if (hash) event.h = String(hash).slice(0, 8);
        if (work && Number.isInteger(work.homelab_file_index)) event.f = work.homelab_file_index;
        // Each HLS instance terminates once and alerts fire on state transitions.
        // Two separate starts can fail identically within the repeat window.
        var key = event.provider ? null : JSON.stringify(event);
        var now = Date.now();
        if (now - logWindow >= 60000) {
          logWindow = now;
          logCount = 0;
          Object.keys(logRecent).forEach(function (old) { if (now - logRecent[old] >= LOG_REPEAT_MS) delete logRecent[old]; });
        }
        if ((key && now - (logRecent[key] || -Infinity) < LOG_REPEAT_MS) || logCount >= LOG_PER_MINUTE) { logDropped++; return; }
        logCount++;
        if (key) logRecent[key] = now;
        var video = Lampa.PlayerVideo.video();
        if (video && isFinite(video.currentTime)) event.t = Math.round(video.currentTime * 10) / 10;
        event.s = logSession;
        if (logDropped) { event.dropped = logDropped; logDropped = 0; }
        window.fetch(new URL('/homelab-media/log', window.location.href).href, {
          method: 'POST', body: JSON.stringify(event), keepalive: true, credentials: 'omit',
          headers: {'Content-Type': 'application/json'}
        }).catch(function () {});
      } catch (error) {}
    }

    // The stream on screen whose player can choose its own quality: {work, automatic(), release()}.
    // dash.js and hls.js set it when they open a stream; 02-quality-button.js reads it.
    var adaptive = null;

    // ── DASH: automatic quality ──
    // Lampa turns dash.js bitrate adaptation off before it opens a stream, so playback never leaves the
    // lowest rendition (360p of a 1080p film). Keep it on until the viewer picks a quality: Lampa's menu
    // then replaces autoSwitchBitrate with false, and that choice wins.
    // InsufficientBufferRule compares the buffer with the segment length: Lift's 10 s segments look like
    // an empty buffer to it, and it holds the lowest rendition on a 14 Mbit/s link. The other rules stay.
    function automaticDash(player) {
      var initialize = player.initialize, select = player.setQualityFor;
      function abr() { return player.getSettings().streaming.abr; }
      function release() { abr().autoSwitchBitrate = {audio: true, video: true}; }
      player.initialize = function () {
        release();
        abr().additionalAbrRules.insufficientBufferRule = false;
        adaptive = {work: Lampa.Player.playdata(), release: release, automatic: function () {
          var auto = abr().autoSwitchBitrate;
          return !!(auto && auto.video);
        }};
        return initialize.apply(player, arguments);
      };
      // Replace what is buffered: a lower choice would otherwise wait for up to a minute of the old picture.
      player.setQualityFor = function (type, index) { return select.call(player, type, index, true); };
      return player;
    }

    function installDashQuality() {
      var dash = window.dashjs;
      if (!dash || typeof dash.MediaPlayer !== 'function' || dash.homelabQuality) return;
      function MediaPlayer() {
        var factory = dash.MediaPlayer.apply(this, arguments);
        return Object.assign({}, factory, {create: function () { return automaticDash(factory.create.apply(factory, arguments)); }});
      }
      Object.assign(MediaPlayer, dash.MediaPlayer);
      window.dashjs = Object.assign({}, dash, {MediaPlayer: MediaPlayer, homelabQuality: true});
    }

    installDashQuality();
    // ── HLS: MP4 fragment surgery, retrying and audio/subtitle loaders for hls.js ──
    var MP4_CONTAINERS = {moov: 1, trak: 1, mdia: 1, minf: 1, stbl: 1, mvex: 1, moof: 1, traf: 1};

    function mp4Boxes(view, start, end) {
      var boxes = [];
      for (var offset = start; offset + 8 <= end;) {
        var size = view.getUint32(offset);
        if (size < 8 || offset + size > end) throw new Error('Invalid MP4 box');
        boxes.push({
          type: String.fromCharCode(view.getUint8(offset + 4), view.getUint8(offset + 5), view.getUint8(offset + 6), view.getUint8(offset + 7)),
          start: offset, end: offset + size
        });
        offset += size;
      }
      return boxes;
    }

    function mp4Child(view, box, path) {
      var current = box;
      for (var i = 0; current && i < path.length; i++) {
        current = mp4Boxes(view, current.start + 8, current.end).filter(function (child) { return child.type === path[i]; })[0];
      }
      return current || null;
    }

    function mp4TrackId(view, box) {
      if (box.type === 'trex') return view.getUint32(box.start + 12);
      var header = mp4Child(view, box, [box.type === 'trak' ? 'tkhd' : 'tfhd']);
      if (!header) return null;
      var version = view.getUint8(header.start + 8);
      return view.getUint32(header.start + 12 + (header.type === 'tkhd' ? (version === 1 ? 16 : 8) : 0));
    }

    function mp4AudioTrackId(bytes) {
      var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      var moov = mp4Boxes(view, 0, view.byteLength).filter(function (box) { return box.type === 'moov'; })[0];
      var trak = moov && mp4Boxes(view, moov.start + 8, moov.end).filter(function (box) {
        var handler = box.type === 'trak' && mp4Child(view, box, ['mdia', 'hdlr']);
        return handler && String.fromCharCode.apply(null, bytes.subarray(handler.start + 16, handler.start + 20)) === 'soun';
      })[0];
      return trak ? mp4TrackId(view, trak) : null;
    }

    // GStreamer muxes the selected embedded audio into every main fragment.
    // With an external rendition the main stream must be video-only, or
    // hls.js keeps both audio tracks in the media element.
    function mp4WithoutTrack(bytes, id) {
      var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      function removable(box) {
        return (box.type === 'trak' || box.type === 'traf' || box.type === 'trex') && mp4TrackId(view, box) === id;
      }
      function rebuild(box) {
        if (!MP4_CONTAINERS[box.type]) return [bytes.subarray(box.start, box.end)];
        var parts = [];
        var removed = 0;
        mp4Boxes(view, box.start + 8, box.end).forEach(function (child) {
          if (removable(child)) removed += child.end - child.start;
          else parts.push.apply(parts, rebuild(child));
        });
        if (!removed && box.type !== 'moof') return [bytes.subarray(box.start, box.end)];
        // A smaller moof moves its mdat: trun data offsets are moof-relative.
        if (box.type === 'moof' && removed) parts = parts.map(function (part) { return shiftedTraf(part, removed); });
        var header = new Uint8Array(8);
        new DataView(header.buffer).setUint32(0, 8 + parts.reduce(function (sum, part) { return sum + part.byteLength; }, 0));
        header.set(bytes.subarray(box.start + 4, box.start + 8), 4);
        return [header].concat(parts);
      }
      var parts = [];
      mp4Boxes(view, 0, view.byteLength).forEach(function (box) { parts.push.apply(parts, rebuild(box)); });
      var output = new Uint8Array(parts.reduce(function (sum, part) { return sum + part.byteLength; }, 0));
      var offset = 0;
      parts.forEach(function (part) { output.set(part, offset); offset += part.byteLength; });
      return output;
    }

    function shiftedTraf(part, removed) {
      var view = new DataView(part.buffer, part.byteOffset, part.byteLength);
      if (mp4Boxes(view, 0, part.byteLength)[0].type !== 'traf') return part;
      var copy = part.slice();
      var copyView = new DataView(copy.buffer);
      mp4Boxes(copyView, 8, copy.byteLength).forEach(function (child) {
        var flags = copyView.getUint32(child.start + 8) & 0xffffff;
        // Only moof-relative trun offsets survive removing a sibling traf.
        if (child.type === 'tfhd' && (!(flags & 0x020000) || flags & 0x000001) ||
            child.type === 'trun' && !(flags & 0x000001)) {
          throw new Error('Unsupported fragment layout');
        }
        if (child.type === 'trun') copyView.setInt32(child.start + 16, copyView.getInt32(child.start + 16) - removed);
      });
      return copy;
    }

    function transformingLoader(BaseLoader, transform) {
      function Loader(config) { this.inner = new BaseLoader(config); }
      ['stats', 'context'].forEach(function (name) {
        Object.defineProperty(Loader.prototype, name, {get: function () { return this.inner[name]; }});
      });
      Loader.prototype.load = function (context, config, callbacks) {
        var inner = this.inner;
        this.inner.load(context, config, Object.assign({}, callbacks, {
          onSuccess: function (response, stats, loaderContext, networkDetails) {
            try { response = transform(context, response); }
            catch (error) {
              return callbacks.onError({code: 0, text: 'Homelab audio: ' + error.message}, loaderContext, networkDetails, stats || inner.stats);
            }
            callbacks.onSuccess(response, stats, loaderContext, networkDetails);
          }
        }));
      };
      Loader.prototype.abort = function () { this.inner.abort(); };
      Loader.prototype.destroy = function () { this.inner.destroy(); };
      Loader.prototype.getCacheAge = function () { return this.inner.getCacheAge ? this.inner.getCacheAge() : null; };
      Loader.prototype.getResponseHeader = function (name) { return this.inner.getResponseHeader ? this.inner.getResponseHeader(name) : null; };
      return Loader;
    }

    function bufferedAhead(media) {
      var ranges = media.buffered;
      var time = Number(media.currentTime) || 0;
      if (!ranges) return 0;
      for (var i = 0; i < ranges.length; i++) {
        if (ranges.start(i) <= time + 0.5 && ranges.end(i) > time) return ranges.end(i) - time;
      }
      return 0;
    }

    // The sidecar answers 503 while it encodes a segment, and a restart
    // briefly refuses connections. External audio fragments wait for it
    // longer than hls.js's shared fragment policy before failing for good.
    var AUDIO_RETRY_MS = 60000;
    var AUDIO_RETRY_DELAY_MS = 2000;
    var TRANSIENT_STATUS = {0: true, 429: true, 500: true, 502: true, 503: true, 504: true};

    function retryingLoader(BaseLoader) {
      function Loader(config) { this.config = config; this.inner = new BaseLoader(config); this.timer = null; this.stopped = false; }
      ['stats', 'context'].forEach(function (name) {
        Object.defineProperty(Loader.prototype, name, {get: function () { return this.inner[name]; }});
      });
      Loader.prototype.load = function (context, config, callbacks) {
        var self = this;
        var frag = context.frag;
        if (!frag || frag.type !== 'audio') return this.inner.load(context, config, callbacks);
        var deadline = Date.now() + AUDIO_RETRY_MS;
        function attempt() {
          self.timer = null;
          if (self.stopped) return;
          self.inner.load(context, config, Object.assign({}, callbacks, {
            onError: function (error, loaderContext, networkDetails, stats) {
              if (!self.stopped && error && TRANSIENT_STATUS[error.code] && Date.now() + AUDIO_RETRY_DELAY_MS < deadline) {
                // A loader is used once; hls.js keeps the first one's stats.
                var kept = self.inner.stats;
                try { self.inner.destroy(); } catch (_) {}
                self.inner = new BaseLoader(self.config);
                if (kept && kept.loading) {
                  kept.loading.start = kept.loading.first = kept.loading.end = 0;
                  kept.loaded = 0;
                  kept.aborted = false;
                  kept.retry = (kept.retry || 0) + 1;
                  self.inner.stats = kept;
                }
                self.timer = setTimeout(attempt, AUDIO_RETRY_DELAY_MS);
                return;
              }
              callbacks.onError(error, loaderContext, networkDetails, stats);
            }
          }));
        }
        attempt();
      };
      Loader.prototype.abort = function () { this.stopped = true; clearTimeout(this.timer); this.inner.abort(); };
      Loader.prototype.destroy = function () { this.stopped = true; clearTimeout(this.timer); this.inner.destroy(); };
      Loader.prototype.getCacheAge = function () { return this.inner.getCacheAge ? this.inner.getCacheAge() : null; };
      Loader.prototype.getResponseHeader = function (name) { return this.inner.getResponseHeader ? this.inner.getResponseHeader(name) : null; };
      return Loader;
    }

    function hlsQuoted(value) {
      return String(value || '').replace(/["\r\n]/g, ' ').trim();
    }

    // The sidecar encodes external audio to AAC from the playback position.
    var EXTERNAL_CODECS = 'mp4a.40.2';
    var AUDIO_CODEC = /^(mp4a|ac-3|ec-3|opus|flac|mp3)/i;

    function withExternalAudio(text, external) {
      var media = '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="homelab-external",NAME="' + (hlsQuoted(external.name) || 'External') + '"' +
        (hlsQuoted(external.language) ? ',LANGUAGE="' + hlsQuoted(external.language) + '"' : '') +
        ',DEFAULT=YES,AUTOSELECT=YES,URI="' + external.url + '"';
      var inserted = false;
      return String(text).split(/\r?\n/).map(function (line) {
        if (line.indexOf('#EXT-X-STREAM-INF:') !== 0) return line;
        line = line.replace(/,AUDIO="[^"]*"/, '').replace(/:AUDIO="[^"]*",?/, ':') + ',AUDIO="homelab-external"';
        // The audio SourceBuffer is created from CODECS, not from the init segment.
        line = line.replace(/CODECS="([^"]*)"/, function (all, list) {
          return 'CODECS="' + list.split(',').map(function (codec) { return codec.trim(); }).filter(function (codec) {
            return codec && !AUDIO_CODEC.test(codec);
          }).concat(external.codecs || EXTERNAL_CODECS).join(',') + '"';
        });
        if (inserted) return line;
        inserted = true;
        return media + '\n' + line;
      }).join('\n');
    }

    function externalAudioLoaders(config, BaseLoader, external) {
      var audioTrack = null;
      config.pLoader = transformingLoader(config.pLoader || BaseLoader, function (context, response) {
        if (context.type !== 'manifest') return response;
        return Object.assign({}, response, {data: withExternalAudio(response.data, external)});
      });
      config.fLoader = transformingLoader(retryingLoader(config.fLoader || BaseLoader), function (context, response) {
        var frag = context.frag;
        if (!frag || frag.type !== 'main') return response;
        var bytes = new Uint8Array(response.data);
        if (frag.sn === 'initSegment') audioTrack = mp4AudioTrackId(bytes);
        if (audioTrack === null) return response;
        return Object.assign({}, response, {data: mp4WithoutTrack(bytes, audioTrack).buffer});
      });
    }

    // ASS signs drawn with vector shapes ({\p1}m 345 192 b ...) lose their
    // tags in Lampac's WebVTT and would show up as rows of coordinates.
    var DRAWING = /^\s*(?:[mnlbspc]\s+)*-?\d+(?:\.\d+)?(?:\s+(?:[mnlbspc]|-?\d+(?:\.\d+)?))+\s*$/i;

    function isDrawing(line) {
      // A countdown ("3 2 1 0") has numbers but no move/line/curve command.
      return DRAWING.test(line) && /(?:^|\s)[mlb](?:\s|$)/i.test(line) && (line.match(/-?\d+(?:\.\d+)?/g) || []).length >= 4;
    }

    function withoutDrawings(text) {
      return text.split(/\r?\n\r?\n/).filter(function (block) {
        var lines = block.split(/\r?\n/);
        var timing = lines.findIndex(function (line) { return line.indexOf('-->') !== -1; });
        if (timing === -1) return true;
        var payload = lines.slice(timing + 1).filter(function (line) { return line.trim(); });
        return !payload.length || !payload.every(isDrawing);
      }).map(function (block) {
        var lines = block.split(/\r?\n/);
        var timing = lines.findIndex(function (line) { return line.indexOf('-->') !== -1; });
        return timing === -1 ? block : lines.filter(function (line, index) { return index <= timing || !isDrawing(line); }).join('\n');
      }).join('\n\n');
    }

    function subtitleLoader(BaseLoader) {
      return transformingLoader(BaseLoader, function (context, response) {
        var frag = context.frag;
        if (!frag || frag.type !== 'subtitle' || typeof TextDecoder === 'undefined') return response;
        try {
          var text = typeof response.data === 'string' ? response.data : new TextDecoder('utf-8').decode(response.data);
          if (!/\d+\s+-?\d+\s+[lb]\s/i.test(text)) return response;
          var cleaned = withoutDrawings(text);
          return Object.assign({}, response, {data: typeof response.data === 'string' ? cleaned : new TextEncoder().encode(cleaned).buffer});
        } catch (error) { return response; }
      });
    }

    function installHlsResilience() {
      var BaseHls = window.Hls;
      if (!BaseHls || BaseHls.homelabResilience) return;

      // Fatal network errors are retried 2 + 4 + … + 14 s apart, then every 15 s, enough for a Lampac
      // restart or a network gap. hls.js retries inside each attempt too, so a wall-clock deadline (180 s
      // for torrents, 150 s online) is what ends a stream that does not come back.
      var RECOVERIES = 12, RELOADS = 4;
      function retryDelay(attempt) { return Math.min(attempt * 2000, 15000); }
      function policy(firstByte, total, retries) {
        return {default: {
          maxTimeToFirstByteMs: firstByte, maxLoadTimeMs: total,
          timeoutRetry: {maxNumRetry: retries, retryDelayMs: 1000, maxRetryDelayMs: 4000},
          errorRetry: {maxNumRetry: retries, retryDelayMs: 1000, maxRetryDelayMs: 4000}
        }};
      }

      // Played video hls.js may keep for seeking back. Its default is no limit: the browser then holds about
      // 150 MB of a heavy stream, too much for a TV box with 2 GB of memory.
      var BACK_BUFFER = 30;

      // A probe of a running stream, kept on Lampa's play data. Lampa and the console hold that data long after
      // the player is closed, so closing swaps the probe for its last answer and lets the hls.js instance go.
      function frozen(value) { return function () { return value; }; }
      function attachProbe(work, name, read) {
        function define(value) { Object.defineProperty(work, name, {configurable: true, writable: true, enumerable: false, value: value}); }
        try { define(read); } catch (error) { return function () {}; }
        return function () {
          try { if (work[name] === read) define(frozen(read())); } catch (error) { try { delete work[name]; } catch (e) {} }
        };
      }

      // Online streams through this Lampac (/lite/…, /proxy/…). A Lampac restart or a network gap
      // breaks their fragment loads for a minute or so, and Lampa's own hls.js setup gives up at once.
      function onlineSource(work) {
        try {
          var url = new URL(work && typeof work.url === 'string' ? work.url : '', window.location.href);
          return url.origin === window.location.origin && /^\/(?:lite|proxy)\//.test(url.pathname) ? url : null;
        } catch (error) { return null; }
      }
      // One deadline from the first recovered error: hls.js retries inside each attempt as well, so the
      // attempts alone would stretch a dead stream to many minutes. Before the first picture only two
      // attempts, so a source that never worked reaches Lampa's reserve URL quickly.
      var ONLINE_DEADLINE = 150000, ONLINE_STARTUP = 2;
      function OnlineHls(config, work) {
        var hls = new BaseHls(config), listen = hls.on.bind(hls), destroy = hls.destroy.bind(hls);
        var retries = 0, timer = null, deadline = null, disposed = false, terminated = false, started = false, outage = false;
        var lastError = null, handled = new WeakSet();
        // The quality log counts a playback only while the adaptive stream plays its top variant.
        var releaseLevels = attachProbe(work, 'homelab_levels', function () {
          var levels = hls.levels || [], top = 0, current = levels[hls.currentLevel];
          levels.forEach(function (level) { top = Math.max(top, level && level.height || 0); });
          return {top: top, current: current && current.height || 0};
        });
        function settle() { clearTimeout(deadline); deadline = null; retries = 0; outage = false; lastError = null; }
        // A buffered main fragment proves the stream is back. So does a fragment of the rendition
        // that failed: with the picture already buffered no main fragment has to follow.
        listen(BaseHls.Events.FRAG_BUFFERED, function (name, data) {
          if (!data.frag || data.frag.sn === 'initSegment' || timer !== null || terminated) return;
          var main = data.frag.type === 'main';
          if (!main && !(lastError && lastError.frag && lastError.frag.type === data.frag.type)) return;
          if (main) started = true;
          if (retries) { settle(); phase('buffered', work); }
        });
        function recover(data) {
          if (handled.has(data)) return true;
          if (disposed || terminated || !data.fatal || data.type !== BaseHls.ErrorTypes.NETWORK_ERROR || Lampa.Player.playdata() !== work) return false;
          // Video and its audio rendition come through the same Lampac; subtitles never stop the picture.
          if (data.frag && data.frag.type !== 'main' && data.frag.type !== 'audio') return false;
          if (!/^(manifest|level|frag)Load(Error|TimeOut)$/.test(data.details)) return false;
          // A restart answers nothing or 502/503/504, then 404 for a while until Lampac has loaded its
          // modules. A 404 without that outage is an expired link, and 403 stays refused.
          var status = data.response && (data.response.code || data.response.status) || 0;
          if (!status || status >= 500) outage = true;
          if (status && status !== 408 && status !== 429 && status < 500 && !(status === 404 && outage)) return false;
          if (timer !== null) { handled.add(data); return true; }
          if (retries >= (started ? RECOVERIES : ONLINE_STARTUP)) return false;
          handled.add(data);
          retries++; lastError = data;
          if (deadline === null) deadline = setTimeout(expire, ONLINE_DEADLINE);
          report('hls-recovery', {details: data.details, status: status, attempt: retries, online: true}, work);
          phase('recovering', work);
          // Links Lampac kept in memory are gone after a restart: resolve the stream again then.
          var reload = /^manifest/.test(data.details) || status === 404;
          timer = setTimeout(function () {
            timer = null;
            if (disposed || terminated || Lampa.Player.playdata() !== work) return;
            var position = hls.media && hls.media.currentTime || 0;
            if (reload) { hls.config.startPosition = position; hls.loadSource(work.url || hls.url); }
            else hls.startLoad(position);
          }, retryDelay(retries));
          return true;
        }
        // Lampa may keep this instance after a terminal error. Neither a
        // queued restart nor the outage deadline should fire again.
        function finishFailure(data) {
          terminated = true;
          clearTimeout(timer);
          timer = null;
          // Only announce the end of a recovery we actually started.
          var recovering = retries > 0;
          settle();
          if (Lampa.Player.playdata() !== work) return;
          // This HLS instance failed. Lampa can still start a reserve stream.
          var status = data.response && (data.response.code || data.response.status);
          var stage = /^(manifest|level|frag)Load(Error|TimeOut)$/.exec(data.details);
          report('online-hls-failed', {
            stage: stage ? stage[1] : 'other', buffered: started,
            status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0
          }, work);
          if (recovering) phase('failed', work);
        }
        function expire() {
          if (disposed || terminated || Lampa.Player.playdata() !== work) return;
          // Paused with frames ahead hls.js may load nothing: that is not an outage.
          if (hls.media && hls.media.paused && bufferedAhead(hls.media) >= 1) {
            deadline = setTimeout(expire, ONLINE_DEADLINE);
            return;
          }
          var error = Object.assign({}, lastError, {fatal: true});
          finishFailure(error);
          hls.stopLoad();
          hls.trigger(BaseHls.Events.ERROR, error);
        }
        hls.on = function (event, callback, context) {
          if (event !== BaseHls.Events.ERROR) return listen(event, callback, context);
          return listen(event, function (name, data) {
            if (recover(data)) return;
            if (data.fatal && !terminated && !disposed) finishFailure(data);
            callback.call(context || hls, name, data);
          }, context);
        };
        hls.destroy = function () { disposed = true; clearTimeout(timer); clearTimeout(deadline); releaseLevels(); return destroy(); };
        return hls;
      }

      // The last hls.js events of a torrent stream, for the stall report: a
      // stream that stops after its first segment says nothing otherwise.
      function traceHls(hls, work) {
        var trail = [], start = Date.now(), E = BaseHls.Events;
        function note(text) { trail.push(Math.round((Date.now() - start) / 100) / 10 + ' ' + text); if (trail.length > 30) trail.shift(); }
        function frag(data) { var f = data && data.frag; return f ? (f.type === 'main' ? '' : f.type + ':') + f.sn : ''; }
        var trace = {};
        trace[E.MEDIA_ATTACHED] = function () { return 'attached'; };
        trace[E.MANIFEST_PARSED] = function (data) { return 'manifest ' + (data.levels || []).map(function (level) { return (level.codecs || level.videoCodec || '?') + '@' + (level.height || 0); }).join(','); };
        trace[E.LEVEL_LOADED] = function (data) { var d = data.details || {}; return 'level ' + (d.fragments || []).length + 'f ' + Math.round(d.totalduration || 0) + 's' + (d.live ? ' live' : ''); };
        trace[E.BUFFER_CODECS] = function (data) { return 'codecs ' + Object.keys(data || {}).map(function (key) { return key + '=' + (data[key] && (data[key].codec || data[key].container) || ''); }).join(','); };
        trace[E.FRAG_LOADING] = function (data) { return 'load ' + frag(data); };
        trace[E.FRAG_LOADED] = function (data) { return 'loaded ' + frag(data); };
        trace[E.FRAG_PARSED] = function (data) { return 'parsed ' + frag(data); };
        trace[E.FRAG_BUFFERED] = function (data) { return 'buffered ' + frag(data); };
        trace[E.BUFFER_APPENDED] = function (data) { var t = data && data.timeRanges, v = t && (t.video || t.audiovideo); return 'appended ' + (data && data.type || '') + (v && v.length ? ' ' + Math.round(v.start(0) * 10) / 10 + '-' + Math.round(v.end(v.length - 1) * 10) / 10 : ''); };
        trace[E.ERROR] = function (data) { return 'error ' + data.details + (data.fatal ? ' fatal' : '') + (data.error && data.error.message ? ' ' + String(data.error.message).slice(0, 80) : ''); };
        Object.keys(trace).forEach(function (event) {
          if (!event || event === 'undefined') return;
          hls.on(event, function (name, data) { try { note(trace[event](data || {})); } catch (error) {} });
        });
        return attachProbe(work, 'homelab_hls_trail', function () {
          var media = hls.media;
          return {events: trail.slice(), start: hls.startPosition, ms: media && window.MediaSource && media.src ? 'blob' : (media && media.src ? 'src' : 'none'), err: media && media.error ? media.error.code : 0};
        });
      }

      function openHls(config) {
        var work = Lampa.Player.playdata();
        var source = masterUrl(work);
        if (!source && onlineSource(work)) return new OnlineHls(config, work);
        if (!source || source.origin !== window.location.origin) return new BaseHls(config);

        config = Object.assign({}, config);
        // Lampa uses obsolete/misspelled options and a single XHR timeout.
        // Let the installed hls.js loader enforce its per-resource policies.
        delete config.manifestLoadTimeout;
        delete config.manifestLoadMaxRetryTimeout;
        delete config.xhrSetup;
        config.manifestLoadPolicy = policy(90000, 90000, 2);
        config.playlistLoadPolicy = policy(30000, 60000, 2);
        // A torrent at the edge of its bitrate can take longer than 30 s to
        // fetch the pieces of one segment; waiting beats asking again.
        config.fragLoadPolicy = policy(60000, 180000, 3);
        // The Safari Web App («Add to Dock») loads the first segment and the
        // hls.js worker never answers: no parse, no error. GST segments are
        // fMP4, which hls.js only passes through, so the main thread is enough.
        config.enableWorker = false;
        if (work.homelab_external_audio) {
          externalAudioLoaders(config, config.loader || BaseHls.DefaultConfig.loader, work.homelab_external_audio);
        }
        config.fLoader = subtitleLoader(config.fLoader || config.loader || BaseHls.DefaultConfig.loader);
        var hls = new BaseHls(config);
        var listen = hls.on.bind(hls);
        var destroy = hls.destroy.bind(hls);
        var releaseTrail = traceHls(hls, work);
        var retries = 0;
        var reloads = 0;
        var timer = null;
        var deadlineTimer = null;
        var terminated = false;
        var lastError = null;
        var disposed = false;
        var handled = new WeakSet();
        var abandoned = false;
        var rollingBack = false;
        var cancelPauseRestore = function () {};

        function clearDeadline() {
          clearTimeout(deadlineTimer);
          deadlineTimer = null;
        }

        function obsolete() {
          return disposed || Lampa.Player.playdata() !== work || hls.media && hls.media !== Lampa.PlayerVideo.video();
        }

        function finishFailure(notice) {
          if (disposed || terminated) return;
          terminated = true;
          clearDeadline();
          clearTimeout(timer);
          timer = null;
          hls.stopLoad();
          cancelPauseRestore();
          if (active && active.work === work) {
            rollingBack = failSwitch(active, notice);
            if (rollingBack || active.switchFailed) return;
          }
          phase('failed', work);
          // Also cancel a pending track probe/restore: it must not restart a
          // stream after the application has received a terminal error.
          if (active && active.work === work) clear();
        }

        function beginDeadline() { startDeadline(180000); }
        function startDeadline(wait) {
          if (terminated || obsolete() || deadlineTimer !== null) return;
          // One deadline includes loader retries and task recreation. Only a
          // buffered main fragment proves recovery, not another manifest load.
          deadlineTimer = setTimeout(function () {
            deadlineTimer = null;
            if (obsolete()) return;
            // A paused video with frames buffered ahead is not stuck: hls.js
            // loads nothing while the buffer is full. Count again from resume.
            // While playing, let the viewer watch what is buffered: the torrent may recover meanwhile.
            var ahead = hls.media ? bufferedAhead(hls.media) : 0;
            if (ahead >= 1) return startDeadline(hls.media.paused ? 180000 : Math.min(180000, Math.ceil(ahead) * 1000));
            finishFailure();
            if (rollingBack) return;
            hls.trigger(BaseHls.Events.ERROR, Object.assign({}, lastError || {
              type: BaseHls.ErrorTypes.NETWORK_ERROR,
              details: 'manifestLoadTimeOut'
            }, {fatal: true}));
          }, wait);
        }

        listen(BaseHls.Events.MANIFEST_LOADING, beginDeadline);
        listen(BaseHls.Events.FRAG_LOADING, function (name, data) {
          if (data.frag && data.frag.type === 'main') beginDeadline();
        });
        listen(BaseHls.Events.FRAG_BUFFERED, function (name, data) {
          // Init data contains no playable frames. Nor can a late buffer event
          // prove recovery while a fatal-error restart is still pending.
          if (!terminated && timer === null && data.frag &&
              data.frag.type === 'main' && data.frag.sn !== 'initSegment') {
            clearDeadline();
            clearTimeout(timer);
            timer = null;
            retries = 0;
            reloads = 0;
            lastError = null;
            phase('buffered', work);
          }
        });
        listen(BaseHls.Events.ERROR, function (name, data) {
          if (data.fatal || NOTABLE_HLS.test(data.details || '')) {
            var frag = data.frag || {};
            report('hls-error', {
              type: data.type, details: data.details, fatal: Boolean(data.fatal),
              status: data.response && (data.response.code || data.response.status), frag: frag.type, sn: frag.sn,
              path: logPath(data.url || frag.url || (data.context && data.context.url)),
              reason: data.reason || (data.error && data.error.message) || (data.response && data.response.text)
            }, work);
          }
          // Only the video can stall playback: an audio rendition or subtitle
          // fragment that fails must not start the terminal deadline.
          if (data.type === BaseHls.ErrorTypes.NETWORK_ERROR && (!data.frag || data.frag.type === 'main') &&
              /^(manifest|level|frag)Load(Error|TimeOut)$/.test(data.details)) {
            lastError = data;
            beginDeadline();
          }
        });

        function recover(data) {
          if (handled.has(data)) return true;
          var layout = data.response && /^Homelab audio:/.test(data.response.text || '');
          if (!disposed && !terminated && switching(work) && work.homelab_external_audio &&
              (layout || data.fatal && audioRenditionError(data))) {
            var failed = selectedTrack(active, masterUrl(work));
            markExternalFailure(failed, layout);
            var name = failed ? 'Озвучка «' + audioName(failed) + '»' : 'Внешняя озвучка';
            var previous = active.change.previous;
            finishFailure(name + (layout ? ' не подходит к этому видео' : ' недоступна') +
              (previous && previous.external ? ' — возвращаю прежнюю' : ' — включена встроенная'));
            if (rollingBack) {
              handled.add(data);
              return true;
            }
          }
          if (!disposed && !terminated && layout) {
            // A loader transform failed; retrying the same bytes cannot help.
            handled.add(data);
            if (!abandoned && !embeddedFallback(work)) {
              finishFailure();
              hls.trigger(BaseHls.Events.ERROR, Object.assign({}, data, {fatal: true}));
            } else if (!abandoned) {
              abandoned = true;
              hls.stopLoad();
              setTimeout(function () { if (!disposed) abandonExternal(work, 'unsupported fragment layout'); }, 0);
            }
            return true;
          }
          // The external rendition failed for good (sidecar error, missing
          // segment): the video is fine, so play the embedded audio instead.
          if (!disposed && !terminated && data.fatal && work.homelab_external_audio && audioRenditionError(data) &&
              Lampa.Player.playdata() === work && (abandoned || embeddedFallback(work))) {
            handled.add(data);
            if (!abandoned) {
              abandoned = true;
              hls.stopLoad();
              setTimeout(function () { if (!disposed) abandonExternal(work, 'rendition failed'); }, 0);
            }
            return true;
          }
          if (disposed || terminated || Lampa.Player.playdata() !== work || !data.fatal ||
              data.type !== BaseHls.ErrorTypes.NETWORK_ERROR) return false;
          // Restarting the GST task cannot fix an external audio rendition.
          if (data.frag && data.frag.type !== 'main') return false;
          var status = data.response && (data.response.code || data.response.status) || 0;
          if (status && status !== 404 && status !== 408 && status !== 429 && status < 500) return false;
          if (!/^(manifest|level|frag)Load(Error|TimeOut)$/.test(data.details)) return false;
          if (timer !== null) { handled.add(data); return true; }
          var reload = /^manifest/.test(data.details) || status === 404;
          // A reload starts a new GST task, so fewer of them; resuming fragment loads is cheap.
          if (retries >= RECOVERIES || reload && reloads >= RELOADS) return false;
          handled.add(data);
          retries++; if (reload) reloads++;
          console.warn('Homelab HLS recovery:', data.details, 'HTTP', status, 'attempt', retries);
          report('hls-recovery', {details: data.details, status: status, attempt: retries, reload: reload}, work);
          phase('recovering', work);
          timer = setTimeout(function () {
            timer = null;
            if (terminated || obsolete()) return;
            var position = hls.media && hls.media.currentTime || 0;
            // A not-yet-started video is initially paused too. An explicit
            // Lampa pause must survive even before metadata or the first frame.
            var paused = hls.media && hls.media.paused &&
              (pausedWork === work || position > 0);
            if (reload) {
              cancelPauseRestore();
              if (paused && hls.media) {
                var media = hls.media;
                var keepPaused = function () { media.pause(); cancelPauseRestore(); };
                media.addEventListener('play', keepPaused, {once: true});
                cancelPauseRestore = function () { media.removeEventListener('play', keepPaused); };
              }
              hls.config.startPosition = position;
              source = masterUrl(work);
              if (!source) return;
              if (work.homelab_torrent_hash && source.pathname === '/gst/start.m3u8') {
                source.searchParams.set('uid', newSessionId());
                work.url = source.href;
              }
              hls.loadSource(source.href);
              if (active && active.work === work) ownStream(active, source);
            } else hls.startLoad(position);
          }, retryDelay(retries));
          return true;
        }

        // Internal controller listeners are already registered by BaseHls.
        // Only defer the application's fatal-error UI while recovering.
        hls.on = function (event, callback, context) {
          if (event !== BaseHls.Events.ERROR) return listen(event, callback, context);
          return listen(event, function (name, data) {
            if (obsolete() || rollingBack) return;
            if (!recover(data)) {
              if (data.fatal && Lampa.Player.playdata() === work) finishFailure();
              if (rollingBack) return;
              // Lampa treats this exact reason as a raw-video URL and starts
              // native playback. Our GST endpoint is always HLS: report the
              // parse error instead of restarting a released task unbounded.
              if (data.fatal && data.details === 'manifestParsingError' &&
                  data.reason === 'no EXTM3U delimiter') {
                data = Object.assign({}, data, {
                  reason: 'Invalid GST HLS manifest (no EXTM3U delimiter)'
                });
              }
              callback.call(context || hls, name, data);
            }
          }, context);
        };
        hls.destroy = function () {
          disposed = true;
          clearTimeout(timer);
          clearDeadline();
          cancelPauseRestore();
          releaseTrail();
          return destroy();
        };
        return hls;
      }
      function HomelabHls(config) {
        var hls = openHls(Object.assign({backBufferLength: BACK_BUFFER}, config));
        adaptive = {work: Lampa.Player.playdata(), automatic: function () { return hls.autoLevelEnabled; },
          // nextLevel keeps the picture running; currentLevel would drop the buffer and stop it.
          release: function () { hls.nextLevel = -1; }};
        return hls;
      }
      Object.setPrototypeOf(HomelabHls, BaseHls);
      HomelabHls.prototype = BaseHls.prototype;
      HomelabHls.homelabResilience = true;
      window.Hls = HomelabHls;
    }

    installHlsResilience();
    // ── Player: the quality button and menu of an adaptive stream ──
    // Lampa names the stream's rendition once, when the video loads, so an adaptive stream that started
    // in 240p keeps "240p" on the button after it climbed to Full HD. A rendition picked in the menu
    // does not rename the button either. Match the decoded picture instead, in the button and the menu.
    // The menu also has no way back to the automatic choice: add «Авто».
    function installQualityButton() {
      var menu = null, levels = [], shown = '', released = null;
      function button() { return Lampa.PlayerPanel.render().find('.player-panel__quality'); }
      function name(title) { return Lampa.Utils.qualityToText(title); }
      function stream() { return adaptive && adaptive.work && adaptive.work === Lampa.Player.playdata() ? adaptive : null; }
      Lampa.PlayerVideo.listener.follow('levels', function (event) {
        var work = Lampa.Player.playdata(), own = work && work.quality, player = stream();
        // Lampa fixes its default quality whenever a stream loads. «Авто» outlives that, and the next episode.
        released = released && work && (released === work || work.continue_play) ? work : null;
        if (released && player && !player.automatic()) player.release();
        // The panel keeps its first list until the player closes, and prefers the links a source names itself
        // (Lampa drops a map of one link).
        if (menu || !event.levels || !event.levels.length || own && Object.keys(own).length) return;
        menu = event.levels;
        levels = Array.from(menu).filter(function (level) { return level.width && level.height; });
      });
      Lampa.Player.listener.follow('destroy', function () { menu = null; levels = []; shown = ''; });
      // Lampa sends the size with every timeupdate. A manifest may round it, so take the nearest rendition.
      Lampa.PlayerVideo.listener.follow('videosize', function (size) {
        if (levels.length < 2 || !size.width || !size.height) return;
        function distance(level) { return Math.abs(level.width - size.width) + Math.abs(level.height - size.height); }
        var best = levels.reduce(function (found, level) {
          var gap = distance(level) - distance(found);
          return gap < 0 || gap === 0 && level.selected ? level : found;
        });
        shown = best.title;
        if (button().text() !== name(shown)) button().text(name(shown));
        if (!best.selected) levels.forEach(function (level) { level.selected = level === best; });
      });
      Lampa.Select.listener.follow('preshow', function (event) {
        var select = event.active, player = stream();
        // Renditions with change_quality are separate links of a native player: nothing there can choose.
        if (!player || !select || !menu || select.items !== menu || menu.length < 2 || menu[0].change_quality) return;
        var automatic = player.automatic(), choose = select.onSelect;
        var auto = {title: 'Авто', subtitle: automatic && shown ? 'Сейчас ' + shown : '', selected: automatic};
        if (automatic) menu.forEach(function (level) { level.selected = false; });
        // hls.js owns this array: show a copy.
        select.items = [auto].concat(Array.from(menu));
        select.onSelect = function (item) {
          released = item === auto ? player.work : null;
          // A reserve link may have replaced the stream under the open menu.
          var now = stream();
          if (released && now && !now.automatic()) now.release();
          return choose.apply(this, arguments);
        };
      });
      // Lampa hands the playing rendition to the next episode as if the viewer had picked it: an episode
      // left while the stream was still climbing pinned the next one to 240p. Keep only a fixed choice.
      var saveParams = Lampa.PlayerVideo.saveParams;
      Lampa.PlayerVideo.saveParams = function () {
        var params = saveParams.apply(this, arguments), player = stream();
        if (player && player.automatic()) delete params.level;
        return params;
      };
    }

    installQualityButton();
    // ── Track identity, remembered choices, own GST streams and switching them ──
    function newSessionId() {
      // Each replacement gets its own task: a slow obsolete request must not
      // finish later and dispose the current episode/audio task on the server.
      return window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() :
        'lampa-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    }

    function normalized(value) {
      return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    // Track names come from torrent files and tags, and Lampa puts menu titles
    // and notices into HTML unescaped: never let one carry markup. Look-alikes
    // keep the name readable; the sidecar does the same.
    var MARKUP = {'<': '\u2039', '>': '\u203a', '"': '\u2033', "'": '\u2019', '`': '\u02bb'};
    function plain(text) {
      return String(text).replace(/[<>"'`]/g, function (char) { return MARKUP[char]; });
    }

    var LANGUAGE_ALIASES = {rus: 'ru', eng: 'en', jpn: 'ja', deu: 'de', ger: 'de', fra: 'fr', fre: 'fr', spa: 'es', ita: 'it', ukr: 'uk', por: 'pt'};

    function languageCode(value) {
      var language = normalized(value);
      return LANGUAGE_ALIASES[language] || language;
    }

    function identity(track) {
      // Lampa rewrites `title` with menu numbering; it is not track metadata.
      return {
        title: normalized(track.gstTitle === undefined ? track.label : track.gstTitle),
        language: languageCode(track.language),
        external: Boolean(track.external)
      };
    }

    function matchingTrack(tracks, preference) {
      if (!preference || preference.off) return null;
      var matches = tracks.filter(function (track) {
        var candidate = identity(track);
        if (preference.language && candidate.language && preference.language !== candidate.language) return false;
        // Preferences stored before external tracks existed are embedded.
        if (Boolean(preference.external) !== candidate.external) return false;
        return preference.title ? candidate.title === preference.title : preference.language && candidate.language === preference.language;
      });
      return matches.length === 1 ? matches[0] : null;
    }

    // A preroll can separate start from ready and a retry can reinstall the
    // GST controls. Both still belong to the profile which began the play.
    var playbackStore = null;
    function profileStore() {
      var store = window.HomelabSync && window.HomelabSync.preferences;
      if (!store) return Lampa.Storage;
      return typeof store.bind === 'function' ? store.bind() : store;
    }

    function remember(state, type, preference) {
      if (preference) state.preferences[type] = preference;
      else delete state.preferences[type];
      var stored = state.store.get(preferenceKey, {});
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) stored = {};
      var hash = state.online ? state.preferenceKey : String(state.work.homelab_torrent_hash || state.work.torrent_hash);
      if (!hash) return phase('preferences', state.work);
      delete stored[hash];
      stored[hash] = state.preferences;
      Object.keys(stored).slice(0, -50).forEach(function (key) { delete stored[key]; });
      state.store.set(preferenceKey, stored);
      if (type === 'audio' && state.tracks) { arrangeMenu(state); repaintTracks(state); }
      phase('preferences', state.work);
    }

    // A fatal event can arrive before the first track probe, while preparing
    // external audio, or after replacing the video but before metadata.
    function stopAudioSwitch(state) {
      state.autoUntil = 0;
      clearTimeout(state.rollbackTimer);
      state.rollbackTimer = null;
      state.change = null;
      if (state.preparing) {
        markSelected(state);
        cancelPreparation(state);
      }
      if (state.cancelRestore) state.cancelRestore();
    }

    function switching(work) {
      return Boolean(active && active.work === work && active.change);
    }

    // Leave the native error dispatch before replacing the element. A newer
    // selection, reserve video or player exit cancels this one queued attempt.
    function failSwitch(state, notice) {
      if (!switching(state.work) || state.work !== Lampa.Player.playdata()) return false;
      if (state.rollbackTimer) return true;
      state.autoUntil = 0;
      var change = state.change;
      var video = Lampa.PlayerVideo.video();
      if (state.cancelRestore) state.cancelRestore(true);
      if (change.returning || !change.previous) {
        stopAudioSwitch(state);
        cancelLookups(state);
        if (state.releaseStream) state.releaseStream();
        state.switchFailed = true;
        notify('Озвучка недоступна. Повторите запуск или выберите другую озвучку');
        phase('failed', state.work);
        return false;
      }
      change.returning = true;
      state.rollbackTimer = setTimeout(function () {
        state.rollbackTimer = null;
        if (active !== state || state.change !== change || state.work !== Lampa.Player.playdata() || Lampa.PlayerVideo.video() !== video) return;
        notify(notice || 'Не удалось сменить озвучку. Возвращаю прежнюю');
        remember(state, 'audio', change.previous.unknown ? null : identity(change.previous));
        phase('recovering', state.work);
        try { selectTrack(state, change.previous, true, true); }
        catch (error) { failSwitch(state); }
      }, 0);
      return true;
    }

    function watchAudioVideo(state, video) {
      if (state.audioVideo === video) return;
      if (state.audioVideo) state.audioVideo.removeEventListener('error', state.audioError);
      state.audioVideo = video;
      if (!video) return;
      state.audioError = function () {
        if (state === active && state.audioVideo === video && !failSwitch(state)) stopAudioSwitch(state);
      };
      video.addEventListener('error', state.audioError);
    }

    function clear() {
      if (!active) return;
      watchAudioVideo(active, null);
      hideAss(active, 'clear');
      // The panel may keep this list into the next episode: it keeps only
      // the stream's own tracks, without the drawn items, «Выкл.» or menu hooks.
      if (active.subtitleList) {
        var originals = (active.hlsSubs || []).filter(function (item) { return !item.homelabAss && !item.homelabOff; });
        active.subtitleList.splice.apply(active.subtitleList, [0, active.subtitleList.length].concat(originals));
        originals.forEach(releaseItem);
      }
      (active.tracks || []).forEach(releaseItem);
      clearTimeout(active.prepareTick);
      if (active.releaseStream) active.releaseStream();
      cancelLookups(active);
      cancelPreparation(active);
      clearTimeout(active.rollbackTimer);
      if (active.cancelRestore) active.cancelRestore();
      if (active.position) active.position.stop();
      if (active.menu && active.work.voiceovers === active.menu) {
        if (active.previousTracks === undefined) delete active.work.voiceovers;
        else active.work.voiceovers = active.previousTracks;
      }
      active = null;
      updateSignsToggle();
    }

    function ownStream(state, url) {
      if (state.streamUrl === url.href && state.releaseStream) return;
      if (state.releaseStream) state.releaseStream();
      // Legacy TorrServer tasks are shared: never claim or delete them.
      if (!state.work.homelab_torrent_hash || url.pathname !== '/gst/start.m3u8') return;
      var controller = new AbortController();
      var discoveryController = new AbortController();
      var id = null;
      var closed = false;
      var removed = false;
      var heartbeatTimer;
      var discoveryTimer = setTimeout(function () { discoveryController.abort(); }, 90000);
      function remove() {
        if (!id || removed) return;
        removed = true;
        var endpoint = new URL('/gst/remove', url.origin);
        endpoint.searchParams.set('id', id);
        audioFetch(endpoint.href, {keepalive: true}).catch(function () {});
      }
      function release() {
        closed = true;
        clearTimeout(heartbeatTimer);
        controller.abort();
        // An in-flight redirect can still reveal an already-created task.
        // Keep that one bounded lookup alive, without issuing another start.
        if (id) {
          clearTimeout(discoveryTimer);
          discoveryController.abort();
        }
        remove();
        if (state.releaseStream === release) {
          state.releaseStream = null;
          state.streamUrl = null;
        }
      }
      function heartbeat() {
        if (closed || active !== state || state.releaseStream !== release) return;
        audioFetch(new URL('/gst/' + id + '/heartbeat', url.origin).href,
          {signal: controller.signal, cache: 'no-store'}).catch(function () {});
        heartbeatTimer = setTimeout(heartbeat, 20000);
      }
      state.releaseStream = release;
      state.streamUrl = url.href;
      // The player and this request use the same unique UID; Lampac deduplicates
      // creation. Its redirect identifies exactly the task owned by this stream.
      audioFetch(url.href, {signal: discoveryController.signal, cache: 'no-store'}).then(function (response) {
        var resolved = new URL(response.url);
        var match = /^\/gst\/(\d+)\/master\.m3u8$/.exec(resolved.pathname);
        if (resolved.origin !== url.origin || !match) throw new Error('Unexpected task redirect');
        id = match[1];
        if (closed || active !== state || state.releaseStream !== release) return remove();
        if (!response.ok) throw new Error('Task discovery failed');
        heartbeatTimer = setTimeout(heartbeat, 20000);
      }).catch(function (error) {
        if (error.name === 'AbortError') return;
        console.warn('Homelab GST task:', error.message);
        report('gst-task-failed', {reason: error.message}, state.work);
      }).finally(function () { clearTimeout(discoveryTimer); });
    }

    function preparePlayback(event) {
      installHlsResilience();
      installDashQuality();
      var work = event.data;
      var runas = runasChoice;
      runasChoice = null;
      if (runas && runas !== 'inner' && runas !== 'lampa') return;
      var original = masterUrl(work);
      if (!original) return;
      pausedWork = null;
      // A torrent card's ffprobe describes one file of the release, often an
      // external audio file, and Lampa would label the GST tracks with it.
      delete work.ffprobe;
      // hls.js preserves EXT-X-MEDIA subtitles. Lampa's native parser can
      // reduce a muxed-audio master to its video-only variant on Safari.
      work.hls_type = 'hlsjs';
      // Without torrent_hash Lampa would pick its main player setting, not
      // the torrent one; masterUrl already checked that this is the embedded player.
      work.launch_player = 'inner';
      work.hls_manifest_timeout = 90000;
      var replayed = Boolean(work.homelab_gst_played);
      if (replayed) {
        // A playlist item played again keeps the object of its last play.
        // Only cross-device resume brings preferences of its own.
        if (work.homelab_resume_at === undefined || work.homelab_resume_at === null) delete work.homelab_track_preferences;
        delete work.homelab_external_audio;
        delete work.homelab_retry_playback;
      }
      if (held && held.work === work) held = null;
      work.homelab_gst_played = true;
      if (!work.homelab_torrent_hash) {
        // Lampa finds the playing item of its playlist by this URL.
        work.homelab_source_url = work.url;
        var source = new URL('http://gluetun-torrserver:8090/stream/');
        source.searchParams.set('link', work.torrent_hash);
        source.searchParams.set('index', original.searchParams.get('index') || '1');
        source.searchParams.set('play', '');
        var playback = new URL('/gst/start.m3u8', window.location.href);
        playback.searchParams.set('link', source.href);
        playback.searchParams.set('uid', newSessionId());
        playback.searchParams.set('audio', original.searchParams.get('audio') || '0');
        work.url = playback.href;
        work.homelab_torrent_hash = work.torrent_hash;
        work.homelab_file_index = Number(source.searchParams.get('index'));
        // Prevent Lampa's old TorrServer GST heartbeat/drop from controlling
        // another viewer's legacy task for this torrent.
        delete work.torrent_hash;
      } else {
        // The audio of the last play is chosen again from the preferences.
        if (replayed) original.searchParams.delete('audio');
        original.searchParams.set('uid', newSessionId());
        work.url = original.href;
      }
      var started = new URL(work.url, window.location.href), voice = knownVoice(work);
      if (voice !== null && started.pathname === '/gst/start.m3u8' && !Number(started.searchParams.get('audio'))) {
        started.searchParams.set('audio', String(voice));
        work.url = started.href;
      }
    }

    // Torrent player choices Lampa plays in its own embedded player; any other
    // (Android, VLC, Infuse, webOS, an outside player...) opens an external app.
    var EMBEDDED_PLAYERS = {inner: true, lampa: true, tizen: true, orsay: true, ios: true};

    function externalTorrentPlayer() {
      var choice = Lampa.Storage.field('player_torrent');
      if (choice && !EMBEDDED_PLAYERS[choice]) return true;
      // Lampa's main `player` setting picks Samsung AVPlay or Orsay for the
      // embedded player: an <object> without hls.js, MSE or working
      // removeEventListener. Leave those to Lampa's own flow.
      var platform = Lampa.Platform && Lampa.Platform.is;
      var main = Lampa.Storage.field('player');
      return Boolean(platform && (platform.call(Lampa.Platform, 'tizen') && main === 'tizen' ||
        platform.call(Lampa.Platform, 'orsay') && main === 'orsay'));
    }

    // The torrent menu's "run as" (Player.runas) applies to the next play only
    // after `create`; remember it so that play is left to Lampa.
    var runasChoice = null;
    if (typeof Lampa.Player.runas === 'function' && !Lampa.Player.runas.homelab) {
      var lampaRunas = Lampa.Player.runas;
      Lampa.Player.runas = function (need) {
        runasChoice = need || null;
        return lampaRunas.apply(this, arguments);
      };
      Lampa.Player.runas.homelab = true;
    }

    function masterUrl(work) {
      if (!work || typeof work.url !== 'string' || !(work.homelab_torrent_hash || work.torrent_hash)) return null;
      if (externalTorrentPlayer()) return null;
      var source = Lampa.Torserver && Lampa.Torserver.toPlayUrl ? Lampa.Torserver.toPlayUrl(work.url) : work.url;
      try {
        var url = new URL(source, window.location.href);
        return /\/gst\/[^/]+\/master\.m3u8$/.test(url.pathname) ||
          (work.homelab_torrent_hash && url.pathname === '/gst/start.m3u8') ||
          // Lampa builds a /gst/ link only once its async /gst/echo check has
          // answered; a play started before that (Continue right after launch)
          // gets a /stream/ link that Safari cannot play, so take it too.
          (work.torrent_hash && Lampa.Storage.field('torrserver_gts') && /\/stream\/[^/]*$/.test(url.pathname) &&
            url.searchParams.get('link') === work.torrent_hash) ? url : null;
      } catch (error) { return null; }
    }

    function selectTrack(state, track, automatic, retry) {
      if (active !== state || Lampa.Player.playdata() !== state.work) return;
      var url = masterUrl(state.work);
      if (!automatic && !retry) {
        state.autoUntil = 0;
        if (state.voiceChoice) state.voiceChoice.overridden = true;
        remember(state, 'audio', identity(track));
      }
      if (state.switchFailed) retry = true;
      if (!url || (!retry && track === selectedTrack(state, url))) return cancelPreparation(state);
      // Only an explicit choice tries a track that already failed again.
      if (track.external && (track.unsupported || track.failed) && automatic) return;
      if (!automatic) track.failed = track.prepareFailed = false;
      if (track.external && !track.ready) return prepareExternal(state, track, automatic, retry);
      cancelPreparation(state);
      if (automatic && !retry && state.autoNotice === track) {
        state.autoNotice = null;
        notify('Озвучка: ' + audioName(track) + (state.voiceChoice ? '' : seriesPlayback(state.work) ? ' — как в прошлой серии' : ' — как в прошлый раз'));
      }
      var snapshot = state.pendingPlayback || !state.position && state.work.homelab_retry_playback;
      var from = snapshot ? snapshot.time : playbackTime(state);
      report('audio-switch', {auto: Boolean(automatic), track: track.label, external: Boolean(track.external), from: tenths(from)}, state.work);
      if (state.rollbackTimer) {
        clearTimeout(state.rollbackTimer);
        state.rollbackTimer = null;
        state.change = null;
      }
      if (!retry) {
        // The sidecar may answer first. The GST URL still identifies the
        // original audio even if its probe has not supplied a name yet.
        var previous = state.change ? state.change.previous : selectedTrack(state, url);
        if (!previous && !state.work.homelab_external_audio) {
          previous = {index: Number(url.searchParams.get('audio') || 0), unknown: true};
        }
        state.change = {previous: previous};
        phase('preparing', state.work);
      }
      state.switchFailed = false;
      if (state.cancelRestore) state.cancelRestore(true);
      var oldVideo = Lampa.PlayerVideo.video();
      // A second selection can arrive before the replacement video is ready.
      // Its temporary paused/zero-time state is not the user's playback state.
      var saved = snapshot || {
        time: from,
        paused: automatic && oldVideo.readyState < 1 ? false : oldVideo.paused,
        volume: oldVideo.volume,
        muted: oldVideo.muted,
        rate: oldVideo.playbackRate
      };
      state.pendingPlayback = saved;
      if (state.position) state.position.stop();
      if (retry) { if (state.work.homelab_torrent_hash) url.searchParams.set('uid', newSessionId()); phase('preparing', state.work); }
      if (state.subtitles && !state.preferences.subtitles) {
        var selectedSubtitle = state.subtitles.find(function (sub) { return sub.mode === 'showing'; });
        state.restoreSubtitle = selectedSubtitle ? identity(selectedSubtitle) : {off: true};
      }
      var embedded = track.external ? carrierTrack(state, url) : track;
      if (track.external) {
        state.work.homelab_external_audio = {key: track.key, url: externalUrl(track, saved.time), codecs: track.codecs, name: track.gstTitle, language: track.language};
      } else delete state.work.homelab_external_audio;
      // An external rendition reuses the running task unless the embedded
      // track would need transcoding that the stripped video never plays.
      if (Number(url.searchParams.get('audio') || 0) !== embedded.index) {
        url.searchParams.set('audio', String(embedded.index));
        if (state.work.homelab_torrent_hash) url.searchParams.set('uid', newSessionId());
      }
      state.work.url = url.href;
      markSelected(state);
      updateTrackMenu(state);
      try { replaceVideo(state, url, saved); }
      catch (error) {
        failSwitch(state);
        throw error;
      }
    }

    function tenths(value) { return Math.round(value * 10) / 10; }

    // Where playback is, or where it returns to once a new stream is long enough.
    function playbackTime(state) {
      if (state.position) return state.position.time;
      return Number(Lampa.PlayerVideo.video().currentTime) || 0;
    }

    // Progress savers divide the clock by the length: 10 s of a playlist that is 10.2 s long so far
    // reads as a finished episode. `held` lasts until the length covers the saved position and the
    // clock is not at its growing edge, also past a timeout, a seek of the viewer or the player's close.
    var held = null;
    function holdPosition(work, time) {
      var road = work.timeline || {};
      held = {work: work, time: time, viewer: false,
        duration: held && held.work === work ? held.duration : Number(road.duration) || 0};
      restoring(work);
    }

    // The position to save instead of the clock, in seconds; null when the clock can be trusted.
    function restoring(work) {
      if (!held || !work || held.work !== work) return null;
      var video = work === Lampa.Player.playdata() && Lampa.PlayerVideo.video();
      var now = video && Number(video.currentTime) || 0, length = video && video.duration;
      if (length > 0 && length >= held.time && (now < length * 0.9 || !held.duration || length >= held.duration * 0.95)) {
        held = null;
        return null;
      }
      return now && (held.viewer || now > held.time) ? now : held.time;
    }

    // Lampa has just written the clock and the short length into the work's timeline, which it saves
    // every two minutes and on close. Its stop_recording flag would drop those saves altogether, and
    // other plugins own it (Lampa.Player.timecodeRecording), so the values are corrected instead.
    function holdTimeline() {
      var work = Lampa.Player.playdata(), at = restoring(work), road = work && work.timeline;
      if (at === null || !road) return;
      road.time = at;
      road.duration = held.duration;
      road.percent = held.duration ? Math.min(100, Math.round(at / held.duration * 100)) : 0;
    }

    // A new GST playlist grows while it encodes, and a seek past its end lands on that end. Return to
    // the saved position when the length allows it, unless the viewer seeks or it takes too long.
    var POSITION_WAIT_MS = 90000;
    function restorePosition(state, video, saved) {
      var last, timer;
      function settled(how) {
        report('audio-restored', {how: how, from: tenths(saved.time), restored: tenths(Number(video.currentTime) || 0),
          duration: isFinite(video.duration) ? tenths(video.duration) : null}, state.work);
      }
      function seek() {
        // Some browsers report the requested time until the seek ends, so the length decides.
        var short = video.duration < saved.time;
        video.currentTime = saved.time;
        last = short ? video.duration : saved.time;
        return !short;
      }
      var reached = seek();
      holdPosition(state.work, saved.time);
      if (reached) return settled('at-once');
      function stop(how) {
        if (state.position !== waiting) return;
        state.position = null;
        clearTimeout(timer);
        ['durationchange', 'timeupdate', 'seeking'].forEach(function (name) { video.removeEventListener(name, step); });
        if (!how) return;
        if (how === 'viewer' && held && held.work === state.work) held.viewer = true;
        // A failed video keeps the snapshot for a manual retry.
        if (!video.error && state.work.homelab_retry_playback === saved) delete state.work.homelab_retry_playback;
        settled(how);
      }
      function step() {
        if (active !== state || Lampa.PlayerVideo.video() !== video) return stop('replaced');
        var now = Number(video.currentTime) || 0;
        // The first events may still carry the requested time. Afterwards playback moves in small steps.
        if (now !== saved.time) {
          if (Math.abs(now - last) > 2) return stop('viewer');
          last = now;
          if (now >= saved.time - 1) return stop('played');
        }
        if (!video.error && video.duration >= saved.time) try { if (seek()) stop('grown'); } catch (error) {}
      }
      var waiting = state.position = {time: saved.time, stop: stop};
      timer = setTimeout(function () { stop('timeout'); }, POSITION_WAIT_MS);
      ['durationchange', 'timeupdate', 'seeking'].forEach(function (name) { video.addEventListener(name, step); });
    }

    function replaceVideo(state, url, saved) {
      // A failure before metadata clears the active state. A manual retry
      // still needs the position from before the track change.
      state.work.homelab_retry_playback = saved;
      retryWork = state.work;
      Lampa.PlayerVideo.destroy(true);
      Lampa.PlayerVideo.url(url.href, true);
      ownStream(state, url);
      var video = Lampa.PlayerVideo.video();
      watchAudioVideo(state, video);
      var pauseTimer;
      var restored = false;
      function valid() { return active === state && Lampa.Player.playdata() === state.work && Lampa.PlayerVideo.video() === video; }
      function cleanup(keepSnapshot) {
        clearTimeout(pauseTimer);
        // Lampa may reuse this element for another work before teardown.
        if (valid() || !Lampa.Player.playdata()) video.muted = saved.muted;
        if (keepSnapshot !== true && state.pendingPlayback === saved) state.pendingPlayback = null;
        if (restored && keepSnapshot !== true && valid()) {
          if (!state.position) delete state.work.homelab_retry_playback;
          if (state.change) {
            state.change = null;
            updateTrackMenu(state);
            phase('switched', state.work);
          }
        }
        video.removeEventListener('loadedmetadata', restoreTime);
        video.removeEventListener('canplay', finish);
        video.removeEventListener('playing', keepPaused);
        if (state.cancelRestore === cleanup) state.cancelRestore = null;
      }
      function keepPaused() {
        if (!valid()) return;
        if (!saved.paused) return cleanup();
        video.removeEventListener('playing', keepPaused);
        // Native PlayerVideo clears its loading flag only on actual playing.
        // Restore pause after its play Promise updates the controls; the
        // handoff stays muted so switching a paused track emits no sound.
        pauseTimer = setTimeout(function () {
          if (!valid()) return cleanup();
          Lampa.PlayerVideo.pause();
          cleanup();
        }, 0);
      }
      function restoreTime() {
        if (!valid()) return cleanup();
        video.volume = saved.volume;
        video.muted = saved.paused ? true : saved.muted;
        video.playbackRate = saved.rate;
        if (!restored && video.readyState >= 1) {
          try { restorePosition(state, video, saved); restored = true; } catch (error) {}
        }
      }
      function finish() {
        if (!valid()) return cleanup();
        restoreTime();
        video.removeEventListener('canplay', finish);
        Lampa.PlayerVideo.play();
      }
      state.cancelRestore = cleanup;
      video.addEventListener('loadedmetadata', restoreTime);
      video.addEventListener('canplay', finish);
      video.addEventListener('playing', keepPaused);
      // The HLS loading deadline owns failure via clear(). A shorter timer
      // here would discard the saved position while the manifest can still load.
      restoreTime();
      if (state.menu) Lampa.PlayerPanel.setTracks(state.menu);
      // Lampa reports subtitles again only when the stream has embedded ones;
      // drawn subtitles must follow the new video element either way.
      if (state.assActive && state.assVideo !== video) showAss(state, state.assActive, 'new-video');
    }

    // Renditions are encoded from the playback position, so tell the sidecar
    // where playback is.
    function externalUrl(track, time) {
      if (time === undefined) time = active ? playbackTime(active) : Number(Lampa.PlayerVideo.video().currentTime) || 0;
      return track.url + '?at=' + Math.floor(time);
    }

    // A remembered voice is applied while playback is just starting; a late
    // lookup or preparation only tells the viewer it is there.
    var AUTO_APPLY_MS = 45000;
    var AUTO_PREPARE_MS = 90000;

    function lateTrack(state, track) {
      if (state.lateNotice === track) return;
      state.lateNotice = track;
      report('audio-late', {track: track.label, external: Boolean(track.external)}, state.work);
      notify('Озвучка «' + audioName(track) + '» готова — включите её в аудиодорожках');
    }

    // ── The audio menu: labels, drawing, preparing an external voice ──
    // Lampa puts notices into HTML unescaped.
    function notify(text) {
      if (Lampa.Noty) Lampa.Noty.show(plain(text));
    }

    // How tracks read in Lampa's menus. `label` stays the track's source
    // name: preferences, logs and other plugins match by it. Each menu item
    // is drawn from it instead: a human title, then small details.
    var LANGUAGE_NAMES = {
      ru: 'Русский', uk: 'Украинский', en: 'Английский', ja: 'Японский', de: 'Немецкий', fr: 'Французский',
      es: 'Испанский', it: 'Итальянский', pt: 'Португальский', ko: 'Корейский', zh: 'Китайский', pl: 'Польский'
    };
    // Display only: identity() keeps its own aliases, or stored choices would stop matching.
    var DISPLAY_LANGUAGES = {kor: 'ko', chi: 'zh', zho: 'zh', pol: 'pl', russian: 'ru', english: 'en', japanese: 'ja'};
    // Russian first, then untagged (in practice a Russian voice-over), then the rest.
    var LANGUAGE_ORDER = {ru: 0, '': 1, uk: 2, en: 3};
    var CHANNEL_NAMES = {1: 'моно', 2: 'стерео', 3: '2.1', 6: '5.1', 7: '6.1', 8: '7.1'};
    var CODEC_NAMES = {aac: 'AAC', ac3: 'AC3', eac3: 'E-AC3', dts: 'DTS', truehd: 'TrueHD', flac: 'FLAC', opus: 'Opus', mp3: 'MP3', vorbis: 'Vorbis', alac: 'ALAC'};
    var VOICE_KINDS = [
      [words('dub|dubbed|dubbing|дубляж|дублированн[а-яё]*|дубл[а-яё]*'), 'Дубляж'],
      [words('mvo|многоголос[а-яё]*'), 'Многоголосая'],
      [words('dvo|двухголос[а-яё]*'), 'Двухголосая'],
      [words('avo|авторск[а-яё]*'), 'Авторская'],
      [words('vo|одноголос[а-яё]*'), 'Одноголосая'],
      [words('original|orig|оригинал[а-яё]*'), 'Оригинал']
    ];
    var VOICE_NOISE = words('rus|ru|russian|русск[а-яё]*|eng|en|english|англ[а-яё]*|jpn|ja|jap|japanese|японск[а-яё]*|ukr|uk|укр[а-яё]*|' +
      'audio|sound|sounds|track|voice|voices|звук|дорожка|озвучк[а-яё]*|озвучани[а-яё]*|перевод|закадров[а-яё]*|' +
      'профессиональн[а-яё]*|любительск[а-яё]*|ext|external|внешн[а-яё]*|stereo|mono|dts-hd|e-ac3|aac|ac3|eac3|dts|truehd|' +
      'flac|opus|mp3|\\d\\.\\d|\\d+ch|\\d{3,4}p|web-?dl|webrip|bdrip|hdtv|x26[45]|hevc|10bit|s\\d{1,2}e\\d{1,3}|e\\d{1,3}');
    var MEDIA_EXTENSION = /\.(?:mka|mkv|mp4|m4a|aac|ac3|eac3|dts|flac|mp3|ogg|opus|wav|ass|ssa|srt)$/i;

    function displayLanguage(value) {
      var code = languageCode(value);
      return code === 'und' ? '' : DISPLAY_LANGUAGES[code] || code;
    }

    function languageName(value) {
      var code = displayLanguage(value);
      return LANGUAGE_NAMES[code] || (/^[a-z]{2,3}$/.test(code) ? code.toUpperCase() : '');
    }

    function tidy(text) {
      return text.replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, ' ').replace(/[\[\]{}]/g, ' ').replace(/\s+/g, ' ')
        .replace(/^[\s\-_.,:;|/+&]+|[\s\-_.,:;|/+&]+$/g, '');
    }

    // A file name ("LostFilm_Rus.mka") reads as words.
    function cleanName(text) {
      text = String(text || '').replace(/["'«»″’]/g, '').trim();
      var file = MEDIA_EXTENSION.test(text);
      text = text.replace(MEDIA_EXTENSION, '');
      if (file || /_/.test(text) || !/\s/.test(text) && (text.match(/\./g) || []).length > 1) text = text.replace(/[._]+/g, ' ');
      return text;
    }

    function voiceKind(text) {
      var found = '';
      VOICE_KINDS.some(function (kind) { return String(text).match(kind[0]) ? (found = kind[1], true) : false; });
      return found;
    }

    // "Sound / RUS / AniLibria" or "MVO | LostFilm" -> the studio.
    function voiceStudio(text) {
      var parts = cleanName(text).split(/\s+\/\s+|\s*\|\s*/).map(function (part) {
        VOICE_KINDS.forEach(function (kind) { part = part.replace(kind[0], '$1'); });
        part = tidy(part.replace(VOICE_NOISE, '$1'));
        return /^[\d\s.]*$/.test(part) ? '' : part;
      }).filter(Boolean);
      return parts.length ? parts[parts.length - 1] : '';
    }

    function audioTitle(track) {
      var kind = voiceKind((track.gstTitle || '') + ' / ' + (track.location || ''));
      var studio = voiceStudio(track.gstTitle) || voiceStudio(track.location);
      if (studio && kind) return kind + ' — ' + studio;
      return studio || kind || languageName(track.language) ||
        (track.external ? 'Внешняя озвучка' : 'Дорожка ' + ((track.index || 0) + 1));
    }

    // The short name notices use: "LostFilm", not "Дубляж — LostFilm".
    function audioName(track) {
      return voiceStudio(track.gstTitle) || voiceStudio(track.location) || track.homelabTitle || audioTitle(track);
    }

    function audioStatus(state, track) {
      if (state.preparing && state.preparing.track === track) {
        var seconds = Math.floor((Date.now() - state.preparing.started) / 1000);
        return seconds >= 2 ? 'готовится… ' + seconds + ' с' : 'готовится…';
      }
      if (state.change && track.selected) return state.change.returning ? 'возвращаю прежнюю озвучку…' : 'переключаю озвучку…';
      if (track.unsupported) return 'не подходит к этому видео';
      if (track.failed || track.prepareFailed) return 'не загрузилась — выберите ещё раз';
      return '';
    }

    function audioDetails(state, track) {
      var parts = [];
      var status = audioStatus(state, track);
      if (status) parts.push(status);
      if (matchingTrack(state.tracks || [], state.preferences.audio) === track) parts.push('★ для сериала');
      var language = languageName(track.language);
      if (language && (track.homelabTitle || audioTitle(track)).indexOf(language) !== 0) parts.push(language);
      var channels = CHANNEL_NAMES[track.extra && track.extra.channels];
      if (channels) parts.push(channels);
      var codec = String(track.sourceCodec || '').toLowerCase();
      codec = codec ? CODEC_NAMES[codec] || codec.toUpperCase() : track.aac ? 'AAC' : '';
      if (codec) parts.push(codec);
      parts.push(track.external ? 'внешняя' : 'встроенная');
      return parts.join(' · ');
    }

    // Lampa builds the audio menu of an online stream itself and names a track by its language code:
    // «1 / ru». Only such titles are replaced, after Lampa wrote them and before it draws them.
    var onlineTracks = null;
    function onlineVoice(work) {
      var api = window.HomelabSources, source = work.homelab_online;
      return String(api && typeof api.sourceVoice === 'function' ? api.sourceVoice(source, work.card) : source.voice || '').trim();
    }

    function namesVoice(text) {
      text = String(text || '').trim();
      return !/^(?:default|und|unknown|undefined|[a-z]{2,3}(?:-[a-z]{2,4})?)?$/i.test(text) &&
        text !== (Lampa.Lang && Lampa.Lang.translate('player_unknown')) && Boolean(voiceStudio(text) || voiceKind(text));
    }

    function nameOnlineTracks(work, items) {
      var seen = {};
      items.forEach(function (item) {
        var parts = String(item.title || '').split(' / ').slice(1), language = item.language || item.lang;
        var details = parts.filter(function (part) { return /^\d+ Ch$/.test(part) || item.extra && part === item.extra.fourCC; });
        if (parts.some(function (part) { return details.indexOf(part) === -1 && namesVoice(part); })) return;
        // Lampa shows the language instead of the name when a track has both.
        var title = namesVoice(item.name) ? String(item.name).trim() : items.length === 1 && onlineVoice(work) || languageName(String(language || '').split('-')[0]);
        if (!title) return;
        seen[title] = (seen[title] || 0) + 1;
        item.title = plain([title + (seen[title] > 1 ? ' (' + seen[title] + ')' : '')].concat(details).join(' / '));
      });
    }

    if (Lampa.Select && Lampa.Select.listener) {
      Lampa.PlayerVideo.listener.follow('tracks', function (event) { onlineTracks = {work: Lampa.Player.playdata(), items: event && event.tracks}; });
      Lampa.Select.listener.follow('preshow', function (event) {
        var work = Lampa.Player.playdata(), select = event.active;
        if (work && work.homelab_online && onlineTracks && onlineTracks.work === work && select && Array.isArray(select.items) && select.items === onlineTracks.items)
          nameOnlineTracks(work, select.items);
      });
    }

    // Menu hooks and drawn nodes stay out of anything that copies or saves a track.
    function hidden(target, name, value) {
      Object.defineProperty(target, name, {value: value, writable: true, configurable: true, enumerable: false});
    }

    // Lampa's Select draws an item from its template, then calls onDraw.
    function paintItem(node, title, details) {
      if (!node || !node.find) return;
      node.find('.selectbox-item__title').text(title);
      var line = node.find('.selectbox-item__subtitle');
      if (!line.length && details && window.jQuery) {
        line = window.jQuery('<div class="selectbox-item__subtitle"></div>');
        node.append(line);
      }
      if (line.length) line.text(details);
    }

    function releaseItem(item) {
      delete item.onDraw;
      delete item.homelabItem;
    }

    // Lampa calls onDraw(node, element). The state is looked up then: a list
    // the panel kept from an earlier play draws nothing of that play.
    function drawTrack(node, track) {
      hidden(track, 'homelabItem', node);
      var state = active && (active.tracks || []).indexOf(track) !== -1 ? active : null;
      if (!state) return;
      paintTrack(state, track);
      tickPreparation(state);
    }

    function drawSubtitle(node, item) {
      hidden(item, 'homelabItem', node);
      var state = active && (active.subtitleList || []).indexOf(item) !== -1 ? active : null;
      if (state) paintSubtitle(state, item);
    }

    // Whether a drawn item is still on screen; without a DOM to ask, it is.
    function onScreen(node) {
      var element = node && node[0];
      var root = window.document && window.document.documentElement;
      return !element || !root || !root.contains || root.contains(element);
    }

    // While the menu shows a voice being prepared, its seconds count up.
    // The tick stops when the menu closes, the preparation ends or playback does.
    function tickPreparation(state) {
      clearTimeout(state.prepareTick);
      state.prepareTick = null;
      var preparing = state.preparing;
      if (!preparing || active !== state || !preparing.track.homelabItem || !onScreen(preparing.track.homelabItem)) return;
      state.prepareTick = setTimeout(function () {
        state.prepareTick = null;
        if (state.preparing !== preparing || active !== state) return;
        paintTrack(state, preparing.track);
        tickPreparation(state);
      }, 1000);
    }

    function paintTrack(state, track) {
      if (track.homelabItem) paintItem(track.homelabItem, track.homelabTitle || audioTitle(track), audioDetails(state, track));
    }

    // An open menu follows a preparation without being redrawn.
    function repaintTracks(state) {
      (state.tracks || []).forEach(function (track) { paintTrack(state, track); });
    }

    // The menu: the remembered voice first, then by language, else in file
    // order. state.tracks keeps file order for the logic; Lampa keeps this
    // array, so it is reordered in place.
    function arrangeMenu(state) {
      var seen = {};
      state.tracks.forEach(function (track) {
        var title = audioTitle(track);
        seen[title] = (seen[title] || 0) + 1;
        track.homelabTitle = seen[title] > 1 ? title + ' (' + seen[title] + ')' : title;
      });
      var remembered = matchingTrack(state.tracks, state.preferences.audio);
      var order = state.tracks.map(function (track, at) {
        var language = LANGUAGE_ORDER[displayLanguage(track.language)];
        return {track: track, at: at, rank: (track === remembered ? 0 : 10) + (language === undefined ? 4 : language)};
      }).sort(function (a, b) { return a.rank - b.rank || a.at - b.at; }).map(function (entry) { return entry.track; });
      if (!state.menu) state.menu = [];
      state.menu.splice.apply(state.menu, [0, state.menu.length].concat(order));
      return state.menu;
    }

    // Lampa's panel marks the chosen item and switches it on through
    // `enabled`, like hls.js tracks; an item's own onSelect would replace
    // that handler and its focus return. Labels are ours, not Lampa's translations.
    function offerTrack(state, track) {
      track.ignore_translate = true;
      hidden(track, 'onDraw', drawTrack);
      var descriptor = Object.getOwnPropertyDescriptor(track, 'enabled');
      if (descriptor && descriptor.set && descriptor.set.homelabState === state) return;
      function choose(value) {
        if (!value) return;
        // The panel returns focus after this setter: an error must not skip that.
        try { selectTrack(state, track); } catch (error) {
          console.warn('Homelab GST audio:', error && error.message);
          report('audio-switch-failed', {track: track.label, reason: error && error.message}, state.work);
        }
      }
      choose.homelabState = state;
      Object.defineProperty(track, 'enabled', {
        configurable: true, enumerable: false,
        get: function () { return Boolean(track.selected); },
        set: choose
      });
    }

    function markSelected(state) {
      var url = masterUrl(state.work);
      var current = url && selectedTrack(state, url);
      (state.tracks || []).forEach(function (item) { item.selected = item === current; });
    }

    function cancelPreparation(state) {
      if (!state.preparing) return;
      state.preparing.abort.abort();
      clearTimeout(state.preparing.timer);
      clearTimeout(state.preparing.timeout);
      var track = state.preparing.track;
      state.preparing = null;
      clearTimeout(state.prepareTick);
      state.prepareTick = null;
      paintTrack(state, track);
    }

    // Keep the current audio playing until the sidecar has the rendition's
    // playlist, then switch to it.
    function prepareExternal(state, track, automatic, retry) {
      if (state.preparing && state.preparing.track === track) return;
      cancelPreparation(state);
      var limit = 120000;
      var video = Lampa.PlayerVideo.video();
      if (!video) return;
      // A manual choice after failed rollback replaces an element that is
      // already in error; only a new failure cancels this preparation.
      var previousError = (retry || state.switchFailed) && video.error;
      watchAudioVideo(state, video);
      var preparing = state.preparing = {track: track, retry: retry, abort: new AbortController(), timer: null, started: Date.now()};
      track.prepareFailed = false;
      if (!automatic) notify('Готовлю озвучку «' + audioName(track) + '»…');
      function fail(error) {
        if (state.preparing !== preparing) return;
        track.prepareFailed = true;
        // The panel marked the chosen item; the previous track still plays.
        markSelected(state);
        cancelPreparation(state);
        console.warn('Homelab external audio:', error.message);
        report('audio-external-failed', {track: track.label, reason: error.message}, state.work);
        notify('Не удалось подготовить озвучку «' + audioName(track) + '»');
        if (retry) {
          state.switchFailed = true;
          phase('failed', state.work);
        }
      }
      function expire() { fail(new Error('Preparation timed out')); }
      // A suspended tab can receive a response or retry before its overdue timeout.
      function inTime() {
        if (state.preparing !== preparing) return false;
        if (active !== state || Lampa.Player.playdata() !== state.work || Lampa.PlayerVideo.video() !== video || video.error && video.error !== previousError) {
          stopAudioSwitch(state);
          return false;
        }
        if (Date.now() < preparing.started + limit) return true;
        expire();
        return false;
      }
      function attempt() {
        if (!inTime()) return;
        paintTrack(state, track);
        // Retry prepares the same track at the saved position. The failed
        // replacement element can still report zero before metadata.
        var at = retry && state.pendingPlayback ? state.pendingPlayback.time : undefined;
        audioFetch(new URL(externalUrl(track, at), window.location.href).href, {signal: preparing.abort.signal, cache: 'no-store'}).then(function (response) {
          if (!inTime()) return;
          if (response.ok) {
            track.ready = true;
            cancelPreparation(state);
            if (automatic && Date.now() >= state.autoUntil + AUTO_PREPARE_MS - AUTO_APPLY_MS) return lateTrack(state, track);
            return selectTrack(state, track, true, retry);
          }
          if (response.status === 503 || response.status === 429) {
            preparing.timer = setTimeout(attempt, response.status === 429 ? 10000 : 2000);
            return;
          }
          throw new Error('HTTP ' + response.status);
        }).catch(fail);
      }
      preparing.timeout = setTimeout(expire, limit);
      attempt();
    }

    function seriesPlayback(work) {
      var list = Lampa.PlayerPlaylist && typeof Lampa.PlayerPlaylist.get === 'function' ? Lampa.PlayerPlaylist.get() : work.playlist;
      return Array.isArray(list) && list.length > 1;
    }

    function embeddedFallback(work) {
      var state = active;
      var url = state && state.work === work && work.homelab_external_audio && masterUrl(work);
      var carrier = url && carrierTrack(state, url);
      return carrier && state.tracks.indexOf(carrier) !== -1 ? carrier : null;
    }

    function audioRenditionError(data) {
      return Boolean(data.frag && data.frag.type === 'audio') || data.parent === 'audio' || /^audioTrack/.test(data.details || '');
    }

    function markExternalFailure(failed, layout) {
      if (!failed) return;
      // A layout never changes; a failed rendition is prepared again when chosen.
      if (layout) failed.unsupported = true;
      else { failed.ready = false; failed.failed = true; }
    }

    function abandonExternal(work, reason) {
      var carrier = embeddedFallback(work);
      if (!carrier) return;
      var failed = selectedTrack(active, masterUrl(work));
      var layout = reason === 'unsupported fragment layout';
      markExternalFailure(failed, layout);
      console.warn('Homelab external audio:', reason);
      report('audio-external-fallback', {track: failed && failed.label, to: carrier.label, reason: reason}, work);
      // Once per voice and play: a voice failing again stays quiet.
      var state = active;
      var key = (failed ? failed.key : '') + (layout ? ':layout' : '');
      state.fallbackNotices = state.fallbackNotices || {};
      if (!state.fallbackNotices[key]) {
        state.fallbackNotices[key] = true;
        var name = failed ? 'Озвучка «' + audioName(failed) + '»' : 'Внешняя озвучка';
        notify(name + (layout ? ' не подходит к этому видео' : ' недоступна') + ' — включена встроенная');
      }
      selectTrack(state, carrier, true);
      // The failed external voice is not a viable rollback target.
      if (state.change) state.change.returning = true;
      repaintTracks(state);
    }

    function selectedTrack(state, url) {
      var external = state.work.homelab_external_audio;
      var index = Number(url.searchParams.get('audio') || 0);
      return (state.tracks || []).filter(function (track) {
        return external ? track.external && track.key === external.key : !track.external && track.index === index;
      })[0] || null;
    }

    function carrierTrack(state, url) {
      var index = Number(url.searchParams.get('audio') || 0);
      var embedded = (state.tracks || []).filter(function (track) { return !track.external; });
      var current = embedded.filter(function (track) { return track.index === index; })[0];
      if (current && current.aac) return current;
      return embedded.filter(function (track) { return track.aac; })[0] || current || {index: index};
    }

    // ── ASS/SSA subtitles drawn with JASSUB, fonts and the text fallback ──
    var assModule = null;
    var assImport;
    var lastSubtitles = null;

    function assSupported() {
      if (window.HomelabJassub) return true;
      if (assImport === undefined) {
        // A Function keeps engines without dynamic import able to parse the plugin.
        try { assImport = new Function('url', 'return import(url)'); } catch (error) { assImport = null; }
      }
      return Boolean(assImport && typeof TextDecoder !== 'undefined' && typeof Worker !== 'undefined' &&
        typeof WebAssembly === 'object' && window.HTMLCanvasElement &&
        typeof window.HTMLCanvasElement.prototype.transferControlToOffscreen === 'function');
    }

    function loadAssRenderer(base) {
      if (window.HomelabJassub) return Promise.resolve(window.HomelabJassub);
      if (!assModule) {
        assModule = Promise.resolve().then(function () { return assImport(base + 'jassub.js'); }).then(function (module) {
          return module.default;
        }, function (error) { assModule = null; throw error; });
      }
      return assModule;
    }

    function decodeSubtitle(buffer) {
      var bytes = new Uint8Array(buffer);
      if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
      if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
      // Russian releases without a BOM are often still Windows-1251.
      try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes); }
      catch (error) { return new TextDecoder('windows-1251').decode(bytes); }
    }

    function fetchBytes(url, cancelled, attempts, init) {
      return audioFetch(url, init).then(function (response) {
        // The sidecar answers 503 while its download slots are busy.
        if ((response.status === 503 || response.status === 429) && attempts > 1 && !cancelled()) {
          var delay = Math.min(10, Number(response.headers && response.headers.get('Retry-After')) || 2) * 1000;
          return new Promise(function (resolve) { setTimeout(resolve, delay); }).then(function () {
            if (cancelled()) throw new Error('cancelled');
            return fetchBytes(url, cancelled, attempts - 1, init);
          });
        }
        if (!response.ok) throw new Error('download failed: ' + response.status);
        return response.arrayBuffer();
      });
    }

    function fetchFonts(urls, cancelled) {
      // JASSUB would request every font at once and never retry; two at a
      // time with retries gets them all. A font that still fails falls back.
      var fonts = [];
      var next = 0;
      function worker() {
        if (next >= urls.length || cancelled()) return Promise.resolve();
        var url = urls[next++];
        return fetchBytes(url, cancelled, 5).then(function (buffer) {
          fonts.push(new Uint8Array(buffer));
        }, function (error) {
          if (!cancelled()) console.warn('Homelab ASS font:', url, error && error.message);
        }).then(worker);
      }
      // A stalled torrent must not hold the subtitles back for minutes.
      var timer;
      var deadline = new Promise(function (resolve) { timer = setTimeout(resolve, 30000); });
      return Promise.race([Promise.all([worker(), worker()]), deadline]).then(function () {
        clearTimeout(timer);
        return fonts.slice();
      });
    }

    // Lampa's subtitle delay; JASSUB draws at mediaTime + timeOffset.
    function subtitleOffset() {
      return -(parseInt(Lampa.Storage.get('player_subs_shift_time', '0'), 10) || 0);
    }

    function enabled(name, fallback) {
      var value = Lampa.Storage.field(name);
      return value === undefined || value === null ? fallback : value === true || value === 'true';
    }

    // Converted SRT has no style of its own: it follows Lampa's subtitle
    // settings (sizes at the sidecar's PlayResY 288).
    function textStyle(header) {
      var size = {small: 14, normal: 17, large: 21}[Lampa.Storage.field('subtitles_size')] || 17;
      var backdrop = enabled('subtitles_backdrop', false);
      var stroke = enabled('subtitles_stroke', true);
      return header.replace(/^Style: Default,.*$/m, 'Style: Default,Arial,' + size + ',&H00FFFFFF,&H000000FF,' +
        (backdrop ? '&H60000000' : '&H00000000') + ',&H80000000,0,0,0,0,100,100,0,0,' +
        (backdrop ? '3,1.5,0' : stroke ? '1,0.9,0.4' : '1,0,0') + ',2,20,20,14,1');
    }

    // JASSUB draws on new video frames only; a paused one is drawn on request.
    function redrawFrame(instance, video) {
      return instance.manualRender({mediaTime: video.currentTime, width: video.videoWidth, height: video.videoHeight});
    }

    function hideAss(state, why) {
      if (state.assActive || state.assInstance) {
        report('ass-destroy', {why: why, track: state.assActive && state.assActive.label, renderer: Boolean(state.assInstance)}, state.work);
      }
      state.assActive = null;
      state.assRequest = (state.assRequest || 0) + 1;
      if (state.assStop) state.assStop();
      state.assStop = null;
      if (state.assSeeked) state.assSeeked();
      state.assSeeked = null;
      if (!state.assInstance) return;
      try { state.assInstance.destroy(); } catch (error) {}
      state.assInstance = null;
    }

    // Why a drawn track is shown: Lampa or its menu set the mode, a remembered
    // choice, a plain-text track switching to its drawn version, a new video.
    var assWhy = null;

    function showWith(item, why) {
      assWhy = why;
      try { item.mode = 'showing'; } finally { assWhy = null; }
    }

    function showAss(state, item, why) {
      var video = Lampa.PlayerVideo.video();
      if (state.assActive === item && state.assVideo === video) return;
      var created = {
        why: why, track: item.label, embedded: Boolean(item.homelabAss.events),
        same: state.assActive === item, newVideo: Boolean(state.assVideo) && state.assVideo !== video
      };
      hideAss(state, created.newVideo ? 'new-video' : 'replace');
      report('ass-create', created, state.work);
      state.assActive = item;
      state.assVideo = video;
      var request = state.assRequest;
      function cancelled() { return active !== state || state.assRequest !== request; }
      var base = new URL(state.assRenderer, window.location.href).href;
      function seeked() {
        var instance = state.assInstance;
        if (!instance || !video.paused) return;
        instance.ready.then(function () {
          if (state.assInstance === instance) return redrawFrame(instance, video);
        }).catch(function () {});
      }
      // A paused seek does not always report its frame to JASSUB.
      video.addEventListener('seeked', seeked);
      state.assSeeked = function () { video.removeEventListener('seeked', seeked); };
      if (item.homelabAss.events) return showEmbeddedAss(state, item, video, base, cancelled);
      // Online files: only the plugin may make the sidecar fetch one.
      var content = fetchBytes(new URL(item.homelabAss.url, window.location.href).href, cancelled, item.homelabAss.online ? 3 : 5,
        item.homelabAss.online ? {headers: {'X-Homelab-Subtitles': '1'}} : undefined);
      Promise.all([loadAssRenderer(base), content, fetchFonts(item.homelabAss.fonts, cancelled), fontLibrary(base)]).then(function (results) {
        if (cancelled()) return;
        var Renderer = results[0];
        var text = decodeSubtitle(results[1]);
        if (item.homelabAss.online) item.homelabAss.text = CONVERTED_MARK.test(text);
        // Converted text follows Lampa's subtitle settings, as embedded SRT does.
        if (item.homelabAss.text) text = textStyle(text);
        if (item.homelabAss.signs) {
          text = signsOnly(text);
          if (!/^Dialogue:/im.test(text)) Lampa.Noty.show('В этих субтитрах надписи не отделены от реплик');
        }
        state.assInstance = new Renderer(rendererOptions(base, video, text, results[2], results[3]));
        paintSubtitle(state, item);
        seeked(); // a paused video shows no new frame to draw on
      }).catch(function (error) {
        if (active !== state || state.assRequest !== request) return;
        console.warn('Homelab ASS:', error && error.message);
        report('ass-failed', {track: item.label, reason: error && error.message}, state.work);
        hideAss(state, 'failed');
        updateSignsToggle();
        paintSubtitle(state, item);
        if (item.homelabAss.online) {
          Lampa.Noty.show('Субтитры показаны простым текстом');
          return onlineFallback(state, item);
        }
        Lampa.Noty.show('Не удалось показать ASS-субтитры');
      });
    }

    // Releases name the styles of on-screen text: "Sign 3", "Title",
    // "Надпись серии", a translator's "Примечание". Dialogue styles are
    // named after speakers or "Text", "Default".
    // Word starts only: "Subtitles" and "Design" are dialogue styles.
    // Captions and interface messages (game windows, system notices) are on-screen text too.
    var SIGN_STYLE = /(^|[\s_\-])(sign|title|note|caption|interface)|надпис|тайтл|примеч|интерфейс/i;

    function signsOnly(text) {
      var style = 3; // the V4+ column order, until a Format line says otherwise
      var height = 288; // libass's frame height when the script names none
      return text.split(/\r?\n/).filter(function (line) {
        var resolution = /^PlayResY:\s*(\d+)/i.exec(line);
        if (resolution) height = parseInt(resolution[1], 10) || height;
        var format = /^Format:(.*)$/i.exec(line);
        if (format) {
          style = format[1].split(',').map(function (name) { return name.trim().toLowerCase(); }).indexOf('style');
          return true;
        }
        if (!/^Dialogue:/i.test(line)) return true;
        if (style < 0) return false;
        var fields = line.slice(line.indexOf(':') + 1).split(',');
        return SIGN_STYLE.test(fields[style] || '') || typeset(fields.slice(style + 6).join(','), height);
      }).join('\n');
    }

    // Some groups type a sign in the dialogue style: an episode title, a
    // "Next time" card, credits. Such a line is placed and styled by hand;
    // a placed line of dialogue rarely carries more than its position. A card
    // in the middle of the frame, where dialogue is not put, needs one tag.
    var TYPESET_TAGS = [/\\fade?\(/, /\\(blur|be)\d/, /\\fs\d/, /\\fsc[xy]\d/, /\\[1-4]?c&H/i, /\\fr[xyz]?-?\d/,
      /\\i?clip\(/, /\\fn[^\\}]/, /\\org\(/, /\\bord\d/, /\\shad\d/];

    function typeset(text, height) {
      var place = /\\(?:pos|move)\(\s*[\d.-]+\s*,\s*([\d.-]+)/.exec(text);
      if (!place) return false;
      var tags = TYPESET_TAGS.filter(function (tag) { return tag.test(text); }).length;
      var y = parseFloat(place[1]) / height;
      return tags >= 2 || tags === 1 && y > 0.3 && y < 0.7;
    }

    // Windows fonts subtitles often name without attaching them, and the
    // metric-compatible fonts the sidecar serves instead: the same widths keep
    // signs inside the boxes they were typeset for.
    var FONT_STAND_INS = {
      'comic sans ms': ['Comic Relief', 'comic-relief'], 'times new roman': ['Tinos', 'tinos'],
      'courier new': ['Cousine', 'cousine'], 'calibri': ['Carlito', 'carlito']
    };

    // Family names from a font's name table (the first font of a collection).
    function fontFamilies(bytes) {
      var names = [];
      try {
        var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        var start = view.getUint32(0) === 0x74746366 ? view.getUint32(12) : 0; // 'ttcf'
        for (var i = 0; i < view.getUint16(start + 4); i++) {
          var record = start + 12 + i * 16;
          if (view.getUint32(record) !== 0x6e616d65) continue; // 'name'
          var table = view.getUint32(record + 8);
          var strings = table + view.getUint16(table + 4);
          for (var j = 0; j < view.getUint16(table + 2); j++) {
            var entry = table + 6 + j * 12;
            var id = view.getUint16(entry + 6);
            if (id !== 1 && id !== 16) continue;
            var wide = view.getUint16(entry) !== 1; // Unicode and Windows names are UTF-16BE
            var length = view.getUint16(entry + 8);
            var offset = strings + view.getUint16(entry + 10);
            var text = '';
            for (var k = 0; k < length; k += wide ? 2 : 1) {
              text += String.fromCharCode(wide ? view.getUint16(offset + k) : view.getUint8(offset + k));
            }
            names.push(text.trim().toLowerCase());
          }
        }
      } catch (error) {}
      return names;
    }

    // Fonts the sidecar kept from other releases; a release that names a font
    // without attaching it often finds it there.
    var libraryIndex = null;
    var libraryLoaded = 0;

    function fontLibrary(base) {
      if (!libraryIndex || Date.now() - libraryLoaded > 600000) {
        libraryLoaded = Date.now();
        var timer;
        // A slow sidecar must not hold the subtitles back.
        var timeout = new Promise(function (resolve, reject) {
          timer = setTimeout(function () { reject(new Error('font library: timeout')); }, 5000);
        });
        libraryIndex = Promise.race([audioFetch(new URL('../fonts/index.json', base).href), timeout]).then(function (response) {
          clearTimeout(timer);
          if (!response.ok) throw new Error('font library: HTTP ' + response.status);
          return response.json();
        }).then(function (index) {
          return {base: new URL('../fonts/', base).href, fonts: (index && index.fonts) || {}, families: (index && index.families) || {}};
        }).catch(function (error) {
          clearTimeout(timer);
          libraryIndex = null;
          console.warn('Homelab ASS fonts:', error && error.message);
          return {fonts: {}, families: {}};
        });
      }
      return libraryIndex;
    }

    function attachedFamilies(fonts) {
      var families = {};
      fonts.forEach(function (font) {
        if (typeof font !== 'string') fontFamilies(font).forEach(function (name) { families[name] = true; });
      });
      return families;
    }

    // Families drawn with their own font: attached ones, then library ones.
    function keptFamilies(attached, library) {
      var families = {};
      Object.keys(attached).concat(Object.keys(library.families)).forEach(function (name) { families[name] = true; });
      return families;
    }

    // Library files for the families `text` names that the release does not
    // attach. They load up front: JASSUB's own lookup by name and weight
    // misses names like "Roboto Light", and libass drops events without a font.
    function libraryFiles(text, library, attached, loaded) {
      var urls = [];
      function add(match, font) {
        var family = font.trim().toLowerCase();
        if (attached[family]) return match;
        (library.families[family] || []).forEach(function (file) {
          var url = library.base + file;
          if (!loaded[url]) { loaded[url] = true; urls.push(url); }
        });
        return match;
      }
      text.replace(/^Style:[^,]*,\s*([^,\r\n]*)/gm, add).replace(/\\fn([^\\}]*)/g, add);
      return urls;
    }

    function standInFonts(text, kept) {
      function rename(font) {
        // A font the release attaches is the one it was typeset with.
        if (kept[font.trim().toLowerCase()]) return font;
        var standIn = FONT_STAND_INS[font.trim().toLowerCase()];
        return standIn ? standIn[0] : font;
      }
      return text.replace(/^(Style:[^,]*,)([^,\r\n]*)/gm, function (match, head, font) {
        return head + rename(font);
      }).replace(/\\fn([^\\}]*)/g, function (match, font) {
        return '\\fn' + rename(font);
      });
    }

    function rendererOptions(base, video, content, fonts, library, loaded) {
      var attached = attachedFamilies(fonts);
      var urls = libraryFiles(content, library, attached, loaded || {});
      content = standInFonts(content, keptFamilies(attached, library));
      // The fallback and the fonts the styles use load up front: JASSUB
      // fetches the rest on demand, and libass skips an event without a font
      // (even a drawn mask) in the frames drawn meanwhile.
      fonts = fonts.concat(base + 'default.woff2', urls);
      Object.keys(FONT_STAND_INS).forEach(function (name) {
        var standIn = FONT_STAND_INS[name];
        if (new RegExp('^Style:[^,]*,\\s*' + standIn[0] + '\\s*,', 'im').test(content)) {
          fonts.push(base + standIn[1] + '-regular.ttf', base + standIn[1] + '-bold.ttf');
        }
      });
      var available = {'liberation sans': base + 'default.woff2'};
      Object.keys(library.fonts).forEach(function (key) { available[key] = library.base + library.fonts[key]; });
      Object.keys(FONT_STAND_INS).forEach(function (name) {
        var standIn = FONT_STAND_INS[name];
        // JASSUB fetches one only when libass asks for it by name and weight.
        available[standIn[0].toLowerCase()] = base + standIn[1] + '-regular.ttf';
        available[standIn[0].toLowerCase() + ' bold'] = base + standIn[1] + '-bold.ttf';
      });
      return {
        video: video, subContent: content, fonts: fonts, timeOffset: subtitleOffset(),
        workerUrl: base + 'jassub-worker.js', wasmUrl: base + 'jassub-worker.wasm',
        modernWasmUrl: base + 'jassub-worker-modern.wasm',
        availableFonts: available
      };
    }

    function showEmbeddedAss(state, item, video, base, cancelled) {
      // The sidecar reads the stream from the playback position as it plays;
      // each poll reports where playback is and brings the events read since.
      var url = new URL(item.homelabAss.events, window.location.href);
      var fonts = fetchFonts(item.homelabAss.fonts, cancelled);
      var offset = 0;
      var track = null;
      var seen = new Set();
      var busy = false;
      var again = false;
      var queue = [];
      var renderer = null;
      var kept = {};
      var attached = {};
      var library = null;
      var loaded = {};
      var errors = 0;
      var timer = null;
      function fail(error) {
        if (cancelled()) return;
        console.warn('Homelab embedded ASS:', error && error.message);
        report('ass-failed', {track: item.label, embedded: true, reason: error && error.message}, state.work);
        hideAss(state, 'failed');
        fallBackToText(state, item);
      }
      function deliver() {
        if (!renderer || !queue.length || cancelled()) return;
        var lines = queue.splice(0, queue.length);
        renderer.then(function (instance) {
          if (cancelled()) return;
          var text = lines.join('\n');
          var urls = libraryFiles(text, library, attached, loaded);
          return Promise.resolve(urls.length && instance.renderer.addFonts(urls)).then(function () {
            return instance.renderer.processData(standInFonts(text, kept));
          }).then(function () {
            // A paused frame would keep missing the events that arrived after it.
            if (video.paused && !cancelled()) return redrawFrame(instance, video);
          });
        }).catch(fail);
      }
      function schedule(delay) {
        clearTimeout(timer);
        timer = setTimeout(poll, delay);
      }
      function poll() {
        clearTimeout(timer);
        if (cancelled()) return;
        // One request at a time: a seek during a request asks again after it.
        if (busy) { again = true; return; }
        busy = true;
        again = false;
        url.searchParams.set('at', Math.max(0, Number(video.currentTime) || 0).toFixed(1));
        url.searchParams.set('from', String(offset));
        if (track !== null) url.searchParams.set('track', String(track));
        audioFetch(url.href, {cache: 'no-store'}).then(function (response) {
          if (!response.ok) throw new Error('events: HTTP ' + response.status);
          return response.json();
        }).then(function (data) {
          if (cancelled()) return;
          busy = false;
          if (data.failed) return fail(new Error('the sidecar could not read the subtitles'));
          errors = 0;
          // A restarted sidecar numbers its events anew; seen ones are skipped.
          track = data.track;
          offset = data.next;
          (data.lines || []).forEach(function (line) {
            // Overlapping windows and a forgotten track resend events.
            if (!seen.has(line)) { seen.add(line); queue.push(line); }
          });
          if (!renderer && data.header) {
            renderer = Promise.all([loadAssRenderer(base), fonts, fontLibrary(base)]).then(function (results) {
              if (cancelled()) throw new Error('cancelled');
              var Renderer = results[0];
              attached = attachedFamilies(results[1]);
              library = results[2];
              kept = keptFamilies(attached, library);
              var header = item.homelabAss.text ? textStyle(data.header) : data.header;
              state.assInstance = new Renderer(rendererOptions(base, video, header, results[1], library, loaded));
              var instance = state.assInstance;
              return instance.ready.then(function () { return instance; });
            });
            renderer.catch(fail);
          }
          deliver();
          schedule(data.more || again ? 0 : 3000);
        }).catch(function (error) {
          busy = false;
          if (cancelled()) return;
          if (++errors >= 5) return fail(error);
          schedule(3000);
        });
      }
      function seeking() {
        // Ask for the new position at once instead of at the next poll.
        if (busy) again = true;
        else schedule(300);
      }
      video.addEventListener('seeking', seeking);
      state.assStop = function () {
        clearTimeout(timer);
        video.removeEventListener('seeking', seeking);
      };
      poll();
    }

    function fallBackToText(state, item) {
      state.embeddedBroken[item.homelabAss.stream] = true;
      if (state.subtitleList) withAss(state, state.subtitleList);
      Lampa.Noty.show('ASS-субтитры недоступны, показан простой текст');
      report('ass-fallback', {stream: item.homelabAss.stream}, state.work);
      var original = item.homelabOriginal;
      if (!original || active !== state) return;
      original.selected = true;
      original.mode = 'showing';
      Lampa.PlayerVideo.subsview(true);
      // The menu's choice is remembered from this list.
      if (state.subtitles) state.subtitles = state.subtitles.map(function (sub) { return sub === item ? original : sub; });
      updateSignsToggle();
    }

    function defineMode(state, item) {
      // Lampa's menu switches subtitles through `mode`, like hls.js tracks.
      Object.defineProperty(item, 'mode', {
        enumerable: true,
        get: function () { return state.assActive === item && state.assHiding !== item ? 'showing' : 'disabled'; },
        set: function (value) {
          if (value === 'showing') {
            // The replaced hls.js track must not draw its plain text too.
            if (item.homelabOriginal && item.homelabOriginal.mode === 'showing') item.homelabOriginal.mode = 'disabled';
            if (state.assHiding === item) state.assHiding = null;
            showAss(state, item, assWhy || 'mode');
          } else if (state.assActive === item && state.assHiding !== item) {
            // Lampa's menu disables every track before showing the chosen
            // one; choosing the track already drawn keeps its renderer.
            state.assHiding = item;
            Promise.resolve().then(function () {
              if (state.assHiding !== item) return;
              state.assHiding = null;
              if (state.assActive === item) hideAss(state, 'off');
            });
          }
        }
      });
      return item;
    }

    var TEXT_CODECS = {ass: true, ssa: true, subrip: true, text: true};

    function embeddedItems(state) {
      var originals = state.hlsSubs || [];
      var data = state.embedded;
      // hls.js lists GST's text subtitles in file order; JASSUB draws them
      // instead when the sidecar's probe lines up with them (SRT converted).
      if (!data || data.subtitles.length !== originals.length) return originals;
      // GST turns double quotes in a title into single ones, and names a
      // stream whose tags it lost "Subtitle N".
      function title(text) { return plain(text || '').replace(/[\u2033\u2019]/g, '').trim(); }
      var aligned = data.subtitles.every(function (sub, i) {
        var label = title(originals[i].label);
        return !sub.title || label === title(sub.title) || /^Subtitle \d+$/.test(label);
      });
      if (!aligned) return originals;
      var base = '/homelab-media/' + encodeURIComponent(state.work.homelab_torrent_hash) + '/' + state.work.homelab_file_index + '/';
      return originals.map(function (original, i) {
        var sub = data.subtitles[i];
        if (!TEXT_CODECS[sub.codec] || !Number.isInteger(sub.stream) || state.embeddedBroken[sub.stream]) return original;
        if (original.homelabAss) return original;
        var item = state.embeddedProxies[sub.stream];
        if (!item) {
          item = state.embeddedProxies[sub.stream] = defineMode(state, {
            homelabAss: {
              stream: sub.stream, events: base + 'sub/' + sub.stream, text: sub.codec !== 'ass' && sub.codec !== 'ssa',
              fonts: (data.fonts || []).filter(Number.isInteger).map(function (id) {
                return new URL(base + 'attachment/' + id, window.location.href).href;
              })
            }
          });
        }
        // A reload brings new hls.js tracks; the item stays the same.
        item.index = original.index;
        item.label = item.homelabLabel = subtitleLabel(sub.title, sub.language, false);
        item.homelabSigns = signsTitle(sub.title);
        item.homelabLanguage = sub.language || '';
        item.homelabSource = {title: sub.title || original.label, language: sub.language || '', external: false};
        // Choices are remembered by GST's name, which a choice made before
        // this probe arrived also used.
        item.gstTitle = original.label;
        item.selected = original.selected;
        item.homelabOriginal = original;
        return item;
      });
    }

    // ── The subtitle menu: labels, signs-only toggle, embedded and external items ──
    // Menu labels read "<who>: <what>", like the audio menu: the group or the
    // language, then full subtitles or signs only. External files end in
    // "(внешние)", as external audio ends in "(внешняя)".
    // Words match whole only: JS's \b knows no Cyrillic letters.
    function words(list) { return new RegExp('(^|[^0-9A-Za-zА-Яа-яЁё])(' + list + ')(?=$|[^0-9A-Za-zА-Яа-яЁё])', 'gi'); }
    var FULL_WORDS = words('full|полные|полн[а-яё]*');
    var SIGNS_WORDS = words('signs?|forced|songs?|надпис[а-яё]*|песни');
    var NOISE_WORDS = words('[a-z]{2}-[a-z]{2}|только|от|by|full|полные|полн[а-яё]*|signs?|forced|songs?|надпис[а-яё]*|песни|и|and|subs?|subtitles?|субтитры|' +
      'srt|ass|ssa|rus|ru|russian|русские|русский|eng|en|english|английские|английский|jpn|ja|japanese|японские|японский|ukr|uk|украинские|украинский');
    var LANGUAGES = {
      rus: 'Русские', ru: 'Русские', eng: 'Английские', en: 'Английские', jpn: 'Японские', ja: 'Японские',
      ukr: 'Украинские', uk: 'Украинские'
    };
    function signsTitle(title) {
      title = String(title || '');
      // Full subtitles that mention signs ("Full + Signs") are still full.
      return !title.match(FULL_WORDS) && !!title.match(SIGNS_WORDS);
    }

    function subtitleParts(title, language, signs) {
      title = String(title || '').replace(/["'«»\u2033\u2019]/g, '').trim();
      if (signs === undefined) signs = signsTitle(title);
      var lang = LANGUAGES[String(language || '').toLowerCase()] || '';
      var group = title.replace(NOISE_WORDS, '$1').replace(/[\[\]()]/g, ' ')
        .replace(/^[\s\-_.,:;|/+&]+|[\s\-_,:;|/+&]+$/g, '').replace(/\s+/g, ' ');
      if (/^[\d\s]*$/.test(group)) group = ''; // "Субтитры 2": tracks are numbered later
      return {title: title, group: group, lang: lang, signs: signs};
    }

    function capitalized(text) {
      return text.charAt(0).toUpperCase() + text.slice(1);
    }

    function subtitleLabel(title, language, external, signs) {
      var parts = subtitleParts(title, language, signs);
      var who = parts.group || parts.lang || parts.title || 'Субтитры';
      var what = parts.signs ? 'надписи' : 'полные';
      // A group says nothing of the language unless it is the usual Russian.
      if (parts.group && parts.lang && parts.lang !== 'Русские') what += ', ' + parts.lang.toLowerCase();
      return plain(capitalized(who) + ': ' + what + (external ? ' (внешние)' : ''));
    }

    // The subtitle menu: the group or the language as the title, then what
    // the track covers, whether ASS draws it with its styles and where it is from.
    var SDH_WORDS = words('sdh|cc|hoh|слабослыш[а-яё]*');

    function subtitleSource(item) {
      return item.homelabSource || {title: item.label, language: subtitleLanguage(item), external: Boolean(item.external)};
    }

    function subtitleTitle(item) {
      var source = subtitleSource(item);
      var parts = subtitleParts(cleanName(source.title).replace(SDH_WORDS, '$1'), source.language, subtitleSigns(item));
      return capitalized(parts.group || parts.lang || languageName(source.language) || 'Субтитры');
    }

    function subtitleDetails(state, item) {
      var source = subtitleSource(item);
      var parts = subtitleParts(source.title, source.language, subtitleSigns(item));
      var details = [];
      if (state.assActive === item && !state.assInstance) details.push('загружаются…');
      if (state.subtitles && matchingTrack(state.subtitles, state.preferences.subtitles) === item) details.push('★ для сериала');
      details.push(parts.signs ? 'надписи' : String(source.title || '').match(SDH_WORDS) ? 'полные, для слабослышащих' : 'полные');
      var title = item.homelabTitle || subtitleTitle(item);
      if (parts.lang && title.indexOf(parts.lang) !== 0) details.push(parts.lang.toLowerCase());
      if (item.homelabAss && !item.homelabAss.text) details.push('ASS со стилями');
      details.push(source.online ? 'от источника' : source.external ? 'внешние' : 'встроенные');
      return details.join(' · ');
    }

    function paintSubtitle(state, item) {
      if (item.homelabItem) paintItem(item.homelabItem, item.homelabTitle || subtitleTitle(item), subtitleDetails(state, item));
    }

    function repaintSubtitles(state) {
      (state.subtitleList || []).forEach(function (item) { if (!item.homelabOff) paintSubtitle(state, item); });
    }

    // Our own first item: Lampa inserts its «Отключено» only into a list without one.
    function offItem(list) {
      var item = {index: -1, title: 'Выкл.', homelabOff: true};
      Object.defineProperty(item, 'selected', {
        enumerable: true,
        get: function () { return !list.some(function (sub) { return sub !== item && sub.mode === 'showing'; }); },
        set: function () {}
      });
      // Lampa's menu sets the chosen item's mode; this one is never a track.
      Object.defineProperty(item, 'mode', {enumerable: true, get: function () { return 'disabled'; }, set: function () {}});
      return item;
    }

    function decorateSubtitles(items) {
      var seen = {};
      items.forEach(function (item) {
        var title = subtitleTitle(item);
        var key = title + '|' + subtitleSigns(item) + '|' + Boolean(subtitleSource(item).external);
        seen[key] = (seen[key] || 0) + 1;
        item.homelabTitle = seen[key] > 1 ? title + ' (' + seen[key] + ')' : title;
        hidden(item, 'onDraw', drawSubtitle);
      });
      return items;
    }

    // Tracks that come out with the same label are numbered in menu order, so
    // they stay apart and a choice by label finds the same one next episode.
    function numberLabels(items) {
      var seen = {};
      items.forEach(function (item) {
        if (!item.homelabLabel) return;
        var count = seen[item.homelabLabel] = (seen[item.homelabLabel] || 0) + 1;
        item.label = count > 1 ? item.homelabLabel + ' ' + count : item.homelabLabel;
      });
      return items;
    }

    function assItems(state, data) {
      var base = '/homelab-media/' + encodeURIComponent(state.work.homelab_torrent_hash) + '/';
      var items = [];
      (data.subtitles || []).filter(function (sub) { return Number.isInteger(sub.file); }).forEach(function (sub, number) {
        var fonts = (sub.fonts || []).filter(Number.isInteger).map(function (id) {
          return new URL(base + id + '/raw', window.location.href).href;
        });
        [false, true].forEach(function (signs) {
          items.push(defineMode(state, {
            index: 1000 + number * 2 + (signs ? 1 : 0), external: true, language: sub.language || '',
            label: subtitleLabel(sub.title, sub.language, true, signs),
            homelabLabel: subtitleLabel(sub.title, sub.language, true, signs),
            homelabAss: {url: base + sub.file + '/raw', fonts: fonts, signs: signs}, homelabSigns: signs,
            homelabSource: {title: sub.title, language: sub.language || '', external: true}
          }));
        });
      });
      return numberLabels(items);
    }

    function withAss(state, list) {
      if (!state.hlsSubs) state.hlsSubs = list.filter(function (item) { return !item.homelabAss && !item.homelabOff; });
      var items = embeddedItems(state);
      // Tracks the plugin does not rename keep GST's name, which can carry markup.
      items.forEach(function (item) {
        if (!item.homelabAss && /[<>"'`]/.test(item.label)) item.label = plain(item.label);
      });
      var all = decorateSubtitles(numberLabels(items.concat(state.assItems || [])));
      list.splice.apply(list, [0, list.length].concat(all.length ? [offItem(list)].concat(all) : []));
      // A plain-text track already showing switches to its drawn version.
      items.forEach(function (item) {
        if (item.homelabOriginal && item.homelabOriginal.mode === 'showing') showWith(item, 'drawn');
      });
      return list;
    }

    function applySubtitles(state, list) {
      // Native TextTrack accessors live on the prototype; hls.js uses own
      // accessors. Keep either real object so its playback setter stays intact.
      var subtitles = list.filter(function (sub) {
        return sub.index !== -1 && (!sub.kind || sub.kind === 'subtitles' || sub.kind === 'captions') &&
          ['disabled', 'hidden', 'showing'].indexOf(sub.mode) !== -1;
      });
      if (!subtitles.length) { updateTrackMenu(state); return updateSignsToggle(); }
      state.subtitles = subtitles;
      var preference = state.preferences.subtitles || state.restoreSubtitle;
      if (preference) {
        var selected = matchingTrack(subtitles, preference);
        subtitles.forEach(function (sub) {
          if (sub === selected) return;
          sub.selected = false;
          sub.mode = 'disabled';
        });
        // Leave a showing track alone: re-enabling would restart its renderer.
        if (selected) {
          selected.selected = true;
          if (selected.mode !== 'showing') {
            report('subtitle-switch', {auto: true, track: selected.label}, state.work);
            showWith(selected, 'preference');
          }
        }
        Lampa.PlayerVideo.subsview(Boolean(selected));
        delete state.restoreSubtitle;
      }
      updateTrackMenu(state);
      updateSignsToggle();
    }

    // One press switches between signs only and full subtitles of the same
    // release: the other item of an external file, or the embedded track of
    // the same language that covers the other part.
    function subtitleSigns(item) {
      return item.homelabSigns !== undefined ? item.homelabSigns : signsTitle(item.label);
    }

    function subtitleLanguage(item) {
      var language = languageCode(item.homelabLanguage !== undefined ? item.homelabLanguage : item.language || item.lang);
      return language === 'und' ? '' : language;
    }

    function subtitleFile(item) {
      // Online forced and full come as separate files of one language.
      return item.homelabAss && !item.homelabAss.online && item.homelabAss.url || null;
    }

    // "AniLibria" of "AniLibria: надписи".
    function subtitleGroup(item) {
      var label = item.homelabLabel || subtitleLabel(item.label, subtitleLanguage(item), false);
      return label.slice(0, label.lastIndexOf(': '));
    }

    function showingSubtitle(state) {
      return (state.subtitles || []).filter(function (sub) { return sub.mode === 'showing'; })[0] || null;
    }

    function counterpart(state, current) {
      var list = state.subtitles || [];
      var at = list.indexOf(current);
      if (at === -1) return null;
      var signs = subtitleSigns(current);
      var file = subtitleFile(current);
      var candidates = list.filter(function (sub) {
        if (sub === current || subtitleSigns(sub) === signs || subtitleFile(sub) !== file) return false;
        return file || subtitleLanguage(sub) === subtitleLanguage(current);
      });
      var group = subtitleGroup(current);
      var same = candidates.filter(function (sub) { return subtitleGroup(sub) === group; });
      // Without a language only the same group is known to be the same release.
      if (!file && !subtitleLanguage(current)) candidates = same;
      // Of several, the nearest in the menu: a release lists its pair together.
      return (same.length ? same : candidates).reduce(function (best, sub) {
        return !best || Math.abs(list.indexOf(sub) - at) < Math.abs(list.indexOf(best) - at) ? sub : best;
      }, null);
    }

    // A second press returns to the track the first one came from.
    function toggleTarget(state, current) {
      var origin = state.signsOrigin;
      if (origin && origin.to === current && (state.subtitles || []).indexOf(origin.from) !== -1) return origin.from;
      return counterpart(state, current);
    }

    var toggling = false;

    function toggleSigns() {
      var state = active;
      if (!state || Lampa.Player.playdata() !== state.work) return;
      var current = showingSubtitle(state);
      var target = current && toggleTarget(state, current);
      if (!target) return;
      state.signsOrigin = {from: current, to: target};
      // The steps of Lampa's subtitle menu: its subsview event remembers the choice.
      (state.subtitleList || []).concat(state.subtitles).forEach(function (sub) {
        if (sub === target) return;
        sub.mode = 'disabled';
        sub.selected = false;
      });
      target.mode = 'showing';
      target.selected = true;
      toggling = true;
      try { Lampa.PlayerPanel.listener.send('subsview', {status: true}); } finally { toggling = false; }
      if (Lampa.Noty) Lampa.Noty.show('Субтитры: ' + target.label);
    }

    // A panel button beside the subtitle menu, shown while the track on
    // screen has a counterpart. Lampa's controller and its mobile "more"
    // menu pick up any `.button.selector` with a tooltip.
    var signsButton = null;
    var SIGNS_ICON = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2">' +
      '<path d="M4 8h13l-3-3M20 16H7l3 3"/></svg>';

    function signsToggleButton() {
      if (signsButton) return signsButton;
      var jq = window.jQuery;
      var panel = jq && Lampa.PlayerPanel.render && Lampa.PlayerPanel.render();
      var menu = panel && panel.find('.player-panel__subs');
      if (!menu || !menu.length) return null;
      signsButton = jq('<div class="player-panel__homelab-signs button selector hide"></div>');
      signsButton.on('hover:enter', toggleSigns);
      menu.after(signsButton);
      return signsButton;
    }

    function updateSignsToggle() {
      var button = signsToggleButton();
      if (!button) return;
      var state = active && Lampa.Player.playdata() === active.work ? active : null;
      var current = state && showingSubtitle(state);
      var target = current && toggleTarget(state, current);
      button.toggleClass('hide', !target);
      // Lampa's mobile "more" menu takes each button's icon from its svg.
      // Only the icon on the panel; the tooltip names the track on screen.
      if (target) button.html(SIGNS_ICON + '<div class="tooltip">' + (subtitleSigns(current) ? 'Сейчас надписи' : 'Сейчас полные') + ' · переключить (S)</div>');
    }

    function adoptSubtitles(state) {
      if (state.subtitleList || !lastSubtitles || lastSubtitles.work !== state.work) return;
      state.subtitleList = lastSubtitles.list;
      state.hlsSubs = lastSubtitles.originals;
    }

    function installEmbedded(state, data) {
      if (!data || typeof data.renderer !== 'string' || !Array.isArray(data.subtitles)) return;
      if (!data.subtitles.some(function (sub) { return TEXT_CODECS[sub.codec]; })) return;
      state.assRenderer = data.renderer;
      state.embedded = data;
      adoptSubtitles(state);
      if (state.subtitleList) applySubtitles(state, withAss(state, state.subtitleList));
    }

    function installAss(state, data) {
      if (!data || typeof data.renderer !== 'string' || !Array.isArray(data.subtitles) || !data.subtitles.length) return;
      if (!assSupported()) return;
      state.assRenderer = data.renderer;
      // Pending lookups may repeat the first files and add more. Keep the
      // objects already attached to the renderer and any open menu.
      state.assItems = state.assItems || [];
      assItems(state, data).forEach(function (item) {
        if (state.assItems.some(function (known) {
          return subtitleFile(known) === subtitleFile(item) && known.homelabSigns === item.homelabSigns;
        })) return;
        item.index = 1000 + state.assItems.length;
        state.assItems.push(item);
      });
      if (!state.assItems.length) return;
      // Embedded subtitles may have arrived before this player state, or may
      // never arrive; then the external ones form the menu on their own.
      adoptSubtitles(state);
      if (!state.subtitleList) {
        state.subtitleList = [];
        state.hlsSubs = [];
      }
      applySubtitles(state, withAss(state, state.subtitleList));
      Lampa.PlayerPanel.setSubs(state.subtitleList);
    }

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

    // Native Select renders a snapshot, although PlayerPanel keeps the
    // mutable array. Use its own Scroll and selection callback, updating
    // rows in place so a late reply never closes the menu or moves focus.
    function trackRowKey(item, subtitles, position) {
      if (!subtitles) return item.external ? 'file:' + item.key : 'audio:' + item.index;
      if (item.external) return 'file:' + subtitleFile(item) + ':' + item.homelabSigns;
      return 'sub:' + (item.index === undefined ? position : item.index);
    }

    function updateTrackMenu(state) {
      if (state !== active || state.online || state.work !== Lampa.Player.playdata()) return;
      var failed = Object.keys(state.failures).length > 0;
      // Keep a way to retry even when no probe returned a playable choice.
      if (failed && !state.menu && dynamicMenus) {
        state.menu = [{label: 'Повторить поиск дорожек', ignore_translate: true}];
        Lampa.PlayerPanel.setTracks(state.menu);
      }
      var menu = state.openMenu;
      if (!menu || !menu.scroll) return;
      var items = menu.subtitles ? state.subtitleList || [] : state.tracks.length ? state.menu : [];
      var rows = menu.rows, scroll = menu.scroll;
      var wanted = {};
      function row(key, item) {
        wanted[key] = true;
        var entry = rows[key];
        if (!entry) {
          var node = Lampa.Template.get('selectbox_item', {title: '', subtitle: ''});
          entry = rows[key] = {node: node};
          node.on('hover:focus', function () {
            menu.focus = key;
            scroll.update(node, true);
          }).on('hover:enter', function () {
            if (state !== active || state.openMenu !== menu || state.work !== Lampa.Player.playdata()) return;
            if (key === 'retry') return retryTracks(state.work);
            Lampa.Select.hide();
            menu.select(entry.item);
          });
          scroll.append(node);
        }
        entry.item = item;
        entry.node.toggleClass('selected', Boolean(item && item.selected));
        return entry.node;
      }
      items.forEach(function (item, position) {
        var node = row(trackRowKey(item, menu.subtitles, position), item);
        if (item.homelabOff) paintItem(node, 'Выкл.', '');
        else if (item.onDraw) item.onDraw(node, item);
      });
      if (failed || (rows.retry || !items.length) && Object.keys(state.lookups).length) {
        paintItem(row('retry'), failed ? 'Повторить поиск дорожек' : 'Идёт поиск дорожек…', '');
      }
      Object.keys(rows).forEach(function (key) {
        if (wanted[key]) return;
        rows[key].node.remove();
        delete rows[key];
      });
      if (menu.focus && Lampa.Controller.enabled().name === 'select') {
        var target = rows[menu.focus] || rows[Object.keys(rows)[0]];
        Lampa.Controller.collectionSet(scroll.render());
        if (target) Lampa.Controller.collectionFocus(target.node[0], scroll.render());
      }
    }

    var dynamicMenus = Lampa.Select && Lampa.Select.listener && Lampa.Select.hide && Lampa.Template && Lampa.Template.get &&
      Lampa.Controller && Lampa.Controller.enabled && Lampa.Controller.collectionSet && Lampa.Controller.collectionFocus;
    if (dynamicMenus) {
      Lampa.Select.listener.follow('preshow', function (event) {
        var state = active, select = event.active;
        if (!state || state.online || state.work !== Lampa.Player.playdata() || !select || !select.items) return;
        state.openMenu = null;
        if (select.items !== state.menu && select.items !== state.subtitleList) return;
        var menu = {rows: {}, subtitles: select.items === state.subtitleList, select: select.onSelect, owner: select};
        select.items = [];
        select.onFullDraw = function (scroll) {
          menu.rows = {};
          menu.scroll = scroll;
          state.openMenu = menu;
          updateTrackMenu(state);
        };
      });
      Lampa.Select.listener.follow('hide', function (event) {
        if (active && active.openMenu && active.openMenu.owner === event.active) active.openMenu = null;
      });
    }
    // ── Warming up the next file of the torrent near the end of an episode ──
    // Near the end of an episode the sidecar reads the head of the next one
    // (a few MB) and probes it, so a slow torrent starts it sooner.
    // Only playback counts, not a pause or a scrub through the timeline.
    var WARM_REMAINING = 420;
    var WARM_PLAYED = 10;
    // A GST EVENT playlist grows while the task encodes ahead: its end is
    // known only once the duration has stopped changing for a while.
    var WARM_STABLE_MS = 30000;
    // One retry: a busy sidecar (429) after a while, a failure (5xx, network) sooner.
    var WARM_BUSY_RETRY_MS = 30000;
    var WARM_FAILED_RETRY_MS = 10000;
    var warmedFiles = [];

    function torrentFile(item) {
      // An item that has played was rewritten to a GST start URL; it keeps its file.
      if (item && item.homelab_torrent_hash && Number.isInteger(item.homelab_file_index)) {
        return {hash: String(item.homelab_torrent_hash).toLowerCase(), index: item.homelab_file_index};
      }
      if (!item || typeof item.url !== 'string') return null;
      try {
        // Lampa lists `/stream/<name>?link=<hash>&index=N` or `/gst/<hash>/master.m3u8?index=N`.
        var url = new URL(item.url, window.location.href);
        var gst = /\/gst\/([^/]+)\/master\.m3u8$/.exec(url.pathname);
        var hash = url.searchParams.get('link') || (gst && decodeURIComponent(gst[1]));
        var index = url.searchParams.get('index');
        return hash && /^\d+$/.test(index || '') ? {hash: hash.toLowerCase(), index: Number(index)} : null;
      } catch (error) { return null; }
    }

    // The item after the playing one, if it is another file of the same torrent.
    function nextFile(work) {
      var list = Lampa.PlayerPlaylist && typeof Lampa.PlayerPlaylist.get === 'function' ? Lampa.PlayerPlaylist.get() : work.playlist;
      if (!Array.isArray(list) || !Number.isInteger(work.homelab_file_index)) return null;
      var hash = String(work.homelab_torrent_hash).toLowerCase();
      var files = list.map(torrentFile);
      // From the second episode on Lampa plays the playlist item itself; the
      // first one is a copy that keeps the item's URL in homelab_source_url.
      var current = list.indexOf(work);
      if (current === -1 && work.homelab_source_url) {
        current = list.findIndex(function (item) { return item && item.url === work.homelab_source_url; });
      }
      if (current === -1) current = files.findIndex(function (file) { return file && file.hash === hash && file.index === work.homelab_file_index; });
      var next = current === -1 ? null : files[current + 1];
      return next && next.hash === hash && next.index !== work.homelab_file_index ? next : null;
    }

    function metered() {
      var connection = window.navigator && window.navigator.connection;
      return Boolean(connection && (connection.saveData || connection.type === 'cellular'));
    }

    // With the track list of the next file known, it starts in the chosen voice at once
    // instead of loading the first one and switching.
    var NEXT_PROBE_MS = 1800000;
    function probeNext(state, next) {
      var url = masterUrl(state.work), preference = state.preferences && state.preferences.audio;
      if (!url || url.pathname !== '/gst/start.m3u8' || !preference || preference.off || preference.external) return;
      try {
        var source = new URL(url.searchParams.get('link'));
        source.searchParams.set('index', next.index);
        var probe = new URL('/gst/probe', window.location.href);
        probe.searchParams.set('link', source.href);
        probe.searchParams.set('uid', newSessionId());
      } catch (error) { return; }
      audioFetch(probe.href, {cache: 'no-store'}).then(function (response) {
        return response && response.ok ? response.json() : null;
      }).then(function (data) {
        if (data && embeddedAudio(data).length) rememberTracks(state.work.homelab_torrent_hash + ':' + next.index + ':probe', data, NEXT_PROBE_MS);
      }).catch(function () {});
    }
    // The index of the remembered voice in a file whose tracks are already known.
    function knownVoice(work) {
      var hash = String(work.homelab_torrent_hash), cached = trackCache.get(hash + ':' + work.homelab_file_index + ':probe');
      if (!cached || cached.expires <= Date.now() || work.homelab_torrent_voice) return null;
      var stored = profileStore().get(preferenceKey, {});
      var preferences = work.homelab_track_preferences || stored && stored[hash];
      var track = matchingTrack(embeddedAudio(cached.data), preferences && preferences.audio);
      return track ? track.index : null;
    }

    function warmNext() {
      var state = active;
      if (!state || state.warmed || state.warmBusy || Lampa.Player.playdata() !== state.work || !state.work.homelab_torrent_hash) return;
      var video = Lampa.PlayerVideo.video();
      var duration = video && Number(video.duration);
      var now = Date.now();
      if (duration !== state.warmDuration) {
        state.warmDuration = duration;
        state.warmStableSince = now;
        state.warmPlayed = 0;
        state.warmLast = null;
      }
      var time = video && Number(video.currentTime);
      var left = video && duration - time;
      if (!video || video.paused || video.seeking || !isFinite(duration) || now - state.warmStableSince < WARM_STABLE_MS ||
          !(left > 0 && left <= WARM_REMAINING) || time < duration / 2) {
        state.warmPlayed = 0;
        state.warmLast = null;
        return;
      }
      // A jump forward is a seek, not playback.
      var step = state.warmLast === null || state.warmLast === undefined ? 0 : time - state.warmLast;
      state.warmLast = time;
      if (step > 0 && step < 3) state.warmPlayed = (state.warmPlayed || 0) + step;
      if (state.warmPlayed < WARM_PLAYED || now < (state.warmRetryAt || 0)) return;
      var next = nextFile(state.work);
      if (!next || metered()) { state.warmed = true; return; }
      var key = next.hash + '/' + next.index;
      if (warmedFiles.indexOf(key) !== -1) { state.warmed = true; return; }
      var url = new URL('/homelab-media/' + encodeURIComponent(state.work.homelab_torrent_hash) + '/' + next.index + '/warm', window.location.href);
      // The sidecar probes external audio only for the voice-over being played.
      var external = state.work.homelab_external_audio;
      if (external && /^\d+:/.test(external.key)) url.searchParams.set('voice', external.key.split(':')[0]);
      state.warmAttempts = (state.warmAttempts || 0) + 1;
      state.warmBusy = true;
      report('warm-next', {next: next.index, voice: Boolean(url.searchParams.get('voice')), attempt: state.warmAttempts}, state.work);
      // Once per episode only when the sidecar took it; a refusal may be retried once.
      function failed(status) {
        state.warmBusy = false;
        report('warm-failed', {next: next.index, status: status, attempt: state.warmAttempts}, state.work);
        var retry = (status === 429 || status === 0 || status >= 500) && state.warmAttempts < 2;
        if (!retry) { state.warmed = true; return; }
        state.warmRetryAt = Date.now() + (status === 429 ? WARM_BUSY_RETRY_MS : WARM_FAILED_RETRY_MS);
      }
      audioFetch(url.href, {method: 'POST', cache: 'no-store'}).then(function (response) {
        if (!response || !response.ok) return failed(response && response.status || 0);
        state.warmBusy = false;
        state.warmed = true;
        if (warmedFiles.indexOf(key) === -1) warmedFiles.push(key);
        if (warmedFiles.length > 50) warmedFiles.shift();
        probeNext(state, next);
      }, function () { failed(0); });
    }

    // ── Online sources' subtitles, drawn like a torrent's ──
    // Lampac passes a provider's WebVTT/SRT files in work.subtitles, which Lampa
    // would show as plain text, and a provider host may refuse the browser
    // altogether. The sidecar reads and converts them; JASSUB draws them in the
    // same style, menu and per-title choice as a torrent's subtitles. When the
    // drawing fails, Lampa gets its files back and shows them as text.
    var ONLINE_LANGUAGES = [[/рус|russian|\bru\b|\brus\b/i, 'ru'], [/англ|english|\beng?\b/i, 'en'], [/укр|ukrain|\bukr?\b/i, 'uk'], [/япон|japan|\bjpn?\b/i, 'ja']];
    var CONVERTED_MARK = /^; homelab: converted from plain text$/m;

    function onlineSubtitleList(list) {
      return (Array.isArray(list) ? list : []).filter(function (sub) {
        if (!sub || typeof sub.url !== 'string' || !sub.url || /\.(?:idx|sub|sup)(?:[?#]|$)/i.test(sub.url)) return false;
        try { return /^https?:$/.test(new URL(sub.url, window.location.href).protocol); } catch (error) { return false; }
      });
    }

    // At 'start', which Lampa sends for its own player only, before it builds
    // its list at 'ready'. Torrent works keep theirs: those are TorrServer files.
    function takeOnlineSubtitles(work) {
      if (!work || work.iptv || work.torrent_hash || work.homelab_torrent_hash || masterUrl(work) || work.homelab_online_subtitles) return;
      if (!assSupported() || typeof window.fetch !== 'function' || typeof AbortController === 'undefined') return;
      var list = onlineSubtitleList(work.subtitles);
      if (!list.length) return;
      Object.defineProperty(work, 'homelab_online_subtitles', {configurable: true, writable: true, enumerable: false, value: work.subtitles.slice()});
      delete work.subtitles;
    }

    function onlineLanguage(text) {
      for (var i = 0; i < ONLINE_LANGUAGES.length; i++) if (ONLINE_LANGUAGES[i][0].test(text)) return ONLINE_LANGUAGES[i][1];
      return '';
    }

    function onlineItems(state, work) {
      return numberLabels(onlineSubtitleList(work.homelab_online_subtitles).map(function (sub, number) {
        var label = plain(String(sub.label || sub.title || '')).replace(/\s*[-–]\s*\d+\s*$/, '').trim();
        var language = languageCode(sub.language || onlineLanguage(label));
        // "Рус. форсированные", "(Russian) Надписи": the language goes to its own field.
        var title = label.replace(/форсированн[а-яё]*|форсован[а-яіїє]*/gi, 'надписи')
          .replace(/(^|[^0-9a-zа-яё])(рус|англ|укр|яп|eng|ukr|rus)\.?(?=$|[^0-9a-zа-яё])/gi, '$1').replace(/\s+/g, ' ').trim();
        var signs = signsTitle(title);
        var url = new URL('/homelab-media/online/subtitle', window.location.href);
        url.searchParams.set('url', new URL(sub.url, window.location.href).href);
        return defineMode(state, {
          index: 2000 + number, external: true, language: language,
          label: subtitleLabel(title, language, false, signs), homelabLabel: subtitleLabel(title, language, false, signs),
          // Whether the file was plain text is known once it arrives.
          homelabAss: {url: url.href, fonts: [], signs: false, text: true, online: true, source: sub}, homelabSigns: signs,
          homelabSource: {title: title, language: language, external: true, online: true}
        });
      }));
    }

    // A subtitled voice ("Субтитры", "Crunchyroll.Subtitles", the original) plays
    // a language the viewer may not know: its full Russian track starts with it.
    function subtitledVoice(work) {
      var online = work.homelab_online || {};
      return /субтитр|subtitle|оригинал|original/i.test([online.voice, online.text, work.voice_name, work.translate].join(' '));
    }

    function onlinePreferenceKey(work) {
      var card = work.card || {};
      if (!card.id) return '';
      return 'online:' + (card.name || card.original_name ? 'tv_' : 'movie_') + card.id;
    }

    function installOnline(work) {
      if (!work.homelab_online_subtitles) return;
      var state = active = {
        work: work, online: true, store: playbackStore || profileStore(),
        embeddedProxies: {}, embeddedBroken: {}, autoUntil: Infinity, opened: Date.now(), preferenceKey: onlinePreferenceKey(work)
      };
      var stored = state.store.get(preferenceKey, {});
      state.preferences = Object.assign({}, state.preferenceKey && stored && stored[state.preferenceKey]);
      state.assRenderer = '/homelab-media/jassub/';
      state.assItems = onlineItems(state, work);
      if (!state.assItems.length) return onlineFallback(state, null);
      if (!state.preferences.subtitles && (subtitledVoice(work) || Lampa.Storage.field('subtitles_start'))) {
        var full = state.assItems.filter(function (item) { return !item.homelabSigns; });
        var pick = full.filter(function (item) { return item.language === 'ru'; })[0] || full[0];
        if (pick) state.restoreSubtitle = identity(pick);
      }
      report('online-subtitles', {count: state.assItems.length}, work);
      // The stream's own subtitle tracks may have arrived first; they stay in the menu.
      adoptSubtitles(state);
      if (!state.subtitleList) {
        state.subtitleList = [];
        state.hlsSubs = [];
      }
      applySubtitles(state, withAss(state, state.subtitleList));
      Lampa.PlayerPanel.setSubs(state.subtitleList);
    }

    // The renderer or the sidecar failed: Lampa shows the files as before, as text.
    function onlineFallback(state, failed) {
      var work = state.work, list = work.homelab_online_subtitles;
      if (!list || active !== state || state.onlineFallback) return;
      state.onlineFallback = true;
      report('online-subtitles-fallback', {track: failed && failed.label}, work);
      state.assItems = [];
      if (state.subtitleList) withAss(state, state.subtitleList);
      var source = failed && failed.homelabAss.source;
      try { Lampa.Player.subtitles(list.map(function (sub) { return Object.assign({}, sub); })); } catch (error) { return; }
      // Lampa's 'subs' event has brought its own items into the menu by now.
      var native = source && (state.subtitleList || []).filter(function (sub) { return sub.url === source.url; })[0];
      if (!native) return;
      native.selected = true;
      native.mode = 'showing';
      Lampa.PlayerVideo.subsview(true);
    }

    // Lampa replaces the video element on a quality or stream switch, often
    // without a new subtitle list: the drawn subtitles follow it.
    function followVideo() {
      var state = active, video = Lampa.PlayerVideo.video();
      if (!state || !state.assActive || !video || state.assVideo === video || Lampa.Player.playdata() !== state.work) return;
      showAss(state, state.assActive, 'new-video');
    }

    // Tracks and the bundled client share one probe, one file list and one player subscription.
    // Pick the renderer on start so a late plugin load cannot replace a live menu.
    function registerDirectTracks(name, render, endpoint) {
      if (!Lampa.Listener || !Lampa.Template || !Lampa.Reguest || !Lampa.PlayerVideo) return;
      if (Lampa.HomelabDirectTracks) return Lampa.HomelabDirectTracks.register(name, render, endpoint);

      var clients = {}, server, cache = [], pending = Object.create(null), list, session;
      function register(key, renderer, config) {
        if (clients[key]) return;
        clients[key] = renderer;
        if (config) server = config;
      }
      function owner() {
        if (!clients.legacy) return 'unified';
        if (!clients.unified) return 'legacy';
        var browser = Lampa.Platform && Lampa.Platform.is && Lampa.Platform.is('browser') &&
          Lampa.PlayerPanel && typeof Lampa.PlayerPanel.setTranslate === 'function';
        return Lampa.Storage.get('homelab_direct_tracks', browser ? 'unified' : 'legacy') === 'unified' ? 'unified' : 'legacy';
      }

      function probe(data, callback) {
        if (Array.isArray(data.ffprobe) && data.ffprobe.length) return callback({streams: data.ffprobe});
        if (!data.url) return callback(null);
        // Torserver.stream returns a selected-voice playlist when GST is enabled.
        // Keep its server prefix but ask FFprobe for the original file, never the playlist.
        var key = data.url;
        var gst = key.match(/^(.*?)\/gst\/[^/?]+\/master\.m3u8(?:[?#]|$)/i);
        if (gst) {
          var filename = String(data.path || '').split(/[\\/]/).pop();
          if (!filename || !data.torrent_hash || !/^\d+$/.test(data.id)) return callback(null);
          key = gst[1] + '/stream/' + encodeURIComponent(filename) + '?link=' +
            encodeURIComponent(data.torrent_hash) + '&index=' + data.id + '&play';
        } else if (/\/gst\/|\.(m3u8|mpd)(?:[?#]|$)/i.test(key)) return callback(null);
        // A preload URL serves TorrServer status JSON instead of video.
        if (Lampa.Torserver && Lampa.Torserver.toPlayUrl) key = Lampa.Torserver.toPlayUrl(key);
        for (var i = 0; i < cache.length; i++) {
          if (cache[i].key === key) return callback(cache[i].result);
        }
        if (pending[key]) return pending[key].push(callback);
        var callbacks = pending[key] = [callback];
        function finish(raw) {
          if (pending[key] !== callbacks) return;
          var result = raw;
          delete pending[key];
          try { if (typeof raw === 'string') result = JSON.parse(raw); } catch (_) { result = null; }
          if (!result || !Array.isArray(result.streams) || !result.streams.length) result = null;
          if (result) {
            cache.unshift({key: key, result: result});
            if (cache.length > 8) cache.pop();
          }
          callbacks.forEach(function (done) { done(result); });
        }
        var url = (server ? server.host : '') + '/ffprobe?media=' + encodeURIComponent(key);
        var email = Lampa.Storage.get('account_email');
        var uid = Lampa.Storage.get('lampac_unic_id', '');
        if (!uid) {
          uid = Lampa.Utils.uid(8).toLowerCase();
          Lampa.Storage.set('lampac_unic_id', uid);
        }
        if (email) url += '&account_email=' + encodeURIComponent(email);
        url += '&uid=' + encodeURIComponent(uid);
        if (server && server.token) url += '&token=' + server.token;
        var net = new Lampa.Reguest();
        net.timeout(15000);
        net['native'](url, finish, function () { finish(null); }, false, {dataType: 'text'});
      }

      function match(streams, type, count, webos) {
        var rows = streams.filter(function (s) { return s.codec_type === type; });
        if (rows.length === count) return rows;
        var skip = type === 'subtitle' ? ['hdmv_pgs_subtitle'] : webos ? ['truehd', 'dts'] : ['dts', 'truehd'];
        for (var i = 0; i < skip.length; i++) {
          var playable = rows.filter(function (s) { return s.codec_name !== skip[i]; });
          if (playable.length === count) return playable;
        }
        rows = rows.filter(function (s) { return skip.indexOf(s.codec_name) < 0; });
        return rows.length === count ? rows : [];
      }

      function releaseSubtitleLabels(state) {
        // The panel keeps the same translations object. A provider may have replaced subs.
        if (state.subtitleLabels && state.work.translate && state.work.translate.subs === state.subtitleLabels) {
          delete state.work.translate.subs;
        }
        state.subtitleLabels = null;
      }

      function refresh(type) {
        var state = session;
        if (!state || !state.streams || state.work !== Lampa.Player.playdata()) return;
        var video = Lampa.PlayerVideo.video();
        if (!video) return;
        var audio = type === 'audio', webos = state.webos[type];
        if (!webos && Lampa.Platform && Lampa.Platform.is && Lampa.Platform.is('webos')) return;
        if (!webos && !audio && video.customSubs) return releaseSubtitleLabels(state);
        var native = webos || (audio ? video.audioTracks : video.textTracks);
        if (!native || !native.length) return;
        var offset = webos && !audio && native[0].index === -1 ? 1 : 0;
        var rows = match(state.streams, type, native.length - offset, !!webos);
        // WebKit can expose a separate forced variant for each embedded subtitle.
        // Keep the native indices and languages when there is no 1:1 probe match.
        if (!rows.length && !audio && !webos && Array.prototype.some.call(native, function (track) { return track.kind === 'forced'; }))
          rows = Array.prototype.map.call(native, function () { return {}; });
        if (!rows.length) return;
        var labels = rows.map(function (row, i) {
          var orig = native[i + offset], tags = row.tags || {};
          var label = String(tags.title || tags.handler_name || orig.label || '').replace(/[<>]/g, '');
          var language = String(tags.language || orig.language || '').replace(/[<>]/g, '');
          if (!audio && !webos && orig.kind === 'forced' && !/forced|принудительн/i.test(label))
            label = (label || language.toUpperCase() || 'Субтитры') + ' · Принудительные';
          if (webos) {
            orig.label = label;
            orig.language = language;
            orig.ignore_translate = true;
          }
          return {label: label, language: language, index: i};
        });
        if (!webos) {
          state.render(state.work, audio, native, labels);
          if (!audio && state.work.translate && state.work.translate.subs === labels) state.subtitleLabels = labels;
        }
      }
      function ready() { refresh('audio'); refresh('subtitle'); }
      function stop() {
        if (session) releaseSubtitleLabels(session);
        session = null;
      }

      Lampa.Player.listener.follow('start', function (work) {
        stop();
        if (!work || !work.torrent_hash || work.homelab_torrent_hash || work.voiceovers ||
            /\/gst\/|\.(m3u8|mpd)(?:[?#]|$)/i.test(work.url || '')) return;
        var mine = session = {work: work, webos: {}, render: clients[owner()]};
        probe(work, function (result) {
          if (session !== mine || !result) return;
          mine.streams = result.streams;
          ready();
        });
      });
      Lampa.Player.listener.follow('destroy', stop);
      Lampa.PlayerVideo.listener.follow('tracks', function () { refresh('audio'); });
      Lampa.PlayerVideo.listener.follow('subs', function () { refresh('subtitle'); });
      Lampa.PlayerVideo.listener.follow('canplay', ready);
      Lampa.PlayerVideo.listener.follow('webos_tracks', function (event) {
        if (session) { session.webos.audio = event.tracks; refresh('audio'); }
      });
      Lampa.PlayerVideo.listener.follow('webos_subs', function (event) {
        if (session) { session.webos.subtitle = event.subs; refresh('subtitle'); }
      });

      function parseMetainfo(data) {
        var loading = Lampa.Template.get('tracks_loading');
        data.item.after(loading);
        var current = list;
        current.loading = loading;
        probe(data.element, function (result) {
          if (current !== list || current.loading !== loading) return;
          loading.remove();
          current.loading = null;
          if (result) {
            var append = function append(name, fields) {
              if (fields.length) {
                var block = Lampa.Template.get('tracks_metainfo_block', {});
                block.find('.tracks-metainfo__label').text(Lampa.Lang.translate(name == 'video' ? 'extensions_hpu_video' : name == 'audio' ? 'player_tracks' : 'player_' + name));
                fields.forEach(function (data) {
                  var item = $('<div class="tracks-metainfo__item tracks-metainfo__item--' + name + ' selector"></div>');
                  item.on('hover:focus', function (e) {
                    Lampa.Modal.scroll().update(item);
                  });

                  for (var i in data) {
                    var div = $('<div class="tracks-metainfo__column--' + i + '"></div>');
                    div.text(data[i]);
                    item.append(div);
                  }

                  block.find('.tracks-metainfo__info').append(item);
                });
                html.append(block);
              }
            };

            var video = [];
            var audio = [];
            var subs = [];
            var codec_video = result.streams.filter(function (a) {
              return a.codec_type == 'video';
            });
            var codec_audio = result.streams.filter(function (a) {
              return a.codec_type == 'audio';
            });
            var codec_subs = result.streams.filter(function (a) {
              return a.codec_type == 'subtitle';
            });
            codec_video.slice(0, 1).forEach(function (v) {
              var line = {};
              if (v.width && v.height) line.video = v.width + 'х' + v.height;
              if (v.codec_name) line.codec = v.codec_name.toUpperCase();
              if (Boolean(v.is_avc)) line.avc = 'AVC';
              if (Lampa.Arrays.getKeys(line).length) video.push(line);
            });
            codec_audio.forEach(function (a, i) {
              var line = {
                num: i + 1
              };

              if (a.tags) {
                line.lang = (a.tags.language || '').toUpperCase();
              }

              line.name = a.tags ? a.tags.title || a.tags.handler_name : '';
              if (a.codec_name) line.codec = a.codec_name.toUpperCase();
              if (a.channel_layout) line.channels = a.channel_layout.replace('(side)', '').replace('stereo', '2.0');
              var bit = a.bit_rate ? a.bit_rate : a.tags && (a.tags.BPS || a.tags["BPS-eng"]) ? a.tags.BPS || a.tags["BPS-eng"] : '--';
              line.rate = bit == '--' ? bit : Math.round(bit / 1000) + ' ' + Lampa.Lang.translate('speed_kb');
              if (Lampa.Arrays.getKeys(line).length) audio.push(line);
            });
            codec_subs.forEach(function (a, i) {
              var line = {
                num: i + 1
              };

              if (a.tags) {
                line.lang = (a.tags.language || '').toUpperCase();
              }

              line.name = a.tags ? a.tags.title || a.tags.handler_name : '';
              if (Lampa.Arrays.getKeys(line).length) subs.push(line);
            });
            var html = Lampa.Template.get('tracks_metainfo', {});
            append('video', video);
            append('audio', audio);
            append('subs', subs);

            if (video.length || audio.length || subs.length) {
              data.item.after(html);
            }

            if (Lampa.Controller.enabled().name == 'modal') Lampa.Controller.toggle('modal');
          }
        });
      }

      Lampa.Listener.follow('torrent_file', function (data) {
        if (data.type === 'list_open' || data.type === 'list_close') {
          if (list && list.loading) list.loading.remove();
          list = data.type === 'list_open' ? {} : null;
        }
        if (data.type === 'render' && list && data.items.length === 1 && list.item !== data.item) {
          list.item = data.item;
          parseMetainfo(data);
        }
      });
      Lampa.Template.add('tracks_loading', "\n    <div class=\"tracks-loading\">\n        <span>#{loading}...</span>\n    </div>\n");
      Lampa.Template.add('tracks_metainfo', "\n    <div class=\"tracks-metainfo\"></div>\n");
      Lampa.Template.add('tracks_metainfo_block', "\n    <div class=\"tracks-metainfo__line\">\n        <div class=\"tracks-metainfo__label\"></div>\n        <div class=\"tracks-metainfo__info\"></div>\n    </div>\n");
      Lampa.Template.add('tracks_css', "\n    <style>\n    .tracks-loading{margin-top:1em;display:-webkit-box;display:-webkit-flex;display:-moz-box;display:-ms-flexbox;display:flex;-webkit-box-align:start;-webkit-align-items:flex-start;-moz-box-align:start;-ms-flex-align:start;align-items:flex-start}.tracks-loading:before{content:'';display:inline-block;width:1.3em;height:1.3em;background:url('./img/loader.svg') no-repeat 50% 50%;-webkit-background-size:contain;-moz-background-size:contain;-o-background-size:contain;background-size:contain;margin-right:.4em}.tracks-loading>span{font-size:1.1em;line-height:1.1}.tracks-metainfo{margin-top:1em}.tracks-metainfo__line+.tracks-metainfo__line{margin-top:2em}.tracks-metainfo__label{opacity:.5;font-weight:600}.tracks-metainfo__info{padding-top:1em;line-height:1.2}.tracks-metainfo__info>div{background-color:rgba(0,0,0,0.22);display:-webkit-box;display:-webkit-flex;display:-moz-box;display:-ms-flexbox;display:flex;-webkit-border-radius:.3em;-moz-border-radius:.3em;border-radius:.3em;-webkit-flex-wrap:wrap;-ms-flex-wrap:wrap;flex-wrap:wrap}.tracks-metainfo__info>div.focus{background-color:rgba(255,255,255,0.06)}.tracks-metainfo__info>div>div{padding:1em;-webkit-flex-shrink:0;-ms-flex-negative:0;flex-shrink:0}.tracks-metainfo__info>div>div:not(:last-child){padding-right:1.5em}.tracks-metainfo__info>div+div{margin-top:1em}.tracks-metainfo__column--video,.tracks-metainfo__column--name{margin-right:auto}.tracks-metainfo__column--num{min-width:3em;padding-right:0}.tracks-metainfo__column--rate{min-width:7em;text-align:right}.tracks-metainfo__column--channels{min-width:5em;text-align:right}\n    </style>\n");
      $('body').append(Lampa.Template.get('tracks_css', {}, true));
      Lampa.HomelabDirectTracks = {register: register, owner: owner};
      register(name, render, endpoint);
    }

    function translateDirectTracks(work, audio, native, labels) {
      if (!Lampa.PlayerPanel.setTranslate) return;
      labels.forEach(function (item, i) {
        var track = native[i];
        // Browser TextTrack lacks the index Lampa uses to find its label and save state.
        if (typeof track.index === 'undefined') track.index = i;
        if (typeof track.selected === 'undefined') track.selected = audio ? !!track.enabled : track.mode === 'showing';
      });
      var translations = work.translate;
      if (!translations || typeof translations !== 'object' || Array.isArray(translations)) translations = {};
      translations[audio ? 'tracks' : 'subs'] = labels;
      work.translate = translations;
      Lampa.PlayerPanel.setTranslate(translations);
    }

    // Direct streams use the panel's native selectors. Only supply translations:
    // replacing its list would discard external audio, Off and device setters.
    registerDirectTracks('unified', translateDirectTracks);
    // ── Player and key events, retry, Lampa.HomelabGstAudio ──
    Lampa.PlayerVideo.listener.follow('subs', function (event) {
      if (!Array.isArray(event.subs)) return;
      // Lampa may send back the list it keeps, with drawn items already in it.
      lastSubtitles = {work: Lampa.Player.playdata(), list: event.subs, originals: event.subs.map(function (sub) {
        return sub.homelabOriginal || sub;
      }).filter(function (sub) { return !sub.homelabAss && !sub.homelabOff; })};
      if (!active || Lampa.Player.playdata() !== active.work) return;
      // The panel keeps this same array, so drawn items join or replace in its menu.
      active.hlsSubs = lastSubtitles.originals;
      active.subtitleList = withAss(active, event.subs);
      // A reload (audio switch) may bring a new video element.
      var showing = active.assActive;
      if (showing && active.assVideo !== Lampa.PlayerVideo.video()) showAss(active, showing, 'new-video');
      applySubtitles(active, event.subs);
    });
    Lampa.PlayerPanel.listener.follow('subsview', function (event) {
      if (!active || Lampa.Player.playdata() !== active.work) return;
      updateSignsToggle();
      if (!event.status) {
        report('subtitle-switch', {auto: false, off: true});
        return remember(active, 'subtitles', {off: true});
      }
      var selected = showingSubtitle(active);
      if (selected) report('subtitle-switch', {auto: false, track: selected.label, via: toggling ? 'toggle' : null});
      if (selected) remember(active, 'subtitles', identity(selected));
      repaintSubtitles(active);
    });
    // S on a keyboard does what the panel button does, while the player has the controls.
    if (Lampa.Keypad && Lampa.Keypad.listener) Lampa.Keypad.listener.follow('keydown', function (event) {
      var key = event.event;
      if (event.code !== 83 || !event.enabled || !key || key.metaKey || key.ctrlKey || key.altKey) return;
      var controller = Lampa.Controller.enabled && Lampa.Controller.enabled();
      if (controller && /^player(_panel|_rewind)?$/.test(controller.name)) toggleSigns();
    });
    // A reserve URL replaces the video before Lampa forwards the fatal error.
    // Cancel preparation for the old element without failing its replacement.
    Lampa.PlayerVideo.listener.follow('destroy', function () {
      if (!active || active.online) return;
      watchAudioVideo(active, null);
      if (active.preparing || active.cancelRestore || active.rollbackTimer) stopAudioSwitch(active);
      if (active.position) active.position.stop('replaced');
    });
    // Lampa's own timeline listener was added first, so this corrects what it wrote.
    Lampa.PlayerVideo.listener.follow('timeupdate', holdTimeline);
    // The remote's scrub announces itself a second before it moves the clock.
    Lampa.PlayerVideo.listener.follow('rewind', function () {
      if (active && active.position) active.position.stop('viewer');
    });
    Lampa.PlayerVideo.listener.follow('error', function (event) {
      if (!active || active.online || active.work !== Lampa.Player.playdata() || !event || event.fatal === false) return;
      var video = Lampa.PlayerVideo.video();
      if ((event.fatal === true || video && video.error) && !failSwitch(active)) stopAudioSwitch(active);
    });
    Lampa.PlayerVideo.listener.follow('timeupdate', warmNext);
    // By the time a play is over the video is gone: keep its clock and how long the start took.
    Lampa.PlayerVideo.listener.follow('timeupdate', function () {
      var video = Lampa.PlayerVideo.video();
      if (!active || active.work !== Lampa.Player.playdata() || !video || !(video.currentTime > 0)) return;
      if (active.startMs === undefined) active.startMs = Date.now() - active.opened;
      active.lastTime = video.currentTime;
    });
    Lampa.PlayerVideo.listener.follow('pause', function () {
      var work = Lampa.Player.playdata();
      if (masterUrl(work)) pausedWork = work;
    });
    Lampa.PlayerVideo.listener.follow('play', function () {
      followVideo();
      var video = Lampa.PlayerVideo.video();
      if (active && active.work === Lampa.Player.playdata() && active.autoUntil === Infinity) active.autoUntil = Date.now() + AUTO_APPLY_MS;
      if (pausedWork === Lampa.Player.playdata() && video && !video.paused) pausedWork = null;
    });
    if (Lampa.Storage.listener) Lampa.Storage.listener.follow('change', function (event) {
      var instance = active && active.assInstance;
      if (event.name !== 'player_subs_shift_time' || !instance) return;
      instance.timeOffset = subtitleOffset();
      var video = Lampa.PlayerVideo.video();
      if (video && video.paused) instance.ready.then(function () { return redrawFrame(instance, video); }).catch(function () {});
    });
    Lampa.Player.listener.follow('create', preparePlayback);
    Lampa.Player.listener.follow('start', function (work) {
      takeOnlineSubtitles(work);
      playbackStore = work && (work.homelab_online_subtitles || masterUrl(work)) ? profileStore() : null;
      // The playlist keeps copies with the URL Lampa built; the playing copy
      // carries its rewritten URL. Point the playlist at the original one,
      // or it falls back to the first item without an episode number.
      if (work && work.homelab_source_url && masterUrl(work) && Lampa.PlayerPlaylist && Lampa.PlayerPlaylist.url) {
        Lampa.PlayerPlaylist.url(work.homelab_source_url);
      }
    });
    Lampa.Player.listener.follow('ready', installCurrent);
    // A play that still ends in an external app gets back what Lampa built.
    Lampa.Player.listener.follow('external', function (work) {
      if (!work || !work.homelab_source_url || !work.homelab_torrent_hash) return;
      work.url = work.homelab_source_url;
      work.torrent_hash = work.homelab_torrent_hash;
      delete work.homelab_torrent_hash;
      delete work.homelab_source_url;
      delete work.homelab_external_audio;
      delete work.homelab_gst_played;
    });
    Lampa.Player.listener.follow('destroy', function () {
      if (active) report('play-stop', {at: active.lastTime === undefined ? null : tenths(active.lastTime), start: active.startMs,
        provider: active.online && active.work.homelab_online ? active.work.homelab_online.provider : null}, active.work);
      pausedWork = null;
      playbackStore = null;
      clear();
      if (retryWork) delete retryWork.homelab_retry_playback;
      retryWork = null;
    });
    function audioButton(work) {
      if (!active || active.online || active.work !== work || work !== Lampa.Player.playdata() || !active.menu || !Lampa.PlayerPanel.render) return null;
      var url = masterUrl(work), current = url && selectedTrack(active, url);
      if (!url || !active.tracks.some(function (item) { return item !== current && !item.unsupported; })) return null;
      var panel = Lampa.PlayerPanel.render();
      var button = panel && panel.find('.player-panel__tracks');
      return button && button.length ? button : null;
    }

    function canChooseAudio(work) { return Boolean(audioButton(work)); }

    function canRetry(work) {
      if (!work || work !== Lampa.Player.playdata() || !masterUrl(work) || !Lampa.PlayerVideo.video()) return false;
      if (active) {
        if (active.work !== work || active.preparing && active.preparing.retry) return false;
        var track = selectedTrack(active, masterUrl(work));
        return !track || !track.unsupported;
      }
      return typeof window.fetch === 'function' && typeof AbortController !== 'undefined';
    }

    Lampa.HomelabGstAudio = {installCurrent: installCurrent, toggleSigns: toggleSigns, report: report,
      preferences: function (work) {
        var state = active, url = masterUrl(work);
        if (!state || state.work !== work || !url) return work && work.homelab_track_preferences || {};
        var result = Object.assign({}, state.preferences), track = selectedTrack(state, url);
        if (track) result.audio = identity(track);
        if (!result.subtitles && (state.subtitleList || state.subtitles)) {
          var shown = (state.subtitleList || state.subtitles).find(function (sub) { return sub.mode === 'showing'; });
          result.subtitles = shown ? identity(shown) : {off: true};
        }
        return result;
      },
      // Whether retryCurrent() would restart this work in place; reads only.
      canRetry: canRetry,
      // The position to save after a track switch while the clock must not be saved, else null.
      restoring: restoring,
      retryTracks: retryTracks,
      switching: switching,
      returning: function (work) { return switching(work) && Boolean(active.change.returning); },
      canChooseAudio: canChooseAudio,
      chooseAudio: function (work) {
        var button = audioButton(work);
        if (!button) return false;
        button.trigger('hover:enter');
        return true;
      },
      subscribe: function (fn) { phaseListeners.push(fn); return function () { phaseListeners = phaseListeners.filter(function (value) { return value !== fn; }); }; },
      retryCurrent: function () {
        var work = Lampa.Player.playdata();
        // Decide before touching the work: a refusal leaves it as it was.
        if (!canRetry(work)) return false;
        var url = masterUrl(work), old = Lampa.PlayerVideo.video();
        var saved = active && active.pendingPlayback || ((old.readyState < 1 || old.error) && work.homelab_retry_playback) || {time: active ? playbackTime(active) : Number(old.currentTime) || 0, paused: old.paused,
          volume: old.volume, muted: old.muted, rate: old.playbackRate};
        if (work.homelab_torrent_hash) url.searchParams.set('uid', newSessionId());
        work.url = url.href;
        if (!active) installCurrent();
        var state = active;
        if (!state || state.work !== work) return false;
        clearTimeout(state.rollbackTimer);
        state.rollbackTimer = null;
        state.change = null;
        state.switchFailed = false;
        if (state.cancelRestore) state.cancelRestore(true);
        state.pendingPlayback = saved;
        if (state.position) state.position.stop();
        phase('preparing', work);
        var track = selectedTrack(state, url);
        if (track) selectTrack(state, track, false, true);
        else {
          if (work.homelab_external_audio) {
            var external = new URL(work.homelab_external_audio.url, window.location.href);
            external.searchParams.set('at', Math.floor(saved.time)); work.homelab_external_audio.url = external.href;
          }
          replaceVideo(state, url, saved);
        }
        return true;
      }
    };
    if (typeof window.dispatchEvent === 'function' && window.CustomEvent) window.dispatchEvent(new window.CustomEvent('homelab:audio-ready'));
    updateSignsToggle();
  }

  installGstAudio();
  if (Lampa.HomelabGstAudio) Lampa.HomelabGstAudio.installCurrent();
})(setTimeout, clearTimeout);
