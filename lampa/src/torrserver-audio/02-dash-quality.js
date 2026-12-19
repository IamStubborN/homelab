    // ── DASH: automatic quality ──
    // Lampa turns dash.js bitrate adaptation off before it opens a stream, so playback never leaves the
    // lowest rendition (360p of a 1080p film). Keep it on until the viewer picks a quality: Lampa's menu
    // then replaces autoSwitchBitrate with false, and that choice wins.
    // InsufficientBufferRule compares the buffer with the segment length: Lift's 10 s segments look like
    // an empty buffer to it, and it holds the lowest rendition on a 14 Mbit/s link. The other rules stay.
    function automaticDash(player) {
      var initialize = player.initialize, quality = player.getQualityFor, select = player.setQualityFor;
      player.initialize = function () {
        var abr = player.getSettings().streaming.abr;
        abr.autoSwitchBitrate = {audio: true, video: true};
        abr.additionalAbrRules.insufficientBufferRule = false;
        return initialize.apply(player, arguments);
      };
      // Lampa hands this index to the next episode as if the viewer had picked it.
      player.getQualityFor = function (type) {
        var auto = player.getSettings().streaming.abr.autoSwitchBitrate;
        return type === 'video' && auto && auto.video ? undefined : quality.apply(player, arguments);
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
