const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../plugins/trackpad.js'), 'utf8');

function harness({tv = false, horizontal = true} = {}) {
  const events = {}, params = [], hits = [], timers = new Map(), frames = new Map();
  let time = 0, id = 0, mode = 'auto';
  const document = {addEventListener(key, fn) { (events[key] ||= []).push(fn); }};
  const window = {...document, getComputedStyle: () => ({paddingLeft: '0px'}), WheelEvent: class {}, Element: class { closest() {} },
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
    cancelAnimationFrame(n) { frames.delete(n); },
    Lampa: {
      Platform: {tv: () => tv, screen: () => true}, Layer: {visible() {}},
      Storage: {get: () => mode}, SettingsApi: {addParam: p => params.push(p)}
    }};
  const context = vm.createContext({window, document, Element: window.Element, navigator: {userAgent: 'Macintosh'},
    performance: {now: () => time}, clearTimeout(n) { timers.delete(n); },
    setTimeout(fn, delay) { timers.set(++id, {fn, at: time + delay}); return id; }});
  function install() { vm.runInContext(source, context); }
  install();
  function tick(ms) {
    time += ms;
    for (const [n, fn] of frames) { frames.delete(n); fn(); }
    for (const [n, t] of timers) if (t.at <= time) { timers.delete(n); t.fn(); }
  }
  function scroll(axis, parentElement) {
    return {isConnected: true, parentElement, closest(q) { return q === '.scroll' ? this : null; },
      classList: {contains: () => axis === 'x'},
      Scroll: {onWheel(step) { hits.push([axis, step]); }}};
  }
  const y = scroll('y'), x = scroll('x', y);
  function wheel(dx, dy, extra = {}) {
    const e = {target: horizontal ? x : y, deltaMode: 0, deltaX: dx, deltaY: dy, cancelable: true,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...extra};
    for (const handler of events.wheel || []) handler(e);
    return e;
  }
  return {x, y, hits, wheel, tick, events, params, install, setMode(value) { mode = value; params[0].onChange(); }};
}

test('one burst crosses one row on either side of the screen and reverses promptly', () => {
  for (const clientX of [100, 1500]) {
    const h = harness();
    for (const dy of [3, 10, 26, 19, 16, 11, 6, 3, 1, -2]) {
      assert.equal(h.wheel(0, dy, {clientX, wheelDeltaY: -120}).defaultPrevented, true);
      h.tick(40);
    }
    assert.deepEqual(h.hits, [['y', 150]]);
    h.wheel(0, -16);
    assert.deepEqual(h.hits[1], ['y', -150]);
  }
});

test('dominant axis is locked across diagonals and inertia; a new gesture picks a new axis', () => {
  const h = harness();
  h.wheel(1, 2); h.wheel(-15, 2); h.wheel(1, 30); h.tick(170); h.wheel(4, 17);
  assert.deepEqual(h.hits, [['x', -300], ['y', 150]]);
});

test('sustained fast gestures accelerate within limits and a decaying tail cannot skip rows', () => {
  const h = harness();
  for (let i = 0; i < 50; i++) { h.wheel(0, 35); h.tick(16); }
  assert.equal(h.hits.length, 3);
  h.tick(200);
  for (let i = 0; i < 50; i++) { h.wheel(32, 0); h.tick(16); }
  assert.equal(h.hits.filter(([a]) => a === 'x').length, 6);
  h.tick(200);
  h.wheel(0, 44);
  for (let i = 0; i < 25; i++) { h.tick(16); h.wheel(0, 24 - i); }
  assert.equal(h.hits.length, 10);
});

test('mouse, zoom, native panels, disabled mode and TV stay outside gesture handling', () => {
  const h = harness();
  for (const value of [40, 100, -120, 150]) assert.ok(!h.wheel(0, value).stopped);
  for (const extra of [{deltaMode: 1}, {deltaMode: 2}, {ctrlKey: true}, {shiftKey: true}, {metaKey: true},
    {target: {closest: () => true}}, {defaultPrevented: true}]) assert.ok(!h.wheel(0, 15, extra).stopped);
  h.setMode('pad'); assert.ok(h.wheel(0, 100).stopped);
  h.setMode('off'); assert.ok(!h.wheel(20, 0).stopped);
  assert.equal(harness({tv: true}).events.wheel, undefined);
  h.install();
  assert.equal(h.events.wheel.length, 1);
  assert.equal(h.params.length, 1);
  assert.equal(h.params[0].component, 'interface');
});

test('pixel lists accumulate within a frame, skip removed nodes and cancel on keyboard input', () => {
  const h = harness({horizontal: false}), amounts = [];
  h.y.Scroll = {shift(px) { amounts.push(px); }};
  h.wheel(0, 3); h.wheel(0, 2.5);
  assert.equal(amounts.length, 0);
  h.tick(16); assert.deepEqual(amounts, [5.5]);
  h.wheel(0, 4); h.events.keydown[0]({}); h.tick(16);
  h.wheel(0, 5); h.y.isConnected = false; h.tick(200);
  assert.deepEqual(amounts, [5.5]);
});

test('horizontal free scroll settles on a real card after input stops', () => {
  const h = harness(), updates = [];
  let pos = 0;
  h.x.offsetWidth = 140;
  h.x.getBoundingClientRect = () => ({left: 0});
  const children = [0, 100, 200].map(left => ({classList: {contains: k => k === 'card'},
    getBoundingClientRect: () => ({width: 100, left: left - pos})}));
  h.x.Scroll = {shift(px) { pos += px; }, vieport: () => ({position: -pos}), body: () => ({children, scrollWidth: 300}), update(t) { updates.push(t); }};
  h.wheel(37, 0); h.tick(16); h.wheel(32, 0); h.tick(16);
  assert.equal(pos, 69); assert.equal(updates.length, 0);
  h.tick(180); assert.deepEqual(updates, [children[1]]);
  h.wheel(91, 0); h.tick(200);
  assert.equal(pos, 160);
  assert.equal(updates.length, 1);
});

test('auto preserves mouse notches and suppresses their small trailing events', () => {
  const h = harness();
  for (const dy of [100, 72, 48, 30, 18, 8, 2]) {
    assert.equal(!!h.wheel(dy === 30 ? 1 : 0, dy).stopped, dy < 48);
    h.tick(16);
  }
  assert.deepEqual(h.hits, []);
  h.tick(160);
  h.wheel(0, 15);
  assert.deepEqual(h.hits, [['y', 150]]);
});

test('a long deceleration is not a request for more rows', () => {
  const h = harness();
  h.setMode('pad');
  for (const dy of [38,37,35,34,32,31,30,29,28,27,26,26,25,24]) {
    h.wheel(0, dy); h.tick(16);
  }
  assert.deepEqual(h.hits, [['y', 150]]);
});

test('horizontal movement follows a changed row while vertical movement stays locked', () => {
  const h = harness(), other = {...h.x, Scroll: {onWheel(step) { h.hits.push(['other', step]); }}};
  h.wheel(30, 0); h.tick(130);
  h.wheel(110, 0, {target: other});
  h.tick(170); h.wheel(0, 20); h.wheel(0, 20, {target: other});
  assert.deepEqual(h.hits, [['x', 300], ['other', 300], ['y', 150]]);
});

test('a native button strip keeps horizontal scrolling and does not move the enclosing page', () => {
  const h = harness();
  const target = {closest: q => q === '.full-start-new__buttons' ? {scrollWidth: 450, clientWidth: 300} : h.y.closest(q)};
  const e = h.wheel(35, 2, {target});
  assert.ok(e.stopped && !e.defaultPrevented);
  h.wheel(0, 18, {target});
  assert.deepEqual(h.hits, [['y', 150]]);
});

test('renewed vertical acceleration starts another row before the idle timeout', () => {
  for (const mode of ['auto', 'pad']) {
    for (const direction of [1, -1]) {
      for (const pause of [65, 105, 150, 190]) {
        const h = harness();
        h.setMode(mode);
        for (const [ms, dy] of [[0, 4], [12, 18], [12, 10], [12, 3], [12, 1],
          [pause, 5], [12, 19], [12, 10], [12, 2]]) {
          h.tick(ms);
          h.wheel(2, direction * dy);
        }
        h.tick(200);
        assert.deepEqual(h.hits, [['y', 150 * direction], ['y', 150 * direction]], mode + ' ' + pause);
      }
    }
  }
});

test('two isolated short vertical swipes each advance a row', () => {
  const h = harness();
  h.wheel(0, 18); h.tick(110); h.wheel(0, 18);
  assert.deepEqual(h.hits, [['y', 150], ['y', 150]]);
});

test('a renewed push during continuous inertia works even after several rows', () => {
  const h = harness();
  for (let i = 1; i <= 5; i++) {
    for (const dy of [4, 9, 17, 15, 8, 3, 1, 1]) {
      h.wheel(0, dy); h.tick(16);
    }
    assert.equal(h.hits.length, i);
  }
});

test('irregular timing, small fluctuations and a pause in a fading swipe keep a single row', () => {
  const h = harness();
  for (const [ms, dy] of [[0, 18], [110, 14], [12, 6], [12, 2], [12, 5],
    [12, 6], [100, 4], [12, 2], [12, 1]]) {
    h.tick(ms); h.wheel(0, dy);
  }
  assert.deepEqual(h.hits, [['y', 150]]);
});

test('a tiny opposite delta during inertia does not reset the row step', () => {
  const h = harness();
  for (const dy of [22, 16, -1, 13, 9, 3]) { h.wheel(0, dy); h.tick(16); }
  assert.deepEqual(h.hits, [['y', 150]]);
});

test('a second light swipe can cross the threshold over several events', () => {
  for (const mode of ['auto', 'pad']) {
    const h = harness();
    h.setMode(mode);
    for (const [ms, dy] of [[0, 4], [12, 9], [12, 3], [12, 1],
      [108, 4], [12, 9], [12, 3], [12, 1]]) {
      h.tick(ms); h.wheel(0, dy);
    }
    assert.deepEqual(h.hits, [['y', 150], ['y', 150]]);
  }
});

test('a strong new acceleration after a pause can interrupt a still moving row', () => {
  const h = harness();
  for (const [ms, dy] of [[0, 22], [12, 16], [12, 8], [130, 18], [12, 16], [12, 8]]) {
    h.tick(ms); h.wheel(0, dy);
  }
  assert.deepEqual(h.hits, [['y', 150], ['y', 150]]);
});

test('a slow renewed push after a pause uses the same total distance as the first', () => {
  const h = harness();
  for (let swipe = 1; swipe <= 3; swipe++) {
    for (const dy of [1, 2, 4, 3, 2, 1, 1]) { h.wheel(0, dy); h.tick(16); }
    assert.equal(h.hits.length, swipe);
    h.tick(60);
  }
});

test('a second push starts a row while the first is still moving, with no idle frame', () => {
  for (const mode of ['auto', 'pad']) {
    for (const sign of [-1, 1]) {
      for (const [ms, samples] of [
        [45, [22, 10, 24]],
        [16, [5, 18, 26, 21, 16, 12, 10, 16, 24, 17, 10, 5, 2]],
        [16, [4, 18, 25, 20, 16, 14, 19, 25, 21, 10, 4]],
        [16, [20, 18, 12, 10, 17, 25, 20, 15, 7, 3]]
      ]) {
        const h = harness();
        h.setMode(mode);
        for (const dy of samples) { h.wheel(0, sign * dy); h.tick(ms); }
        assert.deepEqual(h.hits, [['y', sign * 150], ['y', sign * 150]]);
      }
    }
  }
});

test('a small fluctuation in still-fast momentum is not a second swipe', () => {
  const h = harness();
  for (const dy of [20, 14, 10, 9, 8, 9, 11, 12, 10, 9, 6]) { h.wheel(0, dy); h.tick(16); }
  assert.deepEqual(h.hits, [['y', 150]]);
});

test('auto lets a second push break out of a large native event’s tail', () => {
  const h = harness();
  assert.ok(!h.wheel(0, 60).stopped);
  for (const dy of [36, 26, 18, 14, 9]) { h.tick(16); h.wheel(0, dy); }
  assert.deepEqual(h.hits, []);
  for (const dy of [16, 24, 17, 10, 5, 2]) { h.tick(16); h.wheel(0, dy); }
  assert.deepEqual(h.hits, [['y', 150]]);
});

test('auto recognizes a second large swipe and deliberate reversal during a native tail', () => {
  for (const [seq, expected] of [
    [[60, 36, 26, 18, 14, 9, 55, 35, 22, 10, 5], [['y', 150]]],
    [[60, 50, 45, 33, 26, 22, 16, -14, -13, -10, -6, -2], [['y', -150]]],
    [[60, 36, 26, 18, 14, 9, -2, 4, 3, 1], []]
  ]) {
    const h = harness();
    for (const dy of seq) { h.wheel(0, dy); h.tick(16); }
    assert.deepEqual(h.hits, expected);
  }
  const mouse = harness();
  for (const dy of [100, 100, -100, 100]) {
    assert.ok(!mouse.wheel(0, dy).stopped);
    mouse.tick(100);
  }
});
