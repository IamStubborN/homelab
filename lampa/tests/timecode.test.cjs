const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const runtime = path.join(__dirname, '../runtime');
const template = process.env.TIMECODE_TEMPLATE;
const patch = path.join(runtime, 'patch-timecode.py');
const script = template
  ? (process.env.TIMECODE_RAW ? fs.readFileSync(template, 'utf8') : execFileSync('python3', [patch, template], { encoding: 'utf8' }))
  : fs.readFileSync(path.join(runtime, 'timecode-owner.js'), 'utf8');

function harness({ sync = true, native = false, ready = true, delayed = false, realSync = false } = {}) {
  const handlers = {}, timers = new Map(), reads = [], posts = [], store = { file_view: { guest: { time: 12 } } };
  const events = { follow(name, callback) { (handlers[name] ||= []).push(callback); } };
  const emit = (name, data) => (handlers[name] || []).forEach(fn => fn(data));
  let generation = 0, route = '', refresh = 0, clears = 0;
  const permit = { sync, access: true, account: store.account = { id: 1, profile: { id: 1, main: true } } };
  function switchTo(id) {
    permit.account = store.account = { id, profile: { id, main: true } };
    generation++; route = id === 1 ? '' : 'cub ' + id;
    emit('change', { name: 'account' });
  }
  const filename = () => sync ? 'file_view_' + permit.account.profile.id : 'file_view';
  const network = {
    silent(url, success, failure) { reads.push({ url, success, failure }); },
    clear() { clears++; }
  };
  const Lampa = {
    Storage: { listener: events, get: (name, fallback) => store[name] ?? fallback,
      cache: (name, limit, fallback) => store[name] ?? fallback, set(name, value) { store[name] = value; } },
    Timeline: { filename, listener: events, read() { refresh++; } },
    Listener: events, Account: { Permit: permit, listener: events, Bookmarks: { all: () => [], update() {} } },
    Reguest: function () { return network; },
    Utils: { addUrlComponent: (url, arg) => url + (url.includes('?') ? '&' : '?') + arg, hash: s => s },
    Arrays: { clone: structuredClone, extend() {}, isObject: value => !!value }
  };
  const ctx = { Lampa, document: { addEventListener() {} }, appready: ready || undefined,
    localStorage: { getItem: key => store[key] ?? null }, $: { ajax: data => posts.push(data) },
    setTimeout(fn) { timers.set(fn, fn); return fn; }, clearTimeout(id) { timers.delete(id); } };
  const router = { profileId: () => route, generation: () => generation, scope: () => 'secret-' + route, ownerKey: () => 'p' + permit.account.id, canImport: () => sync };
  if (!native) { ctx.homelabSyncConfig = {}; if (ready) ctx.HomelabSync = router; }
  if (delayed) {
    ctx.homelabBootstrap = {};
    delete ctx.homelabSyncConfig;
    delete ctx.HomelabSync;
  }
  ctx.window = ctx;
  if (realSync) {
    delete ctx.HomelabSync;
    ctx.homelabSyncConfig = { version: 1, uid: 'shared', url: 'https://example.test' };
    ctx.addEventListener = ctx.setInterval = () => {};
    Lampa.Player = { opened: () => false, listener: events };
    vm.runInNewContext(fs.readFileSync(path.join(runtime, '../mods/HomelabSync/plugin.js'), 'utf8'), ctx);
  }
  if (template) {
    vm.runInNewContext(script.replaceAll('{uid}', 'shared').replaceAll('{localhost}', 'https://example.test').replaceAll('{token}', ''), ctx);
  } else {
    // Exercise the same owner guards without redistributing the upstream plugin.
    const code = {
      network, filename, profileId: () => 'native',
      update() {
        network.silent('/all?profile_id=' + encodeURIComponent(this.profileId()), result => {
          store[filename()] = { mark: JSON.parse(result.mark) }; Lampa.Timeline.read();
        });
      },
      awaitBookmarks() {}, add() { posts.push({ url: '/set?profile_id=' + encodeURIComponent(this.profileId()) }); },
      init() { events.follow('update', this.add.bind(this)); events.follow('full', () => this.update()); }
    };
    vm.runInNewContext(script, ctx);
    ctx.startOwnedTimecode(code);
  }
  return { sync: ctx.HomelabSync, router, store, timers, reads, posts, switchTo, bookmarks: () => emit('change', { name: 'account_bookmarks' }), refresh: () => refresh, clears: () => clears,
    ready() { ctx.appready = true; ctx.HomelabSync = router; emit('app', { type: 'ready' }); for (const fn of [...timers.keys()]) { timers.delete(fn); fn(); } },
    update() { emit('full', { type: 'complite' }); },
    save() { emit('update', { data: { hash: 'mark', road: { card: 'movie_42', time: 23 } } }); }
  };
}
const result = { mark: JSON.stringify({ time: 10 }) };

test('late native responses cannot cross main accounts sharing a uid, even on return', () => {
  const h = harness();
  h.update(); h.switchTo(2); h.reads[0].success(result);
  assert.equal(h.refresh(), 0);
  h.switchTo(1); h.reads[0].success(result);
  assert.equal(h.refresh(), 0);
  assert.ok(h.clears() > 0);
});

test('TimeCode reads and writes follow the same route without importing shared marks', () => {
  const h = harness();
  h.switchTo(2); h.update(); h.save(); h.switchTo(1);
  assert.match(h.posts[0].url, /profile_id=cub%202/);
  assert.match(h.reads[0].url, /profile_id=cub%202/);
  h.update(); h.reads[1].success(result);
  assert.equal(h.store.file_view_1.mark.time, 10);
  assert.equal(h.store.file_view_1.guest, undefined);
});

test('CUB sync off blocks shared-file imports but keeps direct writes routed', () => {
  const h = harness({ sync: false });
  h.switchTo(2); h.update(); h.save();
  assert.equal(h.reads.length, 0);
  assert.match(h.posts[0].url, /profile_id=cub%202/);
});

test('configured routing waits for app readiness', () => {
  const h = harness({ ready: false });
  h.update(); assert.equal(h.reads.length, 0);
  h.ready(); h.update(); assert.equal(h.reads.length, 1);
});

test('the homelab bootstrap never routes to a shared area before the router loads', () => {
  const h = harness({ delayed: true });
  h.switchTo(2); h.update(); h.save();
  assert.equal(h.reads.length + h.posts.length, 0);
  h.ready(); h.update(); h.save();
  assert.match(h.posts[0].url, /profile_id=cub%202/);
  assert.match(h.reads[0].url, /profile_id=cub%202/);
});

test('an unresolved account never writes into an empty or null route', () => {
  const h = harness();
  h.router.profileId = () => null;
  h.update(); h.save();
  assert.equal(h.reads.length + h.posts.length, 0);
});

test('the installed HomelabSync router and native client agree for two main accounts', () => {
  const h = harness({ realSync: true });
  h.update();
  const first = h.sync.profileId();
  h.switchTo(2);
  h.save();
  assert.ok(first && h.sync.profileId() && first !== h.sync.profileId());
  assert.equal(new URL(h.posts[0].url, 'https://example.test').searchParams.get('profile_id'), h.sync.profileId());
  h.switchTo(1);
  h.reads[0].success(result);
  assert.equal(h.store.file_view_1.mark, undefined);
});

test('standalone native plugin still reads and writes', () => {
  const h = harness({ native: true });
  h.update(); h.reads[0].success(result); h.save();
  assert.equal(h.refresh(), 1);
  assert.equal(h.posts.length, 1);
});

// TIMECODE_TEMPLATE points at /lampac/module/Sync/TimeCode/plugin.js from the base image.
if (template) {
  test('native migration cancels the previous timer and drops a stale dump', () => {
    const h = harness();
    const [old] = h.timers.keys();
    h.switchTo(2);
    assert.equal(h.timers.has(old), false);
    assert.equal(h.timers.size, 1);
    h.store.favorite = { card: [{ id: 42, original_title: 'Example', release_date: '2021' }] };
    h.bookmarks();
    assert.match(h.reads[0].url, /\/dump\?/);
    h.store.file_view_1 = { mark: { card: 'movie_42', time: 23 } };
    h.switchTo(1);
    h.reads[0].success({ rows: [] });
    assert.equal(h.posts.length, 0);
    h.reads[1].success({ rows: [] });
    assert.equal(h.posts.length, 1);
    assert.ok(h.store['lampac_timecode_cards:p1']);
    assert.equal(h.store.lampac_timecode_cards, undefined);
  });

  test('invalid native dump cannot start a bulk save, and a later read can recover', () => {
    const h = harness();
    h.store.favorite = { card: [{ id: 42 }] };
    h.store.file_view_1 = { mark: { card: 'movie_42', time: 23 } };
    h.bookmarks(); h.reads[0].success({ success: false });
    assert.equal(h.posts.length, 0);
    h.bookmarks(); h.reads[1].success({ rows: [] });
    assert.equal(h.posts.length, 1);
  });

  test('an incompatible upstream template aborts the patch', () => {
    assert.throws(() => execFileSync('python3', [patch, __filename], { stdio: 'pipe' }));
  });
}

if (template) test('an earlier native read cannot replace a newer local save', () => {
  const h = harness({ realSync: true });
  h.update();
  h.store.file_view_1.mark = { time: 23, updated: 5000 };
  h.save();
  h.reads[0].success({ mark: JSON.stringify({ time: 10, updated: 10 }) });
  assert.equal(h.store.file_view_1.mark.time, 23);
});
