'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {build} = require('../tools/build.cjs');
const sources = ['recap', 'subscriptions', 'discover'].map(name => build('src/homelab-sync/' + name + '.js'));

// Select behaves like Lampa's: a choice hides the menu but leaves the controller on it.
function fixture(movie, {rows = [], late = false, saved = null} = {}) {
  const h = {rows, notices: [], focus: null, order: ['play', 'book', 'options'], tmdb: () => {}};
  const listeners = {}, updates = [];
  const node = (name, classes = []) => {
    const set = new Set(classes), handlers = {};
    const e = {name, length: 1, handlers, 0: null,
      on(names, fn) { names.split(' ').forEach(key => { handlers[key] = fn; }); return e; },
      attr() { return e; }, text() { return e; }, append() { return e; },
      find: () => node('inner'), hasClass: value => set.has(value),
      toggleClass(value, on) { on ? set.add(value) : set.delete(value); return e; },
      before(child) { h.order.splice(h.order.indexOf(name), 0, 'more'); h.button = child; }};
    return e[0] = e;
  };
  const buttons = {length: 1, find: selector => selector === '.button--options' ? node('options') : {length: h.button ? 1 : 0}};
  const asked = [];
  const render = {find(selector) { asked.push(selector); return buttons; }};
  const start = {last: null}, link = {items: [start], props: {get: () => movie}};
  const activity = {render: () => render, component: link}, object = {component: 'full', card: movie, activity};
  const Controller = h.controller = {name: 'full_start', enabled: () => ({name: Controller.name}),
    toggle(name) {
      if (name !== 'content') { Controller.name = name; return; }
      Controller.name = 'full_start'; h.menu = null;
      h.focus = start.last && !start.last.hasClass('hide') ? start.last.name : 'first';
    }};
  h.active = object;
  const bus = {follow(name, fn) { (listeners[name] ||= []).push(fn); }};
  const window = {appready: true, URL, location: new URL('https://example.test/'), fetch: () => new Promise(() => {}),
    homelabSyncConfig: {url: 'https://example.test/'},
    $: html => node(/view--homelab-more/.test(html) ? 'more' : 'node', /\bhide\b/.test(html) ? ['hide'] : []),
    HomelabSync: {rows: () => h.rows, extra: row => row.extra, scope: () => 'one', ownerKey: () => 'one', generation: () => 1, subscribe: fn => updates.push(fn)},
    Lampa: {Listener: bus, Controller, Activity: {active: () => h.active}, Noty: {show: text => h.notices.push(text)},
      Select: {show(menu) { h.menu = menu; Controller.name = 'select'; }, closeAll() { h.menu = null; }, opened: () => !!h.menu},
      Modal: {listener: bus, open(modal) { h.modal = modal; Controller.name = 'modal'; }, close() { h.modal = null; }},
      Menu: {addButton: () => node('menu')}, Router: {call() {}}, Storage: {get: (key, value) => saved || value, set() {}}, Utils: {hash: String},
      Player: {opened: () => false}, Favorite: {get: () => []}, Api: {sources: {tmdb: {get: (...args) => h.tmdb(...args)}}}}};
  const run = () => sources.forEach(source => vm.runInNewContext(source, {window, $: window.$, URL, document: {}, setTimeout: () => 0, clearTimeout() {}}));
  h.start = start; h.asked = asked;
  h.send = (name, event) => (listeners[name] || []).forEach(fn => fn(event));
  h.update = () => updates.forEach(fn => fn());
  h.enter = () => h.button.handlers['hover:enter']();
  h.back = () => { const menu = h.menu; h.menu = null; menu.onBack(); };
  h.pick = title => { const menu = h.menu; h.menu = null; menu.onSelect(menu.items.find(item => item.title === title) || menu.items[0]); };
  h.titles = () => Array.from(h.menu.items, item => item.title);
  if (late) h.active = null;
  run();
  if (late) h.active = object;
  h.send('full', {type: 'complite', link, data: {movie}, object});
  h.visible = () => !!h.button && !h.button.hasClass('hide');
  return h;
}
const finished = (episode = 1) => ({watched_at: 1, duration: 100, position: 99, extra: {card: 'tv_5', season: 1, episode}});
const series = {id: 5, name: 'Series', source: 'tmdb', status: 'Returning Series', last_episode_to_air: {season_number: 1, episode_number: 2, air_date: '2024-01-01'}};
const film = {id: 7, title: 'Film', source: 'tmdb', release_date: '2020-01-01', status: 'Released', belongs_to_collection: null};

test('one button joins the visible ones before the options, never the source list', () => {
  const h = fixture(series, {late: true});
  assert.deepEqual(h.order, ['play', 'book', 'more', 'options']);
  assert.deepEqual([...new Set(h.asked)], ['.full-start-new__buttons']);
});

test('the button also appears on a card opened before the plugins loaded, once', () => {
  const h = fixture(series);
  assert.equal(h.order.filter(name => name === 'more').length, 1);
  assert.equal(h.visible(), true);
});

test('the menu lists only what applies to the card', () => {
  const titles = (movie, options) => { const h = fixture(movie, options); if (!h.visible()) return []; h.enter(); return h.titles(); };
  const recap = 'Что было ранее', wait = 'Ждать выхода', order = 'Порядок просмотра';
  assert.deepEqual(titles(series, {rows: [finished()]}), [recap, wait, order]);
  assert.deepEqual(titles(series), [wait, order]);
  assert.deepEqual(titles({...series, status: 'Ended'}), [order]);
  assert.deepEqual(titles({...series, status: 'Ended', next_episode_to_air: {season_number: 2, episode_number: 1}}), [wait, order]);
  assert.deepEqual(titles(film), [], 'a released film outside a collection has no button');
  assert.deepEqual(titles({...film, belongs_to_collection: undefined}), []);
  assert.deepEqual(titles({...film, belongs_to_collection: {id: 3}}), [order]);
  assert.deepEqual(titles({...film, release_date: '2099-01-01', status: 'Planned'}), [wait]);
});

test('finishing an episode brings the recap without reopening the card', () => {
  const h = fixture({...series, name: undefined, title: 'x', release_date: '2020-01-01', status: 'Released'});
  assert.equal(h.visible(), false);
  const tv = fixture(series);
  tv.enter(); assert.equal(tv.titles().includes('Что было ранее'), false); tv.back();
  tv.rows = [finished()]; tv.update();
  tv.enter(); assert.equal(tv.titles()[0], 'Что было ранее');
});

test('Back at every level returns to the card with focus on the button', () => {
  const h = fixture(series, {rows: [finished()]});
  const home = () => { assert.equal(h.controller.name, 'full_start'); assert.equal(h.focus, 'more'); assert.equal(h.menu, null); h.focus = null; };
  h.enter(); h.back(); home();
  h.enter(); h.pick('Что было ранее'); assert.equal(h.controller.name, 'select'); h.back(); home();
  h.enter(); h.pick('Что было ранее'); h.pick(); h.back(); home();
  h.enter(); h.pick('Ждать выхода'); h.back(); home();
  h.enter(); h.pick('Ждать выхода'); h.pick(); h.back(); home();
  h.enter(); h.pick('Порядок просмотра'); h.back(); home();
});

test('an action that only shows a notice does not leave the remote in a closed menu', () => {
  const h = fixture({...series, last_episode_to_air: null});
  h.enter(); h.pick('Ждать выхода');
  assert.match(h.notices.at(-1), /Нет данных/);
  assert.equal(h.controller.name, 'full_start'); assert.equal(h.focus, 'more');
  const stale = fixture(series, {rows: [finished()]});
  stale.enter(); stale.rows = []; stale.pick('Что было ранее');
  assert.match(stale.notices.at(-1), /нет завершённых/);
  assert.equal(stale.controller.name, 'full_start');
});

test('a menu left behind by another screen neither runs nor takes the focus', () => {
  const h = fixture(series);
  h.enter(); h.active = {component: 'main', activity: {}}; h.controller.name = 'items_line';
  h.pick('Ждать выхода');
  assert.equal(h.controller.name, 'items_line'); assert.equal(h.menu, null);
});

test('waiting stays available for half a year after a premiere and for a saved title', () => {
  const ago = days => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const titles = (movie, options) => { const h = fixture(movie, options); if (!h.visible()) return []; h.enter(); return h.titles(); };
  const wait = 'Ждать выхода', ended = date => ({...series, status: 'Ended', last_episode_to_air: {season_number: 1, episode_number: 2, air_date: date}});
  assert.deepEqual(titles({...film, release_date: ago(30)}), [wait]);
  assert.deepEqual(titles({...film, release_date: ago(200)}), []);
  assert.equal(titles(ended(ago(3))).includes(wait), true);
  assert.equal(titles(ended(ago(200))).includes(wait), false);
  const old = {...film, release_date: '1990-01-01'};
  assert.deepEqual(titles(old), []);
  assert.deepEqual(titles(old, {saved: [{card: 'movie_7', title: 'Film', season: 0, episode: 1}]}), [wait]);
});

test('a saved episode that is neither next nor last is still reachable from its card', () => {
  const h = fixture({...series, status: 'Ended'}, {saved: [{card: 'tv_5', title: 'Series', season: 1, episode: 1, date: '2023-01-01'}]});
  h.enter(); h.pick('Ждать выхода');
  assert.deepEqual(h.titles(), ['Series · 1 сезон, 2 серия', 'Series · 1 сезон, 1 серия']);
  h.pick('Series · 1 сезон, 1 серия');
  assert.equal(h.titles().includes('Удалить из календаря'), true);
});
