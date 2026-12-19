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
function harness({ screen = false, missingApi = false, initial = {}, fetch, physical, socket, permit, config } = {}) {
  let now = 100000, readCount = 0, refreshCount = 0, cacheReads = 0, timerId = 0, selection, comp, built, menu, historyCalls = 0;
  let totalPages = 1, events = [], cubCards = [{ id: 42, name: 'Test', original_name: 'Test', watch_history: { watched_at: 1000 } }];
  const requests = [], timers = new Map(), storage = Object.assign({homelab_legacy_cub_account:33}, initial), components = {};
  const timelineEvents = bus(), activityEvents = bus(), changes = bus(), selectEvents = bus();
  const account = { listener: bus(), Permit: { access: true, sync: true, account: { id: 33, profile: { id: 1, main: true } } }, Api: {
    watchHistory(params, done) { done({ results: cubCards, total_pages: totalPages }); },
    watchHistoryCard(key, done) { historyCalls++; done(events.slice()); }
  } };
  if (permit) Object.assign(account.Permit, permit);
  const label = text => { if (text && typeof text === 'object') { if (!text.append) Object.assign(text, label('')); return text; } const node = { value: typeof text === 'string' && text[0] !== '<' ? text : '', html: typeof text === 'string' ? text : '', classes: new Set(typeof text === 'string' ? (/class="([^"]*)"/.exec(text) || ['', ''])[1].split(' ').filter(Boolean) : []), children: [], styles: {}, found: {},
    text(v) { this.value = v; return this; }, attr() { return this; }, remove() {}, addClass(name) { this.classes.add(name); return this; }, toggleClass(name, on) { on ? this.classes.add(name) : this.classes.delete(name); return this; },
    append(child) { this.children.push(child); return this; }, css(name, v) { this.styles[name] = v; return this; }, find(selector) { return this.found[selector] ||= label(''); } }; return node; };
  const L = {
    Account: account, Socket: socket, Utils: { hash: str => require('node:crypto').createHash('sha256').update(str).digest('hex'), secondsToTimeHuman: n => String(n), cardImgBackground() {} }, Noty: { show() {} },
    Storage: { keys: () => Object.keys(storage), value: physical && (key => physical[key] || ''), get: (key, fallback) => key in storage ? storage[key] : fallback, cache: (key, n, fallback) => { cacheReads++; return storage[key] || fallback; }, set: (key, data) => { storage[key] = data; if (physical) physical[key] = JSON.stringify(data); }, listener: changes },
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
        body, params: {}, html: {style: {}}, render() { return this.html; },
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
    window: { appready: true, fetch, AbortController, Lampa: L, $: label, homelabSyncConfig: { version: 1, url: 'https://test.invalid', uid: 'synthetic', token: '', ...config }, addEventListener(name, fn) { activityEvents.follow(name, fn); } }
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
    start(configure, object = {}) {
      const component = new components.homelab_history(object);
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
  assert.equal(h.selection.items.filter(item => item.html?.classes.has('homelab-history-event')).length, 3, 'two rewatches plus a distinct local watch');
  assert.equal(h.selection.items.find(item => item.separator).title, 'Сегодня');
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
  assert.ok(h.selection !== original, 'a new local event expands the same episode’s history');
  assert.ok(h.selection.items.some(item => item.html?.children[1]?.value === 'Осталось 10 мин'));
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
  assert.notEqual(h.sync.url('/homelab-sync/resume/v2'), url, 'secondary profile has its own server route');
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
  h.cards(Array.from({length: 20}, (_, i) => ({id: i + 1, title: 'Card', watch_history: {watched_at: 3000 - i}})));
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
  assert.notEqual(h.sync.url('/homelab-sync/resume/v2'), url);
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
  assert.equal(h.selection.items.filter(item => item.html?.classes.has('homelab-history-event')).length, 2);
});

test('an unchanged poll on page two does not reset pagination', () => {
  const h = harness({ screen: true }); h.pages(2);
  h.cards(Array.from({length: 20}, (_, i) => ({id: i + 1, title: 'Card', watch_history: {watched_at: 3000 - i}})));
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
  assert.equal(line.value, 'S1 E2 · осталось 12 мин');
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

function movies(count) {
  return Array.from({length: count}, (_, i) => row(i + 1, {
    card: (i + 1) + '_movie', extra: '{}', watched_at: 90000 - i
  }));
}

test('history indexes 300 positions once and resolves only each requested page of 20', () => {
  const h = harness({screen: true}), methods = [];
  h.cards([]);
  let parsed = 0;
  const extra = h.sync.extra;
  h.sync.extra = row => { parsed++; return extra(row); };
  h.L.Api.sources.tmdb.get = (method, _, done) => {
    methods.push(method);
    done({title: method});
  };
  const comp = h.start();
  h.resolve(movies(300));
  assert.equal(methods.length, 20);
  assert.equal(parsed, 300);
  assert.equal(h.built.total_pages, 15);
  const keys = [];
  for (let page = 1; page <= 15; page++) {
    let data = h.built;
    if (page > 1) comp.hooks.onNext(value => { data = value; }, assert.fail);
    assert.equal(data.page, page);
    assert.equal(data.results.length, 20);
    assert.equal(methods.length, page * 20);
    keys.push(...data.results.map(card => card.homelab_key));
  }
  assert.deepEqual(keys, movies(300).map((_, i) => 'movie_' + (i + 1)));
  assert.equal(parsed, 300);
});

test('history merges CUB pages without duplicate cards, keeping both CUB and distinct local watches', () => {
  const h = harness({screen: true});
  const first = {id: 1, title: 'First', watch_history: {watched_at: 95000}};
  h.L.Account.Api.watchHistory = ({page}, done) => done({
    results: page === 1 ? [first] : [first, {id: 22, title: 'More', watch_history: {watched_at: 100}}],
    total_pages: 2
  });
  const rows = movies(21);
  const comp = h.start();
  h.resolve(rows);
  let page;
  comp.hooks.onNext(value => { page = value; }, assert.fail);
  assert.deepEqual([...page.results].map(card => card.id), [21, 22]);
  h.historyEvents([{watched_at: 95000}, {watched_at: 91000}]);
  h.open(h.built.results[0]); h.resolve(rows);
  assert.equal(h.selection.items.filter(item => item.html?.classes.has('homelab-history-event')).length, 3);
});

test('an open history selector retains the actual event node when progress changes', () => {
  const h = harness({screen: true});
  h.start(); h.resolve([row(1)]);
  h.open(h.built.results[0]); h.resolve([row(1)]);
  const original = h.selection, node = original.items.find(item => item.html?.classes.has('homelab-history-event')).html;
  h.pull(); h.resolve([row(1, {position: 400, percent: 40, watched_at: 6000})]);
  assert.ok(h.selection === original);
  assert.equal(node.children[1].value, 'Осталось 10 мин');
  assert.equal(node.classes.has('homelab-history-event--watched'), false);
  assert.equal(node.children[2].find('div').styles.width, '40%');
});

test('history hide asks first, survives reopen per profile and is reversible without modifying playback', () => {
  const h = harness({screen: true});
  const rows = [row(1, {position: 345, percent: 34.5})];
  const comp = h.start();
  h.resolve(rows);
  const original = JSON.stringify(h.storage.file_view_1);
  function choose(action) {
    const item = h.selection.items.find(item => item.action === action);
    assert.ok(item, action); h.selection.onSelect(item);
  }
  h.open(h.built.results[0]); h.resolve(rows);
  choose('hide'); choose('cancel');
  assert.equal(h.refreshes, 0);
  h.open(h.built.results[0]); h.resolve(rows);
  choose('hide'); choose('confirm');
  assert.equal(h.refreshes, 1);
  assert.equal(JSON.stringify(h.storage.file_view_1), original);
  assert.equal(h.sync.rows()[0].position, 345);
  assert.doesNotMatch(JSON.stringify(h.storage), /synthetic/);
  comp.hooks.onDestroy();
  const hidden = h.start();
  assert.deepEqual(hidden.body.children, ['empty']);
  assert.ok(hidden.params.empty.buttons.some(button => button.onEnter), 'restore is reachable on the native empty screen');
  switchProfile(h, 2);
  h.start(); h.resolve(rows);
  assert.equal(h.built.results[0].id, 42);
  switchProfile(h, 1);
  const object = {};
  let controls;
  h.L.Head = {addElement(_, action) { controls = action; }};
  const screen = h.start(null, object); h.resolve(rows);
  screen.hooks.onStart();
  controls(); choose('hidden');
  h.start(null, object);
  h.open(h.built.results[0]); h.resolve(rows); choose('restore');
  const restored = h.start();
  assert.deepEqual(restored.body.children, []);
  assert.equal(h.built.results[0].homelab_line.percent, 34.5);
});

test('history search, type, status and reverse order apply across pages, independently of native search', () => {
  const h = harness({screen: true}), object = {};
  let controls;
  h.L.Head = {addElement(_, action) { controls = action; }};
  h.L.Input = {edit(_, done) { done('пример'); }};
  h.L.Api.sources.tmdb.get = (method, _, done) => done({title: method === 'movie/30' ? 'Пример' : method});
  function apply(comp, action) {
    comp.hooks.onStart();
    controls();
    h.selection.onSelect(h.selection.items.find(item => item.action === action));
    comp.hooks.onDestroy();
    return h.start(null, object);
  }
  let comp = h.start(null, object);
  h.resolve(movies(30));
  comp = apply(comp, 'search');
  assert.deepEqual([...h.built.results].map(card => card.id), [30]);
  comp = apply(comp, 'reset');
  comp = apply(comp, 'movie');
  comp = apply(comp, 'watched');
  comp = apply(comp, 'oldest');
  assert.equal(h.built.results.length, 20);
  assert.equal(h.built.results[0].id, 30);
  assert.equal(h.built.results[19].id, 11);
});

test('silent profile check invalidates reads and does not import into the shared native timeline', () => {
  const h = harness();
  h.L.Account.Permit.sync = false;
  h.pull(); h.resolve([]);
  assert.equal(h.sync.loaded(), true);
  let changes = 0; h.sync.subscribe(() => changes++);
  h.L.Account.Permit.account.profile = {id: 2};
  h.L.Account.listener.emit('profile_check');
  assert.equal(changes, 1);
  assert.equal(h.sync.loaded(), false);
  h.pull(); assert.match(h.requests.at(-1).url, /profile_id=2/);
  h.resolve([row(2)]);
  assert.equal(Object.keys(h.storage.file_view).length, 0);
});

test('offline preferences migrate once and follow their original owner across profile and player changes', () => {
  const initial = {language:'en', subtitles_start:true, video_quality_default:1080, player:'local', homelab_gst_track_preferences:{'online:tv_8':{subtitles:{off:true}}}};
  const h = harness({initial}), p = h.sync.preferences, owner = p.bind();
  assert.equal(p.get('video_quality_default'), '1080');
  p.set('intro_auto', true);
  switchProfile(h, 2);
  assert.equal(h.storage.language, 'ru');
  assert.equal(h.storage.subtitles_start, false);
  assert.equal(h.storage.player, 'local');
  assert.equal(p.get('intro_auto', false), false);
  assert.equal(p.get('homelab_gst_track_preferences', null), null);
  owner.set('spoilers', true);
  h.changes.emit('change', {name:'language', value:'uk'});
  switchProfile(h, 1);
  assert.equal(h.storage.language, 'en');
  assert.equal(p.get('spoilers'), true);
  assert.ok(p.get('homelab_gst_track_preferences')['online:tv_8'].subtitles.off);
  switchProfile(h, 2);
  assert.equal(h.storage.language, 'uk');
  assert.equal(p.get('spoilers', false), false);
  assert.equal(p.set('player', 'other'), false);
  assert.equal(harness({initial:h.storage}).sync.preferences.get('language'), 'en');
});

test('preferences ignore an abandoned GET, preserve local edits and submit only the changed keys', async () => {
  const pending = [], fetch = (url, options) => new Promise(resolve => pending.push({url, options, reply(values) {
    resolve({ok: true, json: () => ({version:1, values})});
  }}));
  const h = harness({fetch}), p = h.sync.preferences;
  const flush = async () => { h.flush(); await new Promise(resolve => setImmediate(resolve)); };
  await flush();
  switchProfile(h, 2); await flush();
  assert.ok(pending[0].options.signal.aborted);
  assert.match(pending[1].url, /homelab-sync\/preferences.*profile_id=2/);
  p.set('intro_auto', true);
  pending[0].reply({language:'fr'}); pending[1].reply({intro_auto:false, language:'uk', player:'x'});
  await new Promise(resolve => setImmediate(resolve)); await flush();
  assert.equal(h.storage.language, 'uk');
  assert.equal(h.storage.player, undefined);
  assert.equal(p.get('intro_auto'), true);
  assert.deepEqual(JSON.parse(pending[2].options.body), {intro_auto:true,player_segments_skip:'auto'});
  switchProfile(h, 1);
  pending[2].reply({language:'ja'});
  await flush();
  assert.equal(h.storage.language, 'ru');
});

test('history return from a card repaints retained nodes without resetting page or activity', () => {
  const h = harness({screen: true}), comp = h.start();
  h.cards([]); h.resolve(movies(21));
  let last, actions;
  comp.hooks.onNext(value => { last = value.results[0]; }, assert.fail);
  comp.hooks.onInstance({use(hooks) { actions = hooks; }}, last);
  const node = {};
  actions.onCreate.call({render: () => node});
  const line = node.children[0];
  comp.hooks.onPause();
  h.L.Activity.own = () => false;
  const rows = movies(21);
  rows[20].position = 400;
  h.pull(); h.resolve(rows);
  assert.equal(line.value, 'Просмотрено');
  h.L.Activity.own = () => true;
  comp.hooks.onStart();
  assert.equal(line.value, 'Осталось 10 мин');
  assert.equal(h.refreshes, 0);
});

test('history mark can be removed and a stale confirmation cannot modify another profile', () => {
  const h = harness({screen: true}), rows = [row(1, {position: 400, percent: 40})];
  function choose(action) { h.selection.onSelect(h.selection.items.find(item => item.action === action)); }
  h.start(); h.resolve(rows);
  h.open(h.built.results[0]); h.resolve(rows); choose('mark');
  h.start();
  assert.equal(h.built.results[0].homelab_line.text, '✓ Просмотрено');
  h.open(h.built.results[0]); h.resolve(rows); choose('mark');
  h.start();
  assert.equal(h.built.results[0].homelab_line.percent, 40);
  h.open(h.built.results[0]); h.resolve(rows); choose('hide');
  const stale = h.selection;
  switchProfile(h, 2);
  assert.equal(h.selection, null);
  stale.onSelect(stale.items[1]);
  assert.ok(!JSON.stringify(h.storage).includes('hidden'));
});

test('date groups reflect local calendar days and can narrow a history page', () => {
  const h = harness({screen: true});
  let controls;
  h.L.Head = {addElement(_, action) { controls = action; }};
  const comp = h.start(), rows = movies(3);
  h.advance(Date.UTC(2025, 3, 5, 12));
  rows.forEach(row => row.watched_at += Date.UTC(2025, 3, 5, 12));
  rows[2].watched_at -= 86400000;
  h.cards([]); h.resolve(rows); comp.hooks.onStart();
  controls();
  h.selection.onSelect(h.selection.items.find(item => item.action === 'days'));
  assert.ok(h.selection.items.some(item => item.title === 'Сегодня · 2'));
  h.selection.onSelect(h.selection.items.find(item => item.title === 'Вчера · 1'));
  h.start();
  assert.deepEqual([...h.built.results].map(card => card.id), [3]);
});

test('history resumes an older card outside the twenty home tiles, using the current position', () => {
  const h = harness({screen: true}), rows = movies(21);
  rows[20].position = 200;
  h.cards([]);
  let resumed, card;
  h.context.window.homelabContinue = {
    list() { return []; },
    find(key) { return key === 'movie_21' && {card: key, position: 200}; },
    resume(entry) { resumed = entry; }
  };
  const comp = h.start(); h.resolve(rows);
  comp.hooks.onNext(value => { card = value.results[0]; }, assert.fail);
  h.open(card); h.resolve(rows);
  const action = h.selection.items.find(item => item.resume);
  assert.ok(action);
  h.selection.onSelect(action);
  assert.equal(resumed.card, 'movie_21');
  assert.equal(resumed.position, 200);
});

test('same-day updates keep the focused watch after another CUB event arrives', () => {
  const h = harness({screen: true});
  h.start(); h.resolve([row(1)]);
  h.historyEvents([{id: 71, season: 1, episode: 1, watched_at: 3000}]);
  h.open(h.built.results[0]); h.resolve([row(1)]);
  const events = () => h.selection.items.filter(item => item.html?.classes.has('homelab-history-event'));
  h.selection.onFocus(events()[0]);
  h.historyEvents([{id: 72, season: 1, episode: 1, watched_at: 6000}, {id: 71, season: 1, episode: 1, watched_at: 3000}]);
  h.pull(); h.resolve([row(1)]);
  assert.ok(events()[1].selected);
  assert.equal(events()[1].html.children[1].value, 'Просмотрено');
  assert.equal(events()[0].html.children[1].value, '');
});

test('unmapped main accounts and guests never claim historical server data on a shared uid', () => {
  const h = harness({initial:{homelab_legacy_cub_account:'', file_view:{old:true}}});
  const route = () => h.sync.profileId();
  assert.equal(route(), 'cub-33-1');
  h.storage.file_view_1 = {a:true};
  h.L.Account.Permit.account.id = 44;
  switchProfile(h, 1);
  assert.equal(route(), 'cub-44-1');
  assert.equal(h.storage.file_view_1.a, undefined);
  h.storage.file_view_1 = {b:true};
  h.L.Account.Permit.account.id = 33;
  switchProfile(h, 1);
  assert.equal(h.storage.file_view_1.a, true);
  assert.equal(h.storage.file_view_1.b, undefined);
  h.storage.homelab_legacy_cub_account = 33;
  assert.equal(route(), '');
  h.L.Account.Permit.sync = h.L.Account.Permit.access = false;
  assert.equal(route(), 'guest');
  assert.equal(h.storage.file_view.old, undefined);
  h.storage.homelab_legacy_cub_account = 'guest';
  assert.equal(route(), '');
});

test('manual namespace preserves mapped main and separates secondary profiles with sync off', () => {
  const h = harness({initial:{lampac_profile_id:'fixed'}});
  h.L.Account.Permit.sync = false;
  assert.equal(h.sync.profileId(), 'fixed');
  switchProfile(h, 2);
  assert.equal(h.sync.profileId(), 'fixed-cub-2');
  h.L.Account.Permit.account.id = 44;
  assert.equal(h.sync.profileId(), 'fixed-cub-44-2');
});

test('history hidden state follows the same profile when native timeline sync changes', () => {
  const h = harness({screen: true});
  const screen = h.start();
  h.resolve([row(1)]);
  h.open(h.built.results[0]); h.resolve([row(1)]);
  for (const action of ['hide', 'confirm']) h.selection.onSelect(h.selection.items.find(item => item.action === action));
  screen.hooks.onDestroy();
  h.L.Account.Permit.sync = false;
  const next = h.start();
  h.resolve([row(1)]);
  assert.deepEqual(next.body.children, ['empty']);
});

test('history does not query CUB while the signed-in profile has no identity', () => {
  const h = harness({screen: true});
  h.L.Account.Permit.account.profile = null;
  let requests = 0;
  h.L.Account.Api.watchHistory = () => { requests++; };
  h.start();
  assert.equal(requests, 0);
});

test('reading an owner key ahead of native notifications cannot swallow a profile switch', () => {
  const h = harness();
  h.pull(); h.resolve([row(1)]);
  const notices = [];
  h.sync.subscribe(() => notices.push(h.sync.ownerKey()));
  h.L.Account.Permit.account.profile = {id: 2};
  const key = h.sync.ownerKey();
  h.L.Account.listener.emit('profile_check');
  h.L.Account.listener.emit('profile_select');
  assert.deepEqual(notices, [key]);
  assert.equal(h.sync.profileId(), '2');
});

test('native first initialization writes must not mark restored video quality dirty', async () => {
  const calls = [];
  const h = harness({initial:{video_quality_default:720}, fetch(url, opts) {
    calls.push(opts.method || 'GET');
    return Promise.resolve({ok:true, json: () => ({version:1, values:{video_quality_default:'1080'}})});
  }});
  h.context.window.homelabBootstrap = {initializing:() => true};
  for (const value of ['2160', '720']) h.changes.emit('change', {name:'video_quality_default', value});
  h.flush(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['GET']);
  assert.equal(h.storage.video_quality_default, '1080');
});

test('shared timeline and old global preferences wait for an explicit account mapping', () => {
  const h = harness({initial:{homelab_legacy_cub_account:'', language:'de', file_view:{old:true}, file_view_1:{prior:true}}});
  assert.equal(h.storage.file_view_1.prior, undefined);
  assert.notEqual(h.storage.language, 'de');
  h.storage.homelab_legacy_cub_account = 33;
  switchProfile(h, 1);
  assert.equal(h.storage.language, 'de');
  assert.equal(h.storage.file_view_1.prior, true);
  h.L.Account.Permit.sync = false;
  switchProfile(h, 1);
  assert.equal(h.storage.file_view.old, true);
});

test('retained history reads the latest local flags and merges a pending change on another card', () => {
  const h = harness({screen: true}), rows = movies(2);
  h.cards([]);
  const first = h.start();
  h.resolve(rows);
  const old = h.built.results;
  function choose(action) { h.selection.onSelect(h.selection.items.find(item => item.action === action)); }
  first.hooks.onPause();
  const second = h.start();
  h.open(h.built.results[0]); h.resolve(rows); choose('hide'); choose('confirm');
  second.hooks.onDestroy();
  first.hooks.onStart();
  assert.ok(first.activity.waiting, 'the retained page must reflect the new hidden membership');
  let hooks;
  first.hooks.onInstance({use(value) { hooks = value; }}, old[1]);
  hooks.onEnter(); choose('mark');
  h.start();
  assert.deepEqual([...h.built.results].map(card => card.id), [2]);
  assert.equal(h.built.results[0].homelab_line.text, '✓ Просмотрено');
});

test('late confirmation sets hidden explicitly and preserves newer changes in the profile', () => {
  const h = harness({screen: true}), rows = movies(2);
  h.cards([]);
  h.start(); h.resolve(rows);
  h.open(h.built.results[0]); h.resolve(rows);
  const choose = action => h.selection.onSelect(h.selection.items.find(item => item.action === action));
  choose('mark');
  const key = Object.keys(h.storage).find(k => k.startsWith('homelab_history_'));
  h.start(); h.open(h.built.results[0]); h.resolve(rows); choose('hide');
  h.storage[key] = {movie_1: {hidden: true}, movie_2: {watched: true}};
  choose('confirm');
  assert.deepEqual(JSON.parse(JSON.stringify(h.storage[key])), {movie_1: {hidden: true}, movie_2: {watched: true}});
});

test('history labels the episode basis of status and separates CUB entries without a position', () => {
  const h = harness({screen: true});
  let controls;
  h.L.Head = {addElement(_, action) { controls = action; }};
  h.cards([{id: 42, name: 'Show', number_of_episodes: 20, watch_history: {watched_at: 3000}}, {id: 3, title: 'Film', watch_history: {watched_at: 1000}}]);
  const comp = h.start();
  h.resolve([row(1)]);
  comp.hooks.onStart(); controls();
  assert.ok(h.selection.items.some(item => item.separator && /последняя серия/.test(item.title)));
  h.selection.onSelect(h.selection.items.find(item => item.action === 'unknown'));
  h.start();
  assert.deepEqual([...h.built.results].map(card => card.id), [3]);
});

for (const hide of [false, true]) test('native silent language and TMDB choice survives reload, pagehide=' + hide, async () => {
  const h = harness({initial:{language:'en',tmdb_lang:'de'}});
  h.L.Storage.set('language','uk',true);
  h.L.Storage.set('tmdb_lang','uk',true);
  if (hide) h.events.emit('pagehide');
  const sent = [];
  const reload = harness({initial:h.storage, fetch(url, opts) {
    sent.push(opts.body && JSON.parse(opts.body));
    return Promise.resolve({ok:true,json:()=>({version:1,values:sent[0]})});
  }});
  assert.equal(reload.storage.language,'uk');
  assert.equal(reload.sync.preferences.get('tmdb_lang'),'uk');
  reload.flush(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent,[{language:'uk',tmdb_lang:'uk'}]);
  switchProfile(reload,2);
  assert.equal(reload.storage.tmdb_lang,'ru');
  reload.sync.preferences.set('tmdb_lang','de');
  switchProfile(reload,1);
  assert.equal(reload.storage.tmdb_lang,'uk');
});

test('native first-run language pair can be kept without claiming old progress', () => {
  const h = harness({initial:{homelab_legacy_cub_account:'', language:'uk',tmdb_lang:'uk'}});
  assert.equal(h.storage.language,'uk');
  assert.equal(h.sync.profileId(),'cub-33-1');
  switchProfile(h,2);
  assert.equal(h.storage.language,'ru');
});

for (const sync of [false,true]) test('native local favorites and history are isolated with CUB sync ' + sync, () => {
  const h = harness({initial:{favorite:{card:[{id:7}],history:[7]}}});
  let current = h.storage.favorite;
  h.L.Favorite = {read(silent) { assert.equal(silent,true); current = h.storage.favorite; }};
  h.L.Account.Permit.sync = sync;
  switchProfile(h,2);
  assert.equal(current.card,undefined);
  assert.equal(h.storage.favorite.history,undefined);
  h.storage.favorite = {card:[{id:8}],history:[8]};
  switchProfile(h,1);
  assert.deepEqual(current.history,[7]);
  switchProfile(h,2);
  assert.deepEqual(current.history,[8]);
});

test('cached empty profile timeline still needs a physical file to stop native shared seeding', () => {
  const physical = {file_view:'{"guest":{"time":434}}'};
  harness({physical,initial:{file_view_1:{},file_view:{guest:{time:434}}}});
  assert.equal(physical.file_view_1,'{}');
});

test('both local viewed lists switch owners and drop delayed torrent additions for another account', () => {
  const sent = [], socket = {send(method, data) { sent.push(data.params.value); }};
  const h = harness({socket, initial:{account:{token:'synthetic',profile:{id:1}},online_view:['A'],torrents_view:['X']}});
  h.changes.emit('change',{name:'torrents_view',value:['X','Y']});
  h.storage.account.profile.id = 2;
  switchProfile(h,2);
  assert.equal(h.storage.online_view.length,0);
  assert.equal(h.storage.torrents_view.length,0);
  socket.send('storage',{params:{id:null,name:'torrents_view',value:'Y'}});
  assert.deepEqual(sent,[]);
  h.storage.account.profile.id = 1;
  switchProfile(h,1);
  assert.deepEqual(h.storage.online_view,['A']);
  assert.deepEqual(h.storage.torrents_view,['X']);
});

for (const mode of ['auto','user','none']) test('native skip choice ' + mode + ' belongs to the active profile and follows its switch', () => {
  const h = harness(), prefs = h.sync.preferences;
  h.L.Storage.set('player_segments_skip',mode);
  h.changes.emit('change',{name:'player_segments_skip',value:mode});
  assert.equal(prefs.get('player_segments_skip'),mode);
  assert.equal(prefs.get('intro_auto'),mode === 'auto');
  switchProfile(h,2);
  assert.equal(prefs.get('player_segments_skip',null),null);
  assert.equal(h.storage.player_segments_skip,'user');
  assert.equal(prefs.get('intro_auto',false),false);
  prefs.set('intro_auto',true);
  assert.equal(h.storage.player_segments_skip,'auto');
  prefs.set('intro_auto',false);
  assert.equal(h.storage.player_segments_skip,'user');
  switchProfile(h,1);
  assert.equal(h.storage.player_segments_skip,mode);
  assert.equal(prefs.get('intro_auto'),mode === 'auto');
});

test('native cached default auto is not an explicit preference, stored none is', () => {
  const h = harness({physical:{},initial:{player_segments_skip:'auto'}});
  assert.equal(h.sync.preferences.get('player_segments_skip',null),null);
  assert.equal(h.storage.player_segments_skip,'user');
  const original = harness({physical:{player_segments_skip:'none'},initial:{player_segments_skip:'none'}});
  assert.equal(original.sync.preferences.get('player_segments_skip'),'none');
  switchProfile(original,2);
  assert.equal(original.storage.player_segments_skip,'user');
});

function beforeProfileUpgrade() {
  const item = {card:'tv_42', title:'Example show', kind:'torrent', torrent:'a'.repeat(40),
    index:1, timeline:'125122', season:1, episode:2, position:340, duration:2100,
    observed:1797191000000, revision:'A1'.repeat(32)};
  return {homelab_legacy_cub_account:'', homelab_continue_cache:{
    scope:'file_view_1::uid=synthetic:cub:[33,1]',items:[item,
      {card:'movie_7',title:'Example movie',kind:'online',online:{provider:'example',voice:'Dub'},
        timeline:'204582',position:600,duration:6700,observed:1797190000000,revision:'L' + 'BA'.repeat(32)}
    ],metadata:{tv_42:{title:'Example show'}}}};
}

test('the previous confirmed main cache selects its exact legacy route before slots or requests, including offline', t => {
  const initial = beforeProfileUpgrade();
  initial.favorite = {history:[42]};
  const h = harness({initial});
  assert.equal(String(h.storage.homelab_legacy_cub_account),'33');
  assert.equal(h.sync.scope(),initial.homelab_continue_cache.scope);
  assert.deepEqual(h.storage.favorite.history,[42]);
  assert.equal(h.requests.length,0);
  assert.equal(h.sync.url('/homelab-sync/resume'), 'https://test.invalid/homelab-sync/resume?uid=synthetic');
  const offline = require('./ux-harness.cjs').harness(t);
  offline.window.HomelabSync = h.sync;
  offline.L.Utils.hash = h.L.Utils.hash;
  offline.storage.set('homelab_continue_cache',h.storage.homelab_continue_cache);
  offline.run('mods/HomelabSync/continue.js');
  assert.equal(offline.window.homelabContinue.list()[0].position,340);
  h.L.Account.Permit.account.id = 44;
  switchProfile(h,1);
  assert.equal(h.sync.profileId(),'cub-44-1');
});

test('legacy mapping rejects ambiguous, unconfirmed, malformed and already migrated caches', () => {
  for (const change of [
    (s,c) => { delete s.homelab_continue_cache; },
    (s,c) => { c.scope = 'file_view_1::uid=other:cub:[33,1]'; },
    (s,c) => { c.scope = 'file_view_9::uid=synthetic:cub:[33,1]'; },
    (s,c) => { c.scope = 'file_view_1::uid=synthetic:cub:[33,2]'; },
    (s,c) => { c.scope = 'file_view_1::uid=synthetic:cub:[34,1]'; },
    (s,c) => { c.scope = 'file_view_1:manual:uid=synthetic:cub:[33,1]'; },
    (s,c) => { c.items = []; }, (s,c) => { c.others = []; },
    (s,c) => { c.items.push({...c.items[0]}); },
    (s,c) => { c.items[0].deleted = true; },
    (s,c) => { c.items[0].revision = 'pending'; },
    (s,c) => { c.items[0].observed = -1; },
    (s,c) => { c.items[0].torrent = 'invalid'; },
    (s,c) => { c.items[0].position = 9000; },
    (s,c) => { c.items[0].baseRevision = '0'; },
    (s,c) => { c.items.push(null); },
    s => { s.lampac_profile_id = 'manual'; },
    s => { s.homelab_owner_file_view_7 = 'other'; },
    s => { s.homelab_preferences_original = {}; },
    s => { s.homelab_preferences_v1_other = {}; }
  ]) {
    const initial = beforeProfileUpgrade();
    change(initial,initial.homelab_continue_cache);
    assert.ok(harness({initial}).sync.profileId(),String(change));
  }
  for (const permit of [{access:false,sync:false},{sync:false},{account:{id:33,profile:{id:1,main:false}}}]) {
    assert.ok(harness({initial:beforeProfileUpgrade(),permit}).sync.profileId());
  }
  for (const config of [{uid:'other'},{token:'test'}]) {
    assert.ok(harness({initial:beforeProfileUpgrade(),config}).sync.profileId());
  }
});

test('legacy mapping never retries after a late matching login or overrides a previous binding', () => {
  const initial = beforeProfileUpgrade(), h = harness({initial,permit:{account:{id:44,profile:{id:1,main:true}}}});
  h.L.Account.Permit.account.id = 33;
  switchProfile(h,1);
  assert.equal(h.sync.profileId(),'cub-33-1');
  assert.equal(harness({initial:h.storage}).sync.profileId(),'cub-33-1');
  initial.homelab_legacy_cub_account = 99;
  assert.equal(harness({initial}).sync.profileId(),'cub-33-1');
});

test('signed-in main with CUB sync disabled can recover its confirmed cache without importing the shared native file', () => {
  const initial = beforeProfileUpgrade();
  initial.homelab_continue_cache.scope = 'file_view::uid=synthetic:cub:[33,1]';
  initial.file_view = {guest:{time:434}};
  const h = harness({initial,permit:{sync:false}});
  assert.equal(h.sync.scope(),initial.homelab_continue_cache.scope);
  assert.equal(h.sync.profileId(),'');
  assert.equal(h.sync.canImport(),false);
  assert.equal(h.storage.file_view.guest,undefined);
  assert.equal(h.storage.homelab_owner_file_view_unassigned.guest.time,434);
  h.pull(); h.resolve([row(1)]);
  assert.equal(h.storage.file_view['1'],undefined);
  switchProfile(h,2);
  assert.equal(h.sync.profileId(),'2');
  h.L.Account.Permit.access = false;
  h.changes.emit('change',{name:'account'});
  assert.equal(h.sync.profileId(),'guest');
});

test('a shared-file cache cannot bind a guest, another profile, another UID or a different sync slot', () => {
  const initial = beforeProfileUpgrade();
  initial.homelab_continue_cache.scope = 'file_view::uid=synthetic:cub:[33,1]';
  for (const permit of [{access:false,sync:false},{sync:true},
    {sync:false,account:{id:33,profile:{id:1,main:false}}},
    {sync:false,account:{id:33,profile:{id:2,main:true}}},
    {sync:false,account:{id:44,profile:{id:1,main:true}}}]) {
    assert.ok(harness({initial,permit}).sync.profileId());
  }
  assert.ok(harness({initial,permit:{sync:false},config:{uid:'other'}}).sync.profileId());
  initial.homelab_continue_cache.items[0].revision = 'pending';
  assert.ok(harness({initial,permit:{sync:false}}).sync.profileId());
});

test('only the CUB string flag 1 identifies a main profile with a matching old cache', () => {
  for (const main of ['1','0','true']) {
    const h = harness({initial:beforeProfileUpgrade(),permit:{account:{id:33,profile:{id:1,main}}}});
    assert.equal(h.sync.profileId(),main === '1' ? '' : 'cub-33-1');
  }
});

for (const sync of [true,false]) test('mapped main 1 cannot lend its route to secondary string 0 with sync=' + sync, () => {
  const initial = beforeProfileUpgrade();
  if (!sync) initial.homelab_continue_cache.scope = 'file_view::uid=synthetic:cub:[33,1]';
  const h = harness({initial,permit:{sync,account:{id:33,profile:{id:1,main:'1'}}}});
  assert.equal(h.sync.profileId(),'');
  h.L.Account.Permit.account.profile = {id:2,main:'0'};
  h.changes.emit('change',{name:'account'});
  assert.equal(h.sync.profileId(),'2');
  assert.match(h.sync.url('/homelab-sync/resume'), /profile_id=2$/);
  h.L.Account.Permit.account.profile = {id:1,main:'1'};
  h.changes.emit('change',{name:'account'});
  assert.equal(h.sync.profileId(),'');
});

test('history offers full search before details and progress actions, updating an open panel', () => {
  const h = harness({screen:true}), calls = [];
  let position = 100;
  h.context.window.homelabContinue = {find: card => ({card, season: 4, episode: 7, position}),
    resume: (item, options) => calls.push({item, options})};
  h.start(); h.resolve([row(1)]); h.open(h.built.results[0]); h.resolve([row(1)]);
  const actions = h.selection.items.filter(x => x.action);
  assert.deepEqual(Array.from(actions.slice(0,5), x => x.action), ['source', 'open', 'resume', 'mark', 'hide']);
  assert.match(actions[0].subtitle, /S4 E7/);
  position = 120; h.pull(); h.resolve([row(1)]);
  h.selection.onSelect(actions[0]);
  assert.equal(calls[0].item.position, 120); assert.ok(calls[0].options.choose);
});

test('history can browse a CUB episode outside Continue and open the original details', () => {
  const h = harness({screen:true}), calls = [];
  h.context.window.homelabContinue = {list: () => [], resume: item => calls.push(item)};
  h.L.Router.call = (name, value) => calls.push({name, value});
  h.historyEvents([{season: 0, episode: 3, watched_at: 6000}]);
  h.start(); h.resolve([row(1)]); const card = h.built.results[0];
  for (const action of ['source', 'open']) {
    h.open(card); h.resolve([row(1)]);
    h.selection.onSelect(h.selection.items.find(i => i.action === action));
  }
  assert.equal(calls[0].season, 0); assert.equal(calls[0].episode, 3);
  assert.equal(calls[0].position, undefined);
  assert.equal(calls[1].name, 'full'); assert.equal(calls[1].value, card);
});

test('the CUB last episode takes precedence over an unordered episode inventory', () => {
  const h = harness({screen:true}), calls = [];
  h.context.window.homelabContinue = {list: () => [], resume: item => calls.push(item)};
  h.cards([{id:42, name:'Series', original_name:'Series', watch_history:{watched_at:9000, last:{season:'4', episode:'7'},
    episodes:[{season:1, episode:1}, {season:4, episode:7}]}}]);
  h.start(); h.resolve([]); h.open(h.built.results[0]); h.resolve([]);
  h.selection.onSelect(h.selection.items.find(i => i.action === 'source'));
  assert.equal(calls[0].episode, 7); assert.equal(calls[0].season, 4);
});

function historyMenu(entry, events = [], rows = [], extra = {}) {
  const h = harness({screen:true}), calls = [], subscribers = new Set();
  h.context.window.homelabContinue = {
    ...extra,
    find: () => entry,
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
    resume(item, options) { calls.push({item, options}); }
  };
  h.historyEvents(events);
  h.start(); h.resolve(rows);
  h.open(h.built.results[0]); h.resolve(rows);
  return {h, calls, subscribers,
    update(next, notify = true) { entry = next; if (notify) subscribers.forEach(fn => fn()); },
    action(name) { return h.selection.items.find(item => item.action === name); }};
}

test('late Continue updates repaint just the history menu and release the subscription on close', () => {
  const first = {card:'tv_42', season:1, episode:2, position:420, observed:3000};
  const {h, calls, subscribers, update, action} = historyMenu(first);
  const old = h.selection, previous = action('source'), count = h.historyCalls;
  old.onFocus(previous);
  update({...first, episode:5, position:622, observed:15000, revision:'new'});
  assert.equal(h.historyCalls, count);
  assert.match(action('source').subtitle, /S1 E5/);
  assert.ok(action('source').selected);
  old.onSelect(previous);
  assert.equal(calls.length, 0);
  const current = h.selection;
  update({...first, episode:5, position:720, observed:16000, revision:'latest'});
  assert.equal(h.selection, current);
  current.onSelect(action('source'));
  assert.equal(calls[0].item.position, 720);
  assert.equal(calls[0].item.revision, 'latest');
  assert.equal(subscribers.size, 0);
});

for (const name of ['source','resume']) test('history rechecks ' + name + ' on selection and waits for confirmation after an episode change', () => {
  const first = {card:'tv_42', season:1, episode:2, position:420};
  const {h, calls, update, action} = historyMenu(first);
  const old = h.selection, selected = action(name);
  // Native Select closes the panel before invoking the callback.
  h.L.Select.closeAll();
  update({...first, episode:3, position:0}, false);
  old.onSelect(selected);
  assert.equal(calls.length, 0);
  assert.match(action(name).subtitle, /S1 E3/);
  assert.ok(action(name).selected);
  update({...first, episode:3, position:120, revision:'fresh'}, false);
  h.selection.onSelect(action(name));
  assert.equal(calls[0].item.position, 120);
  assert.equal(calls[0].item.revision, 'fresh');
});

test('history search follows a newer CUB episode without reusing the captured episode position', () => {
  const first = {card:'tv_42', season:1, episode:2, position:420, observed:3000};
  const {h, calls, action} = historyMenu(first, [{season:'1', episode:'3', watched_at:4000}]);
  assert.match(action('source').subtitle, /S1 E3/);
  assert.equal(action('resume').subtitle, 'S1 E2');
  h.selection.onSelect(action('source'));
  assert.equal(calls[0].item.episode, 3);
  assert.equal(calls[0].item.position, undefined);
});

test('incomplete Continue and TimeCode rows cannot mask a known CUB episode or transfer an unknown position', () => {
  const first = {card:'tv_42', episode:0, position:420, observed:6000};
  const {h, calls, action} = historyMenu(first, [{season:0, episode:3, watched_at:4000}],
    [row(2, {extra:'{}', position:420, watched_at:6000})]);
  assert.match(action('source').subtitle, /S0 E3/);
  assert.equal(action('resume'), undefined);
  h.selection.onSelect(action('source'));
  assert.equal(calls[0].item.season, 0);
  assert.equal(calls[0].item.episode, 3);
  assert.equal(calls[0].item.position, undefined);
});

test('CUB observations keep a matching position and do not roll back an advanced episode', () => {
  const previous = {season:1, episode:2};
  for (const [entry, episode, position] of [
    [undefined, 2, 420],
    [{card:'tv_42', season:1, episode:3, position:0, advance:previous, observed:3000}, 3, 0],
    [{card:'tv_42', season:1, episode:4, position:300, observed:7000}, 4, 300]
  ]) {
    const {h, calls, action} = historyMenu(entry, [{...previous, watched_at:4000}], [row(2,{position:420})]);
    h.selection.onSelect(action('source'));
    assert.equal(calls[0].item.episode, episode);
    assert.equal(calls[0].item.position, position);
  }
});

test('Continue notifications preserve a pending CUB request and stop on profile change', () => {
  const first = {card:'tv_42', season:1, episode:2, position:420, observed:3000};
  const {h, subscribers, update, action} = historyMenu(first);
  let receive;
  h.L.Account.Api.watchHistoryCard = (_, done) => { receive = done; };
  h.pull(); h.resolve([]);
  update({...first, episode:4, observed:4000});
  assert.equal(action('resume').subtitle, 'S1 E4');
  receive([{season:1, episode:5, watched_at:5000}]);
  assert.match(action('source').subtitle, /S1 E5/);
  assert.equal(action('resume').subtitle, 'S1 E4');
  switchProfile(h, 2);
  assert.equal(subscribers.size, 0);
  assert.equal(h.selection, null);
});

function searchHistory(h) {
  const object = {};
  let controls;
  h.L.Head = {addElement(_, action) { controls = action; }};
  h.L.Input = {edit(_, done) { done('target'); }};
  const comp = h.start(null, object);
  h.resolve([]);
  comp.hooks.onStart();
  controls();
  h.selection.onSelect(h.selection.items.find(item => item.action === 'search'));
  comp.hooks.onDestroy();
  return h.start(null, object);
}

test('history can scan a long named tail after 19 matches without recursion', () => {
  const h = harness({screen: true});
  const cards = Array.from({length: 2400}, (_, i) => ({id: i + 1, title: i < 19 ? 'target' : 'other',
    watch_history: {watched_at: 90000 - i}}));
  h.L.Account.Api.watchHistory = ({page}, done) => done({
    results: cards.slice(20 * (page - 1), 20 * page), total_pages: cards.length / 20
  });
  searchHistory(h);
  assert.equal(h.built.results.length, 19);
  assert.equal(h.built.total_pages, 1);
});

test('filtered history keeps four lookups active and carries surplus matches to the next page', () => {
  const h = harness({screen: true}), pending = [];
  h.cards(Array.from({length: 24}, (_, i) => ({id: i + 1, title: i < 19 ? 'target' : i === 19 ? 'other' : '',
    watch_history: {watched_at: 90000 - i}})));
  h.L.Api.sources.tmdb.get = (method, _, done) => pending.push(done);
  const comp = searchHistory(h);
  assert.equal(pending.length, 4);
  pending.reverse().forEach(done => done({title: 'target'}));
  assert.equal(h.built.results.length, 20);
  assert.equal(h.built.results[19].id, 21);
  let page;
  comp.hooks.onNext(value => { page = value; }, assert.fail);
  assert.deepEqual([...page.results].map(card => card.id), [22, 23, 24]);
  assert.equal(pending.length, 4);
});

test('home history can return to an episode after the finale left Continue', () => {
  let recovered;
  const {h, action} = historyMenu(null, [], [], {recoverSeries(id) { recovered = id; }});
  const recovery = action('recover-series');
  assert.ok(recovery);
  h.selection.onSelect(recovery);
  assert.equal(recovered, 'tv_42');
});
