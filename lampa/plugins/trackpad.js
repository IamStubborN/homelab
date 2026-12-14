// Desktop precision scrolling. Keep Lampa's own focus and row controllers.
(function (Lampa) {
  'use strict';
  if (!Lampa || window.homelabTrackpad || !Lampa.SettingsApi || !Lampa.Storage ||
      !window.WheelEvent || !window.requestAnimationFrame || !window.Element ||
      !Element.prototype.closest || (Lampa.Platform && Lampa.Platform.tv && Lampa.Platform.tv()) ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) return;

  var key = 'homelab_trackpad', gesture, idle, frame, lastHandled = -Infinity;
  var gap = 155, mouseUntil = 0;
  Lampa.SettingsApi.addParam({
    component: 'interface',
    param: {name: key, type: 'select', default: 'auto',
      values: {auto: 'Авто', pad: 'Тачпад', off: 'Выключено'}},
    field: {name: 'Жесты тачпада', description: 'Два пальца вверх и вниз — по рядам, влево и вправо — по карточкам. Выберите «Тачпад», если быстрые жесты распознаются как колесо мыши.'},
    onChange: reset
  });
  window.homelabTrackpad = true;

  function reset() {
    clearTimeout(idle);
    if (frame) window.cancelAnimationFrame(frame);
    gesture = frame = null;
    mouseUntil = 0;
    lastHandled = -Infinity;
  }

  function scrollAt(node) {
    var x, y;
    for (var el = node.closest('.scroll'); el; el = el.parentElement && el.parentElement.closest('.scroll')) {
      if (!el.Scroll) continue;
      if (el.classList.contains('scroll--horizontal')) {
        if (!x) x = el;
      } else {
        y = el;
        break;
      }
    }
    return {x: x, y: y};
  }

  // Pixel-mode wheels and trackpads share an API. Leave conventional notches
  // alone, but don't split a continuous gesture when it reaches a large delta.
  function notch(e) {
    var y = Math.abs(e.deltaY);
    // Chromium can report wheelDeltaY = 120 even for a few pixels.
    return !e.deltaX && y % 1 === 0 && (y >= 48 || y === 40);
  }

  function applyShift() {
    frame = null;
    var g = gesture;
    if (!g || !g.node || !g.node.isConnected || !g.pending) return;
    var api = g.node.Scroll, pixels = g.pending;
    g.pending = 0;
    if (!api) return;
    if (!api.shift || api.onEnd) return api.wheel(pixels);
    api.shift(pixels);
    // Transform-based Lampa scrolls do not fire a browser scroll event.
    if (Lampa.Platform.screen('tv')) {
      if (api.onScroll) api.onScroll(Math.abs(api.vieport().position));
      else Lampa.Layer.visible(g.node);
    }
  }

  function finish() {
    var g = gesture;
    if (frame) { window.cancelAnimationFrame(frame); applyShift(); }
    reset();
    if (!g || !g.node || !g.node.isConnected || g.axis !== 'x' || !g.free) return;
    var api = g.node.Scroll;
    if (!api || !api.update || !api.body) return;
    // Resume rows have no onWheel controller. Align the nearest leading
    // card, preserving the clamped end position on the final screen.
    // Lampa.isEnd uses offsetWidth, which excludes overflowing flex cards.
    var body = api.body(true), cards = body.children;
    var padding = parseInt(window.getComputedStyle(body.parentElement).paddingLeft, 10) || 0;
    var limit = body.scrollWidth + 2 * padding - g.node.offsetWidth;
    if (Math.abs(api.vieport().position) >= limit - 1) return;
    var edge = g.node.getBoundingClientRect().left + padding;
    var first, distance = Infinity;
    for (var i = 0; i < cards.length; i++) {
      var rect = cards[i].getBoundingClientRect();
      if (!rect.width || !cards[i].classList.contains('card')) continue;
      var diff = Math.abs(rect.left - edge);
      if (diff < distance) { first = cards[i]; distance = diff; }
    }
    if (first) api.update(first);
  }

  function step(g, delta, now) {
    var sign = delta > 0 ? 1 : -1, size = Math.abs(delta);
    if (g.sign && sign !== g.sign) {
      // Ignore the tiny rebound at the end of a macOS gesture.
      g.reverse += size;
      if (g.reverse < 14) return;
      size = g.reverse;
      g.count = g.travel = g.peak = g.previous = 0;
    }
    g.reverse = 0;
    g.sign = sign;
    // A decaying delta may stay at the same rounded pixel value for a frame.
    if (size < g.previous) g.steady = 0;
    else if (!g.previous || size > g.previous + 2) g.steady = 4;
    else g.steady++;
    g.previous = size;
    g.peak = Math.max(g.peak, size);
    g.travel += size;
    var vertical = g.axis === 'y';
    if (!g.count) {
      if (g.travel < 12) return;
    } else {
      // A decaying tail should never turn an ordinary swipe into a second row.
      if (g.steady < 4 || g.count >= (vertical ? 3 : 6) || now - g.moved < (vertical ? 135 : 65)) return;
      if (g.travel < (vertical ? 300 : 90) || size < Math.max(vertical ? 18 : 4, g.peak * 0.6)) return;
    }
    g.moved = now;
    g.travel = 0;
    g.count++;
    g.node.Scroll.onWheel(sign * (vertical ? 150 : 300));
  }

  function wheel(e) {
    var mode = Lampa.Storage.get(key, 'auto'), now = performance.now(), node = e.target;
    if (mode === 'off' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
        e.deltaMode !== 0 || !node.closest || node.isContentEditable ||
        node.closest('input,textarea,select,video,.player,.homelab-common-sources,.homelab-common-settings-list')) {
      reset();
      return;
    }
    if (!e.deltaX && !e.deltaY) return;
    if (gesture && now - gesture.time > gap) finish();
    var scrolls = scrollAt(node);
    if (!scrolls.x && !scrolls.y) return;
    // The title page uses an overflow strip inside a vertical Lampa scroll.
    var strip = node.closest('.full-start-new__buttons');
    if (strip && strip.scrollWidth > strip.clientWidth && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      reset();
      e.stopPropagation();
      return;
    }
    if (gesture && (gesture.y !== scrolls.y || (gesture.axis !== 'y' && gesture.x !== scrolls.x))) finish();
    if (!gesture && mode !== 'pad' && Math.abs(e.deltaX) < Math.abs(e.deltaY)) {
      // A large first event may already have moved a native row. Don't let
      // the smaller events of its tail start a second, precision gesture.
      if (notch(e)) {
        mouseUntil = now + gap;
        lastHandled = -Infinity;
        return;
      }
      if (now < mouseUntil) {
        mouseUntil = now + gap;
        lastHandled = now;
        e.stopPropagation();
        if (e.cancelable) e.preventDefault();
        return;
      }
    }
    if (!gesture) {
      gesture = {x: scrolls.x, y: scrolls.y, dx: 0, dy: 0, count: 0, travel: 0, peak: 0, pending: 0, reverse: 0};
    }
    var g = gesture;
    g.time = lastHandled = now;
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
    clearTimeout(idle);
    idle = setTimeout(finish, gap);
    g.dx += e.deltaX; g.dy += e.deltaY;
    if (!g.axis) {
      var x = Math.abs(g.dx), y = Math.abs(g.dy);
      if (Math.max(x, y) < 3 || (Math.abs(x - y) < 3 && Math.max(x, y) < 12)) return;
      g.axis = x > y ? 'x' : 'y';
      g.node = g[g.axis];
    }
    var delta = g.axis === 'x' ? g.dx : g.dy;
    g.dx = g.dy = 0;
    if (!delta || !g.node || !g.node.isConnected || !g.node.Scroll) return;
    var api = g.node.Scroll;
    if (api.onWheel) return step(g, delta, now);
    if (!api.wheel && !api.shift) return;
    g.free = true;
    g.pending += delta;
    if (!frame) frame = window.requestAnimationFrame(applyShift);
  }

  document.addEventListener('wheel', wheel, {capture: true, passive: false});
  // Lampa also subscribes to legacy mousewheel. Some engines send both.
  document.addEventListener('mousewheel', function (e) {
    if (performance.now() - lastHandled < 25) e.stopPropagation();
  }, true);
  document.addEventListener('keydown', reset, true);
  document.addEventListener('pointerdown', reset, true);
  window.addEventListener('blur', reset);
})(window.Lampa);
