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
  const window = loaded ? {dashjs: {MediaPlayer, Protection: 'kept'}} : {};
  const install = vm.runInNewContext('(function () {' + part('02-dash-quality.js') + '\nreturn installDashQuality; })()', {window});
  return {
    window, install, MediaPlayer,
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

test('a quality the viewer picks stays, also for the next episode; an automatic one is not carried over', () => {
  const h = setup(), player = h.open();
  player.current = 2;
  assert.equal(player.getQualityFor('video'), undefined, 'Lampa saves nothing for the next episode');
  assert.equal(player.getQualityFor('audio'), 2);
  h.pick(player, 1);
  assert.equal(player.getQualityFor('video'), 1);
  assert.equal(player.replaced, true, 'the choice shows at once, not after the buffered picture');
  assert.equal(player.getSettings().streaming.abr.autoSwitchBitrate, false);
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
function panel(own) {
  const follows = {}, TEXT = {'1080p': 'FHD', '720p': 'HD'};
  let label = 'auto', menu = null, work = {quality: own};
  const button = {text(value) { if (value === undefined) return label; label = value; return button; }};
  const follow = {follow: (name, fn) => { follows[name] = fn; }};
  const Lampa = {Player: {listener: follow, playdata: () => work}, PlayerVideo: {listener: follow}, PlayerPanel: {render: () => ({find: () => button})},
    Utils: {qualityToText: title => TEXT[title] || title}};
  vm.runInNewContext('(function () {' + part('02-quality-button.js') + '\n})()', {Lampa});
  if (own) { menu = own; label = Lampa.Utils.qualityToText(Object.keys(own)[0]); }
  return {label: () => label, size: (width, height) => follows.videosize({width, height}),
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
