const {test} = require('node:test');
const assert = require('node:assert/strict');
const {harness, flush} = require('./ux-harness.cjs');

const card = {id: 7, name: 'Series', source: 'tmdb'};
function play(h, extra = {}) {
  h.run('mods/HomelabSync/quality.js');
  Object.assign(h.video(), {videoWidth: 1280, videoHeight: 720, paused: false});
  h.start({card, season: 1, episode: 2, homelab_online: {provider: 'phantom', voice: 'Anilibria', season_index: 0}, homelab_claimed: 2160,
    quality: {'2160p': '/stream/4k', '720p': '/stream/720'}, url: '/stream/4k', ...extra});
}
// Mock timers run one level of rescheduled timeouts per tick: advance in steps like real time.
const advance = (h, ms) => { for (let at = 0; at < ms; at += 1000) h.tick(1000); };
const posts = h => h.calls.filter(call => call.options.method === 'POST').map(call => JSON.parse(call.options.body));

test('a source that names 4K but plays 720p is reported after 90 s of play at its top quality', t => {
  const h = harness(t); play(h);
  advance(h, 85000); assert.equal(posts(h).length, 0, 'too early to judge');
  advance(h, 10000);
  assert.deepEqual(posts(h), [{card: 'tv_7', provider: 'phantom', season: 1, voice: 'Anilibria', claimed: 2160, measured: 720, source: 'play', version: 2, available: [2160, 720], selected: 0, startupMs: 5000, stalls: 0}]);
  advance(h, 60000); assert.equal(posts(h).length, 1, 'the same height is sent once');
});

test('a lower quality picked by the user, a pause or a closed player say nothing about the source', t => {
  const lower = harness(t); play(lower, {url: '/stream/720'}); advance(lower, 200000);
  assert.equal(posts(lower).length, 0);
});

test('time spent on a lower choice does not count towards measuring the top stream', t => {
  const h = harness(t); play(h, {url: '/stream/720'});
  advance(h, 95000); h.work().url = '/stream/4k';
  advance(h, 85000); assert.equal(posts(h).length, 0);
  advance(h, 5000); assert.equal(posts(h).length, 1);
});

test('paused time does not count as played', t => {
  const h = harness(t); play(h); h.video().paused = true; advance(h, 200000);
  assert.equal(posts(h).length, 0);
  h.destroy(); advance(h, 200000); assert.equal(posts(h).length, 0);
});

test('native online rows show the known real quality instead of the claim', async t => {
  const h = harness(t); h.run('mods/HomelabSync/quality.js');
  const row = h.window.$('<div class="online-prestige"></div>'), badge = h.window.$('<div class="online-prestige__quality"></div>');
  row.append(badge); badge.text('2160p');
  h.window.HomelabQuality.decorate(card, 'phantom', {voice_name: 'Anilibria'}, {season: 1, episode: 2, maxquality: '2160p'}, row);
  const read = h.calls.find(call => /\/homelab-sync\/quality\?/.test(call.url));
  assert.match(read.url, /card=tv_7/);
  read.finish({version: 1, rows: {'phantom|1|anilibria|2160': {height: 720, claimed: 2160, source: 'play'}}, providers: {}}); await flush();
  assert.equal(badge.text(), '720p · заявлено 4K');
});

test('a provider is doubted after inflating at least a third of three checked rows', t => {
  const h = harness(t); h.run('mods/HomelabSync/quality.js');
  const Q = h.window.HomelabQuality;
  assert.equal(Q.doubtful({providers: {phantom: {total: 3, inflated: 1}}}, 'Phantom'), true);
  assert.equal(Q.doubtful({providers: {phantom: {total: 2, inflated: 2}}}, 'phantom'), false, 'too few checks');
  assert.equal(Q.doubtful({providers: {phantom: {total: 4, inflated: 1}}}, 'phantom'), false);
});

test('a url that matches no quality entry may be any quality and is not reported', t => {
  const h = harness(t); play(h, {url: '/proxy/unknown'}); advance(h, 200000);
  assert.equal(posts(h).length, 0);
});

test('two variants of one voice keep their own facts', async t => {
  const h = harness(t); h.run('mods/HomelabSync/quality.js');
  const badges = ['2160p', '1080p'].map(label => {
    const row = h.window.$('<div class="online-prestige"></div>'), badge = h.window.$('<div class="online-prestige__quality"></div>');
    row.append(badge); badge.text(label);
    h.window.HomelabQuality.decorate(card, 'phantom', {voice_name: 'Anilibria'}, {season: 1, episode: 2, maxquality: label}, row);
    return badge;
  });
  h.calls.find(call => /\/homelab-sync\/quality\?/.test(call.url))
    .finish({version: 1, rows: {'phantom|1|anilibria|2160': {height: 720, claimed: 2160, source: 'play'}, 'phantom|1|anilibria|1080': {height: 1080, claimed: 1080, source: 'probe'}}, providers: {}});
  await flush();
  assert.deepEqual(badges.map(badge => badge.text()), ['720p · заявлено 4K', '1080p ✓']);
});

test('the play report is keyed by the quality the row listed', t => {
  const h = harness(t); play(h, {homelab_claimed: 1080, quality: {'1080p': '/stream/4k'}}); advance(h, 95000);
  assert.equal(posts(h)[0].claimed, 1080);
});

test('an adaptive stream counts only time on its top variant', t => {
  const h = harness(t); let current = 480;
  play(h, {homelab_levels: () => ({top: 1080, current})});
  advance(h, 200000); assert.equal(posts(h).length, 0, 'a slow network says nothing about the source');
  current = 0; advance(h, 95000); assert.equal(posts(h).length, 0, 'unresolved variant');
  current = 1080; advance(h, 95000); assert.equal(posts(h).length, 1);
});

test('a row as the Lampa online screen hands it over is keyed by its quality map', async t => {
  const h = harness(t); h.run('mods/HomelabSync/quality.js');
  const row = h.window.$('<div class="online-prestige"></div>'), badge = h.window.$('<div class="online-prestige__quality"></div>');
  row.append(badge); badge.text('2160p');
  h.window.HomelabQuality.decorate(card, 'phantom', {voice_name: 'Anilibria'}, {season: 1, episode: 2, quality: '2160p', qualitys: {'2160p': '/a', '1080p': '/b'}}, row);
  h.calls.find(call => /\/homelab-sync\/quality\?/.test(call.url))
    .finish({version: 1, rows: {'phantom|1|anilibria|2160': {height: 720, claimed: 2160, source: 'play'}}, providers: {}});
  await flush();
  assert.equal(badge.text(), '720p · заявлено 4K');
});

test('every plugin file names Lampa. so the extension list reports it as working', () => {
  const dir = require('node:path').join(__dirname, '../plugins');
  for (const name of require('node:fs').readdirSync(dir).filter(name => name.endsWith('.js'))) {
    assert.match(require('node:fs').readFileSync(require('node:path').join(dir, name), 'utf8'), /Lampa\./, name);
  }
});

test('quality preview reuses the loaded facts without a network request', async t => {
  const h = harness(t); h.run('mods/HomelabSync/quality.js');
  const Q = h.window.HomelabQuality;
  assert.equal(await Q.peek(card), null);
  assert.equal(h.calls.length, 0);
  const loaded = Q.load(card);
  h.calls[0].finish({version: 1, rows: {}, providers: {}});
  assert.equal(await Q.peek(card), await loaded);
  advance(h, 301000);
  assert.equal(await Q.peek(card), null);
  assert.equal(h.calls.length, 1);
});

test('only enough recent rated observations affect ranking', t => {
  const h = harness(t); h.run('mods/HomelabSync/quality.js');
  const Q = h.window.HomelabQuality;
  const stats = {score: 32, samples: 2, successes: 2, at: Date.now(), errors: {source: 0, decode: 1}};
  const rating = () => Q.rating({providers: {test: stats}}, 'Test');
  assert.equal(rating().score, 0);
  stats.samples = stats.successes = 3;
  assert.equal(rating().score, 32);
  assert.equal(rating().total, 3);
  assert.equal(rating().errors.decode, 1);
  stats.at = Date.now() - 31 * 86400000;
  assert.equal(rating().neutral, true);
});

test('a fatal decoder error is diagnostic, a network error and a user downshift are ignored', t => {
  const h = harness(t); play(h);
  h.video().error = {code: 2}; h.videoEvent('error', {fatal: true});
  assert.equal(posts(h).length, 0);
  h.start({...h.work(), homelab_selected: 720});
  h.video().error = {code: 3}; h.videoEvent('error', {fatal: true});
  assert.equal(posts(h).length, 0);
  h.start({...h.work(), homelab_selected: 2160});
  h.videoEvent('error', {fatal: true}); h.videoEvent('error', {fatal: true});
  advance(h, 100000);
  assert.equal(posts(h).length, 1);
  assert.equal(posts(h)[0].error, 'decode');
});

test('a stall is one interruption, never credited as played time', t => {
  const h = harness(t); play(h);
  h.tick(1200); h.videoEvent('timeupdate');
  advance(h, 10000);
  h.video().readyState = 1;
  advance(h, 20000);
  h.video().readyState = 4;
  advance(h, 75000);
  assert.equal(posts(h).length, 0);
  advance(h, 5000);
  assert.equal(posts(h)[0].startupMs, 1200);
  assert.equal(posts(h)[0].stalls, 1);
});

test('top choice retains full available list without disclosing stream URLs', t => {
  const h = harness(t);
  play(h, {homelab_selected: 2160, homelab_available: [2160, 1080], quality: {'2160p': '/stream/4k'}});
  advance(h, 90000);
  assert.deepEqual(posts(h)[0].available, [2160, 1080]);
  assert.equal(posts(h)[0].selected, 2160);
  assert.doesNotMatch(JSON.stringify(posts(h)), /stream/);
});

test('a known offline connection and an unresolved adaptive level never certify playback', t => {
  const h = harness(t);
  h.window.navigator = {onLine: false};
  play(h);
  advance(h, 100000);
  assert.equal(posts(h).length, 0);
  h.window.navigator.onLine = true;
  h.start({...h.work(), homelab_levels: () => ({current: 0, top: 0})});
  advance(h, 100000);
  assert.equal(posts(h).length, 0);
});

test('probe and source failure reports distinguish available options and error type', t => {
  const h = harness(t); h.run('mods/HomelabSync/quality.js');
  const Q = h.window.HomelabQuality;
  Q.report(card, 'test', 1, 'voice', 2160, 2160, 'probe', {available: [2160,1080,1080,999]});
  Q.report(card, 'test', 1, 'voice', 2160, 0, 'error', {error: 'source'});
  Q.report(card, 'test', 1, 'voice', 2160, 0, 'error', {error: 'network'});
  assert.equal(posts(h).length, 2);
  assert.deepEqual(posts(h)[0].available, [2160,1080]);
  assert.equal(posts(h)[1].error, 'source');
});

test('switching profiles aborts reads and ignores a late reply even after switching back', async t => {
  const h = harness(t); h.run('mods/HomelabSync/quality.js');
  const Q = h.window.HomelabQuality;
  const read = Q.load(card);
  h.profile('b'); h.profile('a');
  assert.equal(h.calls[0].options.signal.aborted, true);
  h.calls[0].finish({version: 1, rows: {}, providers: {}});
  assert.equal(await read, null);
  assert.equal(await Q.peek(card), null);
});

test('native adaptive streams with unknown levels cannot certify a maximum, even after a late upgrade', t => {
  const h = harness(t);
  play(h, {url: 'https://cdn.test/master.m3u8', quality: null});
  advance(h, 90000);
  Object.assign(h.video(), {videoWidth: 3840, videoHeight: 2160});
  advance(h, 95000);
  assert.deepEqual(posts(h), []);
});

test('an adaptive media URL behind a fixed-looking resolver still needs a level', t => {
  const h = harness(t); play(h);
  h.video().currentSrc = 'https://cdn.test/MASTER.M3U8?stream=1';
  advance(h, 95000);
  assert.deepEqual(posts(h), []);
});

test('startup time measures first playback, not convergence on the highest adaptive level', t => {
  const h = harness(t); let current = 720;
  play(h, {homelab_levels: () => ({current, top: 2160})});
  h.tick(1000); h.videoEvent('timeupdate');
  advance(h, 90000);
  assert.deepEqual(posts(h), []);
  current = 2160;
  Object.assign(h.video(), {videoWidth: 3840, videoHeight: 2160});
  advance(h, 95000);
  assert.equal(posts(h).length, 1);
  assert.equal(posts(h)[0].startupMs, 1000);
  assert.equal(posts(h)[0].measured, 2160);
});

for (const changeProfile of [false, true]) {
  test('a late quality report leaves a newer GET intact, profile changed ' + changeProfile, async t => {
    const h = harness(t); h.run('mods/HomelabSync/quality.js');
    const Q = h.window.HomelabQuality;
    Q.report(card, 'test', 1, 'voice', 2160, 2160, 'probe');
    if (changeProfile) h.profile('b');
    const read = Q.load(card);
    h.calls[0].finish({success: true}); await flush();
    assert.equal(h.calls[1].options.signal.aborted, false);
    const facts = {version: 1, rows: {}, providers: {}};
    h.calls[1].finish(facts);
    assert.equal(await read, facts);
    assert.equal(await Q.peek(card), facts);
  });
}

test('only successful reports invalidate the original read after it finishes', async t => {
  const h = harness(t); h.run('mods/HomelabSync/quality.js');
  const Q = h.window.HomelabQuality;
  const read = Q.load(card);
  Q.report(card, 'test', 1, 'voice', 2160, 2160, 'probe');
  h.calls[1].finish({success: true}); await flush();
  assert.equal(h.calls[0].options.signal.aborted, false);
  assert.equal(Q.load(card), read);
  const facts = {version: 1, rows: {}, providers: {}};
  h.calls[0].finish(facts);
  assert.equal(await read, facts);
  await flush();
  assert.equal(await Q.peek(card), null);
  const fresh = Q.load(card);
  h.calls[2].finish(facts); await fresh;
  Q.report(card, 'test', 1, 'voice', 2160, 2160, 'probe');
  h.calls[3].finish({}, 500); await flush();
  assert.equal(await Q.peek(card), facts);
});

test('TV quality observations stay with the native studio and its specific translation', async t => {
  const h = harness(t);
  play(h, {homelab_online: {provider: 'phantom', voice: 'AniDub', text: 'Дубляж', season_index: 0}});
  advance(h, 95000);
  assert.equal(posts(h)[0].voice, 'AniDub · Дубляж');
  function badgeFor(voice_name) {
    const row = h.window.$('<div></div>'), badge = h.window.$('<div class="online-prestige__quality"></div>');
    row.append(badge); badge.text('2160p');
    h.window.HomelabQuality.decorate(card, 'phantom', {}, {season: 1, voice_name, translate: 'Дубляж', maxquality: '2160p'}, row);
    return badge;
  }
  const picked = badgeFor('AniDub'), other = badgeFor('LostFilm');
  h.calls.at(-1).finish({version: 1, rows: {'phantom|1|anidub · дубляж|2160': {height: 720}}, providers: {}}); await flush();
  assert.equal(picked.text(), '720p · заявлено 4K');
  assert.equal(other.text(), '2160p');
});

test('an episode number is not a picture size', () => {
  const vm = require('node:vm'), context = {};
  vm.runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/shared/quality.js'), 'utf8'), context);
  for (const text of ['1080 серия', '720-я серия', '480 эпизод', '1080 Episode']) assert.equal(context.qualityHeight(text), 0, text);
  for (const [text, height] of [['1 серия 1080', 1080], ['1080p серия', 1080], ['1080 серия 5', 1080], ['1080 серия 720p', 720], ['WEB-DL 2160p', 2160], ['1080', 1080]])
    assert.equal(context.qualityHeight(text), height, text);
});
