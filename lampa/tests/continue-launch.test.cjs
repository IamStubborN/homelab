const {test} = require('node:test');
const assert = require('node:assert/strict');
const {harness, flush} = require('./ux-harness.cjs');
const hash = 'a'.repeat(40);
const saved = {card: 'tv_42', title: 'Series', torrent: hash, index: 1, timeline: '123', season: 1, episode: 2, position: 30, duration: 120, observed: 1000, revision: 'r1', kind: 'torrent'};
const files = {file_stats: [{id: 1, path: 'Series/S01E02.mkv'}]};

// Lampa's layer: Back and arrows call the callback, stop() returns to the controller it was opened from.
function loading(h) {
  const layer = {shown: null, starts: 0, cancel: null}; let previous;
  h.L.Loading = {
    start(cancel, text) { previous = h.L.Controller.enabled().name; layer.starts++; layer.shown = text; layer.cancel = cancel; h.L.Controller.toggle('loading'); },
    stop() { layer.shown = null; h.L.Controller.toggle(previous); },
  };
  return layer;
}
function open(t, layered = true) {
  const h = harness(t), layer = layered ? loading(h) : null; let lookups = 0;
  const lookup = h.L.Torserver.files;
  h.L.Torserver.files = (...args) => { lookups++; lookup(...args); };
  h.run('mods/HomelabSync/continue.js');
  h.L.Controller.toggle('homelab_resume');
  return {...h, layer, lookups: () => lookups, resume: (item = saved) => h.window.homelabContinue.resume(item), key: code => h.L.Keypad.listener.send('keydown', {code})};
}

test('a launch shows what is opening and hands the remote back before the video starts', t => {
  const h = open(t); let before;
  const play = h.L.Player.play; h.L.Player.play = work => { before = [h.layer.shown, h.L.Controller.enabled().name]; play(work); };
  h.resume();
  assert.equal(h.layer.shown, 'Открываем «Series»'); assert.equal(h.L.Controller.enabled().name, 'loading');
  h.L.sourceLookup.success(files);
  assert.deepEqual(before, [null, 'homelab_resume']); assert.equal(h.work().episode, 2);
});

for (const layered of [true, false]) test('a repeated OK neither cancels nor restarts the launch, layer=' + layered, t => {
  const h = open(t, layered);
  h.resume(); h.tick(900); h.key(13); h.resume(); h.key(29443); h.resume();
  assert.equal(h.lookups(), 1); if (layered) assert.equal(h.layer.starts, 1);
  h.L.sourceLookup.success(files);
  assert.equal(h.work().episode, 2); assert.equal(h.notices.includes('Запуск отменён'), false);
});

test('Back and arrows cancel through the layer once, and the same tile can be opened again', t => {
  const h = open(t);
  h.resume(); h.tick(900); const late = h.L.sourceLookup;
  // Lampa reports the key first and only then runs the layer's own handler.
  h.key(40); assert.equal(h.layer.shown, 'Открываем «Series»');
  h.layer.cancel();
  assert.deepEqual(h.notices, ['Запуск отменён']); assert.equal(h.layer.shown, null);
  assert.equal(h.L.Controller.enabled().name, 'homelab_resume');
  late.success(files); h.tick(20000); assert.equal(h.work(), null);
  h.resume(); assert.equal(h.lookups(), 2);
});

test('without the native layer a notice says the same and a key still cancels', t => {
  const h = open(t, false);
  h.resume(); h.tick(600); assert.deepEqual(h.notices, ['Открываем «Series»']);
  h.key(8); assert.equal(h.notices.at(-1), 'Запуск отменён');
  h.L.sourceLookup.success(files); h.tick(20000); assert.equal(h.work(), null);
});

// Lampa calls neither callback for an answer without files, which is what a sleeping torrent gives first.
test('a sleeping torrent is asked again until it lists its files', t => {
  const h = open(t); h.resume(); const first = h.L.sourceLookup;
  h.tick(1000); assert.equal(h.lookups(), 2);
  first.failure(); assert.equal(h.layer.shown, 'Открываем «Series»', 'an aborted request is not a failure');
  h.L.sourceLookup.success(files); assert.equal(h.work().episode, 2);
  h.tick(20000); assert.equal(h.lookups(), 2); assert.equal(h.notices.some(text => /недоступна/.test(text)), false);
});

// The mock clock runs a timer set inside another one only on the next tick.
const pass = (h, ms) => { for (; ms > 0; ms -= 100) h.tick(100); };
test('a torrent that never lists its files ends in the source choice after 8 s', t => {
  const h = open(t); h.resume(); pass(h, 7900); assert.equal(h.lookups(), 5); assert.equal(h.layer.shown, 'Открываем «Series»');
  pass(h, 30000); assert.equal(h.lookups(), 5); assert.ok(h.notices.includes('Раздача недоступна. Выберите источник для продолжения'));
});

test('Back stops asking a sleeping torrent', t => {
  const h = open(t); h.resume(); h.tick(500); h.layer.cancel();
  pass(h, 20000); assert.equal(h.lookups(), 1); assert.equal(h.work(), null);
});

test('another tile replaces the pending launch', t => {
  const h = open(t);
  h.resume(); h.resume({...saved, card: 'tv_43', title: 'Second'});
  assert.equal(h.lookups(), 2); assert.equal(h.layer.shown, 'Открываем «Second»');
});

test('a profile change drops the pending launch and its layer', t => {
  const h = open(t); h.resume(); h.profile('b');
  assert.equal(h.layer.shown, null);
});

test('a screen that took over keeps the focus when the stale launch is dropped', t => {
  const h = harness(t), layer = loading(h); let active = {};
  h.L.Activity = {active: () => active};
  h.run('mods/HomelabSync/continue.js'); h.L.Controller.toggle('homelab_resume');
  h.window.homelabContinue.resume(saved);
  active = {}; h.L.Controller.toggle('content');
  h.L.sourceLookup.success(files);
  assert.equal(layer.shown, null); assert.equal(h.work(), null);
  assert.equal(h.L.Controller.enabled().name, 'content');
});

test('an online launch drops the layer before the source screen opens', t => {
  const h = open(t); let shown;
  h.window.HomelabOnlineResume = {cancel() {}, resume() { shown = h.layer.shown; return true; }};
  h.L.Api.sources.tmdb.get = () => {};
  h.resume({...saved, kind: 'online', online: {provider: 'fictional'}});
  assert.equal(h.layer.shown, 'Открываем «Series»');
  h.tick(5000); assert.equal(shown, null);
});

// ── «Новые серии» ──
const seen = {...saved, position: 118, observed: Date.parse('2026-10-05T20:00:00Z')};
const show = {id: 42, name: 'Series', seasons: [{season_number: 1, episode_count: 10}], last_episode_to_air: {season_number: 1, episode_number: 10, air_date: '2026-10-08'}};
async function row(t, date, respond = {version: 1, items: [seen]}, home) {
  const h = harness(t), paths = [];
  h.L.Api.sources.tmdb.get = (path, params, done, fail) => {
    paths.push(path);
    if (path === 'tv/42') done(show); else if (date) done({air_date: date}); else fail();
  };
  if (home) h.window.homelabSyncConfig = {homeRows: 1};
  h.run('mods/HomelabSync/continue.js');
  h.window.homelabContinue.load(); h.calls[0].finish(respond); await flush();
  return {...h, paths, item: () => h.window.homelabContinue.list()[0]};
}

test('an old next episode is not new because a later one has just aired', async t => {
  const h = await row(t, '2026-09-01');
  assert.equal(h.item().episode, 3); assert.equal(h.item().fresh, undefined);
  assert.deepEqual(h.paths, ['tv/42', 'tv/42/season/1/episode/3']);
});

test('a next episode that itself aired after the last viewing is new', async t => {
  const h = await row(t, '2026-10-06');
  assert.equal(h.item().fresh, true);
});

test('an unknown air date of the next episode keeps it in the ordinary row', async t => {
  const h = await row(t, null);
  assert.equal(h.item().episode, 3); assert.equal(h.item().fresh, undefined);
});

test('the next air date reaches the server and the next start; an older server cannot mark it new', async t => {
  const h = await row(t, '2026-09-01', {version: 1, items: [seen], watching: [], fresh: []}, true);
  h.tick(16000); h.window.homelabContinue.load();
  const schedule = JSON.parse(h.calls.at(-1).options.body).schedules.tv_42;
  assert.deepEqual(schedule.nextAired, {season: 1, episode: 3, date: '2026-09-01'});
  h.calls.at(-1).finish({version: 1, items: [seen], watching: [], fresh: [{card: 'tv_42', next: {season: 1, episode: 3}}]}); await flush();
  assert.equal(h.item().episode, 3); assert.equal(h.item().fresh, undefined);
  assert.equal(h.storage.get('homelab_continue_cache').metadata.tv_42.nextAired.date, '2026-09-01');
});

test('a card without a title gets the air date of its next episode too', async t => {
  const h = await row(t, '2026-10-06', {version: 1, items: [{...seen, title: undefined}]});
  assert.deepEqual(h.paths, ['tv/42', 'tv/42/season/1/episode/3']);
  assert.equal(h.item().episode, 3); assert.equal(h.item().fresh, true);
});

test('the title and poster are shown without waiting for the air date', async t => {
  const h = harness(t); let date, repaints = 0;
  h.L.Api.sources.tmdb.get = (path, params, done) => { if (path === 'tv/42') Promise.resolve().then(() => done({...show, poster_path: '/new.jpg'})); else date = done; };
  h.run('mods/HomelabSync/continue.js'); const api = h.window.homelabContinue;
  api.load(); h.calls[0].finish({version: 1, items: [seen]});
  api.subscribe(() => { if (api.list()[0].poster === '/new.jpg') repaints++; });
  await flush();
  assert.ok(date, 'the date is still pending'); assert.equal(repaints, 1);
  date({air_date: '2026-10-06'}); assert.equal(api.list()[0].fresh, true);
});

for (const [name, answer, wait] of [['an episode without a date', {}, 6 * 3600000], ['a failed date request', null, 3600000]]) test(name + ' is asked again only after its own pause', async t => {
  const h = harness(t); let asked = 0;
  h.L.Api.sources.tmdb.get = (path, params, done, fail) => { if (path === 'tv/42') return done(show); asked++; answer ? done(answer) : fail(); };
  h.run('mods/HomelabSync/continue.js');
  const load = async () => { h.window.homelabContinue.load(); h.calls.at(-1).finish({version: 1, items: [seen]}); await flush(); };
  await load(); assert.equal(asked, 1);
  h.tick(wait - 60000); await load(); assert.equal(asked, 1);
  h.tick(120000); await load(); assert.equal(asked, 2);
});

test('the last viewing of a caught-up series stays readable, for this profile only', async t => {
  const watchedAll = {...seen, episode: 10, kind: 'online', torrent: undefined, online: {provider: 'fictional', voice: 'Voice'}};
  const h = await row(t, null, {version: 1, items: [watchedAll, {...saved, card: 'tv_43', deleted: true}]}), api = h.window.homelabContinue;
  assert.equal(api.find('tv_42'), undefined, 'nothing left to offer');
  assert.equal(api.last('tv_42').episode, 10); assert.equal(api.last('tv_42').online.voice, 'Voice');
  assert.equal(api.last('tv_43'), undefined, 'a removed card is not a viewing');
  // A newer viewing on another client replaces the captured one.
  h.syncRows([{hash: '9', watched_at: seen.observed + 600000, position: 100, duration: 120, extra: JSON.stringify({card: 'tv_42', season: 1, episode: 11})}]);
  assert.equal(api.last('tv_42').episode, 11);
  h.syncRows([]); h.profile('b');
  assert.equal(api.last('tv_42'), undefined);
});

test('a short playlist after an audio switch never replaces the position being restored', async t => {
  const h = harness(t); let target = null;
  h.L.HomelabGstAudio.restoring = work => work === h.work() ? target : null;
  h.run('mods/HomelabSync/continue.js'); const api = h.window.homelabContinue;
  api.load(); h.calls[0].finish({version: 1, items: []}); await flush();
  Object.assign(h.video(), {currentTime: 1700, duration: 2600});
  h.start({card: {id: 42, name: 'Series'}, season: 1, episode: 2, timeline: {hash: '123'}, homelab_torrent_hash: hash, homelab_file_index: 2, continue_play: true});
  h.tick(16000); h.videoEvent('timeupdate'); await flush();
  const record = () => { const {episode, position, duration} = api.last('tv_42'); return [episode, position, duration]; };
  assert.deepEqual(record(), [2, 1700, 2600]);
  target = 1700; h.replaceVideo(); Object.assign(h.video(), {currentTime: 10, duration: 10.2});
  h.tick(16000); h.videoEvent('timeupdate'); h.videoEvent('pause'); h.tick(500); await flush();
  assert.deepEqual(record(), [2, 1700, 2600]);
  Object.assign(h.video(), {currentTime: 1705, duration: 2600}); target = null; h.tick(16000); h.videoEvent('timeupdate');
  assert.deepEqual(record(), [2, 1705, 2600], 'saving goes on once the position is back');
  target = 1705; Object.assign(h.video(), {currentTime: 10, duration: 10.2}); h.videoEvent('timeupdate'); h.destroy(); await flush();
  assert.deepEqual(record(), [2, 1705, 2600], 'closing the player keeps it too');
  assert.equal(api.find('tv_42').episode, 2);
});

test('a rewind while the switched playlist is short is remembered at the full length', async t => {
  const h = harness(t); let at = null;
  h.L.HomelabGstAudio.restoring = () => at;
  h.run('mods/HomelabSync/continue.js'); const api = h.window.homelabContinue;
  api.load(); h.calls[0].finish({version: 1, items: []}); await flush();
  Object.assign(h.video(), {currentTime: 1700, duration: 2600});
  h.start({card: {id: 42, name: 'Series'}, season: 1, episode: 2, timeline: {hash: '123'}, homelab_torrent_hash: hash, homelab_file_index: 2, continue_play: true});
  h.tick(16000); h.videoEvent('timeupdate'); await flush();
  at = 900; h.replaceVideo(); Object.assign(h.video(), {currentTime: 900, duration: 910});
  h.tick(16000); h.videoEvent('timeupdate'); h.destroy(); await flush();
  const {episode, position, duration} = api.last('tv_42');
  assert.deepEqual([episode, position, duration], [2, 900, 2600]);
});

// ── Layout ──
test('heading, sync notice and empty text start at the same edge as native rows', async t => {
  const h = harness(t); h.run('mods/HomelabSync/continue.js');
  h.rows[0].call()(data => data.params.createInstance().create());
  const css = h.elements.map(e => e.content).find(text => typeof text === 'string' && text.includes('.homelab-resume-title{'));
  const rule = name => css.match(new RegExp('\\.' + name + '\\{([^}]*)\\}'))[1];
  const heading = rule('homelab-resume-title'), left = parseFloat(heading.match(/margin:\S+ ([\d.]+)em/)[1]) * parseFloat(heading.match(/font-size:([\d.]+)em/)[1]);
  assert.ok(Math.abs(left - 1.5) < .01, String(left));
  assert.match(rule('homelab-resume-sync'), /margin:\S+ 1\.5em/); assert.match(css, /homelab-resume-sync:empty\{display:none\}/);
  assert.match(rule('homelab-resume-empty'), /padding:1em 0;/, 'the native scroll already adds 1.5em');
  h.calls[0].fail(); await flush();
  assert.equal(h.elements.find(e => e.classes.has('homelab-resume-sync')).text(), 'Нет связи с сервером. Показан последний сохранённый список');
});

for (const [platform, setting, player] of [['android', 'android', undefined], ['android', 'inner', 'inner'], ['android', undefined, 'inner'], ['browser', 'android', 'inner']])
  test(`Continue follows the torrent player setting: ${platform}, ${setting}`, t => {
    const h = open(t);
    h.L.Platform = {...h.L.Platform, is: name => name === platform};
    const field = h.L.Storage.field;
    h.L.Storage.field = name => name === 'player_torrent' ? setting : field(name);
    // Lampa's order: 'create', then for an app the start from the timeline, the item as JSON and 'external'.
    let work, start, json;
    h.L.Player.play = data => {
      work = data; h.L.Player.listener.send('create', {data});
      start = data.timeline.time; json = JSON.stringify(data);
      if (!data.launch_player) h.L.Player.listener.send('external', data);
    };
    h.resume(); h.L.sourceLookup.success(files);
    assert.equal(work.launch_player, player);
    assert.equal(start, 30); assert.equal(JSON.parse(json).episode, 2);
  });
