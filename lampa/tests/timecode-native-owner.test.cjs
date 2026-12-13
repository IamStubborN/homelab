const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const guard = path.join(__dirname, '../mods/HomelabSync/native-owner.js');
const native = process.env.LAMPA_TEMPLATE && fs.readFileSync(process.env.LAMPA_TEMPLATE, 'utf8');

function harness() {
  const handlers = {}, workers = [], writes = [], requests = [];
  const listener = { follow(name, fn) { (handlers[name] ||= []).push(fn); }, send: (name, value) => emit(name, value) };
  const emit = (name, value) => (handlers[name] || []).forEach(fn => fn(value));
  const permit = { account: { id: 1, token: 'example', profile: { id: 1 } }, sync: true };
  const worker = (job, done) => workers.push(done);
  const pending = url => new Promise((resolve, reject) => requests.push({ url, resolve, reject }));
  const Lampa = {
    Listener: listener, Account: { Api: { load: pending }, Permit: permit, listener }, Player: { listener }, Favorite: { listener },
    Storage: { listener, get: (_, value) => value }, Worker: { json: worker, utils: worker },
    Cache: { getData: pending, rewriteData: pending,
      getDataAnyCase(store, key) { return new Promise(resolve => this.getData(store, key).then(resolve).catch(() => resolve(null))); } }
  };
  Lampa.Account.Bookmarks = {
    push(method, where, card) {
      writes.push([permit.account.id, permit.account.profile.id, method, where, card.id]);
      Lampa.Account.Api.load('bookmarks/' + method, {}, { type: where, card_id: card.id });
    }
  };
  const ctx = { Lampa, window: { Lampa, appready: true } };
  if (!process.env.NATIVE_RAW) {
    vm.runInNewContext(fs.readFileSync(guard, 'utf8'), ctx);
    vm.runInNewContext(fs.readFileSync(guard, 'utf8'), ctx);
  }
  function change(id, profile = id) {
    permit.account = { id, token: 'example', profile: { id: profile } };
    emit('change', { name: 'account' });
  }
  return { Lampa, ctx, permit, change, emit, workers, writes, requests };
}

for (const route of ['timeline', 'bookmarks']) {
  test(route + ' rejects late network and worker results, including A-B-A', async () => {
    const { Lampa: L, requests, workers, writes, change } = harness();
    const update = () => L.Account.Api.load(route + '/changelog?since=1').then(data => writes.push(data));
    const dump = () => L.Account.Api.load(route + '/dump').then(data => {
      const job = route === 'timeline' ? 'json' : 'utils';
      L.Worker[job]({ type: job === 'json' ? 'parse' : 'account_bookmarks_parse', data }, e => writes.push(e.data));
    });
    const first = update(), second = dump();
    requests[1].resolve('rows'); await second;
    change(2); change(1);
    requests[0].resolve('previous'); await first;
    workers[0]({ data: 'old dump' });
    const third = update(); requests[2].resolve('current'); await third;
    assert.deepEqual(writes, ['current']);
  });
}

test('late bookmark cache and tracker callbacks cannot revive a previous account', async () => {
  const { Lampa: L, requests, writes, change } = harness();
  const calls = ['getData', 'getDataAnyCase', 'rewriteData'].map(method =>
    L.Cache[method]('other', method === 'getDataAnyCase' ? 'account_bookmarks_sync' : 'account_bookmarks_1')
      .then(() => writes.push('stale')).catch(() => writes.push('fallback')));
  change(2); requests[0].reject(new Error('offline')); requests[1].resolve({}); requests[2].resolve();
  await Promise.all(calls);
  assert.deepEqual(writes, []);
});

test('native player close cannot save an old timeline to the current account', () => {
  const { emit, writes, change } = harness();
  const timeline = { handler() { writes.push(this.time); }, time: 23 };
  emit('start', { timeline }); timeline.handler();
  change(2); timeline.time = 35; timeline.handler();
  change(1); timeline.handler();
  assert.deepEqual(writes, [23]);
});

test('unrelated operations and current profile errors keep native behavior', async () => {
  const { Lampa: L, workers, requests, change, writes } = harness();
  const first = L.Account.Api.load('person/list').then(data => writes.push(data));
  L.Worker.json({ type: 'parse' }, () => writes.push('json'));
  change(2); workers[0](); requests[0].resolve('list'); await first;
  const second = L.Account.Api.load('bookmarks/dump').then(() => {}).catch(() => writes.push('retry'));
  requests[1].reject(new Error('offline')); await second;
  assert.deepEqual(writes, ['json', 'list', 'retry']);
});

test('late CUB storage responses only suppress profile-bound fields', () => {
  const { emit, change, writes } = harness();
  const options = ['online_view', 'torrents_view', 'other'].map(field => ({
    url: 'https://example.test/api/storage/data/' + field + '/array_string?full=true',
    headers: { profile: 1, token: 'example' }, complite() { writes.push(field); }
  }));
  options.forEach(params => emit('request_before', { params }));
  options[0].complite();
  change(2); change(1);
  options.forEach(params => emit('request_before', { params }));
  options.forEach(item => item.complite());
  assert.deepEqual(writes, ['online_view', 'other']);
});

test('native queued bookmark from a previous owner cannot use the active account', async () => {
  const { Lampa: L, change, requests } = harness();
  const push = id => L.Favorite.listener.send('add', { where: 'like', card: { id } });
  const post = id => L.Account.Api.load('bookmarks/add', {}, { type: 'like', card_id: id });
  push(42); const first = post(42);
  push(43); change(2); push(43);
  requests[0].resolve(); await first;
  const old = post(43);
  assert.equal(requests.length, 1);
  await assert.rejects(old);
  const next = post(43);
  assert.equal(requests.length, 2);
  requests[1].resolve(); await next;
});

if (native) test('upstream CUB worker, changelog, native player close and bookmark parser', async () => {
  const { Lampa: L, ctx, change, requests, workers, writes, permit, emit } = harness();
  Object.assign(ctx, {
    Api$1: L.Account.Api, AppWorker: L.Worker, permit, changelog_max: 500,
    tracker: { time: () => ctx.since, version: () => 1, update: () => writes.push('tracker') },
    Timeline$2: { update: () => writes.push('timeline') },
    Storage: { value: () => true, cache: () => ({}), set: () => writes.push('storage') },
    Arrays: { isArray: Array.isArray, extend() {} }, createMap: () => writes.push('map'), updateChannels() {},
    work$1: { timeline: { handler: () => writes.push('player') } }
  });
  for (const fn of ['update$e', 'saveTimeView', 'rawToCard']) {
    const start = native.indexOf('  function ' + fn + '(');
    assert.ok(start >= 0);
    vm.runInNewContext(native.slice(start, native.indexOf('\n  }', start) + 4), ctx);
  }
  ctx.since = 0; ctx.update$e(); requests[0].resolve('dump'); await Promise.resolve();
  ctx.since = Date.now(); ctx.update$e();
  const parsing = ctx.Api$1.load('bookmarks/dump').then(() => ctx.rawToCard([], () => writes.push('cache')));
  requests[2].resolve('bookmarks'); await parsing;
  emit('start', ctx.work$1);
  change(2);
  ctx.saveTimeView(); workers[0]({ data: { timelines: {} } }); workers[1]({ data: [] });
  requests[1].resolve({ timelines: { mark: {} } }); await Promise.resolve();
  assert.deepEqual(writes, []);
});

test('a current native dump can initialize an empty profile without copying a guest file', async () => {
  const { Lampa: L, requests, workers, writes } = harness();
  L.Storage.value = () => null;
  L.Storage.set = (key, value) => writes.push([key, Object.keys(value)]);
  const pending = L.Account.Api.load('timeline/dump').then(data => {
    L.Worker.json({ type: 'parse', data }, () => writes.push('applied'));
  });
  requests[0].resolve('rows'); await pending;
  workers[0]();
  assert.deepEqual(writes, [['file_view_1', []], 'applied']);
});

for (const method of ['add', 'remove']) {
  test('deferred ' + method + ' waits for original CUB account and refreshed profile', async () => {
    const { Lampa: L, requests, change, writes, workers } = harness();
    L.Favorite.listener.send(method, { where: 'like', card: { id: 45 }, method: 'id' });
    change(1, 2);
    await assert.rejects(L.Account.Api.load('bookmarks/' + method, {}, { type: 'like', card_id: 45, id: 999 }));
    const refresh = async () => {
      const result = L.Account.Api.load('bookmarks/changelog?since=1').then(() => {});
      requests.at(-1).resolve({ changelog: [] });
      await result;
    };
    await refresh();
    change(2, 1); await refresh();
    assert.deepEqual(writes, []);
    change(1);
    const dump = L.Account.Api.load('bookmarks/dump').then(data => {
      L.Worker.utils({ type: 'account_bookmarks_parse', data }, () => {});
    });
    requests.at(-1).resolve('rows'); await dump;
    assert.deepEqual(writes, []);
    workers[0]();
    await refresh();
    assert.deepEqual(writes, [[1, 1, method, 'like', 45]]);
  });
}

function upstreamQueue() {
  const { Lampa: L, ctx, change, permit, requests } = harness();
  const posts = [];
  const load = L.Account.Api.load;
  Object.assign(ctx, {
    Api$1: { load(url, params, post) {
      const before = requests.length;
      const result = load(url, params, post);
      if (requests.length !== before) posts.push([permit.account.id, url, post.id]);
      return result;
    } },
    permit, push_queue: [], push_running: false, bookmarks: [],
    Utils$1: { clearCard: card => card }, Arrays: { clone: structuredClone },
    clearTimeout() {}, setTimeout() {}, update_timer: null
  });
  for (const fn of ['processQueue', 'push$7']) {
    const start = native.indexOf('  function ' + fn + '(');
    assert.ok(start >= 0);
    vm.runInNewContext(native.slice(start, native.indexOf('\n  }', start) + 4), ctx);
  }
  L.Favorite.listener.follow('remove', e => ctx.push$7('remove', e.where, e.card));
  L.Account.Bookmarks.push = (method, type, card) => L.Favorite.listener.send(method, { method: 'id', where: type, card });
  L.Favorite.listener.follow('add', e => ctx.push$7('add', e.where, e.card));
  return { L, ctx, change, requests, posts };
}

if (native) test('upstream processQueue sends a deferred removal only with the original refreshed row id', async () => {
  const { L, ctx, change, requests, posts } = upstreamQueue();
  L.Account.Bookmarks.push('remove', 'like', { id: 1 });
  L.Account.Bookmarks.push('remove', 'like', { id: 2 });
  change(2);
  ctx.bookmarks = [{ id: 999, card_id: 2, type: 'like' }];
  requests[0].resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posts, [[1, 'bookmarks/remove', 0]]);
  change(1);
  const refresh = L.Account.Api.load('bookmarks/changelog?since=0').then(() => {
    ctx.bookmarks = [{ id: 42, card_id: 2, type: 'like' }];
  });
  requests.at(-1).resolve(); await refresh;
  assert.deepEqual(posts, [[1, 'bookmarks/remove', 0], [1, 'bookmarks/remove', 42]]);
});

test('a later add in A supersedes an unsent removal after A-B-A', async () => {
  const { Lampa: L, change, requests, writes } = harness();
  L.Favorite.listener.send('remove', { method: 'id', where: 'like', card: { id: 43 } });
  change(2); change(1);
  const refresh = L.Account.Api.load('bookmarks/changelog?since=0').then(() => {});
  requests[0].resolve(); await refresh;
  L.Favorite.listener.send('add', { where: 'like', card: { id: 43 } });
  await assert.rejects(L.Account.Api.load('bookmarks/remove', {}, { type: 'like', card_id: 43 }));
  assert.deepEqual(writes, []);
  L.Account.Api.load('bookmarks/add', {}, { type: 'like', card_id: 43 });
  assert.deepEqual(requests.map(r => r.url), ['bookmarks/changelog?since=0', 'bookmarks/add']);
});

if (native) test('upstream queue keeps the newest decision on a fast return to A', async () => {
  const { L, change, requests, posts } = upstreamQueue();
  L.Account.Bookmarks.push('add', 'like', { id: 42 });
  L.Account.Bookmarks.push('remove', 'like', { id: 43 });
  change(2); change(1);
  const refresh = L.Account.Api.load('bookmarks/changelog?since=0').then(() => {});
  requests[1].resolve(); await refresh;
  L.Account.Bookmarks.push('add', 'like', { id: 43 });
  requests[0].resolve(); await new Promise(resolve => setImmediate(resolve));
  requests[2].resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posts, [[1, 'bookmarks/add', 0], [1, 'bookmarks/add', 0]]);
});

test('external playback captures current and playlist handlers at create, without start', () => {
  const { emit, writes, change } = harness();
  const episode = hash => ({ timeline: { hash, handler(time) { writes.push([this.hash, time]); } } });
  const data = { ...episode(1), playlist: [episode(2), episode(3), {}] };
  emit('create', { data });
  const handlers = [data.timeline, data.playlist[0].timeline, data.playlist[1].timeline];
  const saved = handlers.map(road => road.handler.bind(road));
  emit('external', data);
  saved[0](10);
  change(2); saved[0](20); saved[1](30);
  change(1); saved[2](40);
  assert.deepEqual(writes, [[1, 10]]);
});

if (native) test('Android timeCall after external playback cannot save for another owner or generation', () => {
  const { ctx, emit, writes, change, Lampa } = harness();
  Lampa.Timeline = { view: () => ({ time: 0, duration: 100, percent: 0 }) };
  Object.assign(ctx, {
    resolveCard() {}, checkVersion: () => true, AndroidJS: { openPlayer() {} }, timeCallback: {}
  });
  for (const fn of ['openPlayer', 'timeCall']) {
    const start = native.indexOf('  function ' + fn + '(');
    assert.ok(start >= 0);
    vm.runInNewContext(native.slice(start, native.indexOf('\n  }', start) + 4), ctx);
  }
  const episode = hash => ({ timeline: { hash, handler(percent, time) { writes.push([hash, percent, time]); } } });
  const data = { ...episode(10), playlist: [episode(11), episode(12), episode(13)] };
  emit('create', { data });
  ctx.openPlayer('https://example.test/video', data);
  emit('external', data);
  const callback = hash => ctx.timeCall({ hash, percent: 50, time: 50, duration: 100 });
  callback(11);
  change(2); callback(10); callback(12);
  change(1); callback(13);
  assert.deepEqual(writes, [[11, 50, 50]]);
});
