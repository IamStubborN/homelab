// Built by tools/build.cjs from src/tracks.js: edit the sources there and rebuild.
(function () {
  'use strict';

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

  // Keep the original panel adapter for clients without the translation API.
  registerDirectTracks('legacy', function (work, audio, native, labels) {
    // AudioExternal may have appended a playing track before the probe finished.
    if (audio && Lampa.PlayerPanel.setTranslate) return translateDirectTracks(work, audio, native, labels);
    labels.forEach(function (item, index) {
      var orig = native[index];
      if (typeof orig.index === 'undefined') orig.index = index;
      item.ignore_translate = true;
      item.selected = !!orig.selected || (audio ? !!orig.enabled : orig.mode === 'showing');
      Object.defineProperty(item, audio ? 'enabled' : 'mode', {
        get: function () { return audio ? orig.enabled : orig.mode; },
        set: function (value) {
          if (work !== Lampa.Player.playdata()) return;
          var video = Lampa.PlayerVideo.video();
          var tracks = video && (audio ? video.audioTracks : video.textTracks);
          if (!tracks || tracks[index] !== orig) return;
          if (audio ? value : value === 'showing') {
            for (var i = 0; i < tracks.length; i++) {
              if (audio) tracks[i].enabled = i === index;
              else tracks[i].mode = i === index ? 'showing' : 'disabled';
              tracks[i].selected = i === index;
            }
          } else if (!audio) {
            orig.mode = 'disabled';
            orig.selected = false;
          }
        }
      });
    });
    if (audio) Lampa.PlayerPanel.setTracks(labels);
    else Lampa.PlayerPanel.setSubs(labels);
  }, {host: '{localhost}', token: '{token}'});
})();
