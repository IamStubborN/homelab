const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

const part = name => fs.readFileSync(path.join(__dirname, '../src/torrserver-audio', name), 'utf8');
function setup({loaded = true} = {}) {
  // dash.js 4.4.1: a factory whose create() returns a plain object with live settings.
  const MediaPlayer = () => ({create() {
    const settings = {streaming: {abr: {autoSwitchBitrate: {audio: true, video: true}, additionalAbrRules: {insufficientBufferRule: true, switchHistoryRule: true}}}};
    const player = {current: 0, getSettings: () => settings,
      initialize(...args) { player.opened = args; player.auto = settings.streaming.abr.autoSwitchBitrate; },
      getQualityFor: () => player.current, setQualityFor(type, index, replace) { player.current = index; player.replaced = replace; }};
    return player;
  }});
  MediaPlayer.events = {ERROR: 'error'};
  const work = {url: 'lift.mpd'}, Lampa = {Player: {playdata: () => work}};
  const window = loaded ? {dashjs: {MediaPlayer, Protection: 'kept'}} : {};
  const {install, stream} = vm.runInNewContext('(function () {' + part('02-dash-quality.js') + '\nreturn {install: installDashQuality, stream: () => adaptive}; })()', {window, Lampa});
  return {
    window, install, stream, work, MediaPlayer,
    // Lampa 3.4.6 DashStream.create and its menu choice.
    open() {
      const player = window.dashjs.MediaPlayer().create();
      player.getSettings().streaming.abr.autoSwitchBitrate = false;
      player.initialize('video', 'https://lampa.test/lift.mpd', true);
      return player;
    },
    pick(player, index) { player.getSettings().streaming.abr.autoSwitchBitrate = false; player.setQualityFor('video', index); },
  };
}

test('a DASH stream opens with the bitrate adaptation Lampa switches off', () => {
  const h = setup(), player = h.open();
  assert.deepEqual({...player.auto}, {audio: true, video: true});
  assert.deepEqual(player.getSettings().streaming.abr.additionalAbrRules, {insufficientBufferRule: false, switchHistoryRule: true},
    'long segments do not count as an empty buffer, and frequent switches stay limited');
  assert.deepEqual(player.opened, ['video', 'https://lampa.test/lift.mpd', true]);
});

test('a DASH quality the viewer picks stays until the stream is released again', () => {
  const h = setup(), player = h.open(), stream = h.stream();
  assert.equal(stream.work, h.work); assert.equal(stream.automatic(), true);
  h.pick(player, 1);
  assert.equal(player.getQualityFor('video'), 1); assert.equal(stream.automatic(), false);
  assert.equal(player.replaced, true, 'the choice shows at once, not after the buffered picture');
  stream.release();
  assert.equal(stream.automatic(), true);
});

test('dash.js is wrapped once, keeps its other exports, and may load later', () => {
  const h = setup(), wrapped = h.window.dashjs;
  h.install();
  assert.equal(h.window.dashjs, wrapped);
  assert.equal(wrapped.Protection, 'kept'); assert.equal(wrapped.MediaPlayer.events, h.MediaPlayer.events);
  const late = setup({loaded: false});
  assert.equal(late.window.dashjs, undefined);
  late.window.dashjs = {MediaPlayer: h.MediaPlayer}; late.install();
  assert.equal(late.window.dashjs.homelabQuality, true);
});

// Lampa 3.5.3: the panel keeps its first list until the player closes, the source's own links first.
function panel(own, {native = false} = {}) {
  const follows = {}, TEXT = {'1080p': 'FHD', '720p': 'HD'};
  let label = 'auto', menu = null, work = {quality: own};
  const button = {text(value) { if (value === undefined) return label; label = value; return button; }};
  const follow = {follow: (name, fn) => { follows[name] = fn; }};
  const player = {fixed: true, releases: 0};
  const params = {level: 0, track: 1};
  const Lampa = {Player: {listener: follow, playdata: () => work}, PlayerVideo: {listener: follow, saveParams: () => params}, Select: {listener: follow}, PlayerPanel: {render: () => ({find: () => button})},
    Utils: {qualityToText: title => TEXT[title] || title}};
  const open = vm.runInNewContext('(function () { var adaptive = null;' + part('02-quality-button.js') + '\nreturn stream => { adaptive = stream; }; })()', {Lampa});
  const start = next => { work = next; player.fixed = true; open({work, automatic: () => !player.fixed, release() { player.fixed = false; player.releases++; }}); };
  start(work);
  if (own) { menu = own; label = Lampa.Utils.qualityToText(Object.keys(own)[0]); }
  return {player, start,
    // Lampa opened a reserve link for the same title: a new stream object, the panel untouched.
    stale() { const old = {work, releases: 0, automatic: () => false, release() { old.releases++; }}; open(old); return old; },
    empty: () => follows.levels({levels: [], current: 'AUTO'}), save: () => ({...Lampa.PlayerVideo.saveParams()}),
    // Lampa's own handler: one array for the stream's renditions, marks on its items.
    menu() {
      const select = {items: native ? [...menu] : menu, onSelect(item) { menu.forEach(level => { level.selected = false; }); item.selected = true; if (menu.includes(item)) player.fixed = true; }};
      follows.preshow({active: select});
      return {titles: Array.from(select.items, item => (item.selected ? '*' : '') + item.title), items: select.items, pick: index => select.onSelect(select.items[index])};
    },
    label: () => label, size: (width, height) => follows.videosize({width, height}),
    close() { menu = null; label = 'auto'; follows.destroy({}); },
    levels(levels, current) { if (!menu) { menu = levels; label = Lampa.Utils.qualityToText(current); } follows.levels({levels, current}); return levels; }};
}
const hlsLevels = () => [['240p', 426, 240], ['720p', 1280, 720], ['1080p', 1920, 1080]].map(([title, width, height], i) => ({title, width, height, selected: !i}));
const marked = levels => levels.filter(level => level.selected).map(level => level.title);

test('the quality button and its menu follow the picture as the stream climbs', () => {
  const h = panel(), levels = h.levels(hlsLevels(), '240p');
  h.size(0, 0); h.size(426, 240); assert.equal(h.label(), '240p');
  h.size(1280, 720); assert.equal(h.label(), 'HD'); assert.deepEqual(marked(levels), ['720p']);
  h.size(1920, 1072); assert.equal(h.label(), 'FHD', 'the manifest rounded the height'); assert.deepEqual(marked(levels), ['1080p']);
});

test('DASH renditions keep their own names, and two bitrates of one size keep the marked one', () => {
  const h = panel(), levels = h.levels([{title: '864x360', width: 864, height: 360}, {title: '1920x800', width: 1920, height: 800},
    {title: '1920x800', width: 1920, height: 800, selected: true}], '864x360');
  h.size(1920, 800);
  assert.equal(h.label(), '1920x800'); assert.deepEqual(levels.map(level => !!level.selected), [false, false, true]);
});

test('the button keeps following after the stream is loaded again, and in the next episode', () => {
  const h = panel(), levels = h.levels(hlsLevels(), '240p');
  h.size(1920, 1080); h.levels(hlsLevels(), '240p');
  h.size(426, 240); assert.equal(h.label(), '240p'); assert.deepEqual(marked(levels), ['240p'], 'the menu still holds the first list');
  h.close(); h.size(1920, 1080); assert.equal(h.label(), 'auto');
  const next = h.levels(hlsLevels(), '240p'); h.size(1280, 720);
  assert.equal(h.label(), 'HD'); assert.deepEqual(marked(next), ['720p']);
});

test('links named by the source, a single rendition and renditions without a size leave the button alone', () => {
  const own = panel({'1080p': 'a.m3u8', '720p': 'b.m3u8'}); own.levels(hlsLevels(), '1080p'); own.size(1280, 720); assert.equal(own.label(), 'FHD');
  const single = panel(); single.levels(hlsLevels().slice(0, 1), '240p'); single.size(1920, 1080); assert.equal(single.label(), '240p');
  const unsized = panel(); unsized.levels([{title: '240p'}, {title: '1080p'}], '1080p'); unsized.size(426, 240); assert.equal(unsized.label(), 'FHD');
});

test('«Авто» leads the menu, is marked while the stream chooses, and gives the choice back', () => {
  const h = panel(), levels = h.levels(hlsLevels(), '1080p'); h.size(1920, 1080);
  let menu = h.menu();
  assert.deepEqual(menu.titles, ['Авто', '240p', '720p', '*1080p'], 'Lampa fixed its default quality');
  assert.equal(levels.length, 3, 'the array belongs to hls.js');
  menu.pick(0); assert.equal(h.player.releases, 1);
  h.size(1280, 720); menu = h.menu();
  assert.deepEqual(menu.titles, ['*Авто', '240p', '720p', '1080p']); assert.equal(menu.items[0].subtitle, 'Сейчас 720p');
  menu.pick(0); assert.equal(h.player.releases, 1, 'already automatic');
  h.menu().pick(1); assert.equal(h.player.fixed, true);
  assert.equal(h.menu().titles[0], 'Авто');
});

test('«Авто» outlives a reload and the next episode, not another title or a later manual choice', () => {
  const h = panel(); h.levels(hlsLevels(), '1080p'); h.menu().pick(0);
  h.player.fixed = true; h.levels(hlsLevels(), '1080p'); assert.equal(h.player.fixed, false, 'the stream was loaded again');
  h.close(); h.start({continue_play: true}); h.levels(hlsLevels(), '1080p'); assert.equal(h.player.fixed, false);
  h.menu().pick(2); h.close(); h.start({continue_play: true}); h.levels(hlsLevels(), '720p'); assert.equal(h.player.fixed, true);
  h.menu().pick(0); h.close(); h.start({}); h.levels(hlsLevels(), '1080p'); assert.equal(h.player.fixed, true);
  h.close(); h.start({continue_play: true}); h.levels(hlsLevels(), '1080p'); assert.equal(h.player.fixed, true, 'forgotten by then');
});

test('the next episode keeps a fixed quality, not the rendition an automatic stream happened to play', () => {
  const h = panel(); h.levels(hlsLevels(), '240p');
  assert.deepEqual(h.save(), {level: 0, track: 1});
  h.menu().pick(0); assert.deepEqual(h.save(), {track: 1});
});

test('menus that cannot choose by themselves get no «Авто»', () => {
  const other = panel(null, {native: true}); other.levels(hlsLevels(), '1080p'); assert.equal(other.menu().titles[0], '*240p', 'another menu');
  const links = panel(); links.levels(hlsLevels().map(level => ({...level, change_quality: true})), '1080p'); assert.equal(links.menu().titles.length, 3);
  const single = panel(); single.levels(hlsLevels().slice(0, 1), '240p'); assert.equal(single.menu().titles.length, 1);
});

test('a stream replaced under the open menu gets the choice, and an empty first list does not block the next', () => {
  const h = panel(), work = {url: 'reserve'}; h.start(work);
  h.levels(hlsLevels(), '1080p');
  const old = h.stale(), menu = h.menu(); h.start(work); menu.pick(0);
  assert.equal(old.releases, 0); assert.equal(h.player.releases, 1);
  const empty = panel(); empty.empty(); empty.levels(hlsLevels(), '240p'); empty.size(1920, 1080);
  assert.equal(empty.label(), 'FHD'); assert.equal(empty.menu().titles[0], 'Авто');
});
