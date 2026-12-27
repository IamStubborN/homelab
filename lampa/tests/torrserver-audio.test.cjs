const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const plugin = fs.readFileSync(path.join(__dirname, '../plugins/torrserver-audio.js'), 'utf8');
const track = (Type, Index, Title, Language = 'ru') => ({ Type, Index, Title, Language, Channels: 2 });
const firstEpisode = [
  track('audio', 0, 'Dream Cast'), track('audio', 1, 'Amediateka (Studio Band)'),
  track('audio', 2, 'Japanese', 'ja'), track('subtitle', 0, 'надписи'),
  track('subtitle', 1, 'English', 'en'), track('subtitle', 2, 'Russian'),
];
const reorderedEpisode = [
  track('audio', 0, 'Japanese', 'ja'), track('audio', 1, 'Dream Cast'),
  track('audio', 2, 'Amediateka (Studio Band)'), track('subtitle', 0, 'Russian'),
  track('subtitle', 1, 'English', 'en'), track('subtitle', 2, 'надписи'),
];

function subscription() {
  const listeners = new Map();
  return {
    follow(names, fn) {
      for (const name of names.split(',')) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(fn);
      }
    },
    remove(name, fn) { listeners.get(name)?.delete(fn); },
    send(name, event = {}) { for (const fn of [...(listeners.get(name) || [])]) fn(event); },
  };
}

function createVideo() {
  const events = subscription();
  return {
    currentTime: 0, paused: false, volume: 0.4, muted: false, playbackRate: 1,
    duration: 1400, readyState: 1,
    addEventListener: events.follow, removeEventListener: events.remove,
    fire: events.send,
    pause() { this.paused = true; },
    play() {
      this.paused = false;
      this.fire('play');
      if (!this.paused && this.readyState >= 3) this.fire('playing');
    },
  };
}

class FakeAss {
  constructor(options) {
    this.options = options; this.destroyed = false; this.events = [];
    this.ready = Promise.resolve();
    this.added = [];
    this.renderer = { processData: data => { this.events.push(...data.split('\n')); }, addFonts: urls => { this.added.push(...urls); } };
    this.renders = [];
    FakeAss.instances.push(this);
  }
  manualRender(frame) { this.renders.push(frame); }
  destroy() { this.destroyed = true; }
}
FakeAss.instances = [];

// The few jQuery calls the plugin makes on Lampa's player panel.
function fakeElement(html = '') {
  const classes = new Set((/class="([^"]*)"/.exec(html)?.[1] || '').split(/\s+/).filter(Boolean));
  const handlers = {};
  const element = {
    length: 1, content: '', next: [],
    on(name, fn) { (handlers[name] ||= []).push(fn); return element; },
    trigger(name) { for (const fn of handlers[name] || []) fn.call(element); return element; },
    toggleClass(name, on) { if (on) classes.add(name); else classes.delete(name); return element; },
    hasClass: name => classes.has(name),
    html(value) { element.content = value; return element; },
    text(value) { element.textContent = value; return element; },
    after(other) { element.next.push(other); return element; },
  };
  return element;
}

function harness(t, storage = new Map(), { operations = false, android = false, external = [], rendition = [], mse = [], ass = null, raw = {}, embedded = null, events = null, attachments = {}, library = null, platform = null, playlist = null, connection = null, warm = [], online = {} } = {}) {
  const notices = [];
  const playlistUrls = [];
  const runas = [];
  let work = false;
  let nativeShowing = null;
  let video = createVideo();
  let audioMenu = [];
  let subtitles = [];
  let selectedSubtitle = -1;
  let waiting = false;
  const pending = [];
  const requests = [];
  const logs = [];
  const timers = new Map();
  const loads = [];
  const playingStates = [];
  const hlsInstances = [];
  class TestLoader {
    constructor(config) { this.config = config; TestLoader.instances.push(this); }
    load(context, config, callbacks) { this.context = context; this.callbacks = callbacks; }
    abort() {}
    destroy() {}
  }
  TestLoader.instances = [];
  class TestHls {
    static DefaultConfig = { loader: TestLoader };
    static Events = {
      ERROR: 'error', MANIFEST_LOADING: 'manifestLoading',
      FRAG_LOADING: 'fragLoading', FRAG_BUFFERED: 'fragBuffered',
    };
    static ErrorTypes = { NETWORK_ERROR: 'networkError' };
    constructor(config) { this.config = config; this.listeners = new Map(); this.sources = []; this.stops = 0; }
    on(event, callback, context) {
      if (!this.listeners.has(event)) this.listeners.set(event, []);
      this.listeners.get(event).push({ callback, context });
    }
    trigger(event, data = {}) {
      for (const { callback, context } of this.listeners.get(event) || []) callback.call(context || this, event, data);
    }
    loadSource(url) { this.sources.push(url); }
    startLoad(position) { this.startPosition = position; }
    stopLoad() { this.stops++; }
    destroy() {}
  }
  let timerId = 0;
  const player = subscription(), playerVideo = subscription(), panel = subscription(), settings = subscription(), keypad = subscription();
  const subsButton = fakeElement('<div class="player-panel__subs button selector hide"></div>');
  let controller = 'player';
  const Lampa = {
    Storage: {
      get: (key, fallback) => storage.has(key) ? JSON.parse(storage.get(key)) : fallback,
      set: (key, value) => storage.set(key, JSON.stringify(value)),
      remove: key => storage.delete(key),
      field: key => storage.has(key) ? JSON.parse(storage.get(key)) : undefined,
      listener: settings,
    },
    Select: {listener: subscription(), hide() { this.listener.send('hide', {active: this.current}); }},
    Controller: { toggle() {}, enabled: () => ({ name: controller }) }, Keypad: { listener: keypad }, Platform: { is: name => android && name === 'android' || name === platform },
    Player: { playdata: () => work, listener: player, runas: need => { runas.push(need); },
      // Lampa 3.4.6 Subtitles.custom: its own items, switched through `mode`, sent as 'subs'.
      subtitles(list) {
        subtitles = list.map((sub, index) => {
          const item = {...sub, index};
          Object.defineProperty(item, 'mode', {get: () => nativeShowing === item.url ? 'showing' : 'disabled', set(value) { if (value === 'showing') nativeShowing = item.url; else if (nativeShowing === item.url) nativeShowing = null; }});
          return item;
        });
        playerVideo.send('subs', {subs: subtitles});
      } },
    PlayerVideo: {
      listener: playerVideo, video: () => video,
      // Replacing the video (savemeta) keeps the panel's subtitle list; only
      // closing the player (PlayerPanel.destroy) drops it.
      destroy(savemeta) { if (!savemeta) { selectedSubtitle = -1; subtitles = []; } playerVideo.send('destroy', { savemeta }); },
      url(url) {
        loads.push(url); video = createVideo(); video.readyState = 0; video.paused = true;
        // Match native PlayerVideo: url/waiting set the loader; only playing
        // clears it, and playpause refuses user input while it is set.
        waiting = true;
        video.addEventListener('playing', () => {
          waiting = false;
          playingStates.push({ muted: video.muted, currentTime: video.currentTime });
        });
      },
      pause: () => video.pause(), play: () => { video.play(); playerVideo.send('play'); },
      playpause() { if (!waiting) video.paused ? video.play() : video.pause(); },
      subsview() {},
      // Lampa 3.5.3 saves hls.currentLevel, the playing rendition, for the next episode.
      saveParams: () => ({track: 1, level: hlsInstances.at(-1).currentLevel}),
    },
    Noty: { show: message => notices.push(message) },
    PlayerPlaylist: { url: value => { playlistUrls.push(value); }, get: () => playlist || [] },
    PlayerPanel: {
      listener: panel, setTracks: value => { audioMenu = value; }, setSubs: value => { subtitles = value; },
      render: () => ({ find: selector => selector === '.player-panel__subs' ? subsButton : { length: 0 } }),
    },
  };
  const browserStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  };
  // Date.now() the plugin sees; tests move it with clock().
  let clockOffset = 0;
  class TestDate extends Date { static now() { return Date.now() + clockOffset; } }
  const context = {
    Date: TestDate,
    Lampa, URL, AbortController, console, localStorage: browserStorage, TextDecoder, TextEncoder, Worker: class {},
    setTimeout(fn, delay) { timers.set(++timerId, {fn, delay}); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    window: {
      Hls: TestHls, HomelabJassub: FakeAss, jQuery: fakeElement,
      MediaSource: { isTypeSupported: type => mse.some(codec => type === `audio/mp4; codecs="${codec}"`) },
      location: { origin: 'https://lampa.test', href: 'https://lampa.test/' },
      localStorage: browserStorage,
      navigator: connection ? { connection } : {},
      fetch(url, options) {
        if (new URL(url).pathname === '/homelab-media/log') {
          logs.push({...JSON.parse(options.body), options});
          return Promise.resolve({ok: true, status: 204});
        }
        requests.push({url, options});
        if (/\/warm$/.test(new URL(url).pathname)) {
          const status = warm.length ? warm.shift() : 202;
          if (status === 'network') return Promise.reject(new TypeError('Failed to fetch'));
          return Promise.resolve({ok: status >= 200 && status < 300, status});
        }
        if (/\/(?:heartbeat|remove)(?:\?|$)/.test(url)) return Promise.resolve({ok: true});
        if (/^\/homelab-media\/[^/]+\/\d+\/tracks$/.test(new URL(url).pathname)) {
          return Promise.resolve({ok: true, json: async () => ({tracks: external, ...(ass || {})})});
        }
        if (/^\/homelab-media\/[^/]+\/\d+\/embedded$/.test(new URL(url).pathname)) {
          if (typeof embedded === 'function') return Promise.resolve(embedded());
          return Promise.resolve(embedded ? {ok: true, json: async () => embedded} : {ok: false, status: 404});
        }
        if (/^\/homelab-media\/[^/]+\/\d+\/sub\/\d+$/.test(new URL(url).pathname)) {
          const payload = events(new URL(url));
          return Promise.resolve(payload ? {ok: true, json: async () => payload} : {ok: false, status: 502});
        }
        if (new URL(url).pathname === '/homelab-media/online/subtitle') {
          const bytes = online[new URL(url).searchParams.get('url')];
          return Promise.resolve({ok: Boolean(bytes), status: bytes ? 200 : 404, arrayBuffer: async () => bytes.buffer});
        }
        if (new URL(url).pathname === '/homelab-media/fonts/index.json') {
          return Promise.resolve(library ? {ok: true, json: async () => library} : {ok: false, status: 404});
        }
        const fontMatch = /^\/homelab-media\/[^/]+\/\d+\/attachment\/(\d+)$/.exec(new URL(url).pathname);
        if (fontMatch) {
          const bytes = attachments[fontMatch[1]] || new Uint8Array([Number(fontMatch[1])]);
          return Promise.resolve({ok: true, arrayBuffer: async () => bytes.buffer});
        }
        const rawMatch = /^\/homelab-media\/[^/]+\/(\d+)\/raw$/.exec(new URL(url).pathname);
        if (rawMatch) {
          const bytes = raw[rawMatch[1]];
          return Promise.resolve({ok: Boolean(bytes), status: bytes ? 200 : 502, arrayBuffer: async () => bytes.buffer});
        }
        if (/^\/homelab-media\/.+\/audio\.m3u8$/.test(new URL(url).pathname)) {
          const status = rendition.length ? rendition.shift() : 200;
          return Promise.resolve({ok: status === 200, status});
        }
        return new Promise((resolve, reject) => {
          const signal = options?.signal;
          const request = {
            url, options,
            resolve(response) {
              signal?.removeEventListener('abort', abort);
              resolve(response);
            },
          };
          function abort() {
            const index = pending.indexOf(request);
            if (index !== -1) pending.splice(index, 1);
            const error = new Error('The operation was aborted');
            error.name = 'AbortError';
            reject(error);
          }
          pending.push(request);
          if (signal?.aborted) abort();
          else signal?.addEventListener('abort', abort, { once: true });
        });
      },
    },
  };
  const focus = [];
  Lampa.Controller.collectionSet = () => {};
  Lampa.Controller.collectionFocus = node => { focus.push(node); node.trigger('hover:focus'); };
  Lampa.Template = {get() {
    const node = fakeElement(), parts = {};
    node[0] = node;
    node.find = selector => parts[selector] ||= fakeElement();
    node.remove = () => { node.removed = true; };
    return node;
  }};
  if (operations) vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../config/lampainit-invc.js'), 'utf8'), context);
  vm.runInNewContext(plugin, context, { filename: 'torrserver-audio.js' });

  function destroy() {
    // Lampa destroys PlayerVideo while old playdata still exists, then emits Player.destroy.
    Lampa.PlayerVideo.destroy();
    work = false;
    player.send('destroy');
  }
  t.after(async () => {
    for (const hls of hlsInstances) hls.destroy();
    destroy();
    await new Promise(setImmediate);
    // Closing playback preserves only bounded ownership lookups: a late
    // redirect can identify an already-created task that still needs removal.
    const discoveries = pending.filter(item => new URL(item.url).pathname === '/gst/start.m3u8');
    assert.equal(timers.size, discoveries.length, 'only pending ownership deadlines may survive close');
    assert.ok([...timers.values()].every(timer => timer.delay === 90000), 'all surviving lookups are bounded to 90 seconds');
    const before = requests.length;
    for (const [id, timer] of [...timers]) {
      timers.delete(id);
      timer.fn();
    }
    await new Promise(setImmediate);
    assert.ok(discoveries.every(item => item.options.signal.aborted), 'expired lookups must abort their requests');
    assert.equal(requests.length, before, 'closed playback must not create new tasks or heartbeats');
    assert.equal(pending.length, 0, 'no pending requests after ownership deadlines');
    assert.equal(timers.size, 0, 'no pending plugin timers after ownership deadlines');
  });

  return {
    loads, storage, requests, logs, destroy, playingStates, notices, context, video: () => video,
    openMenu(subs = false) {
      controller = 'select';
      const rows = [], selected = [];
      const active = Lampa.Select.current = {items: subs ? subtitles : audioMenu, onSelect: item => selected.push(item)};
      Lampa.Select.listener.send('preshow', {active});
      active.onFullDraw({append: row => rows.push(row), render: () => rows, update() {}});
      const visible = () => rows.filter(row => !row.removed);
      return {visible, focus, selected, title: row => row.find('.selectbox-item__title').textContent};
    },
    settle: async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); },
    // The plugin builds its menu array in its own realm.
    audioMenu: () => Array.from(audioMenu),
    loaderInstances: TestLoader.instances,
    createHls() {
      const hls = new context.window.Hls({});
      hls.media = video;
      hlsInstances.push(hls);
      return hls;
    },
    explicitPause() { video.pause(); playerVideo.send('pause'); },
    timeupdate(time) { video.currentTime = time; playerVideo.send('timeupdate', {duration: video.duration, current: time}); },
    fireTimer(delay) {
      const timer = [...timers].find(([, value]) => value.delay === delay);
      assert.ok(timer, `timer ${delay} is scheduled`);
      timers.delete(timer[0]);
      timer[1].fn();
    },
    async task(id, request) {
      request = request || pending.find(item => new URL(item.url).pathname === '/gst/start.m3u8');
      assert.ok(request, 'task ownership discovery request exists');
      pending.splice(pending.indexOf(request), 1);
      request.resolve({ok: true, url: `https://lampa.test/gst/${id}/master.m3u8`});
      await new Promise(setImmediate);
    },
    playlistUrls,
    runas,
    clock(ms) { clockOffset += ms; },
    // Lampa's PlayerVideo `play` event: playback has really started.
    firstFrame() { playerVideo.send('play'); },
    // Lampa between create/start and ready (a preroll, for example).
    begin(file = 1, hash = 'same-torrent') {
      work = { torrent_hash: hash, url: `https://lampa.test/torrserver/gst/${hash}/master.m3u8?index=${file}&audio=0` };
      player.send('create', {data: work});
      player.send('start', work);
    },
    external() { player.send('external', work); },
    nativeShowing: () => nativeShowing,
    // Lampa's quality switch: PlayerVideo.destroy(true), then a new element.
    replaceVideoElement() { video = createVideo(); },
    // A play Lampa hands to an external player: create, then external, no start.
    playExternal(fields = {}) {
      destroy();
      work = { url: 'https://lampa.test/proxy/abc/video.m3u8', ...fields };
      player.send('create', {data: work});
      player.send('external', work);
      return work;
    },
    // An online source's play, as Lampac's online screen starts it.
    playOnline(fields = {}, ready = true) {
      destroy();
      work = { url: 'https://lampa.test/proxy/abc/video.m3u8', title: 'Серия 1', ...fields };
      video = createVideo();
      player.send('create', {data: work});
      player.send('start', work);
      if (ready) player.send('ready', work);
      return work;
    },
    // The production order: Lampa sends create (the plugin rewrites the URL), start, ready.
    play(file = 1, hash = 'same-torrent', fields = {}) { this.start(file, hash, true, fields); },
    // Lampa plays a playlist item again with the object of its last play.
    replay(item) {
      destroy();
      work = item;
      video = createVideo();
      player.send('create', {data: work});
      player.send('start', work);
      player.send('ready', work);
    },
    start(file = 1, hash = 'same-torrent', prepare = false, fields = {}) {
      destroy();
      work = { ...fields, torrent_hash: hash, url: `https://lampa.test/torrserver/gst/${hash}/master.m3u8?index=${file}&audio=0` };
      video = createVideo();
      if (prepare) player.send('create', {data: work});
      player.send('start', work);
      player.send('ready', work);
    },
    startWithSubtitles(tracks, file = 1, hash = 'same-torrent') {
      // Lampa may report subtitles before the player is ready.
      destroy();
      work = { torrent_hash: hash, url: `https://lampa.test/torrserver/gst/${hash}/master.m3u8?index=${file}&audio=0` };
      video = createVideo();
      player.send('create', {data: work});
      player.send('start', work);
      this.emitSubtitles(tracks);
      player.send('ready', work);
    },
    work: () => work,
    setPlaydata(value) { work = value; },
    pending,
    async probe(tracks, lampac = false) {
      const request = pending.find(item => /\/probe$/.test(new URL(item.url).pathname));
      assert.ok(request, 'plugin must request source metadata');
      pending.splice(pending.indexOf(request), 1);
      request.resolve({ ok: true, json: async () => lampac ? {tracks: tracks.map(t => ({type:t.Type,index:t.Index || undefined,title:t.Title,language:t.Language,channels:t.Channels}))} : ({ Tracks: tracks }) });
      await new Promise(setImmediate);
    },
    emitSubtitles(tracks, native = false, languages = false) {
      selectedSubtitle = -1;
      subtitles = tracks.filter(item => item.Type === 'subtitle').map((item, index) => {
        const sub = { index, label: item.Title, selected: false };
        if (languages) sub.language = item.Language;
        const properties = native ? Object.create(Object.getPrototypeOf(sub)) : sub;
        if (native) Object.setPrototypeOf(sub, properties);
        Object.defineProperty(properties, 'mode', {
          get: () => selectedSubtitle === index ? 'showing' : 'disabled',
          set(value) { if (value === 'showing') selectedSubtitle = index; else if (selectedSubtitle === index) selectedSubtitle = -1; },
        });
        return sub;
      });
      playerVideo.send('subs', { subs: subtitles });
    },
    chooseAudio(title) {
      // Native PlayerPanel decorates each mutable title before opening Select.
      audioMenu.forEach((item, index) => { item.title = `${index + 1} / ${item.language || ''} / ${item.label}`; });
      const item = audioMenu.find(value => value.label === title);
      assert.ok(item, `audio option ${title} exists`);
      // Lampa 3.4.6 PlayerPanel: unmark all, switch the chosen one on through
      // `enabled`, return focus, then call an item's own onSelect if it has one.
      assert.equal(item.ignore_translate, true, 'labels must not be replaced by Lampa translations');
      audioMenu.forEach(element => { element.enabled = false; element.selected = false; });
      item.enabled = true;
      item.selected = true;
      if (item.onSelect) item.onSelect(item);
    },
    chooseSubtitle(title) {
      // The subtitle menu also replaces title; label remains source metadata.
      subtitles.forEach((item, index) => { item.title = `${index + 1} / ${item.label}`; });
      const chosen = title === null ? null : subtitles.find(item => item.label === title);
      if (title !== null) assert.ok(chosen);
      subtitles.forEach(item => { item.mode = 'disabled'; item.selected = false; });
      if (chosen) { chosen.mode = 'showing'; chosen.selected = true; }
      panel.send('subsview', { status: Boolean(chosen) });
    },
    ready() {
      video.readyState = 3;
      video.fire('loadedmetadata');
      video.fire('canplay');
      for (const [id, timer] of [...timers]) {
        if (timer.delay !== 0) continue;
        timers.delete(id);
        timer.fn();
      }
    },
    waiting: () => waiting,
    userPlayPause: () => Lampa.PlayerVideo.playpause(),
    audioIndex: () => Number(new URL(work.url).searchParams.get('audio') || 0),
    subtitleTitle: () => subtitles.find(item => item.mode === 'showing')?.label ?? null,
    // The plugin's own «Выкл.» item leads the menu; tests look at the tracks.
    subtitleMenu: () => Array.from(subtitles, item => item.label).filter((label, index) => subtitles[index].index !== -1),
    subtitleList: () => Array.from(subtitles).filter(item => item.index !== -1),
    subtitleItems: () => subtitles,
    signsButton: () => subsButton.next[0],
    useController(name) { controller = name; },
    press(code, modifiers = {}) { keypad.send('keydown', { code, enabled: true, event: { ...modifiers } }); },
    currentVideo: () => video,
    replaceVideo() { video = createVideo(); },
    rewind() { playerVideo.send('rewind'); },
    // Lampa writes the clock into the timeline of the work before any plugin sees the event.
    nativeProgress() {
      Object.assign(work.timeline, {time: video.currentTime, duration: video.duration, percent: Math.round(video.currentTime / video.duration * 100)});
      playerVideo.send('timeupdate', {duration: video.duration, current: video.currentTime});
      video.fire('timeupdate');
      return [work.timeline.time, work.timeline.duration, work.timeline.percent];
    },
    restoring: value => Lampa.HomelabGstAudio.restoring(value || work),
    // Lampa's own menu for hls.js tracks: it writes the titles, then opens Select.
    nativeTracks(tracks, titles) {
      playerVideo.send('tracks', {tracks});
      tracks.forEach((track, index) => { track.title = titles[index]; });
      Lampa.Select.listener.send('preshow', {active: {items: tracks}});
      return tracks.map(track => track.title);
    },
    timers,
  };
}

async function selectFirstEpisode(h, subtitle = 'Russian') {
  h.start();
  await h.probe(firstEpisode);
  h.emitSubtitles(firstEpisode);
  h.chooseAudio('Amediateka (Studio Band)');
  h.ready();
  h.emitSubtitles(firstEpisode);
  h.chooseSubtitle(subtitle);
}

test('HLS loader retries end at one terminal deadline and release the owned task', async t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  await h.task('501');
  const hls = h.createHls();
  const errors = [];
  hls.on('error', (name, error) => errors.push(error));
  hls.trigger('manifestLoading');
  hls.trigger('error', { type: 'networkError', details: 'manifestLoadTimeOut', fatal: false });
  h.fireTimer(180000);
  assert.equal(errors.at(-1).fatal, true);
  assert.equal(hls.stops, 1);
  assert.equal(h.requests.filter(r => new URL(r.url).pathname === '/gst/remove').length, 1);
  assert.ok(h.pending.every(r => r.options.signal.aborted), 'terminal errors cancel track probes');
});

test('HLS init segments do not count as recovery and playable fragments do', t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  const hls = h.createHls();
  hls.trigger('manifestLoading');
  hls.trigger('fragBuffered', { frag: { type: 'main', sn: 'initSegment' } });
  h.fireTimer(180000);
  assert.equal(hls.stops, 1, 'init segments leave the recovery deadline active');
});

test('HLS main fragment cancels the recovery deadline', t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  const hls = h.createHls();
  hls.trigger('manifestLoading');
  hls.trigger('fragBuffered', { frag: { type: 'main', sn: 1 } });
  assert.throws(() => h.fireTimer(180000), /timer 180000 is scheduled/);
  assert.equal(hls.stops, 0);
});

test('fatal HLS retries are bounded and preserve an explicit pause at zero', t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  h.explicitPause();
  const hls = h.createHls();
  const errors = [];
  hls.on('error', (name, error) => errors.push(error));
  const error = { type: 'networkError', details: 'manifestLoadError', fatal: true, response: { code: 503 } };
  hls.trigger('error', { ...error });
  assert.equal(errors.length, 0);
  h.fireTimer(2000);
  assert.equal(hls.sources.length, 1);
  hls.media.play();
  assert.equal(hls.media.paused, true, 'recovery must preserve the explicit pause at 0:00');
  for (const delay of [4000, 6000, 8000]) { hls.trigger('error', { ...error }); h.fireTimer(delay); }
  hls.trigger('error', { ...error });
  assert.equal(errors.length, 1, 'the fifth fatal manifest failure reaches the application: each reload starts a GST task');
  assert.equal(hls.sources.length, 4);
  assert.equal(hls.stops, 1);
});

test('invalid GST manifests report an error without the native raw-video fallback', t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  const hls = h.createHls();
  const errors = [];
  hls.on('error', (name, error) => errors.push(error));
  hls.trigger('error', { fatal: true, details: 'manifestParsingError', reason: 'no EXTM3U delimiter' });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].reason, 'Invalid GST HLS manifest (no EXTM3U delimiter)');
  assert.equal(hls.stops, 1);
  assert.equal(hls.sources.length, 0);
});

test('paused audio replacement clears the native loader and can resume through the player controls', async t => {
  const h = harness(t);
  h.start();
  await h.probe(firstEpisode);
  Object.assign(h.currentVideo(), { currentTime: 30, paused: true, muted: false });
  h.chooseAudio('Amediateka (Studio Band)');
  assert.equal(h.waiting(), true);
  h.ready();
  assert.equal(h.currentVideo().currentTime, 30);
  assert.equal(h.currentVideo().paused, true, 'a track change preserves the user pause');
  assert.equal(h.currentVideo().muted, false, 'restore the original mute setting');
  assert.equal(h.waiting(), false, 'a real playing event must clear the native loader before restoring pause');
  assert.ok(h.playingStates.length, 'the replacement must become playable');
  assert.ok(h.playingStates.every(state => state.muted && state.currentTime === 30), 'the paused handoff must stay silent at the saved position');
  h.userPlayPause();
  assert.equal(h.currentVideo().paused, false, 'native playpause must accept input after the track switch');
});

for (const paused of [true, false]) {
  test(`an audio switch restores a ${paused ? 'paused' : 'playing'} video after 61 seconds of manifest loading`, async t => {
    const h = harness(t);
    h.start();
    await h.probe(firstEpisode);
    Object.assign(h.video(), {currentTime: 37, paused, muted: !paused, volume: .27, playbackRate: 1.5});
    h.chooseAudio('Amediateka (Studio Band)');
    const hls = h.createHls();
    hls.trigger('manifestLoading');
    h.clock(61000);
    for (const {delay} of [...h.timers.values()]) if (delay === 60000) h.fireTimer(delay);
    h.ready();
    assert.equal(h.video().currentTime, 37);
    assert.equal(h.video().paused, paused);
    assert.equal(h.video().muted, !paused);
    assert.equal(h.video().volume, .27);
    assert.equal(h.video().playbackRate, 1.5);
    assert.equal(h.waiting(), false);
    assert.ok(h.playingStates.every(state => state.muted && state.currentTime === 37));
  });
}

test('a late audio switch cannot seek or play a video now owned by another work', async t => {
  const h = harness(t);
  h.start();
  await h.probe(firstEpisode);
  Object.assign(h.video(), {currentTime: 37, paused: true});
  h.chooseAudio('Amediateka (Studio Band)');
  h.setPlaydata({url: 'https://lampa.test/other'});
  h.video().muted = true;
  h.clock(61000);
  h.ready();
  assert.equal(h.playingStates.length, 0);
  assert.equal(h.video().currentTime, 0);
  assert.equal(h.video().muted, true, 'the new owner controls mute');
});

for (const outcome of ['reserve', 'fatal', 'native', 'nonfatal']) {
  test(`late track probe respects a ${outcome} event before automatic selection`, async t => {
    const h = harness(t);
    h.start(1, 'same-torrent', true, {homelab_track_preferences: {audio: {title: 'japanese', language: 'ja', external: false}}});
    const player = h.context.Lampa.PlayerVideo;
    if (outcome === 'reserve') {
      player.destroy(true);
      h.replaceVideoElement();
      h.video().currentTime = 12;
    }
    const before = h.video();
    if (outcome === 'native') before.fire('error');
    else player.listener.send('error', {fatal: outcome !== 'nonfatal'});
    await h.probe(firstEpisode);
    if (outcome === 'nonfatal') {
      assert.equal(h.loads.length, 1);
      assert.equal(h.audioIndex(), 2);
    } else {
      assert.equal(h.loads.length, 0);
      assert.equal(h.video(), before);
      assert.equal(h.video().paused, false);
      if (outcome === 'reserve') assert.equal(h.video().currentTime, 12);
    }
  });
}

for (const fatal of [true, false]) {
  test(`a player error with fatal=${fatal} before metadata respects the audio switch lifecycle`, async t => {
    const h = harness(t);
    h.start();
    await h.probe(firstEpisode);
    Object.assign(h.video(), {currentTime: 37, paused: true});
    h.chooseAudio('Amediateka (Studio Band)');
    h.context.Lampa.PlayerVideo.listener.send('error', {fatal});
    h.ready();
    assert.equal(h.playingStates.length, fatal ? 0 : 1);
    assert.equal(h.video().currentTime, fatal ? 0 : 37);
    assert.equal(h.video().paused, true);
    if (fatal) {
      assert.equal(h.audioIndex(), 0, 'rollback has started, the failed element did not play');
      h.ready();
      assert.equal(h.video().currentTime, 37);
    }
    assert.equal(h.video().muted, false);
  });
}

for (const outcome of ['close', 'media error', 'HLS deadline']) {
  test(`a late canplay after ${outcome} cannot complete an audio switch`, async t => {
    const h = harness(t);
    h.start();
    await h.probe(firstEpisode);
    Object.assign(h.video(), {currentTime: 37, paused: true});
    h.chooseAudio('Amediateka (Studio Band)');
    if (outcome === 'close') h.destroy();
    else if (outcome === 'media error') h.video().fire('error');
    else {
      const hls = h.createHls();
      hls.on('error', () => {});
      hls.trigger('manifestLoading');
      h.fireTimer(180000);
    }
    assert.equal(h.video().muted, false);
    h.ready();
    assert.equal(h.video().currentTime, 0);
    assert.equal(h.playingStates.length, 0);
  });
}

test('next episode restores audio by metadata after its index changes', async t => {
  const h = harness(t);
  await selectFirstEpisode(h);
  h.start(2);
  await h.probe(reorderedEpisode);
  h.ready();
  assert.equal(h.audioIndex(), 2, 'Studio Band moved from index 1 to index 2');
});

test('next episode restores subtitle by metadata after its index changes', async t => {
  const h = harness(t);
  await selectFirstEpisode(h);
  h.start(2);
  await h.probe(reorderedEpisode);
  h.emitSubtitles(reorderedEpisode);
  h.ready();
  assert.equal(h.subtitleTitle(), 'Russian');
});

test('Safari native TextTrack selection survives an episode change', async t => {
  const h = harness(t);
  h.start();
  await h.probe(firstEpisode);
  h.emitSubtitles(firstEpisode, true);
  h.chooseSubtitle('Russian');
  h.start(2);
  await h.probe(reorderedEpisode);
  h.emitSubtitles(reorderedEpisode, true);
  assert.equal(h.subtitleTitle(), 'Russian');
});

test('subtitle event before probe completion does not lose the stored selection', async t => {
  const h = harness(t);
  await selectFirstEpisode(h);
  h.start(2);
  h.emitSubtitles(reorderedEpisode);
  assert.equal(h.subtitleTitle(), 'Russian', 'native subtitle metadata is enough before probe finishes');
  await h.probe(reorderedEpisode);
  h.emitSubtitles(reorderedEpisode); // The automatic audio reload emits a fresh manifest.
  h.ready();
  assert.equal(h.subtitleTitle(), 'Russian');
});

test('explicit subtitle off survives the next episode', async t => {
  const h = harness(t);
  await selectFirstEpisode(h);
  h.chooseSubtitle(null);
  h.start(2);
  await h.probe(reorderedEpisode);
  h.emitSubtitles(reorderedEpisode);
  h.ready();
  assert.equal(h.subtitleTitle(), null);
});

test('absent metadata match never selects an unrelated track at the old index', async t => {
  const h = harness(t);
  await selectFirstEpisode(h);
  const absent = reorderedEpisode.filter(item => item.Title !== 'Amediateka (Studio Band)' && item.Title !== 'Russian');
  h.start(2);
  await h.probe(absent);
  h.emitSubtitles(absent);
  h.ready();
  assert.equal(h.audioIndex(), 0);
  assert.equal(h.subtitleTitle(), null);
});

test('preferences do not leak into another torrent with matching labels', async t => {
  const h = harness(t);
  await selectFirstEpisode(h);
  h.start(1, 'different-torrent');
  await h.probe(reorderedEpisode);
  h.emitSubtitles(reorderedEpisode);
  h.ready();
  assert.equal(h.audioIndex(), 0);
  assert.equal(h.subtitleTitle(), null);
});

test('same-torrent preferences survive a fresh browser plugin instance', async t => {
  const storage = new Map();
  const first = harness(t, storage);
  await selectFirstEpisode(first);
  const next = harness(t, storage);
  next.start(2);
  await next.probe(reorderedEpisode);
  next.emitSubtitles(reorderedEpisode);
  next.ready();
  assert.equal(next.audioIndex(), 2);
  assert.equal(next.subtitleTitle(), 'Russian');
});


test('explicitly choosing the already active audio is remembered without a reload', async t => {
  const h = harness(t);
  h.start();
  await h.probe(firstEpisode);
  h.chooseAudio('Dream Cast');
  assert.equal(h.loads.length, 0);
  h.start(2);
  await h.probe(reorderedEpisode);
  h.ready();
  assert.equal(h.audioIndex(), 1, 'Dream Cast moved from index 0 to index 1');
});


test('automatic preference restore starts an unloaded video instead of preserving its temporary pause', async t => {
  const h = harness(t);
  await selectFirstEpisode(h);
  h.start(2);
  Object.assign(h.currentVideo(), { readyState: 0, paused: true, currentTime: 0 });
  await h.probe(reorderedEpisode);
  h.emitSubtitles(reorderedEpisode);
  h.ready();
  assert.equal(h.audioIndex(), 2);
  assert.equal(h.currentVideo().paused, false);
});

for (const paused of [true, false]) {
  test(`rapid manual audio changes preserve original time and ${paused ? 'pause' : 'playing'} state`, async t => {
    const h = harness(t);
    h.start();
    await h.probe(firstEpisode);
    Object.assign(h.currentVideo(), { currentTime: 333.25, paused, volume: 0.3, muted: true, playbackRate: 1.5 });
    h.chooseAudio('Amediateka (Studio Band)');
    assert.equal(h.currentVideo().readyState, 0);
    h.chooseAudio('Japanese');
    h.ready();
    assert.equal(h.currentVideo().currentTime, 333.25);
    assert.equal(h.currentVideo().paused, paused);
    assert.equal(h.currentVideo().volume, 0.3);
    assert.equal(h.currentVideo().muted, true);
    assert.equal(h.currentVideo().playbackRate, 1.5);
  });
}

test('a temporarily absent preferred track is remembered when it returns in episode three', async t => {
  const h = harness(t);
  await selectFirstEpisode(h);
  const absent = reorderedEpisode.filter(item => item.Title !== 'Amediateka (Studio Band)' && item.Title !== 'Russian');
  h.start(2);
  await h.probe(absent);
  h.emitSubtitles(absent);
  h.ready();
  assert.equal(h.audioIndex(), 0);
  assert.equal(h.subtitleTitle(), null);
  h.start(3);
  await h.probe(reorderedEpisode);
  h.emitSubtitles(reorderedEpisode);
  h.ready();
  assert.equal(h.audioIndex(), 2);
  assert.equal(h.subtitleTitle(), 'Russian');
});


test('browser tabs use independent Lampac sessions for the same torrent', async t => {
  const storage = new Map();
  const first = harness(t, storage), second = harness(t, storage);
  first.start(1, 'same-torrent', true);
  second.start(1, 'same-torrent', true);
  const a = new URL(first.work().url), b = new URL(second.work().url);
  assert.equal(a.pathname, '/gst/start.m3u8');
  assert.notEqual(a.searchParams.get('uid'), b.searchParams.get('uid'));
  assert.equal(a.searchParams.get('link'), b.searchParams.get('link'));
  assert.equal(new URL(a.searchParams.get('link')).searchParams.get('index'), '1');
  assert.equal(first.work().torrent_hash, undefined, 'legacy task heartbeat disabled');
  assert.equal(first.work().hls_type, 'hlsjs', 'Safari retains subtitle master');
  assert.equal(new URL(first.pending[0].url).pathname, '/gst/probe');
  await first.probe(firstEpisode, true);
  first.chooseAudio('Dream Cast');
  assert.equal(first.audioIndex(), 0, 'Lampac omits zero-valued index in JSON');
  first.chooseAudio('Amediateka (Studio Band)');
  assert.equal(first.audioIndex(), 1);
  assert.notEqual(new URL(first.work().url).searchParams.get('uid'), a.searchParams.get('uid'), 'audio replacement cannot race old request');
  assert.equal(second.audioIndex(), 0);
  first.start(2, 'same-torrent', true);
  const next = new URL(first.work().url);
  assert.notEqual(next.searchParams.get('uid'), a.searchParams.get('uid'), 'late old episode cannot evict current task');
  assert.equal(new URL(next.searchParams.get('link')).searchParams.get('index'), '2');
  await first.probe(reorderedEpisode, true);
  assert.equal(first.audioIndex(), 2, 'preferences survive the backend change');
});

test('owned Lampac task receives heartbeat while paused and is removed on close', async t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  await h.probe(firstEpisode, true);
  await h.task('101');
  h.currentVideo().paused = true;
  h.fireTimer(20000);
  assert.equal(h.requests.filter(r => new URL(r.url).pathname === '/gst/101/heartbeat').length, 1);
  h.destroy();
  assert.equal(h.requests.filter(r => new URL(r.url).pathname === '/gst/remove' && new URL(r.url).searchParams.get('id') === '101').length, 1);
});

test('audio change removes only the previous owned task and follows its replacement', async t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  await h.probe(firstEpisode, true);
  await h.task('201');
  h.chooseAudio('Amediateka (Studio Band)');
  await h.task('202');
  assert.equal(h.requests.filter(r => new URL(r.url).searchParams.get('id') === '201').length, 1);
  assert.equal(h.requests.filter(r => new URL(r.url).searchParams.get('id') === '202').length, 0);
  h.fireTimer(20000);
  assert.equal(new URL(h.requests.at(-1).url).pathname, '/gst/202/heartbeat');
});

test('late task discovery removes its own stale ID without touching current playback', async t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  await h.probe(firstEpisode, true);
  const stale = h.pending.find(r => new URL(r.url).pathname === '/gst/start.m3u8');
  h.start(2, 'same-torrent', true);
  assert.equal(stale.options.signal.aborted, false, 'keep the bounded lookup alive to discover its stale task ID');
  await h.probe(reorderedEpisode, true);
  await h.task('302', h.pending.find(r => r !== stale && new URL(r.url).pathname === '/gst/start.m3u8'));
  await h.task('301', stale);
  assert.equal(stale.options.signal.aborted, false, 'the completed lookup does not need cancellation');
  assert.equal(h.requests.filter(r => new URL(r.url).searchParams.get('id') === '301').length, 1);
  assert.equal(h.requests.filter(r => new URL(r.url).searchParams.get('id') === '302').length, 0);
  h.fireTimer(20000);
  assert.equal(new URL(h.requests.at(-1).url).pathname, '/gst/302/heartbeat');
});

test('closing before the ownership redirect removes the late-created task without restarting playback', async t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  await h.probe(firstEpisode, true);
  const discovery = h.pending.find(r => new URL(r.url).pathname === '/gst/start.m3u8');
  h.destroy();
  assert.equal(discovery.options.signal.aborted, false, 'ownership lookup survives close until its bounded deadline');
  await h.task('401', discovery);
  assert.equal(h.requests.filter(r => new URL(r.url).pathname === '/gst/remove' && new URL(r.url).searchParams.get('id') === '401').length, 1);
  assert.equal(h.requests.filter(r => new URL(r.url).pathname === '/gst/start.m3u8').length, 1, 'closing must not issue a replacement start');
  assert.equal(h.requests.filter(r => /\/heartbeat$/.test(new URL(r.url).pathname)).length, 0);
});

test('ownership discovery has its own 90-second abort deadline', async t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  const discovery = h.pending.find(r => new URL(r.url).pathname === '/gst/start.m3u8');
  const probe = h.pending.find(r => new URL(r.url).pathname === '/gst/probe');
  h.fireTimer(90000);
  assert.equal(probe.options.signal.aborted, true);
  assert.equal(discovery.options.signal.aborted, false);
  h.fireTimer(90000);
  assert.equal(discovery.options.signal.aborted, true);
});

test('legacy shared TorrServer task is never claimed or removed', async t => {
  const h = harness(t);
  h.start();
  await h.probe(firstEpisode);
  h.chooseAudio('Amediateka (Studio Band)');
  h.destroy();
  assert.equal(h.requests.length, 1, 'legacy probe is the only request');
});


test('Android embedded player owns a separate HLS session and preserves reordered audio', async t => {
  const storage = new Map([['player_torrent', JSON.stringify('inner')], ['player', JSON.stringify('android')]]);
  const h = harness(t, storage, { android: true });
  const browser = harness(t);
  h.start(1, 'same-torrent', true);
  browser.start(1, 'same-torrent', true);
  const androidUrl = new URL(h.work().url), browserUrl = new URL(browser.work().url);
  assert.equal(androidUrl.pathname, '/gst/start.m3u8');
  assert.notEqual(androidUrl.searchParams.get('uid'), browserUrl.searchParams.get('uid'));
  assert.equal(h.work().hls_type, 'hlsjs');
  assert.equal(h.work().launch_player, 'inner', 'torrent playback must not fall back to the external main player');
  // Without torrent_hash Lampa would read its main `player` setting instead of `player_torrent`.
  assert.equal(browser.work().launch_player, 'inner', 'GST playback stays in the embedded player on every platform');
  assert.equal(h.work().torrent_hash, undefined);
  await h.probe(firstEpisode, true);
  h.chooseAudio('Amediateka (Studio Band)');
  h.start(2, 'same-torrent', true);
  await h.probe(reorderedEpisode, true);
  assert.equal(h.audioIndex(), 2);
  assert.equal(browser.audioIndex(), 0, 'Android selection must not control another viewer');
});

test('Android external player bypasses HLS ownership and track interception after a setting change', t => {
  const storage = new Map([['player_torrent', JSON.stringify('android')]]);
  const h = harness(t, storage, { android: true });
  h.start(1, 'same-torrent', true);
  assert.equal(new URL(h.work().url).pathname, '/torrserver/gst/same-torrent/master.m3u8');
  assert.equal(h.work().torrent_hash, 'same-torrent');
  assert.equal(h.work().hls_type, undefined);
  assert.equal(h.work().launch_player, undefined);
  assert.equal(h.requests.length, 0, 'external player must not create metadata or owned-task requests');
  storage.set('player_torrent', JSON.stringify('inner'));
  h.start(2, 'same-torrent', true);
  assert.equal(new URL(h.work().url).pathname, '/gst/start.m3u8');
  assert.ok(h.requests.some(request => new URL(request.url).pathname === '/gst/probe'));
});

const japaneseAAC = { Type: 'audio', Index: 0, Title: 'Japanese', Language: 'ja', Channels: 2, IsAAC: true };
const anilibria = { file: 1, stream: 0, title: 'AniLibria.tv', location: 'Sound', language: 'rus', codec: 'aac', channels: 2 };
const externalLabel = 'AniLibria.tv (внешняя)';
const externalAudio = { key: '1:0', url: '/homelab-media/abc/1/0/aac/audio.m3u8?at=0', codecs: 'mp4a.40.2', name: 'AniLibria.tv', language: 'rus' };

test('external audio is offered with one embedded track and reuses the AAC task', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  assert.ok(h.requests.some(r => new URL(r.url).pathname === '/homelab-media/abc/13/tracks'));
  assert.deepEqual(h.audioMenu().map(item => item.label), [externalLabel, 'Japanese'], 'a Russian voice-over leads the menu');
  const before = h.work().url;
  h.chooseAudio(externalLabel);
  await h.settle();
  assert.deepEqual({ ...h.work().homelab_external_audio }, externalAudio);
  assert.equal(h.work().url, before, 'the running GST task keeps serving video');
  assert.equal(h.loads.at(-1), before);
  assert.deepEqual(h.audioMenu().filter(item => item.selected).map(item => item.label), [externalLabel]);
  assert.equal(h.requests.filter(r => new URL(r.url).pathname === '/gst/remove').length, 0);
  h.ready();
  h.chooseAudio('Japanese');
  assert.equal(h.work().homelab_external_audio, undefined);
  assert.deepEqual(h.audioMenu().filter(item => item.selected).map(item => item.label), ['Japanese']);
});

test('track names from torrents never reach Lampa as markup', async t => {
  const hostile = { ...anilibria, title: '<img src=x onerror=alert(1)>' };
  const h = harness(t, new Map(), { external: [hostile] });
  h.start(13, 'abc', true);
  await h.probe([{ ...japaneseAAC, Title: '<b onclick="x">Jap</b>' }]);
  await h.task('301');
  const labels = h.audioMenu().map(item => item.label);
  assert.deepEqual(labels, ['\u2039img src=x onerror=alert(1)\u203a (внешняя)',
    '\u2039b onclick=\u2033x\u2033\u203aJap\u2039/b\u203a']);
  h.chooseAudio(labels[0]);
  await h.settle();
  assert.ok(h.notices.every(text => !/[<>]/.test(text)), h.notices.join('; '));
});

test('external audio moves the hidden embedded track to AAC to avoid transcoding', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  h.start(13, 'abc', true);
  await h.probe([{ ...japaneseAAC, IsAAC: false }, { ...japaneseAAC, Index: 1, Title: 'English', Language: 'en' }]);
  await h.task('311');
  const uid = new URL(h.work().url).searchParams.get('uid');
  h.chooseAudio(externalLabel);
  await h.settle();
  assert.equal(h.audioIndex(), 1);
  assert.notEqual(new URL(h.work().url).searchParams.get('uid'), uid);
});

test('a remembered external track is restored on the next episode', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  h.chooseAudio(externalLabel);
  await h.settle();
  h.ready();
  h.start(14, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  assert.deepEqual({ ...h.work().homelab_external_audio }, externalAudio);
  assert.ok(h.requests.some(r => new URL(r.url).pathname === '/homelab-media/abc/14/tracks'));
});

test('an external audio file still downloading is asked for until the sidecar reads it', async t => {
  FakeAss.instances.length = 0;
  const storage = new Map();
  const h = harness(t, storage, { external: [anilibria] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  h.chooseAudio(externalLabel);
  await h.settle();
  h.ready();
  const fetch = h.context.window.fetch;
  let unread = 3;
  h.context.window.fetch = (url, options) => {
    if (unread && /\/14\/tracks$/.test(new URL(url).pathname)) {
      unread--;
      h.requests.push({ url, options });
      return Promise.resolve({ ok: true, json: async () => ({ tracks: [], pending: true, ...assLookup }) });
    }
    return fetch(url, options);
  };
  h.start(14, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  assert.equal(h.work().homelab_external_audio, undefined, 'nothing to restore yet');
  assert.ok(h.subtitleMenu().includes('YakuSub Studio: полные (внешние)'), 'external subtitles do not wait for the audio');
  for (let i = 0; i < 3; i++) { h.fireTimer(2000); await h.settle(); }
  assert.deepEqual(h.audioMenu().map(item => item.label), [externalLabel, 'Japanese'], 'a Russian voice-over leads the menu');
  assert.equal(h.work().homelab_external_audio.name, 'AniLibria.tv', 'the remembered voice-over returns once it is read');
});

test('external subtitles appear once a waking torrent lists its files', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), { external: [anilibria], ass: assLookup });
  const fetch = h.context.window.fetch;
  let unread = 2;
  h.context.window.fetch = (url, options) => {
    if (unread && /\/13\/tracks$/.test(new URL(url).pathname)) {
      unread--;
      h.requests.push({ url, options });
      return Promise.resolve({ ok: true, json: async () => ({ tracks: [], pending: true, subtitles: [], renderer: assLookup.renderer }) });
    }
    return fetch(url, options);
  };
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  assert.ok(!h.subtitleMenu().includes('YakuSub Studio: полные (внешние)'), 'nothing is listed yet');
  for (let i = 0; i < 2; i++) { h.fireTimer(2000); await h.settle(); }
  assert.ok(h.subtitleMenu().includes('YakuSub Studio: полные (внешние)'), 'a later answer brings the subtitles');
});

test('external audio keeps current audio playing until the rendition is ready', async t => {
  const h = harness(t, new Map(), { external: [anilibria], rendition: [503, 429] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  const loads = h.loads.length;
  h.chooseAudio(externalLabel);
  await h.settle();
  assert.equal(h.work().homelab_external_audio, undefined);
  assert.equal(h.loads.length, loads, 'playback is not reloaded while the sidecar prepares');
  assert.deepEqual(h.notices, ['Готовлю озвучку «AniLibria.tv»…']);
  h.fireTimer(2000);
  await h.settle();
  assert.equal(h.work().homelab_external_audio, undefined);
  h.fireTimer(10000);
  await h.settle();
  assert.deepEqual({ ...h.work().homelab_external_audio }, externalAudio);
  assert.equal(h.requests.filter(r => /audio\.m3u8$/.test(new URL(r.url).pathname)).length, 3);
});

async function pendingRendition(t) {
  const h = harness(t, new Map(), {external: [anilibria]});
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  const fetch = h.context.window.fetch;
  let release, signal;
  h.context.window.fetch = (url, options) => {
    if (!/audio\.m3u8/.test(url)) return fetch(url, options);
    signal = options.signal;
    return new Promise(resolve => { release = () => resolve({ok: true}); });
  };
  h.chooseAudio(externalLabel);
  return {h, release, signal};
}

for (const outcome of ['native error', 'fatal player error', 'reserve video', 'nonfatal player error']) {
  test(`external audio preparation respects a ${outcome} before the response`, async t => {
    const {h, release, signal} = await pendingRendition(t);
    const player = h.context.Lampa.PlayerVideo;
    if (outcome === 'native error') h.video().fire('error');
    else if (outcome === 'reserve video') {
      player.destroy(true);
      h.replaceVideoElement();
      player.listener.send('error', {fatal: true});
    } else player.listener.send('error', {fatal: outcome === 'fatal player error'});
    assert.equal(signal.aborted, outcome !== 'nonfatal player error', 'cancel obsolete work immediately');
    h.clock(5000);
    release();
    await h.settle();
    if (outcome === 'nonfatal player error') {
      assert.equal(h.loads.length, 1);
      assert.ok(h.work().homelab_external_audio);
      return;
    }
    assert.equal(h.loads.length, 0);
    assert.equal(signal.aborted, true);
    assert.equal(h.work().homelab_external_audio, undefined);
    assert.deepEqual(h.audioMenu().filter(item => item.selected).map(item => item.label), ['Japanese']);
    assert.throws(() => h.fireTimer(120000), /timer 120000 is scheduled/);
    assert.equal(h.notices.length, 1, 'no extra preparation failure notice');
  });
}

for (const timerFirst of [true, false]) {
  test(`a 125-second external audio response cannot switch playback with a ${timerFirst ? 'fired' : 'delayed'} timeout`, async t => {
    const {h, release, signal} = await pendingRendition(t);
    if (timerFirst) {
      h.fireTimer(120000);
      assert.equal(signal.aborted, true, 'a hung request is cancelled at 120 seconds');
    }
    h.clock(125000);
    release();
    await h.settle();
    assert.equal(h.loads.length, 0);
    assert.equal(h.work().homelab_external_audio, undefined);
    assert.deepEqual(h.audioMenu().filter(item => item.selected).map(item => item.label), ['Japanese']);
    assert.equal(h.notices.filter(text => /Не удалось/.test(text)).length, 1);
    assert.throws(() => h.fireTimer(120000), /timer 120000 is scheduled/);
  });
}

test('closing playback cancels an external audio retry and timeout without a failure notice', async t => {
  const h = harness(t, new Map(), {external: [anilibria], rendition: [503]});
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  h.chooseAudio(externalLabel);
  await h.settle();
  h.destroy();
  assert.throws(() => h.fireTimer(2000), /timer 2000 is scheduled/);
  assert.throws(() => h.fireTimer(120000), /timer 120000 is scheduled/);
  assert.deepEqual(h.notices, ['Готовлю озвучку «AniLibria.tv»…']);
});

test('an overdue external audio retry does not start another request', async t => {
  const h = harness(t, new Map(), {external: [anilibria], rendition: [429]});
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  h.chooseAudio(externalLabel);
  await h.settle();
  h.clock(125000);
  h.fireTimer(10000);
  await h.settle();
  assert.equal(h.requests.filter(r => /audio\.m3u8/.test(r.url)).length, 1);
  assert.equal(h.loads.length, 0);
});

test('a failed external rendition keeps the embedded track', async t => {
  const h = harness(t, new Map(), { external: [anilibria], rendition: [502] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  h.chooseAudio(externalLabel);
  await h.settle();
  assert.equal(h.work().homelab_external_audio, undefined);
  assert.deepEqual(h.audioMenu().filter(item => item.selected).map(item => item.label), ['Japanese']);
  assert.equal(h.notices.at(-1), 'Не удалось подготовить озвучку «AniLibria.tv»');
});

test('choosing an embedded track cancels external preparation', async t => {
  const h = harness(t, new Map(), { external: [anilibria], rendition: [503] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  h.chooseAudio(externalLabel);
  await h.settle();
  h.chooseAudio('Japanese');
  assert.throws(() => h.fireTimer(2000), /timer 2000 is scheduled/);
  assert.equal(h.work().homelab_external_audio, undefined);
});

test('external audio lookup failure keeps embedded tracks working', async t => {
  const h = harness(t);
  h.start(13, 'abc', true);
  await h.probe(firstEpisode);
  assert.deepEqual(h.audioMenu().map(item => item.label), ['Dream Cast', 'Amediateka (Studio Band)', 'Japanese']);
});

function box(type, ...parts) {
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + body.length);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, body]);
}
const exact = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
const u32 = (...values) => Buffer.concat(values.map(value => { const b = Buffer.alloc(4); b.writeUInt32BE(value >>> 0); return b; }));
const trak = (id, handler) => box('trak', box('tkhd', u32(0, 0, 0, id, 0)), box('mdia', box('hdlr', u32(0, 0), Buffer.from(handler))));
const trex = id => box('trex', u32(0, id, 1, 0, 0, 0));
const traf = (id, offset) => box('traf', box('tfhd', u32(0x020000, id)), box('tfdt', u32(0, 0)), box('trun', u32(1, 1, offset)));
const types = bytes => {
  const found = [];
  const walk = (start, end) => {
    for (let offset = start; offset < end;) {
      const size = bytes.readUInt32BE(offset);
      const type = bytes.toString('latin1', offset + 4, offset + 8);
      found.push(type);
      if (['moov', 'trak', 'mdia', 'mvex', 'moof', 'traf'].includes(type)) walk(offset + 8, offset + size);
      offset += size;
    }
  };
  walk(0, bytes.length);
  return found;
};

test('external audio rewrites the master playlist and strips embedded audio from main fragments', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  h.chooseAudio(externalLabel);
  await h.settle();
  const hls = h.createHls();
  const load = (Loader, context, data) => {
    let result = null;
    new Loader({}).load(context, {}, { onSuccess: response => { result = response; }, onError: error => { result = error; } });
    h.loaderInstances.at(-1).callbacks.onSuccess({ data }, {}, context, null);
    return result;
  };

  const manifest = load(hls.config.pLoader, { type: 'manifest' },
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.640033,mp4a.40.2",SUBTITLES="subs"\n/gst/1/video.m3u8?audio=0\n');
  assert.equal(manifest.data, '#EXTM3U\n' +
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="homelab-external",NAME="AniLibria.tv",LANGUAGE="rus",DEFAULT=YES,AUTOSELECT=YES,URI="/homelab-media/abc/1/0/aac/audio.m3u8?at=0"\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.640033,mp4a.40.2",SUBTITLES="subs",AUDIO="homelab-external"\n/gst/1/video.m3u8?audio=0\n');
  const level = load(hls.config.pLoader, { type: 'level' }, '#EXTM3U\n');
  assert.equal(level.data, '#EXTM3U\n');

  const init = Buffer.concat([box('ftyp', Buffer.from('isom')), box('moov', box('mvhd', u32(0)), trak(1, 'vide'), trak(2, 'soun'), box('mvex', trex(1), trex(2)))]);
  const strippedInit = Buffer.from(load(hls.config.fLoader, { frag: { type: 'main', sn: 'initSegment' } }, exact(init)).data);
  assert.deepEqual(types(strippedInit), ['ftyp', 'moov', 'mvhd', 'trak', 'tkhd', 'mdia', 'hdlr', 'mvex', 'trex']);

  const audioTraf = traf(2, 0);
  const fragment = Buffer.concat([box('moof', box('mfhd', u32(0, 1)), traf(1, 500), audioTraf), box('mdat', Buffer.from('samples'))]);
  const stripped = Buffer.from(load(hls.config.fLoader, { frag: { type: 'main', sn: 7 } }, exact(fragment)).data);
  assert.deepEqual(types(stripped), ['moof', 'mfhd', 'traf', 'tfhd', 'tfdt', 'trun', 'mdat']);
  assert.equal(stripped.length, fragment.length - audioTraf.length);
  const trun = stripped.indexOf('trun', 0, 'latin1') - 4;
  assert.equal(stripped.readInt32BE(trun + 16), 500 - audioTraf.length, 'video samples still point into mdat');
  assert.equal(stripped.toString('latin1', stripped.length - 7), 'samples');

  const audio = exact(Buffer.from('external'));
  assert.equal(load(hls.config.fLoader, { frag: { type: 'audio', sn: 0 } }, audio).data, audio);
});

test('external audio handles a leading AUDIO attribute and rejects unsupported fragment layouts', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  h.chooseAudio(externalLabel);
  await h.settle();
  const hls = h.createHls();
  const load = (Loader, context, data) => {
    let result = null;
    new Loader({}).load(context, {}, { onSuccess: response => { result = response; }, onError: error => { result = error; } });
    h.loaderInstances.at(-1).callbacks.onSuccess({ data }, {}, context, null);
    return result;
  };
  const manifest = load(hls.config.pLoader, { type: 'manifest' },
    '#EXTM3U\n#EXT-X-STREAM-INF:AUDIO="old",BANDWIDTH=1\n/v.m3u8\n');
  assert.match(manifest.data, /#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="homelab-external"\n/);

  const init = Buffer.concat([box('ftyp', Buffer.from('isom')), box('moov', box('mvhd', u32(0)), trak(1, 'vide'), trak(2, 'soun'), box('mvex', trex(1), trex(2)))]);
  load(hls.config.fLoader, { frag: { type: 'main', sn: 'initSegment' } }, exact(init));
  const absolute = box('traf', box('tfhd', u32(0x000001, 1, 0, 0)), box('trun', u32(1, 1, 500)));
  const fragment = Buffer.concat([box('moof', box('mfhd', u32(0, 1)), absolute, traf(2, 0)), box('mdat', Buffer.from('x'))]);
  const error = load(hls.config.fLoader, { frag: { type: 'main', sn: 1 } }, exact(fragment));
  assert.equal(error.data, undefined, 'unsupported layouts fail instead of corrupting samples');
});

test('every external codec is encoded to AAC from the playback position', async t => {
  const tracks = [
    { ...anilibria, file: 1, codec: 'aac', title: 'AAC' },
    { ...anilibria, file: 2, codec: 'opus', title: 'Opus' },
    { ...anilibria, file: 3, codec: 'dts', title: 'DTS' },
  ];
  const h = harness(t, new Map(), { external: tracks });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  assert.deepEqual(h.audioMenu().filter(item => item.external).map(item => [item.url, item.codecs]), [
    ['/homelab-media/abc/1/0/aac/audio.m3u8', 'mp4a.40.2'],
    ['/homelab-media/abc/2/0/aac/audio.m3u8', 'mp4a.40.2'],
    ['/homelab-media/abc/3/0/aac/audio.m3u8', 'mp4a.40.2'],
  ]);
});

test('encoded external audio tells the sidecar where playback is', async t => {
  const h = harness(t, new Map(), { external: [{ ...anilibria, codec: 'dts', title: 'DTS' }] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  h.video().currentTime = 754.6;
  h.chooseAudio('DTS (внешняя)');
  await h.settle();
  const prepared = h.requests.filter(r => /audio\.m3u8/.test(r.url)).map(r => new URL(r.url).pathname + new URL(r.url).search);
  assert.deepEqual(prepared, ['/homelab-media/abc/1/0/aac/audio.m3u8?at=754']);
  assert.equal(h.work().homelab_external_audio.url, '/homelab-media/abc/1/0/aac/audio.m3u8?at=754');
});

test('an unsupported fragment layout falls back to the embedded track', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  h.chooseAudio(externalLabel);
  await h.settle();
  const hls = h.createHls();
  const errors = [];
  hls.on('error', (name, data) => errors.push(data));
  hls.trigger('error', { type: 'networkError', details: 'fragLoadError', fatal: false,
    frag: { type: 'main' }, response: { code: 0, text: 'Homelab audio: Unsupported fragment layout' } });
  assert.deepEqual(errors, [], 'the transform error is not retried or reported as a network failure');
  h.fireTimer(0);
  assert.equal(h.work().homelab_external_audio, undefined);
  assert.deepEqual(h.audioMenu().filter(item => item.selected).map(item => item.label), ['Japanese']);
  assert.equal(h.notices.at(-1), 'Озвучка «AniLibria.tv» не подходит к этому видео — включена встроенная');
});

test('a failed probe still permits rollback to the original unmodified audio index', async t => {
  const h = harness(t, new Map(), { external: [anilibria, { ...anilibria, file: 2, title: 'Second' }] });
  h.start(13, 'abc', true);
  const probe = h.pending.find(item => /\/probe$/.test(new URL(item.url).pathname));
  h.pending.splice(h.pending.indexOf(probe), 1);
  probe.resolve({ ok: false });
  await h.settle();
  h.chooseAudio(externalLabel);
  await h.settle();
  const hls = h.createHls();
  const errors = [];
  hls.on('error', (name, data) => errors.push(data));
  hls.trigger('error', { type: 'networkError', details: 'fragLoadError', fatal: false,
    frag: { type: 'main' }, response: { code: 0, text: 'Homelab audio: Unsupported fragment layout' } });
  assert.equal(errors.length, 0);
  h.fireTimer(0);
  assert.equal(h.work().homelab_external_audio, undefined);
  assert.equal(h.audioIndex(), 0);
  h.ready();
});

test('a busy external lookup is asked once more', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  const fetch = h.context.window.fetch;
  let busy = true;
  h.context.window.fetch = (url, options) => {
    if (busy && /\/tracks$/.test(new URL(url).pathname)) { busy = false; h.requests.push({ url, options }); return Promise.resolve({ ok: false, status: 429 }); }
    return fetch(url, options);
  };
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  assert.deepEqual(h.audioMenu().map(item => item.label), ['Japanese'], 'ready audio is visible while waiting');
  h.fireTimer(5000);
  await h.settle();
  assert.deepEqual(h.audioMenu().map(item => item.label), [externalLabel, 'Japanese'], 'a Russian voice-over leads the menu');
});

test('players without external audio keep default playlist loaders', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  const hls = h.createHls();
  assert.equal(hls.config.pLoader, undefined);
  // Only the subtitle cleanup wraps fragments; main fragments pass unchanged.
  let data = null;
  new hls.config.fLoader({}).load({ frag: { type: 'main', sn: 1 } }, {}, { onSuccess: response => { data = response.data; } });
  const payload = new Uint8Array([1, 2, 3]).buffer;
  h.loaderInstances.at(-1).callbacks.onSuccess({ data: payload }, {}, { frag: { type: 'main' } }, null);
  assert.equal(data, payload);
});

const yakusub = { file: 25, title: 'YakuSub Studio', location: 'YakuSub Studio', language: '', fonts: [37, 38] };
const assLookup = { subtitles: [yakusub], renderer: '/homelab-media/jassub/' };
const assText = '[Script Info]\nTitle: Тест\n';

test('external ASS subtitles join the menu and render through JASSUB', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: new TextEncoder().encode(assText), 37: new TextEncoder().encode('font37'), 38: new TextEncoder().encode('font38') } });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  assert.deepEqual(h.subtitleMenu(), ['YakuSub Studio: полные (внешние)', 'YakuSub Studio: надписи (внешние)'], 'external subtitles form the menu without embedded ones');
  h.emitSubtitles(firstEpisode);
  assert.deepEqual(h.subtitleMenu(), ['надписи', 'English', 'Russian', 'YakuSub Studio: полные (внешние)', 'YakuSub Studio: надписи (внешние)']);
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  await h.settle();
  assert.equal(FakeAss.instances.length, 1);
  const options = FakeAss.instances[0].options;
  assert.equal(options.subContent, assText);
  assert.equal(options.video, h.video());
  assert.deepEqual(Array.from(options.fonts.slice(0, 2), font => new TextDecoder().decode(font)), ['font37', 'font38'], 'fonts arrive as bytes');
  assert.equal(options.fonts[2], 'https://lampa.test/homelab-media/jassub/default.woff2', 'the fallback font loads up front');
  assert.equal(options.workerUrl, 'https://lampa.test/homelab-media/jassub/jassub-worker.js');
  assert.equal(h.subtitleTitle(), 'YakuSub Studio: полные (внешние)');
  h.chooseSubtitle('English');
  await h.settle();
  assert.ok(FakeAss.instances[0].destroyed, 'another subtitle removes the ASS layer');
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  await h.settle();
  h.destroy();
  assert.ok(FakeAss.instances[1].destroyed, 'closing the player removes the ASS layer');
});

test('a remembered ASS choice returns on the next episode', async t => {
  FakeAss.instances.length = 0;
  const storage = new Map();
  const first = harness(t, storage, { ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  first.start(13, 'abc', true);
  await first.probe([japaneseAAC]);
  await first.settle();
  first.chooseSubtitle('YakuSub Studio: полные (внешние)');
  await first.settle();
  first.start(14, 'abc', true);
  await first.probe([japaneseAAC]);
  first.emitSubtitles(firstEpisode);
  await first.settle();
  assert.equal(first.subtitleTitle(), 'YakuSub Studio: полные (внешние)');
  assert.equal(FakeAss.instances.length, 2);
  assert.ok(FakeAss.instances[0].destroyed && !FakeAss.instances[1].destroyed);
});

test('ASS subtitles without a BOM fall back to Windows-1251', async t => {
  FakeAss.instances.length = 0;
  const cp1251 = Uint8Array.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]); // «Привет»
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: cp1251 } });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  await h.settle();
  assert.equal(FakeAss.instances[0].options.subContent, 'Привет');
});

test('a failed ASS download is reported and leaves subtitles off', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), { ass: assLookup });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  await h.settle();
  assert.equal(FakeAss.instances.length, 0);
  assert.equal(h.subtitleTitle(), null);
  assert.deepEqual(h.notices, ['Не удалось показать ASS-субтитры']);
});

test('ASS items join subtitles reported before the player was ready', async t => {
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  h.startWithSubtitles(firstEpisode, 13, 'abc');
  await h.probe([japaneseAAC]);
  await h.settle();
  assert.deepEqual(h.subtitleMenu(), ['надписи', 'English', 'Russian', 'YakuSub Studio: полные (внешние)', 'YakuSub Studio: надписи (внешние)']);
});

test('a pending ASS download is dropped after another choice or closing', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  h.emitSubtitles(firstEpisode);
  await h.settle();
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  h.chooseSubtitle('English');
  await h.settle();
  assert.equal(FakeAss.instances.length, 0, 'switching away cancels the pending renderer');
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  h.destroy();
  await h.settle();
  assert.equal(FakeAss.instances.length, 0, 'closing cancels the pending renderer');
});

test('choosing the drawn track again keeps its renderer', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  h.emitSubtitles(firstEpisode);
  await h.settle();
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  await h.settle();
  assert.equal(FakeAss.instances.length, 1);
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  await h.settle();
  assert.equal(FakeAss.instances.length, 1, 'no second renderer');
  assert.equal(FakeAss.instances[0].destroyed, false);
  assert.equal(h.subtitleTitle() !== null, true, 'the track stays on');
  h.chooseSubtitle(null);
  await h.settle();
  assert.equal(FakeAss.instances[0].destroyed, true, 'turning subtitles off still destroys it');
});

test('ASS items leave the menu with their episode', async t => {
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  const panelList = h.subtitleItems();
  assert.deepEqual(Array.from(panelList, item => item.label), [undefined, 'YakuSub Studio: полные (внешние)', 'YakuSub Studio: надписи (внешние)']);
  h.destroy();
  assert.equal(panelList.length, 0, 'the list the panel kept loses its ASS items');
});

test('ASS rendering follows a new video element after a reload', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  h.emitSubtitles(firstEpisode);
  await h.settle();
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  await h.settle();
  h.replaceVideo();
  h.emitSubtitles(firstEpisode);
  await h.settle();
  assert.equal(FakeAss.instances.length, 2);
  assert.ok(FakeAss.instances[0].destroyed);
  assert.equal(FakeAss.instances[1].options.video, h.video());
});

test('ASS vector drawings never reach Lampa as subtitle text', async t => {
  const h = harness(t);
  h.start();
  await h.probe(firstEpisode);
  const hls = h.createHls();
  const vtt = [
    'WEBVTT', 'X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:0', '',
    '00:00:01.000 --> 00:00:01.040', 'm 345 192 b 374 189 398 163 402 134 l 978 135 977 577 345 577', '',
    '00:00:01.000 --> 00:00:01.040', 'Имя  Неизвестно', '', 'Хозяин:  Никто', '',
    '00:00:02.000 --> 00:00:03.000', '604 403 615 395 631 412 l 743 411 b 753 402', 'КРИСТАЛЛЫ ОПЫТА: 3/100', '',
    '00:00:04.000 --> 00:00:05.000', 'Серия 12', '',
    '00:00:06.000 --> 00:00:07.000', '3 2 1 0', '',
  ].join('\n');
  const results = [];
  for (const [type, data] of [['subtitle', new TextEncoder().encode(vtt).buffer], ['subtitle', vtt], ['main', new TextEncoder().encode(vtt).buffer]]) {
    new hls.config.fLoader({}).load({ frag: { type, sn: 1 } }, {}, { onSuccess: response => results.push(response.data) });
    h.loaderInstances.at(-1).callbacks.onSuccess({ data }, {}, { frag: { type } }, null);
  }
  const cleaned = new TextDecoder().decode(results[0]);
  assert.doesNotMatch(cleaned, /345 192|604 403/);
  assert.match(cleaned, /00:00:02\.000 --> 00:00:03\.000\nКРИСТАЛЛЫ ОПЫТА: 3\/100/);
  assert.match(cleaned, /Имя  Неизвестно/);
  assert.match(cleaned, /Серия 12/);
  assert.match(cleaned, /\n3 2 1 0\n/, 'a countdown is dialogue, not a drawing');
  assert.equal(results[1], cleaned, 'text responses are cleaned the same way');
  assert.equal(new TextDecoder().decode(results[2]), vtt, 'video fragments are untouched');
});

const signsAndFull = [
  track('audio', 0, 'Japanese', 'ja'), track('subtitle', 0, 'Надписи'), track('subtitle', 1, 'SRT'), track('subtitle', 2, 'Полные'),
];
// A font with only a name table: a Windows family name and a Mac full name.
function fontNamed(family) {
  const full = Buffer.from(family + ' Bold', 'latin1');
  const wide = Buffer.from(family, 'utf16le').swap16();
  const name = Buffer.alloc(30 + wide.length + full.length);
  name.writeUInt16BE(2, 2); name.writeUInt16BE(30, 4);
  [[3, 1, wide.length, 0], [1, 4, full.length, wide.length]].forEach(([platform, id, length, offset], i) => {
    const entry = 6 + i * 12;
    name.writeUInt16BE(platform, entry); name.writeUInt16BE(id, entry + 6);
    name.writeUInt16BE(length, entry + 8); name.writeUInt16BE(offset, entry + 10);
  });
  wide.copy(name, 30); full.copy(name, 30 + wide.length);
  const head = Buffer.alloc(28);
  head.writeUInt32BE(0x00010000, 0); head.writeUInt16BE(1, 4);
  head.write('name', 12, 'latin1'); head.writeUInt32BE(28, 20); head.writeUInt32BE(name.length, 24);
  return new Uint8Array(Buffer.concat([head, name]));
}

const embeddedLookup = {
  renderer: '/homelab-media/jassub/', fonts: [7, 9],
  subtitles: [
    { stream: 0, codec: 'ass', title: 'Надписи', language: 'rus' },
    { stream: 2, codec: 'subrip', title: 'SRT', language: '' },
    { stream: 3, codec: 'ass', title: 'Полные', language: 'rus' },
  ],
};
const header = '[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
const line = second => `Dialogue: 0,0:00:${String(second).padStart(2, '0')}.00,0:00:${String(second + 2).padStart(2, '0')}.00,Default,,0,0,0,,L${second}`;

function eventServer(batches) {
  const asked = [];
  return {
    asked,
    respond(url) {
      asked.push({ stream: url.pathname.split('/').pop(), at: url.searchParams.get('at'), from: Number(url.searchParams.get('from')) });
      const from = Number(url.searchParams.get('from'));
      const lines = batches.slice(0, asked.length).flat();
      const track = Number(url.searchParams.get('track') || 1);
      return { track: this.track ?? track, header: from === 0 ? header : null, lines: lines.slice(from), next: lines.length, more: false, failed: false };
    },
  };
}

async function pollTimer(h) {
  h.fireTimer(3000);
  await h.settle();
}

test('embedded ASS tracks are drawn by JASSUB from events read as playback goes', async t => {
  FakeAss.instances.length = 0;
  const server = eventServer([[line(1), line(3)], [line(3), line(5)]]);
  const h = harness(t, new Map(), { embedded: embeddedLookup, events: url => server.respond(url) });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  assert.deepEqual(h.subtitleMenu(), ['Русские: надписи', 'SRT: полные', 'Русские: полные'], 'labels name who made the subtitles and what they cover');
  const [signs, srt, full] = h.subtitleList();
  assert.ok(signs.homelabAss && full.homelabAss && srt.homelabAss, 'SRT is drawn too: the WebVTT GST makes of it can come out empty');
  h.video().currentTime = 61.25;
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  assert.equal(h.subtitleTitle(), 'Русские: полные');
  assert.deepEqual(server.asked[0], { stream: '3', at: '61.3', from: 0 });
  assert.equal(FakeAss.instances.length, 1);
  const ass = FakeAss.instances[0];
  assert.equal(ass.options.subContent, header);
  assert.deepEqual(Array.from(ass.options.fonts.slice(0, 2), font => font[0]), [7, 9], 'fonts come from the attachments');
  assert.deepEqual(ass.events, [line(1), line(3)]);
  assert.deepEqual(ass.renders, [], 'a playing video redraws with its next frame');
  Object.assign(h.video(), { paused: true, currentTime: 62.5, videoWidth: 1920, videoHeight: 1080 });
  await pollTimer(h);
  assert.equal(server.asked[1].from, 2);
  assert.deepEqual(ass.events, [line(1), line(3), line(5)], 'a repeated event is not added twice');
  assert.deepEqual(JSON.parse(JSON.stringify(ass.renders)), [{ mediaTime: 62.5, width: 1920, height: 1080 }], 'a paused frame is redrawn with the new events');
  h.video().currentTime = 70;
  h.video().fire('seeked');
  await h.settle();
  assert.equal(ass.renders.length, 2, 'a paused seek redraws even when the frame callback stays silent');
  assert.equal(ass.renders[1].mediaTime, 70);
  h.video().paused = false;
  h.video().fire('seeked');
  await h.settle();
  assert.equal(ass.renders.length, 2, 'a playing video redraws by itself');
  h.video().paused = true;
  h.video().fire('seeking');
  h.fireTimer(300);
  await h.settle();
  assert.equal(server.asked.length, 3, 'a seek asks for the new position at once');
  h.chooseSubtitle('SRT: полные');
  await h.settle();
  assert.ok(ass.destroyed);
  assert.equal(h.subtitleTitle(), 'SRT: полные');
  assert.equal(server.asked.at(-1).stream, '2', 'the sidecar converts the SRT stream');
  assert.equal(FakeAss.instances.length, 2);
  h.chooseSubtitle(null);
  await h.settle();
  assert.ok(FakeAss.instances[1].destroyed);
  assert.ok(![...h.timers.values()].some(timer => timer.delay === 3000), 'polling stops with the track');
});

test('a plain-text track already showing switches to its drawn version', async t => {
  FakeAss.instances.length = 0;
  const server = eventServer([[line(1)]]);
  const h = harness(t, new Map(), { embedded: embeddedLookup, events: url => server.respond(url) });
  h.start(13, 'abc', true);
  h.emitSubtitles(signsAndFull);
  h.chooseSubtitle('Надписи');
  await h.probe(signsAndFull);
  await h.settle();
  const signs = h.subtitleList()[0];
  assert.ok(signs.homelabAss);
  assert.equal(signs.mode, 'showing');
  assert.equal(signs.homelabOriginal.mode, 'disabled', 'hls.js no longer loads the WebVTT version');
  assert.equal(server.asked[0].stream, '0');
});

test('embedded ASS falls back to the plain-text track when the sidecar cannot read it', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), { embedded: embeddedLookup, events: () => ({ header: null, lines: [], next: 0, failed: true }) });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  const full = h.subtitleList()[2];
  assert.ok(!full.homelabAss, 'the broken drawn item leaves the menu');
  assert.equal(h.subtitleTitle(), 'Полные', 'the plain-text track shows instead');
  assert.match(h.notices.at(-1), /простой текст/);
});

test('converted SRT follows Lampa subtitle settings and every drawn track follows its delay', async t => {
  FakeAss.instances.length = 0;
  const srtHeader = '[Script Info]\nPlayResY: 288\n\n[V4+ Styles]\nStyle: Default,Arial,17,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,0.9,0.4,2,20,20,14,1\n\n[Events]\n';
  const storage = new Map([['subtitles_size', '"large"'], ['subtitles_backdrop', 'true'], ['player_subs_shift_time', '"2"']]);
  const h = harness(t, storage, {
    embedded: embeddedLookup,
    events: url => ({ track: 1, header: url.searchParams.get('from') === '0' ? (url.pathname.endsWith('/2') ? srtHeader : header) : null, lines: [line(1)], next: 1, more: false, failed: false }),
  });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  h.chooseSubtitle('SRT: полные');
  await h.settle();
  const srt = FakeAss.instances[0];
  assert.match(srt.options.subContent, /^Style: Default,Arial,21,&H00FFFFFF,&H000000FF,&H60000000,&H80000000,0,0,0,0,100,100,0,0,3,1.5,0,/m);
  assert.equal(srt.options.timeOffset, -2, 'a positive Lampa delay shows subtitles later');
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  const full = FakeAss.instances[1];
  assert.equal(full.options.subContent, header, 'ASS keeps its own styles');
  assert.equal(full.options.timeOffset, -2);
  storage.set('player_subs_shift_time', '"-1"');
  h.context.Lampa.Storage.listener.send('change', { name: 'player_subs_shift_time', value: '-1' });
  await h.settle();
  assert.equal(full.timeOffset, 1, 'a changed delay applies at once');
});

test('a quoted title GST rewrote still lines up with the probe', async t => {
  const quoted = [track('audio', 0, 'Japanese', 'ja'), track('subtitle', 0, "'Русские'")];
  const h = harness(t, new Map(), {
    embedded: { ...embeddedLookup, subtitles: [{ stream: 0, codec: 'subrip', title: '"Русские"', language: 'rus' }] },
    events: () => null,
  });
  h.start(13, 'abc', true);
  await h.probe(quoted);
  h.emitSubtitles(quoted);
  await h.settle();
  assert.ok(h.subtitleList()[0].homelabAss);
});

test('embedded ASS stays plain text when the probe does not line up with the menu', async t => {
  const h = harness(t, new Map(), { embedded: { ...embeddedLookup, subtitles: embeddedLookup.subtitles.slice(1) }, events: () => null });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  assert.ok(h.subtitleList().every(item => !item.homelabAss));
  const renamed = harness(t, new Map(), { embedded: embeddedLookup, events: () => null });
  renamed.start(13, 'abc', true);
  await renamed.probe(signsAndFull);
  renamed.emitSubtitles([track('subtitle', 0, 'Other'), track('subtitle', 1, 'SRT'), track('subtitle', 2, 'Полные')]);
  await renamed.settle();
  assert.ok(renamed.subtitleList().every(item => !item.homelabAss));
});

test('a seek during a request asks again once instead of starting a second poll loop', async t => {
  FakeAss.instances.length = 0;
  const server = eventServer([[line(1)], [line(3)], [line(5)]]);
  const h = harness(t, new Map(), { embedded: embeddedLookup, events: url => server.respond(url) });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  h.chooseSubtitle('Русские: полные');
  h.video().fire('seeking');
  h.video().fire('seeking');
  await h.settle();
  assert.equal(server.asked.length, 1);
  const polls = () => [...h.timers.values()].filter(timer => timer.delay === 0 || timer.delay === 300 || timer.delay === 3000);
  assert.equal(polls().length, 1, 'exactly one poll is scheduled');
  assert.equal(polls()[0].delay, 0, 'the seek is asked about right after the request');
  h.fireTimer(0);
  await h.settle();
  assert.equal(server.asked.length, 2);
  assert.equal(polls().length, 1);
});

test('a restarted sidecar track resends events that are not drawn twice', async t => {
  FakeAss.instances.length = 0;
  const server = eventServer([[line(1), line(3)], [line(1), line(3), line(5)]]);
  const h = harness(t, new Map(), { embedded: embeddedLookup, events: url => server.respond(url) });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  server.track = 2;
  await pollTimer(h);
  assert.equal(server.asked[1].from, 2);
  assert.deepEqual(FakeAss.instances[0].events, [line(1), line(3), line(5)]);
});

test('Lampa sending back its kept list does not make drawn items their own originals', async t => {
  FakeAss.instances.length = 0;
  const server = eventServer([[line(1)]]);
  const h = harness(t, new Map(), { embedded: embeddedLookup, events: url => server.respond(url) });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  const list = h.subtitleItems();
  h.context.Lampa.PlayerVideo.listener.send('subs', { subs: list });
  await h.settle();
  assert.equal(list.length, 4, '«Выкл.» and the three tracks');
  assert.equal(list.filter(item => item.index === -1).length, 1, 'one «Выкл.» item');
  assert.ok(list.every(item => item.homelabOriginal !== item));
  assert.ok(!list[1].homelabOriginal.homelabAss);
});

test('embedded ASS is looked up again while TorrServer still fetches the torrent', async t => {
  const answers = [{ ok: false, status: 503 }, { ok: true, json: async () => embeddedLookup }];
  const h = harness(t, new Map(), { embedded: () => answers.shift(), events: () => null });
  h.start(13, 'abc', true);
  h.emitSubtitles(signsAndFull);
  assert.ok(h.requests.some(request => /\/embedded$/.test(request.url)), 'embedded subtitles do not wait for GST');
  await h.probe(signsAndFull);
  await h.settle();
  assert.ok(h.subtitleList().every(item => !item.homelabAss));
  h.fireTimer(5000);
  await h.settle();
  assert.ok(h.subtitleList()[0].homelabAss);
});

test('Windows fonts a release does not attach are drawn with metric-compatible stand-ins', async t => {
  FakeAss.instances.length = 0;
  const styled = header.replace('[Events]', '[V4+ Styles]\nStyle: fon,Comic Sans MS,55,&H00FFFFFF\nStyle: Default,Open Sans Semibold,50,&H00FFFFFF\n\n[Events]');
  const sign = 'Dialogue: 0,0:00:01.00,0:00:03.00,fon,,0,0,0,,{\\fnTimes New Roman\\b1}Имя{\\fncalibri} Тип';
  const h = harness(t, new Map(), {
    embedded: embeddedLookup,
    events: url => ({ track: 1, header: url.searchParams.get('from') === '0' ? styled : null, lines: [sign], next: 1, more: false, failed: false }),
  });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  const ass = FakeAss.instances[0];
  assert.match(ass.options.subContent, /Style: fon,Comic Relief,55,/);
  assert.match(ass.options.subContent, /Style: Default,Open Sans Semibold,50,/, 'attached fonts keep their names');
  assert.deepEqual(ass.events, ['Dialogue: 0,0:00:01.00,0:00:03.00,fon,,0,0,0,,{\\fnTinos\\b1}Имя{\\fnCarlito} Тип']);
  assert.equal(ass.options.availableFonts['comic relief bold'], 'https://lampa.test/homelab-media/jassub/comic-relief-bold.ttf');
  assert.equal(ass.options.availableFonts['tinos'], 'https://lampa.test/homelab-media/jassub/tinos-regular.ttf');
  assert.deepEqual(Array.from(ass.options.fonts).filter(font => typeof font === 'string'), [
    'https://lampa.test/homelab-media/jassub/default.woff2',
    'https://lampa.test/homelab-media/jassub/comic-relief-regular.ttf', 'https://lampa.test/homelab-media/jassub/comic-relief-bold.ttf',
  ], 'a stand-in the styles use loads up front; one only in \\fn tags waits until asked');
});

test('fonts kept from other releases are drawn instead of stand-ins', async t => {
  FakeAss.instances.length = 0;
  const styled = header.replace('[Events]', '[V4+ Styles]\nStyle: fon,Comic Sans MS,55,&H00FFFFFF\nStyle: Default,Tahoma,50,&H00FFFFFF\n\n[Events]');
  const sign = 'Dialogue: 0,0:00:01.00,0:00:03.00,fon,,0,0,0,,{\\fnImpact}Нати{\\fnTimes New Roman} Тип';
  const h = harness(t, new Map(), {
    embedded: embeddedLookup,
    library: {
      fonts: { 'tahoma': 'a.ttf', 'tahoma regular': 'a.ttf', 'tahoma bold': 'b.ttf', 'impact': 'c.ttf', 'comic sans ms': 'd.ttf' },
      families: { 'tahoma': ['a.ttf', 'b.ttf'], 'impact': ['c.ttf'], 'comic sans ms': ['d.ttf'] },
    },
    events: url => ({ track: 1, header: url.searchParams.get('from') === '0' ? styled : null, lines: [sign], next: 1, more: false, failed: false }),
  });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  const ass = FakeAss.instances[0];
  assert.match(ass.options.subContent, /Style: fon,Comic Sans MS,55,/, 'the real font beats a stand-in');
  assert.deepEqual(ass.events, ['Dialogue: 0,0:00:01.00,0:00:03.00,fon,,0,0,0,,{\\fnImpact}Нати{\\fnTinos} Тип']);
  assert.equal(ass.options.availableFonts['tahoma bold'], 'https://lampa.test/homelab-media/fonts/b.ttf');
  assert.equal(ass.options.availableFonts['impact'], 'https://lampa.test/homelab-media/fonts/c.ttf');
  assert.deepEqual(ass.added, ['https://lampa.test/homelab-media/fonts/c.ttf'], 'a font named in \\fn tags loads with its events');
  assert.deepEqual(Array.from(ass.options.fonts).filter(font => typeof font === 'string'), [
    'https://lampa.test/homelab-media/jassub/default.woff2', 'https://lampa.test/homelab-media/fonts/d.ttf',
    'https://lampa.test/homelab-media/fonts/a.ttf', 'https://lampa.test/homelab-media/fonts/b.ttf',
  ], 'fonts the styles use load up front');
  assert.equal(h.requests.filter(request => request.url.endsWith('/fonts/index.json')).length, 1);
});

test('a Windows font the release attaches keeps its name instead of a stand-in', async t => {
  FakeAss.instances.length = 0;
  const styled = header.replace('[Events]', '[V4+ Styles]\nStyle: fon,Comic Sans MS,55,&H00FFFFFF\n\n[Events]');
  const sign = 'Dialogue: 0,0:00:01.00,0:00:03.00,fon,,0,0,0,,{\\fnComic Sans MS\\b1}Нати{\\fnTimes New Roman} Тип';
  const h = harness(t, new Map(), {
    embedded: embeddedLookup,
    attachments: { 9: fontNamed('Comic Sans MS') },
    events: url => ({ track: 1, header: url.searchParams.get('from') === '0' ? styled : null, lines: [sign], next: 1, more: false, failed: false }),
  });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  const ass = FakeAss.instances[0];
  assert.match(ass.options.subContent, /Style: fon,Comic Sans MS,55,/);
  assert.deepEqual(ass.events, ['Dialogue: 0,0:00:01.00,0:00:03.00,fon,,0,0,0,,{\\fnComic Sans MS\\b1}Нати{\\fnTinos} Тип'], 'only the missing family is replaced');
  assert.deepEqual(Array.from(ass.options.fonts).filter(font => typeof font === 'string'), ['https://lampa.test/homelab-media/jassub/default.woff2']);
});

test('a torrent card ffprobe does not relabel GST tracks', t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true, {ffprobe: [{codec_type: 'audio', tags: {language: 'rus', title: 'External Studio'}}]});
  assert.equal(h.work().ffprobe, undefined);
});

test('a stream GST names "Subtitle N" lines up and takes the title from the probe', async t => {
  const h = harness(t, new Map(), { embedded: embeddedLookup, events: () => null });
  h.start(13, 'abc', true);
  const placeholders = [track('audio', 0, 'Japanese', 'ja'), track('subtitle', 0, 'Надписи'), track('subtitle', 1, 'Subtitle 1'), track('subtitle', 2, 'Subtitle 2')];
  await h.probe(placeholders);
  h.emitSubtitles(placeholders);
  await h.settle();
  assert.deepEqual(h.subtitleMenu(), ['Русские: надписи', 'SRT: полные', 'Русские: полные']);
  assert.ok(h.subtitleList().every(item => item.homelabAss));
});

test('labels name the group or the language, then full subtitles or signs', async t => {
  const h = harness(t, new Map(), {
    embedded: { ...embeddedLookup, subtitles: [
      { stream: 0, codec: 'ass', title: 'Надписи [AniLibria]', language: 'rus' },
      { stream: 1, codec: 'ass', title: 'Полные AniLibria.tv', language: 'rus' },
      { stream: 2, codec: 'ass', title: '[Erai-raws] English', language: 'eng' },
      { stream: 3, codec: 'ass', title: 'English', language: 'eng' },
      { stream: 4, codec: 'ass', title: 'English', language: 'eng' },
      { stream: 5, codec: 'ass', title: 'Песни и надписи', language: 'rus' },
      { stream: 6, codec: 'ass', title: 'Full + Signs', language: 'eng' },
    ] },
    events: () => null,
  });
  h.start(13, 'abc', true);
  const tracks = [track('audio', 0, 'Japanese', 'ja'), track('subtitle', 0, 'Надписи [AniLibria]'), track('subtitle', 1, 'Полные AniLibria.tv'),
    track('subtitle', 2, '[Erai-raws] English'), track('subtitle', 3, 'English'), track('subtitle', 4, 'English'),
    track('subtitle', 5, 'Песни и надписи'), track('subtitle', 6, 'Full + Signs')];
  await h.probe(tracks);
  h.emitSubtitles(tracks);
  await h.settle();
  assert.deepEqual(h.subtitleMenu(), ['AniLibria: надписи', 'AniLibria.tv: полные', 'Erai-raws: полные, английские', 'Английские: полные',
    'Английские: полные 2', 'Русские: надписи', 'Английские: полные 3'], 'the same label twice is numbered');
});

test('the signs-only item draws only on-screen text styles of an external ASS', async t => {
  FakeAss.instances.length = 0;
  const script = '[Script Info]\r\nPlayResY: 720\r\n\r\n[V4+ Styles]\r\nFormat: Name, Fontname\r\nStyle: Text,Arial\r\nStyle: Sign 3,Arial\r\n\r\n[Events]\r\n' +
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\r\n' +
    'Dialogue: 0,0:00:01.00,0:00:02.00,Text,,0,0,0,,{\\pos(1,1)}Реплика\r\n' +
    'Dialogue: 0,0:00:01.00,0:00:02.00,Subtitles,,0,0,0,,Вторая реплика\r\n' +
    'Dialogue: 0,0:00:01.00,0:00:02.00,Sign 3,,0,0,0,,Имя: Фран\n' +
    'Dialogue: 0,0:00:03.00,0:00:04.00,Надпись серии 1,,0,0,0,,Серия 4\n' +
    'Dialogue: 0,0:00:05.00,0:00:06.00,Caption-6,,0,0,0,,{\\pos(76,52)}Авангард\n' +
    'Dialogue: 0,0:00:07.00,0:00:08.00,Интерфейс 1,,0,0,0,,Получен титул\n' +
    'Dialogue: 0,0:00:09.00,0:00:10.00,Text,,0,0,0,,{\\fad(500,0)\\i1\\blur3\\pos(640,368)}Далее: волк, призыв\n' +
    'Dialogue: 0,0:00:11.00,0:00:12.00,Text,,0,0,0,,{\\pos(640,700)\\i1}Рёв Дракона, вперёд!\n' +
    'Dialogue: 0,0:00:13.00,0:00:14.00,Text,,0,0,0,,{\\fs60\\c&H0000FF&}Крик без позиции\n' +
    'Dialogue: 0,0:00:15.00,0:00:16.00,Text,,0,0,0,,{\\fad(500,0)\\i1\\pos(640,368)}Далее: Призыв волка\n' +
    'Dialogue: 0,0:00:17.00,0:00:18.00,Text,,0,0,0,,{\\fad(500,0)\\pos(640,690)}Реплика с появлением\n';
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: new TextEncoder().encode(script), 37: new Uint8Array(1), 38: new Uint8Array(1) } });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  h.chooseSubtitle('YakuSub Studio: надписи (внешние)');
  await h.settle();
  const content = FakeAss.instances[0].options.subContent;
  assert.ok(content.includes('Имя: Фран') && content.includes('Серия 4'));
  assert.ok(content.includes('Авангард') && content.includes('Получен титул'), 'captions and interface messages are signs');
  assert.ok(content.includes('Далее: волк, призыв'), 'a placed and styled line in a dialogue style is a sign');
  assert.ok(!content.includes('Рёв Дракона') && !content.includes('Крик без позиции'), 'placed or styled dialogue alone stays dialogue');
  assert.ok(content.includes('Призыв волка'), 'a card in the middle of the frame needs one tag');
  assert.ok(!content.includes('Реплика с появлением'), 'a fading line at the bottom stays dialogue');
  assert.ok(!content.includes('Реплика'), 'dialogue is dropped even with a position');
  assert.ok(!content.includes('Вторая реплика'), 'a "Subtitles" style is dialogue');
  assert.ok(content.includes('Style: Text,Arial'), 'styles stay');
});

test('a drawn embedded track chosen by its new label returns on the next episode', async t => {
  const storage = new Map();
  const h = harness(t, storage, { embedded: embeddedLookup, events: () => null });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  h.chooseSubtitle('Русские: полные');
  h.start(14, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  assert.equal(h.subtitleTitle(), 'Русские: полные');
});

test('external audio that arrives after embedded subtitles is still offered', async t => {
  const storage = new Map();
  const h = harness(t, storage, { external: [anilibria], ass: assLookup, embedded: embeddedLookup, events: () => null });
  const fetch = h.context.window.fetch;
  let release;
  const late = new Promise(resolve => { release = resolve; });
  h.context.window.fetch = (url, options) => /\/tracks$/.test(new URL(url).pathname) ? late.then(() => fetch(url, options)) : fetch(url, options);
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  release();
  await h.settle();
  assert.deepEqual(h.audioMenu().map(item => item.label), [externalLabel, 'Japanese'], 'a Russian voice-over leads the menu');
});

test('playback start, track switches and stop are logged without URLs or credentials', async t => {
  const h = harness(t);
  h.start(1, 'b1c2d3e4f5a6', true);
  await h.probe(firstEpisode);
  h.emitSubtitles(firstEpisode);
  h.chooseAudio('Amediateka (Studio Band)');
  h.ready();
  h.emitSubtitles(firstEpisode);
  h.chooseSubtitle('Russian');
  h.video().currentTime = 61.27;
  h.destroy();
  await h.settle();
  // The harness has no embedded subtitles, which is logged as a failed lookup.
  const events = h.logs.filter(event => event.e !== 'ass-lookup-failed').map(({options, ...event}) => event);
  assert.deepEqual(events.map(event => event.e), ['play-start', 'audio-switch', 'audio-restored', 'subtitle-switch', 'play-stop']);
  assert.ok(events.every(event => event.h === 'b1c2d3e4' && event.f === 1 && /^[a-z0-9]{1,8}$/.test(event.s)), 'hash prefix, file and session');
  assert.equal(new Set(events.map(event => event.s)).size, 1, 'one session per page');
  assert.deepEqual([events[1].auto, events[1].track, events[1].external], [false, 'Amediateka (Studio Band)', false]);
  assert.equal(events[1].from, 0);
  assert.deepEqual([events[2].how, events[2].from, events[2].restored, events[2].duration], ['at-once', 0, 0, 1400]);
  assert.deepEqual([events[3].auto, events[3].track], [false, 'Russian']);
  assert.equal(events[4].t, 61.3);
  const options = h.logs[0].options;
  assert.deepEqual([options.method, options.credentials, options.keepalive, options.headers['Content-Type']], ['POST', 'omit', true, 'application/json']);
  assert.ok(!JSON.stringify(events).includes('same-torrent') && !JSON.stringify(events).includes('http'), 'no URLs');
});

test('HLS errors are logged with the URL path only, and repeats and bursts are dropped', t => {
  const h = harness(t);
  let now = 1000000;
  h.context.Date = { now: () => now };
  h.start(1, 'same-torrent', true);
  const hls = h.createHls();
  const error = { type: 'networkError', details: 'fragLoadError', fatal: false, response: { code: 502 },
    frag: { type: 'main', sn: 7, url: 'https://lampa.test/gst/501/seg7.m4s?token=secret' } };
  hls.trigger('error', error);
  hls.trigger('error', error);
  hls.trigger('error', { type: 'mediaError', details: 'bufferNudgeOnStall', fatal: false });
  const errors = h.logs.filter(event => event.e === 'hls-error');
  assert.equal(errors.length, 1, 'a repeat within seconds and a minor event are not sent');
  assert.deepEqual([errors[0].details, errors[0].status, errors[0].sn, errors[0].frag, errors[0].path], ['fragLoadError', 502, 7, 'main', '/gst/501/seg7.m4s']);
  assert.ok(!JSON.stringify(h.logs).includes('secret'));
  now += 5000;
  hls.trigger('error', error);
  assert.equal(h.logs.filter(event => event.e === 'hls-error').length, 2, 'a repeat after 5 s is sent again');
  hls.trigger('error', { type: 'networkError', details: 'levelLoadError', fatal: false,
    url: 'https://lampa.test/homelab-media/' + 'ab12'.repeat(10) + '/1/tracks', reason: 'see ' + 'AB12'.repeat(10) });
  assert.deepEqual([h.logs.at(-1).path, h.logs.at(-1).reason], ['/homelab-media/ab12ab12/1/tracks', 'see AB12AB12'], 'full hashes shorten');
  now += 6000;
  for (let i = 0; i < 40; i++) hls.trigger('error', { ...error, frag: { ...error.frag, sn: i } });
  assert.equal(h.logs.length, 30, 'at most 30 events a minute');
  now += 60000;
  hls.trigger('error', { type: 'networkError', details: 'manifestLoadError', fatal: true });
  assert.equal(h.logs.at(-1).dropped, 14, 'the next event counts what was dropped (play-start used one slot)');
  assert.equal(h.logs.at(-1).fatal, true);
});

test('JASSUB creation and destruction are logged with the reason', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  h.emitSubtitles(firstEpisode);
  await h.settle();
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  await h.settle();
  h.replaceVideo();
  h.emitSubtitles(firstEpisode);
  await h.settle();
  h.chooseSubtitle('English');
  await h.settle();
  const ass = h.logs.filter(event => /^ass-(create|destroy)$/.test(event.e)).map(event => [event.e, event.why, event.same, event.newVideo]);
  assert.deepEqual(ass, [
    ['ass-create', 'mode', false, false],
    ['ass-destroy', 'new-video', undefined, undefined],
    ['ass-create', 'new-video', true, true],
    ['ass-destroy', 'off', undefined, undefined],
  ]);
});

test('a remembered drawn track and its plain-text fallback are logged', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), { embedded: embeddedLookup, events: () => ({ header: null, lines: [], next: 0, failed: true }) });
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  const names = h.logs.map(event => event.e);
  assert.ok(names.includes('ass-failed') && names.includes('ass-fallback'), names.join());
  assert.equal(h.logs.find(event => event.e === 'ass-failed').embedded, true);
});

test('external audio failures are logged', async t => {
  const h = harness(t, new Map(), { external: [anilibria], rendition: [502] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  h.chooseAudio(externalLabel);
  await h.settle();
  const failed = h.logs.find(event => event.e === 'audio-external-failed');
  assert.deepEqual([failed.track, failed.reason], [externalLabel, 'HTTP 502']);
});

test('a failing log request never breaks playback', async t => {
  const h = harness(t);
  const fetch = h.context.window.fetch;
  h.context.window.fetch = (url, options) => {
    if (new URL(url).pathname === '/homelab-media/log') throw new Error('offline');
    return fetch(url, options);
  };
  h.start(1, 'same-torrent', true);
  await h.probe(firstEpisode);
  h.chooseAudio('Amediateka (Studio Band)');
  assert.equal(h.audioIndex(), 1);
});

test('one press switches an external ASS between signs and full and remembers the choice', async t => {
  FakeAss.instances.length = 0;
  const storage = new Map();
  const h = harness(t, storage, { ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  const button = h.signsButton();
  assert.ok(button && button.hasClass('selector') && button.hasClass('hide'), 'the button sits beside the subtitle menu, hidden');
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  assert.ok(button.hasClass('hide'), 'no subtitles on screen, nothing to switch');
  h.chooseSubtitle('YakuSub Studio: надписи (внешние)');
  await h.settle();
  assert.ok(!button.hasClass('hide'));
  assert.match(button.content, /<\/svg><div class="tooltip">Сейчас надписи/, 'no label beside the icon');
  button.trigger('hover:enter');
  await h.settle();
  assert.equal(h.subtitleTitle(), 'YakuSub Studio: полные (внешние)');
  assert.deepEqual(Array.from(h.subtitleList().filter(item => item.selected), item => item.label), ['YakuSub Studio: полные (внешние)']);
  assert.equal(h.notices.at(-1), 'Субтитры: YakuSub Studio: полные (внешние)');
  assert.ok(FakeAss.instances[0].destroyed && !FakeAss.instances[1].destroyed);
  const logged = h.logs.filter(event => event.e === 'subtitle-switch').at(-1);
  assert.deepEqual([logged.track, logged.via], ['YakuSub Studio: полные (внешние)', 'toggle']);
  assert.match(button.content, /^<svg[^>]*>.*<\/svg><div class="tooltip">Сейчас полные/, 'only the icon, the state in the tooltip');
  h.start(14, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  assert.equal(h.subtitleTitle(), 'YakuSub Studio: полные (внешние)', 'the switch is remembered like a menu choice');
  h.press(83);
  await h.settle();
  assert.equal(h.subtitleTitle(), 'YakuSub Studio: надписи (внешние)', 'S switches back');
  h.chooseSubtitle(null);
  assert.ok(button.hasClass('hide'), 'subtitles off hide the button');
  h.destroy();
  assert.ok(button.hasClass('hide'));
});

test('the switch pairs embedded tracks of the same language and ignores keys outside the player', async t => {
  const h = harness(t, new Map(), { embedded: embeddedLookup, events: () => null });
  const button = h.signsButton();
  h.start(13, 'abc', true);
  await h.probe(signsAndFull);
  h.emitSubtitles(signsAndFull);
  await h.settle();
  h.chooseSubtitle('Русские: надписи');
  await h.settle();
  assert.ok(!button.hasClass('hide'));
  h.press(83);
  await h.settle();
  assert.equal(h.subtitleTitle(), 'Русские: полные', 'Russian full, not the SRT of an unknown language');
  h.press(83, { metaKey: true });
  h.useController('select');
  h.press(83);
  button.trigger('hover:enter');
  assert.equal(h.subtitleTitle(), 'Русские: надписи', 'only the panel button worked: a shortcut or an open menu keeps S');
  h.useController('player_panel');
  h.press(83);
  assert.equal(h.subtitleTitle(), 'Русские: полные');
  h.chooseSubtitle('SRT: полные');
  assert.ok(button.hasClass('hide'), 'a track without a signs counterpart hides the button');
  h.press(83);
  assert.equal(h.subtitleTitle(), 'SRT: полные');
});

test('plain-text tracks pair by language and the group in their name', async t => {
  const tracks = [track('audio', 0, 'Japanese', 'ja'), track('subtitle', 0, 'Надписи'), track('subtitle', 1, 'Full [Erai-raws]', 'en'),
    track('subtitle', 2, 'English', 'en'), track('subtitle', 3, 'Signs [Erai-raws]', 'en'), track('subtitle', 4, 'Русские', 'ru')];
  const h = harness(t);
  h.start(1, 'abc', true);
  await h.probe(tracks);
  h.emitSubtitles(tracks, false, true);
  h.chooseSubtitle('Надписи');
  h.press(83);
  assert.equal(h.subtitleTitle(), 'Русские');
  h.chooseSubtitle('Signs [Erai-raws]');
  h.press(83);
  assert.equal(h.subtitleTitle(), 'Full [Erai-raws]', 'the same group, not the nearer English track');
  h.chooseSubtitle('English');
  h.press(83);
  assert.equal(h.subtitleTitle(), 'Signs [Erai-raws]');
});

test('language-less tracks pair only within their group', async t => {
  const tracks = [track('audio', 0, 'Japanese', 'ja'), track('subtitle', 0, 'Signs', ''), track('subtitle', 1, 'Полные', 'und'),
    track('subtitle', 2, 'Надписи [AniLibria]', ''), track('subtitle', 3, 'Полные [AniLibria]', '')];
  const h = harness(t);
  h.start(1, 'abc', true);
  await h.probe(tracks);
  h.emitSubtitles(tracks, false, true);
  h.chooseSubtitle('Signs');
  assert.ok(h.signsButton().hasClass('hide'), 'two groups of unknown language are not one release');
  h.press(83);
  assert.equal(h.subtitleTitle(), 'Signs');
  h.chooseSubtitle('Надписи [AniLibria]');
  h.press(83);
  assert.equal(h.subtitleTitle(), 'Полные [AniLibria]');
});

test('a second press returns to the track the first came from', async t => {
  const tracks = [track('audio', 0, 'Japanese', 'ja'), track('subtitle', 0, 'Full [Crunchyroll]', 'en'),
    track('subtitle', 1, 'Signs [Erai-raws]', 'en'), track('subtitle', 2, 'Full [Erai-raws]', 'en')];
  const h = harness(t);
  h.start(1, 'abc', true);
  await h.probe(tracks);
  h.emitSubtitles(tracks, false, true);
  h.chooseSubtitle('Full [Crunchyroll]');
  h.press(83);
  assert.equal(h.subtitleTitle(), 'Signs [Erai-raws]');
  h.press(83);
  assert.equal(h.subtitleTitle(), 'Full [Crunchyroll]', 'back where it started, not to the Erai-raws full');
  h.chooseSubtitle('Signs [Erai-raws]');
  h.press(83);
  assert.equal(h.subtitleTitle(), 'Full [Erai-raws]', 'a menu choice starts over from its own counterpart');
});

test('a failed external ASS hides the switch', async t => {
  const h = harness(t, new Map(), { ass: assLookup, raw: {} });
  const button = h.signsButton();
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  h.chooseSubtitle('YakuSub Studio: надписи (внешние)');
  assert.ok(!button.hasClass('hide'));
  await h.settle();
  assert.equal(h.subtitleTitle(), null);
  assert.ok(button.hasClass('hide'));
});

for (const outcome of ['media error', 'HLS deadline']) {
  test(`manual retry restores the original position after an audio switch fails before metadata (${outcome})`, async t => {
    const h = harness(t);
    h.start(1, 'same-torrent', true);
    await h.probe(firstEpisode);
    Object.assign(h.video(), {currentTime: 37, paused: true, volume: .27, playbackRate: 1.5});
    h.chooseAudio('Amediateka (Studio Band)');
    if (outcome === 'media error') h.video().fire('error');
    else {
      const hls = h.createHls();
      hls.on('error', () => {});
      hls.trigger('manifestLoading');
      h.fireTimer(180000);
    }
    assert.equal(h.context.Lampa.HomelabGstAudio.retryCurrent(), true);
    h.ready();
    assert.equal(h.video().currentTime, 37);
    assert.equal(h.video().paused, true);
    assert.equal(h.video().muted, false);
    assert.equal(h.video().volume, .27);
    assert.equal(h.video().playbackRate, 1.5);
    assert.equal(h.work().homelab_retry_playback, undefined);
  });
}

test('a repeated manual retry retains playback state across terminal failure before metadata', async t => {
  const h = harness(t); h.start(1, 'same-torrent', true); await h.probe(firstEpisode); await h.task('501');
  const original = h.currentVideo();
  original.currentTime = 37; original.paused = true; original.volume = .27; original.playbackRate = 1.5;
  assert.equal(h.context.Lampa.HomelabGstAudio.retryCurrent(), true);
  const retryHls = h.createHls(); retryHls.on('error', () => {}); retryHls.trigger('manifestLoading'); h.fireTimer(180000);
  assert.equal(h.currentVideo().currentTime, 0);
  assert.equal(h.context.Lampa.HomelabGstAudio.retryCurrent(), true); h.ready();
  assert.equal(h.currentVideo().currentTime, 37); assert.equal(h.currentVideo().paused, true);
  assert.equal(h.currentVideo().volume, .27); assert.equal(h.currentVideo().playbackRate, 1.5);
  assert.equal(h.work().homelab_retry_playback, undefined, 'successful restoration releases the emergency snapshot');
});

test('cross-device resume restores recorded track identity without using this device previous torrent preference', async t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true, {homelab_track_preferences: {audio: {title: 'japanese', language: 'ja', external: false}}});
  await h.probe(firstEpisode); h.ready();
  assert.equal(new URL(h.loads.at(-1)).searchParams.get('audio'), '2');
});

// Review fixes, exercised through Lampa's production create → start → ready order.

const commentary = { Type: 'audio', Index: 1, Title: 'Commentary', Language: 'en', Channels: 2 };

test('the playlist finds the playing item by the URL Lampa built, not the rewritten one', t => {
  const h = harness(t);
  h.play(5, 'fictional-hash');
  assert.equal(new URL(h.work().url).pathname, '/gst/start.m3u8');
  assert.equal(h.playlistUrls.at(-1), 'https://lampa.test/torrserver/gst/fictional-hash/master.m3u8?index=5&audio=0');
});

test('an external torrent player choice keeps Lampa in charge; embedded choices are taken over', t => {
  const external = harness(t, new Map([['player_torrent', JSON.stringify('vlc')]]));
  external.play();
  assert.equal(external.work().torrent_hash, 'same-torrent', 'Lampa keeps its torrent player setting');
  assert.equal(external.work().launch_player, undefined);
  assert.equal(new URL(external.work().url).pathname, '/torrserver/gst/same-torrent/master.m3u8');
  const tizen = harness(t, new Map([['player_torrent', JSON.stringify('tizen')]]));
  tizen.play();
  assert.equal(new URL(tizen.work().url).pathname, '/gst/start.m3u8');
  assert.equal(tizen.work().launch_player, 'inner');
});

test('external ASS follows the new video after an audio switch even without embedded subtitles', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  h.play(13, 'abc');
  await h.probe([japaneseAAC, commentary]);
  await h.settle();
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  await h.settle();
  assert.equal(FakeAss.instances.length, 1);
  h.chooseAudio('Commentary');
  h.ready();
  await h.settle();
  // Lampa sends no subtitle event: the GST stream has no subtitle tracks.
  assert.equal(FakeAss.instances.length, 2, 'the renderer is created again for the new video');
  assert.ok(FakeAss.instances[0].destroyed, 'the renderer of the removed video is released');
  assert.equal(FakeAss.instances[1].options.video, h.video());
  assert.equal(h.subtitleTitle(), 'YakuSub Studio: полные (внешние)');
});

for (const failure of [
  { name: 'segment', data: { type: 'networkError', details: 'fragLoadError', fatal: true, frag: { type: 'audio', sn: 4 }, response: { code: 502 } } },
  { name: 'playlist', data: { type: 'networkError', details: 'audioTrackLoadError', fatal: true, response: { code: 404 } } },
]) {
  test(`a fatal external audio ${failure.name} error falls back to the embedded track instead of ending playback`, async t => {
    const h = harness(t, new Map(), { external: [anilibria] });
    h.play(13, 'abc');
    await h.probe([japaneseAAC]);
    await h.task('301');
    h.chooseAudio(externalLabel);
    await h.settle();
    h.ready();
    const hls = h.createHls();
    const errors = [];
    hls.on('error', (name, data) => errors.push(data));
    hls.trigger('error', { ...failure.data });
    assert.deepEqual(errors, [], 'the application never sees a terminal error');
    assert.equal(h.requests.filter(r => new URL(r.url).pathname === '/gst/remove').length, 0, 'the video task stays');
    h.fireTimer(0);
    assert.equal(h.work().homelab_external_audio, undefined);
    assert.deepEqual(h.audioMenu().filter(item => item.selected).map(item => item.label), ['Japanese']);
    assert.equal(h.notices.at(-1), 'Озвучка «AniLibria.tv» недоступна — включена встроенная');
    // An explicit choice prepares the rendition again.
    const prepared = h.requests.filter(r => /audio\.m3u8$/.test(new URL(r.url).pathname)).length;
    h.ready();
    h.chooseAudio(externalLabel);
    await h.settle();
    assert.equal(h.requests.filter(r => /audio\.m3u8$/.test(new URL(r.url).pathname)).length, prepared + 1);
  });
}

test('audio and subtitle fragment errors do not start the terminal deadline', t => {
  const h = harness(t);
  h.play();
  const hls = h.createHls();
  hls.on('error', () => {});
  hls.trigger('error', { type: 'networkError', details: 'fragLoadError', fatal: false, frag: { type: 'audio', sn: 3 } });
  hls.trigger('error', { type: 'networkError', details: 'fragLoadTimeOut', fatal: false, frag: { type: 'subtitle', sn: 3 } });
  assert.throws(() => h.fireTimer(180000), /timer 180000 is scheduled/);
  hls.trigger('error', { type: 'networkError', details: 'fragLoadError', fatal: false, frag: { type: 'main', sn: 3 } });
  h.fireTimer(180000);
  assert.equal(hls.stops, 1, 'a main fragment error still ends at the deadline');
});

test('a paused video with buffered frames is not failed by the deadline', t => {
  const h = harness(t);
  h.play();
  const hls = h.createHls();
  const errors = [];
  hls.on('error', (name, data) => errors.push(data));
  hls.trigger('manifestLoading');
  Object.assign(h.video(), { paused: true, currentTime: 10, buffered: { length: 1, start: () => 0, end: () => 40 } });
  h.fireTimer(180000);
  assert.equal(hls.stops, 0);
  assert.deepEqual(errors, []);
  h.video().paused = false;
  h.fireTimer(180000);
  assert.equal(hls.stops, 0, 'the buffered 30 s are still played');
  h.video().currentTime = 40;
  h.fireTimer(30000);
  assert.equal(hls.stops, 1, 'once the buffer runs dry, the stall ends');
});

test('a late external lookup keeps the mark on the track that is playing', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  const fetch = h.context.window.fetch;
  let unread = 1;
  h.context.window.fetch = (url, options) => {
    if (unread && /\/13\/tracks$/.test(new URL(url).pathname)) {
      unread--;
      return Promise.resolve({ ok: true, json: async () => ({ tracks: [], pending: true }) });
    }
    return fetch(url, options);
  };
  h.play(13, 'abc');
  await h.probe([japaneseAAC, commentary]);
  await h.settle();
  h.chooseAudio('Commentary');
  h.ready();
  h.fireTimer(2000);
  await h.settle();
  assert.deepEqual(h.audioMenu().map(item => item.label), ['Commentary', externalLabel, 'Japanese'], 'the chosen voice first, then by language');
  assert.deepEqual(h.audioMenu().filter(item => item.selected).map(item => item.label), ['Commentary']);
});

test('a remembered voice found late is offered instead of reloading the video', async t => {
  const storage = new Map([['homelab_gst_track_preferences', JSON.stringify({ abc: { audio: { title: 'anilibria.tv', language: 'ru', external: true } } })]]);
  const h = harness(t, storage, { external: [anilibria] });
  const fetch = h.context.window.fetch;
  let unread = 1;
  h.context.window.fetch = (url, options) => {
    if (unread && /\/13\/tracks$/.test(new URL(url).pathname)) {
      unread--;
      return Promise.resolve({ ok: true, json: async () => ({ tracks: [], pending: true }) });
    }
    return fetch(url, options);
  };
  h.play(13, 'abc');
  await h.probe([japaneseAAC, commentary]);
  await h.settle();
  h.ready();
  h.firstFrame();
  const loads = h.loads.length;
  h.clock(60000);
  h.fireTimer(2000);
  await h.settle();
  assert.equal(h.requests.filter(r => /audio\.m3u8$/.test(new URL(r.url).pathname)).length, 0, 'nothing is prepared');
  assert.equal(h.loads.length, loads, 'the video is not reloaded');
  assert.equal(h.notices.at(-1), 'Озвучка «AniLibria.tv» готова — включите её в аудиодорожках');
});

test('a playlist item played again forgets the audio and preferences of its last play', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  h.play(13, 'abc');
  const first = h.work();
  await h.probe([japaneseAAC]);
  h.chooseAudio(externalLabel);
  await h.settle();
  h.ready();
  assert.ok(first.homelab_external_audio);
  h.play(14, 'abc');
  await h.probe([japaneseAAC]);
  await h.settle();
  h.ready();
  h.chooseAudio('Japanese');
  h.ready();
  h.replay(first);
  assert.equal(first.homelab_external_audio, undefined, 'the old rendition is not attached to the new player');
  assert.equal(new URL(first.url).searchParams.get('audio'), String(japaneseAAC.Index), 'the known tracks start it in the later choice, not in the old one');
  assert.ok(!h.pending.some(request => request.url.includes('/probe')), 'metadata cached on replay');
  await h.settle();
  assert.equal(first.homelab_external_audio, undefined, 'the choice made in the later episode wins');
  assert.deepEqual(h.audioMenu().filter(item => item.selected).map(item => item.label), ['Japanese']);
  assert.equal(h.playlistUrls.at(-1), 'https://lampa.test/torrserver/gst/abc/master.m3u8?index=13&audio=0');
});

test('canRetry reports whether retryCurrent would restart this work, without side effects', async t => {
  const h = harness(t);
  const audio = h.context.Lampa.HomelabGstAudio;
  h.play();
  await h.probe(firstEpisode);
  const work = h.work();
  const url = work.url, requests = h.requests.length, loads = h.loads.length;
  assert.equal(audio.canRetry(work), true);
  assert.equal(audio.canRetry({ ...work }), false, 'another work object is not the playing one');
  assert.equal(audio.canRetry(null), false);
  assert.equal(work.url, url);
  assert.equal(h.requests.length, requests);
  assert.equal(h.loads.length, loads);
  assert.equal(work.homelab_retry_playback, undefined);
  h.destroy();
  assert.equal(audio.canRetry(work), false, 'a closed player cannot be retried');
  const external = harness(t, new Map([['player_torrent', JSON.stringify('vlc')]]));
  external.play();
  assert.equal(external.context.Lampa.HomelabGstAudio.canRetry(external.work()), false, 'an external player has no GST stream to retry');
});

// Second review round.

test('a slow torrent start keeps the remembered voice: the window counts from the first frame', async t => {
  const storage = new Map([['homelab_gst_track_preferences', JSON.stringify({ abc: { audio: { title: 'commentary', language: 'en', external: false } } })]]);
  const h = harness(t, storage);
  h.play(13, 'abc');
  h.clock(120000);
  await h.probe([japaneseAAC, commentary]);
  await h.settle();
  assert.equal(new URL(h.loads.at(-1)).searchParams.get('audio'), '1', 'no frame was shown yet, so the voice is applied');
});

test('Samsung AVPlay and Orsay players are left to Lampa', t => {
  for (const [platform, player] of [['tizen', 'tizen'], ['orsay', 'orsay']]) {
    const h = harness(t, new Map([['player', JSON.stringify(player)]]), { platform });
    h.play();
    assert.equal(h.work().torrent_hash, 'same-torrent');
    assert.equal(new URL(h.work().url).pathname, '/torrserver/gst/same-torrent/master.m3u8');
    assert.equal(h.requests.length, 0);
  }
  const html5 = harness(t, new Map([['player', JSON.stringify('inner')]]), { platform: 'tizen' });
  html5.play();
  assert.equal(new URL(html5.work().url).pathname, '/gst/start.m3u8', 'the HTML5 player on Tizen is taken over');
});

test('"run as" an external player leaves that play to Lampa', t => {
  const h = harness(t);
  h.context.Lampa.Player.runas('vlc');
  assert.deepEqual(h.runas, ['vlc'], 'Lampa still receives the choice');
  h.play();
  assert.equal(h.work().torrent_hash, 'same-torrent');
  assert.equal(new URL(h.work().url).pathname, '/torrserver/gst/same-torrent/master.m3u8');
  h.play(2);
  assert.equal(new URL(h.work().url).pathname, '/gst/start.m3u8', 'the choice applies to one play');
});

test('a taken-over play that ends in an external app gets the original URL back', t => {
  const h = harness(t);
  h.play(4);
  h.external();
  assert.equal(h.work().url, 'https://lampa.test/torrserver/gst/same-torrent/master.m3u8?index=4&audio=0');
  assert.equal(h.work().torrent_hash, 'same-torrent');
  assert.equal(h.work().homelab_torrent_hash, undefined);
});

test('an error while switching audio still lets the panel return focus', async t => {
  const h = harness(t);
  h.play();
  await h.probe(firstEpisode);
  const destroy = h.context.Lampa.PlayerVideo.destroy;
  h.context.Lampa.PlayerVideo.destroy = () => { throw new Error('player gone'); };
  assert.doesNotThrow(() => h.chooseAudio('Amediateka (Studio Band)'));
  h.context.Lampa.PlayerVideo.destroy = destroy;
  assert.ok(h.logs.some(event => event.e === 'audio-switch-failed'));
});

test('external audio fragments wait out a busy or restarting sidecar before failing', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  h.play(13, 'abc');
  await h.probe([japaneseAAC]);
  h.chooseAudio(externalLabel);
  await h.settle();
  const hls = h.createHls();
  const outcome = [];
  const loader = new hls.config.fLoader({});
  loader.load({ frag: { type: 'audio', sn: 3 } }, {}, { onSuccess: r => outcome.push(['ok', r.data]), onError: e => outcome.push(['error', e.code]) });
  h.loaderInstances.at(-1).callbacks.onError({ code: 503, text: 'preparing' }, {}, null, {});
  assert.deepEqual(outcome, []);
  h.fireTimer(2000);
  h.loaderInstances.at(-1).callbacks.onError({ code: 0, text: 'connection refused' }, {}, null, {});
  h.fireTimer(2000);
  h.loaderInstances.at(-1).callbacks.onSuccess({ data: 'segment' }, {}, {}, null);
  assert.deepEqual(outcome, [['ok', 'segment']]);
  const late = new hls.config.fLoader({});
  late.load({ frag: { type: 'audio', sn: 4 } }, {}, { onSuccess: () => outcome.push(['ok']), onError: e => outcome.push(['error', e.code]) });
  h.clock(61000);
  h.loaderInstances.at(-1).callbacks.onError({ code: 503 }, {}, null, {});
  assert.deepEqual(outcome.at(-1), ['error', 503], 'a sidecar that stays unavailable still fails');
  const missing = new hls.config.fLoader({});
  missing.load({ frag: { type: 'audio', sn: 5 } }, {}, { onSuccess: () => {}, onError: e => outcome.push(['error', e.code]) });
  h.loaderInstances.at(-1).callbacks.onError({ code: 404 }, {}, null, {});
  assert.deepEqual(outcome.at(-1), ['error', 404], 'a missing segment is not retried');
});

test('a refused retry leaves the work untouched', async t => {
  const h = harness(t);
  h.play();
  await h.probe(firstEpisode);
  h.begin(2);
  const work = h.work(), url = work.url;
  assert.equal(h.context.Lampa.HomelabGstAudio.retryCurrent(), false);
  assert.equal(work.url, url);
  assert.equal(work.homelab_retry_playback, undefined);
});

const episodes = (hash, files) => files.map(file => ({ title: `Серия ${file}`, url: `https://lampa.test/torrserver/stream/Show%20${file}.mkv?link=${hash}&index=${file}&play` }));
const gstEpisodes = (hash, files) => files.map(file => ({ title: `Серия ${file}`, torrent_hash: hash, url: `https://lampa.test/torrserver/gst/${hash}/master.m3u8?index=${file}&audio=0` }));
const warms = h => h.requests.filter(item => /\/warm$/.test(new URL(item.url).pathname)).map(item => [new URL(item.url).pathname + new URL(item.url).search, item.options.method]);
// Lampa reports the time about once a second of playback.
function playThrough(h, from, to, step = 1) {
  for (let time = from; time <= to; time += step) { h.clock(1000); h.timeupdate(time); }
}

test('the next episode is warmed once, after playback runs in its last seven minutes', async t => {
  const h = harness(t, new Map(), { playlist: episodes('ABC', [12, 13, 14]) });
  h.start(13, 'abc', true);
  await h.probe(firstEpisode);
  playThrough(h, 600, 620);
  assert.deepEqual(warms(h), [], 'the middle of the episode warms nothing');
  playThrough(h, 960, 979);
  assert.deepEqual(warms(h), [], 'more than seven minutes are left');
  playThrough(h, 981, 990);
  assert.deepEqual(warms(h), [], 'ten seconds have to play first');
  playThrough(h, 991, 1000);
  assert.deepEqual(warms(h), [['/homelab-media/abc/14/warm', 'POST']]);
  assert.ok(h.logs.some(event => event.e === 'warm-next' && event.next === 14));
  playThrough(h, 1001, 1300);
  assert.equal(warms(h).length, 1, 'once per episode');
  h.start(13, 'abc', true);
  await h.probe(firstEpisode);
  playThrough(h, 1225, 1300);
  assert.equal(warms(h).length, 1, 'a reopened episode does not warm the same file again');
});

test('the next episode starts in the remembered voice when its tracks were probed in time', async t => {
  const h = harness(t, new Map(), { playlist: episodes('abc', [13, 14]) });
  h.start(13, 'abc', true);
  await h.probe(firstEpisode);
  h.chooseAudio('Amediateka (Studio Band)'); h.ready();
  playThrough(h, 981, 1025); await h.settle();
  assert.match(new URL(h.pending.find(item => /probe$/.test(new URL(item.url).pathname)).url).searchParams.get('link'), /index=14/);
  await h.probe(reorderedEpisode); await h.settle();
  h.start(14, 'abc', true);
  assert.equal(new URL(h.work().url).searchParams.get('audio'), '2', 'its index in the next file');
  const loads = h.loads.length;
  await h.settle(); h.ready();
  assert.equal(h.loads.length, loads, 'nothing is loaded twice');
  assert.ok(!h.logs.some(event => event.e === 'audio-switch' && event.auto));
  h.timeupdate(42.5); h.destroy();
  const stop = h.logs.filter(event => event.e === 'play-stop').at(-1);
  assert.equal(stop.at, 42.5); assert.ok(stop.start >= 0);
});

test('a pause, a seek or a scrub near the end warms nothing', async t => {
  const h = harness(t, new Map(), { playlist: episodes('abc', [13, 14]) });
  h.start(13, 'abc', true);
  await h.probe(firstEpisode);
  h.video().paused = true;
  playThrough(h, 1225, 1300);
  h.video().paused = false;
  playThrough(h, 1000, 1390, 5);
  h.video().seeking = true;
  playThrough(h, 1225, 1300);
  assert.deepEqual(warms(h), []);
});

test('only another file of the same torrent is warmed, and not on a metered connection', async t => {
  const cases = [
    [{ playlist: episodes('abc', [12, 13]) }, 'the last episode has no next one'],
    [{ playlist: [...episodes('abc', [13]), ...episodes('other', [14])] }, 'another torrent'],
    [{ playlist: [...episodes('abc', [13]), { title: 'online', url: 'https://example.test/video.mp4' }] }, 'not a torrent file'],
    [{ playlist: episodes('abc', [13, 14]), connection: { saveData: true } }, 'data saver'],
    [{ playlist: episodes('abc', [13, 14]), connection: { type: 'cellular' } }, 'cellular'],
  ];
  for (const [options, message] of cases) {
    const h = harness(t, new Map(), options);
    h.start(13, 'abc', true);
    await h.probe(firstEpisode);
    playThrough(h, 1225, 1300);
    assert.deepEqual(warms(h), [], message);
  }
});

test('from the second episode on, the playlist item being played warms the next one', async t => {
  const playlist = gstEpisodes('abc', [13, 14, 15]);
  const h = harness(t, new Map(), { playlist });
  h.replay(playlist[0]);
  await h.probe(firstEpisode);
  playThrough(h, 1225, 1300);
  h.replay(playlist[1]);
  await h.probe(firstEpisode);
  assert.ok(!playlist[1].torrent_hash && /\/gst\/start\.m3u8$/.test(new URL(playlist[1].url).pathname), 'the item went through create');
  playThrough(h, 1225, 1300);
  assert.deepEqual(warms(h), [['/homelab-media/abc/14/warm', 'POST'], ['/homelab-media/abc/15/warm', 'POST']]);
});

test('the first episode finds its playlist position by the URL Lampa listed', async t => {
  // The same file listed twice: only the source URL tells which item plays.
  const playlist = [
    { title: 'Серия 13 (stream)', url: 'https://lampa.test/torrserver/stream/Show.mkv?link=abc&index=13&play' },
    ...gstEpisodes('abc', [16, 13, 15]),
  ];
  const h = harness(t, new Map(), { playlist });
  h.start(13, 'abc', true);
  await h.probe(firstEpisode);
  playThrough(h, 1225, 1300);
  assert.deepEqual(warms(h), [['/homelab-media/abc/15/warm', 'POST']]);
});

test('the voice-over being played is named so the sidecar probes only its file', async t => {
  const h = harness(t, new Map(), { playlist: gstEpisodes('abc', [13, 14]) });
  h.start(13, 'abc', true);
  await h.probe(firstEpisode);
  h.work().homelab_external_audio = { key: '7:0' };
  playThrough(h, 1225, 1300);
  assert.deepEqual(warms(h), [['/homelab-media/abc/14/warm?voice=7', 'POST']]);
});

test('a short video, an unknown duration or another playdata warms nothing', async t => {
  const h = harness(t, new Map(), { playlist: episodes('abc', [13, 14]) });
  h.start(13, 'abc', true);
  await h.probe(firstEpisode);
  h.video().duration = 200;
  playThrough(h, 30, 99);
  assert.deepEqual(warms(h), [], 'the first half of a short video is not its end');
  h.video().duration = Infinity;
  playThrough(h, 1225, 1300);
  h.video().duration = NaN;
  playThrough(h, 1225, 1300);
  h.video().duration = 1400;
  const work = h.work();
  h.setPlaydata({ ...work });
  playThrough(h, 1225, 1300);
  assert.deepEqual(warms(h), []);
  h.setPlaydata(work);
  playThrough(h, 1225, 1300);
  assert.equal(warms(h).length, 1, 'the same playback still warms');
});

test('a growing EVENT playlist duration warms nothing until it stops changing', async t => {
  const h = harness(t, new Map(), { playlist: episodes('abc', [13, 14]) });
  h.start(13, 'abc', true);
  await h.probe(firstEpisode);
  // GST encodes ahead: the playlist always ends a few minutes past playback.
  for (let time = 600; time <= 1000; time++) {
    h.video().duration = time + 300;
    h.clock(1000);
    h.timeupdate(time);
  }
  assert.deepEqual(warms(h), [], 'a duration still growing is not the end of the episode');
  h.video().duration = 1400;
  playThrough(h, 1001, 1025);
  assert.deepEqual(warms(h), [], 'the final duration has to hold for 30 seconds first');
  playThrough(h, 1026, 1060);
  assert.deepEqual(warms(h), [['/homelab-media/abc/14/warm', 'POST']]);
});

test('a busy sidecar is asked once more after 30 seconds, a failed warm is not remembered', async t => {
  const h = harness(t, new Map(), { playlist: episodes('abc', [13, 14]), warm: [429, 503] });
  h.start(13, 'abc', true);
  await h.probe(firstEpisode);
  playThrough(h, 1000, 1045);
  await h.settle();
  assert.equal(warms(h).length, 1);
  playThrough(h, 1046, 1070);
  await h.settle();
  assert.equal(warms(h).length, 1, 'no retry within 30 seconds of a 429');
  playThrough(h, 1071, 1080);
  await h.settle();
  assert.equal(warms(h).length, 2, 'one retry after the wait');
  playThrough(h, 1081, 1300);
  await h.settle();
  assert.equal(warms(h).length, 2, 'it gives up after the retry');
  assert.ok(h.logs.some(event => event.e === 'warm-failed' && event.status === 429));
  // Neither attempt warmed the file, so a reopened episode asks again.
  h.start(13, 'abc', true);
  await h.probe(firstEpisode); // The five-minute cache expired during playback.
  playThrough(h, 1000, 1045);
  await h.settle();
  assert.equal(warms(h).length, 3);
  h.start(13, 'abc', true);
  assert.ok(!h.pending.some(request => request.url.includes('/probe')), 'metadata cache is independent of warm attempts');
  playThrough(h, 1000, 1100);
  await h.settle();
  assert.equal(warms(h).length, 3, 'a warmed file is not asked for again');
});

test('a network failure or a 5xx is retried once, a refusal is not', async t => {
  const failing = harness(t, new Map(), { playlist: episodes('abc', [13, 14]), warm: ['network', 'network'] });
  failing.start(13, 'abc', true);
  await failing.probe(firstEpisode);
  playThrough(failing, 1000, 1300);
  await failing.settle();
  playThrough(failing, 1301, 1390);
  await failing.settle();
  assert.equal(warms(failing).length, 2);
  const refused = harness(t, new Map(), { playlist: episodes('abc', [13, 14]), warm: [403] });
  refused.start(13, 'abc', true);
  await refused.probe(firstEpisode);
  playThrough(refused, 1000, 1300);
  await refused.settle();
  assert.equal(warms(refused).length, 1);
});

// A Lampa Select item as the plugin's onDraw sees it: the template's title
// line, and a details line only when the plugin adds one.
function menuItem() {
  let title = '', line = null;
  return {
    find: selector => selector === '.selectbox-item__title' ? { length: 1, text(value) { title = value; } }
      : line ? { length: 1, text(value) { line.textContent = value; } } : { length: 0 },
    append(child) { line = child; },
    title: () => title, details: () => line && line.textContent,
  };
}
function draw(item) { const node = menuItem(); item.onDraw(node, item); return node; }

test('audio menu items read as voices with small details, not raw names', async t => {
  const files = [
    { ...anilibria, file: 2, title: 'Rus_MVO_LostFilm.mka', codec: 'eac3', channels: 6 },
    { ...anilibria, file: 3, title: 'Sound / RUS / AniDub', location: 'Sound / RUS / AniDub', codec: 'aac' },
    { ...anilibria, file: 4, title: 'Dub [Невафильм]', codec: 'ac3', channels: 6 },
  ];
  const h = harness(t, new Map(), { external: files });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC, { Type: 'audio', Index: 1, Title: '', Language: '', Channels: 2 }]);
  await h.task('301');
  const shown = h.audioMenu().map(item => { const node = draw(item); return [node.title(), node.details()]; });
  assert.deepEqual(shown, [
    ['Многоголосая — LostFilm', 'Русский · 5.1 · E-AC3 · внешняя'],
    ['AniDub', 'Русский · стерео · AAC · внешняя'],
    ['Дубляж — Невафильм', 'Русский · 5.1 · AC3 · внешняя'],
    ['Дорожка 2', 'стерео · встроенная'],
    ['Японский', 'стерео · AAC · встроенная'],
  ]);
  assert.ok(h.audioMenu().every(item => !/\.mka|_/.test(draw(item).title())));
});

test('an external voice being prepared says so in the open menu, the remembered one is starred', async t => {
  const h = harness(t, new Map(), { external: [anilibria], rendition: [503] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  h.chooseAudio(externalLabel);
  await h.settle();
  const voice = h.audioMenu().find(item => item.external);
  const node = draw(voice);
  assert.equal(node.details(), 'готовится… · ★ для сериала · Русский · стерео · AAC · внешняя');
  h.clock(4000);
  h.fireTimer(2000);
  assert.match(node.details(), /^готовится… 4 с · /, 'the drawn item follows the preparation');
  await h.settle();
  assert.equal(node.details(), '★ для сериала · Русский · стерео · AAC · внешняя', 'ready, switched');
  assert.equal(draw(h.audioMenu().find(item => !item.external)).details(), 'стерео · AAC · встроенная');
});

test('a failed preparation is shown on its item until it is chosen again', async t => {
  const h = harness(t, new Map(), { external: [anilibria], rendition: [502] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  h.chooseAudio(externalLabel);
  await h.settle();
  assert.match(draw(h.audioMenu().find(item => item.external)).details(), /^не загрузилась — выберите ещё раз · /);
});

test('the remembered voice is applied with one short notice', async t => {
  const storage = new Map([['homelab_gst_track_preferences', JSON.stringify({ abc: { audio: { title: 'commentary', language: 'en', external: false } } })]]);
  const h = harness(t, storage, { playlist: episodes('abc', [13, 14]) });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC, commentary]);
  await h.settle();
  assert.equal(h.audioIndex(), 1);
  assert.deepEqual(h.notices, ['Озвучка: Commentary — как в прошлой серии']);
  assert.equal(h.audioMenu()[0].label, 'Commentary', 'the remembered voice leads the menu');
  h.ready();
  h.chooseAudio('Japanese');
  h.ready();
  h.chooseAudio('Commentary');
  assert.equal(h.notices.length, 1, 'a manual choice brings no notice');
});

test('falling back to the embedded audio is announced once per voice', async t => {
  const h = harness(t, new Map(), { external: [anilibria] });
  h.play(13, 'abc');
  await h.probe([japaneseAAC]);
  await h.task('301');
  for (let i = 0; i < 2; i++) {
    h.chooseAudio(externalLabel);
    await h.settle();
    h.ready();
    const hls = h.createHls();
    hls.on('error', () => {});
    hls.trigger('error', { type: 'networkError', details: 'fragLoadError', fatal: true, frag: { type: 'audio', sn: 4 }, response: { code: 502 } });
    h.fireTimer(0);
    h.ready();
  }
  assert.equal(h.notices.filter(text => /включена встроенная/.test(text)).length, 1);
});

test('the subtitle menu starts with «Выкл.» and tells drawn and plain tracks apart', async t => {
  const h = harness(t, new Map(), { ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.settle();
  h.emitSubtitles([track('subtitle', 0, 'Russian Forced'), track('subtitle', 1, 'English SDH', 'en')], false, true);
  await h.settle();
  const items = h.subtitleItems();
  assert.equal(items[0].index, -1);
  assert.equal(items[0].title, 'Выкл.');
  assert.equal(items[0].selected, true, 'nothing on screen: «Выкл.» is the current choice');
  const shown = items.slice(1).map(item => { const node = draw(item); return [node.title(), node.details()]; });
  assert.deepEqual(shown, [
    ['Русские', 'надписи · встроенные'],
    ['Английские', 'полные, для слабослышащих · встроенные'],
    ['YakuSub Studio', 'полные · ASS со стилями · внешние'],
    ['YakuSub Studio', 'надписи · ASS со стилями · внешние'],
  ]);
  h.chooseSubtitle('YakuSub Studio: полные (внешние)');
  assert.equal(items[0].selected, false);
  assert.equal(items[0].mode, 'disabled', '«Выкл.» never becomes a track');
  assert.match(draw(h.subtitleList().find(item => item.label === 'YakuSub Studio: полные (внешние)')).details(), /★ для сериала/);
  h.chooseSubtitle(null);
  assert.equal(items[0].selected, true);
});

test('the seconds of a preparation count once a second while its item is on screen', async t => {
  const h = harness(t, new Map(), { external: [anilibria], rendition: [503, 503] });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  h.chooseAudio(externalLabel);
  await h.settle();
  const node = draw(h.audioMenu().find(item => item.external));
  node[0] = {};
  const shown = [];
  for (let i = 0; i < 3; i++) {
    h.clock(1000);
    h.fireTimer(1000);
    shown.push(node.details().split(' · ')[0]);
  }
  assert.deepEqual(shown, ['готовится…', 'готовится… 2 с', 'готовится… 3 с']);
  // The menu closed: the item left the page, so the count stops.
  h.context.window.document = { documentElement: { contains: () => false } };
  h.clock(1000);
  h.fireTimer(1000);
  assert.ok(![...h.timers.values()].some(timer => timer.delay === 1000), 'no tick for a closed menu');
});

test('a list the panel keeps after playback carries no menu items or hooks of that play', async t => {
  const h = harness(t, new Map(), { external: [anilibria], ass: assLookup, raw: { 25: new TextEncoder().encode(assText) } });
  h.start(13, 'abc', true);
  await h.probe([japaneseAAC]);
  await h.task('301');
  h.emitSubtitles(firstEpisode);
  await h.settle();
  const kept = h.subtitleItems();
  const tracks = h.audioMenu();
  assert.equal(kept[0].index, -1);
  assert.ok(kept.every(item => item.index === -1 || typeof item.onDraw === 'function'));
  h.destroy();
  assert.deepEqual(Array.from(kept, item => item.label), ['надписи', 'English', 'Russian'], 'only the stream\'s own tracks stay');
  assert.ok(kept.every(item => item.onDraw === undefined && item.homelabItem === undefined));
  assert.ok(tracks.every(item => item.onDraw === undefined));
});

function onlineHls(h) {
  h.setPlaydata({url: 'https://lampa.test/lite/phantom/video.m3u8?id=1'});
  const hls = h.createHls(), errors = [];
  hls.on('error', (name, error) => errors.push(error));
  return {hls, errors};
}
const ONLINE_DELAYS = [2000, 4000, 6000, 8000, 10000, 12000, 14000, 15000, 15000, 15000, 15000, 15000];
const fragError = (code, type = 'main') => ({type: 'networkError', details: 'fragLoadError', fatal: true, frag: {type, sn: 7}, response: {code}});

test('an online stream through this Lampac waits out a server restart instead of failing at once', t => {
  const h = harness(t), {hls, errors} = onlineHls(h);
  hls.trigger('fragBuffered', {frag: {type: 'main', sn: 1}});
  for (const delay of ONLINE_DELAYS) { hls.trigger('error', fragError(502)); h.fireTimer(delay); }
  assert.equal(errors.length, 0, 'the retries stay quiet');
  assert.equal(hls.stops, 0);
  hls.trigger('error', fragError(502));
  assert.equal(errors.length, 1, 'then the error reaches the player');
});

test('a source that never showed a picture fails after two attempts, so Lampa can try its reserve', t => {
  const h = harness(t), {hls, errors} = onlineHls(h);
  for (const delay of [2000, 4000]) { hls.trigger('error', fragError(502)); h.fireTimer(delay); }
  hls.trigger('error', fragError(502));
  assert.equal(errors.length, 1);
  assert.throws(() => h.fireTimer(150000), /timer 150000 is scheduled/);
});

test('a refused link cancels a pending online restart and its deadline', t => {
  const h = harness(t), {hls, errors} = onlineHls(h);
  hls.trigger('error', fragError(502));
  hls.trigger('error', fragError(403));
  assert.equal(errors.length, 1);
  assert.throws(() => h.fireTimer(2000), /timer 2000 is scheduled/);
  assert.throws(() => h.fireTimer(150000), /timer 150000 is scheduled/);
});

test('a late online outage after an initial refusal cannot restart the failed instance', t => {
  const h = harness(t), {hls, errors} = onlineHls(h);
  const phases = [];
  h.context.Lampa.HomelabGstAudio.subscribe(event => phases.push(event.type));
  hls.trigger('error', fragError(403));
  assert.equal(errors.length, 1);
  hls.trigger('error', fragError(502));
  assert.throws(() => h.fireTimer(2000), /timer 2000 is scheduled/);
  assert.throws(() => h.fireTimer(150000), /timer 150000 is scheduled/);
  assert.deepEqual(errors.map(error => error.response.code), [403, 502]);
  assert.deepEqual(phases, [], 'Lampa handles the refusal without a recovery phase');
});

test('one wall-clock deadline ends an online outage whatever hls.js retries inside each attempt', t => {
  const h = harness(t), {hls, errors} = onlineHls(h);
  hls.trigger('fragBuffered', {frag: {type: 'main', sn: 1}});
  hls.trigger('error', fragError(503)); h.fireTimer(2000);
  h.fireTimer(150000);
  assert.equal(errors.length, 1); assert.equal(errors[0].fatal, true); assert.equal(hls.stops, 1);
  hls.trigger('error', fragError(503));
  assert.equal(errors.length, 2, 'nothing is retried after the deadline');
});

test('a buffered fragment after a restart starts the count and the deadline again', t => {
  const h = harness(t), {hls, errors} = onlineHls(h);
  hls.trigger('fragBuffered', {frag: {type: 'main', sn: 1}});
  for (const delay of [2000, 4000, 6000]) { hls.trigger('error', fragError(503)); h.fireTimer(delay); }
  hls.trigger('fragBuffered', {frag: {type: 'main', sn: 8}});
  assert.throws(() => h.fireTimer(150000), /timer 150000 is scheduled/);
  hls.trigger('error', fragError(503)); h.fireTimer(2000);
  assert.equal(errors.length, 0);
});

test('an audio rendition cut by the same outage is retried too', t => {
  const h = harness(t), {hls, errors} = onlineHls(h);
  hls.trigger('fragBuffered', {frag: {type: 'main', sn: 1}});
  hls.trigger('error', fragError(502, 'audio')); h.fireTimer(2000);
  assert.equal(errors.length, 0);
  // The picture is buffered already, so no main fragment follows.
  hls.trigger('fragBuffered', {frag: {type: 'audio', sn: 8}});
  assert.throws(() => h.fireTimer(150000), /timer 150000 is scheduled/);
});

test('audio alone does not prove that a broken picture is back', t => {
  const h = harness(t), {hls, errors} = onlineHls(h);
  hls.trigger('fragBuffered', {frag: {type: 'main', sn: 1}});
  hls.trigger('error', fragError(502)); h.fireTimer(2000);
  hls.trigger('fragBuffered', {frag: {type: 'audio', sn: 8}});
  h.fireTimer(150000);
  assert.equal(errors.length, 1);
});

test('the online deadline waits while a paused video has frames ahead', t => {
  const h = harness(t), {hls, errors} = onlineHls(h);
  hls.trigger('fragBuffered', {frag: {type: 'main', sn: 1}});
  hls.trigger('error', fragError(502)); h.fireTimer(2000);
  hls.media = {paused: true, currentTime: 10, buffered: {length: 1, start: () => 0, end: () => 40}};
  h.fireTimer(150000);
  assert.equal(errors.length, 0);
  hls.media.paused = false;
  h.fireTimer(150000);
  assert.equal(errors.length, 1);
});

test('a 404 after the outage resolves the stream again: links kept in Lampac memory are gone', t => {
  const h = harness(t), {hls, errors} = onlineHls(h);
  hls.trigger('fragBuffered', {frag: {type: 'main', sn: 1}});
  hls.trigger('error', fragError(0)); h.fireTimer(2000);
  hls.trigger('error', fragError(404)); h.fireTimer(4000);
  assert.equal(errors.length, 0);
  assert.deepEqual(hls.sources, ['https://lampa.test/lite/phantom/video.m3u8?id=1']);
  hls.trigger('fragBuffered', {frag: {type: 'main', sn: 8}});
  hls.trigger('error', fragError(404));
  assert.equal(errors.length, 1, 'with the stream back, a 404 is an expired link');
});

test('online streams outside this Lampac and refused links keep Lampa\'s own handling', t => {
  const h = harness(t);
  h.setPlaydata({url: 'https://cdn.example/video.m3u8'});
  const foreign = h.createHls(), errors = [];
  foreign.on('error', (name, error) => errors.push(error));
  foreign.trigger('error', fragError(502));
  assert.equal(errors.length, 1);
  h.setPlaydata({url: 'https://lampa.test/proxy/abc/video.m3u8'});
  const own = h.createHls();
  own.on('error', (name, error) => errors.push(error));
  own.trigger('fragBuffered', {frag: {type: 'main', sn: 1}});
  own.trigger('error', fragError(403));
  assert.equal(errors.length, 2);
});

test('fragment resumes do not use up the reloads a later 404 needs', t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  const hls = h.createHls(), errors = [];
  hls.on('error', (name, error) => errors.push(error));
  for (const delay of [2000, 4000, 6000, 8000, 10000]) { hls.trigger('error', fragError(502)); h.fireTimer(delay); }
  hls.trigger('error', fragError(404)); h.fireTimer(12000);
  assert.equal(errors.length, 0);
  assert.equal(hls.sources.length, 1, 'the 404 reloads the GST task');
});

test('a torrent stream resumes fragment loads for about two minutes before failing', t => {
  const h = harness(t);
  h.start(1, 'same-torrent', true);
  const hls = h.createHls(), errors = [];
  hls.on('error', (name, error) => errors.push(error));
  const error = {type: 'networkError', details: 'fragLoadError', fatal: true, frag: {type: 'main', sn: 3}, response: {code: 502}};
  for (const delay of [2000, 4000, 6000, 8000, 10000, 12000, 14000, 15000, 15000, 15000, 15000, 15000]) { hls.trigger('error', {...error}); h.fireTimer(delay); }
  assert.equal(errors.length, 0);
  assert.equal(hls.sources.length, 0, 'fragment errors resume loading without a new GST task');
  hls.trigger('error', {...error});
  assert.equal(errors.length, 1);
});

test('dash.js that loads after the plugin is prepared when a title starts', t => {
  const h = harness(t), MediaPlayer = () => ({create: () => ({})});
  h.context.window.dashjs = {MediaPlayer};
  h.start(1, 'same-torrent', true);
  assert.notEqual(h.context.window.dashjs.MediaPlayer, MediaPlayer);
});

test('an HLS stream keeps a fixed level for the next episode and goes back to automatic through nextLevel', t => {
  const h = harness(t), save = () => ({...h.context.Lampa.PlayerVideo.saveParams()});
  h.setPlaydata({url: 'https://cdn.example/1.m3u8'});
  const hls = h.createHls(); hls.currentLevel = 0;
  Object.defineProperty(hls, 'autoLevelEnabled', {get: () => hls.nextLevel === -1});
  assert.deepEqual(save(), {track: 1, level: 0});
  const levels = [{title: '240p'}, {title: '1080p'}], select = {items: levels, onSelect() {}};
  h.context.Lampa.PlayerVideo.listener.send('levels', {levels, current: '240p'});
  h.context.Lampa.Select.listener.send('preshow', {active: select});
  select.onSelect(select.items[0]);
  assert.equal(hls.nextLevel, -1); assert.deepEqual(save(), {track: 1});
  h.setPlaydata({url: 'https://cdn.example/2.mpd'});
  assert.deepEqual(save(), {track: 1, level: 0}, 'an earlier title does not decide for this one');
});

test('an online stream tells the quality log which variant it plays', t => {
  const h = harness(t), work = {url: 'https://lampa.test/lite/phantom/video.m3u8?id=1'};
  h.setPlaydata(work); const hls = h.createHls();
  hls.levels = [{height: 480}, {height: 1080}, {height: 720}]; hls.currentLevel = 0;
  assert.deepEqual({...work.homelab_levels()}, {top: 1080, current: 480});
  assert.equal(Object.keys(work).includes('homelab_levels'), false, 'kept out of saved play data');
});

test('a closed stream leaves its last answers on the play data but not the hls.js instance', t => {
  const h = harness(t), hash = 'a'.repeat(40);
  for (const [name, work] of [['homelab_levels', {url: 'https://lampa.test/lite/phantom/video.m3u8?id=1'}],
    ['homelab_hls_trail', {url: 'https://lampa.test/gst/1/master.m3u8', torrent_hash: hash}]]) {
    h.setPlaydata(work); const hls = h.createHls(); let reads = 0;
    assert.equal(hls.config.backBufferLength, 30, 'played video is not kept without limit');
    Object.defineProperty(hls, name === 'homelab_levels' ? 'levels' : 'startPosition', {get: () => { reads++; return name === 'homelab_levels' ? [{height: 1080}] : 5; }});
    hls.currentLevel = 0; const live = {...work[name]()};
    hls.destroy(); const after = reads;
    assert.deepEqual({...work[name]()}, live);
    assert.equal(reads, after, name + ' no longer asks the closed stream');
  }
});


const onlineVtt = '[Script Info]\n; homelab: converted from plain text\nScriptType: v4.00+\n\n[V4+ Styles]\nStyle: Default,Arial,16,&H00FFFFFF\n\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Привет\n';
const onlineSubs = [
  {label: 'Рус. форсированные - 1', url: 'https://lampa.test/proxy/forced.vtt'},
  {label: 'Рус. полные - 2', url: 'https://lampa.test/proxy/full.vtt'},
  {label: 'Eng. full - 3', url: 'https://cdn.example/en.vtt'}
];

test('an online source keeps its subtitle files from Lampa and lists them as drawn tracks', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), {online: {'https://lampa.test/proxy/full.vtt': new TextEncoder().encode(onlineVtt)}});
  const work = h.playOnline({subtitles: onlineSubs, card: {id: 7}});
  await h.settle();
  assert.equal(work.subtitles, undefined, 'Lampa does not draw them as plain text too');
  assert.deepEqual(h.subtitleMenu(), ['Русские: надписи', 'Русские: полные', 'Английские: полные']);
  assert.equal(h.subtitleTitle(), null, 'nothing starts without a reason');
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  const request = h.requests.find(item => new URL(item.url).pathname === '/homelab-media/online/subtitle');
  assert.equal(new URL(request.url).searchParams.get('url'), 'https://lampa.test/proxy/full.vtt');
  assert.equal(request.options.headers['X-Homelab-Subtitles'], '1');
  assert.equal(FakeAss.instances.length, 1);
  assert.match(FakeAss.instances[0].options.subContent, /^Style: Default,Arial,17,/m, 'converted text follows Lampa subtitle settings');
});

test('an online choice returns on the next episode of the same title', async t => {
  FakeAss.instances.length = 0;
  const files = {'https://lampa.test/proxy/full.vtt': new TextEncoder().encode(onlineVtt)};
  const h = harness(t, new Map(), {online: files});
  h.playOnline({subtitles: onlineSubs, card: {id: 7}});
  await h.settle();
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  h.playOnline({subtitles: onlineSubs, card: {id: 7}});
  await h.settle();
  assert.equal(h.subtitleTitle(), 'Русские: полные');
  assert.equal(FakeAss.instances.length, 2);
});

test('a subtitled voice starts its full Russian track', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), {online: {'https://lampa.test/proxy/full.vtt': new TextEncoder().encode(onlineVtt)}});
  h.playOnline({subtitles: onlineSubs, card: {id: 8}, homelab_online: {provider: 'aladin', voice: 'Субтитры'}});
  await h.settle();
  assert.equal(h.subtitleTitle(), 'Русские: полные');
});

test('a refused online file goes back to Lampa and shows as text', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), {online: {}});
  h.playOnline({subtitles: onlineSubs, card: {id: 9}});
  await h.settle();
  h.chooseSubtitle('Английские: полные');
  await h.settle();
  assert.deepEqual(h.notices, ['Субтитры показаны простым текстом']);
  assert.equal(h.nativeShowing(), 'https://cdn.example/en.vtt', 'Lampa draws the same file itself');
  assert.deepEqual(h.subtitleMenu(), onlineSubs.map(sub => sub.label), 'its own items replace the drawn ones');
});

test('an external player and a torrent keep their subtitle files', t => {
  const h = harness(t);
  assert.deepEqual(h.playExternal({subtitles: onlineSubs}).subtitles, onlineSubs);
  const torrent = h.playOnline({subtitles: onlineSubs, torrent_hash: 'abc', url: 'https://lampa.test/stream/x.mkv?link=abc&index=1&play'});
  assert.deepEqual(torrent.subtitles, onlineSubs);
});

test('drawn online subtitles follow a new video element after a quality switch', async t => {
  FakeAss.instances.length = 0;
  const h = harness(t, new Map(), {online: {'https://lampa.test/proxy/full.vtt': new TextEncoder().encode(onlineVtt)}});
  h.playOnline({subtitles: onlineSubs, card: {id: 10}});
  await h.settle();
  h.chooseSubtitle('Русские: полные');
  await h.settle();
  h.replaceVideoElement();
  h.firstFrame();
  await h.settle();
  assert.equal(FakeAss.instances.length, 2);
  assert.equal(FakeAss.instances[1].options.video, h.video());
  assert.ok(FakeAss.instances[0].destroyed);
});

test('a torrent started before Lampa checked GST still plays through it', t => {
  const storage = new Map([['torrserver_gts', 'true']]);
  const h = harness(t, storage);
  const work = h.playOnline({torrent_hash: 'abc', url: 'https://lampa.test/torrserver/stream/Show.mkv?link=abc&index=3&play'}, false);
  const url = new URL(work.url);
  assert.equal(url.pathname, '/gst/start.m3u8');
  assert.equal(new URL(url.searchParams.get('link')).searchParams.get('index'), '3');
  assert.equal(work.homelab_torrent_hash, 'abc');
  const off = harness(t);
  const plain = off.playOnline({torrent_hash: 'abc', url: 'https://lampa.test/torrserver/stream/Show.mkv?link=abc&index=3&play'}, false);
  assert.equal(new URL(plain.url).pathname, '/torrserver/stream/Show.mkv', 'transcoding off keeps the stream');
});

test('GST timeout leaves external voices, independent embedded subtitles and retry available', async t => {
  const h = harness(t, new Map(), {external: [anilibria, anilibria, {...anilibria, file: 2, title: 'Second'}], embedded: embeddedLookup});
  h.play(13, 'abc');
  await h.settle();
  assert.deepEqual(h.audioMenu().map(item => item.label), [externalLabel, 'Second (внешняя)']);
  const lookup = h.requests.find(item => item.url.endsWith('/embedded'));
  assert.ok(lookup);
  h.fireTimer(90000);
  await h.settle();
  assert.equal(lookup.options.signal.aborted, false);
  assert.equal(h.audioMenu().length, 2);
  assert.equal(h.context.Lampa.HomelabGstAudio.retryTracks(h.work()), true);
  await h.probe([japaneseAAC, japaneseAAC]);
  assert.equal(h.audioMenu().length, 3);
  assert.equal(h.requests.filter(item => item.url.endsWith('/tracks')).length, 1);
});

test('completed metadata cache reuses the same file only and never shares mutable track objects', async t => {
  const h = harness(t, new Map(), {external: [anilibria], embedded: {renderer: '/r/', subtitles: []}});
  h.play(13, 'abc');
  await h.probe(firstEpisode);
  const external = h.audioMenu().find(item => item.external);
  external.ready = true;
  h.play(13, 'abc');
  await h.settle();
  assert.equal(h.audioMenu().length, 4);
  assert.ok(!h.audioMenu().find(item => item.external).ready);
  for (const endpoint of ['probe', 'tracks', 'embedded']) {
    assert.equal(h.requests.filter(item => item.url.endsWith('/' + endpoint) || item.url.includes('/' + endpoint + '?')).length, 1);
  }
  h.play(14, 'abc');
  await h.probe(reorderedEpisode);
  assert.equal(h.audioMenu().find(item => item.index === 0).label, 'Japanese');
});

for (const error of ['media', 'HLS deadline', 'HLS fatal']) {
  test('a failed voice change returns once to the last playing track after ' + error, async t => {
    const h = harness(t);
    h.play();
    await h.probe(firstEpisode);
    const audio = h.context.Lampa.HomelabGstAudio;
    Object.assign(h.video(), {currentTime: 37, paused: true, muted: true, volume: .2, playbackRate: 1.5});
    h.chooseAudio('Amediateka (Studio Band)');
    h.chooseAudio('Japanese');
    assert.equal(audio.switching(h.work()), true);
    if (error === 'media') h.video().fire('error');
    else {
      const hls = h.createHls();
      hls.on('error', () => assert.fail('avoid application fallback during rollback'));
      if (error === 'HLS deadline') { hls.trigger('manifestLoading'); h.fireTimer(180000); }
      else hls.trigger('error', {fatal: true, details: 'manifestParsingError'});
    }
    h.fireTimer(0);
    assert.equal(h.audioIndex(), 0);
    assert.equal(h.loads.length, 3);
    h.ready();
    assert.equal(audio.switching(h.work()), false);
    assert.equal(h.video().currentTime, 37);
    assert.equal(h.video().paused, true);
    assert.equal(h.video().muted, true);
    assert.equal(h.video().volume, .2);
    assert.equal(h.video().playbackRate, 1.5);
    assert.equal(h.work().homelab_track_preferences.audio.title, 'dream cast');
  });
}

test('failed rollback offers a manual retry or another voice without restarting again', async t => {
  const h = harness(t);
  h.play();
  await h.probe(firstEpisode);
  h.video().currentTime = 37;
  h.chooseAudio('Japanese');
  h.video().fire('error');
  h.fireTimer(0);
  h.video().fire('error');
  assert.equal(h.loads.length, 2);
  assert.ok(![...h.timers.values()].some(timer => timer.delay === 0));
  assert.match(h.notices.at(-1), /повторите.*выберите/i);
  h.chooseAudio('Amediateka (Studio Band)');
  h.ready();
  assert.equal(h.video().currentTime, 37);
});

test('closing playback before queued rollback cancels the restart', async t => {
  const h = harness(t);
  h.play();
  await h.probe(firstEpisode);
  h.chooseAudio('Japanese');
  h.video().fire('error');
  assert.ok([...h.timers.values()].some(timer => timer.delay === 0));
  h.destroy();
  assert.equal(h.loads.length, 1);
  assert.ok(![...h.timers.values()].some(timer => timer.delay === 0));
});

test('audio and subtitle settings keep the profile that started playback', async t => {
  const h = harness(t);
  const a = new Map(), b = new Map();
  let current = a;
  h.context.window.HomelabSync = {preferences: {bind() {
    const store = current;
    return {get: (key, fallback) => store.get(key) || fallback, set: (key, value) => store.set(key, value)};
  }}};
  h.begin(13, 'abc');
  current = b; // even a profile switch during preroll must not reassign the playing session
  h.context.Lampa.Player.listener.send('ready', h.work());
  await h.probe(firstEpisode);
  h.chooseAudio('Japanese');
  h.ready();
  h.emitSubtitles(firstEpisode);
  h.chooseSubtitle('Russian');
  const key = 'homelab_gst_track_preferences';
  assert.equal(a.get(key).abc.audio.title, 'japanese');
  assert.equal(a.get(key).abc.subtitles.title, 'russian');
  assert.equal(b.size, 0);
  assert.equal(h.storage.has(key), false);
});

test('open audio menu keeps the focused node and adds late tracks without closing', async t => {
  const h = harness(t, new Map(), {external: [anilibria], embedded: embeddedLookup});
  h.play();
  await h.settle();
  const menu = h.openMenu();
  const first = menu.visible()[0];
  first.trigger('hover:focus');
  await h.probe(firstEpisode);
  assert.equal(menu.visible().length, 4);
  assert.equal(menu.focus.at(-1), first);
  menu.visible().at(-1).trigger('hover:enter');
  assert.equal(menu.selected[0].label, 'Japanese');
});

test('open subtitles keep focus while external files arrive and duplicate files are suppressed', async t => {
  const h = harness(t, new Map(), {ass: {...assLookup, subtitles: [...assLookup.subtitles, ...assLookup.subtitles]}, embedded: embeddedLookup});
  h.play();
  h.emitSubtitles(firstEpisode);
  const menu = h.openMenu(true);
  const first = menu.visible()[1];
  first.trigger('hover:focus');
  await h.settle();
  assert.equal(menu.visible().length, 6);
  assert.equal(menu.focus.at(-1), first);
  menu.visible().at(-1).trigger('hover:enter');
  assert.equal(menu.selected[0].homelabSigns, true);
});

test('retry in the open audio menu refreshes only the timed-out lookup and keeps selection usable', async t => {
  const h = harness(t, new Map(), {external: [anilibria], embedded: embeddedLookup});
  h.play();
  await h.settle();
  const menu = h.openMenu();
  h.fireTimer(90000);
  const retry = menu.visible().at(-1);
  assert.match(menu.title(retry), /Повторить/);
  retry.trigger('hover:focus').trigger('hover:enter');
  await h.probe(firstEpisode);
  assert.equal(menu.visible().length, 4);
  assert.equal(menu.focus.at(-1), menu.visible()[0]);
  assert.equal(menu.selected.length, 0);
});

test('a failed external rendition returns to the previous voice instead of the hidden AAC carrier', async t => {
  const h = harness(t, new Map(), {external: [anilibria]});
  h.play();
  await h.probe([track('audio', 0, 'Original'), {...japaneseAAC, Index: 1}]);
  h.video().currentTime = 37;
  h.chooseAudio(externalLabel);
  await h.settle();
  assert.equal(h.audioIndex(), 1);
  const hls = h.createHls();
  hls.on('error', () => assert.fail('avoid application fallback'));
  hls.trigger('error', fragError(502, 'audio'));
  h.fireTimer(0);
  assert.equal(h.audioIndex(), 0);
  h.ready();
  assert.equal(h.video().currentTime, 37);
});

test('an error while returning from a failed external selection does not start another rollback', async t => {
  const h = harness(t, new Map(), {external: [anilibria]});
  h.play();
  await h.probe([japaneseAAC]);
  h.chooseAudio(externalLabel);
  await h.settle();
  const hls = h.createHls();
  hls.on('error', () => {});
  hls.trigger('error', fragError(502, 'audio'));
  h.fireTimer(0);
  h.video().fire('error');
  assert.equal(h.context.Lampa.HomelabGstAudio.switching(h.work()), false);
  assert.ok(![...h.timers.values()].some(timer => timer.delay === 0));
});

test('a late HLS error for an obsolete element cannot clear the current audio switch', async t => {
  const h = harness(t);
  h.play();
  await h.probe(firstEpisode);
  h.video().currentTime = 37;
  h.chooseAudio('Japanese');
  const obsolete = h.createHls();
  obsolete.on('error', () => assert.fail('obsolete error reached native player'));
  h.chooseAudio('Amediateka (Studio Band)');
  obsolete.trigger('error', {fatal: true, details: 'manifestParsingError'});
  h.ready();
  assert.equal(h.audioIndex(), 1);
  assert.equal(h.video().currentTime, 37);
});

test('native reserve before deferred rollback cancels switching and discards the queued restart', async t => {
  const h = harness(t);
  h.play();
  await h.probe(firstEpisode);
  h.chooseAudio('Japanese');
  h.video().fire('error');
  assert.equal(h.context.Lampa.HomelabGstAudio.returning(h.work()), true);
  h.context.Lampa.PlayerVideo.destroy(true);
  h.replaceVideoElement();
  assert.ok(![...h.timers.values()].some(timer => timer.delay === 0));
  assert.equal(h.context.Lampa.HomelabGstAudio.switching(h.work()), false);
});

test('an empty answer after retry keeps a usable menu action', async t => {
  const h = harness(t, new Map(), {embedded: embeddedLookup});
  h.play();
  await h.settle();
  h.fireTimer(90000);
  const menu = h.openMenu();
  menu.visible()[0].trigger('hover:focus').trigger('hover:enter');
  await h.probe([]);
  assert.equal(menu.visible().length, 1);
  assert.match(menu.title(menu.visible()[0]), /Повторить/);
  menu.visible()[0].trigger('hover:enter');
  await h.probe(firstEpisode);
  assert.equal(menu.visible().length, 3);
});

test('GST offers the audio button only with an alternative in the current playback', async t => {
  const h = harness(t);
  const api = h.context.Lampa.HomelabGstAudio;
  const button = fakeElement();
  let opens = 0;
  button.on('hover:enter', () => opens++);
  h.context.Lampa.PlayerPanel.render = () => ({find: selector => selector === '.player-panel__tracks' ? button : {length: 0}});
  h.play();
  const first = h.work();
  assert.equal(api.canChooseAudio(first), false);
  await h.probe([japaneseAAC]);
  assert.equal(api.chooseAudio(first), false);
  h.play(2);
  await h.probe(firstEpisode);
  assert.equal(api.canChooseAudio(first), false);
  assert.equal(api.canChooseAudio(h.work()), true);
  assert.equal(opens, 0);
  assert.equal(api.chooseAudio(h.work()), true);
  assert.equal(opens, 1);
  h.destroy();
  assert.equal(api.canChooseAudio(first), false);
});

test('manual external selection is possible after the rollback itself failed', async t => {
  const h = harness(t, new Map(), {external: [anilibria]});
  h.play();
  await h.probe(firstEpisode);
  h.video().currentTime = 37;
  h.chooseAudio('Japanese');
  h.video().fire('error');
  h.fireTimer(0);
  h.video().error = {code: 4};
  h.video().fire('error');
  h.chooseAudio(externalLabel);
  await h.settle();
  assert.equal(h.work().homelab_external_audio.name, 'AniLibria.tv');
  h.ready();
  assert.equal(h.video().currentTime, 37);
});

for (const outcome of ['ready', 'unavailable', 'unsupported']) {
  test('manual retry of a failed rollback to external audio: ' + outcome, async t => {
    const h = harness(t, new Map(), {external: [anilibria], rendition: [200, outcome === 'unavailable' ? 502 : 200]});
    h.play();
    await h.probe(firstEpisode);
    h.video().currentTime = 37;
    h.chooseAudio(externalLabel);
    await h.settle();
    h.ready();
    h.chooseAudio('Japanese');
    h.video().fire('error');
    h.fireTimer(0);
    const hls = h.createHls();
    hls.on('error', () => {});
    hls.trigger('error', outcome === 'unsupported'
      ? {type: 'networkError', fatal: false, response: {text: 'Homelab audio: Unsupported fragment layout'}}
      : fragError(502, 'audio'));
    const api = h.context.Lampa.HomelabGstAudio;
    const before = h.loads.length;
    const url = h.work().url;
    const phases = [];
    api.subscribe(event => phases.push(event.type));
    if (outcome === 'unsupported') {
      assert.equal(api.canRetry(h.work()), false);
      assert.equal(api.retryCurrent(), false);
      assert.equal(h.work().url, url);
      assert.deepEqual(phases, []);
      return;
    }
    assert.equal(api.canRetry(h.work()), true);
    assert.equal(api.retryCurrent(), true);
    await h.settle();
    const attempts = h.requests.filter(request => request.url.includes('audio.m3u8'));
    assert.equal(attempts.length, 2);
    assert.equal(new URL(attempts[1].url).searchParams.get('at'), '37');
    if (outcome === 'unavailable') {
      assert.equal(h.loads.length, before);
      assert.equal(phases.at(-1), 'failed');
      assert.equal(api.canRetry(h.work()), true);
      assert.equal(api.retryCurrent(), true);
      await h.settle();
    }
    assert.equal(h.loads.length, before + 1);
    h.ready();
    assert.equal(h.video().currentTime, 37);
    assert.equal(h.work().homelab_external_audio.name, 'AniLibria.tv');
  });
}

test('reopening a pending retry keeps a focusable row until the first choices arrive', async t => {
  const h = harness(t, new Map(), {embedded: embeddedLookup});
  h.play();
  await h.settle();
  h.fireTimer(90000);
  h.openMenu().visible()[0].trigger('hover:enter');
  h.context.Lampa.Select.hide();
  const menu = h.openMenu();
  assert.equal(menu.visible().length, 1);
  assert.match(menu.title(menu.visible()[0]), /Идёт поиск/);
  menu.visible()[0].trigger('hover:focus');
  await h.probe(firstEpisode);
  assert.equal(menu.visible().length, 3);
  assert.equal(menu.focus.at(-1), menu.visible()[0]);
});

test('track diagnostics count the pending probe until cancellation', async t => {
  const h = harness(t, new Map(), {operations: true});
  const read = () => h.context.window.homelabBootstrap.activeOperations()[0];
  h.start();
  assert.ok(read().requests > 0);
  assert.ok(read().timers > 0);
  h.destroy(); await h.settle();
  assert.deepEqual({...read()}, {id: 'torrserver-audio', requests: 0, timers: 0});
});

function pickerChoice(hash = 'abc') {
  return {homelab_torrent_voice: {hash, matches: track => track.gstTitle === anilibria.title}};
}

test('the picked studio is applied only once both audio lists are complete, including cached replies', async t => {
  const h = harness(t), fields = pickerChoice(), fetch = h.context.window.fetch;
  let partial = true;
  h.context.window.fetch = (url, options) => {
    if (partial && /\/tracks$/.test(new URL(url).pathname)) {
      partial = false;
      return Promise.resolve({ok: true, json: async () => ({tracks: [], pending: true})});
    }
    return fetch(url, options);
  };
  h.play(13, 'abc', fields);
  await h.probe([japaneseAAC, track('audio', 1, anilibria.title)]);
  assert.equal(h.loads.length, 0);
  h.fireTimer(2000);
  await h.settle();
  assert.equal(h.audioIndex(), 1);
  assert.equal(h.notices.at(-1), 'Озвучка: AniLibria.tv');
  assert.equal(h.storage.has('homelab_gst_track_preferences'), false);
  h.play(13, 'abc', fields);
  assert.equal(h.audioIndex(), 1);
});

test('the picked studio cannot disambiguate embedded and external copies of the same voice', async t => {
  const h = harness(t, new Map(), {external: [anilibria]});
  h.play(13, 'abc', pickerChoice());
  await h.settle();
  assert.equal(h.loads.length, 0);
  await h.probe([japaneseAAC, track('audio', 1, anilibria.title)]);
  assert.equal(h.loads.length, 0);
  assert.equal(h.work().homelab_external_audio, undefined);
});

test('a manual in-player choice overrides the picker before the other list arrives and through the playlist', async t => {
  const h = harness(t, new Map(), {external: [anilibria]}), fields = pickerChoice(), fetch = h.context.window.fetch;
  let release;
  const late = new Promise(resolve => { release = resolve; });
  h.context.window.fetch = (url, options) => /\/tracks$/.test(new URL(url).pathname) ? late.then(() => fetch(url, options)) : fetch(url, options);
  h.play(13, 'abc', fields);
  await h.probe([japaneseAAC, commentary]);
  h.chooseAudio('Commentary');
  release();
  await h.settle();
  assert.equal(h.audioIndex(), 1);
  assert.equal(h.work().homelab_external_audio, undefined);
  h.play(14, 'abc', fields);
  await h.probe([japaneseAAC, commentary]);
  assert.equal(h.audioIndex(), 1);
  assert.equal(h.work().homelab_external_audio, undefined);
});

test('a stale picker hash cannot switch audio, but the selected external studio can', async t => {
  const h = harness(t, new Map(), {external: [anilibria]});
  h.play(13, 'abc', pickerChoice('other'));
  await h.probe([japaneseAAC, commentary]);
  assert.equal(h.loads.length, 0);
  h.play(14, 'abc', pickerChoice());
  await h.probe([japaneseAAC, commentary]);
  await h.settle();
  assert.ok(h.work().homelab_external_audio);
});

test('the picked studio supersedes a saved preference for this playlist while resume stays authoritative', async t => {
  const preferences = {audio: {title: 'commentary', language: 'en', external: false}};
  const storage = new Map([['homelab_gst_track_preferences', JSON.stringify({abc: preferences})]]);
  const h = harness(t, storage), fields = pickerChoice();
  const tracks = [japaneseAAC, commentary, track('audio', 2, anilibria.title)];
  h.play(13, 'abc', fields);
  await h.probe(tracks);
  assert.equal(h.audioIndex(), 2);
  h.play(14, 'abc', {...fields, homelab_resume_at: 20, homelab_track_preferences: preferences});
  await h.probe(tracks);
  assert.equal(h.audioIndex(), 1);
  h.play(15, 'abc');
  await h.probe(tracks);
  assert.equal(h.audioIndex(), 1);
});

test('online HLS reports one terminal refusal with the chosen provider, never the URL or voice', t => {
  const h = harness(t);
  const work = {url: 'https://lampa.test/proxy/private.m3u8?secret', homelab_online: {provider: 'Alpha', voice: 'private'}};
  h.setPlaydata(work);
  const hls = h.createHls();
  hls.on('error', () => {});
  hls.on('error', () => {});
  hls.trigger('fragBuffered', {frag: {type: 'main', sn: 1}});
  hls.trigger('error', fragError(502));
  assert.equal(h.logs.filter(e => e.e === 'online-hls-failed').length, 0);
  hls.trigger('error', {...fragError(403), reason: 'secret', url: work.url});
  hls.trigger('error', fragError(502));
  const failures = h.logs.filter(e => e.e === 'online-hls-failed');
  assert.equal(failures.length, 1);
  const [event] = failures;
  assert.deepEqual([event.provider, event.status, event.stage, event.buffered], ['alpha', 403, 'frag', true]);
  assert.doesNotMatch(JSON.stringify(event), /secret|private/);
  h.context.Lampa.HomelabGstAudio.report('playback-stall', {kind: 'failed'}, work);
  assert.equal(h.logs.at(-1).provider, 'alpha');
});

test('online recovery deadline keeps the last status and drops malformed provider names', t => {
  const h = harness(t);
  h.setPlaydata({url: 'https://lampa.test/proxy/sample.m3u8', homelab_online: {provider: 'private?key'}});
  const hls = h.createHls();
  hls.on('error', () => {});
  hls.trigger('error', {...fragError(503), details: 'manifestLoadError'});
  h.fireTimer(150000);
  const failures = h.logs.filter(e => e.e === 'online-hls-failed');
  assert.equal(failures.length, 1);
  assert.deepEqual([failures[0].provider, failures[0].stage, failures[0].status, failures[0].buffered], ['?', 'manifest', 503, false]);
  assert.doesNotMatch(JSON.stringify(failures), /private/);
});

test('an old HLS player cannot report a refusal for a newer selection', t => {
  const h = harness(t), {hls} = onlineHls(h);
  h.setPlaydata({homelab_online: {provider: 'other'}});
  hls.trigger('error', fragError(403));
  assert.equal(h.logs.filter(e => e.e === 'online-hls-failed').length, 0);
});

test('two quick starts with the same refusal count separately within the client log budget', t => {
  const h = harness(t);
  for (let i = 0; i < 32; i++) {
    const {hls} = onlineHls(h);
    hls.trigger('error', fragError(403));
    hls.destroy();
  }
  assert.equal(h.logs.filter(e => e.e === 'online-hls-failed').length, 30);
});

// A growing GST playlist: a seek past the current end lands on that end.
function growing(video, duration) {
  let at = 0;
  Object.defineProperty(video, 'currentTime', {get: () => at, set(value) { at = Math.min(value, video.duration); }});
  video.duration = duration;
}
async function shortSwitch(t, fields = {}) {
  const h = harness(t);
  h.start(1, 'same-torrent', true, fields);
  await h.probe(firstEpisode);
  h.video().currentTime = 28.4;
  h.chooseAudio('Amediateka (Studio Band)');
  growing(h.video(), 10.2); h.ready();
  assert.equal(h.video().currentTime, 10.2);
  return {h, restored: () => h.logs.filter(event => event.e === 'audio-restored').map(event => [event.how, event.from, event.restored, event.duration])};
}

test('a track switch returns to its position once the new playlist is long enough', async t => {
  const {h, restored} = await shortSwitch(t);
  assert.equal(h.logs.find(event => event.e === 'audio-switch').from, 28.4);
  assert.deepEqual(restored(), [], 'the short playlist is not a restore');
  h.video().duration = 20; h.video().fire('durationchange'); assert.equal(h.video().currentTime, 10.2);
  h.video().duration = 40; h.video().fire('durationchange'); assert.equal(h.video().currentTime, 28.4);
  assert.deepEqual(restored(), [['grown', 28.4, 28.4, 40]]);
  h.video().currentTime = 5; h.video().fire('timeupdate'); h.video().fire('durationchange');
  assert.equal(h.video().currentTime, 5, 'it happens once');
});

test('a second switch before the position is back keeps the first position', async t => {
  const {h} = await shortSwitch(t);
  h.chooseAudio('Japanese'); h.ready();
  assert.equal(h.video().currentTime, 28.4);
});

test('the wait for a position ends with a seek of the viewer, with time or with the player', async t => {
  for (const [how, act] of [['viewer', h => { h.video().currentTime = 3; h.video().fire('seeking'); }],
    ['viewer', h => h.rewind()], ['timeout', h => { [...h.timers.values()].filter(timer => timer.delay === 90000).forEach(() => h.fireTimer(90000)); }]]) {
    const {h, restored} = await shortSwitch(t);
    act(h);
    const at = h.video().currentTime;
    h.video().duration = 100; h.video().fire('durationchange');
    assert.equal(h.video().currentTime, at); assert.equal(restored()[0][0], how);
  }
  const {h} = await shortSwitch(t), video = h.video();
  h.destroy(); video.duration = 100; video.fire('durationchange');
  assert.equal(video.currentTime, 10.2);
});

test('Lampa audio menu names an online track by its voice, or by its language', t => {
  const h = harness(t);
  const titles = (fields, tracks, native) => {
    h.playOnline(fields);
    return h.nativeTracks(tracks, native);
  };
  const work = {homelab_online: {provider: 'one', voice: 'AniLibria <b>'}};
  assert.deepEqual(titles(work, [{language: 'ru'}], ['1 / ru']), ['AniLibria ‹b›']);
  assert.deepEqual(titles(work, [{language: 'ru', name: 'Audio 1'}], ['1 / ru']), ['AniLibria ‹b›']);
  assert.deepEqual(titles(work, [{language: 'ru'}, {language: 'en-US'}, {language: 'ru'}], ['1 / ru', '2 / en-US', '3 / ru / 6 Ch']), ['Русский', 'Английский', 'Русский (2) / 6 Ch']);
  assert.deepEqual(titles(work, [{language: 'ru', name: 'LostFilm'}, {language: 'ru'}], ['1 / ru', '2 / ru / Кубик в Кубе']), ['LostFilm', '2 / ru / Кубик в Кубе']);
  assert.deepEqual(titles({homelab_online: {provider: 'one', voice: ''}}, [{language: 'ru'}], ['1 / ru']), ['Русский']);
  assert.deepEqual(titles({}, [{language: 'ru'}], ['1 / ru']), ['1 / ru'], 'other players keep the menu of Lampa');
});

const road = () => ({timeline: {time: 28.4, duration: 100, percent: 28}});
test('a short playlist after a track switch never saves the episode as finished', async t => {
  const {h} = await shortSwitch(t, road()), work = h.work();
  assert.equal(h.restoring(), 28.4); assert.equal(h.restoring({}), null);
  assert.deepEqual(h.nativeProgress(), [28.4, 100, 28]);
  h.video().duration = 29; h.video().fire('durationchange');
  assert.equal(h.video().currentTime, 28.4);
  assert.deepEqual(h.nativeProgress(), [28.4, 100, 28], 'the growing edge is not the end either');
  h.video().duration = 60; h.video().currentTime = 30;
  assert.deepEqual(h.nativeProgress(), [30, 60, 50]); assert.equal(h.restoring(), null);
  h.destroy(); assert.equal(h.restoring(work), null);
});

test('saving stays on the old position after a timeout and a close, and follows a seek of the viewer', async t => {
  const late = (await shortSwitch(t, road())).h;
  [...late.timers.values()].filter(timer => timer.delay === 90000).forEach(() => late.fireTimer(90000));
  assert.deepEqual(late.nativeProgress(), [28.4, 100, 28], 'a timeout does not make 10.2 s an episode');
  late.video().duration = 40; assert.deepEqual(late.nativeProgress(), [10.2, 40, 26], 'then the clock counts again');

  const closed = (await shortSwitch(t, road())).h, work = closed.work();
  closed.nativeProgress(); closed.destroy();
  assert.equal(closed.restoring(work), 28.4, 'late savers still see it'); assert.equal(work.timeline.time, 28.4);

  const moved = (await shortSwitch(t, road())).h;
  moved.video().currentTime = 5; moved.video().fire('seeking');
  assert.deepEqual(moved.nativeProgress(), [5, 100, 5]);
});

test('an episode that really ends after a track switch is saved as finished', async t => {
  const {h} = await shortSwitch(t, {timeline: {time: 28.4, duration: 30, percent: 95}});
  h.video().duration = 30; h.video().fire('durationchange'); h.video().currentTime = 29.5;
  assert.deepEqual(h.nativeProgress(), [29.5, 30, 98]);
});

// Both savers for real: Lampa's timeline (its listener, two-minute save and save on close) and the
// built Continue plugin, on one player with the built audio plugin.
test('Continue and the timeline of Lampa both keep the episode through a track switch', async t => {
  const ux = require('./ux-harness.cjs');
  for (const end of ['close', 'timeout', 'grown']) {
    const h = ux.harness(t), {L, window} = h, native = [];
    const save = () => { const road = h.work()?.timeline; if (road && !road.stop_recording) road.handler(road.percent, road.time, road.duration); };
    L.PlayerVideo.listener.follow('timeupdate', event => {
      const road = h.work()?.timeline; if (!road || road.stop_recording || !event.duration) return;
      Object.assign(road, {percent: Math.round(event.current / event.duration * 100), time: event.current, duration: event.duration});
    });
    L.PlayerVideo.destroy = savemeta => h.videoEvent('destroy', {savemeta});
    L.PlayerVideo.url = () => { h.replaceVideo(); h.video().duration = NaN; };
    L.PlayerVideo.play = () => {}; L.PlayerVideo.pause = () => {};
    L.PlayerPanel.setTracks = () => {}; L.PlayerPanel.setSubs = () => {};
    L.Platform = {is: () => false}; L.Select.listener = {follow() {}, send() {}};
    delete L.HomelabGstAudio; delete window.jQuery;
    window.location.origin = 'https://lampa.test'; window.Hls = undefined;
    const store = {getItem: () => null, setItem() {}, removeItem() {}}; window.localStorage = store;
    h.run('plugins/torrserver-audio.js'); h.run('mods/HomelabSync/continue.js');
    const api = window.homelabContinue, progress = () => {
      const video = h.video(); h.videoEvent('timeupdate', {current: video.currentTime, duration: video.duration}); video.fire('timeupdate');
    };
    const loads = h.calls.length; api.load(); h.calls[loads].finish({version: 1, items: []}); await ux.flush();
    const hash = 'b'.repeat(40);
    const work = {card: {id: 42, name: 'Series'}, season: 1, episode: 2, continue_play: true, torrent_hash: hash, homelab_torrent_hash: hash, homelab_file_index: 2,
      url: `https://lampa.test/torrserver/gst/${hash}/master.m3u8?index=2&audio=0`, timeline: {hash: '123', percent: 0, time: 0, duration: 0, handler: (...values) => native.push(values)}};
    Object.assign(h.video(), {currentTime: 1700, duration: 2600});
    L.Player.listener.send('create', {data: work}); h.start(work);
    h.calls.find(call => /\/probe$/.test(call.url.split('?')[0])).finish({Tracks: firstEpisode}); await ux.flush();
    progress(); h.tick(16000); progress(); await ux.flush();
    const record = () => { const {episode, position, duration} = api.last('tv_42'); return [episode, position, duration]; };
    assert.deepEqual(record(), [2, 1700, 2600]);

    const item = work.voiceovers.find(value => value.label === 'Amediateka (Studio Band)');
    assert.ok(item); item.enabled = true; item.selected = true; if (item.onSelect) item.onSelect(item);
    const video = h.video(); growing(video, 10.2); video.readyState = 4;
    video.fire('loadedmetadata'); video.fire('canplay'); h.tick(0);
    assert.equal(video.currentTime, 10.2);
    progress(); h.tick(16000); progress(); save();
    if (end === 'timeout') { h.tick(90000); progress(); save(); }
    if (end === 'grown') { video.duration = 1701; video.fire('durationchange'); assert.equal(video.currentTime, 1700); progress(); save(); }
    save(); h.destroy(); await ux.flush();
    assert.ok(native.length); assert.ok(native.every(values => values.join() === '65,1700,2600'), end + ' ' + JSON.stringify(native));
    assert.deepEqual(record(), [2, 1700, 2600], end);
    const found = api.find('tv_42'); assert.deepEqual([found.episode, !!found.advance], [2, false], end);
    t.mock.timers.reset();
  }
});
