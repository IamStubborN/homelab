const {test} = require('node:test');
const assert = require('node:assert/strict');
const {harness, flush} = require('./ux-harness.cjs');

const native = (card, position = 97) => ({hash: card, watched_at: 1, duration: 100, position,
  extra: JSON.stringify({card, season: 1, episode: 2})});

test('300 completed movies cost one native index pass and at most one cache write', async t => {
  const h = harness(t);
  let requests = 0, writes = 0, parsed = 0;
  const set = h.L.Storage.set, extra = h.sync.extra;
  h.L.Storage.set = (...args) => { writes++; set(...args); };
  h.sync.extra = row => { parsed++; return extra(row); };
  h.L.Api.sources.tmdb.get = (url, params, done) => { requests++; done({title: url}); };
  h.syncRows(Array.from({length: 300}, (_, i) => native('movie_' + (i + 1))));
  h.run('mods/HomelabSync/continue.js');
  h.window.homelabContinue.load();
  h.calls[0].finish({version: 1, items: []}); await flush();
  assert.equal(h.window.homelabContinue.list().length, 0);
  t.diagnostic(JSON.stringify({requests, writes, parsed}));
  assert.equal(requests, 0);
  assert.ok(writes <= 1);
  assert.equal(parsed, 300);
});

test('unknown TV schedules and missing movie titles retry after transient errors', async t => {
  const h = harness(t), paths = [];
  h.L.Api.sources.tmdb.get = (path, params, done, fail) => {
    paths.push(path);
    if (paths.length <= 2) fail();
    else done({title: path, seasons: [{season_number: 1, episode_count: 2}]});
  };
  h.syncRows([native('movie_1', 50), native('tv_2')]);
  h.run('mods/HomelabSync/continue.js');
  for (const ms of [0, 16000, 60000]) {
    h.tick(ms); h.window.homelabContinue.load();
    h.calls.at(-1).finish({version: 1, items: []}); await flush();
  }
  assert.deepEqual(paths.sort(), ['movie/1','movie/1','tv/2','tv/2']);
  assert.deepEqual(Array.from(h.window.homelabContinue.list(), x => x.title), ['movie/1']);
});

const movie = {card: 'movie_1', title: 'Movie', position: 30, duration: 100, observed: 1, revision: 'r1'};
const series = {...movie, card: 'tv_2', season: 1, episode: 2, position: 95};
const response = {version: 1, items: [movie, series], watching: [{card: movie.card}],
  fresh: [{card: series.card, next: {season: 2, episode: 1}}]};

function startHome(h) {
  h.window.homelabSyncConfig = {homeRows: 1};
  h.run('mods/HomelabSync/continue.js');
  h.rows[0].call()(data => data.params.createInstance().create());
  return h.window.homelabContinue;
}

test('server row descriptors leave revisions intact and do not shadow optimistic saves', async t => {
  const h = harness(t);
  h.L.Api.sources.tmdb.get = () => {};
  const api = startHome(h);
  assert.match(h.calls[0].url, /homelab-sync\/home\?/);
  h.calls[0].finish(response); await flush();
  assert.equal(api.list()[0].fresh, true);
  assert.equal(api.list()[0].season, 2);
  assert.equal(h.storage.get('homelab_continue_cache').items[1].episode, 2);
  api.dismiss(series.card);
  assert.equal(JSON.parse(h.calls.at(-1).options.body).baseRevision, 'r1');
  assert.deepEqual(Array.from(api.list(), i => i.card), ['movie_1']);
  h.calls.at(-1).finish({success: true, revision: 'r2', observed: 10}); await flush();
  assert.equal(api.list().length, 1);
});

test('missing home route falls back to the original resume contract', async t => {
  const h = harness(t), api = startHome(h);
  h.calls[0].finish({}, 404); await flush();
  assert.match(h.calls.at(-1).url, /homelab-sync\/resume\?/);
  h.calls.at(-1).finish({version: 1, items: [movie]}); await flush();
  assert.equal(api.list()[0].revision, 'r1');
});

test('restart offline restores the right profile including native-only cards and new episodes', async t => {
  const h = harness(t);
  h.syncRows([native('movie_9', 30)]);
  h.L.Api.sources.tmdb.get = () => {};
  startHome(h);
  h.calls[0].finish({...response, watching: [...response.watching, {card: 'movie_9'}]}); await flush();
  h.syncRows([]); h.profile('b');
  h.calls.at(-1).finish({version: 1, items: [], watching: [], fresh: []}); await flush();
  const cached = JSON.parse(JSON.stringify(h.storage.get('homelab_continue_cache')));
  t.mock.timers.reset();
  const other = harness(t);
  other.storage.set('homelab_continue_cache', cached);
  other.sync.loaded = () => false;
  const api = startHome(other);
  assert.deepEqual(Array.from(api.list(), i => i.card), ['tv_2', 'movie_1', 'movie_9']);
  other.calls[0].fail(); await flush();
  assert.equal(api.list()[0].fresh, true);
  other.profile('b'); assert.equal(api.list().length, 0);
});

test('a progress change only repaints the affected tile', async t => {
  const h = harness(t);
  h.L.Api.sources.tmdb.get = () => {};
  const api = startHome(h);
  h.calls[0].finish(response); await flush();
  const tiles = h.elements.filter(e => e.classes.has('homelab-resume-card'));
  const overlay = tiles[1].find('.card-watched__body'), line = overlay.children[0];
  h.tick(16000); api.load();
  h.calls.at(-1).finish({...response, items: [{...movie, position: 60, revision: 'r2'}, series]}); await flush();
  assert.equal(overlay.children[0], line);
  assert.equal(api.list()[1].position, 60);
});

test('synchronous metadata is batched with the read and schedules reach the next server projection', async t => {
  const h = harness(t);
  let writes = 0;
  const set = h.L.Storage.set;
  h.L.Storage.set = (...args) => { writes++; set(...args); };
  h.L.Api.sources.tmdb.get = (url, params, done) => done({title: url, seasons: [{season_number: 1, episode_count: 3}],
    last_episode_to_air: {season_number: 1, episode_number: 3, air_date: '2026-01-01'}});
  h.syncRows([native('movie_9', 30), native('tv_8')]);
  const api = startHome(h);
  h.calls[0].finish({version: 1, items: [], watching: [{card: 'movie_9'}, {card: 'tv_8', next: {season: 1, episode: 3}}], fresh: []});
  await flush();
  assert.equal(writes, 1);
  assert.equal(api.list()[0].fresh, true);
  h.tick(16000); api.load();
  const query = JSON.parse(h.calls.at(-1).options.body);
  assert.equal(query.schedules.tv_8.aired.episode, 3);
  assert.equal(query.native.length, 2);
  assert.equal(query.native[0].title, undefined);
});

test('old TMDB callback cannot cross A to B to A, successful empty TimeCode clears offline cards', async t => {
  const h = harness(t), callbacks = [];
  let loaded = false;
  h.sync.loaded = () => loaded;
  h.storage.set('homelab_continue_cache', {scope: 'a', native: [{...movie, card: 'movie_7'}]});
  h.L.Api.sources.tmdb.get = (url, params, done) => callbacks.push(done);
  const api = startHome(h);
  assert.equal(api.list()[0].card, 'movie_7');
  loaded = true;
  assert.equal(api.list().length, 0);
  h.calls[0].finish(response); await flush();
  h.profile('b'); h.profile('a');
  callbacks[0]({title: 'Outdated'});
  assert.equal(api.list()[0].title, 'Movie');
});

test('a concurrent acknowledgement takes precedence over a stale row response', async t => {
  const h = harness(t), api = startHome(h);
  h.calls[0].finish(response); await flush();
  h.tick(16000); api.load();
  const read = h.calls.at(-1);
  api.dismiss('movie_1');
  h.calls.at(-1).finish({success: true, revision: 'r2', observed: 5}); await flush();
  read.finish(response); await flush();
  assert.equal(api.list().some(item => item.card === 'movie_1'), false);
  assert.equal(api.cursor('movie_1').cursor.revision, 'r2');
});

test('a failed last callback still flushes the successful metadata once', async t => {
  const h = harness(t), callbacks = [];
  let writes = 0;
  const set = h.L.Storage.set;
  h.L.Storage.set = (...args) => { writes++; set(...args); };
  h.L.Api.sources.tmdb.get = (url, params, done, fail) => callbacks.push({done, fail});
  h.syncRows([native('movie_9', 30), native('movie_10', 40), native('movie_11', 50)]);
  startHome(h);
  h.calls[0].finish({version: 1, items: [], watching: [], fresh: []}); await flush();
  const before = writes;
  callbacks[0].done({title: 'First'}); callbacks[1].done({title: 'Second'}); callbacks[2].fail();
  assert.equal(writes - before, 1);
  assert.equal(h.storage.get('homelab_continue_cache').metadata.movie_9.title, 'First');
});

test('history lookup can resume outside the twenty home tiles', async t => {
  const h = harness(t);
  const items = Array.from({length: 25}, (_, i) => ({...movie, card: 'movie_' + (i + 1), observed: i + 1}));
  const api = startHome(h);
  h.calls[0].finish({version: 1, items, watching: items.slice(-20).map(({card}) => ({card})), fresh: []}); await flush();
  assert.equal(api.list().length, 20);
  assert.equal(api.find('movie_1').revision, 'r1');
  api.dismiss('movie_1');
  assert.equal(api.find('movie_1'), undefined);
});

test('legacy local cache migrates without copying profile query strings', async t => {
  const h = harness(t), key = 'fixture:token=example';
  h.sync.scope = () => key;
  h.L.Utils.hash = value => String([...value].reduce((n, c) => (n * 31 + c.charCodeAt(0)) | 0, 0));
  h.storage.set('homelab_continue_cache', {scope: key, items: [movie]});
  const api = startHome(h);
  assert.equal(api.list()[0].card, 'movie_1');
  h.calls[0].finish(response); await flush();
  assert.equal(JSON.stringify(h.storage.get('homelab_continue_cache')).includes('token='), false);
});

test('offline replay preserves newer native episodes, revivals and deletions without changing revisions', async t => {
  const h = harness(t);
  const base = {...series, position: 15, episode: 1, timeline: '1'};
  const items = [base, {card: 'tv_3', observed: 1, deleted: true, revision: 'r3'},
    {...base, card: 'tv_4', timeline: '4'}, {...base, card: 'tv_5', timeline: '5', torrent: 'a'.repeat(40)},
    {...movie, timeline: '6'}];
  h.syncRows([
    {...native('tv_2', 70), watched_at: 200001},
    {...native('tv_3', 70), watched_at: 200001},
    {...native('tv_4', 0), hash: '4', deleted: true, watched_at: 200001},
    {...native('tv_5', 70), hash: '5', extra: JSON.stringify({card: 'tv_5', season: 1, episode: 1}), watched_at: 200001},
    {...native('movie_1', 95), hash: '6', watched_at: 200001}
  ]);
  const api = startHome(h);
  h.calls[0].finish({...response, items, fresh: [], watching: items.filter(i => !i.deleted).map(i => ({card: i.card}))}); await flush();
  const state = api => Array.from(api.list(), i => [i.card, i.episode, i.position, i.revision, i.torrent]);
  assert.deepEqual(state(api), [['tv_2', 2, 70, 'r1', undefined], ['tv_3', 2, 70, 'r3', undefined], ['tv_5', 1, 70, 'r1', 'a'.repeat(40)]]);
  const cached = JSON.parse(JSON.stringify(h.storage.get('homelab_continue_cache')));
  assert.equal(cached.items[0].episode, 1);
  assert.equal(cached.items[1].deleted, true);
  t.mock.timers.reset();
  const other = harness(t);
  other.storage.set('homelab_continue_cache', cached);
  other.sync.loaded = () => false;
  const offline = startHome(other);
  other.calls[0].fail(); await flush();
  assert.deepEqual(state(offline), state(api));
  offline.dismiss('tv_3');
  assert.equal(JSON.parse(other.calls.at(-1).options.body).baseRevision, 'r3');
});

test('TimeCode arriving after the server rows updates DOM and cache inside the network throttle', async t => {
  const h = harness(t);
  let loaded = false;
  h.sync.loaded = () => loaded;
  const api = startHome(h);
  h.calls[0].finish({version: 1, items: [], watching: [], fresh: []}); await flush();
  const tiles = () => h.elements.filter(e => e.classes.has('homelab-resume-card') && !e.removed).length;
  assert.equal(tiles(), 0);
  h.tick(1000); loaded = true;
  h.syncRows([native('movie_9', 40)]); h.syncPublish(); await flush();
  assert.equal(tiles(), 1);
  assert.equal(api.list()[0].position, 40);
  assert.equal(h.storage.get('homelab_continue_cache').native[0].card, 'movie_9');
  assert.equal(h.calls.length, 1);
  h.syncRows([]); h.syncPublish(); await flush();
  assert.equal(tiles(), 0);
  assert.equal(h.storage.get('homelab_continue_cache').native.length, 0);
});

test('a successful title lookup does not suppress the first schedule check after completion', async t => {
  const h = harness(t);
  let requests = 0;
  h.L.Api.sources.tmdb.get = (url, params, done) => {
    requests++;
    done(requests === 1 ? {name: 'Series'} : {name: 'Series', seasons: [{season_number: 1, episode_count: 1}]});
  };
  h.run('mods/HomelabSync/continue.js');
  const api = h.window.homelabContinue;
  const item = {...series, title: undefined, episode: 1, position: 30};
  api.load(); h.calls[0].finish({version: 1, items: [item]}); await flush();
  h.tick(65000); api.load();
  h.calls.at(-1).finish({version: 1, items: [{...item, position: 95, revision: 'r2'}]}); await flush();
  assert.equal(requests, 2);
  assert.equal(api.list().length, 0);
});

test('filtering twenty completed series immediately enriches the movie that becomes visible', async t => {
  const h = harness(t);
  const paths = [];
  h.L.Api.sources.tmdb.get = (url, params, done) => {
    paths.push(url);
    done(url === 'movie/1' ? {title: 'Visible'} : {name: 'Series', seasons: [{season_number: 1, episode_count: 2}]});
  };
  h.syncRows([...Array.from({length: 20}, (_, i) => ({...native('tv_' + (i + 1)), watched_at: i + 2})), native('movie_1', 40)]);
  h.run('mods/HomelabSync/continue.js');
  const api = h.window.homelabContinue;
  api.load(); h.calls[0].finish({version: 1, items: []}); await flush();
  assert.equal(api.list()[0].title, 'Visible');
  assert.equal(paths.length, 21);
});

test('a native batch and the matching home response share a single cache update', async t => {
  const h = harness(t);
  let writes = 0, requests = 0, parsed = 0;
  const set = h.L.Storage.set, extra = h.sync.extra;
  h.L.Storage.set = (...args) => { writes++; set(...args); };
  h.sync.extra = row => { parsed++; return extra(row); };
  h.L.Api.sources.tmdb.get = () => { requests++; };
  let pulled;
  h.sync.pull = done => { pulled = done; };
  startHome(h);
  h.syncRows(Array.from({length: 300}, (_, i) => native('movie_' + (i + 1))));
  pulled(); h.syncPublish();
  assert.equal(JSON.parse(h.calls[0].options.body).native.length, 0);
  h.calls[0].finish({version: 1, items: [], watching: [], fresh: []}); await flush();
  t.diagnostic(JSON.stringify({requests, writes, parsed}));
  assert.deepEqual({requests, writes, parsed}, {requests: 0, writes: 1, parsed: 300});
});

test('one asynchronous schedule exposes a movie even when the remaining nineteen requests fail', async t => {
  const h = harness(t), pending = [];
  h.L.Api.sources.tmdb.get = (url, params, done, fail) => pending.push({url, done, fail});
  h.syncRows([...Array.from({length: 20}, (_, i) => ({...native('tv_' + (i + 1)), watched_at: i + 2})), native('movie_1', 40)]);
  h.run('mods/HomelabSync/continue.js');
  const api = h.window.homelabContinue;
  api.load(); h.calls[0].finish({version: 1, items: []}); await flush();
  assert.equal(pending.length, 4);
  pending[0].done({name: 'Series', seasons: [{season_number: 1, episode_count: 2}]});
  assert.equal(api.list().at(-1).card, 'movie_1');
  for (let i = 1; i < pending.length; i++) {
    if (pending[i].url === 'movie/1') pending[i].done({title: 'Visible'});
    else pending[i].fail();
  }
  assert.equal(pending.filter(request => request.url === 'movie/1').length, 1);
  assert.equal(api.list().at(-1).title, 'Visible');
});
