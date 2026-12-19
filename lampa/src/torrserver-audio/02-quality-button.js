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
