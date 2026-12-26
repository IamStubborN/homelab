const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const bootstrap = fs.readFileSync(path.join(__dirname, '../config/lampainit-invc.js'), 'utf8');

function harness(android, initial = {}) {
  const storage = new Map(Object.entries(initial));
  const defaults = new Map();
  const choices = new Map();
  const listeners = [];
  const writes = [];
  const probes = [];
  let gstAvailable = false;
  const Lampa = {
    Platform: { is: name => android && name === 'android' },
    // Match Lampa's public Params.select: register choices/default without
    // overwriting a value already persisted in Storage.
    Params: { select(name, values, fallback) { choices.set(name, values); defaults.set(name, fallback); } },
    Storage: {
      get: (name, fallback) => storage.has(name) ? storage.get(name) : fallback,
      field: name => storage.has(name) ? storage.get(name) : defaults.get(name),
      remove: name => storage.delete(name),
      set(name, value) {
        storage.set(name, value);
        writes.push({ name, value });
        for (const listener of [...listeners]) listener({ name, value });
      },
      listener: { follow(name, listener) { assert.equal(name, 'change'); listeners.push(listener); } },
    },
    Torserver: {
      connected(success, fail) { probes.push({ success, fail }); },
      gstWork: () => storage.get('torrserver_gts') && gstAvailable,
    },
  };
  const context = { Lampa, URL, window: { location: { origin: 'https://lampa.test' } } };
  vm.runInNewContext(bootstrap, context, { filename: 'lampainit-invc.js' });
  return {
    context, hooks: context.lampainit_invc, storage, choices, listeners, writes, probes, Lampa,
    set: Lampa.Storage.set,
    gstWork: Lampa.Torserver.gstWork,
    finishProbe() {
      assert.ok(probes.length, 'TorrServer must have been checked first');
      probes.at(-1).success({ CacheSize: 64 });
      // Native connected checks /gst/echo after its settings callback.
      gstAvailable = true;
    },
  };
}

test('saved torrents can use embedded Android playback without first opening a new torrent', () => {
  const h = harness(true, { player_torrent: 'inner' });
  h.hooks.appload();
  assert.equal(h.probes.length, 0, 'do not check before the app is ready');
  assert.equal(h.gstWork(), false, 'saved torrent entry does not discover GStreamer itself');
  h.hooks.appready();
  assert.equal(h.probes.length, 1);
  h.hooks.appload();
  h.hooks.appready();
  h.set('unrelated_preference', 'value');
  assert.equal(h.probes.length, 1, 'repeated setup must not cancel an in-flight TorrServer request');
  h.finishProbe();
  assert.equal(h.gstWork(), true, 'the saved torrent can now choose the embedded HLS pipeline');
});

test('bootstrap quietly filters only translated plugin success and preserves notification errors and arguments', () => {
  const h = harness(false), calls = [];
  let success = 'Плагин успешно подключен';
  h.Lampa.Lang = {translate: key => key === 'plugins_add_success' ? success : key};
  h.Lampa.Noty = {show(...args) { calls.push({receiver: this, args}); return 'shown'; }};
  h.hooks.appload();
  const wrapped = h.Lampa.Noty.show;
  assert.equal(wrapped('Плагин успешно подключен'), undefined);
  success = 'Plugin connected successfully';
  assert.equal(wrapped(success), undefined);
  const receiver = {}, options = {time: 8000};
  assert.equal(wrapped.call(receiver, 'Plugin failed', options), 'shown');
  assert.equal(calls.length, 1); assert.equal(calls[0].receiver, receiver);
  assert.equal(calls[0].args[1], options);
  h.hooks.appload(); assert.equal(h.Lampa.Noty.show, wrapped, 'repeated bootstrap must not stack wrappers');
});

test('switching from external to embedded discovers HLS without restarting an in-flight check', () => {
  const h = harness(true, { player_torrent: 'android' });
  h.hooks.appready();
  assert.equal(h.probes.length, 0, 'external playback does not probe GStreamer');
  h.set('player_torrent', 'inner');
  assert.equal(h.probes.length, 1);
  h.set('player_torrent', 'inner');
  h.set('player_torrent', 'android');
  h.set('player_torrent', 'inner');
  assert.equal(h.probes.length, 1, 'rapid player changes leave the first request intact');
  h.finishProbe();
  assert.equal(h.gstWork(), true);
  h.hooks.appload();
  h.set('player_torrent', 'android');
  h.set('player_torrent', 'inner');
  assert.equal(h.probes.length, 1, 'an already discovered server needs no new check');
});

test('browser playback uses HLS without replacing its player choice', () => {
  const h = harness(false, { player_torrent: 'inner' });
  h.hooks.appload();
  h.hooks.appready();
  assert.equal(h.storage.get('torrserver_gts'), true);
  assert.equal(h.storage.get('player_torrent'), 'inner');
  assert.equal(h.choices.has('player_torrent'), false);
  assert.equal(h.probes.length, 0, 'browser setup must not clear active TorServer requests');
});

test('Android exposes the embedded player while retaining external direct playback by default', () => {
  const h = harness(true);
  h.hooks.appload();
  h.hooks.appready();
  assert.deepEqual(Object.keys(h.choices.get('player_torrent')), ['inner', 'android']);
  assert.equal(h.storage.has('player_torrent'), false, 'registration must not persist an unsolicited choice');
  assert.equal(h.storage.get('torrserver_gts'), false);
  assert.equal(h.probes.length, 0);
});

for (const [player, hls] of [['android', false], ['inner', true]]) {
  test(`persisted Android ${player} choice selects the corresponding stream pipeline`, () => {
    const h = harness(true, { player_torrent: player });
    h.hooks.appload();
    h.hooks.appready();
    assert.equal(h.storage.get('player_torrent'), player);
    assert.equal(h.storage.get('torrserver_gts'), hls);
  });
}

test('Android player changes switch HLS immediately with one listener across repeated lifecycle hooks', () => {
  const h = harness(true);
  h.hooks.appload();
  h.hooks.appready();
  h.hooks.appload();
  assert.equal(h.listeners.length, 1);
  for (const [player, expected] of [['inner', true], ['android', false], ['inner', true]]) {
    const before = h.writes.filter(item => item.name === 'torrserver_gts').length;
    h.set('player_torrent', player);
    assert.equal(h.storage.get('torrserver_gts'), expected);
    assert.equal(h.writes.filter(item => item.name === 'torrserver_gts').length, before + 1);
    assert.equal(h.listeners.length, 1);
  }
  const before = h.writes.length;
  h.set('unrelated_preference', 'value');
  assert.equal(h.writes.length, before + 1, 'unrelated changes do not reconfigure playback');
});

test('retired homelab plugins are removed from the client registry', () => {
  const h = harness(false), loaded = [
    { url: 'https://lampa.test/plugins/homelab/chapter-gallery.js', status: 1 },
    { url: 'https://other.example/stunnorm/x.js', status: 1 },
    { url: 'https://yummyanime.github.io/yummy-lampa-plugin/stable/index.js', status: 1 },
    { url: 'https://lampa.test/plugins/homelab/seek-previews.js', status: 1 },
    { url: 'https://lampa.test/plugins/homelab/chapters.js', status: 1 },
  ];
  h.Lampa.Plugins = {
    get: () => loaded, add: plugin => loaded.push(plugin), push() {}, save() {},
    remove: plugin => loaded.splice(loaded.indexOf(plugin), 1),
  };
  h.Lampa.Utils = { putScriptAsync() {} };
  h.hooks.appready();
  const urls = loaded.map(plugin => plugin.url);
  assert.ok(!urls.some(url => /chapter-gallery|seek-previews|stunnorm|yummyanime/.test(url)), urls.join(', '));
  assert.ok(urls.includes('https://lampa.test/plugins/homelab/chapters.js'));
});

test('retired plugins leave the stored list on the first hook, before Lampa loads that list', () => {
  const chapters = { url: 'https://lampa.test/plugins/homelab/chapters.js', status: 1 };
  const h = harness(false, { plugins: ['https://lampa.test/plugins/homelab/seek-previews.js', chapters,
    { url: 'https://lampa.test/plugins/homelab/chapter-gallery.js', status: 0 }] });
  h.hooks.appload();
  assert.deepEqual(h.storage.get('plugins'), [chapters]);
  const writes = h.writes.length; h.hooks.appload();
  assert.equal(h.writes.filter(item => item.name === 'plugins').length, 1, 'a clean list is not rewritten');
  assert.ok(h.writes.length >= writes);
});

test('startup reconciles system settings without rewriting unchanged values on restart', () => {
  const h = harness(false);
  h.hooks.appload();
  h.hooks.appready();
  assert.equal(h.storage.get('jackett_url'), 'https://lampa.test/jacred');
  assert.equal(h.storage.get('torrserver_url'), 'https://lampa.test/torrserver');
  assert.equal(h.storage.get('homelab_settings_version'), 3);
  assert.equal(h.storage.get('video_quality_default'), '2160');
  const restart = harness(false, Object.fromEntries(h.storage));
  restart.hooks.appload();
  restart.hooks.appready();
  assert.deepEqual(restart.writes, []);
});

test('legacy backup upgrades once and retains preferences when the device changes', () => {
  const h = harness(true, {
    jackett_url: 'https://old.example/', prowlarr_key: 'obsolete', prowlarr_url: '/old',
    parse_timeout: '10', online_balanser: 'custom', video_quality_default: '720',
    player_torrent: 'android', torrserver_gts: true
  });
  h.hooks.appload();
  assert.equal(h.storage.has('prowlarr_key'), false);
  assert.equal(h.storage.has('prowlarr_url'), false);
  assert.equal(h.storage.get('homelab_settings_version'), 3);
  assert.equal(h.storage.get('torrserver_gts'), false);
  assert.equal(h.storage.get('jackett_url'), 'https://lampa.test/jacred');
  for (const key of ['parse_timeout', 'online_balanser', 'video_quality_default', 'player_torrent']) {
    assert.ok(!h.writes.some(write => write.name === key), key);
  }
  const newer = harness(false, { homelab_settings_version: 4, video_quality_default: '1080' });
  newer.hooks.appready();
  assert.equal(newer.storage.get('homelab_settings_version'), 4);
  assert.equal(newer.storage.get('video_quality_default'), '1080');
});

test('the seek step becomes 10 seconds once and a later choice stays', () => {
  for (const saved of [{}, {homelab_settings_version: 1, player_rewind: '20'}]) {
    const h = harness(false, saved);
    h.hooks.appload();
    h.hooks.appready();
    assert.equal(h.storage.get('player_rewind'), '10');
    h.set('player_rewind', '30');
    const restart = harness(false, Object.fromEntries(h.storage));
    restart.hooks.appload();
    restart.hooks.appready();
    assert.equal(restart.storage.get('player_rewind'), '30');
  }
});

test('clips of Shots leave the player once and can be turned back on', () => {
  const h = harness(false, {homelab_settings_version: 2, player_rewind: '30'});
  h.hooks.appload(); h.hooks.appready();
  assert.equal(String(h.storage.get('shots_in_player')), 'false');
  assert.equal(h.storage.get('player_rewind'), '30');
  h.set('shots_in_player', 'true');
  const restart = harness(false, Object.fromEntries(h.storage));
  restart.hooks.appload(); restart.hooks.appready();
  assert.equal(String(restart.storage.get('shots_in_player')), 'true');
});

test('running the injected bootstrap twice shares lifecycle, probes and listeners', () => {
  const h = harness(true, {player_torrent: 'inner'});
  h.hooks.appready();
  vm.runInNewContext(bootstrap, h.context);
  h.context.lampainit_invc.appready();
  assert.equal(h.listeners.length, 1);
  assert.equal(h.probes.length, 1);
});

test('after IndexedDB recovery Lampac defaults give way to the saved choices and local parser', () => {
  const h = harness(false);
  const storage = h.Lampa.Storage;
  storage.task = () => {};
  storage.erase = storage.remove;
  storage.remove = () => assert.fail('sync list removal cannot delete a scalar');
  storage.value = key => String(h.storage.get(key) ?? '');
  h.hooks.appload();
  assert.equal(h.storage.has('video_quality_default'), false);
  assert.equal(h.storage.has('homelab_settings_version'), false);
  const restored = {source: 'tmdb', video_quality_default: '1080', poster_size: 'w500', proxy_tmdb: false};
  for (const [key, value] of Object.entries(restored)) h.storage.set(key, value);
  h.storage.set('prowlarr_key', 'obsolete');
  h.hooks.appready();
  assert.equal(h.storage.has('prowlarr_key'), false);
  // Lampac's start() writes its own defaults between the two hooks.
  for (const [key, value] of Object.entries({
    lampac_initiale: 'true', source: 'cub', video_quality_default: '2160', poster_size: 'w300',
    proxy_tmdb: true, jackett_key: '1', jackett_url: 'https://old.example'
  })) storage.set(key, value);
  h.hooks.first_initiale();
  for (const [key, value] of Object.entries(restored)) assert.equal(h.storage.get(key), value);
  assert.equal(h.storage.get('jackett_url'), 'https://lampa.test/jacred');
  assert.equal(h.storage.get('jackett_key'), '');
  const before = h.writes.length;
  h.hooks.first_initiale();
  assert.equal(h.writes.length, before);
});

function loader(entries = []) {
  const h = harness(false, {plugins: entries});
  const requests = [], loaded = [];
  function dispatch(items, complete, error, success) {
    for (const url of items) {
      requests.push(url);
      if (url.includes('fail')) error?.(url);
      else success?.(url);
    }
    if (complete) complete();
  }
  h.Lampa.Utils = {putScriptAsync: dispatch, putScript: dispatch};
  h.Lampa.Plugins = {
    get: () => entries.slice(), save() {}, loaded: () => loaded,
    add(entry) { entries.push(entry); this.push(entry); },
    push(entry) {
      if (entry.status != 1 || loaded.includes(entry.url)) return;
      loaded.push(entry.url);
      const params = 'email=private&logged=true&reset=0.25&origin=local';
      h.Lampa.Utils.putScriptAsync([entry.url + (entry.url.includes('?') ? '&' : '?') + params]);
    }
  };
  h.hooks.appload();
  return {...h, requests, entries};
}

test('Lampac adds and then inserts the same built-ins, but only the account-aware scripts execute', () => {
  const h = loader();
  h.hooks.appready();
  const urls = ['tracks', 'timecode', 'homelab-sync', 'online', 'tmdbproxy', 'cubproxy', 'dorama']
    .map(name => 'https://lampa.test/' + name + '.js');
  for (const url of urls) h.Lampa.Plugins.add({url, status: 1});
  let done = 0;
  h.Lampa.Utils.putScript(urls, () => done++);
  h.hooks.appready();
  assert.equal(done, 1);
  assert.equal(h.entries.length, 14);
  assert.equal(h.requests.length, 14);
  assert.ok(h.requests.every(url => url.includes('logged=true')));
  const stats = h.hooks.diagnostics();
  assert.equal(stats.filter(item => item.repeats === 1).length, 7);
  assert.ok(stats.every(item => item.result === 'loaded' && item.durationMs >= 0));
  assert.doesNotMatch(JSON.stringify(stats), /https|lampa.test|private|email|origin|logged/);
});

test('pinned and disabled plugins survive a registry restore without installing an unversioned copy', () => {
  const h = loader([
    {url: '/plugins/homelab/chapters.js?v=3', status: 0},
    {url: '/plugins/homelab/trackpad.js', status: 0},
    {url: 'https://lampa.test/plugins/homelab/intro-skip.js?v=4', status: 1}
  ]);
  h.hooks.appready();
  assert.equal(h.entries.length, 7);
  h.hooks.appready();
  assert.equal(h.entries.filter(entry => entry.url.includes('trackpad')).length, 1);
  assert.ok(h.requests.every(url => !url.includes('trackpad')));
  h.Lampa.Utils.putScriptAsync(['/plugins/homelab/chapters.js?v=3&logged=false&reset=1&origin=local']);
  assert.ok(h.requests.every(url => !url.includes('chapters')));
  assert.equal(h.requests.filter(url => url.includes('intro-skip.js?v=4')).length, 1);
  assert.equal(h.hooks.diagnostics().find(item => item.id === 'chapters').result, 'disabled');
});

test('CUB collections are added once and a device keeps its own copy or its choice to disable them', () => {
  const count = h => h.entries.filter(entry => entry.url.includes('plugin/collections')).length;
  const fresh = loader();
  fresh.hooks.appload();
  assert.equal(count(fresh), 0, 'nothing is stored before the app is ready');
  fresh.hooks.appready();
  fresh.hooks.appready();
  assert.equal(count(fresh), 1);
  assert.equal(fresh.requests.filter(url => url.startsWith('https://cub.best/plugin/collections?')).length, 1);
  for (const saved of [{url: 'http://cub.red/plugin/collections', status: 1}, {url: 'https://cub.best/plugin/collections', status: 0}]) {
    const h = loader([saved]);
    h.hooks.appready();
    assert.equal(count(h), 1);
    assert.ok(h.requests.every(url => !url.startsWith('https://cub.best/')));
  }
});

test('loader normalizes URL variants but keeps versions, auth scopes, and third-party scripts independent', () => {
  const h = loader();
  const scripts = [
    '/tracks.js?v=1&token=A&reset=1', 'https://lampa.test:443/tracks.js?token=A&v=1&reset=2#link',
    '/tracks.js?v=1&token=B', '/tracks.js?v=2&token=A',
    '/tracks/js/first-private', '/tracks/js/second-private', '/tracks/js/first-private',
    '/tracks.js?email=a&logged=true', '/tracks.js?email=b&logged=true',
    'https://other.example/tracks.js', 'https://other.example/tracks.js',
    '/timecode.js?v=secret-value&token=fail'
  ];
  let errors = 0, successes = 0, done = 0;
  h.Lampa.Utils.putScriptAsync(scripts, () => done++, () => errors++, () => successes++);
  assert.equal(h.requests.length, 10);
  assert.equal(done, 1);
  assert.equal(errors, 1);
  assert.equal(successes, 9);
  const stats = h.hooks.diagnostics();
  assert.equal(stats.length, 8);
  assert.equal(stats.filter(item => item.version === '1').length, 2);
  assert.equal(stats.find(item => item.id === 'timecode').result, 'error');
  assert.doesNotMatch(JSON.stringify(stats), /https|private|secret|email|token|fail/);
  h.Lampa.Utils.putScriptAsync([scripts.at(-1)], null, () => errors++);
  assert.equal(errors, 2, 'failure does not suppress an explicit retry');
});

test('in-flight loads keep one request per account and preserve completion of a mixed batch', () => {
  const h = harness(false), calls = [];
  h.Lampa.Utils = {putScriptAsync(items, complete, error, success) {
    calls.push({items, complete, error, success});
  }};
  h.hooks.appload();
  const script = '/privateinit.js?account_email=private&uid=A';
  h.Lampa.Utils.putScriptAsync([script]);
  let completed = 0;
  h.Lampa.Utils.putScriptAsync([script, '/other.js', script + '2'], () => completed++);
  assert.deepEqual(calls[1].items, ['/other.js', script + '2']);
  assert.equal(completed, 0);
  calls[1].complete();
  calls[0].success(script);
  assert.equal(completed, 1);
  assert.equal(h.hooks.diagnostics()[0].result, 'loaded');
  assert.equal(h.hooks.diagnostics()[0].repeats, 1);
  assert.doesNotMatch(JSON.stringify(h.hooks.diagnostics()), /account_email|uid=|private&/);
});

const online = fs.readFileSync(path.join(__dirname, '../mods/HomelabSync/online.js'), 'utf8');
function loadPicker(h, assets) {
  Object.assign(h.context.window, {Lampa: h.Lampa, homelabSyncConfig: {url: 'https://lampa.test', assets}});
  vm.runInNewContext(online, h.context);
  assert.equal(h.context.window.homelabSourcesLoading, false);
}

test('online auto-loader respects disabled picker entries across asset version changes', () => {
  const h = loader([
    {url: '/plugins/homelab/common-sources.js', status: 0},
    {url: 'https://lampa.test/plugins/homelab/playlist-thumbnails.js?v=3', status: 0}
  ]);
  loadPicker(h, {sources: 'abc', thumbnails: 'def'});
  loadPicker(h);
  assert.deepEqual(h.requests, []);
  assert.ok(h.hooks.diagnostics().every(item => item.result === 'disabled'));
});

test('online leaves pinned picker scripts to the registry and keeps credentials separate', () => {
  const h = loader([
    {url: '/plugins/homelab/common-sources.js?v=1', status: 1},
    {url: '/plugins/homelab/playlist-thumbnails.js?token=other&v=1', status: 0}
  ]);
  h.Lampa.Plugins.push(h.entries[0]);
  loadPicker(h, {sources: 'abc', thumbnails: 'def'});
  assert.equal(h.requests.length, 2);
  assert.match(h.requests[0], /common-sources\.js\?v=1&email=/);
  assert.match(h.requests[1], /playlist-thumbnails\.js\?v=def$/);
});

test('a concurrent native load can still execute the registered picker version', () => {
  const h = loader([{url: '/plugins/homelab/common-sources.js?v=1', status: 1}]);
  h.context.window.homelabSourcesLoading = true;
  h.Lampa.Utils.putScriptAsync([h.entries[0].url]);
  assert.deepEqual(h.requests, [h.entries[0].url]);
});

test('first-run defaults and restoration do not become manual profile edits', async () => {
  const h = harness(false, {video_quality_default: '720'});
  const edits = [];
  h.Lampa.Storage.listener.follow('change', event => {
    if (event.name === 'video_quality_default' && !h.hooks.initializing()) edits.push(event.value);
  });
  h.hooks.appready();
  h.set('lampac_initiale', 'true');
  h.set('video_quality_default', '2160');
  h.hooks.first_initiale();
  assert.equal(h.storage.get('video_quality_default'), '720');
  h.set('video_quality_default', '1080');
  assert.deepEqual(edits, ['1080']);
  h.hooks.appready();
  assert.equal(h.hooks.initializing(), false);
  const interrupted = harness(false);
  interrupted.hooks.appready();
  await Promise.resolve();
  assert.equal(interrupted.hooks.initializing(), false, 'a missing first_initiale must not disable later edits');
});

test('operation snapshots are local counts, independent of timer reuse, errors and late replies', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const h = harness(false), {context, hooks} = h;
  Object.assign(context, {setTimeout, clearTimeout});
  const pending = [], operations = hooks.monitor('common-sources');
  context.window.fetch = () => new Promise((resolve, reject) => pending.push({resolve, reject}));
  const read = () => ({...hooks.activeOperations()[0]});
  const empty = {id: 'common-sources', timers: 0, requests: 0};
  assert.equal(hooks.monitor('https://private.example/?token=hidden'), undefined);
  assert.equal(hooks.activeOperations().length, 1);
  const old = operations.setTimeout(() => assert.fail('cancelled callback'), 50);
  operations.clearTimeout(old);
  operations.clearTimeout(old);
  let ran = false;
  operations.setTimeout(() => { ran = true; assert.equal(read().timers, 0); }, 50);
  const abort = new AbortController();
  const first = operations.fetch('private', {signal: abort.signal});
  const second = operations.fetch('private');
  assert.deepEqual(read(), {...empty, timers: 1, requests: 2});
  hooks.activeOperations()[0].requests = 99;
  abort.abort();
  t.mock.timers.tick(50);
  assert.equal(ran, true);
  assert.deepEqual(read(), {...empty, requests: 1});
  pending[0].resolve('late');
  assert.equal(await first, 'late');
  assert.equal(read().requests, 1);
  pending[1].reject(new Error('offline'));
  await assert.rejects(second, /offline/);
  assert.deepEqual(read(), empty);
  assert.equal(context.setTimeout, setTimeout);
  assert.equal(context.clearTimeout, clearTimeout);
  assert.doesNotMatch(JSON.stringify(hooks.activeOperations()), /private|token/);
});

function imageHarness() {
  const h = harness(true), capture = new Set(), fallback = './img/img_broken.svg';
  const baseURI = 'https://lampa.test/web/';
  h.context.document = {baseURI, addEventListener(type, fn, capturing) {
    if (type === 'error' && capturing) capture.add(fn);
  }};
  // Lampa's native helper also runs on detached player footer images.
  h.Lampa.Utils = {imgLoad(element, src, loaded, failed) {
    const img = element[0] || element;
    img.onload = () => loaded?.(img);
    img.onerror = () => { img.src = fallback; failed?.(img); };
    img.src = src;
    return 'native';
  }};
  h.hooks.appload();
  const load = h.Lampa.Utils.imgLoad;
  h.hooks.appready();
  assert.equal(h.Lampa.Utils.imgLoad, load);
  function image(connected) {
    const requests = [];
    return {
      tagName: 'IMG', requests, connected,
      get src() { return new URL(requests.at(-1), baseURI).href; },
      set src(value) { requests.push(value); },
      fail() {
        const event = {target: this};
        if (this.connected) for (const listener of capture) listener(event);
        this.onerror?.(event);
      },
    };
  }
  return {image, load, fallback};
}

test('detached Lampa poster tries the fallback once and keeps normal load and error callbacks', () => {
  const {image, load, fallback} = imageHarness();
  const img = image(false), errors = [], loaded = [];
  assert.equal(load({0: img}, '/poster.jpg', el => loaded.push(el), el => errors.push(el)), 'native');
  img.fail();
  assert.deepEqual(img.requests, ['/poster.jpg', fallback]);
  img.fail();
  assert.deepEqual(img.requests, ['/poster.jpg', fallback]);
  assert.deepEqual(errors, [img]);
  load(img, '/replacement.jpg', el => loaded.push(el));
  img.onload();
  assert.deepEqual(loaded, [img]);
});

test('missing poster starting with the fallback never requests itself, even after player close', () => {
  const {image, load, fallback} = imageHarness();
  const img = image(false);
  load(img, fallback);
  img.fail();
  assert.deepEqual(img.requests, [fallback]);
});

test('a direct card handler can still handle a new URL after its local fallback failed', () => {
  const {image, fallback} = imageHarness();
  const img = image(true);
  img.onerror = function (event) { assert.equal(event.target, this); this.src = fallback; };
  img.src = 'https://other.test/web/img/img_broken.svg';
  img.fail();
  img.fail();
  img.src = '/next.jpg';
  img.fail();
  img.fail();
  assert.deepEqual(img.requests, ['https://other.test/web/img/img_broken.svg', fallback, '/next.jpg', fallback]);
});

test('a card removed while its fallback is loading cannot restart it after removal', () => {
  const {image, fallback} = imageHarness();
  const img = image(true);
  img.onerror = () => { img.src = fallback; };
  img.src = '/poster.jpg';
  img.fail();
  img.connected = false;
  img.fail();
  assert.deepEqual(img.requests, ['/poster.jpg', fallback]);
});
