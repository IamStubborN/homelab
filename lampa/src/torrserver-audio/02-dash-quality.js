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
