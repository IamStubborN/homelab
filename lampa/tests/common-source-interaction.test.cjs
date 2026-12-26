const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {harness, flush} = require('./ux-harness.cjs');

function setup(t, options = {}) {
  const h = harness(t), registry = {}, parser = [], requests = [], pages = new Map(), metadata = [], subscriptions = [];
  const original = h.window.$;
  let object, focused = null, focusCalls = 0, scrollCalls = 0;
  function dollar(value) {
    const node = original(value); if (!node || !node.children) return node;
    if (!Object.hasOwn(node, 'lastElementChild')) Object.defineProperty(node, 'lastElementChild', {get: () => node.children.at(-1)});
    node.append = child => {
      const previous = child.parentElement;
      if (previous) { const index = previous.children.indexOf(child); if (index >= 0) previous.children.splice(index, 1); }
      node.children.push(child); child.parentElement = node; return node;
    };
    node.prepend = child => { node.children.unshift(child); child.parentElement = node; return node; };
    node.appendTo = parent => { parent.append(node); return node; };
    node.remove = () => {
      const parent = node.parentElement;
      if (parent) { const index = parent.children.indexOf(node); if (index >= 0) parent.children.splice(index, 1); }
      node.parentElement = null; node.removed = true; return node;
    };
    node.addEventListener = node.on;
    node.classList = {contains: name => node.classes.has(name)};
    node.contains = target => node === target || node.children.some(child => child.contains ? child.contains(target) : child === target);
    Object.defineProperty(node, 'offsetParent', {configurable: true, get() {
      for (let current = node; current; current = current.parentElement) if (current.removed || current.classes.has('hide')) return null;
      return node.parentElement || node;
    }});
    return node;
  }
  function fire(node, event) { for (const callback of node.events[event] || []) callback.call(node, {target: node}); }
  h.window.$ = dollar;
  h.L.Component = {add: (name, ctor) => { registry[name] = ctor; }};
  const listeners = {};
  h.L.Listener = {follow(name, fn) { (listeners[name] ||= []).push(fn); }};
  h.L.Utils.hash = value => value;
  h.L.Storage.set('parser_use', true);
  h.L.Parser = {get: (params, done, fail) => parser.push({params, done, fail}), clear() {}};
  h.L.Scroll = function () {
    const root = dollar('<div class="scroll"></div>'), body = dollar('<div class="scroll-body"></div>'); root.append(body);
    this.body = () => body; this.render = js => js ? root[0] : root;
    this.minus = () => {}; this.update = () => { scrollCalls++; }; this.reset = () => {}; this.destroy = () => root.remove();
  };
  h.L.Activity = {active: () => object, push(value) { object = value; }, backward() { object = null; }};
  h.L.Controller.collectionFocus = (node, root) => {
    node = node || root[0].querySelectorAll('.selector').find(value => value.offsetParent !== null);
    if (node) { focused = node; focusCalls++; fire(node, 'hover:focus'); }
  };
  h.L.Select.close = h.L.Select.closeAll;
  h.L.Api.sources.tmdb.get = (url, params, done, fail) => metadata.push({url, done, fail});
  h.sync.subscribe = callback => { subscriptions.push(callback); return () => subscriptions.splice(subscriptions.indexOf(callback), 1); };
  function request(url, options) {
    return new Promise((resolve, reject) => {
      const job = {url: new URL(url), options, finish(value) { job.finished = true; resolve({ok: true, text: async () => typeof value === 'string' ? value : JSON.stringify(value)}); }};
      options.signal.addEventListener('abort', () => reject(new Error('aborted'))); requests.push(job);
    });
  }
  h.window.fetch = request;
  const document = {createElement() {
    const template = {innerHTML: ''};
    template.content = {querySelectorAll: selector => (pages.get(template.innerHTML)?.[selector] || []).map(value => ({
      getAttribute: key => key === 'data-json' ? JSON.stringify(value) : key === 's' && value.season != null ? String(value.season) : key === 'e' && value.episode != null ? String(value.episode) : null,
      textContent: value.text || '', classList: {contains: name => name === 'active' && value.active},
    }))}; return template;
  }};
  if (options.facts) h.window.HomelabQuality = options.facts;
  if (options.watching) h.window.homelabContinue = {list: () => [options.watching]};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../plugins/common-sources.js'), 'utf8'),
    {window: h.window, Lampa: h.L, document, fetch: request, AbortController, URL, setTimeout, clearTimeout, Date, console});
  if (options.quality) h.window.HomelabSources.preferences({quality: options.quality});
  const movie = {id: 42, name: 'Series', original_title: 'Original', number_of_seasons: 2, imdb_id: 'tt42', kinopoisk_id: '42', ...options.movie};
  let component = null;
  function openScreen() {
    object = options.browse ? h.L.Activity.active() : {component: 'homelab_sources', season: options.season, movie};
    if (options.recovery) object.homelab_recovery = {scope: h.sync.scope(), season: 1, episode: 1, voice: '', excludeProvider: '', position: 30, duration: 0, quality: 0, ...options.recovery};
    component = new registry.homelab_sources(object); component.create(); component.start();
  }
  if (!options.deferred) openScreen();
  const settingRow = label => component.render()[0].querySelectorAll('.homelab-common-setting').find(node => node.offsetParent !== null && (node.content === label || node.find('.homelab-common-setting-label').text() === label));
  return {...h, get component() { return component; }, openScreen, movie, parser, pages, metadata, fire, requests,
    emit(name, event) { (listeners[name] || []).forEach(fn => fn(event)); },
    settingRow, emitProfileChange() { subscriptions.slice().forEach(fn => fn()); },
    setting: label => settingRow(label).querySelectorAll('.homelab-common-setting-value').find(node => node.classes.has('selected')).text(),
    toSetting(label) { h.L.Controller.collectionFocus(settingRow(label), component.render()); },
    episodeChip: () => component.render()[0].querySelectorAll('.homelab-common-filter')[0],
    summary: () => component.render()[0].querySelectorAll('.homelab-common-summary-text')[0].text(),
    detail: () => component.render()[0].querySelectorAll('.homelab-common-detail')[0],
    rows: () => component.render()[0].querySelectorAll('.homelab-common-result'),
    status: () => component.render()[0].querySelectorAll('.homelab-common-status-text')[0].text(),
    more: () => component.render()[0].querySelectorAll('.homelab-common-more')[0],
    focused: () => focused, focusCalls: () => focusCalls, scrollCalls: () => scrollCalls,
    leave() { object = {component: 'main'}; },
    async finish(pathname, value) {
      h.tick(700); await flush(); const job = requests.find(entry => entry.url.pathname === pathname && !entry.finished); assert.ok(job, pathname);
      job.finish(value); await flush(); h.tick(700); await flush();
    },
  };
}

test('opening a provider menu carries the selected episode and progress only in the live activity', async t => {
  const h = setup(t, {deferred: true, browse: true}), cursor = {card: 'tv_42', revision: 'session-only'};
  h.window.HomelabSources.browse({card: 'tv_42', season: 2, episode: 7, position: 234, duration: 1200}, h.movie, cursor);
  h.openScreen();
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}]);
  await h.finish('/lite/one', {rch: true});
  h.fire(h.rows()[0], 'hover:enter');
  const activity = h.L.Activity.active(), point = activity.homelab_provider;
  assert.equal(activity.component, 'lampac');
  assert.equal(activity.lampac_custom_select, 'one');
  assert.deepEqual([point.card, point.provider, point.season, point.episode, point.position, point.duration], ['tv_42', 'one', 2, 7, 234, 1200]);
  assert.equal(point.cursor, cursor);
  assert.doesNotMatch(JSON.stringify(activity), /homelab_provider|session-only|position|duration/);
  assert.match(h.notices.at(-1), /Выберите S2 E7/);
});

test('unknown-quality native sources remain reachable under a saved quality and identify the uncertainty', async t => {
  const h = setup(t, {quality: 1080});
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}]);
  await h.finish('/lite/one', {rch: true});
  assert.equal(h.rows().length, 1);
  assert.equal(h.rows()[0].find('.homelab-common-voice').text(), 'One');
  assert.equal(h.rows()[0].find('.homelab-common-details').text(), 'Выбрать озвучку');
});

for (const event of ['hover:hover', 'hover:touch']) test(`${event} freezes existing result order without scrolling or changing focus`, async t => {
  const h = setup(t);
  h.parser[0].done({Results: [{Title: 'Series S01 720p', Link: 'magnet:fixture', Tracker: 'Tracker', info: {voices: ['Low']}}]}); h.tick(150);
  const row = h.rows()[0], focused = h.focused(), focusCalls = h.focusCalls(), scrollCalls = h.scrollCalls();
  h.fire(row, event);
  assert.equal(h.focused(), focused); assert.equal(h.focusCalls(), focusCalls); assert.equal(h.scrollCalls(), scrollCalls);
  h.pages.set('online', {'.videos__item': [{method: 'call', text: '1 серия', voice_name: 'High', season: 1, episode: 1, url: '/lite/one/video?e=1'}]});
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}]); await h.finish('/lite/one', 'online');
  assert.equal(h.rows()[0], row); assert.equal(h.rows().length, 2); assert.equal(h.scrollCalls(), scrollCalls);
  assert.equal(h.focused(), focused, 'asynchronous results must preserve the native keyboard focus');
});

test('native Watch season zero stays zero and the season list uses only actual metadata', t => {
  const h = setup(t, {season: 0, movie: {seasons: [{season_number: 0, episode_count: 7, name: 'Спецвыпуски'}, {season_number: 2, episode_count: 7, name: 'Сезон 2'}]}}), c = h.L.Controller.controllers;
  c.content.right(); assert.equal(h.setting('Сезон'), 'Спецвыпуски'); assert.equal(h.metadata.length, 0, 'known seasons are not asked again');
  h.fire(h.settingRow('Сезон'), 'hover:enter');
  assert.deepEqual(Array.from(h.select().items, item => item.value), [0, 2]);
  h.select().onSelect(h.select().items[1]); assert.match(h.episodeChip().children[0].text(), /^S2 E1/);
  c.content.right(); h.fire(h.settingRow('Сезон'), 'hover:enter');
  h.select().onSelect(h.select().items[0]); assert.match(h.episodeChip().children[0].text(), /^S0 E1/);
  c.content.right(); h.fire(h.settingRow('Серия'), 'hover:enter');
  assert.equal(h.metadata.at(-1).url, 'tv/42/season/0');
});

test('season metadata resolves asynchronously and a departed picker cannot open a stale menu', t => {
  const h = setup(t); h.L.Controller.controllers.content.right();
  assert.equal(h.metadata[0].url, 'tv/42', 'the panel asks the seasons once');
  h.fire(h.settingRow('Сезон'), 'hover:enter');
  const menu = h.metadata.at(-1); assert.equal(h.select(), null); assert.equal(menu.url, 'tv/42');
  menu.done({id: 42, seasons: [{season_number: 0, name: 'Спецвыпуски'}, {season_number: 2, name: 'Сезон 2'}]});
  assert.deepEqual(Array.from(h.select().items, item => item.value), [0, 2]);
  h.L.Select.close(); h.L.Controller.toggle('content'); h.leave(); menu.done({id: 42, seasons: [{season_number: 9}]});
  assert.equal(h.select(), null);
});

test('Right opens the parameters; arrows step the episode within the season and closing searches it', t => {
  const h = setup(t, {movie: {seasons: [{season_number: 1, episode_count: 3}, {season_number: 2, episode_count: 8}]}}), c = h.L.Controller.controllers;
  c.content.right(); assert.equal(h.L.Controller.enabled().name, 'homelab_common_settings');
  h.toSetting('Серия'); c.homelab_common_settings.right(); c.homelab_common_settings.right();
  assert.equal(h.setting('Серия'), 'S1 E3');
  c.homelab_common_settings.right(); assert.equal(h.setting('Серия'), 'S1 E3', 'stops at the last episode of the season');
  assert.match(h.episodeChip().children[0].text(), /^S1 E1/, 'nothing is searched while the value is being picked');
  const searches = h.parser.length;
  c.homelab_common_settings.back();
  assert.equal(h.L.Controller.enabled().name, 'content'); assert.match(h.episodeChip().children[0].text(), /^S1 E3/);
  assert.equal(h.parser.length, searches + 1, 'closing the panel searches the new episode');
});

const episodePage = (voice, extra = {}) => ({'.videos__item': [{method: 'call', text: '1 серия', season: 1, episode: 1, url: '/lite/x/video', ...extra}],
  '.videos__button': [{active: true, text: voice, url: '/lite/x?s=1&t=' + voice}]});

test('a saved quality keeps unknown-quality online voices visible and labelled, but hides other known qualities', async t => {
  const h = setup(t, {quality: 1080});
  h.pages.set('unknown', episodePage('Studio A'));
  h.pages.set('lower', episodePage('Studio B', {method: 'play', quality: {'720p': '/media'}}));
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}, {balanser: 'two', name: 'Two', show: true, url: '/lite/two'}]);
  await h.finish('/lite/one', 'unknown'); await h.finish('/lite/two', 'lower');
  assert.equal(h.rows().length, 1);
  assert.equal(h.rows()[0].find('.homelab-common-voice').text(), 'Studio A');
  assert.match(h.rows()[0].find('.homelab-common-details').text(), /Качество уточняется/);
});

test('focusing "more" inside the list scrolls it into view', async t => {
  const h = setup(t);
  h.parser[0].done({Results: Array.from({length: 22}, (_, i) => ({Title: 'Series S01 720p ' + i, Link: 'magnet:' + i, Tracker: 'T', info: {voices: ['Voice ' + i]}}))}); h.tick(150);
  const more = h.more(); assert.ok(more); const before = h.scrollCalls();
  h.fire(more, 'hover:focus');
  assert.equal(h.scrollCalls(), before + 1);
});

test('recovery mode never starts a torrent search', async t => {
  const h = setup(t, {recovery: {voice: 'Studio A'}});
  assert.equal(h.parser.length, 0);
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}]);
  h.pages.set('a', episodePage('Studio A')); await h.finish('/lite/one', 'a'); h.tick(150);
  assert.doesNotMatch(h.status(), /Ищем|Торрент/);
});

test('a refused online handoff keeps the search running; leaving mid-search shows an interrupted state', async t => {
  const h = setup(t);
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}, {balanser: 'two', name: 'Two', show: true, url: '/lite/two'}]);
  h.pages.set('a', episodePage('Studio A')); await h.finish('/lite/one', 'a'); h.tick(150);
  const pending = h.requests.find(r => r.url.pathname === '/lite/two' && !r.finished);
  h.window.HomelabOnlineResume = {select: () => false};
  chooseSuggested(h, h.rows().find(row => row.find('.homelab-common-voice').text() === 'Studio A'));
  assert.ok(h.notices.some(text => /загружается/.test(text)));
  assert.equal(pending.options.signal.aborted, false, 'the search is not cancelled by a refused handoff');
  h.component.pause(); h.component.start();
  assert.match(h.status(), /прерван/);
  assert.doesNotMatch(h.status(), /Ищем/);
});

test('remote navigation: the hero and the list are one column, chips walk sideways, Left at the edge opens the menu', async t => {
  const h = setup(t), c = h.L.Controller.controllers, all = () => h.component.render()[0].querySelectorAll('.selector');
  h.parser[0].done({Results: [0, 1, 2, 3].map(i => ({Title: 'Series S01 720p ' + i, Link: 'magnet:' + i, Tracker: 'T', info: {voices: ['Voice ' + i]}}))}); h.tick(150);
  await h.finish('/lite/events', []);
  const rect = (top, left = 0, width = 100, height = 20) => ({top, left, width, height, bottom: top + height, right: left + width});
  const view = h.component.render()[0].querySelectorAll('.scroll')[0]; view.rect = rect(100, 0, 400, 300);
  for (const node of all()) node.rect = rect(-1000, 0);
  const summary = parametersButton(h), episodes = h.episodeChip();
  summary.rect = rect(60, 300); episodes.rect = rect(60, 120);
  const [hero, hidden, second, third] = h.rows();
  hero.rect = rect(80, 200); hidden.rect = rect(30, 200); second.rect = rect(110, 200); third.rect = rect(140, 200); // hidden is scrolled out above the viewport
  h.L.Controller.collectionFocus(episodes, h.component.render());
  c.content.right(); assert.equal(h.focused(), summary, 'Right walks the toolbar');
  c.content.left(); assert.equal(h.focused(), episodes);
  c.content.down(); assert.equal(h.focused(), hero, 'down from the toolbar reaches the hero, not a scrolled-out row');
  const tab = h.component.render()[0].querySelectorAll('.homelab-common-tab')[0];
  c.content.down(); assert.equal(h.focused(), tab);
  c.content.down(); assert.equal(h.focused(), hidden, 'below the grouping control the list follows its order');
  c.content.up(); assert.equal(h.focused(), tab);
  c.content.up(); assert.equal(h.focused(), hero);
  c.content.up(); assert.equal(h.focused(), episodes, 'up from the hero returns to the chips');
  const ep = h.component.render()[0].querySelectorAll('.homelab-common-ep')[0]; ep.rect = rect(20, 220);
  h.L.Controller.collectionFocus(hero, h.component.render()); c.content.up();
  assert.equal(h.focused(), episodes, 'the chips row is nearer than an episode right above the hero');
  h.L.Controller.collectionFocus(summary, h.component.render());
  c.content.right(); assert.equal(h.L.Controller.enabled().name, 'homelab_common_settings', 'Right on the parameters chip opens them');
  c.homelab_common_settings.back(); h.L.Controller.collectionFocus(second, h.component.render());
  c.content.left(); assert.equal(h.L.Controller.enabled().name, 'menu');
});

test('opening a torrent redraws the status so it is not left as searching', async t => {
  const h = setup(t);
  h.L.Torrent = {back() {}, start() {}};
  h.parser[0].done({Results: [{Title: 'Series S01 720p', Link: 'magnet:fixture', Tracker: 'T'}]}); h.tick(150);
  assert.match(h.status(), /Ищем/);
  h.fire(h.rows()[0], 'hover:enter');
  assert.doesNotMatch(h.status(), /Ищем/); assert.match(h.status(), /прерван/);
});

test('an online row whose identity the bridge cannot accept opens the native source instead of claiming it is loading', async t => {
  const h = setup(t), long = 'Unusual '.repeat(40).trim();
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}]);
  h.pages.set('long', episodePage(long)); await h.finish('/lite/one', 'long'); h.tick(150);
  let selected = 0; h.window.HomelabOnlineResume = {select: () => { selected++; return false; }};
  const pushes = []; const push = h.L.Activity.push; h.L.Activity.push = value => { pushes.push(value); push(value); };
  h.fire(h.rows().find(row => row.find('.homelab-common-voice').text() === long), 'hover:enter');
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_pick');
  h.fire(h.focused(), 'hover:enter');
  assert.equal(selected, 0); assert.equal(pushes[0].component, 'lampac'); assert.equal(pushes[0].lampac_custom_select, 'one');
  assert.ok(!h.notices.some(text => /загружается/.test(text)));
});

test('Right opens the parameters from the "more" button too, and Back returns there', async t => {
  const h = setup(t), c = h.L.Controller.controllers;
  h.parser[0].done({Results: Array.from({length: 22}, (_, i) => ({Title: 'Series S01 720p ' + i, Link: 'magnet:' + i, Tracker: 'T', info: {voices: ['Voice ' + i]}}))}); h.tick(150);
  const more = h.more(); h.L.Controller.collectionFocus(more, h.component.render());
  c.content.right(); assert.equal(h.L.Controller.enabled().name, 'homelab_common_settings');
  c.homelab_common_settings.back();
  assert.equal(h.L.Controller.enabled().name, 'content'); assert.equal(h.focused(), more);
});

const twoProviders = [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}, {balanser: 'two', name: 'Two', show: true, url: '/lite/two'}, {balanser: 'three', name: 'Three', show: true, url: '/lite/three'}];
async function grouped(t, options) {
  const h = setup(t, options);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders);
  assert.match(h.status(), /Ищу: 0 из 3 источников/);
  h.pages.set('one', episodePage('Studio A')); h.pages.set('two', episodePage('Studio A', {method: 'play', quality: {'1080p': '/media'}})); h.pages.set('three', episodePage('Studio B', {method: 'play', quality: {'720p': '/media'}}));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two');
  assert.match(h.status(), /Ищу: 2 из 3 источников/);
  await h.finish('/lite/three', 'three'); h.tick(150);
  return h;
}
// OK on a named voice plays its best source at once; Right (or the chevron) lists the sources.
function chooseSuggested(h, tile) {
  h.fire(tile, 'hover:enter');
  assert.notEqual(h.L.Controller.enabled().name, 'homelab_common_pick');
}
function openSources(h, tile = h.focused()) {
  if (tile !== h.focused()) h.L.Controller.collectionFocus(tile, h.component.render());
  h.L.Controller.controllers.content.right();
}
const voice = row => row.find('.homelab-common-voice').text();
function parametersButton(h) { return h.component.render()[0].querySelectorAll('.homelab-common-summary')[0]; }
function isMine(row) { return row.data('cls').split(' ').includes('is-mine'); }

test('the voice being watched leads, from the source it played from', async t => {
  const h = await grouped(t, {watching: {card: 'tv_42', kind: 'online', online: {provider: 'one', voice: 'Studio B'}}}), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  assert.equal(voice(h.rows()[0]), 'Studio B', 'the 720p voice being watched beats the 1080p one');
  assert.ok(isMine(h.rows()[0]));
  chooseSuggested(h, h.rows()[0]); assert.deepEqual(picked, ['three']);
});

test('the watched voice plays from its own source even when another has a higher quality', async t => {
  const h = await grouped(t, {watching: {card: 'tv_42', kind: 'online', online: {provider: 'one', voice: 'Studio A'}}}), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  chooseSuggested(h, h.rows()[0]); assert.deepEqual(picked, ['one']);
});

test('movie continuation uses the translation from the saved match, even with a release tag in voice', async t => {
  const h = setup(t, {movie: {name: undefined, title: 'Film'}, watching: {card: 'movie_42', kind: 'online',
    online: {provider: 'one', voice: 'WEB-DL', match: {translate: 'Studio A'}}, position: 240, duration: 720}});
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 1));
  h.pages.set('one', {'.videos__item': [{method: 'play', text: 'Film', translate: 'Studio A', url: '/v', quality: {'720p': '/m'}}]});
  await h.finish('/lite/one', 'one'); h.tick(150);
  assert.equal(h.rows()[0].find('.homelab-common-action').text(), 'Продолжить');
  assert.equal(h.rows()[0].find('.homelab-common-progress-fill').attrs['style:width'], '33%');
  h.fire(parametersButton(h), 'hover:enter'); h.toSetting('Показывать');
  h.L.Controller.controllers.homelab_common_settings.right();
  assert.equal(h.rows()[0].find('.homelab-common-action').text(), 'Продолжить');
});

test('uploads without a named voice share one card below every named voice', async t => {
  const h = setup(t, {movie: {name: undefined, title: 'Film', original_title: 'Film'}});
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  const film = (text, quality) => ({method: 'play', text, url: '/v', quality: {[quality]: '/m'}});
  h.pages.set('one', {'.videos__item': [film('Film (2014) 4K UHD', '2160p'), film('🎬Film - 2160p', '2160p'), film('Фильм/ Film 2014', '2160p')]});
  h.pages.set('two', {'.videos__item': [film('Studio A', '720p')]});
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two'); h.tick(150);
  assert.deepEqual(h.rows().map(voice), ['Studio A']);
  const fold = h.component.render()[0].querySelectorAll('.homelab-common-unknown')[0];
  assert.equal(fold.text(), '▸ Другие источники (1)');
  h.fire(fold, 'hover:enter');
  assert.deepEqual(h.rows().map(voice), ['Studio A', 'One']);
  assert.match(h.rows()[1].find('.homelab-common-details').text(), /ещё 2 видео/);
});

test('unconfirmed originals are visible when alone and stay reachable after a named result arrives', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.pages.set('one', episodePage('Не требуется'));
  h.pages.set('two', episodePage('Studio A'));
  await h.finish('/lite/one', 'one');
  assert.deepEqual(h.rows().map(voice), ['One']);
  const row = h.rows()[0];
  assert.ok(h.component.render().find('.homelab-common-herobox').contains(row));
  h.fire(row, 'hover:touch');
  await h.finish('/lite/two', 'two');
  assert.equal(h.focused(), row);
  assert.deepEqual(h.rows().map(voice), ['One', 'Studio A']);
});

function primary(h) {
  return h.component.render()[0].querySelectorAll('.homelab-common-herobox')[0].querySelectorAll('.homelab-common-result')[0];
}
function finding(h) {
  return !h.component.render()[0].querySelectorAll('.homelab-common-wait')[0].hasClass('hide');
}
function sampleTorrent(voice, seeds = 20, height = 2160) {
  return {Title: 'Series S01 ' + height + 'p', Link: 'magnet:' + height, Seeders: seeds, info: {voices: voice ? [voice] : []}};
}

test('a late probe leaves the focused main button as it was', async t => {
  let resolve;
  const facts = {load: () => new Promise(done => { resolve = done; }), doubtful: () => false, fact: () => ({height:1080, source:'probe'})};
  const h = setup(t, {facts}), played = [];
  h.window.HomelabOnlineResume = {select: row => { played.push(row.provider); return true; }};
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0,1));
  h.pages.set('a', episodePage('Studio A'));
  await h.finish('/lite/one', 'a');
  const hero = primary(h);
  assert.equal(hero.find('.homelab-common-action').text(), 'Смотреть');
  h.fire(hero, 'hover:hover');
  resolve({}); await flush(); h.tick(1600);
  assert.equal(primary(h), hero);
  assert.equal(hero.find('.homelab-common-action').text(), 'Смотреть');
  assert.deepEqual(h.component.render().find('.homelab-common-hint').children.map(n => n.text()), ['ОК', 'Смотреть', '→', 'Источники', '↑↓', 'Выбор']);
  h.fire(hero, 'hover:enter');
  assert.deepEqual(played, ['one']);
});

test('a late result preserves keyboard focus when another voice is under the pointer', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders);
  h.pages.set('one', episodePage('Studio A', {maxquality:'1080p'}));
  h.pages.set('two', episodePage('Studio B', {maxquality:'720p'}));
  h.pages.set('three', episodePage('Studio C', {maxquality:'480p'}));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two');
  const focused = h.focused();
  assert.equal(voice(focused), 'Studio A');
  const row = h.rows().find(tile => voice(tile) === 'Studio B');
  h.fire(row, 'hover:hover');
  await h.finish('/lite/three', 'three');
  assert.equal(h.focused() === focused, true);
  assert.equal(h.rows()[1], row);
});

test('unidentified alternatives stay expanded when there is no named online voice', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.pages.set('one', episodePage('Не требуется'));
  h.pages.set('two', episodePage('Не требуется'));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two');
  assert.deepEqual(h.rows().map(voice), ['One', 'Two']);
});

test('a fast torrent stays selectable but cannot lead until the two-second online window expires', t => {
  const h = setup(t);
  h.parser[0].done({Results: [sampleTorrent()]});
  h.tick(150);
  assert.ok(finding(h));
  assert.equal(primary(h), undefined);
  assert.equal(h.rows().length, 1);
  h.tick(1849); assert.ok(finding(h));
  h.tick(1);
  assert.ok(!finding(h));
  assert.equal(primary(h), h.rows()[0]);
  assert.equal(primary(h).find('.homelab-common-action').text(), 'Открыть раздачу');
});

test('finishing early releases the wait, a named seeded torrent beats unidentified 4K', async t => {
  const h = setup(t);
  h.parser[0].done({Results: [sampleTorrent(), sampleTorrent('LostFilm', 3, 1080)]});
  await h.finish('/lite/events', []);
  assert.ok(!finding(h));
  assert.equal(voice(primary(h)), 'LostFilm');
});

test('switching to torrent-only bypasses the wait and a cancelled timer cannot restore the hero', t => {
  const h = setup(t);
  h.parser[0].done({Results: [sampleTorrent()]}); h.tick(150);
  h.fire(parametersButton(h), 'hover:enter');
  h.toSetting('Что искать');
  const panel = h.L.Controller.controllers.homelab_common_settings;
  panel.right(); panel.right();
  assert.ok(primary(h)); assert.ok(!finding(h));
  panel.left(); panel.left(); assert.ok(finding(h));
  h.component.pause(); h.tick(3000);
  assert.equal(primary(h), undefined);
});

for (const seeds of [2, 3]) test('unknown online vs a named torrent with ' + seeds + ' seeds', async t => {
  const h = setup(t);
  h.parser[0].done({Results: [sampleTorrent('LostFilm', seeds), sampleTorrent(null, 30, 1080)]});
  await h.finish('/lite/events', twoProviders.slice(0, 1));
  h.pages.set('one', episodePage('Не требуется'));
  await h.finish('/lite/one', 'one');
  assert.equal(voice(primary(h)), seeds === 3 ? 'LostFilm' : 'One');
});

test('named online can replace an untouched torrent after the deadline', async t => {
  const h = setup(t);
  h.parser[0].done({Results: [sampleTorrent('LostFilm')]}); h.tick(2000);
  assert.equal(voice(primary(h)), 'LostFilm');
  await h.finish('/lite/events', twoProviders.slice(0, 1));
  h.pages.set('one', episodePage('Studio A', {maxquality:'720p'}));
  await h.finish('/lite/one', 'one');
  assert.equal(voice(primary(h)), 'Studio A');
});

for (const same of [true, false]) test('verified HD is the best source of a voice but does not take a ready button from another, same voice=' + same, async t => {
  const facts = {load: async () => ({}), doubtful: () => false, fact: (data, provider) => provider === 'two' ? {height:1080, source:'probe'} : null};
  const h = setup(t, {facts}), played = [];
  h.window.HomelabOnlineResume = {select: row => { played.push(row.provider); return true; }};
  h.parser[0].done({Results: [sampleTorrent()]});
  await h.finish('/lite/events', twoProviders.slice(0,2));
  h.pages.set('a', episodePage('Studio A', {maxquality:'2160p'}));
  h.pages.set('b', episodePage(same ? 'Studio A' : 'Studio B', {maxquality:'1080p'}));
  await h.finish('/lite/one','a'); await h.finish('/lite/two','b');
  const hero = primary(h);
  assert.equal(voice(hero), 'Studio A');
  assert.equal(hero.find('.homelab-common-action').text(), 'Смотреть');
  hero.find('.homelab-common-meta').events.click[0]({stopPropagation() {}});
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_pick');
  assert.deepEqual(played, []);
  h.L.Controller.controllers.homelab_common_pick.left();
  chooseSuggested(h, hero);
  assert.deepEqual(played, [same ? 'two' : 'one']);
});

test('each torrent voice spans resolutions, the release view lists every torrent exactly once', async t => {
  const h = setup(t);
  const releases = [
    {Title: 'Series S01 1080p', Link: 'magnet:a', Seeders: 10, info: {voices: ['LostFilm', 'Lost Film', 'AlexFilm']}},
    {Title: 'Series S01 720p', Link: 'magnet:b', Seeders: 40, info: {voices: ['LostFilm']}},
  ];
  h.parser[0].done({Results: releases});
  await h.finish('/lite/events', twoProviders.slice(0, 1));
  h.pages.set('one', episodePage('Studio A'));
  await h.finish('/lite/one', 'one');
  const root = h.component.render()[0], fold = root.querySelectorAll('.homelab-common-section')[0];
  assert.equal(fold.find('.homelab-common-count').text(), '2 раздачи');
  h.fire(fold, 'hover:enter');
  assert.deepEqual(h.rows().map(voice), ['Studio A', 'LostFilm', 'AlexFilm']);
  openSources(h, h.rows()[1]);
  assert.deepEqual(Array.from(h.select().items, entry => entry.title), releases.map(release => release.Title));
  h.select().onBack();
  const [voices, releasesTab] = root.querySelectorAll('.homelab-common-tab');
  assert.ok(root.querySelectorAll('.homelab-common-list')[0].contains(voices));
  assert.equal(voices.attr('aria-pressed'), 'true');
  h.L.Controller.collectionFocus(fold, h.component.render());
  const nav = h.L.Controller.controllers.content;
  nav.down(); assert.equal(h.focused(), voices);
  nav.right(); assert.equal(h.focused(), releasesTab);
  h.fire(releasesTab, 'hover:enter');
  assert.equal(h.focused(), releasesTab);
  assert.equal(releasesTab.attr('aria-pressed'), 'true');
  h.fire(releasesTab, 'hover:enter');
  assert.deepEqual(h.rows().map(voice), ['Studio A', ...releases.map(release => release.Title)]);
  nav.down(); assert.equal(h.focused(), h.rows()[1]);
  nav.up(); assert.equal(h.focused(), releasesTab);
  nav.left(); assert.equal(h.focused(), voices);
  h.fire(voices, 'hover:enter');
  assert.deepEqual(h.rows().map(voice), ['Studio A', 'LostFilm', 'AlexFilm']);
  assert.equal(h.parser.length, 1);
});

test('the chosen online source exposes a TS warning on the card and in source details', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 1));
  h.pages.set('one', episodePage('LostFilm (Звук TS)'));
  await h.finish('/lite/one', 'one');
  assert.equal(h.rows()[0].find('.homelab-common-badge').text(), 'Звук TS');
  h.fire(h.rows()[0], 'hover:long');
  assert.match(h.select().items[0].subtitle, /Звук TS/);
});

test('torrent-only lists check audio only on request and show progress', async t => {
  const h = setup(t), jobs = () => h.requests.filter(job => job.url.pathname === '/homelab-media/voices');
  h.parser[0].done({Results: [{Title: 'Series S01 720p', MagnetUri: 'magnet:?xt=urn:btih:' + 'b'.repeat(40), Seeders: 20}]});
  await h.finish('/lite/events', []);
  const check = h.component.render()[0].querySelectorAll('.homelab-common-check-releases')[0];
  assert.ok(check.offsetParent);
  assert.equal(jobs().length, 0);
  h.fire(check, 'hover:enter'); h.tick(700); await flush();
  assert.equal(jobs().length, 1);
  assert.match(h.status(), /Проверяю раздачи · 0 из 1/);
  await h.finish('/homelab-media/voices', {file_id: 1, voices: ['LostFilm'], languages: ['rus']});
  assert.deepEqual(h.rows().map(voice), ['LostFilm']);
  assert.doesNotMatch(h.status(), /Проверяю раздачи/);
});

test('turning off batch checks before expanding torrents keeps manual checks available', async t => {
  const h = setup(t);
  h.parser[0].done({Results: [{Title: 'Series S01 720p', MagnetUri: 'magnet:?xt=urn:btih:' + 'c'.repeat(40), Seeders: 20}]});
  await h.finish('/lite/events', twoProviders.slice(0, 1));
  h.pages.set('one', episodePage('Studio A'));
  await h.finish('/lite/one', 'one');
  h.fire(parametersButton(h), 'hover:enter');
  const label = 'Проверять раздачи';
  assert.match(h.settingRow(label).find('.homelab-common-setting-note').text(), /максимум к трём/);
  h.fire(h.settingRow(label), 'hover:enter');
  assert.equal(h.setting(label), 'Нет');
  h.L.Controller.controllers.homelab_common_settings.back();
  const fold = h.component.render()[0].querySelectorAll('.homelab-common-section')[0];
  h.fire(fold, 'hover:enter'); h.tick(1000); await flush();
  assert.ok(!h.requests.some(r => r.url.pathname === '/homelab-media/voices'));
  h.fire(h.rows()[1], 'hover:long');
  assert.ok(h.select().items.some(item => item.title === 'Определить озвучки'));
});

test('returning to the list and changing episode never re-arm a batch audio check', async t => {
  const h = setup(t, {movie: {seasons: [{season_number: 1, episode_count: 2}]}}), c = h.L.Controller.controllers;
  const jobs = () => h.requests.filter(job => job.url.pathname === '/homelab-media/voices');
  for (const episode of [1, 2]) {
    const Results = ['a', 'b'].map(id => ({Title: 'Series S01 720p', MagnetUri: 'magnet:?xt=urn:btih:' + id.repeat(40), Seeders: 20}));
    h.parser[episode - 1].done({Results});
    await h.finish('/lite/events', twoProviders.slice(0, 1));
    h.pages.set('one', episodePage('Studio A', {episode}));
    await h.finish('/lite/one', 'one');
    const fold = h.component.render()[0].querySelectorAll('.homelab-common-section')[0];
    assert.equal(fold.attr('aria-expanded'), 'false');
    assert.equal(jobs().length, episode - 1);
    h.fire(fold, 'hover:enter'); h.tick(700); await flush();
    assert.equal(jobs().length, episode);
    if (episode === 1) {
      h.component.pause(); h.component.start(); h.tick(1500); await flush();
      assert.equal(jobs().length, 1);
      assert.doesNotMatch(h.status(), /Проверяю раздачи/);
      h.fire(parametersButton(h), 'hover:enter'); h.toSetting('Серия');
      c.homelab_common_settings.right(); c.homelab_common_settings.back();
    }
  }
  h.component.destroy();
});

for (const reversed of [false, true]) test('subtitle and sound qualifiers belong to one voice, reversed=' + reversed, async t => {
  const h = setup(t), voices = ['LostFilm', 'HDRezka', 'HDRezka [Rus Sub] (Звук TS)'];
  h.parser[0].done({Results: [{Title: 'Series S01 1080p', Link: 'magnet:a', Seeders: 10, info: {voices: reversed ? voices.reverse() : voices}}]});
  await h.finish('/lite/events', []);
  const names = ['LostFilm', 'HDRezka', 'HDRezka · Субтитры RU'];
  assert.deepEqual(h.rows().map(voice).sort(), names.slice().sort());
  const tagged = h.rows().find(row => voice(row) === names[2]);
  assert.equal(tagged.querySelectorAll('.is-subs')[0].text(), 'RU');
  assert.equal(tagged.querySelectorAll('.is-warn')[0].text(), 'Звук TS');
  for (const row of h.rows().filter(row => row !== tagged)) {
    assert.equal(row.querySelectorAll('.is-subs').length, 0);
    assert.equal(row.querySelectorAll('.is-warn').length, 0);
  }
  h.fire(parametersButton(h), 'hover:enter'); h.toSetting('Субтитры');
  h.L.Controller.controllers.homelab_common_settings.right();
  assert.deepEqual(h.rows().map(voice), [names[2]]);
});

test('release-wide subtitles apply to every voice but TS affects only the marked track in release ranking', async t => {
  const h = setup(t);
  const ffprobe = [{codec_type: 'subtitle', tags: {language: 'rus'}}];
  h.parser[0].done({Results: [
    {Title: 'Series S01 1080p A', Link: 'magnet:a', Seeders: 10, info: {voices: ['LostFilm', 'HDRezka (Звук TS)']}, ffprobe},
    {Title: 'Series S01 1080p B', Link: 'magnet:b', Seeders: 6, info: {voices: ['LostFilm (Звук TS)', 'HDRezka']}, ffprobe},
  ]});
  await h.finish('/lite/events', []);
  assert.equal(h.rows().length, 2);
  for (const row of h.rows()) {
    assert.equal(row.querySelectorAll('.is-subs')[0].text(), 'RU');
    assert.equal(row.querySelectorAll('.is-warn').length, 0);
    h.fire(row, 'hover:long');
    const menu = h.select();
    assert.equal(menu.items[0].open.release.Link, voice(row) === 'LostFilm' ? 'magnet:a' : 'magnet:b');
    assert.doesNotMatch(menu.items[0].subtitle, /Звук TS/);
    assert.match(menu.items[1].subtitle, /Звук TS/);
    menu.onBack();
  }
});

for (const quality of ['720p', '1080p']) test('a stale TV choice cannot fall back to a different file at ' + quality, async t => {
  const h = setup(t);
  async function load(index, urls) {
    h.parser[index].done({Results: []});
    h.pages.set('files', {'.videos__item': urls.map(url => ({method:'play', episode:1, season:1, translate:'LostFilm', url, maxquality:url === '/first' ? '1080p' : quality}))});
    await h.finish('/lite/events', twoProviders.slice(0,1)); await h.finish('/lite/one','files');
  }
  await load(0, ['/first', '/second']);
  h.component.destroy(); h.tick(120000); h.openScreen();
  h.fire(h.focused(), 'hover:long');
  const menu = h.select(), first = menu.items.find(item => item.open.match.url === '/first');
  assert.equal(!!first.open.match.requireUrl, quality === '1080p');
  await load(1, ['/second']);
  let picked = false;
  h.window.HomelabOnlineResume = {select: () => { picked = true; return true; }};
  menu.onSelect(first);
  assert.equal(picked, false);
  assert.ok(h.notices.some(text => /Список изменился/.test(text)));
});

test('the watched voice is re-read on every draw', async t => {
  let watching = {card: 'tv_42', kind: 'online', online: {provider: 'three', voice: 'Studio B'}};
  const h = await grouped(t, {watching: {}});
  h.window.homelabContinue = {list: () => [watching]}; h.tick(1100);
  h.component.start(); h.tick(1100);
  const studioB = h.rows().find(row => voice(row) === 'Studio B');
  assert.ok(isMine(studioB), 'rows keep their places once focused, the mark moves');
});

test('a watched voice from another title changes nothing', async t => {
  const h = await grouped(t, {watching: {card: 'tv_7', kind: 'online', online: {provider: 'three', voice: 'Studio B'}}});
  assert.equal(voice(h.rows()[0]), 'Studio A');
  assert.ok(!isMine(h.rows()[0]));
});

test('OK on the recommended voice plays its best source; Right lets the user choose a different one', async t => {
  const h = await grouped(t), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  assert.deepEqual(h.rows().map(voice), ['Studio A', 'Studio B']);
  const [top] = h.rows();
  assert.ok(top.classes.has('is-hero') || [...top.classes].some(name => /is-hero/.test(name)), 'the top card is the recommendation');
  assert.equal(top.find('.homelab-common-action').text(), 'Смотреть');
  assert.match(top.find('.homelab-common-details').text(), /^Two · ещё 1 источник$/);
  assert.equal(top.find('.homelab-common-q').text(), '1080p');
  assert.match(h.status(), /Найдено: 2 озвучки · до 1080p/);
  h.fire(top, 'hover:enter'); assert.deepEqual(picked, ['two']);
  openSources(h, top);
  h.L.Controller.controllers.homelab_common_pick.down(); h.fire(h.focused(), 'hover:enter');
  assert.deepEqual(picked, ['two', 'one']);
});

for (const scenario of ['inside the window', 'after the window', 'after a key press', 'same quality']) test('a sharper voice may replace a ready main button only in its first two seconds: ' + scenario, async t => {
  const h = setup(t), inside = scenario === 'inside the window';
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders);
  h.pages.set('one', episodePage('Studio A', {method: 'play', quality: {'720p': '/media'}}));
  h.pages.set('two', episodePage('Studio B', {method: 'play', quality: {[scenario === 'same quality' ? '720p' : '1080p']: '/media'}}));
  await h.finish('/lite/one', 'one');
  assert.equal(h.focused(), h.rows()[0], 'focus sits on the only card');
  if (scenario === 'after the window') h.tick(2000);
  if (scenario === 'after a key press') h.L.Controller.controllers.content.up();
  await h.finish('/lite/two', 'two');
  assert.equal(voice(h.rows()[0]), inside ? 'Studio B' : 'Studio A');
  if (scenario !== 'after a key press') assert.equal(h.focused(), h.rows()[0]);
  h.tick(2000);
  h.pages.set('three', episodePage('Studio C', {method: 'play', quality: {'2160p': '/media'}}));
  await h.finish('/lite/three', 'three');
  assert.equal(voice(h.rows()[0]), inside ? 'Studio B' : 'Studio A', 'later results never move the button');
});

test('after a key press late results never move the focus', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders);
  h.pages.set('one', episodePage('Studio A', {method: 'play', quality: {'1080p': '/media'}})); h.pages.set('two', episodePage('Studio B', {method: 'play', quality: {'720p': '/media'}}));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two');
  h.L.Controller.controllers.content.down(); const second = h.focused(); assert.equal(voice(second), 'Studio B');
  h.pages.set('three', episodePage('Studio C', {method: 'play', quality: {'2160p': '/media'}}));
  await h.finish('/lite/three', 'three');
  assert.equal(h.focused(), second);
  assert.equal(voice(h.rows().at(-1)), 'Studio C', 'late results append below');
});

test('a long press lists every source of a voice; there is no favourite voice', async t => {
  const h = await grouped(t), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  h.fire(h.focused(), 'hover:long');
  const menu = h.select(); assert.match(menu.title, /2 источника · Studio A/);
  assert.deepEqual(JSON.parse(JSON.stringify(menu.items.map(item => item.title))), ['Two · лучший', 'One']);
  assert.match(menu.items[0].subtitle, /1080p · заявлено/); assert.equal(menu.items[1].subtitle, 'Качество уточняется');
  menu.onSelect(menu.items[1]); assert.deepEqual(picked, ['one'], 'an alternative source can be chosen explicitly');
  assert.ok(!h.elements.some(node => node.classes.has('homelab-common-favorite')));
});

test('Right on a card with several sources chooses one in the detail panel; OK on a provider starts it', async t => {
  const h = await grouped(t), c = h.L.Controller.controllers, picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  const card = h.focused(), panel = h.component.render()[0].querySelectorAll('.homelab-common-detail')[0];
  assert.ok(panel.classes.has('hide'));
  assert.deepEqual(h.component.render().find('.homelab-common-hint').children.map(n => n.text()), ['ОК', 'Смотреть', '→', 'Источники', '↑↓', 'Выбор']);
  c.content.right();
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_pick');
  assert.ok(panel.classes.has('is-picking'));
  const lines = panel.querySelectorAll('.homelab-common-source');
  assert.equal(lines.length, 2); assert.equal(h.focused(), lines[0], 'focus starts on the best source');
  c.homelab_common_pick.down(); assert.equal(h.focused(), lines[1]);
  c.homelab_common_pick.down(); assert.equal(h.focused(), lines[1], 'stops at the last source');
  c.homelab_common_pick.left();
  assert.equal(h.L.Controller.enabled().name, 'content'); assert.equal(h.focused(), card, 'Left returns to the card');
  assert.ok(!panel.classes.has('is-picking'));
  c.content.right(); c.homelab_common_pick.down(); h.fire(h.focused(), 'hover:enter');
  assert.deepEqual(picked, ['one'], 'OK in the panel plays that source');
  assert.equal(h.L.Controller.enabled().name, 'content');
});

test('results that arrive while a source is being chosen leave the keys and focus in the panel', async t => {
  const h = setup(t), c = h.L.Controller.controllers;
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders);
  h.pages.set('one', episodePage('Studio A')); h.pages.set('two', episodePage('Studio A', {method: 'play', quality: {'1080p': '/media'}})); h.pages.set('three', episodePage('Studio B', {method: 'play', quality: {'720p': '/media'}}));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two'); h.tick(150);
  c.content.right(); const line = h.focused();
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_pick'); assert.ok(line.classes.has('homelab-common-source'));
  await h.finish('/lite/three', 'three'); h.tick(150);
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_pick'); assert.equal(h.focused(), line);
  c.homelab_common_pick.back(); assert.equal(h.L.Controller.enabled().name, 'content');
  assert.ok(!h.component.render()[0].querySelectorAll('.homelab-common-source').some(node => node.classes.has('selector')), 'panel lines stop being focusable');
});

test('a late better source appears in the open drawer without changing the OK target', async t => {
  const h = setup(t), c = h.L.Controller.controllers, picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders);
  h.pages.set('one', episodePage('Studio A'));
  h.pages.set('two', episodePage('Studio A', {method: 'play', quality: {'1080p': '/media'}}));
  await h.finish('/lite/one', 'one'); c.content.right();
  const lines = () => h.detail().querySelectorAll('.homelab-common-source');
  assert.equal(lines().length, 1);
  await h.finish('/lite/two', 'two');
  assert.deepEqual(h.detail().querySelectorAll('.homelab-common-source-name').map(node => node.text()), ['Two', 'One']);
  assert.equal(h.focused(), lines()[1]);
  c.homelab_common_pick.up(); assert.equal(h.focused(), lines()[0]);
  c.homelab_common_pick.down(); h.fire(h.focused(), 'hover:enter');
  assert.deepEqual(picked, ['one']);
});

test('where the detail panel is hidden, Right opens the sources as Lampa menu', async t => {
  const h = await grouped(t);
  Object.defineProperty(h.detail(), 'offsetParent', {get: () => null});
  h.L.Controller.controllers.content.right();
  assert.match(h.select().title, /2 источника · Studio A/);
  assert.notEqual(h.L.Controller.enabled().name, 'homelab_common_settings');
});

test('sources of one card are told apart by what their own voice name adds', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders);
  h.pages.set('one', episodePage('Дублированный HDrezka', {method: 'play', quality: {'1080p': '/media'}}));
  h.pages.set('two', episodePage('Дубляж HDRezka', {method: 'play', quality: {'1080p': '/media'}}));
  h.pages.set('three', episodePage('Профессиональный многоголосый HDRezka', {method: 'play', quality: {'1080p': '/media'}}));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two'); await h.finish('/lite/three', 'three'); h.tick(150);
  assert.deepEqual(h.rows().map(voice).sort(), ['HDRezka', 'HDRezka · Многоголосый']);
  h.fire(h.focused(), 'hover:long');
  const titles = JSON.parse(JSON.stringify(h.select().items.map(item => item.title.replace(' · лучший', '')))).sort();
  assert.deepEqual(titles, ['One · Дублированный', 'Two · Дубляж']);
});

test('the view setting switches between voice cards and every source', async t => {
  const h = await grouped(t), c = h.L.Controller.controllers;
  h.fire(parametersButton(h), 'hover:enter'); h.toSetting('Показывать'); c.homelab_common_settings.right();
  assert.deepEqual(h.rows().map(voice), ['Studio A', 'Studio B', 'Studio A']);
  assert.equal(h.setting('Показывать'), 'Все источники'); assert.match(h.summary(), /все источники/);
});

test('«Обновить поиск» searches the episode picked in the panel; Left never closes from the episode row', t => {
  const h = setup(t, {movie: {seasons: [{season_number: 1, episode_count: 3}]}}), c = h.L.Controller.controllers;
  c.content.right(); h.toSetting('Серия'); c.homelab_common_settings.left();
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_settings', 'a held Left stops at the first episode');
  c.homelab_common_settings.right(); const searches = h.parser.length;
  h.fire(h.settingRow('Обновить поиск'), 'hover:enter');
  assert.match(h.episodeChip().children[0].text(), /^S1 E2/); assert.equal(h.parser.length, searches + 1, 'one search, for the new episode');
  assert.equal(h.L.Controller.enabled().name, 'content');
});

test('after an episode change focus follows the new recommendation, not the header', async t => {
  const h = setup(t, {movie: {seasons: [{season_number: 1, episode_count: 3}]}}), c = h.L.Controller.controllers;
  c.content.right(); h.toSetting('Серия'); c.homelab_common_settings.right(); c.homelab_common_settings.back();
  h.parser.at(-1).done({Results: [{Title: 'Series S01 720p', Link: 'magnet:fixture', Tracker: 'T'}]}); h.tick(150);
  assert.equal(h.focused(), h.rows()[0]);
});

test('the subtitles filter hides sources without subtitles; Left at the first value closes the panel', async t => {
  const h = await grouped(t), c = h.L.Controller.controllers;
  h.fire(parametersButton(h), 'hover:enter'); h.toSetting('Субтитры'); c.homelab_common_settings.right();
  assert.equal(h.rows().length, 0); assert.match(h.summary(), /Субтитры/);
  assert.match(h.component.render()[0].querySelectorAll('.homelab-common-empty-hint')[0].text(), /субтитр/);
  c.homelab_common_settings.left(); assert.equal(h.rows().length, 2);
  c.homelab_common_settings.left(); assert.equal(h.L.Controller.enabled().name, 'content');
  assert.equal(h.focused(), h.rows()[0], 'focus returns to the list, not the header');
});

test('the drawer opens on demand, even for one source, and Back restores the row', async t => {
  const h = await grouped(t), detail = h.detail();
  const c = h.L.Controller.controllers;
  assert.ok(detail.classes.has('hide'));
  c.content.right();
  assert.ok(!detail.classes.has('hide'));
  assert.deepEqual(detail.querySelectorAll('.homelab-common-source-name').map(node => node.text()), ['Two', 'One']);
  assert.ok(detail.querySelectorAll('.homelab-common-source')[0].classes.has('is-best'));
  assert.match(detail.querySelectorAll('.homelab-common-verdict')[0].text(), /не проверено/);
  c.homelab_common_pick.back();
  assert.ok(detail.classes.has('hide'));
  c.content.down();
  const single = h.focused();
  c.content.right();
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_pick');
  assert.equal(detail.querySelectorAll('.homelab-common-source').length, 1);
  assert.equal(detail.querySelectorAll('.homelab-common-detail-voice')[0].text(), 'Studio B');
  c.homelab_common_pick.left();
  assert.equal(h.focused(), single);
  assert.ok(detail.classes.has('hide'));
});

function description(h, id = h.movie.id) {
  const button = h.window.$('<div class="button--play"></div>');
  const render = h.window.$('<div></div>').append(button);
  const full = {component: 'full', activity: {render: () => render}};
  h.L.Activity.push(full);
  h.emit('full', {type: 'complite', data: {movie: {...h.movie, id}}, object: full});
  return button;
}

test('ten descriptions including automatic Watch focus do no search, then one selection starts JacRed', async t => {
  const h = setup(t, {deferred: true});
  for (let id = 33; id <= 42; id++) {
    h.fire(description(h, id), 'hover:focus'); h.tick(2000); await flush();
  }
  const browse = [h.parser.length, h.requests.length];
  const at = Date.now(); h.openScreen(); await flush();
  h.requests.at(-1).finish(twoProviders.slice(0, 1)); await flush();
  h.pages.set('a', episodePage('Studio A'));
  h.tick(100); h.requests.at(-1).finish('a'); await flush(); h.tick(150);
  t.diagnostic(JSON.stringify({browseParserAndFetch: browse, simulatedFirstResultMs: Date.now() - at, rows: h.rows().length}));
  assert.deepEqual(browse, [0, 0]);
  assert.equal(h.rows().length, 1); assert.equal(h.parser.length, 1);
});

for (const input of ['hover:hover', 'hover:touch', 'remote']) test(input + ' on Watch only prepares limited online pages, adopted on entry', async t => {
  const h = setup(t, {deferred: true}), button = description(h);
  if (input === 'remote') h.L.Keypad.listener.send('keydown', {code: 39, enabled: true});
  h.fire(button, input === 'remote' ? 'hover:focus' : input); h.tick(1500); await flush();
  await h.finish('/lite/events', twoProviders);
  h.pages.set('a', episodePage('Studio A')); await h.finish('/lite/one', 'a');
  assert.equal(h.parser.length, 0); assert.equal(h.requests.length, 3);
  const at = Date.now(); h.openScreen(); await flush();
  assert.equal(h.parser.length, 1); assert.equal(h.rows().length, 1);
  assert.equal(h.requests.filter(job => job.url.pathname === '/lite/events').length, 1);
  assert.ok(h.requests.some(job => job.url.pathname === '/lite/three'));
  t.diagnostic('simulated first result after intentional preparation ' + (Date.now() - at) + ' ms');
});

for (const action of ['trailer', 'leave']) test(action + ' cancels online preparation without touching JacRed', async t => {
  const h = setup(t, {deferred: true});
  h.fire(description(h), 'hover:hover'); h.tick(1500); await flush();
  const events = h.requests.find(entry => entry.url.pathname === '/lite/events'); assert.ok(events);
  if (action === 'trailer') h.L.Player.listener.send('start', {});
  else h.emit('activity', {type: 'init', component: 'torrents', object: {component: 'torrents'}});
  assert.equal(events.options.signal.aborted, true);
  h.openScreen(); assert.equal(h.parser.length, 1);
});

test('recovery lists the kept voice by source and folds other voices below', async t => {
  const h = setup(t, {recovery: {voice: 'Studio A'}});
  await h.finish('/lite/events', twoProviders.slice(0, 3));
  h.pages.set('one', episodePage('Studio A')); h.pages.set('two', episodePage('Studio A')); h.pages.set('three', episodePage('Studio B'));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two'); await h.finish('/lite/three', 'three'); h.tick(150);
  const names = h.rows().map(row => row.find('.homelab-common-voice').text());
  assert.equal(names.length, 2, 'one row per source of the kept voice; Studio B waits in the fold');
  assert.ok(names.every(name => name !== 'Studio A'), 'rows are named by their source, the voice is said once above');
  assert.match(h.rows()[0].find('.homelab-common-details').text(), /Studio A/);
  assert.doesNotMatch(h.summary(), /все источники/);
  const fold = h.component.render()[0].querySelectorAll('.homelab-common-section')[0];
  assert.match(fold.text(), /Другие озвучки · 1/);
  h.fire(fold, 'hover:enter');
  assert.equal(h.rows().length, 3);
  const picked = []; h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  chooseSuggested(h, h.rows().find(row => row.find('.homelab-common-voice').text() === 'Studio B'));
  assert.deepEqual(picked, ['three'], 'a voice from the fold plays');
});

test('the focused summary paints over the generic selector focus', () => {
  const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'plugins', 'common-sources.js'), 'utf8');
  assert.match(css, /\.homelab-common \.homelab-common-summary\.selector\.focus\{outline:0;background:#fff;color:#000[;}]/);
});

test('a finished empty search explains itself instead of a blank list', async t => {
  const h = setup(t, {quality: 2160});
  h.parser[0].done({Results: [{Title: 'Series S01 720p', Link: 'magnet:fixture', Tracker: 'T'}]});
  await h.finish('/lite/events', []); h.tick(150);
  assert.equal(h.rows().length, 0);
  const empty = h.component.render()[0].querySelectorAll('.homelab-common-empty-hint')[0];
  assert.match(empty.text(), /4K/); assert.match(h.status(), /Ничего не найдено/);
});

test('torrent cards carry seeds, size and codec as badges', async t => {
  const h = setup(t);
  h.parser[0].done({Results: [{Title: 'Series S01 2160p HEVC', Link: 'magnet:fixture', Tracker: 'Tracker', Seeders: 21, Size: 3221225472}]}); h.tick(150);
  const badges = h.rows()[0].find('.homelab-common-badges').children.map(node => node.text());
  assert.deepEqual(badges, ['21 сид', '3,0 ГБ', 'HEVC']);
  assert.equal(h.rows()[0].find('.homelab-common-q').text(), '4K');
});

test('voice cards probe only their leader; alternates are asked when their source list opens', async t => {
  const h = setup(t), probes = () => h.requests.filter(r => ['/media', '/lite/x/video'].includes(r.url.pathname)).length;
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.pages.set('two', episodePage('Studio A', {method: 'play', quality: {'1080p': '/media'}})); h.pages.set('one', episodePage('Studio A'));
  await h.finish('/lite/two', 'two'); h.tick(150); await h.finish('/lite/one', 'one'); h.tick(3000); await flush();
  assert.equal(probes(), 1, 'the leader\'s claimed quality is checked; its unknown alternate waits');
  h.fire(h.focused(), 'hover:long'); h.tick(1000); await flush();
  assert.equal(probes(), 2, 'opening the source list probes the alternate');
});

test('torrents fold into one row under online voices and expand on Enter', async t => {
  const h = setup(t);
  h.parser[0].done({Results: [{Title: 'Series S01 1080p', Link: 'magnet:a', Tracker: 'T', Seeders: 20, info: {voices: ['Torrent Voice']}}]});
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}]);
  h.pages.set('a', episodePage('Studio A')); await h.finish('/lite/one', 'a'); h.tick(150);
  const section = () => h.component.render()[0].querySelectorAll('.homelab-common-section')[0];
  assert.deepEqual(h.rows().map(voice), ['Studio A']);
  assert.equal(section().find('.homelab-common-count').text(), '1 раздача');
  assert.equal(section().attr('aria-expanded'), 'false');
  const tabs = () => h.component.render()[0].querySelectorAll('.homelab-common-tab');
  assert.equal(tabs().length, 0);
  h.fire(section(), 'hover:enter');
  assert.equal(tabs().length, 2);
  assert.deepEqual(h.rows().map(voice), ['Studio A', 'Torrent Voice']);
  assert.equal(section().attr('aria-expanded'), 'true');
  h.fire(section(), 'hover:enter');
  assert.deepEqual(h.rows().map(voice), ['Studio A']);
  assert.equal(section().attr('aria-expanded'), 'false');
  assert.equal(tabs().length, 0);
  h.fire(section(), 'hover:enter');
  h.fire(tabs()[1], 'hover:enter');
  assert.equal(voice(h.rows()[1]), 'Series S01 1080p');
});

for (const count of [17, 18, 21]) test('torrent controls and the first release stay reachable after ' + count + ' voices', async t => {
  const h = setup(t);
  const sources = Array.from({length: count}, (_, i) => ({balanser: 'p' + i, name: 'Source ' + i, show: true, url: '/lite/p' + i}));
  h.parser[0].done({Results: [{Title: 'Series S01 1080p', Link: 'magnet:a', Seeders: 20, info: {voices: ['Torrent Voice']}}]});
  const root = h.component.render()[0];
  h.tick(150);
  const tab = root.querySelectorAll('.homelab-common-tab')[0];
  if (count === 21) {
    h.L.Controller.collectionFocus(tab, h.component.render());
    h.fire(tab, 'hover:enter');
  }
  await h.finish('/lite/events', sources);
  for (const source of sources) {
    h.pages.set(source.balanser, episodePage('Studio ' + source.balanser));
    await h.finish(source.url, source.balanser);
  }
  if (count === 21) {
    assert.equal(h.focused(), tab);
    assert.ok(root.contains(tab));
    assert.equal(voice(h.rows().at(-1)), 'Torrent Voice');
    return;
  }
  const fold = root.querySelectorAll('.homelab-common-section')[0];
  assert.equal(h.rows().length, count);
  h.L.Controller.collectionFocus(fold, h.component.render());
  h.fire(fold, 'hover:enter');
  assert.equal(h.focused(), fold);
  assert.equal(root.querySelectorAll('.homelab-common-tab').length, 2);
  assert.equal(voice(h.rows().at(-1)), 'Torrent Voice');
});

test('the heading separates the recommended voice from alternatives', async t => {
  const h = setup(t);
  h.parser[0].done({Results: [{Title: 'Series S01 1080p', Link: 'magnet:a', Tracker: 'T', Seeders: 20, info: {voices: ['Torrent Voice']}}]});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.pages.set('a', episodePage('Studio A')); h.pages.set('b', episodePage('Studio B'));
  await h.finish('/lite/one', 'a'); await h.finish('/lite/two', 'b'); h.tick(150);
  const labels = h.component.render()[0].querySelectorAll('.homelab-common-label').map(node => node.text());
  assert.equal(labels[0], 'Другие озвучки');
});

test('provider-only results are expanded under other sources; Enter opens that source', async t => {
  const h = setup(t), pushes = [];
  const push = h.L.Activity.push; h.L.Activity.push = value => { pushes.push(value); push(value); };
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  await h.finish('/lite/one', {rch: true}); await h.finish('/lite/two', {rch: true}); h.tick(150);
  assert.deepEqual(h.rows().map(voice), ['One', 'Two']);
  assert.equal(h.component.render()[0].querySelectorAll('.homelab-common-label').length, 0);
  assert.equal(h.component.render().find('.homelab-common-unknown').text(), '▾ Другие источники (2)');
  h.fire(h.rows()[1], 'hover:enter');
  assert.equal(pushes.at(-1).lampac_custom_select, 'two');
});

test('unidentified streams and provider menus share a single fold below named voices', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders);
  h.pages.set('a', episodePage('Studio A'));
  h.pages.set('b', episodePage('Не требуется'));
  await h.finish('/lite/one', 'a'); await h.finish('/lite/two', 'b'); await h.finish('/lite/three', {rch: true});
  const folds = h.component.render()[0].querySelectorAll('.homelab-common-unknown');
  assert.equal(folds.length, 1);
  const fold = folds[0];
  assert.equal(fold.text(), '▸ Другие источники (2)');
  assert.deepEqual(h.rows().map(voice), ['Studio A']);
  h.L.Controller.controllers.content.down();
  assert.equal(h.focused() === fold, true);
  h.fire(fold, 'hover:enter');
  assert.deepEqual(h.rows().map(voice), ['Studio A', 'Two', 'Three']);
  assert.equal(h.rows()[2].find('.homelab-common-details').text(), 'Выбрать озвучку');
  h.fire(fold, 'hover:enter');
  assert.deepEqual(h.rows().map(voice), ['Studio A']);
  h.fire(fold, 'hover:enter');
  h.rows()[2].find('.homelab-common-disclosure').events.click[0]({stopPropagation() {}});
  assert.equal(h.L.Activity.active().lampac_custom_select, 'three');
});

for (const event of ['hover:hover', 'hover:focus']) test('a late named voice keeps a provider menu visible on ' + event, async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  await h.finish('/lite/one', {rch: true});
  const row = h.rows()[0];
  h.fire(row, event);
  h.pages.set('b', episodePage('Studio B'));
  await h.finish('/lite/two', 'b');
  assert.equal(h.rows()[0] === row, true);
  assert.equal(h.component.render().find('.homelab-common-unknown').text(), '▾ Другие источники (1)');
  h.fire(row, 'hover:enter');
  assert.equal(h.L.Activity.active().lampac_custom_select, 'one');
});

for (const existing of [1, 2]) test('opening other sources pins its position below ' + existing + ' named voices', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  const all = [...twoProviders, {balanser:'four', name:'Four', show:true, url:'/lite/four'}];
  await h.finish('/lite/events', all.slice(0, existing + 2));
  h.pages.set('a', episodePage('Studio A'));
  h.pages.set('b', episodePage('Studio B'));
  h.pages.set('c', episodePage('Studio C'));
  await h.finish('/lite/one', 'a');
  await h.finish('/lite/two', {rch:true});
  if (existing === 2) await h.finish('/lite/three', 'b');
  const fold = h.component.render().find('.homelab-common-unknown');
  h.fire(fold, 'hover:enter');
  const row = h.rows()[existing], scroll = h.scrollCalls();
  assert.equal(voice(row), 'Two');
  h.fire(row, 'hover:hover');
  await h.finish(existing === 2 ? '/lite/four' : '/lite/three', 'c');
  assert.equal(h.rows()[existing] === row, true);
  assert.equal(h.scrollCalls(), scroll);
  assert.equal(voice(h.rows().at(-1)), 'Studio C');
});

test('the waiting area keeps its height when hovering a provider before the first recommendation', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.requests.find(job => job.url.pathname === '/lite/one').finish({rch:true});
  await flush(); h.tick(150);
  assert.ok(finding(h));
  h.fire(h.rows()[0], 'hover:hover');
  h.pages.set('b', episodePage('Studio B'));
  await h.finish('/lite/two', 'b');
  assert.ok(finding(h));
  assert.equal(h.component.render().find('.homelab-common-wait').text(), 'Выберите источник');
});

test('an episode fallback keeps its prompt ahead of a late unidentified stream', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.pages.set('a', {'.videos__item': [{method:'call', season:1, episode:2, url:'/file'}]});
  await h.finish('/lite/one', 'a');
  const row = h.rows()[0];
  assert.equal(row.find('.homelab-common-details').text(), 'Уточнить серию в источнике');
  h.fire(row, 'hover:hover');
  h.pages.set('b', episodePage('Не требуется'));
  await h.finish('/lite/two', 'b');
  assert.deepEqual(h.rows().map(voice), ['One', 'Two']);
});

test('a long press on a per-source row is titled with that source', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  await h.finish('/lite/one', {rch: true}); await h.finish('/lite/two', {rch: true}); h.tick(150);
  h.fire(h.rows()[1], 'hover:long');
  const menu = h.select(); assert.equal(menu.title, 'Two');
  assert.deepEqual(JSON.parse(JSON.stringify(menu.items.map(item => item.title))), ['Two']);
});

test('with torrents only there is no section header: the first card is the recommended release', async t => {
  const h = setup(t);
  h.parser[0].done({Results: [{Title: 'Series S01 1080p', Link: 'magnet:a', Tracker: 'T', Seeders: 20, info: {voices: ['Torrent Voice']}}]}); h.tick(150);
  await h.finish('/lite/events', []);
  assert.equal(h.component.render()[0].querySelectorAll('.homelab-common-section').length, 0);
  assert.equal(h.focused(), h.rows()[0]); assert.equal(h.rows()[0].find('.homelab-common-action').text(), 'Открыть раздачу');
  const played = []; h.L.Torrent = {back() {}, start(row) { played.push(row.Link); }};
  openSources(h); assert.equal(h.select().items.length, 1); h.select().onBack(); assert.deepEqual(played, []);
  h.fire(h.focused(), 'hover:enter'); assert.deepEqual(played, ['magnet:a']);
});

test('a source that named 4K but was measured at 720p shows the measured quality and the claim', async t => {
  const facts = {load: () => Promise.resolve({version: 1, providers: {}, rows: {'one|1|studio a': {height: 720, claimed: 2160, source: 'probe'}}}),
    fact: (data, provider, season, voice) => data.rows[[provider, season, voice.toLowerCase()].join('|')] || null, doubtful: () => false, report() {}};
  const h = setup(t, {facts});
  h.parser[0].done({Results: []});
  h.pages.set('a', episodePage('Studio A', {maxquality: '2160p'}));
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}]); await h.finish('/lite/one', 'a'); h.tick(150);
  const row = h.rows()[0];
  assert.equal(row.find('.homelab-common-q').text(), '720p');
  assert.match(row.find('.homelab-common-q-note').children.map(node => node.text()).join(''), /проверено · заявлено 4K/);
});

test('the hero resumes the saved source and says which episode it resumes; the list goes on below it', async t => {
  const h = await grouped(t, {watching: {card: 'tv_42', kind: 'online', online: {provider: 'three', voice: 'Studio B'}, season: 1, episode: 1, position: 700, duration: 1400}});
  const hero = h.component.render()[0].querySelectorAll('.homelab-common-herobox')[0].children[0];
  assert.equal(hero, h.rows()[0]); assert.equal(voice(hero), 'Studio B'); assert.equal(h.focused(), hero);
  assert.ok(isMine(hero));
  assert.equal(hero.find('.homelab-common-action').text(), 'Продолжить');
  assert.equal(h.component.render().find('.homelab-common-part').text(), 'S1 E1');
  assert.equal(hero.find('.homelab-common-time').text(), h.L.Utils.secondsToTime(700).replace(/^00:/, '') + ' · Осталось 12 мин');
  const played = [];
  h.window.HomelabOnlineResume = {select(row, movie, selection, quality, point) { played.push([row.provider, point?.position, point?.duration]); return true; }};
  h.fire(hero, 'hover:enter'); chooseSuggested(h, h.rows()[1]);
  assert.deepEqual(played, [['three', 700, 1400], ['two', undefined, undefined]]);
  assert.equal(hero.find('.homelab-common-progress-fill').attrs['style:width'], '50%');
  assert.ok(!h.component.render()[0].querySelectorAll('.homelab-common-list')[0].contains(hero), 'the hero is not repeated in the list');
  assert.equal(voice(h.rows()[1]), 'Studio A');
});

test('the toolbar shows active filters and the panel switches kind and quality', async t => {
  const h = await grouped(t), c = h.L.Controller.controllers.homelab_common_settings;
  h.fire(parametersButton(h), 'hover:enter');
  h.toSetting('Что искать'); c.right(); assert.match(h.summary(), /Онлайн/);
  c.right(); assert.equal(h.rows().length, 0); assert.match(h.summary(), /Торренты/);
  c.left(); c.left(); assert.equal(h.rows().length, 2);
  h.toSetting('Качество'); c.right();
  assert.match(h.summary(), /4K/); assert.equal(h.rows().filter(row => row.find('.homelab-common-q').text() === '1080p').length, 0);
});

test('the recommendation for another episode does not seek to the previous episode position', async t => {
  const h = await grouped(t, {season: 1, watching: {card: 'tv_42', kind: 'online', online: {provider: 'three', voice: 'Studio B'}, season: 2, episode: 1, position: 560, duration: 1400}});
  const hero = h.rows()[0];
  assert.equal(hero.find('.homelab-common-action').text(), 'Смотреть');
  assert.ok(hero.find('.homelab-common-progress').classes.has('hide'));
  let point;
  h.window.HomelabOnlineResume = {select(...args) { point = args[4]; return true; }};
  chooseSuggested(h, hero); assert.equal(point, null);
});

test('clicking the information next to Play opens the drawer without starting playback', async t => {
  const h = await grouped(t), hero = h.rows()[0];
  h.window.HomelabOnlineResume = {select() { assert.fail('unexpected playback'); }};
  let stopped = false;
  hero.find('.homelab-common-meta').events.click[0]({stopPropagation() { stopped = true; }});
  assert.ok(stopped); assert.equal(h.L.Controller.enabled().name, 'homelab_common_pick');
  h.L.Controller.controllers.homelab_common_pick.left(); assert.equal(h.focused(), hero);
});

test('the whole season stays visible with the current episode, watched marks and progress', async t => {
  const h = setup(t, {movie: {seasons: [{season_number: 1, episode_count: 10}]}, watching: {card: 'tv_42', kind: 'online', online: {provider: 'one', voice: 'X'}, season: 1, episode: 3, position: 600, duration: 1200}});
  const eps = () => h.component.render()[0].querySelectorAll('.homelab-common-ep');
  assert.deepEqual(eps().map(node => node.text()), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  assert.ok(eps().every(node => !node.classes.has('is-watched')), 'an isolated resume point says nothing about earlier episodes');
  assert.ok(eps()[2].classes.has('is-current')); assert.equal(eps()[2].find('.homelab-common-ep-bar').attrs['style:width'], '50%');
  assert.equal(h.metadata.length, 0, 'known seasons are not asked');
  const searches = h.parser.length;
  h.fire(eps()[4], 'hover:enter');
  assert.match(h.episodeChip().children[0].text(), /^S1 E5/); assert.equal(h.parser.length, searches + 1, 'OK on an episode searches it');
  assert.equal(eps().length, 10);
  assert.equal(eps()[4].attrs['aria-current'], 'true');
  assert.equal(h.component.render()[0].querySelectorAll('.homelab-common-eps-total')[0].text(), 'S1 E5 из 10');
  assert.equal(h.component.render()[0].querySelectorAll('.homelab-common-eps-arrow').length, 0);
});

test('season progress refreshes in place on return and sync without changing the open page', t => {
  const h = setup(t, {deferred: true, movie: {seasons: [{season_number: 1, episode_count: 40}]}});
  let progress = {21: 100, 23: 20}, notify;
  h.window.homelabContinue = {list: () => [], episodeProgress(card, season) {
    assert.equal(card, 'tv_42'); assert.equal(season, 1); return progress;
  }, subscribe(fn) { notify = fn; return () => { notify = null; }; }};
  h.openScreen();
  const view = h.component.render()[0], tiles = () => view.querySelectorAll('.homelab-common-ep');
  h.fire(h.episodeChip(), 'hover:enter');
  h.fire(view.querySelectorAll('.homelab-common-eps-arrow')[0], 'hover:enter');
  const [first, skipped, partial] = tiles(), width = () => partial.find('.homelab-common-ep-bar').attrs['style:width'];
  assert.equal(first.text(), '21'); assert.ok(first.hasClass('is-watched')); assert.ok(!skipped.hasClass('is-watched'));
  assert.equal(width(), '20%');
  h.L.Controller.collectionFocus(partial, view);
  h.component.pause(); progress = {23: 55}; h.component.start();
  assert.equal(width(), '55%'); assert.ok(!first.hasClass('is-watched'));
  progress = {22: 90, 23: 8}; notify(); h.tick(200);
  assert.ok(skipped.hasClass('is-watched')); assert.equal(width(), '8%');
  assert.equal(h.focused(), partial); assert.equal(tiles()[0], first);
  progress = {23: 100}; notify(); h.tick(200);
  assert.ok(partial.hasClass('is-watched')); assert.equal(partial.querySelectorAll('.homelab-common-ep-bar').length, 0);
  assert.equal(h.parser.length, 1); h.component.destroy(); assert.equal(notify, null);
});

test('the legacy Continue fallback marks only the completed episode when advance crosses a season', t => {
  const h = setup(t, {movie: {seasons: [{season_number: 1, episode_count: 4}]}, season: 1, watching: {card: 'tv_42', season: 2, episode: 1, advance: {season: 1, episode: 4}}});
  const tiles = h.component.render()[0].querySelectorAll('.homelab-common-ep');
  assert.deepEqual(tiles.filter(node => node.hasClass('is-watched')).map(node => node.text()), ['4']);
});

test('without season metadata the strip asks it once and fills in the count', t => {
  const h = setup(t), eps = () => h.component.render()[0].querySelectorAll('.homelab-common-ep');
  assert.equal(h.metadata.length, 1); assert.equal(h.metadata[0].url, 'tv/42');
  assert.deepEqual(eps().map(node => node.text()), ['1']);
  const counter = () => h.component.render()[0].querySelectorAll('.homelab-common-eps-total')[0].text();
  assert.equal(counter(), 'S1 E1 · Количество серий уточняется');
  h.metadata[0].done({id: 42, seasons: [{season_number: 1, episode_count: 4}]});
  assert.deepEqual(eps().map(node => node.text()), ['1', '2', '3', '4']);
  assert.equal(counter(), 'S1 E1 из 4');
  h.L.Controller.controllers.content.right(); assert.equal(h.metadata.length, 1, 'the parameters do not ask again');
});

test('the unknown strip shows only the current episode and retries once, then on explicit refresh', t => {
  const h = setup(t, {watching: {card: 'tv_42', season: 2, episode: 7}});
  const root = h.component.render()[0], episodes = () => root.querySelectorAll('.homelab-common-ep').map(node => node.text());
  h.fire(h.episodeChip(), 'hover:enter');
  assert.deepEqual(episodes(), ['7']);
  assert.equal(root.querySelectorAll('.homelab-common-eps-arrow').length, 0);
  h.L.Controller.controllers.content.left();
  assert.equal(h.focused(), root.querySelectorAll('.homelab-common-season')[0]);
  h.tick(5000); h.tick(1600);
  assert.equal(h.metadata.length, 2);
  h.metadata[0].done({id:42, seasons:[{season_number:2, episode_count:10}]});
  h.metadata[1].done({id:43, seasons:[{season_number:2, episode_count:11}]});
  h.tick(10000);
  assert.equal(h.metadata.length, 2);
  assert.deepEqual(episodes(), ['7']);
  h.L.Controller.controllers.content.back();
  h.fire(parametersButton(h), 'hover:enter');
  h.fire(h.settingRow('Обновить поиск'), 'hover:enter');
  assert.equal(h.metadata.length, 3);
  h.metadata[2].done({id:42, seasons:[{season_number:2, episode_count:8}]});
  assert.equal(episodes().length, 8);
});

test('Back dismisses a pending season menu but still accepts its metadata', t => {
  const h = setup(t), root = h.component.render()[0];
  h.fire(h.episodeChip(), 'hover:enter');
  h.fire(root.querySelectorAll('.homelab-common-season')[0], 'hover:enter');
  assert.equal(h.metadata.length, 1);
  h.L.Controller.controllers.content.back();
  h.metadata[0].done({id:42, seasons:[{season_number:1, episode_count:3}]});
  assert.equal(h.select(), null);
  assert.equal(root.querySelectorAll('.homelab-common-ep').length, 3);
  assert.equal(h.focused(), h.episodeChip());
});

test('manual refresh bypasses cached counts and keeps the last good value on failure', t => {
  const h = setup(t);
  h.metadata[0].done({id:42, seasons:[{season_number:1, episode_count:6}]});
  h.component.destroy(); h.openScreen();
  function refresh() {
    h.fire(parametersButton(h), 'hover:enter');
    h.fire(h.settingRow('Обновить поиск'), 'hover:enter');
  }
  refresh(); h.metadata[1].fail();
  assert.equal(h.component.render()[0].querySelectorAll('.homelab-common-ep').length, 6);
  refresh(); h.metadata[2].done({id:42, seasons:[{season_number:1, episode_count:7}]});
  assert.equal(h.component.render()[0].querySelectorAll('.homelab-common-ep').length, 7);
});

test('successful season counts are reused briefly for this title only', t => {
  const h = setup(t);
  h.metadata[0].done({id:42, seasons:[{season_number:1, episode_count:6}]});
  h.component.destroy(); h.openScreen();
  assert.equal(h.metadata.length, 1);
  assert.equal(h.component.render()[0].querySelectorAll('.homelab-common-ep').length, 6);
  h.component.destroy(); h.movie.id = 43; h.openScreen();
  assert.equal(h.metadata[1].url, 'tv/43');
  h.metadata[1].fail(); h.component.destroy(); h.tick(2000);
  assert.equal(h.metadata.length, 2);
  h.movie.id = 42; h.tick(901000); h.openScreen();
  assert.equal(h.metadata.length, 3);
});

for (const count of [8, 30]) {
  test('late metadata restores focus after receiving ' + count + ' episodes', t => {
    const h = setup(t), root = h.component.render();
    h.fire(h.episodeChip(), 'hover:enter');
    h.L.Controller.collectionFocus(root[0].querySelectorAll('.homelab-common-ep')[0], root);
    h.metadata[0].done({id: 42, seasons: [{season_number: 1, episode_count: count}]});
    assert.ok(root[0].contains(h.focused()));
    assert.equal(h.focused().text(), '1');
  });
}

test('checked voices lead; unchecked ones follow in an open, foldable section', async t => {
  const rows = {'one|1|studio a': {height: 1080, source: 'probe'}, 'two|1|studio b': {height: 1080, source: 'probe'}, 'three|1|studio c': {height: 720, source: 'probe'}};
  const facts = {load: () => Promise.resolve({version: 1, providers: {}, rows}), fact: (data, provider, season, name) => data.rows[[provider, season, name.toLowerCase()].join('|')] || null, doubtful: () => false, report() {}};
  const h = setup(t, {facts});
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', [...twoProviders, {balanser: 'four', name: 'Four', show: true, url: '/lite/four'}]);
  ['a', 'b', 'c', 'd'].forEach(id => h.pages.set(id, episodePage('Studio ' + id.toUpperCase(), {method: 'play', quality: {'720p': '/media'}})));
  await h.finish('/lite/one', 'a'); await h.finish('/lite/two', 'b'); await h.finish('/lite/three', 'c'); await h.finish('/lite/four', 'd'); h.tick(1100);
  assert.ok(h.rows().map(voice).includes('Studio D'), 'unchecked voices are shown');
  const label = h.component.render()[0].querySelectorAll('.homelab-common-label')[0];
  assert.equal(label.text(), 'Проверенные · 2 озвучки');
  const fold = h.component.render()[0].querySelectorAll('.homelab-common-section').find(node => /качество не проверено/.test(node.text()));
  assert.equal(fold.text(), '▾ Ещё 1 озвучка · качество не проверено');
  h.fire(fold, 'hover:enter'); assert.ok(!h.rows().map(voice).includes('Studio D'), 'Enter folds them');
});

test('the episode shortcut expands and collapses without losing focus, including during loading', t => {
  const h = setup(t), eps = () => h.component.render()[0].querySelectorAll('.homelab-common-ep');
  assert.equal(h.summary(), 'Параметры');
  h.fire(h.episodeChip(), 'hover:enter');
  assert.equal(h.focused(), eps()[0]);
  h.L.Controller.controllers.content.back();
  assert.equal(h.focused(), h.episodeChip());
  h.fire(h.episodeChip(), 'hover:enter');
  h.metadata[0].done({id: 42, seasons: [{season_number: 1, episode_count: 12}]});
  h.L.Controller.collectionFocus(eps()[2], h.component.render()); h.fire(eps()[2], 'hover:enter');
  assert.match(h.episodeChip().children[0].text(), /^S1 E3/); assert.equal(h.focused(), h.episodeChip());
  h.parser.at(-1).done({Results: [{Title: 'Series S01 720p', Link: 'magnet:a', Tracker: 'T'}]}); h.tick(150);
  assert.equal(h.focused(), h.rows()[0], 'its results bring the focus to the hero');
  h.fire(h.episodeChip(), 'hover:enter');
  const season = () => h.component.render()[0].querySelectorAll('.homelab-common-season')[0];
  h.L.Controller.collectionFocus(season(), h.component.render()); h.fire(season(), 'hover:hover');
  assert.equal(h.focused(), season());
  h.parser.at(-1).done({Results: [{Title: 'Series S01 1080p', Link: 'magnet:b', Tracker: 'T'}]}); h.tick(150);
  assert.equal(h.focused(), season(), 'once the user moved, results do not pull focus away');
});

test('a saved quality remains visible in the compact toolbar', async t => {
  const h = await grouped(t, {quality: 1080});
  assert.match(h.summary(), /1080p/);
  h.fire(parametersButton(h), 'hover:enter');
  assert.equal(h.setting('Качество'), '1080p');
});

test('a click outside the parameters closes them; inside it does not', t => {
  const h = setup(t), c = h.L.Controller.controllers, root = h.component.render()[0];
  c.content.right(); assert.equal(h.L.Controller.enabled().name, 'homelab_common_settings');
  const panel = root.querySelectorAll('.homelab-common-settings')[0];
  h.fire(Object.assign(root, {}), 'click'); // target is the screen itself
  assert.equal(h.L.Controller.enabled().name, 'content');
  c.content.right(); for (const callback of root.events.click) callback.call(root, {target: panel});
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_settings');
});

test('the click on the parameters chip that opens the panel does not close it again', t => {
  const h = setup(t), root = h.component.render()[0];
  const chip = root.querySelectorAll('.homelab-common-summary')[0];
  h.fire(chip, 'hover:enter'); for (const callback of root.events.click) callback.call(root, {target: chip});
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_settings');
});

test('reopening the episode shortcut after paging away restores the current episode', t => {
  const h = setup(t, {movie: {seasons: [{season_number: 1, episode_count: 21}]}});
  const episodes = () => h.component.render()[0].querySelectorAll('.homelab-common-ep');
  h.fire(h.episodeChip(), 'hover:enter');
  h.L.Controller.collectionFocus(episodes().at(-1), h.component.render()); h.tick(1);
  const c = h.L.Controller.controllers.content, searches = h.parser.length;
  assert.equal(h.focused().text(), '20', 'hover alone never shifts the page');
  c.right();
  assert.equal(h.focused().text(), '21');
  c.right();
  assert.equal(h.L.Controller.enabled().name, 'content', 'Right at the end stays in the picker');
  c.left();
  assert.equal(h.focused().text(), '20');
  c.right();
  assert.equal(h.parser.length, searches, 'moving focus does not change sources');
  assert.ok(!episodes().some(e => e.classes.has('is-current')));
  h.L.Controller.controllers.content.back();
  h.fire(h.episodeChip(), 'hover:enter');
  assert.equal(h.focused().text(), '1');
  assert.ok(h.focused().classes.has('is-current'));
});

test('page controls stay within the season and only OK starts a search', t => {
  const h = setup(t, {movie: {seasons: [{season_number: 1, episode_count: 45}]}});
  const arrows = () => h.component.render()[0].querySelectorAll('.homelab-common-eps-arrow');
  const searches = h.parser.length;
  h.fire(h.episodeChip(), 'hover:enter');
  h.fire(arrows()[0], 'hover:enter');
  assert.equal(h.focused().text(), '21');
  h.fire(arrows()[1], 'hover:enter');
  assert.equal(h.focused().text(), '41');
  assert.equal(arrows().length, 1);
  h.fire(arrows()[0], 'hover:enter');
  assert.equal(h.focused().text(), '40');
  assert.equal(h.parser.length, searches);
  h.fire(h.focused(), 'hover:enter');
  assert.match(h.episodeChip().children[0].text(), /E40/);
  assert.equal(h.parser.length, searches + 1);
});

test('torrent autofocus, dwell and opening details never request tracks until the warned action is selected', async t => {
  const h = setup(t), jobs = () => h.requests.filter(r => r.url.pathname === '/homelab-media/voices');
  h.parser[0].done({Results: [{Title: 'Series S01 1080p', MagnetUri: 'magnet:?xt=urn:btih:' + 'a'.repeat(40), Seeders: 10}]});
  await h.finish('/lite/events', []);
  const row = h.rows()[0];
  assert.equal(h.focused(), row);
  h.tick(5000); h.fire(row, 'hover:focus'); h.tick(5000);
  assert.equal(jobs().length, 0);
  h.L.Controller.controllers.content.right();
  const menu = h.select(), action = menu.items.find(item => item.title === 'Определить озвучки');
  assert.match(action.subtitle, /подключится к раздаче/i);
  assert.equal(jobs().length, 0);
  menu.onSelect(action);
  assert.equal(jobs().length, 1);
  assert.match(row.find('.homelab-common-details').text(), /озвучки…/);
  await h.finish('/homelab-media/voices', {file_id: 1, voices: ['Studio A'], languages: ['rus']});
  assert.equal(voice(h.rows()[0]), 'Studio A');
  h.fire(h.rows()[0], 'hover:long');
  assert.ok(!h.select().items.some(item => item.title === 'Определить озвучки'));
});

test('confirming 4K in the household log keeps a listed 1080p stream in the 1080p filter', async t => {
  const facts = {load: async () => ({}), fact: () => ({height: 2160, source: 'probe'})};
  const h = setup(t, {quality: 1080, facts});
  h.parser[0].done({Results: []});
  h.pages.set('a', episodePage('Studio A', {quality: {'2160p': '/top', '1080p': '/lower'}}));
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}]);
  await h.finish('/lite/one', 'a');
  assert.equal(h.rows().length, 1);
  assert.equal(voice(h.rows()[0]), 'Studio A');
});

test('prefetch, leaving and an obsolete torrent menu cannot initiate a voice lookup', async t => {
  const h = setup(t, {deferred: true});
  h.fire(description(h), 'hover:touch');
  h.tick(1500); h.openScreen();
  h.parser[0].done({Results: [{Title: 'Series S01', MagnetUri: 'magnet:?xt=urn:btih:' + 'a'.repeat(40), Seeders: 10}]});
  await h.finish('/lite/events', []);
  h.tick(5000);
  h.fire(h.rows()[0], 'hover:long');
  const menu = h.select(), action = menu.items.find(item => item.title === 'Определить озвучки');
  assert.ok(action);
  h.component.pause(); h.leave(); menu.onSelect(action); h.tick(30000);
  assert.ok(!h.requests.some(r => r.url.pathname === '/homelab-media/voices'));
});

test('each unnamed release of the same quality has its own warned action within the torrent section', async t => {
  const h = setup(t);
  const links = ['a', 'b'].map(id => 'magnet:?xt=urn:btih:' + id.repeat(40));
  h.parser[0].done({Results: links.map((MagnetUri, i) => ({Title: 'Series S01 1080p', MagnetUri, Seeders: 10 - i}))});
  h.pages.set('a', episodePage('Studio A'));
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}]);
  await h.finish('/lite/one', 'a');
  const section = h.component.render()[0].querySelectorAll('.homelab-common-section')[0];
  if (h.rows().length === 1) h.fire(section, 'hover:enter');
  const unnamed = h.rows().filter(row => voice(row) === 'Озвучка не указана');
  assert.equal(unnamed.length, 2);
  h.fire(unnamed[1], 'hover:long');
  const menu = h.select(), action = menu.items.find(item => item.title === 'Определить озвучки');
  assert.match(action.subtitle, /подключится к раздаче/i);
  menu.onSelect(action);
  const jobs = h.requests.filter(r => r.url.pathname === '/homelab-media/voices');
  assert.deepEqual(jobs.map(job => job.url.searchParams.get('link')), [links[1]]);
  h.component.destroy();
});

for (const scenario of ['new group', 'existing group', 'moved focus']) {
  test('a completed voice check keeps OK on the focused release: ' + scenario, async t => {
    const h = setup(t), played = [];
    h.L.Torrent = {back() {}, start(release) { played.push(release.MagnetUri); }};
    const links = ['a', 'b', 'c'].map(id => 'magnet:?xt=urn:btih:' + id.repeat(40));
    const releases = links.slice(0, 2).map((MagnetUri, i) => ({Title: 'Series S01 1080p', MagnetUri, Seeders: 10 - i}));
    if (scenario === 'existing group') releases.push({Title: 'Series S01 1080p', MagnetUri: links[2], Seeders: 20, info: {voices: ['Studio A']}});
    h.parser[0].done({Results: releases});
    await h.finish('/lite/events', []);
    const unnamed = h.rows().filter(row => voice(row) === 'Озвучка не указана');
    h.L.Controller.collectionFocus(unnamed[0], h.component.render());
    h.L.Controller.controllers.content.right();
    const menu = h.select();
    menu.onSelect(menu.items.find(item => item.title === 'Определить озвучки'));
    if (scenario === 'moved focus') {
      h.L.Controller.controllers.content.down();
      h.L.Controller.controllers.content.down();
      assert.equal(h.focused(), unnamed[1]);
    }
    await h.finish('/homelab-media/voices', {file_id: 1, voices: ['Studio A'], languages: []});
    h.fire(h.focused(), 'hover:enter');
    assert.deepEqual(played, [links[scenario === 'moved focus' ? 1 : 0]]);
  });
}

test('native torrent render pins the selected cursor on the file and playlist copy without serializing it', t => {
  const h = setup(t), cursor = {generation: 1, card: 'tv_42', cursor: {revision: 'r1'}};
  h.window.homelabContinue = {list: () => [], cursor: () => cursor};
  let serverMovie;
  h.L.Torrent = {back() {}, start(release, movie) { serverMovie = movie; }};
  h.parser[0].done({Results: [{Title: 'Series S01 720p', Link: 'magnet:fixture', Tracker: 'T'}]}); h.tick(150);
  h.fire(h.rows()[0], 'hover:enter');
  const movie = h.L.Activity.active().movie;
  const element = {card: JSON.parse(JSON.stringify(movie)), episode: 2};
  element.playlist = [{...element}];
  h.emit('torrent_file', {type: 'render', element, params: {movie}});
  assert.equal(element.homelab_cursor, cursor);
  assert.equal(element.playlist[0].homelab_cursor, cursor);
  assert.ok(!JSON.stringify([serverMovie, movie, element]).includes('homelab_cursor'));
});

test('original track labels hide redundant resolution and neutral scores without changing playback identity', async t => {
  const facts = {load: async () => ({}), fact: () => ({height:2160, source:'probe'}),
    rating: () => ({score:0, neutral:true, total:0})};
  const h = setup(t, {facts}), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.match.voice_name); return true; }};
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.pages.set('a', episodePage('Оригинальный 2160p'));
  h.pages.set('b', episodePage('Оригинальная [4K]'));
  await h.finish('/lite/one', 'a'); await h.finish('/lite/two', 'b');
  assert.equal(voice(primary(h)), 'Оригинал');
  h.L.Controller.controllers.content.right();
  assert.deepEqual(h.detail().querySelectorAll('.homelab-common-source-name').map(node => node.text()), ['One', 'Two']);
  assert.equal(h.detail().find('.homelab-common-verdict').text(), '✓ Проверено по потоку');
  assert.equal(h.detail().find('.homelab-common-reliability').text(), 'Доступно 4K');
  h.fire(h.focused(), 'hover:enter');
  assert.deepEqual(picked, ['Оригинальный 2160p']);
});

for (const tracks of [['Лицензия', 'Дублированный'], ['Оригинальный 1080p', 'Оригинальный 2160p']]) test('same-provider ' + tracks[0] + ' variants stay distinct in both choosers', async t => {
  const h = setup(t, {movie: {name:undefined, title:'Film'}});
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 1));
  h.pages.set('a', {'.videos__item': tracks.map((translate, i) => ({method:'play', text:'Film', translate, url:'/file'+i, maxquality:'1080p'}))});
  await h.finish('/lite/one', 'a');
  const expected = tracks.map(track => 'One · ' + track).sort();
  h.L.Controller.controllers.content.right();
  assert.deepEqual(h.detail().querySelectorAll('.homelab-common-source-name').map(node => node.text()).sort(), expected);
  h.L.Controller.controllers.homelab_common_pick.left();
  h.fire(primary(h), 'hover:long');
  assert.deepEqual(Array.from(h.select().items, item => item.title.replace(' · лучший', '')).sort(), expected);
});

test('reliability breaks ties and the source drawer separates observations from available formats', async t => {
  const facts = {load: async () => ({}), fact: () => ({height:2160, available:[2160,1080], source:'probe'}),
    rating: (_, provider) => ({score:provider === 'two' ? 23 : 0, neutral: provider !== 'two', total:8, successes:7, startupMs:3200, stalls:2, errors:{source:1,decode:0},at:Date.now()})};
  const h = setup(t, {quality:1080, facts});
  h.parser[0].done({Results:[]}); await h.finish('/lite/events', twoProviders.slice(0,2));
  h.pages.set('a', episodePage('Studio A', {maxquality:'2160p'}));
  await h.finish('/lite/one', 'a'); await h.finish('/lite/two', 'a');
  h.L.Controller.controllers.content.right();
  assert.equal(h.detail().querySelectorAll('.homelab-common-source-name')[0].text(), 'Two');
  const info = h.detail().find('.homelab-common-reliability').text();
  for (const part of ['+23', '7/8', '3,2', '1080p', '4K']) assert.ok(info.includes(part), info);
});

test('background refresh preserves scroll, focused voice and OK provider after catalog changes', async t => {
  const h = await grouped(t), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  h.component.destroy(); h.tick(120000); h.openScreen();
  assert.equal(h.rows().length, 2);
  h.L.Controller.controllers.content.down();
  const tile = h.focused(), calls = h.scrollCalls();
  assert.equal(voice(tile), 'Studio B');
  h.parser[1].done({Results:[]});
  h.pages.set('high', episodePage('Studio B', {quality: {'2160p':'/new'}}));
  await h.finish('/lite/events', twoProviders);
  await h.finish('/lite/one', 'high'); await h.finish('/lite/two', 'two');
  assert.equal(h.focused(), tile);
  await h.finish('/lite/three', 'three');
  assert.equal(h.focused(), tile); assert.equal(h.scrollCalls(), calls);
  chooseSuggested(h, tile);
  assert.deepEqual(picked, ['three']);
});

test('background refresh keeps drawer scroll and selected source when provider quality changes', async t => {
  const h = await grouped(t), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  h.component.destroy(); h.tick(120000); h.openScreen();
  h.L.Controller.controllers.content.right();
  h.L.Controller.controllers.homelab_common_pick.down();
  assert.equal(h.focused().find('.homelab-common-source-name').text(), 'One');
  h.detail().find('.homelab-common-sources').scrollTop = 42;
  h.parser[1].done({Results:[]});
  h.pages.set('changed', episodePage('Studio A', {quality: {'720p':'/new'}}));
  await h.finish('/lite/events', twoProviders);
  await h.finish('/lite/one', 'changed'); await h.finish('/lite/two', 'two'); await h.finish('/lite/three', 'three');
  assert.equal(h.detail().find('.homelab-common-sources').scrollTop, 42);
  h.fire(h.focused(), 'hover:enter');
  assert.deepEqual(picked, ['one']);
});

test('profile change cancels warm search, including delayed discovery polls', async t => {
  const h = setup(t, {deferred:true});
  h.fire(description(h), 'hover:hover'); h.tick(300); await flush();
  await h.finish('/lite/events', {life:true, memkey:'fixture'});
  const poll = h.requests.at(-1); assert.equal(poll.url.pathname, '/lifeevents');
  h.sync.scope = () => 'b';
  h.emitProfileChange();
  assert.ok(poll.options.signal.aborted);
  h.tick(60000); await flush(); assert.equal(h.requests.length, 2);
});

for (const mobile of [false, true]) test('Right lists a single source without playing, Back preserves voice and scroll, mobile=' + mobile, async t => {
  const h = await grouped(t), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  if (mobile) Object.defineProperty(h.detail(), 'offsetParent', {get: () => null});
  h.L.Controller.controllers.content.down();
  const tile = h.focused(), scrollCalls = h.scrollCalls();
  h.fire(tile, 'hover:touch'); openSources(h, tile);
  assert.deepEqual(picked, []);
  if (mobile) h.select().onBack(); else h.L.Controller.controllers.homelab_common_pick.back();
  assert.equal(h.focused(), tile); assert.equal(h.scrollCalls(), scrollCalls);
  openSources(h, tile); assert.deepEqual(picked, []);
  if (mobile) h.pick(); else h.fire(h.focused(), 'hover:enter');
  assert.deepEqual(picked, ['three']);
});

test('one OK still works in the explicit all-sources view', async t => {
  const h = await grouped(t), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  h.fire(parametersButton(h), 'hover:enter'); h.toSetting('Показывать');
  h.L.Controller.controllers.homelab_common_settings.right();
  h.L.Controller.controllers.homelab_common_settings.back();
  h.fire(h.rows()[0], 'hover:enter');
  assert.deepEqual(picked, ['two']);
});

test('choosing a named torrent keeps its native loading modal until Torrent.back', async t => {
  const h = setup(t), toggle = h.L.Controller.toggle;
  let back, closes = 0, selectCloses = 0;
  h.L.Select.close = () => { selectCloses++; h.select()?.onBack(); };
  h.L.Controller.toggle = name => {
    if (name === 'content' && h.modal()) h.modal().onBack();
    toggle(name);
  };
  h.L.Torrent = {
    back(fn) { back = fn; },
    start() { h.L.Modal.open({onBack() { closes++; h.L.Modal.close(); back(); }}); },
  };
  h.parser[0].done({Results:[{Title:'Series S01 1080p', Link:'magnet:a', info:{voices:['A']}}]}); h.tick(150);
  h.fire(h.focused(), 'hover:enter');
  assert.equal(closes, 0); assert.equal(selectCloses, 0); assert.ok(h.modal());
  h.modal().onBack();
  assert.equal(closes, 1); assert.equal(h.L.Controller.enabled().name, 'content');
});

test('movie drawer follows the selected file across a background reordering', async t => {
  const h = setup(t, {movie:{name:undefined, title:'Film'}}), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.match.url); return true; }};
  async function load(index, order) {
    h.parser[index].done({Results:[]});
    h.pages.set('film', {'.videos__item':order.map(tag => ({method:'play', text:'Film', translate:'Studio A', voice_name:tag, url:'/file'+tag, maxquality:'1080p'}))});
    await h.finish('/lite/events', twoProviders.slice(0,1)); await h.finish('/lite/one','film');
  }
  await load(0, ['Tag1','Tag2']);
  h.component.destroy(); h.tick(120000); h.openScreen();
  openSources(h); h.L.Controller.controllers.homelab_common_pick.down();
  const name = () => h.focused().find('.homelab-common-source-name').text();
  assert.equal(name(), 'One · Tag2');
  await load(1, ['Tag2','Tag1']);
  assert.equal(name(), 'One · Tag2');
  h.fire(h.focused(), 'hover:enter'); assert.deepEqual(picked, ['/fileTag2']);
});

for (const timing of ['before', 'after']) test('explicit voice lookup ' + timing + ' stale list replacement follows the same magnet', async t => {
  const h = setup(t), result = {Results:[{Title:'Series S01', MagnetUri:'magnet:?xt=urn:btih:'+'a'.repeat(40), Seeders:10}]};
  h.parser[0].done(result); await h.finish('/lite/events', []);
  h.component.destroy(); h.tick(120000); h.openScreen();
  h.fire(h.focused(), 'hover:long');
  const menu = h.select(), action = menu.items.find(item => item.voices);
  if (timing === 'before') menu.onSelect(action);
  h.parser[1].done(result); await h.finish('/lite/events', []);
  if (timing === 'after') menu.onSelect(action);
  assert.match(h.rows()[0].find('.homelab-common-details').text(), /Определяю/);
  await h.finish('/homelab-media/voices', {file_id: 1, voices:['Studio A'], languages:['rus']});
  assert.equal(voice(h.rows()[0]), 'Studio A');
});

test('mouse hover updates provider details and the source list can scroll independently', async t => {
  const h = await grouped(t);
  openSources(h);
  const info = () => h.detail().find('.homelab-common-reliability').text();
  assert.match(info(), /1080p/);
  h.fire(h.detail().querySelectorAll('.homelab-common-source')[1], 'hover:hover');
  assert.doesNotMatch(info(), /1080p/);
  assert.match(fs.readFileSync(path.join(__dirname, '../plugins/common-sources.js'), 'utf8'), /\.homelab-common-sources\{[^}]*overflow-y:auto/);
});

for (const quality of [0,2160]) test('disproven 4K maximum does not count as an available resolution, filter=' + quality, async t => {
  const facts = {load: async () => ({}), fact: () => ({height:720, source:'probe', available:[2160,720,480]})};
  const h = setup(t, {quality, facts});
  h.parser[0].done({Results:[]});
  h.pages.set('a', episodePage('Studio A', {maxquality:'2160p'}));
  await h.finish('/lite/events', twoProviders.slice(0,1)); await h.finish('/lite/one','a');
  if (quality) assert.equal(h.rows().length,0);
  else {
    assert.equal(h.focused().find('.homelab-common-action').text(), 'Смотреть');
    h.L.Controller.controllers.content.right();
    assert.equal(h.detail().find('.homelab-common-reliability').text(), 'Доступно 720p / 480p');
    assert.match(h.detail().querySelectorAll('.homelab-common-verdict')[0].text(), /Заявлено 4K/);
  }
});

test('native menu cannot open an obsolete provider during the refresh draw delay', async t => {
  const h = await grouped(t), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  h.component.destroy(); h.tick(120000); h.openScreen();
  Object.defineProperty(h.detail(), 'offsetParent', {get: () => null});
  openSources(h);
  const menu = h.select();
  h.parser[1].done({Results:[]});
  await h.finish('/lite/events', twoProviders.slice(0,1));
  h.requests.find(job => job.url.pathname === '/lite/one' && !job.finished).finish('one'); await flush();
  menu.onSelect(menu.items[0]);
  assert.deepEqual(picked, []); assert.match(h.notices.at(-1), /заново/);
});

test('losing the selected source on refresh returns to its voice and requires a new selection', async t => {
  const h = await grouped(t), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  h.component.destroy(); h.tick(120000); h.openScreen();
  const tile = h.focused();
  openSources(h, tile);
  const removed = h.focused();
  assert.equal(removed.find('.homelab-common-source-name').text(), 'Two');
  h.parser[1].done({Results:[]});
  await h.finish('/lite/events', twoProviders.slice(0,1)); await h.finish('/lite/one','one');
  assert.equal(h.L.Controller.enabled().name, 'content');
  assert.equal(h.focused(), tile); assert.match(h.notices.at(-1), /Список изменился/);
  h.fire(removed, 'hover:enter'); assert.deepEqual(picked, []);
  h.fire(h.focused(), 'hover:enter'); assert.deepEqual(picked, ['one']);
});

test('the chosen torrent studio follows only this release and its playlist without Continue', t => {
  const h = setup(t), hash = 'a'.repeat(40);
  let back;
  h.L.Torrent = {back(fn) { back = fn; }, start() {}};
  h.parser[0].done({Results: [{Title: 'Series S01 720p', MagnetUri: 'magnet:?xt=urn:btih:' + hash, Seeders: 10,
    info: {voices: ['LostFilm', 'AniLibria']}}]});
  h.tick(150);
  h.fire(h.rows().find(row => voice(row) === 'AniLibria'), 'hover:enter');
  h.pick();
  function render(torrent_hash) {
    const element = {torrent_hash, playlist: [{torrent_hash}]};
    h.emit('torrent_file', {type: 'render', element});
    return element;
  }
  assert.equal(render('b'.repeat(40)).homelab_torrent_voice, undefined);
  const work = render(hash), choice = work.homelab_torrent_voice;
  assert.equal(choice.hash, hash);
  assert.equal(choice, work.playlist[0].homelab_torrent_voice);
  assert.equal(choice, render(hash).homelab_torrent_voice);
  assert.ok(!JSON.stringify(work).includes('homelab_torrent_voice'));
  assert.ok(choice.matches({gstTitle: 'AniLiberty', language: 'rus'}));
  assert.equal(choice.matches({gstTitle: 'AniLiberty', language: 'ukr'}), false);
  assert.ok(choice.matches({external: true, location: 'Sound / AniLibria'}));
  for (const gstTitle of ['LostFilm', 'AniLibria UKR', 'AniLibria Original', 'AniLibria Subs', '']) {
    assert.equal(choice.matches({gstTitle}), false, gstTitle);
  }
  back();
  assert.equal(render(hash).homelab_torrent_voice, undefined);
});

test('a dubbed torrent choice matches an explicitly labelled dub, never a language or an original', t => {
  const h = setup(t), torrent_hash = 'b'.repeat(40);
  h.L.Torrent = {back() {}, start() {}};
  h.parser[0].done({Results: [{Title: 'Series S01 720p', MagnetUri: 'magnet:?xt=urn:btih:' + torrent_hash, Seeders: 10,
    info: {voices: ['Дубляж']}}]});
  h.tick(150);
  h.fire(h.rows()[0], 'hover:enter');
  h.pick();
  const element = {torrent_hash};
  h.emit('torrent_file', {type: 'render', element});
  const choice = element.homelab_torrent_voice;
  assert.ok(choice.matches({gstTitle: 'DUB', language: 'rus'}));
  assert.equal(choice.matches({gstTitle: 'DUB', language: 'eng'}), false);
  assert.equal(choice.matches({gstTitle: 'Original', language: 'rus'}), false);
  assert.equal(choice.matches({gstTitle: 'Русский', language: 'rus'}), false);
});

for (const [gstTitle, language] of [['HDRezka', 'ukr'], ['Original', 'jpn']]) {
  test('a torrent card from ffprobe selects its own ' + language + ' track', t => {
    const h = setup(t), torrent_hash = 'b'.repeat(40);
    h.L.Torrent = {back() {}, start() {}};
    h.parser[0].done({Results: [{Title: 'Series S01 720p', MagnetUri: 'magnet:?xt=urn:btih:' + torrent_hash, Seeders: 10,
      ffprobe: [{codec_type: 'audio', tags: {title: gstTitle, language}}]}]});
    h.tick(150);
    h.fire(h.rows()[0], 'hover:enter');
    h.pick();
    const element = {torrent_hash};
    h.emit('torrent_file', {type: 'render', element});
    const choice = element.homelab_torrent_voice;
    assert.ok(choice.matches({gstTitle, language}));
    assert.equal(choice.matches({gstTitle, language: 'rus'}), false);
  });
}

test('explicit search opens all sources on the requested episode and carries progress across online voices', async t => {
  const h = setup(t, {deferred: true, browse: true}), points = [];
  const cursor = {card: 'tv_42'};
  assert.ok(h.window.HomelabSources.browse({card: 'tv_42', season: 2, episode: 7, position: 234, duration: 1200}, h.movie, cursor));
  assert.equal(h.L.Activity.active().homelab_recovery, undefined);
  assert.doesNotMatch(JSON.stringify(h.L.Activity.active()), /homelab_(browse|start)/);
  h.openScreen();
  assert.equal(h.parser.length, 1);
  h.parser[0].done({Results: [{Title:'Series S02E07', Link:'magnet:fixture'}]});
  await h.finish('/lite/events', twoProviders.slice(0,1));
  h.pages.set('series', episodePage('Studio B', {season: 2, episode: 7}));
  await h.finish('/lite/one','series');
  h.window.HomelabOnlineResume = {select(row, movie, selection, quality, point) { points.push({selection, point}); return true; }};
  chooseSuggested(h, h.rows().find(r => voice(r) === 'Studio B'));
  assert.equal(points[0].selection.episode, 7); assert.equal(points[0].selection.season, 2);
  assert.equal(points[0].point.position, 234); assert.equal(points[0].point.cursor, cursor);
});

test('the recovery cursor and identity stay out of Lampa activity storage', t => {
  const h = setup(t, {deferred:true});
  h.window.HomelabSources.resume({card:'tv_42', season:1, episode:1, position:72}, h.movie);
  assert.equal(h.L.Activity.active().homelab_recovery.position,72);
  assert.doesNotMatch(JSON.stringify(h.L.Activity.active()), /homelab_recovery/);
});

test('double confirmation without an episode number opens one picker', t => {
  const h = setup(t, {deferred:true, browse:true, movie:{imdb_id:'', kinopoisk_id:''}});
  h.window.HomelabSources.browse({card:'tv_42'}, h.movie);
  h.openScreen();
  const first = h.L.Activity.active();
  h.window.HomelabSources.browse({card:'tv_42'}, h.movie);
  assert.equal(first, h.L.Activity.active());
  assert.equal(h.metadata.length, 1);
});

test('browse paints cached details immediately and starts a single search after metadata', async t => {
  const h = setup(t, {deferred: true, browse: true, movie: {imdb_id: '', kinopoisk_id: ''}});
  const target = {card: 'tv_42', season: 2, episode: 7};
  h.window.HomelabSources.browse(target, h.movie);
  const object = h.L.Activity.active();
  h.openScreen();
  h.window.HomelabSources.browse(target, h.movie);
  h.component.start();
  assert.equal(h.L.Activity.active(), object);
  assert.equal(h.metadata.length, 1);
  assert.equal(h.parser.length, 0);
  assert.match(h.status(), /Ищем/);
  assert.equal(h.L.Controller.controllers.content.invisible, true, 'empty picker must clear Enter on the old poster');
  const view = h.component.render()[0];
  assert.equal(view.querySelectorAll('.homelab-common-heading')[0].text(), 'Series');
  assert.match(view.querySelectorAll('.homelab-common-part')[0].text(), /S2 E7/);
  assert.equal(view.querySelectorAll('.homelab-common-skeleton').length, 4);
  h.metadata[0].done({...h.movie, name: 'Updated', external_ids: {imdb_id: 'tt42'}});
  await flush(); h.tick(5100); await flush();
  assert.equal(object.movie.imdb_id, 'tt42');
  assert.equal(view.querySelectorAll('.homelab-common-heading')[0].text(), 'Updated');
  assert.equal(h.parser.length, 1);
  assert.equal(h.requests.filter(job => job.url.pathname === '/lite/events').length, 1);
});

for (const action of ['back', 'profile', 'timeout', 'error']) test('pending search handles ' + action + ' and ignores late responses', t => {
  const h = setup(t, {deferred: true, browse: true, movie: {name: undefined, title: 'Movie', imdb_id: '', kinopoisk_id: ''}});
  h.window.HomelabSources.browse({card: 'movie_42'}, h.movie);
  h.openScreen();
  if (action === 'back') h.L.Controller.controllers.content.back();
  if (action === 'profile') { h.profile('other'); h.emitProfileChange(); }
  if (action === 'error') h.metadata[0].fail();
  h.tick(5200);
  h.metadata[0].done({...h.movie, title: 'Late'});
  assert.equal(h.component.render()[0].querySelectorAll('.homelab-common-heading')[0].text(), 'Movie');
  assert.equal(h.parser.length, ['back', 'profile'].includes(action) ? 0 : 1);
  if (!h.parser.length) { assert.equal(h.L.Activity.active(), null); assert.equal(h.requests.length, 0); }
});

test('return, live updates and final provider selection each honor the latest matching position', async t => {
  const h = setup(t, {deferred: true, browse: true}), points = [];
  let current = {card:'tv_42', season:2, episode:7, position:234, duration:1200, revision:'1', observed:1}, notify;
  h.window.homelabContinue = {
    find: () => current, list: () => [current], cursor: (card, revision) => ({card, revision}),
    subscribe(fn) { notify = fn; return () => { notify = null; }; }
  };
  h.window.HomelabSources.browse(current, h.movie);
  h.openScreen();
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0,1));
  h.pages.set('series', episodePage('Studio B', {season:2, episode:7}));
  await h.finish('/lite/one','series');
  h.window.HomelabOnlineResume = {select(row, movie, selection, quality, point) { points.push(point); return true; }};
  const time = () => h.rows()[0].find('.homelab-common-time').text();
  const pick = () => chooseSuggested(h, h.rows().find(r => voice(r) === 'Studio B'));
  pick(); assert.equal(points[0].position, 234);
  h.component.pause();
  current = {...current, position:660, duration:1300, revision:'2', observed:2};
  h.component.start();
  assert.match(time(), /11:00/);
  current = {...current, position:95, revision:'3', observed:3}; notify(); h.tick(200);
  assert.match(time(), /01:35/);
  current = {...current, position:74, revision:'4', observed:4};
  pick();
  assert.deepEqual([points[1].position,points[1].duration,points[1].cursor.revision],[74,1300,'4']);
  h.component.pause(); current = {...current, episode:8, position:800}; h.component.start();
  pick(); assert.equal(points[2], null);
  h.component.destroy(); assert.equal(notify, null);
});

for (const during of ['metadata', 'selection']) test('no stale seek when saved episode disappears during ' + during, async t => {
  const h = setup(t, {deferred:true, browse:true, movie:{imdb_id:'', kinopoisk_id:''}});
  let current = {card:'tv_42', kind:'online', online:{provider:'one',voice:'Studio B'}, season:2, episode:7, position:234, duration:1200, revision:'1'};
  h.window.homelabContinue = {find:()=>current, list:()=>current ? [current] : []};
  h.window.HomelabSources.browse(current, h.movie);
  h.openScreen();
  if (during === 'metadata') current = null;
  h.metadata[0].done({...h.movie, imdb_id:"tt42", kinopoisk_id:"42"});
  await flush();
  h.parser[0].done({Results:[]});
  await h.finish('/lite/events', twoProviders.slice(0,1));
  h.pages.set('series', episodePage('Studio B', {season:2, episode:7}));
  await h.finish('/lite/one','series');
  let chosen;
  h.window.HomelabOnlineResume = {select(row, movie, selection, quality, point) { chosen = point; return true; }};
  if (during === 'selection') current = {...current, episode:8, position:170, revision:'2'};
  h.L.Controller.controllers.content.right();
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_pick');
  h.fire(h.focused(), 'hover:enter');
  assert.equal(chosen, null);
});

test('a later movie viewing updates the position supplied to a new torrent', t => {
  const h = setup(t, {deferred:true, browse:true, movie:{name:undefined, title:'Movie'}});
  let current = {card:'movie_42', position:70, duration:8400, revision:'1'};
  h.window.homelabContinue = {find:()=>current, list:()=>[current], cursor:(card,revision)=>({card, revision})};
  h.window.HomelabSources.browse(current, h.movie);
  h.openScreen(); h.L.Torrent = {back() {}, start() {}};
  const hash = 'b'.repeat(40);
  h.parser[0].done({Results:[{Title:'Movie 1080p', MagnetUri:'magnet:?xt=urn:btih:'+hash}]}); h.tick(150);
  current = {...current, position:500, revision:'2'};
  h.fire(h.rows()[0], 'hover:enter');
  const element = {episode:0, torrent_hash:hash};
  h.emit('torrent_file',{type:'render', element, items:[element]});
  assert.equal(element.homelab_resume_at, 500);
  assert.equal(element.homelab_cursor.revision,'2');
});

test('full search keeps a torrent position on just the selected episode', t => {
  const h = setup(t, {deferred: true, browse: true}), hash = 'b'.repeat(40);
  h.window.HomelabSources.browse({card: 'tv_42', season: 1, episode: 7, position: 234, duration: 1200}, h.movie);
  h.openScreen(); h.L.Torrent = {back() {}, start() {}};
  h.parser[0].done({Results: [{Title:'Series S01 720p', MagnetUri:'magnet:?xt=urn:btih:'+hash}]}); h.tick(150);
  h.fire(h.rows()[0], 'hover:enter');
  for (const episode of [6,7,8]) {
    const element = {season:1, episode, torrent_hash:hash}; element.playlist = [{...element}];
    h.emit('torrent_file', {type:'render', element});
    for (const file of [element,element.playlist[0]]) assert.equal(file.homelab_resume_at, episode === 7 ? 234 : undefined);
  }
});

test('movie progress never seeks every file in a pack or its trailer', t => {
  const h = setup(t, {deferred: true, browse: true, movie: {name: undefined, title: 'Movie'}}), hash = 'a'.repeat(40);
  h.window.HomelabSources.browse({card: 'movie_42', position: 72, duration: 7200}, h.movie);
  h.openScreen(); h.L.Torrent = {back() {}, start() {}};
  h.parser[0].done({Results: [{Title:'Movie 1080p', MagnetUri:'magnet:?xt=urn:btih:'+hash}]}); h.tick(150);
  h.fire(h.rows()[0], 'hover:enter');
  for (const count of [2,1]) {
    const element = {episode:0, torrent_hash:hash}; element.playlist = [{...element}];
    h.emit('torrent_file', {type:'render', items:Array(count), element});
    for (const file of [element,element.playlist[0]]) assert.equal(file.homelab_resume_at, count === 1 ? 72 : undefined);
  }
});

function torrentPlaylist(t) {
  const h = setup(t, {deferred: true, browse: true}), hash = 'b'.repeat(40);
  h.run('mods/HomelabSync/continue.js');
  const cursor = h.window.homelabContinue.cursor('tv_42');
  h.window.HomelabSources.browse({card: 'tv_42', season: 1, episode: 7, position: 234, duration: 1200}, h.movie, cursor);
  h.openScreen(); h.L.Torrent = {back() {}, start() {}};
  h.parser[0].done({Results: [{Title: 'Series S01 720p', MagnetUri: 'magnet:?xt=urn:btih:' + hash}]}); h.tick(150);
  h.fire(h.rows()[0], 'hover:enter');
  const playlist = [];
  function render(episode) {
    const element = {card: h.movie, season: 1, episode, torrent_hash: hash, timeline: {hash: String(episode), duration: 1200, time: 0}};
    // Lampa shallow-copies each work before adding the shared playlist to the original.
    playlist.push({...element});
    element.playlist = playlist;
    h.emit('torrent_file', {type: 'render', element});
    return element;
  }
  const original = render(7);
  render(8);
  function play(work) {
    h.L.Player.listener.send('create', {data: work});
    h.start(work);
  }
  h.video().duration = 1200;
  return {h, cursor, original, playlist, play};
}

test('returning to a torrent episode in the playlist keeps its updated timeline after the initial seek', t => {
  const {h, cursor, original, playlist, play} = torrentPlaylist(t);
  play(original);
  assert.equal(h.video().currentTime, 234);
  h.video().currentTime = original.timeline.time = 660;
  h.destroy();
  playlist[1].continue_play = true; play(playlist[1]); h.destroy();
  playlist[0].continue_play = true; play(playlist[0]);
  assert.equal(playlist[0].timeline.time, 660);
  assert.equal(playlist[0].homelab_resume_from_duration, undefined);
  assert.equal(playlist[0].homelab_cursor, cursor);
});

for (const percent of [0, 100]) test('explicit torrent timeline edit wins before first playback at ' + percent + '%', t => {
  const {h, original, playlist, play} = torrentPlaylist(t);
  const time = percent ? 1200 : 0;
  Object.assign(original.timeline, {time, duration:time, percent, updated:1});
  play(original);
  assert.equal(h.video().currentTime, 0);
  assert.equal(original.timeline.time, time);
  assert.equal(playlist[0].homelab_resume_at, undefined);
});

test('failed playlist seek restores the shared timeline and disarms the modal entry', t => {
  const {h, original, playlist, play} = torrentPlaylist(t);
  h.video().duration = NaN;
  play(playlist[0]);
  h.destroy();
  assert.equal(original.timeline.time, 234);
  assert.equal(original.homelab_resume_at, undefined);
});

test('external playback gets the initial torrent position once across both copies', t => {
  const {h, original, playlist} = torrentPlaylist(t);
  h.L.Player.listener.send('create', {data: original});
  assert.equal(original.timeline.time, 234);
  h.L.Player.listener.send('external', original);
  assert.equal(original.timeline.time, 234);
  assert.equal(original.homelab_resume_at, undefined);
  assert.equal(playlist[0].homelab_resume_at, undefined);
});

test('a different profile cannot seek from the previous torrent playlist', t => {
  const {h, original, playlist, play} = torrentPlaylist(t);
  h.profile('other');
  play(playlist[0]);
  assert.equal(original.timeline.time, 0);
  assert.equal(h.video().currentTime, 0);
});

function httpTorrent(t, info = {}) {
  const h = setup(t, {deferred:true, browse:true}), requests = [], opens = [], backs = [];
  const link = 'https://example.test/download/fixture.torrent', hash = 'a'.repeat(40);
  const target = {card:'tv_42', season:1, episode:7, position:660, duration:1800};
  h.window.HomelabSources.browse(target, h.movie, {card:'tv_42', revision:'r1'});
  h.openScreen();
  const nativeHash = h.L.Torserver.hash = (params, success) => { requests.push({params, success}); };
  const nativeFiles = h.L.Torserver.files = (key, success) => success({hash:key,file_stats:pendingFiles});
  let pendingFiles;
  h.L.Torrent = {
    back(fn) { backs.push(fn); },
    start(release, movie) {
      // The native connected callback forwards the exact server movie to Torserver.hash.
      opens.push(() => h.L.Torserver.hash({link:release.Link, data:{movie}}, () => {}));
    }
  };
  h.parser[0].done({Results:[{Title:'Series S01 720p', Link:link, hash:'title-hash', Seeders:10, info:{voices:['LostFilm','AniLibria']}, ...info}]});
  h.tick(150);
  function open() {
    h.fire(h.rows().find(row => voice(row) === 'AniLibria'), 'hover:enter');
    h.pick();
  }
  function files(torrent_hash = hash, episodes = [7,8]) {
    pendingFiles = episodes.map((episode, i) => ({id:i+1, path:'Series.S01E0'+episode+'.mkv'}));
    h.L.Torserver.files(torrent_hash, () => {});
    return pendingFiles;
  }
  function render(torrent_hash = hash, episodes = [7,8], stats = files(torrent_hash, episodes)) {
    const playlist = [], movie = h.L.Activity.active().movie, items = stats.slice();
    for (const [i, element] of items.entries()) {
      Object.assign(element, {season:1, episode:episodes[i], torrent_hash, card:{...movie}, timeline:{time:0}});
      playlist.push({...element}); element.playlist = playlist;
      h.emit('torrent_file',{type:'render', element, items, params:{movie,files:stats}});
    }
    return items;
  }
  open();
  return {h, nativeHash, nativeFiles, link, hash, open, opens, backs, requests, files, render};
}

test('HTTP torrent confirms the actual hash for this launch without duplicating native requests', t => {
  const {h, nativeHash, link, hash, opens, requests, render} = httpTorrent(t);
  h.L.Torserver.hash({link, data:{movie:h.movie}}, () => {});
  requests[0].success({hash:'c'.repeat(40)});
  opens[0]();
  assert.equal(h.L.Torserver.hash, nativeHash);
  assert.equal(requests.length, 2);
  requests[1].success({hash:hash.toUpperCase()});
  const [picked, next] = render();
  for (const file of [picked, picked.playlist[0]]) {
    assert.equal(file.homelab_resume_at, 660);
    assert.equal(file.homelab_torrent_voice.hash, hash);
    assert.equal(file.homelab_cursor.revision,'r1');
    assert.doesNotMatch(JSON.stringify(file), /example\.test/);
  }
  assert.equal(next.homelab_resume_at, undefined);
  assert.equal(h.notices.length, 0);
});

for (const reason of ['mismatched hash','unknown hash','duplicated episode','different episode']) {
  test('HTTP torrent keeps manual selection on '+reason, t => {
    const {h, hash, opens, requests, render} = httpTorrent(t, {InfoHash:'a'.repeat(40)});
    opens[0]();
    const actual = reason === 'mismatched hash' ? 'b'.repeat(40) : hash;
    requests[0].success({hash:reason === 'unknown hash' ? 'invalid' : actual});
    const rows = render(actual, reason === 'duplicated episode' ? [7,7] : reason === 'different episode' ? [8,9] : [7,8]);
    for (const file of rows.concat(rows[0].playlist)) {
      assert.equal(file.homelab_resume_at, undefined);
      assert.equal(file.homelab_torrent_voice, undefined);
    }
    assert.equal(h.notices.filter(text => /вручную/.test(text)).length, 1);
  });
}

test('HTTP torrent ignores a late result, a superseded Back and a different render hash', t => {
  const {hash, open, opens, requests, render, backs} = httpTorrent(t);
  opens[0](); open(); opens[1]();
  requests[1].success({hash});
  requests[0].success({hash:'b'.repeat(40)});
  backs[0]();
  assert.equal(render('b'.repeat(40))[0].homelab_resume_at, undefined);
  assert.equal(render()[0].homelab_resume_at, 660);
  backs[1]();
  assert.equal(render()[0].homelab_resume_at, undefined);
});

test('HTTP torrent cancellation before the server connects restores native hash lookup', t => {
  const {h, nativeHash, backs} = httpTorrent(t);
  backs[0]();
  assert.equal(h.L.Torserver.hash, nativeHash);
});

for (const action of ['timeout','destroy','foreign wrapper']) test('HTTP hash observer cleanup: '+action, t => {
  const {h, nativeHash, backs, requests, link} = httpTorrent(t);
  const observer = h.L.Torserver.hash;
  assert.notEqual(observer, nativeHash);
  if (action === 'foreign wrapper') {
    const other = h.L.Torserver.hash = (...args) => observer(...args);
    backs[0]();
    assert.equal(h.L.Torserver.hash, other);
    h.L.Torserver.hash({link, data:{movie:h.movie}}, () => {});
    assert.equal(requests.length, 1);
  } else {
    if (action === 'timeout') h.tick(7100);
    else h.component.destroy();
    assert.equal(h.L.Torserver.hash, nativeHash);
  }
});

test('HTTP hash response cannot resume after switching profile', t => {
  const {h, hash, opens, requests, render} = httpTorrent(t);
  opens[0](); h.profile('other');
  requests[0].success({hash});
  const first = render()[0];
  assert.equal(first.homelab_resume_at, undefined);
  assert.equal(first.homelab_torrent_voice, undefined);
});

test('HTTP hash identity stays pinned after a duplicate server reply', t => {
  const {hash, opens, requests, render} = httpTorrent(t, {InfoHash:'a'.repeat(40)});
  opens[0](); requests[0].success({hash}); requests[0].success({hash:'b'.repeat(40)});
  assert.equal(render()[0].homelab_resume_at,660);
});

test('late season lookup from A cannot adopt the global hash of HTTP torrent B', t => {
  const {h, hash, nativeFiles, open, opens, requests, files, render, backs} = httpTorrent(t);
  opens[0](); requests[0].success({hash});
  const old = files();
  assert.equal(h.L.Torserver.files, nativeFiles);
  backs[0](); open(); opens[1]();
  const next = 'b'.repeat(40);
  requests[1].success({hash:next});
  const active = files(next);
  const stale = render(next, [7,8], old)[0];
  assert.equal(stale.homelab_cursor, undefined);
  assert.equal(stale.homelab_resume_at, undefined);
  assert.equal(stale.homelab_torrent_voice, undefined);
  assert.equal(render(next, [7,8], active)[0].homelab_resume_at, 660);
});

test('HTTP torrent restores the files observer on Back and ignores a different file list', t => {
  const {h, hash, nativeFiles, opens, requests, files, backs} = httpTorrent(t);
  opens[0](); requests[0].success({hash});
  files('c'.repeat(40));
  assert.notEqual(h.L.Torserver.files, nativeFiles);
  backs[0]();
  assert.equal(h.L.Torserver.files, nativeFiles);
});

for (const path of ['Series.S01E07.E08.mkv','S01E07.S01E08.mkv','Series.S01E07 & E08.mkv','Series.S01E07.SAMPLE.mkv','Trailers/S01E07.mkv','Series.S01E07.1080p.mkv']) {
  test('HTTP file disambiguation: ' + path, t => {
    const {h, hash, opens, requests, files, render} = httpTorrent(t);
    opens[0](); requests[0].success({hash});
    const stats = files();
    stats[0].path = path;
    const work = render(hash, [7,8], stats)[0], safe = path.includes('1080p');
    assert.equal(work.homelab_resume_at, safe ? 660 : undefined);
    assert.equal(!!work.homelab_torrent_voice, safe);
    assert.equal(h.notices.length, safe ? 0 : 1);
  });
}

test('Continue can look up the same HTTP hash without claiming the pending native file list', t => {
  const {h, nativeFiles, hash, opens, requests, render} = httpTorrent(t);
  opens[0](); requests[0].success({hash});
  let lookup = false;
  h.L.Torserver.files(hash, () => { lookup = true; }, () => {});
  assert.equal(lookup,true);
  assert.notEqual(h.L.Torserver.files, nativeFiles);
  assert.equal(render()[0].homelab_resume_at, 660);
  assert.equal(h.L.Torserver.files, nativeFiles);
});

test('Zetflix movie opens its own picker only after selection', async t => {
  const h = setup(t, {movie: {name: undefined, title: 'Film'}, quality: 1080});
  await h.finish('/lite/events', [{balanser: 'zetflix', name: 'Zetflix', show: true, url: '/lite/zetflix'}]);
  assert.ok(!h.requests.some(r => r.url.pathname === '/lite/zetflix'));
  assert.equal(h.rows().length, 1);
  h.fire(h.rows()[0], 'hover:enter');
  const activity = h.L.Activity.active();
  assert.equal(activity.component, 'lampac');
  assert.equal(activity.lampac_custom_select, 'zetflix');
  assert.equal(activity.homelab_provider.card, 'movie_42');
});

test('sleep recovery keeps the explicit restart through real picker refresh and provider handoff', async t => {
  const h = setup(t, {deferred: true, browse: true});
  h.syncRows([3,4].map(episode => ({position: 72, duration: 80, watched_at: episode * 1000,
    extra: JSON.stringify({card: 'tv_42', season: 2, episode})})));
  h.run('mods/HomelabSync/continue.js');
  const api = h.window.homelabContinue;
  api.recoverSeries('tv_42');
  h.choose(h.select().items[1]); h.choose(h.select().items[1]);
  api.resume(api.find('tv_42'));
  Object.assign(h.L.Activity.active().movie,h.movie);
  h.openScreen();
  await h.finish('/lite/events', [{balanser: 'one', name: 'One', show: true, url: '/lite/one'}]);
  await h.finish('/lite/one', {rch: true});
  h.fire(h.rows()[0], 'hover:enter');
  const point = h.L.Activity.active().homelab_provider;
  assert.deepEqual([point.season,point.episode,point.position],[2,3,.1]);
});

// The household's Continue store as the picker sees it: find() for one card, last() for its raw record, plus synced rows.
function watchedStore(h, {found, last, rows = []}) {
  h.window.homelabContinue = {list: () => [], find: card => found && found.card === card ? found : undefined, last: card => last && last.card === card ? last : undefined};
  h.syncRows(rows);
}
const watchedRow = (season, episode, watched_at) => ({extra: JSON.stringify({card: 'tv_42', season, episode}), watched_at, position: 100, duration: 100});

test('a series outside the capped home list opens its saved episode with its own voice', async t => {
  const h = setup(t, {deferred: true});
  watchedStore(h, {found: {card: 'tv_42', kind: 'online', online: {provider: 'one', voice: 'Studio B'}, season: 1, episode: 1, position: 700, duration: 1400}});
  h.openScreen(); h.parser[0].done({Results: []});
  assert.match(h.episodeChip().children[0].text(), /^S1 E1/);
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.pages.set('one', episodePage('Studio A', {maxquality: '1080p'})); h.pages.set('two', episodePage('Studio B', {maxquality: '720p'}));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two');
  assert.equal(voice(h.rows()[0]), 'Studio B', 'the late saved voice takes the main button');
  assert.ok(isMine(h.rows()[0]));
  assert.equal(h.rows()[0].find('.homelab-common-action').text(), 'Продолжить');
  h.component.destroy();
  watchedStore(h, {found: {card: 'tv_42', season: 3, episode: 4, position: 100, duration: 1000}});
  h.openScreen(); assert.match(h.episodeChip().children[0].text(), /^S3 E4/);
});

test('a caught-up series opens its last watched episode and voice, a new one opens S1 E1', async t => {
  const h = setup(t, {deferred: true});
  watchedStore(h, {rows: [watchedRow(3, 8, 300), watchedRow(3, 7, 200), {...watchedRow(4, 1, 900), deleted: true}, {...watchedRow(5, 5, 950), extra: JSON.stringify({card: 'tv_7', season: 5, episode: 5})}],
    last: {card: 'tv_42', kind: 'online', online: {provider: 'one', voice: 'Studio B'}, season: 3, episode: 8, position: 990, duration: 1000}});
  h.openScreen(); h.parser[0].done({Results: []});
  assert.match(h.episodeChip().children[0].text(), /^S3 E8/);
  await h.finish('/lite/events', twoProviders.slice(0, 1));
  h.pages.set('one', episodePage('Studio B', {season: 3, episode: 8}));
  await h.finish('/lite/one', 'one');
  assert.ok(isMine(h.rows()[0]));
  assert.equal(h.rows()[0].find('.homelab-common-action').text(), 'Смотреть', 'a finished episode starts over');
  h.component.destroy(); watchedStore(h, {rows: []});
  h.openScreen(); assert.match(h.episodeChip().children[0].text(), /^S1 E1/);
});

test('the saved provider wins inside its voice even when it answers last', async t => {
  const h = setup(t, {watching: {card: 'tv_42', kind: 'online', online: {provider: 'two', voice: 'Studio A'}, season: 1, episode: 1, position: 700, duration: 1400}}), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.provider); return true; }};
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.pages.set('one', episodePage('Studio A', {maxquality: '1080p'})); h.pages.set('two', episodePage('Studio A', {maxquality: '720p'}));
  await h.finish('/lite/one', 'one'); h.fire(h.rows()[0], 'hover:hover'); await h.finish('/lite/two', 'two');
  chooseSuggested(h, h.rows()[0]);
  assert.deepEqual(picked, ['two']);
});

test('the chevron is a separate 40px target that lists the sources instead of playing', async t => {
  const h = await grouped(t), row = h.rows()[1];
  h.window.HomelabOnlineResume = {select() { assert.fail('unexpected playback'); }};
  let stopped = false;
  row.find('.homelab-common-disclosure').events.click[0]({stopPropagation() { stopped = true; }});
  assert.ok(stopped); assert.equal(h.L.Controller.enabled().name, 'homelab_common_pick');
  const css = fs.readFileSync(path.join(__dirname, '../plugins/common-sources.js'), 'utf8');
  assert.match(css, /\.homelab-common-disclosure\{[^}]*min-width:40px;min-height:40px/);
  assert.doesNotMatch(css, /is-hero \.homelab-common-disclosure\{min-width/);
});

test('OK on indistinguishable files opens the list instead of guessing', async t => {
  const h = setup(t);
  h.window.HomelabOnlineResume = {select() { assert.fail('unexpected playback'); }};
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 1));
  const one = {method: 'call', text: '1 серия', voice_name: 'Studio A', season: 1, episode: 1};
  h.pages.set('one', {'.videos__item': [{...one, url: '/a'}, {...one, url: '/b'}]});
  await h.finish('/lite/one', 'one');
  assert.equal(h.rows()[0].find('.homelab-common-action').text(), 'Выбрать источник');
  h.fire(h.rows()[0], 'hover:enter');
  assert.equal(h.L.Controller.enabled().name, 'homelab_common_pick');
});

test('the badge shows the profile default that will play and mentions the better picture; a chosen 4K plays 4K', async t => {
  const h = setup(t, {deferred: true}), quality = [];
  h.L.Storage.set('video_quality_default', '1080');
  h.window.HomelabOnlineResume = {select: (...args) => { quality.push(args[3]); return true; }};
  h.openScreen();
  h.parser[0].done({Results: [{Title: 'Series S01 2160p', Link: 'magnet:a', Seeders: 20, info: {voices: ['Torrent Voice']}}]});
  await h.finish('/lite/events', twoProviders);
  h.pages.set('one', episodePage('Studio A', {method: 'play', quality: {'2160p': '/u', '1080p': '/f'}}));
  h.pages.set('two', episodePage('Studio B', {method: 'play', quality: {'2160p': '/u', '720p': '/h'}}));
  h.pages.set('three', episodePage('Studio C', {method: 'play', quality: {'720p': '/h'}}));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two'); await h.finish('/lite/three', 'three');
  const row = name => h.rows().find(tile => voice(tile) === name), badge = name => row(name).find('.homelab-common-q').text();
  assert.equal(badge('Studio A'), '1080p'); assert.match(row('Studio A').find('.homelab-common-details').text(), /есть 4K/);
  assert.equal(badge('Studio B'), '4K', 'without a 1080p stream Lampa plays the best one');
  assert.doesNotMatch(row('Studio B').find('.homelab-common-details').text(), /есть/);
  assert.equal(badge('Studio C'), '720p');
  openSources(h, row('Studio A'));
  assert.match(h.detail().find('.homelab-common-reliability').text(), /есть 4K/);
  h.L.Controller.controllers.homelab_common_pick.back();
  h.fire(h.component.render()[0].querySelectorAll('.homelab-common-section')[0], 'hover:enter');
  assert.equal(badge('Torrent Voice'), '4K', 'torrents have no profile default');
  h.fire(parametersButton(h), 'hover:enter'); h.toSetting('Качество');
  h.L.Controller.controllers.homelab_common_settings.right(); h.L.Controller.controllers.homelab_common_settings.back();
  assert.equal(badge('Studio A'), '4K');
  h.fire(row('Studio A'), 'hover:enter'); assert.deepEqual(quality, [2160]);
});

for (const failed of [true, false]) test('manual refresh keeps the rows on screen until answers arrive, failed=' + failed, async t => {
  const h = await grouped(t);
  h.fire(parametersButton(h), 'hover:enter');
  const refresh = h.component.render()[0].querySelectorAll('.homelab-common-setting').concat(h.component.render()[0].querySelectorAll('.selector')).find(node => /Обновить поиск/.test(node.text()) || /Обновить поиск/.test(node.content || ''));
  assert.ok(refresh); h.fire(refresh, 'hover:enter'); h.tick(150);
  assert.equal(h.parser.length, 2, 'a new search runs');
  assert.deepEqual(h.rows().map(voice), ['Studio A', 'Studio B'], 'nothing disappears meanwhile');
  if (failed) {
    h.parser[1].fail(); await h.finish('/lite/events', 'broken');
    h.tick(95000); await flush(); h.tick(200);
    assert.deepEqual(h.rows().map(voice), ['Studio A', 'Studio B'], 'a failed refresh loses nothing');
  } else {
    h.parser[1].done({Results: []}); await h.finish('/lite/events', twoProviders.slice(2));
    await h.finish('/lite/three', 'three');
    assert.deepEqual(h.rows().map(voice), ['Studio B'], 'a complete answer replaces the old list');
  }
});

test('a failed search is named and offers a focused retry button', async t => {
  const h = setup(t);
  h.parser[0].fail(); await h.finish('/lite/events', 'broken'); h.tick(95000); await flush(); h.tick(200);
  const root = h.component.render()[0];
  assert.equal(root.querySelectorAll('.homelab-common-empty-title')[0].text(), 'Не удалось выполнить поиск');
  const retry = root.querySelectorAll('.homelab-common-retry')[0];
  assert.ok(retry); assert.equal(h.focused(), retry);
  h.fire(retry, 'hover:enter'); h.tick(150);
  assert.equal(h.parser.length, 2);
});

test('texts carry no remote-only instructions and landscape phones keep the status line', () => {
  const css = fs.readFileSync(path.join(__dirname, '../plugins/common-sources.js'), 'utf8');
  assert.doesNotMatch(css, /\(→\)|Нажмите →|→ Повторить|→ Определить/);
  assert.doesNotMatch(css, /homelab-common-footer\{display:none\}/);
  assert.doesNotMatch(css, /'[^'\n]*Общий[^'\n]*'/);
  assert.match(css, /Все источники/);
});

function refreshSearch(h) {
  h.fire(parametersButton(h), 'hover:enter');
  h.fire(h.component.render()[0].querySelectorAll('.selector').find(node => /Обновить поиск/.test(node.text()) || /Обновить поиск/.test(node.content || '')), 'hover:enter');
  h.tick(150);
}

test('a refresh checks the new row, not the old one it replaces', async t => {
  const h = setup(t);
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 1));
  h.pages.set('one', episodePage('Studio A')); await h.finish('/lite/one', 'one');
  const checks = () => h.requests.filter(job => job.url.pathname === '/lite/x/video').length;
  assert.equal(checks(), 1);
  refreshSearch(h); h.tick(700); await flush();
  assert.equal(checks(), 1, 'an old row is not checked while its replacement is on the way');
  h.parser[1].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 1)); await h.finish('/lite/one', 'one'); h.tick(700); await flush();
  assert.equal(checks(), 2, 'the replacement is checked');
});

test('a refresh keeps the rows of a provider that did not answer', async t => {
  const h = await grouped(t);
  refreshSearch(h); h.parser[1].done({Results: []});
  await h.finish('/lite/events', twoProviders);
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two');
  assert.ok(h.requests.some(job => job.url.pathname === '/lite/three' && !job.finished));
  for (let i = 0; i < 4; i++) { h.tick(9000); await flush(); }
  h.tick(200);
  assert.doesNotMatch(h.status(), /Ищу/);
  assert.deepEqual(h.rows().map(voice).slice(0, 2), ['Studio A', 'Studio B']);
});

for (const doubtful of [true, false]) test('a doubtful quality claim does not take the ready button, doubtful=' + doubtful, async t => {
  const h = setup(t, {facts: {load: async () => ({}), fact: () => null, doubtful: (data, provider) => doubtful && provider === 'two'}});
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.pages.set('one', episodePage('Studio A', {method: 'play', quality: {'1080p': '/m'}}));
  h.pages.set('two', episodePage('Studio B', {method: 'play', quality: {'2160p': '/m'}}));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two');
  assert.equal(voice(h.rows()[0]), doubtful ? 'Studio A' : 'Studio B');
});

test('voice labels show the studio first and keep names without one', async t => {
  const h = setup(t), label = h.window.HomelabSources.voiceLabel;
  for (const [raw, shown] of [
    ['Профессиональный многоголосый (Русский) NewComers', 'NewComers · Многоголосый'],
    ['Дублированный (Русский) IronVoice', 'IronVoice · Дубляж'],
    ['Дублированный (Украинский) Так Треба Продакшн', 'Так Треба Продакшн · Дубляж · UK'],
    ['Авторский Юрий Сербин', 'Юрий Сербин · Авторский'],
    ['Многоголосый (NewComers)', 'NewComers · Многоголосый'],
    ['Профессиональный многоголосый HDRezka', 'HDRezka · Многоголосый'],
    ['Профессиональный многоголосый', 'Многоголосый'], ['Дублированный (Украинский)', 'Дубляж · Украинский'],
    ['NewComers', 'NewComers'], ['Studio A', 'Studio A'], ['Озвучка источника', 'Озвучка источника'], ['', ''],
  ]) assert.equal(label(raw), shown);
});

test('the studio leads in the row, the side panel and the phone sheet while the provider gets the raw voice', async t => {
  const raw = 'Профессиональный многоголосый (Русский) NewComers', h = setup(t), picked = [];
  h.window.HomelabOnlineResume = {select: row => { picked.push(row.identityVoice); return true; }};
  h.parser[0].done({Results: []});
  await h.finish('/lite/events', twoProviders.slice(0, 2));
  h.pages.set('one', episodePage(raw)); h.pages.set('two', episodePage('NewComers'));
  await h.finish('/lite/one', 'one'); await h.finish('/lite/two', 'two');
  assert.equal(h.rows().length, 1, 'grouping still uses the voice itself');
  assert.equal(voice(h.rows()[0]), 'NewComers · Многоголосый');
  openSources(h); assert.equal(h.detail().find('.homelab-common-detail-voice').text(), 'NewComers · Многоголосый');
  h.L.Controller.controllers.homelab_common_pick.back();
  h.fire(h.rows()[0], 'hover:long'); assert.match(h.select().title, /· NewComers · Многоголосый$/); h.select().onBack();
  h.fire(parametersButton(h), 'hover:enter'); h.toSetting('Показывать');
  h.L.Controller.controllers.homelab_common_settings.right(); h.L.Controller.controllers.homelab_common_settings.back();
  assert.deepEqual(h.rows().map(voice).sort(), ['NewComers', 'NewComers · Многоголосый']);
  h.fire(h.rows().find(row => /Многоголосый/.test(voice(row))), 'hover:enter');
  assert.deepEqual(picked, [raw]);
});

for (const scenario of ['retry button', 'parameters', 'viewer moved']) test('results after a repeated failed search take the focus unless the viewer moved: ' + scenario, async t => {
  const h = setup(t);
  h.parser[0].fail(); await h.finish('/lite/events', 'broken'); h.tick(200);
  if (scenario === 'parameters') refreshSearch(h);
  else h.fire(h.component.render()[0].querySelectorAll('.homelab-common-retry')[0], 'hover:enter');
  h.tick(150);
  if (scenario === 'viewer moved') h.L.Controller.controllers.content.up();
  const before = h.focused();
  h.parser[1].done({Results: []}); await h.finish('/lite/events', twoProviders.slice(0, 1));
  h.pages.set('one', episodePage('Studio A')); await h.finish('/lite/one', 'one');
  assert.equal(h.rows()[0].find('.homelab-common-action').text(), 'Смотреть');
  assert.equal(h.focused(), scenario === 'viewer moved' ? before : h.rows()[0]);
});

for (const next of [true, false]) test('the timing remark belongs to another version of the same episode, next=' + next, t => {
  const h = setup(t, {recovery: {voice: 'Studio A', next}});
  assert.equal(h.component.render()[0].querySelectorAll('.homelab-common-recovery-note').length, next ? 0 : 1);
});

test('the main row details use the whole width up to the quality badge', () => {
  const css = fs.readFileSync(path.join(__dirname, '../plugins/common-sources.js'), 'utf8');
  assert.match(css, /is-hero \.homelab-common-line\{[^}]*max-width:none\}/);
});

test('the picture runs under the transparent header of Lampa', () => {
  // The screen clips its content below the header; only a fixed layer gets past that.
  const source = fs.readFileSync(path.join(__dirname, '../plugins/common-sources.js'), 'utf8');
  assert.match(source, /homelab-common>\.homelab-common-art\{position:fixed;left:0;top:0;/);
  assert.match(source, /\.homelab-common:before\{content:"";position:fixed;/, 'an opaque base while the picture is dimmed');
});
