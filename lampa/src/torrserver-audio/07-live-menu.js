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
