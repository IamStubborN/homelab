const {test} = require('node:test');
const assert = require('node:assert/strict');
const {harness, flush} = require('./ux-harness.cjs');

const saved = {card: 'tv_42', title: 'Series', kind: 'torrent', torrent: 'a'.repeat(40), index: 1,
  timeline: '42', season: 1, episode: 2, position: 30, duration: 120, observed: 1000, revision: 'r1'};
const body = call => JSON.parse(call.options.body);

async function start(t, item = saved) {
  const h = harness(t);
  h.run('mods/HomelabSync/continue.js');
  h.api = h.window.homelabContinue;
  h.api.load();
  h.calls[0].finish({version: 1, items: [item]});
  await flush();
  h.play = position => {
    h.start({card: {id: 42, name: 'Series'}, season: 1, episode: 2, timeline: {hash: '42'},
      homelab_torrent_hash: saved.torrent, homelab_file_index: 1});
    h.video().currentTime = position;
    h.videoEvent('timeupdate');
  };
  return h;
}

test('380s offline and a second device advances the card, stale rewinds are discarded and reread', async t => {
  const h = await start(t);
  h.play(12);
  const post = h.calls.at(-1);
  assert.match(post.url, /resume\/v2\?/);
  assert.equal(body(post).baseRevision, 'r1');
  h.video().currentTime = 15; h.videoEvent('timeupdate'); h.destroy();
  for (const wait of [5000, 15000, 60000, 300000]) {
    h.calls.at(-1).fail(); await flush(); h.tick(wait);
    assert.equal(h.calls.at(-1).options.body, post.options.body);
  }
  h.calls.at(-1).finish({success: true, stale: true, revision: 'r2'}); await flush();
  assert.equal(h.api.list()[0].position, 30);
  const read = h.calls.at(-1);
  assert.equal(read.options.method, undefined);
  read.finish({version: 1, items: [{...saved, position: 70, revision: 'r2'}]}); await flush();
  assert.equal(h.api.list()[0].position, 70);
  assert.equal(h.storage.get('homelab_continue_cache').items[0].position, 70);
  h.tick(300000); assert.equal(h.calls.at(-1), read);
});

test('lost acknowledgement retries unchanged and a queued rewind follows only its own accepted revision', async t => {
  const h = await start(t);
  h.play(40);
  const first = h.calls.at(-1);
  h.video().currentTime = 12; h.videoEvent('timeupdate'); h.destroy();
  first.fail(); await flush(); h.tick(5000);
  assert.equal(h.calls.at(-1).options.body, first.options.body);
  h.calls.at(-1).finish({success: true, observed: 1010, revision: 'r2'}); await flush();
  const next = body(h.calls.at(-1));
  assert.equal(next.position, 12);
  assert.equal(next.baseRevision, 'r2');
  h.calls.at(-1).finish({success: true, observed: 1020, revision: 'r3'}); await flush();
  assert.equal(h.api.list()[0].observed, 1020);
  assert.equal(h.storage.get('homelab_continue_cache').items[0].revision, 'r3');
});

test('GET started before deletion cannot restore the tile or its cached version', async t => {
  const h = await start(t);
  h.tick(15000); h.api.load();
  const read = h.calls.at(-1);
  h.api.dismiss(saved.card);
  const post = h.calls.at(-1);
  assert.equal(body(post).baseRevision, 'r1');
  post.finish({success: true, observed: 1010, revision: 'r2'}); await flush();
  read.finish({version: 1, items: [saved]}); await flush();
  assert.equal(h.api.list().length, 0);
  assert.equal(h.storage.get('homelab_continue_cache').items[0].deleted, true);
  h.play(10);
  assert.equal(body(h.calls.at(-1)).baseRevision, 'r2');
});

test('profile switch retains retry in its owner and never exposes it to the other profile', async t => {
  const h = await start(t);
  h.play(40); h.destroy();
  const post = h.calls.at(-1);
  h.profile('b'); assert.equal(post.options.signal.aborted, false);
  h.calls.at(-1).finish({version: 1, items: []}); await flush();
  post.fail(); await flush(); h.tick(5000);
  const retry = h.calls.at(-1);
  assert.equal(retry.url, post.url);
  assert.equal(retry.options.body, post.options.body);
  retry.finish({success: true, observed: 1010, revision: 'r2'}); await flush();
  assert.equal(h.api.list().length, 0);
  assert.equal(h.storage.get('homelab_continue_cache').scope, 'b');
  h.profile('a'); assert.equal(h.api.list()[0].position, 40);
});

test('a background read cannot rebase an active player or an edit after a conflict', async t => {
  const h = await start(t);
  h.play(12);
  h.calls.at(-1).finish({success: true, observed: 1100, revision: 'r2'}); await flush();
  h.api.load();
  const winner = {...saved, position: 72, observed: 1200, revision: 'r3'};
  h.calls.at(-1).finish({version: 1, items: [winner]}); await flush();
  h.tick(15000); h.video().currentTime = 20; h.videoEvent('timeupdate');
  assert.equal(body(h.calls.at(-1)).baseRevision, 'r2');
  h.calls.at(-1).finish({success: true, stale: true, revision: 'r3'}); await flush();
  const refresh = h.calls.at(-1);
  refresh.finish({version: 1, items: [winner]}); await flush();
  h.tick(15000); h.video().currentTime = 25; h.videoEvent('timeupdate'); h.destroy();
  assert.equal(h.calls.at(-1), refresh);
  assert.equal(h.api.list()[0].position, 72);
  h.play(10); assert.equal(body(h.calls.at(-1)).baseRevision, 'r3');
});

test('a stale response supersedes an already-running GET and the late result stays ignored', async t => {
  const h = await start(t);
  h.tick(15000); h.api.load();
  const late = h.calls.at(-1);
  h.api.dismiss(saved.card);
  h.calls.at(-1).finish({success: true, stale: true, revision: 'r2'}); await flush();
  assert.equal(late.options.signal.aborted, true);
  h.calls.at(-1).finish({version: 1, items: [{...saved, position: 78, revision: 'r2'}]}); await flush();
  late.finish({version: 1, items: [saved]}); await flush();
  assert.equal(h.api.list()[0].position, 78);
  assert.equal(h.storage.get('homelab_continue_cache').items[0].revision, 'r2');
});

for (const action of ['open', 'source', 'changed']) test('home menu after late sync: ' + action, async t => {
  const h = await start(t), opened = [];
  h.L.Router.call = (route, card) => opened.push([route, card.id]);
  h.window.HomelabSources = {browse(item) { opened.push([item.episode, item.position, item.revision]); return true; }};
  h.rows[0].call()(data => data.params.createInstance().create());
  h.elements.find(e => e.classes.has('homelab-resume-card') && !e.removed).trigger('hover:long');
  h.tick(15000); h.api.load();
  const episode = action === 'changed' ? 3 : 2;
  h.calls.at(-1).finish({version:1, items:[{...saved, episode, position:78, revision:'r2'}]}); await flush();
  h.choose(h.select().items.find(item => item.action === (action === 'open' ? 'open' : 'source')));
  if (action === 'changed') {
    assert.equal(opened.length,0);
    assert.match(h.select().items[0].subtitle,/S1 E3/);
    h.choose(h.select().items[0]);
  }
  assert.deepEqual(opened, action === 'open' ? [['full',42]] : [[episode,78,'r2']]);
  assert.equal(h.calls.filter(call => call.options.method === 'POST').length,0);
});

test('a menu opened on another revision or profile cannot delete the replacement', async t => {
  const h = await start(t);
  h.rows[0].call()(data => data.params.createInstance().create());
  const tile = h.elements.find(e => e.classes.has('homelab-resume-card') && !e.removed);
  tile.trigger('hover:long');
  h.tick(15000); h.api.load();
  h.calls.at(-1).finish({version: 1, items: [{...saved, position: 78, revision: 'r2'}]}); await flush();
  h.choose(h.select().items.find(item => item.action === 'remove'));
  assert.equal(h.calls.filter(call => call.options.method === 'POST').length, 0);
  tile.trigger('hover:long');
  h.profile('b'); h.calls.at(-1).finish({version: 1, items: [saved]}); await flush();
  h.choose(h.select().items.find(item => item.action === 'remove'));
  assert.equal(h.calls.filter(call => call.options.method === 'POST').length, 0);
});

test('resolving a torrent keeps the revision selected before a background GET', async t => {
  const h = await start(t);
  h.tick(15000); h.api.load(); h.api.resume(h.api.list()[0]);
  h.calls.at(-1).finish({version: 1, items: [{...saved, position: 80, revision: 'r2'}]}); await flush();
  h.L.sourceLookup.success({file_stats: [{id: 1, path: 'Series.S01E02.mkv'}]});
  h.videoEvent('timeupdate');
  assert.equal(body(h.calls.at(-1)).baseRevision, 'r1');
});

for (const event of ['ready', 'external']) test('a late ' + event + ' cannot move playback to another profile', async t => {
  const h = await start(t);
  const data = {card: {id: 42, name: 'Series'}, season: 1, episode: 2, timeline: {hash: '42', time: 23, duration: 120},
    homelab_torrent_hash: saved.torrent, homelab_file_index: 1};
  h.L.Player.listener.send('create', {data}); h.L.Player.listener.send('start', data);
  h.profile('b'); h.L.Player.listener.send(event, data);
  h.video().currentTime = 42; h.videoEvent('timeupdate');
  assert.equal(h.calls.filter(call => call.options.method === 'POST').length, 0);
  assert.equal(h.api.list().length, 0);
});

test('a late ack cannot roll back a newer confirmed server version', async t => {
  const h = await start(t);
  h.tick(15000); h.play(32); h.destroy();
  const post = h.calls.at(-1);
  h.api.load(); h.calls.at(-1).finish({version: 1, items: [{...saved, observed: 25000, position: 80, revision: 'r3'}]});
  await flush();
  post.finish({success: true, observed: 15000, revision: 'r2'}); await flush();
  assert.equal(h.api.list()[0].position, 80);
  assert.equal(h.storage.get('homelab_continue_cache').items[0].revision, 'r3');
});

test('the next playlist episode waits for the previous episode final save', async t => {
  const h = await start(t);
  h.play(35);
  h.calls.at(-1).finish({success: true, revision: 'r2', observed: 1500}); await flush();
  h.video().currentTime = 38; h.videoEvent('timeupdate');
  h.start({card: {id: 42, name: 'Series'}, season: 1, episode: 3, continue_play: true, timeline: {hash: '43'},
    homelab_torrent_hash: saved.torrent, homelab_file_index: 2});
  const finalOld = h.calls.at(-1);
  assert.equal(body(finalOld).position, 38);
  h.video().currentTime = 15; h.videoEvent('timeupdate');
  finalOld.finish({success: true, revision: 'r3', observed: 1600}); await flush();
  assert.equal(body(h.calls.at(-1)).baseRevision, 'r3');
  assert.equal(body(h.calls.at(-1)).episode, 3);
  assert.equal(body(h.calls.at(-1)).position, 15);
});

test('a cold hand start adopts the initial GET only before its first measurement', async t => {
  const h = harness(t);
  h.run('mods/HomelabSync/continue.js');
  h.window.homelabContinue.load();
  h.start({card: {id: 42, name: 'Series'}, season: 1, episode: 2, timeline: {hash: '42'},
    homelab_torrent_hash: saved.torrent, homelab_file_index: 1});
  h.calls[0].finish({version: 1, items: [saved]}); await flush();
  h.video().currentTime = 13; h.videoEvent('timeupdate');
  assert.equal(body(h.calls.at(-1)).baseRevision, 'r1');
});

test('pressing play again before the first read keeps waiting for its revision', async t => {
  const h = harness(t), work = {card: {id: 42, name: 'Series'}, season: 1, episode: 2, timeline: {hash: '42'},
    homelab_torrent_hash: saved.torrent, homelab_file_index: 1};
  h.run('mods/HomelabSync/continue.js');
  h.window.homelabContinue.load();
  h.L.Player.listener.send('create', {data: work}); h.start(work); h.destroy();
  h.L.Player.listener.send('create', {data: work}); h.start(work);
  h.calls[0].finish({version: 1, items: [saved]}); await flush();
  h.video().currentTime = 13; h.videoEvent('timeupdate');
  assert.equal(body(h.calls.at(-1)).baseRevision, 'r1');
});

test('after a conflict duplicate ready and automatic playlist steps cannot take over the winner', async t => {
  const h = await start(t);
  h.play(12);
  h.calls.at(-1).finish({success: true, stale: true, revision: 'r2'}); await flush();
  const refresh = h.calls.at(-1);
  refresh.finish({version: 1, items: [{...saved, position: 72, revision: 'r2'}]}); await flush();
  assert.equal(h.notices.length, 1);
  h.L.Player.listener.send('ready', h.work());
  h.video().currentTime = 20; h.videoEvent('timeupdate'); h.destroy();
  h.start({card: {id: 42, name: 'Series'}, season: 1, episode: 3, continue_play: true, timeline: {hash: '43'},
    homelab_torrent_hash: saved.torrent, homelab_file_index: 2});
  h.video().currentTime = 10; h.videoEvent('timeupdate'); h.destroy();
  assert.equal(h.calls.at(-1), refresh);
  assert.equal(h.api.list()[0].position, 72);
});

test('the first read arriving after measurement cannot authorize a blind overwrite', async t => {
  const h = harness(t);
  h.run('mods/HomelabSync/continue.js');
  h.window.homelabContinue.load();
  h.start({card: {id: 42, name: 'Series'}, season: 1, episode: 2, timeline: {hash: '42'},
    homelab_torrent_hash: saved.torrent, homelab_file_index: 1});
  h.video().currentTime = 13; h.videoEvent('timeupdate');
  const post = h.calls.at(-1);
  assert.equal(body(post).baseRevision, '0');
  h.calls[0].finish({version: 1, items: [saved]}); await flush();
  post.fail(); await flush(); h.tick(5000);
  assert.equal(h.calls.at(-1).options.body, post.options.body);
});

for (const next of [{position: 5}, {deleted: true}]) test('a GET begun before an acknowledgement can carry a newer ' +
  (next.deleted ? 'deletion' : 'rewind'), async t => {
  const h = await start(t);
  h.tick(15000); h.play(32); h.destroy();
  const post = h.calls.at(-1);
  h.api.load(); const read = h.calls.at(-1);
  post.finish({success: true, observed: 15000, revision: 'r2'}); await flush();
  read.finish({version: 1, items: [{...saved, ...next, observed: 25000, revision: 'r3'}]}); await flush();
  assert.equal(h.api.list()[0]?.position, next.position);
  assert.equal(h.storage.get('homelab_continue_cache').items[0].revision, 'r3');
});

test('the native torrent picker keeps the selected version and rejects a different profile', async t => {
  const h = await start(t);
  const movie = {id: 42, name: 'Series'};
  const cursor = h.api.cursor(saved.card, saved.revision);
  const play = () => {
    h.start({card: movie, homelab_cursor: cursor, season: 1, episode: 2, timeline: {hash: '42'},
      homelab_torrent_hash: saved.torrent, homelab_file_index: 1});
    h.video().currentTime = 31; h.videoEvent('timeupdate');
  };
  h.tick(15000); h.api.load();
  h.calls.at(-1).finish({version: 1, items: [{...saved, position: 95, revision: 'r2'}]}); await flush();
  play();
  assert.equal(body(h.calls.at(-1)).baseRevision, 'r1');
  h.destroy(); h.calls.at(-1).finish({success: true, stale: true}); await flush();
  h.profile('b'); play();
  assert.equal(h.calls.filter(call => call.options.method === 'POST').length, 1);
  assert.equal(h.api.list().length, 0);
});

test('a late native chooser from a blank card cannot create a record in another profile', async t => {
  const h = await start(t);
  const movie = {id: 43, name: 'Other'};
  const cursor = h.api.cursor('tv_43');
  for (const profile of ['b', 'a']) {
    h.profile(profile);
    h.start({card: movie, homelab_cursor: cursor, season: 1, episode: 2, timeline: {hash: '43'},
      homelab_torrent_hash: saved.torrent, homelab_file_index: 1});
    h.video().currentTime = 31; h.videoEvent('timeupdate'); h.destroy();
  }
  assert.equal(h.calls.filter(call => call.options.method === 'POST').length, 0);
});

test('an explicit new create on a reused work may resume saving after a conflict', async t => {
  const h = await start(t);
  h.play(12);
  const work = h.work();
  h.calls.at(-1).finish({success: true, stale: true, revision: 'r2'}); await flush();
  h.calls.at(-1).finish({version: 1, items: [{...saved, position: 72, revision: 'r2'}]}); await flush();
  h.destroy();
  h.L.Player.listener.send('create', {data: work}); h.start(work);
  h.video().currentTime = 65; h.videoEvent('timeupdate');
  assert.equal(body(h.calls.at(-1)).baseRevision, 'r2');
});

test('replaying the first file of an open list after another episode follows the current record', async t => {
  const h = await start(t);
  const work = episode => ({card: {id: 42, name: 'Series'}, season: 1, episode, timeline: {hash: '4' + episode},
    homelab_torrent_hash: saved.torrent, homelab_file_index: episode});
  const play = (data, position) => {
    h.L.Player.listener.send('create', {data}); h.start(data);
    h.video().currentTime = position; h.videoEvent('timeupdate');
  };
  const answer = async revision => { h.calls.at(-1).finish({success: true, observed: 1010, revision}); await flush(); };
  const first = work(1);
  play(first, 12); assert.equal(body(h.calls.at(-1)).baseRevision, 'r1'); await answer('r2'); h.destroy();
  play(work(2), 14); assert.equal(body(h.calls.at(-1)).baseRevision, 'r2'); await answer('r3'); h.destroy();
  play(first, 16);
  assert.equal(body(h.calls.at(-1)).episode, 1);
  assert.equal(body(h.calls.at(-1)).baseRevision, 'r3');
});

test('replaying an open list after another device moved on follows the position it shows', async t => {
  const h = await start(t), work = {card: {id: 42, name: 'Series'}, season: 1, episode: 2, timeline: {hash: '42'},
    homelab_torrent_hash: saved.torrent, homelab_file_index: 1};
  h.L.Player.listener.send('create', {data: work}); h.start(work);
  h.video().currentTime = 12; h.videoEvent('timeupdate');
  h.calls.at(-1).finish({success: true, observed: 1010, revision: 'r2'}); await flush();
  h.destroy(); h.tick(15000); h.api.load();
  h.calls.at(-1).finish({version: 1, items: [{...saved, position: 72, observed: 2000, revision: 'r9'}]}); await flush();
  h.L.Player.listener.send('create', {data: work}); h.start(work);
  h.video().currentTime = 75; h.videoEvent('timeupdate');
  assert.equal(body(h.calls.at(-1)).baseRevision, 'r9');
});

for (const destroyFirst of [true, false]) test('automatic torrent episode keeps its owner across profile and destroy, destroy first ' + destroyFirst, async t => {
  const h = await start(t);
  h.api.resume(h.api.list()[0]);
  h.L.sourceLookup.success({file_stats: [{id: 1, path: 'Series.S01E02.mkv'}, {id: 2, path: 'Series.S01E03.mkv'}]});
  const ep3 = h.L.playlistData[1];
  if (destroyFirst) h.destroy();
  h.profile('b');
  if (!destroyFirst) h.destroy();
  ep3.continue_play = true; h.start(ep3);
  h.video().currentTime = 21; h.videoEvent('timeupdate');
  assert.equal(h.calls.some(call => call.options.method === 'POST' && call.url.includes('profile_id=b')), false);
  assert.equal(h.api.list().length, 0);
});

function restart(t, disk, owner = 'a') {
  t.mock.timers.reset();
  const h = harness(t);
  h.profile(owner);
  h.L.Utils.hash = text => require('node:crypto').createHash('sha256').update(text).digest('hex');
  h.window.localStorage = {
    get length() { return disk.size; },
    key: i => Array.from(disk.keys())[i],
    getItem: key => disk.get(key) ?? null,
    setItem: (key, value) => disk.set(key, value),
    removeItem: key => disk.delete(key)
  };
  h.run('mods/HomelabSync/continue.js');
  return h;
}

test('restart retries the exact owner edit before the pagehide tail, without storing a route', async t => {
  const disk = new Map(), h = restart(t, disk);
  h.start({card: {id: 42, title: 'Movie'}, timeline: {hash: '42'}, homelab_torrent_hash: saved.torrent,
    homelab_file_index: 1, url: 'https://media.example/?token=private', homelab_track_preferences: {url: 'private'}});
  h.video().currentTime = 27; h.videoEvent('timeupdate');
  const first = h.calls.find(c => c.options.method === 'POST');
  h.video().currentTime = 33; h.window.dispatchEvent({type: 'pagehide'});
  assert.equal(disk.size, 1);
  assert.doesNotMatch(JSON.stringify([...disk]), /uid=|private|https:/);
  const other = restart(t, disk, 'b');
  assert.equal(other.calls.length, 0);
  assert.equal(other.window.homelabContinue.list().length, 0);
  const back = restart(t, disk);
  assert.equal(back.calls[0].options.body, first.options.body);
  back.calls[0].finish({}, 401); await flush();
  assert.equal(disk.size, 1);
  back.window.dispatchEvent({type: 'online'});
  assert.equal(back.calls[1].options.body, first.options.body);
  back.calls[1].finish({success: true, revision: 'A'.repeat(64), observed: 2000}); await flush();
  assert.equal(body(back.calls[2]).position, 33);
  assert.equal(body(back.calls[2]).baseRevision, 'A'.repeat(64));
  back.calls[2].finish({success: true, revision: 'B'.repeat(64), observed: 3000}); await flush();
  assert.equal(disk.size, 0);
});

test('a stale response after restart drops the queued dismissal and rereads the winner', async t => {
  const disk = new Map(), h = restart(t, disk);
  h.window.homelabContinue.dismiss(saved.card);
  const back = restart(t, disk);
  assert.equal(body(back.calls[0]).deleted, true);
  back.calls[0].finish({success: true, stale: true}); await flush();
  assert.equal(disk.size, 0);
  assert.equal(back.calls[1].options.method, undefined);
});

test('pagehide during playlist handoff cannot copy the previous video position', t => {
  const disk = new Map(), h = restart(t, disk);
  h.video().currentTime = 71;
  h.start({card: {id: 42, name: 'Series'}, timeline: {hash: '43'}, season: 1, episode: 3,
    continue_play: true, homelab_torrent_hash: saved.torrent, homelab_file_index: 2});
  h.window.dispatchEvent({type: 'pagehide'});
  assert.equal(disk.size, 0);
  assert.equal(h.calls.filter(c => c.options.method === 'POST').length, 0);
});
