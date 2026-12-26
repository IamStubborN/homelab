'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {build} = require('../tools/build.cjs');

function setup({data = {episode: 1}, info = false} = {}) {
  let now = 0, tick = null, open = true, details = info, shown = null, closes = 0;
  const events = {}, later = [], notes = [], native = [], video = {}, dom = {};
  const listen = space => ({follow: (name, fn) => (events[space + name] ||= []).push(fn)});
  const emit = (name, event) => (events[name] || []).forEach(fn => fn(event));
  const Lampa = {
    Controller: {enabled: () => ({name: 'player'}), toggle() {}},
    SettingsApi: {addParam() {}}, Storage: {get: (key, fallback) => fallback},
    Select: {listener: listen('s:'), show(menu) { shown = menu; emit('s:preshow', {active: menu}); }},
    Player: {listener: listen('p:'), opened: () => open, playdata: () => open && data,
      close() { if (details) details = false; else { open = false; closes++; } }},
    PlayerPlaylist: {listener: listen('l:'), get: () => []}, PlayerVideo: {listener: listen('v:'), video: () => video},
    Noty: {show: text => notes.push(text)}
  };
  const document = {addEventListener: (name, fn, capture) => { if (capture) dom[name] = fn; }};
  vm.runInNewContext(build('src/homelab-sync/player-care.js'), {window: {appready: true, Lampa, document, addEventListener() {}}, document,
    Date: {now: () => now}, setInterval: fn => { tick = fn; return 1; }, clearInterval() { tick = null; }, setTimeout: fn => later.push(fn)});
  const gear = () => Lampa.Select.show({items: [{title: 'Размер', method: 'size'}, {title: 'Скорость', method: 'speed'}, {title: 'Поделиться', method: 'share'}], onSelect: item => native.push(item.method)});
  return {gear, emit, notes, native, video, menu: () => shown, closes: () => closes, armed: () => !!tick, open: value => { open = value; },
    pick(title) { gear(); shown.onSelect(shown.items.find(item => item.method === 'homelab_sleep')); shown.onSelect(shown.items.find(item => item.title === title)); },
    subtitle() { gear(); return shown.items.find(item => item.method === 'homelab_sleep').subtitle; },
    wait(minutes) { for (let i = 0; i < minutes * 60; i++) { now += 1000; if (tick) tick(); } },
    ended(target = video) { let stopped = false; dom.ended({target, stopImmediatePropagation() { stopped = true; }}); return stopped; },
    flush() { later.splice(0).forEach(fn => fn()); }};
}

test('the timer is an item of the player settings and leaves the others to Lampa', () => {
  const h = setup(); h.gear();
  assert.deepEqual(Array.from(h.menu().items, item => item.method), ['size', 'speed', 'homelab_sleep', 'share']);
  h.menu().onSelect(h.menu().items[1]); assert.deepEqual(h.native, ['speed']);
  const live = setup({data: {iptv: true}}); live.gear(); assert.equal(live.menu().items.length, 3, 'not for channels');
});

test('after the chosen time the player is closed once, with a warning a minute before', () => {
  const h = setup(); h.pick('30 минут');
  h.wait(10); assert.equal(h.subtitle(), 'Осталось 20 мин');
  h.wait(18.5); assert.equal(h.notes.length, 1);
  h.wait(1); assert.match(h.notes[1], /через минуту/); assert.equal(h.closes(), 0);
  h.wait(5); assert.equal(h.closes(), 1); assert.equal(h.notes.length, 3); assert.equal(h.armed(), false);
});

test('the timer can be turned off, and an open window with details does not keep the player', () => {
  const off = setup(); off.pick('15 минут'); off.pick('Выключен'); off.wait(20); assert.equal(off.closes(), 0);
  const h = setup({info: true}); h.pick('15 минут'); h.wait(16); assert.equal(h.closes(), 1);
});

test('after this episode the next one does not start', () => {
  const h = setup();
  assert.equal(h.ended(), false, 'without the timer Lampa gets the event');
  h.pick('После этой серии'); assert.equal(h.subtitle(), 'После этой серии');
  assert.equal(h.ended({}), false, 'another video of the page');
  assert.equal(h.ended(), true); assert.equal(h.closes(), 1); assert.equal(h.armed(), false);
  const tv = setup(); tv.pick('После этой серии'); tv.emit('v:ended'); tv.flush(); assert.equal(tv.closes(), 1, 'a TV player without DOM events');
});

test('the episode timer survives a switch of episodes but not leaving the player', () => {
  const h = setup(); h.pick('После этой серии');
  h.open(false); h.wait(.2); h.open(true); h.wait(1); assert.equal(h.armed(), true);
  h.open(false); h.wait(1); assert.equal(h.armed(), false);
});
test('an episode whose link arrives after the stop does not start and is not marked as watched', () => {
  const h = setup(); let watched = 0, aborted = 0;
  const item = {url() {}, callback() { watched++; }}, create = data => h.emit('p:create', {data, abort() { aborted++; }});
  h.pick('После этой серии'); h.emit('l:select', {item}); h.emit('v:ended'); h.flush(); assert.equal(h.closes(), 1);
  create({}); assert.equal(aborted, 0, 'another video is free to start');
  create(item); item.callback(); assert.equal(aborted, 1); assert.equal(watched, 0);
  create(item); item.callback(); assert.equal(aborted, 1, 'only once'); assert.equal(watched, 1);
  const played = setup(); let stopped = false;
  played.pick('После этой серии'); played.emit('l:select', {item}); played.emit('p:start', item); played.ended();
  played.emit('p:create', {data: item, abort() { stopped = true; }}); assert.equal(stopped, false, 'it had already started');
});

test('a timer that ends while the player changes its source stops the new one', () => {
  const h = setup(); h.pick('15 минут'); h.wait(14.95); h.open(false); h.wait(.2); assert.equal(h.armed(), true);
  h.open(true); h.wait(.1); assert.equal(h.closes(), 1);
  const gone = setup(); gone.pick('15 минут'); gone.open(false); gone.wait(16); assert.equal(gone.armed(), false); assert.equal(gone.notes.length, 1);
});

test('Back returns to the player settings with the item added once', () => {
  const h = setup(); h.gear(); const gear = h.menu();
  gear.onSelect(gear.items[2]); h.menu().onBack();
  assert.equal(h.menu(), gear); assert.equal(gear.items.filter(item => item.method === 'homelab_sleep').length, 1);
});

test('a movie has no episode choice', () => {
  const h = setup({data: {}}); h.gear(); h.menu().onSelect(h.menu().items[2]);
  assert.ok(!h.menu().items.some(item => item.episode));
});
