    // ── Player: the quality button follows the picture ──
    // Lampa names the stream's rendition once, when the video loads, so an adaptive stream that started
    // in 240p keeps "240p" on the button after it climbed to Full HD. A rendition picked in the menu
    // does not rename the button either. Match the decoded picture instead, in the button and the menu.
    function installQualityButton() {
      var levels = null;
      function button() { return Lampa.PlayerPanel.render().find('.player-panel__quality'); }
      function name(title) { return Lampa.Utils.qualityToText(title); }
      Lampa.PlayerVideo.listener.follow('levels', function (event) {
        // The panel keeps its first list until the player closes, and prefers the links a source names itself
        // (Lampa drops a map of one link).
        var work = Lampa.Player.playdata(), own = work && work.quality;
        if (levels || own && Object.keys(own).length) return;
        levels = Array.from(event.levels || []).filter(function (level) { return level.width && level.height; });
      });
      Lampa.Player.listener.follow('destroy', function () { levels = null; });
      // Lampa sends the size with every timeupdate. A manifest may round it, so take the nearest rendition.
      Lampa.PlayerVideo.listener.follow('videosize', function (size) {
        if (!levels || levels.length < 2 || !size.width || !size.height) return;
        function distance(level) { return Math.abs(level.width - size.width) + Math.abs(level.height - size.height); }
        var best = levels.reduce(function (found, level) {
          var gap = distance(level) - distance(found);
          return gap < 0 || gap === 0 && level.selected ? level : found;
        });
        if (button().text() !== name(best.title)) button().text(name(best.title));
        if (!best.selected) levels.forEach(function (level) { level.selected = level === best; });
      });
    }

    installQualityButton();
