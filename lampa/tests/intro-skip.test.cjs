const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'intro-skip.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function bus() {
  const handlers = {};
  return {follow(name, fn) { (handlers[name] ||= []).push(fn); }, send(name, value) { for (const fn of handlers[name] || []) fn(value); }};
}

function lampa(t, answers = {}, sync, operations = false) {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const events = bus(), journal = [], requests = [], plays = [], loading = [];
  let playlist = [], current, audioPhase;
  const video = {currentTime: 0, duration: 1500}, seeks = [], buttons = [], settings = [], stored = {};
  let controller = 'player', focused, panel = false;
  function jQuery(markup) {
    const node = {0: {}, length: 1, classes: new Set((/class="([^"]*)"/.exec(markup) || ['', ''])[1].split(' ')),
      appendTo(parent) { if (markup.includes('<button')) buttons.push(this); this.parent = parent; if (markup.includes('__time')) parent.strip = this; return this; },
      remove() { this.removed = true; if (this.parent?.strip === this) this.parent.strip = undefined; },
      text(label) { this.label = label; if (this.parent) this.parent.label = label; return this; },
      hasClass(name) { return this.classes.has(name); }, removeClass(name) { this.classes.delete(name); return this; },
      toggleClass(name, on) { this.classes[on ? 'add' : 'delete'](name); return this; }, markup,
      on(name, fn) { this[name] = fn; return this; }};
    return node;
  }
  const L = {
    Utils: {hash: value => value === 'alpha' ? '1' : '2'},
    Controller: {listener: bus(), enabled: () => ({name: controller, controller: L.Controller[controller]}),
      trigger(command) { this[controller]?.[command]?.(); }, add(name, api) { this[name] = api; },
      toggle(name) { this[controller]?.gone?.(name); controller = name; this[name]?.toggle?.(); this.listener.send('toggle', {name}); }, collectionSet() {}, collectionFocus(node) { focused = node; }},
    SettingsApi: {addParam: param => settings.push(param)},
    Storage: {get: key => stored[key], set(key, value) { stored[key] = value; }},
    PlayerVideo: {listener: bus(), video: () => video, to: n => seeks.push(n)},
    HomelabGstAudio: {subscribe(fn) { audioPhase = fn; }, report: (e, fields) => journal.push({e, ...fields})},
    Player: {render: () => ({}), listener: events, playdata: () => current, play(data) {
      let run = true;
      events.send('create', {data, abort: () => { run = false; }});
      if (!run) return;
      L.native = structuredClone(data.segments || null);
      current = data; events.send('start', data);
      plays.push(JSON.parse(JSON.stringify(data.segments || null)));
    }},
    PlayerPlaylist: {get: () => playlist, canNext: () => playlist.length > 1, next: () => seeks.push('next')},
    PlayerPanel: {listener: bus(), render: () => ({hasClass: () => false}), visibleStatus: () => panel,
      show(status) { panel = status; this.listener.send('visible', {status}); }, hide() { this.show(false); },
      toggle() { this.show(true); L.Controller.toggle('player_panel'); }},
    Loading: {start(cancel) { loading.push('start'); L.cancel = cancel; }, stop() { loading.push('stop'); }},
  };
  Object.assign(L.Controller, {player: {toggle: () => L.PlayerPanel.hide()},
    player_panel: {up: () => L.Controller.toggle('player_rewind')}, player_rewind: {up: () => L.Controller.toggle('player'), down: () => L.Controller.toggle('player_panel')}});
  const signals = [], stall = {on: false}, h404 = {on: false};
  const window = {jQuery, Lampa: L, HomelabSync: sync, AbortController, fetch(url, options) {
    signals.push(options.signal);
    requests.push(url);
    const host = Object.keys(answers).find(prefix => url.startsWith(prefix));
    const body = host ? answers[host] : null;
    return Promise.resolve({ok: !!body, status: body ? 200 : h404.on ? 404 : 500, json: () => Promise.resolve(typeof body === 'function' ? body(url) : body)});
  }};
  if (operations) vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../config/lampainit-invc.js'), 'utf8'),
    {window, Lampa: L, setTimeout, clearTimeout});
  vm.runInNewContext(source, {window, Lampa: L, AbortController, setTimeout, clearTimeout, Date, Promise, Object, Array, Math, isFinite, JSON});
  return {L, window, journal, h404, answers, video, seeks, settings, stored, jQuery, button: () => buttons.find(b => !b.removed),
    time(current, duration = 1500) {
      Object.assign(video, {currentTime: current, duration});
      L.PlayerVideo.listener.send('timeupdate', {current, duration});
    }, run(ms) { // Date and the picture must move with every timer.
      for (; ms > 0; ms -= 100) { if (!video.paused && !stall.on) video.currentTime += 0.1; t.mock.timers.tick(100); }
    }, stalled: stall, requests, signals, plays, loading, phase: type => audioPhase?.({type, work: current}), setPlaylist: list => { playlist = list; }};
}

const show = {id: 1429, name: 'Fictional Show', original_name: 'Fictional Show', genre_ids: [16], original_language: 'ja'};
const INTRODB = 'https://api.theintrodb.org/', ANIZIP = 'https://api.ani.zip/', ANISKIP = 'https://api.aniskip.com/';

test('a cold start is immediate and late recap, intro and credits are actionable', async t => {
  const h = lampa(t, {[INTRODB]: {intro: [{start_ms: 123435, end_ms: 215464}], recap: [{start_ms: null, end_ms: 23000}],
    credits: [{start_ms: 1435007, end_ms: null}], preview: [{start_ms: 1432000, end_ms: null}]}});
  h.L.Player.play({url: 'video-1', card: show, season: 1, episode: 1});
  assert.deepEqual(h.plays, [null]);
  h.setPlaylist([{}, {}]); h.time(10);
  assert.match(h.requests[0], /tmdb_id=1429&season=1&episode=1$/);
  await flush(); await flush();
  assert.deepEqual(h.loading, []);
  for (const [at, text, to] of [[10, /повтор/, 23], [130, /заставку/, 215.5], [1440, /Следующая серия/, 'next']]) {
    h.time(at);
    assert.match(h.button().label, text);
    h.button()['hover:enter']();
    assert.equal(h.seeks.at(-1), to);
  }
  assert.equal(h.plays.length, 1);
});

test('a recap and two separate intros each get their own prompt', async t => {
  const h = lampa(t, {[INTRODB]: {recap: [{start_ms: 0, end_ms: 23000}], intro: [{start_ms: 23000, end_ms: 40000}, {start_ms: 60000, end_ms: 150000}]}});
  h.L.Player.play({url: 'video-1', card: show, season: 1, episode: 1});
  h.time(1); await flush(); await flush();
  for (const [at, text, to] of [[10, /повтор/, 23], [23, /заставку/, 40], [61, /заставку/, 150]]) {
    h.time(at);
    assert.match(h.button().label, text);
    h.button()['hover:enter']();
    assert.equal(h.seeks.at(-1), to);
  }
});

test('a slow database response is cached without replaying or mutating segments', async t => {
  let release;
  const h = lampa(t, {[INTRODB]: () => new Promise(resolve => { release = resolve; })});
  h.L.Player.play({url: 'video-2', card: show, season: 1, episode: 2});
  t.mock.timers.tick(1500);
  assert.deepEqual(h.plays, [null]);
  await flush(); release({intro: [{start_ms: 60000, end_ms: 150000}]}); await flush(); await flush();
  h.L.Player.play({url: 'video-2', card: show, season: 1, episode: 2});
  h.time(65); h.button()['hover:enter'](); assert.deepEqual(h.seeks, [150]);
  assert.equal(h.requests.length, 1);
});

test('anime without TheIntroDB data falls back to AniSkip only for an episode ani.zip maps exactly', async t => {
  const h = lampa(t, {[INTRODB]: {}, [ANIZIP]: {mappings: {mal_id: 21}, episodes: {7: {seasonNumber: 1, episodeNumber: 7}}},
    [ANISKIP]: {found: true, results: [{interval: {startTime: 13.891, endTime: 123.834}, skipType: 'op'}]}});
  h.L.Player.play({url: 'v7', card: show, season: 1, episode: 7});
  for (let i = 0; i < 6; i++) await flush();
  assert.match(h.requests[2], /skip-times\/21\/7\?/);
  h.time(15); h.button()['hover:enter'](); assert.deepEqual(h.seeks, [123.8]);
  h.L.Player.play({url: 'v8', card: show, season: 1, episode: 8});
  for (let i = 0; i < 6; i++) await flush();
  h.time(15); assert.equal(h.button(), undefined, 'an unmapped episode is not guessed');
  assert.equal(h.requests.filter(url => url.startsWith(ANIZIP)).length, 1, 'the mapping is fetched once per show');
});

test('a series card that Lampa extended with movie titles is still a series', async t => {
  const h = lampa(t, {[INTRODB]: {intro: [{start_ms: 30000, end_ms: 120000}]}});
  // Lampa fills title, original_title and release_date on every rendered series card.
  const card = Object.assign({title: show.name, original_title: show.original_name, release_date: '2020-01-01'}, show);
  h.L.Player.play({url: 'v', card, season: 1, episode: 1});
  await flush(); await flush();
  h.time(35); h.button()['hover:enter'](); assert.deepEqual(h.seeks, [120]);
  h.L.Player.play({url: 'm', card: {id: 5, title: 'Film', original_title: 'Film'}, season: 1, episode: 1});
  assert.equal(h.requests.length, 1, 'a film is not looked up');
});

test('movies, torrents and provider segments start at once', async t => {
  const h = lampa(t, {[INTRODB]: {intro: [{start_ms: 1000, end_ms: 9000}]}});
  h.L.Player.play({url: 'm', card: {id: 5, title: 'Film', original_title: 'Film'}});
  h.L.Player.play({url: 'p', card: show, season: 1, episode: 4, segments: {skip: [{start: 1, end: 5}]}});
  h.L.Player.play({url: 't', card: show, season: 1, episode: 5, torrent_hash: 'abc'});
  assert.equal(h.plays.length, 3);
  assert.deepEqual(h.plays[1], {skip: [{start: 1, end: 5}]});
  assert.equal(h.requests.length, 1, 'only the torrent episode is looked up, for its next start');
});

test('the next episode is looked up while the current one plays', async t => {
  const h = lampa(t, {[INTRODB]: url => ({intro: [{start_ms: 30000, end_ms: 120000}], url})});
  h.setPlaylist([{season: 1, episode: 1, url: 'a'}, {season: 1, episode: 2, url: 'b'}]);
  h.L.Player.play({url: 'a', card: show, season: 1, episode: 1});
  await flush(); await flush();
  t.mock.timers.tick(20000);
  assert.match(h.requests[1], /season=1&episode=2$/);
  await flush(); await flush();
  h.L.Player.play({url: 'b', card: show, season: 1, episode: 2});
  h.time(35); h.button()['hover:enter'](); assert.deepEqual(h.seeks, [120]);
});

test('SkipDB answers by IMDb id from Lampac when TheIntroDB has nothing', async t => {
  const h = lampa(t, {[INTRODB]: {}, 'https://lampac.test/externalids': {imdb_id: 'tt0000001'},
    'https://api.skipdb.tv/': {segments: {intro: {start_ms: 193000, end_ms: 283000}, recap: null, outro: {start_ms: 1276000, end_ms: null}, preview: null}}});
  h.window.HomelabSync = {url: path => 'https://lampac.test' + path + '?uid=u1'};
  const film = Object.assign({}, show, {genre_ids: []});
  h.L.Player.play({url: 's', card: film, season: 2, episode: 3});
  for (let i = 0; i < 8; i++) await flush();
  assert.ok(h.requests.includes('https://lampac.test/externalids?uid=u1&id=1429&serial=1'));
  assert.ok(h.requests.includes('https://api.skipdb.tv/api/segments?imdb_id=tt0000001&season=2&episode=3'));
  h.time(200); h.button()['hover:enter'](); assert.deepEqual(h.seeks, [283]);
  h.L.Player.play({url: 's4', card: film, season: 2, episode: 4});
  assert.equal(h.requests.filter(url => url.includes('externalids')).length, 1, 'the IMDb id is looked up once per show');
});

test('TheIntroDB wins over SkipDB when both have timestamps', async t => {
  const h = lampa(t, {[INTRODB]: {intro: [{start_ms: 10000, end_ms: 20000}]}, 'https://api.skipdb.tv/': {segments: {intro: {start_ms: 50000, end_ms: 90000}}}});
  h.L.Player.play({url: 'w', card: Object.assign({imdb_id: 'tt0000002'}, show), season: 1, episode: 9});
  for (let i = 0; i < 6; i++) await flush();
  h.time(15); h.button()['hover:enter'](); assert.deepEqual(h.seeks, [20]);
});

test('an episode switch inside the player and an external player are never held', async t => {
  const h = lampa(t, {[INTRODB]: () => new Promise(() => {})});
  h.L.Player.play({url: 'n', card: show, season: 1, episode: 10, continue_play: true});
  h.L.Player.play({url: 'x', card: show, season: 1, episode: 11, launch_player: 'android'});
  assert.equal(h.plays.length, 2);
  assert.deepEqual(h.loading, []);
});

for (const action of ['replace', 'destroy']) test(action + ' invalidates a late response', async t => {
  let release;
  const h = lampa(t, {[INTRODB]: () => new Promise(resolve => { release = resolve; })});
  h.L.Player.play({card: show, season: 1, episode: 1});
  await flush();
  if (action === 'replace') h.L.Player.play({url: 'movie'});
  else h.L.Player.listener.send('destroy');
  const count = h.plays.length;
  t.mock.timers.tick(1500);
  release({intro: [{start_ms: 1000, end_ms: 30000}]}); await flush();
  assert.equal(h.plays.length, count);
});

for (const action of ['replace', 'destroy']) test(action + ' cancels next episode prefetch', t => {
  const h = lampa(t);
  h.setPlaylist([{season: 1, episode: 2}]);
  h.L.Player.play({card: show, season: 1, episode: 1, segments: {skip: [{start: 2, end: 15}]}});
  if (action === 'replace') h.L.Player.play({url: 'movie'});
  else h.L.Player.listener.send('destroy');
  t.mock.timers.tick(20000);
  assert.deepEqual(h.requests, []);
});

test('rejects empty, partial and malformed AniSkip intervals and keeps provider fields', async t => {
  const intervals = [{}, {startTime: 3}, {endTime: 4}, {startTime: null, endTime: 8},
    {startTime: false, endTime: 8}, {startTime: '', endTime: 8}, {startTime: -1, endTime: 8},
    {startTime: 23, endTime: 10}, {startTime: 9, endTime: 999999}, {startTime: 30, endTime: 90}];
  const h = lampa(t, {[INTRODB]: {}, [ANIZIP]: {mappings: {mal_id: 21}, episodes: {7: {seasonNumber: 1, episodeNumber: 7}}},
    [ANISKIP]: {found: true, results: intervals.map(interval => ({interval, skipType: 'op'}))}});
  const segments = {ad: [{start: 2, end: 3}], label: 'provider'};
  h.L.Player.play({card: show, season: 1, episode: 7, segments});
  await flush();
  assert.deepEqual(h.plays[0], {ad: [{start: 2, end: 3}], label: 'provider'});
  h.time(5); assert.equal(h.button(), undefined);
  h.time(35); h.button()['hover:enter'](); assert.deepEqual(h.seeks, [90]);
});

test('closing during prefetch aborts the request and prevents the fallback chain', async t => {
  let release;
  const h = lampa(t, {[INTRODB]: () => new Promise(resolve => { release = resolve; })}, null, true);
  const read = () => h.window.homelabBootstrap.activeOperations()[0];
  h.setPlaylist([{season: 1, episode: 2}]);
  h.L.Player.play({card: show, season: 1, episode: 1, segments: {skip: [{start: 2, end: 15}]}});
  t.mock.timers.tick(20000); await flush();
  assert.equal(h.signals[0].aborted, false);
  assert.equal(read().requests, 1);
  h.L.Player.listener.send('destroy');
  assert.deepEqual({...read()}, {id: 'intro-skip', requests: 0, timers: 0});
  assert.equal(h.signals[0].aborted, true);
  release({}); await flush(); t.mock.timers.tick(6000);
  assert.equal(h.requests.length, 1);
});

for (const late of [false, true]) test('a profile round trip cancels the lookup with ' + (late ? 'late' : 'early') + ' sync', t => {
  let profile = 'a', changed, subscriptions = 0;
  const sync = {scope: () => profile, subscribe(fn) { changed = fn; subscriptions++; }};
  const h = lampa(t, {[INTRODB]: () => new Promise(() => {})}, late ? undefined : sync);
  if (late) h.window.HomelabSync = sync;
  h.L.Player.play({card: show, season: 1, episode: 1});
  profile = 'b'; changed?.(); profile = 'a'; changed?.();
  t.mock.timers.tick(1500);
  assert.equal(h.plays.length, 1);
  assert.equal(h.signals[0].aborted, true);
  h.L.Player.play({url: 'movie'});
  assert.equal(subscriptions, 1);
});

test('malformed provider timestamps cannot create a whole-episode skip', async t => {
  const h = lampa(t, {[INTRODB]: {intro: [{start_ms: false, end_ms: 5000}, {start_ms: 10000, end_ms: null}],
    recap: [{start_ms: null, end_ms: null}], credits: [{start_ms: 0, end_ms: null}]}});
  h.L.Player.play({card: show, season: 1, episode: 3});
  await flush();
  h.time(15); assert.equal(h.button(), undefined);
  assert.deepEqual(h.plays, [null]);
});

for (const mode of ['fatal', 'temporary', 'reserve', 'failed reserve', 'audio failure', 'audio recovering']) {
  test('next episode prefetch respects ' + mode + ' while the player remains open', t => {
    const h = lampa(t);
    const data = {card: show, season: 1, episode: 1, segments: {skip: [{start: 2, end: 15}]}};
    if (mode.includes('reserve')) data.url_reserve = 'backup';
    h.setPlaylist([{season: 1, episode: 2}]);
    h.L.Player.play(data);
    t.mock.timers.tick(5000);
    if (mode.startsWith('audio')) h.phase(mode === 'audio failure' ? 'failed' : 'recovering');
    else {
      delete data.url_reserve; // Upstream handles the reserve before plugin error callbacks.
      h.L.PlayerVideo.listener.send('error', {fatal: mode !== 'temporary'});
      if (mode === 'failed reserve') h.L.PlayerVideo.listener.send('error', {fatal: true});
    }
    t.mock.timers.tick(15000);
    const keep = ['temporary', 'reserve', 'audio recovering'].includes(mode);
    assert.equal(h.requests.length, keep ? 1 : 0);
    assert.equal(h.plays.length, 1);
  });
}

test('fatal error aborts an in-flight next episode request', t => {
  const h = lampa(t, {[INTRODB]: () => new Promise(() => {})});
  h.setPlaylist([{season: 1, episode: 2}]);
  h.L.Player.play({card: show, season: 1, episode: 1, segments: {skip: [{start: 2, end: 15}]}});
  t.mock.timers.tick(20000);
  assert.equal(h.signals[0].aborted, false);
  h.L.PlayerVideo.listener.send('error', {fatal: true});
  assert.equal(h.signals[0].aborted, true);
});

for (const fails of [false, true]) test('HLS failure precedes native fallback to a ' + (fails ? 'failed' : 'working') + ' reserve', t => {
  const h = lampa(t);
  const data = {card: show, season: 1, episode: 1, url_reserve: 'backup', segments: {skip: [{start: 2, end: 15}]}};
  h.setPlaylist([{season: 1, episode: 2}]);
  h.L.Player.play(data);
  t.mock.timers.tick(5000);
  h.phase('recovering'); h.phase('failed');
  delete data.url_reserve;
  h.L.PlayerVideo.listener.send('error', {fatal: true});
  if (fails) { h.phase('recovering'); h.phase('failed'); }
  t.mock.timers.tick(15000);
  assert.equal(h.requests.length, fails ? 0 : 1);
});

const endpoint = 'https://lampac.test/homelab-sync/timings';
const intro = {type: 'intro', start: 5, end: 80, trusted: true};
// Without the separate question to TheIntroDB for missing credits.
const served = h => h.requests.filter(url => !url.startsWith(INTRODB));
function aggregate(t, overrides = {}, auto = true, duration = 1500) {
  const values = {intro_auto: auto};
  const h = lampa(t, {[endpoint]: {version: 1, id: show.id, season: 1, episode: 1,
    duration: 1500, segments: [intro], ...overrides}}, {
    url: path => 'https://lampac.test' + path + '?uid=u1',
    preferences: {get: key => values[key], set(key, value) { values[key] = value; }}
  });
  h.window.homelabSyncConfig = {timings: 1};
  h.L.Player.play({card: {...show, imdb_id: 'tt0000001'}, season: 1, episode: 1});
  h.time(10, duration);
  return {...h, values};
}

test('an intro from the first second is offered although the server omits zero and false', async t => {
  const h = aggregate(t, {segments: [{type: 'intro', end: 86, source: 'SkipDB'}]});
  await flush(); await flush();
  h.time(11);
  assert.equal(h.button().label, 'Пропустить заставку');
  h.button()['hover:enter'](); assert.deepEqual(h.seeks, [86]);
});

test('the aggregate request uses the actual cut and waits three seconds before seeking', async t => {
  const h = aggregate(t);
  await flush();
  assert.equal(served(h).length, 1);
  assert.match(served(h)[0], /timings\?uid=u1&id=1429&season=1&episode=1&anime=1&imdb=tt0000001&duration=1500/);
  assert.match(h.button().label, /Автопропуск через 3 с.*Отменить/);
  t.mock.timers.tick(2999); assert.deepEqual(h.seeks, []);
  t.mock.timers.tick(1); assert.deepEqual(h.seeks, [80]);
  assert.equal(h.button(), undefined);
});

for (const action of ['cancel', 'pause', 'seek', 'destroy', 'changed episode', 'different cut', 'other menu']) {
  test(action + ' prevents a pending automatic seek', async t => {
    const h = aggregate(t);
    await flush();
    if (action === 'cancel') h.button()['hover:enter']();
    if (action === 'pause') h.video.paused = true;
    if (action === 'seek') h.video.currentTime = 100;
    if (action === 'destroy') h.L.Player.listener.send('destroy');
    if (action === 'changed episode') h.L.Player.playdata().episode++;
    if (action === 'different cut') h.video.duration += 60;
    if (action === 'other menu') h.L.Controller.toggle('select');
    t.mock.timers.tick(4000);
    assert.deepEqual(h.seeks, []);
    if (action === 'cancel') {
      h.time(15); assert.match(h.button().label, /Пропустить/);
      h.button()['hover:enter'](); assert.deepEqual(h.seeks, [80]);
    }
  });
}

for (const invalid of [{id: 20}, {season: 2}, {episode: 2}, {version: 2}, {segments: [
  {...intro, start: -1}, {...intro, end: 1501}, {...intro, start: '1'}, {...intro, end: 4},
  {...intro, start: 0, end: 1500}, {...intro, type: 'unknown'}]}]) {
  test('ignores malformed or mismatched aggregate ' + Object.keys(invalid)[0], async t => {
    const h = aggregate(t, invalid);
    await flush(); assert.equal(h.button(), undefined);
    assert.equal(served(h).length, 1);
  });
}

test('trusted post-credits scenes are offered manually during credits', async t => {
  const h = aggregate(t, {segments: [{type: 'credits', start: 1400, end: 1460, trusted: false}, {type: 'postcredits', start: 1460, end: 1490, trusted: true}]});
  await flush(); h.time(1410);
  assert.match(h.button().label, /после титров/);
  h.button()['hover:enter'](); assert.deepEqual(h.seeks, [1460]);
  h.setPlaylist([{}, {}]);
  h.time(1460); assert.equal(h.button(), undefined);
  h.time(1495); assert.match(h.button().label, /Следующая серия/);
});

test('untrusted intervals stay manual and the setting writes to the profile', async t => {
  const h = aggregate(t, {segments: [{...intro, trusted: false}]});
  await flush(); t.mock.timers.tick(4000);
  assert.deepEqual(h.seeks, []); assert.match(h.button().label, /Пропустить/);
  const item = h.jQuery('settings');
  h.settings[0].onRender(item); item['hover:enter']();
  assert.equal(h.values.intro_auto, false);
});

test('the scene button cannot rewind the video once the scene has begun', async t => {
  const h = aggregate(t, {segments: [{type: 'credits', start: 1400, end: 1460, trusted: false}, {type: 'postcredits', start: 1460, end: 1490, trusted: true}]});
  h.setPlaylist([{}, {}]);
  await flush(); h.time(1410);
  const scene = h.button();
  h.time(1465); assert.equal(h.button(), undefined);
  scene['hover:enter'](); assert.deepEqual(h.seeks, []);
  h.time(1495); assert.match(h.button().label, /Следующая серия/);
});

test('legacy settings stay scoped and device-only results never auto-skip', async t => {
  let profile = 'alpha';
  const h = lampa(t, {[INTRODB]: {intro: [{start_ms: 5000, end_ms: 30000}]}}, {scope: () => profile});
  const item = h.jQuery('settings');
  h.settings[0].onRender(item); item['hover:enter']();
  assert.equal(h.stored.homelab_intro_auto_1, true);
  h.L.Player.play({card: show, season: 1, episode: 1});
  await flush(); h.time(10); t.mock.timers.tick(3000); assert.deepEqual(h.seeks, []);
  profile = 'beta';
  h.settings[0].onRender(item); item['hover:enter']();
  assert.equal(h.stored.homelab_intro_auto_2, true);
});

test('server requests wait for the real duration even on the next episode', async t => {
  const h = aggregate(t, {}, false);
  await flush(); assert.match(h.button().label, /Пропустить/);
  h.setPlaylist([{episode: 1, season: 1}, {episode: 2, season: 1}]);
  t.mock.timers.tick(20000); await flush();
  assert.equal(served(h).length, 1);
  h.L.Player.play({card: {...show, imdb_id: 'tt0000001'}, season: 1, episode: 2});
  h.time(10, 1612.5);
  assert.match(served(h)[1], /episode=2&anime=1&imdb=tt0000001&duration=1612.5/);
});

test('the aggregate resolves IMDb first and an empty response falls back to device-only TheIntroDB', async t => {
  const h = lampa(t, {
    'https://lampac.test/externalids': {imdb_id: 'tt1234567'},
    [endpoint]: {version: 1, id: show.id, season: 1, episode: 1, duration: 1500, segments: []},
    [INTRODB]: {intro: [{start_ms: 5000, end_ms: 30000}]}
  }, {url: path => 'https://lampac.test' + path + '?uid=u1'});
  h.window.homelabSyncConfig = {timings: 1};
  h.L.Player.play({card: show, season: 1, episode: 1});
  h.time(10); await flush();
  assert.match(h.requests[1], /timings.*imdb=tt1234567/);
  assert.equal(h.requests.length, 3);
  assert.match(h.button().label, /Пропустить/);
});

test('legacy timestamps for the wrong episode are ignored', async t => {
  const h = lampa(t, {[INTRODB]: {episode: 3, intro: [{start_ms: 5000, end_ms: 30000}]}});
  h.L.Player.play({card: show, season: 1, episode: 1});
  h.time(10); await flush();
  assert.equal(h.button(), undefined);
});

for (const command of ['pause', 'playpause', 'play', 'stop', 'rewindBack', 'rewindForward']) {
  for (const auto of [true, false]) test('overlay delegates ' + command + ' to player with auto=' + auto, async t => {
    const h = aggregate(t, {}, auto);
    let count = 0;
    h.L.Controller.player[command] = () => { count++; };
    await flush();
    assert.ok(h.button());
    h.L.Controller.trigger(command);
    assert.equal(count, 1);
    t.mock.timers.tick(3100);
    assert.deepEqual(h.seeks, []);
  });
}

function provider(t, setting, auto, duration = 1500) {
  const h = lampa(t, {}, {preferences: {get: (key, fallback) => key === 'intro_auto' ? auto : setting ?? fallback, set() {}}});
  if (setting) h.stored.player_segments_skip = setting;
  const segments = {duration_ms: duration * 1000, skip: [{start: 5, end: 70}, {start: 1450, end: 1500}],
    ad: [{start: 100, end: 110}], label: 'provider'};
  const data = {card: show, season: 1, episode: 1, segments};
  const copy = structuredClone(segments);
  h.L.Player.play(data);
  assert.equal(data.segments, segments);
  assert.deepEqual(data.segments, copy);
  assert.deepEqual(h.L.native.ad, copy.ad);
  assert.equal(h.L.native.label, 'provider');
  assert.equal(h.stored.player_segments_skip, setting);
  h.time(10);
  // Lampa 3.4's native scan seeks immediately for skip when storage has no explicit value.
  if ((setting || 'auto') === 'auto' && h.L.native.skip.some(s => s.start <= 10 && s.end > 10 && !s.skiped)) h.seeks.push(70);
  assert.deepEqual(h.seeks, []);
  return h;
}

for (const mode of [undefined, 'user', 'none']) test('respects provider mode ' + mode, t => {
  const h = provider(t, mode, !!mode);
  t.mock.timers.tick(4000);
  assert.deepEqual(h.seeks, []);
  if (mode === 'none') return assert.equal(h.button(), undefined);
  assert.match(h.button().label, /Пропустить/);
  h.button()['hover:enter']();
  assert.deepEqual(h.seeks, [70]);
  h.setPlaylist([{}, {}]); h.time(1455);
  assert.match(h.button().label, /Следующая серия/);
});

for (const mode of ['auto', undefined]) test('provider auto is cancellable for three seconds with mode ' + mode, t => {
  const h = provider(t, mode, !mode);
  assert.match(h.button().label, /Автопропуск через 3 с.*Отменить/);
  t.mock.timers.tick(2999);
  assert.deepEqual(h.seeks, []);
  if (mode) h.button()['hover:enter']();
  t.mock.timers.tick(1);
  assert.deepEqual(h.seeks, mode ? [] : [70]);
});

test('a different provider cut never seeks automatically', t => {
  const h = provider(t, undefined, true, 1460);
  t.mock.timers.tick(4000); assert.deepEqual(h.seeks, []);
});

test('changing IMDb invalidates both the countdown and cached timestamps', async t => {
  const h = aggregate(t);
  await flush();
  const work = h.L.Player.playdata();
  work.card.imdb_id = 'tt0000002';
  t.mock.timers.tick(3100);
  assert.deepEqual(h.seeks, []);
  h.L.Player.play(work); h.time(10);
  assert.match(served(h)[1], /imdb=tt0000002/);
});

test('a new cut with the same work gets fresh timings', async t => {
  const h = aggregate(t);
  await flush(); h.time(12, 1670);
  t.mock.timers.tick(14999); assert.equal(served(h).length, 1, 'the length may still be growing');
  t.mock.timers.tick(1); await flush();
  assert.match(served(h)[1], /duration=1670/);
  t.mock.timers.tick(3100);
  assert.deepEqual(h.seeks, []);
});
test('a growing playlist keeps manual buttons, asks again at intervals and respects a refusal', async t => {
  const h = aggregate(t, {duration: 1600});
  await flush();
  assert.equal(h.button().label, 'Пропустить заставку');
  h.video.paused = true; // The prompt's own time stands still.
  for (let duration = 1510; duration <= 1600; duration += 10) { h.time(12, duration); t.mock.timers.tick(1000); await flush(); }
  assert.equal(served(h).length, 1, 'no request per segment');
  assert.equal(h.button().label, 'Пропустить заставку');
  h.L.Controller.homelab_intro.back();
  t.mock.timers.tick(5000); await flush();
  assert.equal(served(h).length, 2);
  assert.match(served(h)[1], /duration=1600/);
  h.time(13, 1600); t.mock.timers.tick(3100);
  assert.equal(h.button(), undefined, 'the trusted answer does not bring the refused prompt back');
  assert.deepEqual(h.seeks, []);
});

test('a shorter cut is looked up at once', async t => {
  const h = aggregate(t);
  await flush(); h.time(12, 1600); h.time(12, 1400); await flush();
  assert.equal(served(h).length, 2);
  assert.match(served(h)[1], /duration=1400/);
  t.mock.timers.tick(20000); await flush();
  assert.equal(served(h).length, 2);
});

test('an intro that does not fit the first seconds of a growing playlist still appears', async t => {
  // The server drops an intro that ends past half of the length it was asked about.
  const h = lampa(t, {[endpoint]: url => {
    const duration = Number(/duration=([\d.]+)/.exec(url)[1]);
    return {version: 1, id: show.id, season: 1, episode: 1, duration,
      segments: duration >= 300 ? [{type: 'intro', start: 60, end: 150, trusted: true, source: 'TheIntroDB'}] : []};
  }}, {url: path => 'https://lampac.test' + path + '?uid=u1'});
  h.window.homelabSyncConfig = {timings: 1};
  h.L.Player.play({card: {...show, imdb_id: 'tt0000001'}, season: 1, episode: 1});
  let shown;
  for (let at = 0; at < 160 && !shown; at++) {
    h.time(at, 40 + Math.floor(at / 3) * 6); t.mock.timers.tick(1000); await flush(); await flush();
    if (h.button()) shown = at;
  }
  assert.ok(shown < 150, 'shown at ' + shown);
  const asked = h.requests.filter(url => url.startsWith(endpoint)).length;
  assert.ok(asked <= 12, 'requests: ' + asked);
});

test('a brief menu visit stops auto and restores remote access to the manual button', async t => {
  const h = aggregate(t);
  await flush();
  h.L.Controller.toggle('select'); h.L.Controller.toggle('player');
  t.mock.timers.tick(3100);
  assert.deepEqual(h.seeks, []);
  assert.equal(h.L.Controller.enabled().name, 'homelab_intro');
  assert.match(h.button().label, /Пропустить/);
});

for (const failed of ['externalids', 'timings']) test(failed + ' errors allow a direct fallback and immediate retry', async t => {
  const answers = {[INTRODB]: {intro: [{start_ms: 5000, end_ms: 30000}]}};
  const ids = 'https://lampac.test/externalids';
  if (failed === 'timings') answers[ids] = {imdb_id: 'tt0000001'};
  const h = lampa(t, answers, {url: path => 'https://lampac.test' + path + '?uid=u1'});
  h.window.homelabSyncConfig = {timings: 1};
  const work = {card: show, season: 1, episode: 1};
  h.L.Player.play(work); h.time(10); await flush();
  assert.match(h.button().label, /Пропустить/);
  answers[ids] = {imdb_id: 'tt0000001'};
  answers[endpoint] = {version: 1, id: show.id, season: 1, episode: 1, duration: 1500, segments: [intro]};
  h.L.Player.play(work); h.time(10); await flush();
  assert.match(served(h).at(-1), /timings.*imdb=tt0000001/);
  h.button()['hover:enter'](); assert.deepEqual(h.seeks, [80]);
});

test('Android and URL players serialize original segments before external fires', t => {
  const h = lampa(t);
  const segments = {skip: [{start: 1, end: 55}], ad: [{start: 100, end: 112}], duration_ms: 1500000};
  const data = {card: show, season: 1, episode: 1, segments};
  h.L.Player.listener.send('create', {data});
  assert.deepEqual(JSON.parse(JSON.stringify(data)).segments, segments);
  assert.deepEqual(JSON.parse(JSON.stringify(data.segments)), segments);
  assert.equal(Object.keys(data.segments).includes('toJSON'), false);
  assert.deepEqual(structuredClone(data.segments).homelab, segments.skip);
  h.L.Player.listener.send('external', data);
  assert.equal(data.segments, segments);
});

test('an empty server answer gets one retry after 30 seconds, then expires on replay', async t => {
  const answers = {[endpoint]: {version: 1, id: show.id, season: 1, episode: 1, duration: 1500, segments: []}, [INTRODB]: {}};
  const h = lampa(t, answers, {url: path => 'https://lampac.test' + path + '?uid=u1'});
  h.window.homelabSyncConfig = {timings: 1};
  const data = {card: {...show, imdb_id: 'tt0000001'}, season: 1, episode: 1};
  h.L.Player.play(data); h.time(10); await flush();
  t.mock.timers.tick(29999); assert.equal(h.requests.length, 2);
  t.mock.timers.tick(1); await flush(); assert.equal(h.requests.length, 4);
  t.mock.timers.tick(30000); await flush(); assert.equal(h.requests.length, 4);
  answers[endpoint].segments = [intro];
  h.L.Player.play(data); h.time(10); await flush();
  assert.match(h.button().label, /Пропустить/);
});

for (const end of [1500, 1500.1]) test('credits ending at ' + end + ' respect tenth-second duration rounding', async t => {
  const h = aggregate(t, {segments: [{type: 'credits', start: 1400, end}]}, false, 1499.98);
  h.setPlaylist([{}, {}]);
  await flush();
  assert.match(h.requests[0], /duration=1500$/);
  h.time(1450, 1499.98);
  if (end === 1500) assert.match(h.button().label, /Следующая серия/);
  else assert.equal(h.button(), undefined);
});

for (const inherited of ['auto','none']) test('provider ignores another profile’s cached ' + inherited + ' mode without an explicit choice', t => {
  const values = {intro_auto:false};
  const h = lampa(t,{}, {preferences:{get:(key,fallback) => values[key] ?? fallback, set:(key,value) => { values[key] = value; }}});
  h.stored.player_segments_skip = inherited;
  h.L.Player.play({card:show,season:1,episode:1,segments:{duration_ms:1500000,skip:[{start:5,end:70}]}});
  h.time(10); t.mock.timers.tick(3100);
  assert.deepEqual(h.seeks,[]);
  assert.match(h.button().label,/Пропустить/);
});

test('native auto, no choice and none follow their profiles through the real sync plugin', t => {
  const h = lampa(t), L = h.L;
  h.window.appready = true;
  h.window.addEventListener = () => {};
  h.window.homelabSyncConfig = {version:1,uid:'shared',url:'https://lampac.test'};
  L.Account = {Permit:{access:true,sync:true,account:{id:3,profile:{id:1,main:true}}}};
  L.Listener = bus();
  L.Reguest = function () {};
  L.Storage.listener = bus();
  L.Storage.cache = () => ({});
  L.Timeline = {listener:bus(),read(){},filename:() => 'file_view_' + L.Account.Permit.account.profile.id};
  L.Player.opened = () => true;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../mods/HomelabSync/plugin.js'),'utf8'),
    {window:h.window,document:{addEventListener(){}},setTimeout,clearTimeout,setInterval(){},Date});
  function select(id) {
    L.Account.Permit.account.profile = {id,main:id === 1};
    L.Storage.listener.send('change',{name:'account'});
  }
  function nativeMode(value) {
    L.Storage.set('player_segments_skip',value);
    L.Storage.listener.send('change',{name:'player_segments_skip',value});
  }
  function play() {
    L.Player.play({card:show,season:1,episode:1,segments:{duration_ms:1500000,skip:[{start:5,end:70}]}});
    h.time(10);
  }
  nativeMode('auto'); play();
  assert.match(h.button().label,/Отменить/);
  select(2); play(); t.mock.timers.tick(3100);
  assert.deepEqual(h.seeks,[]);
  assert.match(h.button().label,/Пропустить/);
  nativeMode('none'); play();
  assert.equal(h.button(),undefined);
  select(1); play();
  assert.match(h.button().label,/Отменить/);
  const item = h.jQuery('settings');
  h.settings[0].onRender(item); item['hover:enter']();
  assert.equal(h.stored.player_segments_skip,'user');
  t.mock.timers.tick(3100);
  assert.deepEqual(h.seeks,[]);
  select(2); play();
  assert.equal(h.button(),undefined);
});

test('the prompt leaves after six seconds of playback and gives the remote back', async t => {
  const h = aggregate(t, {}, false);
  await flush();
  assert.ok(h.button().strip, 'the time left is drawn on the button');
  assert.equal(h.L.Controller.enabled().name, 'homelab_intro');
  h.run(5900); h.time(16); assert.ok(h.button());
  h.run(100);
  assert.equal(h.button(), undefined);
  assert.equal(h.L.Controller.enabled().name, 'player');
  h.time(17); assert.equal(h.button(), undefined);
  assert.deepEqual(h.seeks, []);
});

test('a pause stops the time of the prompt and the pause key does not dismiss it', async t => {
  const h = aggregate(t, {}, false);
  await flush();
  h.L.PlayerVideo.pause = () => { h.video.paused = true; };
  h.L.PlayerVideo.play = () => { h.video.paused = false; };
  h.run(3000);
  h.L.Controller.trigger('pause');
  h.run(60000);
  assert.ok(h.button().hasClass('homelab-intro--paused'));
  h.L.Controller.trigger('play');
  h.run(2500); assert.ok(h.button()); assert.ok(!h.button().hasClass('homelab-intro--paused'));
  h.run(1000); assert.equal(h.button(), undefined);
});

for (const way of ['time', 'left', 'right', 'up', 'down']) test('after ' + way + ' the open panel brings the prompt back without time or focus', async t => {
  const h = aggregate(t, {}, false);
  await flush();
  if (way === 'time') h.run(6000);
  else h.L.Controller.trigger(way);
  if (way !== 'up' && way !== 'down') { assert.equal(h.button(), undefined); h.L.PlayerPanel.toggle(); }
  assert.equal(h.L.Controller.enabled().name, 'player_panel');
  const button = h.button();
  assert.ok(button.hasClass('homelab-intro--docked')); assert.equal(button.strip, undefined);
  h.run(20000); h.time(30); assert.equal(h.button(), button, 'it stays while the panel is open');
  h.L.Controller.trigger('up'); h.L.Controller.trigger('up');
  assert.equal(h.L.Controller.enabled().name, 'homelab_intro');
  h.L.Controller.trigger('down');
  assert.equal(h.L.Controller.enabled().name, 'player_panel'); assert.ok(h.button());
  h.L.Controller.toggle('player'); h.time(31);
  assert.equal(h.button(), undefined, 'closing the panel hides it');
  h.L.PlayerPanel.toggle(); h.L.Controller.trigger('up'); h.L.Controller.trigger('up');
  h.button()['hover:enter'](); assert.deepEqual(h.seeks, [80]);
  assert.equal(h.L.Controller.enabled().name, 'player');
});

test('back refuses the prompt for good, on the picture and over the panel', async t => {
  for (const docked of [false, true]) {
    const h = aggregate(t, {}, false);
    await flush();
    if (docked) { h.L.Controller.trigger('up'); h.L.Controller.trigger('up'); h.L.Controller.trigger('up'); }
    assert.equal(h.L.Controller.enabled().name, 'homelab_intro');
    h.L.Controller.trigger('back'); h.time(20); h.L.PlayerPanel.toggle(); h.time(21);
    assert.equal(h.button(), undefined);
    t.mock.timers.reset();
  }
});

test('an intro that starts under the open panel waits there and gets its time once it closes', async t => {
  const h = aggregate(t, {segments: [{...intro, start: 20}]}, false);
  await flush();
  h.L.PlayerPanel.toggle(); h.time(21);
  assert.ok(h.button().hasClass('homelab-intro--docked'));
  h.L.Controller.toggle('player'); h.time(22);
  assert.ok(h.button().strip); assert.ok(!h.button().hasClass('homelab-intro--docked'));
});

test('a menu over the panel hides the prompt and the panel brings it back', async t => {
  const h = aggregate(t, {}, false);
  await flush(); h.L.Controller.trigger('up');
  h.L.Controller.toggle('select'); assert.equal(h.button(), undefined);
  h.L.Controller.toggle('player_panel'); assert.ok(h.button().hasClass('homelab-intro--docked'));
});

test('fresh timings do not restart the time of the prompt', async t => {
  const h = aggregate(t, {duration: 1600}, false);
  await flush();
  h.time(11, 1600); h.run(4000); h.time(12, 1400); await flush(); h.time(12, 1400);
  assert.ok(h.button()); h.run(2000);
  assert.equal(h.button(), undefined);
});

test('the next episode waits for a press for as long as the credits run', async t => {
  const h = aggregate(t, {segments: [{type: 'credits', start: 1400, end: 1500}]}, true);
  h.setPlaylist([{}, {}]); await flush(); h.time(1410);
  assert.equal(h.button().strip, undefined);
  h.run(60000); h.time(1470);
  assert.match(h.button().label, /Следующая серия/); assert.deepEqual(h.seeks, []);
  h.L.Controller.trigger('left'); assert.equal(h.button(), undefined);
  h.L.PlayerPanel.toggle(); h.button()['hover:enter'](); assert.deepEqual(h.seeks, ['next']);
});

test('buffering does not use up the time of the prompt', async t => {
  const h = aggregate(t, {}, false);
  await flush();
  h.stalled.on = true; h.run(30000);
  assert.ok(h.button().hasClass('homelab-intro--paused'));
  h.stalled.on = false; h.run(4000); assert.ok(h.button());
  h.run(3000); assert.equal(h.button(), undefined);
});

test('a refused countdown never starts again after a seek back or new timings', async t => {
  const h = aggregate(t);
  await flush();
  h.button()['hover:enter']();
  h.time(2); assert.equal(h.button(), undefined);
  h.time(8); assert.match(h.button().label, /Пропустить/);
  h.time(9, 1497); await flush(); h.time(9.5, 1497);
  h.run(5000); assert.deepEqual(h.seeks, []);
});

test('reloaded timings keep the focused button over the panel', async t => {
  const h = aggregate(t, {duration: 1600}, false);
  await flush();
  h.L.Controller.trigger('up'); h.L.Controller.trigger('up'); h.L.Controller.trigger('up');
  const button = h.button();
  h.time(12, 1600); h.run(16000); await flush();
  assert.equal(served(h).length, 2);
  assert.equal(h.button(), button);
  assert.equal(h.L.Controller.enabled().name, 'homelab_intro');
});

test('the prompt does not close a panel opened by mouse', async t => {
  const h = aggregate(t, {}, false);
  await flush();
  h.run(3000); h.L.PlayerPanel.show(true); h.run(5000);
  assert.ok(h.button()); assert.ok(h.L.PlayerPanel.visibleStatus());
  h.L.PlayerPanel.hide(); h.run(300); assert.equal(h.button(), undefined);
});

async function unmarked(t, answers = {}, episode = 1) {
  const h = lampa(t, answers);
  h.L.Player.play({url: 'tail-' + episode, card: show, season: 1, episode});
  h.setPlaylist([{}, {}]);
  h.time(10);
  for (let i = 0; i < 6; i++) await flush();
  h.run(31000);
  return h;
}

test('without marked credits the next episode is offered for the last 30 seconds', async t => {
  const h = await unmarked(t, {[INTRODB]: {intro: [{start_ms: 100000, end_ms: 160000}]}});
  h.time(1469); assert.equal(h.button(), undefined);
  h.time(1471); assert.match(h.button().label, /Следующая серия/);
  assert.equal(h.button().strip, undefined, 'it has no timer');
  h.run(9000); assert.deepEqual(h.seeks, [], 'it never acts by itself');
  h.button()['hover:enter'](); assert.deepEqual(h.seeks, ['next']);
});

test('a guessed end waits for a growing playlist to stop and respects a refusal', async t => {
  const h = await unmarked(t);
  h.time(1590, 1600); assert.equal(h.button(), undefined, 'the length has just changed');
  h.run(1000); h.time(1591, 1600); assert.equal(h.button(), undefined);
  h.video.paused = true; h.run(30000); h.video.paused = false;
  for (let i = 0; i < 6; i++) await flush();
  h.time(1592, 1600); assert.match(h.button().label, /Следующая серия/);
  h.time(1592, 1900); assert.equal(h.button(), undefined, 'a longer video takes the button away');
  h.video.paused = true; h.run(31000); h.video.paused = false;
  for (let i = 0; i < 6; i++) await flush();
  h.time(1880, 1900); h.L.Controller.homelab_intro.back();
  h.time(1885, 1900); assert.equal(h.button(), undefined);
  h.time(1885, 1901); h.video.paused = true; h.run(31000); h.video.paused = false;
  h.time(1886, 1901); assert.equal(h.button(), undefined, 'a refusal outlives a change of length');
});

test('marked credits get no guessed button after them', async t => {
  const h = await unmarked(t, {[INTRODB]: {credits: [{start_ms: 1400000, end_ms: 1460000}]}});
  h.time(1480); assert.equal(h.button(), undefined, 'the credits are over, a scene may follow');
});

test('a short clip gets no guessed button', async t => {
  const h = await unmarked(t);
  h.time(195, 200); h.video.paused = true; h.run(31000); h.time(196, 200);
  assert.equal(h.button(), undefined);
});

test('the last episode gets no guessed button', async t => {
  const h = await unmarked(t);
  h.setPlaylist([{}]); h.time(1480);
  assert.equal(h.button(), undefined);
});

test('credits that do not fit this cut leave room for the guessed button', async t => {
  const h = await unmarked(t, {[INTRODB]: {credits: [{start_ms: 1480000, end_ms: 1620000}]}});
  h.time(1485); assert.match(h.button().label, /Следующая серия/);
  assert.deepEqual(h.journal.filter(x => x.e === 'skip-prompt').map(x => [x.start, x.guess, x.how]), [[1470, true, 'shown']]);
});

test('the journal names the timings, every prompt and why a button is missing', async t => {
  const h = lampa(t, {[INTRODB]: {intro: [{start_ms: 100000, end_ms: 160000}, {start_ms: 200000, end_ms: 260000}], credits: [{start_ms: 1400000, end_ms: null}]}});
  h.L.Player.play({url: 'journal', card: show, season: 1, episode: 4});
  h.time(10); for (let i = 0; i < 6; i++) await flush();
  h.time(101); h.time(102); h.button()['hover:enter']();
  h.L.Controller.toggle('select'); h.time(201); h.time(202);
  h.L.Controller.toggle('player'); h.time(203); h.run(7000);
  h.time(1450);
  assert.deepEqual(h.journal.map(({e, id, season, episode, ...rest}) => [e, id, season, episode, Object.values(rest).filter(x => x !== undefined).join(' ')]), [
    ['skip-timings', 1429, 1, 4, 'TheIntroDB intro 100-160, intro 200-260, credits 1400-end 0'],
    ['skip-prompt', 1429, 1, 4, 'intro 100 shown'], ['skip-prompt', 1429, 1, 4, 'intro 100 pressed'],
    ['skip-missed', 1429, 1, 4, 'intro 200 menu select'],
    ['skip-prompt', 1429, 1, 4, 'intro 200 shown'], ['skip-prompt', 1429, 1, 4, 'intro 200 expired'],
    ['skip-missed', 1429, 1, 4, 'credits 1400 no next episode'],
  ]);
});

test('the journal tells an unknown episode from a database that did not answer', async t => {
  const h = lampa(t);
  for (const [episode, unknown, from] of [[1, true, 'nobody'], [2, false, 'failed']]) {
    h.h404.on = unknown;
    h.L.Player.play({url: 'v' + episode, card: show, season: 1, episode});
    h.time(10); for (let i = 0; i < 8; i++) await flush();
    assert.deepEqual([h.journal.at(-1).from, h.journal.at(-1).parts], [from, 'none']);
  }
});

test('the journal names the database behind every server segment', async t => {
  const h = aggregate(t, {segments: [{type: 'intro', start: 0, end: 86, source: 'SkipDB'}, {type: 'credits', start: 1400, end: 1500, source: 'AniSkip'}]});
  for (let i = 0; i < 8; i++) await flush();
  assert.equal(h.journal[0].parts, 'intro 0-86 SkipDB, credits 1400-1500 AniSkip');
});

test('a reporter that throws does not break the button', async t => {
  const h = lampa(t, {[INTRODB]: {intro: [{start_ms: 100000, end_ms: 160000}]}});
  h.L.HomelabGstAudio.report = () => { throw new Error('broken'); };
  h.L.Player.play({url: 'v', card: show, season: 1, episode: 1});
  h.time(10); for (let i = 0; i < 6; i++) await flush();
  h.time(101); assert.ok(h.button().strip);
  assert.equal(h.L.Controller.enabled().name, 'homelab_intro');
});

test('an empty reload near the end keeps the guessed button or its absence', async t => {
  for (const hidden of [false, true]) {
    await t.test(hidden ? 'hidden' : 'shown', async t => {
      const h = aggregate(t, {segments: []});
      h.h404.on = true;
      h.setPlaylist([{}, {}]); h.time(1400);
      h.video.paused = true; h.run(5000);
      for (let i = 0; i < 8; i++) await flush();
      h.run(26000); h.time(1475);
      const button = h.button(); assert.ok(button);
      if (hidden) h.L.Controller.homelab_intro.left();
      h.run(10000); for (let i = 0; i < 8; i++) await flush();
      h.time(1480);
      assert.equal(h.button(), hidden ? undefined : button);
      assert.ok(h.requests.filter(url => url.startsWith(endpoint)).length > 1, 'it was asked again');
    });
  }
});

test('a slightly trimmed length keeps the guessed button', async t => {
  const h = await unmarked(t);
  h.time(1471); const button = h.button(); assert.ok(button);
  h.time(1472, 1499.2); assert.equal(h.button(), button);
  h.time(1473, 1498.6); assert.equal(h.button(), button);
});

test('credits the server does not know come from TheIntroDB without delaying the intro', async t => {
  let release;
  const h = aggregate(t, {}, false);
  h.setPlaylist([{}, {}]);
  h.answers[INTRODB] = () => new Promise(resolve => { release = resolve; });
  for (let i = 0; i < 8; i++) await flush();
  h.time(11); assert.match(h.button().label, /заставку/, 'the intro does not wait');
  release({intro: [{start_ms: 200000, end_ms: 230000}], credits: [{start_ms: 1420000, end_ms: null}]});
  for (let i = 0; i < 8; i++) await flush();
  h.time(210); assert.equal(h.button(), undefined, 'only the credits are taken');
  h.time(1425); assert.match(h.button().label, /Следующая серия/);
  h.button()['hover:enter'](); assert.deepEqual(h.seeks, ['next']);
  assert.equal(h.journal.filter(x => x.e === 'skip-timings').at(-1).parts, 'intro 5-80, credits 1420-end TheIntroDB');
});

test('TheIntroDB is not asked when the server knows the credits', async t => {
  const h = aggregate(t, {segments: [intro, {type: 'credits', start: 1400, end: 1500}]});
  for (let i = 0; i < 8; i++) await flush();
  assert.equal(h.requests.filter(url => url.startsWith(INTRODB)).length, 0);
});

test('a guess waits for late credits, which respect a refusal and are asked for once', async t => {
  let release;
  const h = aggregate(t, {}, false);
  h.setPlaylist([{}, {}]);
  h.answers[INTRODB] = () => new Promise(resolve => { release = resolve; });
  for (let i = 0; i < 8; i++) await flush();
  h.time(1400); h.video.paused = true; h.run(5000); h.time(1480);
  assert.equal(h.button(), undefined, 'no guess while the answer is awaited');
  release({credits: [{start_ms: 1450000, end_ms: null}]});
  for (let i = 0; i < 8; i++) await flush();
  assert.match(h.button().label, /Следующая серия/);
  h.L.Controller.homelab_intro.back(); h.time(1485);
  assert.equal(h.button(), undefined);
  h.L.Player.play({card: {...show, imdb_id: 'tt0000001'}, season: 1, episode: 1});
  h.time(10); for (let i = 0; i < 8; i++) await flush();
  assert.equal(h.requests.filter(url => url.startsWith(INTRODB)).length, 1);
});

test('a silent TheIntroDB leaves the guessed button', async t => {
  const h = aggregate(t, {}, false);
  h.setPlaylist([{}, {}]);
  for (let i = 0; i < 8; i++) await flush();
  h.time(1300); h.video.paused = true; h.run(31000);
  h.time(1475); assert.match(h.button().label, /Следующая серия/);
});

test('a TheIntroDB that fails is not asked again on every growth of a playlist', async t => {
  const h = aggregate(t, {}, false);
  for (let i = 0; i < 8; i++) await flush();
  h.video.paused = true;
  for (let n = 1; n <= 40; n++) { h.time(12, 1500 + n * 5); t.mock.timers.tick(1000); await flush(); await flush(); await flush(); }
  const asked = h.requests.filter(url => url.startsWith(INTRODB)).length;
  assert.ok(asked <= 2, 'asked ' + asked);
});

// A guess is on screen, then a repeated question brings an intro from the server and late credits.
async function lateCredits(t, credits, key) {
  const h = aggregate(t, {segments: []}, false);
  h.h404.on = true;
  h.setPlaylist([{}, {}]); h.time(1400);
  h.video.paused = true; h.run(5000);
  for (let i = 0; i < 8; i++) await flush();
  h.run(26000); h.time(1475);
  const guess = h.button(); assert.ok(guess);
  if (key) h.L.Controller.homelab_intro[key]();
  let release;
  h.answers[endpoint] = {version: 1, id: show.id, season: 1, episode: 1, duration: 1500, segments: [intro]};
  h.answers[INTRODB] = () => new Promise(resolve => { release = resolve; });
  for (let n = 0; n < 100 && !release; n++) { h.run(100); for (let i = 0; i < 8; i++) await flush(); }
  assert.ok(h.requests.at(-2).startsWith(endpoint), 'the server answered before TheIntroDB was asked');
  release({credits: [credits]}); for (let i = 0; i < 8; i++) await flush();
  return {h, guess};
}

test('late credits replace a guess on screen', async t => {
  const {h, guess} = await lateCredits(t, {start_ms: 1450000, end_ms: null});
  assert.notEqual(h.button(), guess);
  assert.match(h.button().label, /Следующая серия/);
  assert.equal(h.journal.filter(x => x.e === 'skip-prompt').at(-1).start, 1450);
});

for (const key of ['back', 'left']) test('late credits do not bring back a guess put away with ' + key, async t => {
  const {h} = await lateCredits(t, {start_ms: 1450000, end_ms: null}, key);
  h.time(1480); assert.equal(h.button(), undefined);
});

test('late credits of another cut leave the guess on screen', async t => {
  const {h, guess} = await lateCredits(t, {start_ms: 1480000, end_ms: 1620000});
  assert.equal(h.button(), guess);
  h.time(1485); assert.equal(h.button(), guess);
});

test('known credits survive a longer cut for which the server has only an intro', async t => {
  const h = aggregate(t, {segments: []}, false);
  h.answers[INTRODB] = {credits: [{start_ms: 1400000, end_ms: null}]};
  h.setPlaylist([{}, {}]);
  for (let i = 0; i < 8; i++) await flush();
  h.time(1412); assert.ok(h.button());
  delete h.answers[INTRODB];
  h.answers[endpoint] = {version: 1, id: show.id, season: 1, episode: 1, duration: 1510, segments: [intro]};
  h.time(1413, 1510); h.video.paused = true; h.run(16000);
  for (let i = 0; i < 8; i++) await flush();
  h.time(1414, 1510); assert.ok(h.button());
  assert.equal(h.requests.filter(url => url.startsWith(INTRODB)).length, 1);
});

test('a whole answer with credits of another cut leaves the guess on screen', async t => {
  const h = aggregate(t, {segments: []}, false);
  h.h404.on = true;
  h.setPlaylist([{}, {}]); h.time(1400);
  h.video.paused = true; h.run(5000);
  for (let i = 0; i < 8; i++) await flush();
  h.run(26000); h.time(1475);
  const guess = h.button(); assert.ok(guess);
  h.answers[INTRODB] = {credits: [{start_ms: 1480000, end_ms: 1620000}]};
  h.run(5000); for (let i = 0; i < 8; i++) await flush();
  assert.equal(h.button(), guess);
  assert.match(h.journal.filter(x => x.e === 'skip-timings').at(-1).parts, /1480/);
});

test('the button of a short segment ends with it, and the journal says so', async t => {
  const h = lampa(t, {[INTRODB]: {intro: [{start_ms: 672000, end_ms: 678000}]}});
  h.L.Player.play({url: 'short', card: show, season: 1, episode: 4});
  h.time(10); for (let i = 0; i < 6; i++) await flush();
  h.time(675); assert.ok(h.button().strip);
  assert.match(h.button().strip.markup, /3000ms|3s/, 'the strip lasts as long as the segment');
  h.run(3200); h.time(h.video.currentTime);
  assert.equal(h.button(), undefined);
  assert.deepEqual(h.journal.filter(x => x.e === 'skip-prompt').map(x => x.how), ['shown', 'ended']);
});

const listed = (number, air_date) => ({episode_number: number, air_date});
async function lastItem(t, seasons, {episode = 3, answers = {}, sync = false} = {}) {
  const h = lampa(t, answers), recovered = [], asked = [];
  h.L.Api = {seasons(card, [season], done) { asked.push(season); const reply = () => done({[season]: {episodes: seasons[season] || []}}); sync ? reply() : setImmediate(reply); }};
  h.window.HomelabSources = {sourceVoice: source => source.voice, recover: (...args) => { recovered.push(args); return true; }};
  h.work = {url: 'last', card: show, season: 1, episode, homelab_online: {provider: 'one', voice: 'Studio'}};
  h.L.Player.play(h.work); h.setPlaylist([{}]);
  h.time(10); for (let i = 0; i < 6; i++) await flush();
  h.run(31000);
  h.time(1480); for (let i = 0; i < 6; i++) await flush();
  h.time(1481);
  return {h, recovered, asked};
}

test('past the last playlist item an aired next episode is searched for', async t => {
  for (const sync of [false, true]) {
    const {h, recovered, asked} = await lastItem(t, {1: [listed(3, '1970-01-01'), listed(4, '1970-01-01')]}, {sync});
    assert.equal(h.button().label, 'Найти следующую серию'); assert.deepEqual(asked, [1], 'one request');
    h.run(9000); assert.equal(recovered.length, 0, 'it never acts by itself');
    h.button()['hover:enter']();
    assert.equal(recovered[0][0], h.work); assert.equal(recovered[0][2], false);
    const {target, position} = recovered[0][1];
    assert.deepEqual([target.card, target.season, target.episode, target.homelab_track_preferences.audio.title, target.homelab_online, position], [show, 1, 4, 'Studio', undefined, 0]);
    assert.deepEqual(h.seeks, []); t.mock.timers.reset();
  }
});

test('the last episode of a season leads to the next season, also from marked credits', async t => {
  const {h, recovered, asked} = await lastItem(t, {1: [listed(3, '1970-01-01')], 2: [listed(1, '1970-01-01')]},
    {answers: {[INTRODB]: {credits: [{start_ms: 1400000, end_ms: null}]}}});
  assert.equal(h.button().label, 'Найти следующую серию'); assert.deepEqual(asked, [1, 2]);
  h.button()['hover:enter']();
  assert.deepEqual([recovered[0][1].target.season, recovered[0][1].target.episode], [2, 1]);
});

test('an episode that has not aired or is unknown gets no button', async t => {
  for (const seasons of [{1: [listed(3, '1970-01-01'), listed(4, '2999-01-01')]}, {1: [listed(3, '1970-01-01'), listed(4, '')]},
    {1: [listed(3, '1970-01-01'), listed(5, '1970-01-01')]}, {1: [listed(3, '1970-01-01')]}, {}]) {
    const {h, asked} = await lastItem(t, seasons);
    assert.equal(h.button(), undefined); assert.ok(asked.length <= 2, 'asked once');
    t.mock.timers.reset();
  }
});

test('after marked credits and a scene the search for the next episode returns for the last 30 seconds', async t => {
  for (const refuse of [false, true]) {
    const h = lampa(t, {[INTRODB]: {credits: [{start_ms: 1268000, end_ms: 1291000}]}});
    h.L.Api = {seasons(card, [season], done) { setImmediate(() => done({[season]: {episodes: [listed(3, '1970-01-01'), listed(4, '1970-01-01')]}})); }};
    h.window.HomelabSources = {recover: () => true};
    h.L.Player.play({url: 'scene', card: show, season: 1, episode: 3}); h.setPlaylist([{}]);
    h.time(10, 1371); for (let i = 0; i < 6; i++) await flush();
    h.run(31000);
    h.time(1270, 1371); for (let i = 0; i < 6; i++) await flush();
    h.time(1271, 1371); assert.equal(h.button().label, 'Найти следующую серию');
    if (refuse) h.L.Controller.homelab_intro.back();
    h.time(1300, 1371); assert.equal(h.button(), undefined, 'not over the scene');
    h.time(1342, 1371);
    assert.equal(h.button()?.label, refuse ? undefined : 'Найти следующую серию');
    t.mock.timers.reset();
  }
});

test('watching the scene after the credits does not refuse the search for the next episode', async t => {
  const h = aggregate(t, {segments: [{type: 'credits', start: 1300, end: 1360, trusted: false}, {type: 'postcredits', start: 1400, end: 1420, trusted: true}]});
  h.L.Api = {seasons(card, [season], done) { setImmediate(() => done({[season]: {episodes: [listed(1, '1970-01-01'), listed(2, '1970-01-01')]}})); }};
  h.window.HomelabSources = {recover: () => true}; h.setPlaylist([{}]);
  const settle = async () => { for (let i = 0; i < 8; i++) await flush(); };
  await settle(); h.run(31000); h.time(1310); await settle(); h.time(1311);
  assert.equal(h.button().label, 'Сцена после титров'); h.button()['hover:enter']();
  h.time(1494); await settle(); h.time(1495);
  assert.equal(h.button()?.label, 'Найти следующую серию');
});
