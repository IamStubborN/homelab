(function () {
  'use strict';

  // @include shared/direct-tracks.js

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
