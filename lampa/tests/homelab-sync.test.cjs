const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const root = path.join(__dirname, '../mods/HomelabSync');
const core = fs.readFileSync(path.join(root, 'plugin.js'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'history.js'), 'utf8');
function bus() {
  const handlers = {};
  return { follow(name, fn) { (handlers[name] ||= []).push(fn); }, emit(name, data) { (handlers[name] || []).forEach(fn => fn(data)); } };
}
function harness({ screen = false, missingApi = false } = {}) {
  let now = 100000, readCount = 0, refreshCount = 0, cacheReads = 0, timerId = 0, selection, comp, built, menu, historyCalls = 0;
  let totalPages = 1, events = [], cubCards = [{ id: 42, name: 'Test', original_name: 'Test', watch_history: { watched_at: 1000 } }];
  const requests = [], timers = new Map(), storage = {}, components = {};
  const timelineEvents = bus(), activityEvents = bus(), changes = bus(), selectEvents = bus();
  const account = { Permit: { access: true, sync: true, account: { id: 33, profile: { id: 1, main: true } } }, Api: {
    watchHistory(params, done) { done({ results: cubCards, total_pages: totalPages }); },
    watchHistoryCard(key, done) { historyCalls++; done(events.slice()); }
  } };
  const label = text => { if (text && typeof text === 'object') { if (!text.append) Object.assign(text, label('')); return text; } const node = { value: typeof text === 'string' && text[0] !== '<' ? text : '', html: typeof text === 'string' ? text : '', classes: new Set(typeof text === 'string' ? (/class="([^"]*)"/.exec(text) || ['', ''])[1].split(' ').filter(Boolean) : []), children: [], styles: {}, found: {},
    text(v) { this.value = v; return this; }, attr() { return this; }, addClass(name) { this.classes.add(name); return this; }, toggleClass(name, on) { on ? this.classes.add(name) : this.classes.delete(name); return this; },
    append(child) { this.children.push(child); return this; }, css(name, v) { this.styles[name] = v; return this; }, find(selector) { return this.found[selector] ||= label(''); } }; return node; };
  const L = {
    Account: account, Utils: { secondsToTimeHuman: n => String(n), cardImgBackground() {} }, Noty: { show() {} },
    Storage: { get: (key, fallback) => key in storage ? storage[key] : fallback, cache: (key, n, fallback) => { cacheReads++; return storage[key] || fallback; }, set: (key, data) => { storage[key] = data; }, listener: changes },
    Reguest: function () {
      this.timeout = n => assert.equal(n, 10000);
      this.clear = () => {};
      this.silent = (url, done, fail) => requests.push({ url, done, fail });
    },
    Timeline: { filename: () => 'file_view' + (account.Permit.sync ? '_' + account.Permit.account.profile.id : ''), listener: timelineEvents,
      read() { readCount++; timelineEvents.emit('read', {}); }, update() { assert.fail('received progress must not echo writes'); } },
    Player: { opened: () => false, listener: bus() }, PlayerVideo: { listener: bus() }, Listener: activityEvents,
    Component: { add(name, value) { components[name] = value; } },
    Maker: { make() {
      const body = {style: {}, children: []};
      const component = {
        body, html: {style: {}}, render() { return this.html; },
        use(hooks) { this.hooks = hooks; },
        build(data) { built = data; },
        empty() { body.children.push('empty'); }
      };
      return comp = component;
    } },
    Menu: { addButton(svg, name, action) { menu = action; return label(); } },
    Activity: { own: () => true, refresh() { assert.fail('global refresh may affect another slide'); }, push() {} }, Controller: { toggle() {} },
    Select: { listener: selectEvents, opened: () => Boolean(selection), closeAll() { selection = null; }, show(value) { selection = value; selectEvents.emit('fullshow', { active: value }); } },
    Background: { change() {} }, Router: { call() {} },
    Api: { sources: { tmdb: { get(method, params, done) { done({ id: 43, name: 'Metadata', original_name: 'Metadata' }); } } } }
  };
  if (missingApi) delete L.Timeline.read;
  const context = { console: { warn() {} }, Date: class extends Date { static now() { return now; } }, document: { hidden: false, addEventListener(name, fn) { activityEvents.follow(name, fn); } },
    setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); }, setInterval() {}, $: label,
    window: { appready: true, Lampa: L, $: label, homelabSyncConfig: { version: 1, url: 'https://test.invalid', uid: 'synthetic', token: '' }, addEventListener(name, fn) { activityEvents.follow(name, fn); } }
  };
  vm.runInNewContext(core, context);
  if (screen) vm.runInNewContext(ui, context);
  return {
    L, storage, requests, sync: context.window.HomelabSync, timelineEvents, changes, context, events: activityEvents,
    get reads() { return readCount; }, get refreshes() { return refreshCount; },
    pages(value) { totalPages = value; }, get selection() { return selection; }, get built() { return built; }, get historyCalls() { return historyCalls; },
    advance(n) { now += n; }, get cacheReads() { return cacheReads; },
    flush() { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); },
    pull(done) { now += 10001; context.window.HomelabSync.pull(done); }, historyEvents(value) { events = value; }, cards(value) { cubCards = value; },
    start(configure) {
      const component = new components.homelab_history({});
      // Lampa attaches ActivitySlide after the component constructor returns.
      component.activity = {refresh() { this.waiting = true; if (L.Activity.own(component)) refreshCount++; }};
      if (configure) configure(component);
      component.hooks.onCreate.call(component);
      return component;
    },
    open(card) { now += 10001; let hooks; comp.hooks.onInstance({ use(value) { hooks = value; } }, card); hooks.onEnter(); },
    resolve(rows, index = requests.length - 1, extra = {}) { requests[index].done({ rows, ...extra }); }
  };
}
function row(episode, extra = {}) {
  return { hash: String(episode), card: '42_tv', position: 900, duration: 1000, percent: 90, watched_at: 3000,
    extra: JSON.stringify({ card: 'tv_42', season: 1, episode }), ...extra };
}

test('loads all episodes and repairs both older native import paths without echoing writes', () => {
  const h = harness();
  h.pull(); h.resolve(Array.from({ length: 20 }, (_, i) => row(i + 1)));
  assert.equal(Object.keys(h.storage.file_view_1).length, 20);
  for (const event of ['read', 'update']) {
    h.storage.file_view_1['20'] = { updated: 1000, percent: 0 };
    h.timelineEvents.emit(event, {}); h.flush();
    assert.equal(h.storage.file_view_1['20'].percent, 90);
    assert.equal(h.storage.file_view_1['20'].episode, 20);
  }
  h.storage.file_view_1['20'] = { updated: 4000, percent: 10 };
  h.timelineEvents.emit('read', {}); h.flush();
  assert.equal(h.storage.file_view_1['20'].percent, 10, 'newer local playback wins');
});

test('late responses do not cross profiles, request failures retry, tombstones clear progress', () => {
  const h = harness(); h.pull();
  h.L.Account.Permit.account.profile = { id: 2, main: false };
  h.resolve([row(1)]);
  assert.equal(h.sync.rows().length, 0);
  h.pull(); assert.match(h.requests.at(-1).url, /profile_id=2/);
  h.requests.at(-1).fail(); h.pull(); h.resolve([row(1)]);
  h.pull(); h.resolve([row(1, { deleted: true, watched_at: 4000 })]);
  assert.equal(h.storage.file_view_2['1'].percent, 0);
  assert.equal(h.storage.file_view_2['1'].duration, 1000);
});

test('missing APIs disable only this extension, and token/identity values are encoded', () => {
  assert.equal(harness({ missingApi: true }).sync, undefined);
  const h = harness(); h.L.Account.Permit.sync = false;
  h.storage.lampac_profile_id = 'test & profile'; h.pull();
  assert.match(h.requests[0].url, /profile_id=test%20%26%20profile/);
});

test('own history screen updates a still-open panel and refetches CUB rewatches without a pull loop', () => {
  const h = harness({ screen: true }); h.start();
  h.resolve(Array.from({ length: 20 }, (_, i) => row(i + 1)));
  assert.equal(h.built.results[0].homelab_summary, 'Серии: 20');
  h.open(h.built.results[0]); h.resolve([row(20)]);
  assert.equal(h.selection.items[0].html.value, 'Серии: 1');
  const requests = h.requests.length, before = h.historyCalls;
  h.historyEvents([{ season: 1, episode: 20, watched_at: 5000 }, { season: 1, episode: 20, watched_at: 4000 }]);
  h.pull(); h.resolve([row(20)]);
  assert.equal(h.requests.length, requests + 1, 'panel repaint must not pull recursively');
  assert.ok(h.historyCalls > before, 'CUB event history is fetched again');
  assert.equal(h.selection.items.length, 5, 'two rewatches remain separate events under one day header');
  assert.equal(h.selection.items[2].separator, true); assert.equal(h.selection.items[2].title, 'Сегодня');
});

test('unchanged history keeps the open selector, including on an equivalent CUB response', () => {
  const h = harness({ screen: true }); h.start(); h.resolve([row(1)]);
  h.historyEvents([{season: 1, episode: 1, watched_at: 3000}]);
  h.open(h.built.results[0]); h.resolve([row(1)]);
  const original = h.selection, calls = h.historyCalls;
  h.historyEvents([{episode: 1, season: 1, watched_at: 3000, ignored: true}]);
  h.pull(); h.resolve([row(1)]);
  assert.ok(h.historyCalls > calls);
  assert.ok(h.selection === original, 'same panel and focused nodes');
  h.pull(); h.resolve([row(1, {position: 400, percent: 40, watched_at: 6000})]);
  assert.ok(h.selection !== original, 'progress still updates on the same episode');
});

test('a stable history selector resumes from the latest position, even if the label is unchanged', () => {
  const h = harness({ screen: true });
  let position = 123, resumed;
  h.context.window.homelabContinue = {list: () => [{card: 'tv_42', season: 1, episode: 1, position}], resume: item => { resumed = item; }};
  h.start(); h.resolve([row(1)]); h.open(h.built.results[0]); h.resolve([row(1)]);
  const original = h.selection;
  position = 234; h.pull(); h.resolve([row(1)]);
  assert.ok(h.selection === original);
  original.onSelect(original.items.find(item => item.resume));
  assert.equal(resumed.position, 234);
});

for (const sync of [true, false]) test('profile switch hides history with CUB sync ' + sync, () => {
  const h = harness({ screen: true });
  h.L.Account.Permit.sync = sync;
  const comp = h.start(); h.resolve([row(1)]);
  const url = h.sync.url('/homelab-sync/resume/v2'), scope = h.sync.scope();
  h.open(h.built.results[0]); h.resolve([row(1)]);
  assert.ok(h.selection);
  h.L.Account.Permit.account.profile = { id: 2, main: false };
  h.changes.emit('change', { name: 'account' });
  assert.equal(h.sync.rows().length, 0);
  assert.equal(h.selection, null);
  assert.notEqual(h.sync.scope(), scope);
  if (!sync) assert.equal(h.sync.url('/homelab-sync/resume/v2'), url, 'Lampac routing stays unchanged');
  assert.equal(comp.body.style.display, 'none');
  assert.equal(h.refreshes, 1);
});

function switchProfile(h, id) {
  h.L.Account.Permit.account.profile = {id, main: id === 1};
  h.changes.emit('change', {name: 'account'});
}

for (const missing of ['body', 'style', 'activity', 'refresh', 'throwing refresh']) {
  test('incompatible history ' + missing + ' cannot leak cards or interrupt profile notifications', () => {
    const h = harness({screen: true});
    const comp = h.start(component => {
      if (missing === 'body') delete component.body;
      if (missing === 'style') delete component.body.style;
      if (missing === 'activity') delete component.activity;
      if (missing === 'refresh') delete component.activity.refresh;
      if (missing === 'throwing refresh') component.activity.refresh = () => { throw Error('unsupported'); };
    });
    h.resolve([row(1)]);
    let notified = 0;
    h.sync.subscribe(() => notified++);
    switchProfile(h, 2);
    assert.equal(notified, 1);
    assert.equal((comp.body?.style || comp.html.style).display, 'none');
  });
}

test('a read-only category style falls back to hiding the rendered root', () => {
  const h = harness({screen: true});
  const comp = h.start(); h.resolve([row(1)]);
  Object.freeze(comp.body.style);
  let notified = 0;
  h.sync.subscribe(() => notified++);
  switchProfile(h, 2);
  assert.equal(notified, 1);
  assert.equal(comp.html.style.display, 'none');
  assert.equal(h.refreshes, 1);
});

test('history never loads private data when no hideable container is available', () => {
  const h = harness({screen: true});
  h.start(component => { delete component.body; delete component.render; delete component.html; });
  assert.equal(h.requests.length, 0);
  switchProfile(h, 2);
});

test('returning to a profile cannot revive a previous dump or subscribe to its pending request', () => {
  const h = harness({screen: true}); h.start();
  switchProfile(h, 2); switchProfile(h, 1);
  h.start(); h.resolve([row(1)], 0);
  assert.equal(h.sync.rows().length, 0);
  assert.equal(h.requests.length, 2);
  h.resolve([row(2)], 1);
  assert.equal(h.sync.rows()[0].hash, '2');
});

test('a retained inactive history drops stale pagination and card actions even after switching back', () => {
  const h = harness({screen: true}); h.pages(2);
  const comp = h.start(); h.resolve([row(1)]);
  let actions, late;
  const node = {};
  comp.hooks.onInstance({use(value) { actions = value; }}, h.built.results[0]);
  actions.onCreate.call({render: () => node});
  h.L.Account.Api.watchHistory = (_, done) => { late = done; };
  comp.hooks.onNext(() => assert.fail('obsolete page'), () => {});
  h.L.Activity.own = () => false;
  switchProfile(h, 2);
  assert.equal(comp.activity.waiting, true, 'this slide refreshes on its next start');
  assert.equal(comp.body.style.display, 'none');
  assert.equal(h.refreshes, 0, 'unrelated activity stays open');
  switchProfile(h, 1); late({results: [{id: 111, watch_history: {}}]});
  actions.onEnter();
  assert.equal(h.requests.length, 1);
});

test('queued and virtualized cards appended after a switch stay hidden in the old category', () => {
  const h = harness({screen: true});
  const comp = h.start(); h.resolve([row(1)]);
  const old = h.built.results[0];
  switchProfile(h, 2);
  // Native Next drains chunks after scrolling. Creation precedes fragment insertion.
  for (let i = 0; i < 6; i++) {
    let actions;
    const node = {};
    comp.hooks.onInstance({use(value) { actions = value; }}, old);
    actions.onCreate.call({render: () => node});
    comp.body.children.push(node);
  }
  comp.body.children.push({poster: old.name}); // A virtual page is reattached.
  assert.equal(comp.body.style.display, 'none');
});

test('same profile id in another CUB account invalidates history even with fixed Lampac routing', () => {
  const h = harness({screen: true});
  h.storage.lampac_profile_id = 'fixed';
  const comp = h.start(); h.resolve([row(1)]);
  const url = h.sync.url('/homelab-sync/resume/v2');
  h.L.Account.Permit.account.id = 44;
  switchProfile(h, 1);
  assert.equal(h.sync.url('/homelab-sync/resume/v2'), url);
  assert.equal(h.sync.rows().length, 0);
  assert.equal(comp.body.style.display, 'none');
});

test('destroying a retained history cannot close the next profile’s panel', () => {
  const h = harness({screen: true});
  const old = h.start(); h.resolve([row(1)]);
  switchProfile(h, 2);
  h.start(); h.resolve([row(2)]);
  h.open(h.built.results[0]); h.resolve([row(2)]);
  assert.ok(h.selection);
  old.hooks.onDestroy();
  assert.ok(h.selection);
});

test('a stale metadata response cannot start more requests or rebuild a new history', () => {
  const h = harness({screen: true}), pending = [];
  h.L.Account.Api.watchHistory = (_, done) => done({results: Array.from({length: 6}, (_, i) => ({id: i + 1}))});
  h.L.Api.sources.tmdb.get = (_, params, done) => pending.push(done);
  h.start(); h.resolve([]);
  assert.equal(pending.length, 4);
  switchProfile(h, 2); switchProfile(h, 1);
  pending[0]({title: 'old'});
  assert.equal(pending.length, 4);
});

test('CUB-only episodes contribute to the card and panel count without duplicating rewatches', () => {
  const h = harness({ screen: true });
  h.cards([{ id: 42, name: 'Test', original_name: 'Test', watch_history: { episodes: [{ season: 1, episode: 1 }] } }]);
  h.historyEvents([{ season: 1, episode: 1, watched_at: 5000 }, { season: 1, episode: 1, watched_at: 4000 }]);
  h.start(); h.resolve([]);
  assert.equal(h.built.results[0].homelab_summary, 'Серии: 1');
  h.open(h.built.results[0]); h.resolve([]);
  assert.equal(h.selection.items[0].html.value, 'Серии: 1');
  assert.equal(h.selection.items.length, 5);
});

test('an unchanged poll on page two does not reset pagination', () => {
  const h = harness({ screen: true }); h.pages(2);
  const comp = h.start(); h.resolve([row(1)]);
  h.cards([{ id: 43, name: 'Second', original_name: 'Second' }]);
  comp.hooks.onNext(() => {}, () => assert.fail('next page failed'));
  h.pull(); h.resolve([row(1)]);
  assert.equal(h.refreshes, 0);
});

test('a legacy hash shared by different cards is not imported ambiguously into native storage', () => {
  const h = harness();
  h.storage.file_view_1 = { '1': { percent: 50, updated: 1000 } };
  h.pull(); h.resolve([row(1), row(2, { hash: '1', card: '43_tv', extra: JSON.stringify({ card: 'tv_43', season: 1, episode: 2 }) })]);
  assert.equal(h.sync.rows().length, 2, 'own history retains both canonical cards');
  assert.equal(h.storage.file_view_1['1'].percent, 50, 'native hash collision must not select an arbitrary card');
});

test('network failures mark cached panels stale and a successful retry clears that status', () => {
  const h = harness({ screen: true }); h.start(); h.resolve([row(1)]);
  h.open(h.built.results[0]); h.resolve([row(1)]);
  h.pull(); h.requests.at(-1).fail();
  assert.equal(h.sync.error(), 'network');
  assert.match(h.selection.items[0].html.value, /Прогресс не обновлён/);
  h.pull(); h.resolve([row(1)]);
  assert.equal(h.sync.error(), '');
});

test('a collision with a card found only in native storage is also preserved', () => {
  const h = harness();
  h.storage.file_view_1 = { '1': { card: 'tv_99', percent: 50, updated: 1000 } };
  h.pull(); h.resolve([row(1)]);
  assert.equal(h.sync.rows().length, 1);
  assert.equal(h.storage.file_view_1['1'].card, 'tv_99');
  assert.equal(h.storage.file_view_1['1'].percent, 50);
});

test('an initial network failure does not create an activity refresh retry loop', () => {
  const h = harness({ screen: true }); h.start(); h.requests[0].fail();
  assert.equal(h.refreshes, 0);
  assert.equal(h.requests.length, 1);
});

test('callers within the freshness window share one dump instead of issuing a request each', () => {
  const h = harness(); let calls = 0;
  h.sync.pull(() => calls++); h.resolve([row(1)]);
  h.sync.pull(() => calls++); h.sync.pull(() => calls++);
  assert.equal(h.requests.length, 1); assert.equal(calls, 3);
  h.advance(10001); h.sync.pull(); assert.equal(h.requests.length, 2);
});

test('after a versioned dump, polls use the incremental changelog and merge without dropping rows', () => {
  const h = harness();
  h.sync.pull(); h.resolve([row(1), row(2)], 0, { version: 5 });
  h.pull(); assert.match(h.requests[1].url, /\/timecode\/changelog\?since=5&uid=synthetic$/);
  h.resolve([row(2, { position: 950, watched_at: 4000 })], 1, { version: 7, truncated: true });
  assert.match(h.requests[2].url, /since=7/, 'a truncated page continues within the same pull');
  h.resolve([row(3)], 2, { version: 8 });
  assert.deepEqual(Array.from(h.sync.rows(), value => value.hash + ':' + value.position), ['1:900', '2:950', '3:900']);
});

test('a web row that gains a native identity is replaced, not duplicated', () => {
  const h = harness();
  h.sync.pull(); h.resolve([row(1)], 0, { version: 5 });
  h.pull(); h.resolve([row(1, { id: 'tv-42-s1e1', watched_at: 4000 })], 1, { version: 6 });
  assert.equal(h.sync.rows().length, 1); assert.equal(h.sync.rows()[0].id, 'tv-42-s1e1');
});

test('a Lampac without a changelog falls back to full dumps for the rest of the session', () => {
  const h = harness();
  h.sync.pull(); h.resolve([row(1)], 0, { version: 5 });
  h.pull(); h.requests[1].done(undefined);
  assert.match(h.requests[2].url, /\/timecode\/dump\?/);
  h.resolve([row(1), row(2)], 2, { version: 6 });
  assert.equal(h.sync.rows().length, 2);
  h.pull(); assert.match(h.requests[3].url, /\/timecode\/dump\?/);
});

test('a burst of native timeline events repairs storage once', () => {
  const h = harness();
  h.sync.pull(); h.resolve([row(1)]);
  const before = h.cacheReads;
  for (let i = 0; i < 25; i++) h.timelineEvents.emit('update', {});
  h.flush();
  assert.equal(h.cacheReads - before, 1);
});

test('background polls repaint visible history progress in place without rebuilding the screen', () => {
  const h = harness({ screen: true }); const comp = h.start(); h.resolve([row(1)]);
  let item, hooks; comp.hooks.onInstance({ render: () => ({}), use(value) { hooks = value; } }, h.built.results[0]);
  item = { render() { return {}; } }; hooks.onCreate.call(item);
  h.pull(); h.resolve([row(1), row(2)]);
  assert.equal(h.refreshes, 0, 'no Activity.refresh: focus and scroll are retained');
  assert.equal(h.built.results[0].homelab_summary, 'Серии: 2');
});

test('an unknown changelog route (HTTP 404) falls back to full dumps instead of failing as offline', () => {
  const h = harness();
  h.sync.pull(); h.resolve([row(1)], 0, { version: 5 });
  h.pull(); h.requests[1].fail({ status: 404 }, 'error');
  assert.equal(h.requests.length, 3); assert.match(h.requests[2].url, /\/timecode\/dump\?/);
  h.resolve([row(1), row(2)], 2, { version: 6 });
  assert.equal(h.sync.rows().length, 2); assert.equal(h.sync.error(), '');
});

test('history cards and panel events show the same progress wording as Continue, grouped by day', () => {
  const h = harness({ screen: true }); const comp = h.start();
  h.resolve([row(1), row(2, { position: 280, duration: 1000, watched_at: 99000 })]);
  const card = h.built.results[0];
  let hooks; comp.hooks.onInstance({ use(value) { hooks = value; } }, card);
  const node = {}, item = { render() { return node; } };
  hooks.onCreate.call(item);
  const [line, when] = node.children, bar = node.find('.card__view');
  assert.equal(line.value, 'С1 · Е2 · осталось 12 мин');
  assert.equal(when.value, 'Серии: 2 · только что');
  assert.equal(bar.children[0].find('div').styles.width, '28%');
  h.historyEvents([{ season: 1, episode: 2, watched_at: 99000 }, { season: 1, episode: 1, watched_at: 100000 - 86400000 }]);
  h.open(card); h.resolve([row(1, { watched_at: 1000 }), row(2, { position: 280, duration: 1000, watched_at: 99000 })]);
  const items = h.selection.items;
  const separators = [...items].filter(entry => entry.separator).map(entry => entry.title);
  assert.deepEqual(separators, ['Сегодня', 'Вчера']);
  const events = [...items].filter(entry => entry.html && entry.html.classes.has('homelab-history-event'));
  assert.equal(events[0].html.children[1].value, 'Осталось 12 мин');
  assert.equal(events[0].html.children[2].find('div').styles.width, '28%');
  assert.ok(events[1].html.classes.has('homelab-history-event--watched'));
});

test('playback progress is saved on a lasting pause, when hidden and every 30 s while it moves, never after close', () => {
  const h = harness(), saves = [], video = { paused: true };
  h.L.PlayerVideo.video = () => video;
  const timeline = { time: 100, percent: 10, duration: 1000, handler: (percent, time, duration) => saves.push([percent, time, duration]) };
  h.L.Player.listener.emit('start', { timeline });
  h.L.PlayerVideo.listener.emit('pause'); h.flush();
  assert.deepEqual(saves, [], 'the stored position is not written again before playback restores it');
  timeline.time = 160; h.flush(); assert.deepEqual(saves, [[10, 160, 1000]], 'the 30 s tick');
  h.flush(); assert.equal(saves.length, 1, 'a paused position is not written again');
  timeline.time = 162; h.L.PlayerVideo.listener.emit('pause'); h.flush();
  assert.equal(saves.length, 1, 'tiny moves are skipped');
  timeline.time = 200; video.paused = false; h.L.PlayerVideo.listener.emit('pause'); h.L.PlayerVideo.listener.emit('pause');
  video.paused = true; h.L.PlayerVideo.listener.emit('pause'); h.flush();
  assert.deepEqual(saves.at(-1), [10, 200, 1000]); assert.equal(saves.length, 2, 'a burst of pauses (scrubbing) saves once');
  timeline.time = 260; video.paused = false; h.L.PlayerVideo.listener.emit('pause'); h.flush();
  timeline.time = 260; assert.equal(saves.length, 3, 'only the loop saved: a seek pause that resumed is not a pause');
  timeline.time = 300; h.context.document.hidden = true; h.events.emit('visibilitychange'); h.context.document.hidden = false;
  assert.deepEqual(saves.at(-1), [10, 300, 1000], 'saved as the app goes to the background');
  timeline.time = 400; timeline.waiting_for_user = true; h.flush(); assert.equal(saves.length, 4, 'not while Lampa asks where to continue');
  timeline.waiting_for_user = false; timeline.duration = Infinity; h.flush(); assert.equal(saves.length, 4, 'not a live stream');
});

for (const sync of [true, false]) test('pause, pagehide and periodic saves stop at the profile boundary with CUB sync ' + sync, () => {
  const h = harness(), files = [];
  h.L.Account.Permit.sync = sync;
  const timeline = {time: 10, duration: 1000, handler() { files.push(h.L.Timeline.filename()); }};
  h.L.Player.listener.emit('start', {timeline});
  timeline.time = 80;
  h.L.PlayerVideo.listener.emit('pause');
  switchProfile(h, 2);
  h.flush();
  timeline.time = 110; h.events.emit('pagehide');
  switchProfile(h, 1); h.flush();
  assert.deepEqual(files, []);
  h.L.Player.listener.emit('start', {timeline});
  timeline.time = 180; h.flush();
  assert.deepEqual(files, [h.L.Timeline.filename()]);
});

test('a pause just before the next episode starts does not write the next one', () => {
  const h = harness(), saves = [];
  const first = { time: 100, percent: 10, duration: 1000, handler: () => saves.push('first') };
  const next = { time: 500, percent: 50, duration: 1000, handler: () => saves.push('next') };
  h.L.Player.listener.emit('start', { timeline: first });
  first.time = 900; h.L.PlayerVideo.listener.emit('pause');
  h.L.Player.listener.emit('destroy'); h.L.Player.listener.emit('start', { timeline: next }); next.time = 600;
  h.flush(); assert.deepEqual(saves, ['next'], 'only the loop of the new episode, after it moved');
  h.L.Player.listener.emit('destroy'); next.time = 700; h.L.PlayerVideo.listener.emit('pause'); h.events.emit('pagehide'); h.flush();
  assert.deepEqual(saves, ['next'], 'the player saved itself on close');
});

test('a websocket timecode event from another device pulls at once, other events do not', () => {
  const h = harness(); h.pull(); h.resolve([row(1)]);
  const before = h.requests.length;
  h.events.emit('lwsEvent', { detail: { name: 'bookmarks' } }); h.flush();
  assert.equal(h.requests.length, before);
  h.events.emit('lwsEvent', { detail: { name: 'timecode' } }); h.events.emit('lwsEvent', { detail: { name: 'timecode' } }); h.flush();
  assert.equal(h.requests.length, before + 1, 'fresh results do not hold it back, a burst pulls once');
  h.events.emit('lwsEvent', { detail: { name: 'timecode' } }); h.flush();
  assert.equal(h.requests.length, before + 1, 'a request already out is not doubled');
  h.resolve([row(1)]); h.flush();
  assert.equal(h.requests.length, before + 2, 'but is followed by one more pull');
});
