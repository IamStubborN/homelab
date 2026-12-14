const {test} = require('node:test');
const assert = require('node:assert/strict');
const {harness} = require('./ux-harness.cjs');

const legacy = 'mods/Tracks/plugin.js', unified = 'plugins/torrserver-audio.js';
const file = {torrent_hash: 'abc', url: 'https://media.test/stream/movie.mkv?link=abc&index=1'};
const audio = (codec_name, title) => ({codec_type: 'audio', codec_name, tags: {title}});
const subs = (codec_name, title) => ({codec_type: 'subtitle', codec_name, tags: {title}});
const streams = [audio('dts', 'DTS'), audio('aac', 'AAC'), subs('srt', 'One'), subs('srt', 'Two')].map((s, i) => ({index:i+1,...s}));

function setup(t, files, mode = 'legacy') {
  const h = harness(t), L = h.L;
  delete L.HomelabGstAudio;
  h.storage.set('homelab_direct_tracks', mode);
  L.Listener = L.Subscribe();
  L.Lang = {translate: key => key};
  L.Arrays = {getKeys: Object.keys};
  L.Template = {get: key => h.window.$('<div class="' + key + '"></div>'), add() {}};
  L.Utils.uid = () => 'example';
  L.Utils.addUrlComponent = (url, part) => url + '&' + part;
  L.PlayerPanel.setTranslate = translations => { h.translations = translations; };
  L.PlayerPanel.setTracks = list => h.audio = list;
  L.PlayerPanel.setSubs = list => h.subs = list;
  h.probes = [];
  L.Reguest = function () {
    this.timeout = () => {};
    this.native = (url, done, fail) => h.probes.push({url, done: () => done(JSON.stringify({streams})), fail});
  };
  Object.assign(h.video(), {audioTracks: [{enabled:true}], textTracks: [{mode:'showing'}, {mode:'disabled'}]});
  files.forEach(h.run);
  h.renderFile = (element = file) => {
    const item = h.window.$('<div></div>');
    L.Listener.send('torrent_file', {type:'list_open'});
    L.Listener.send('torrent_file', {type:'render', element, items:[element], item});
    return item;
  };
  return h;
}

for (const plugin of [legacy, unified]) {
  test(plugin + ' only maps playable AAC and respects the native disabled subtitle pass', t => {
    const h = setup(t, [plugin]);
    if (plugin === legacy) delete h.L.PlayerPanel.setTranslate;
    h.start({...file, ffprobe: streams});
    h.tick(250);
    if (plugin === unified) {
      // The stock panel selects native objects and looks up their names separately.
      assert.equal(h.audio, undefined);
      assert.equal(h.subs, undefined);
      assert.equal(h.translations.tracks.length, 1);
      assert.equal(h.translations.tracks[0].label, 'AAC');
      assert.equal(h.translations.subs[h.video().textTracks[1].index].label, 'Two');
      h.video().textTracks.forEach(sub => { sub.mode = 'disabled'; });
      assert.deepEqual(h.video().textTracks.map(s => s.mode), ['disabled','disabled']);
      return;
    }
    assert.equal(h.audio.length, 1);
    assert.equal(h.audio[0].index, 0);
    assert.equal(h.audio[0].label, 'AAC');
    assert.equal(h.audio[0].ignore_translate, true);
    h.audio[0].enabled = true;
    assert.equal(h.video().audioTracks[0].enabled, true);
    h.subs[1].mode = 'showing';
    assert.equal(h.video().textTracks[1].mode, 'showing');
    for (const sub of h.subs) sub.mode = 'disabled';
    assert.deepEqual(h.video().textTracks.map(s => s.mode), ['disabled','disabled']);
    assert.equal(h.probes.length, 0);
  });

  test(plugin + ' preserves webOS setters and Off, excludes unsupported codecs on a count mismatch', t => {
    const h = setup(t, [plugin]);
    h.start(file);
    let plays = 0;
    const tracks = [{set enabled(v) { if (v) plays++; }}], subtitles = [{index:-1}, {}, {}];
    h.videoEvent('webos_tracks', {tracks});
    h.videoEvent('webos_subs', {subs:subtitles});
    h.probes[0].done();
    h.videoEvent('canplay');
    tracks[0].enabled = true;
    assert.equal(plays, 1);
    assert.equal(tracks[0].label, 'AAC');
    assert.equal(subtitles[0].label, undefined);
    assert.equal(subtitles[2].label, 'Two');
    assert.equal(h.subs, undefined);
  });
}

for (const order of [[legacy, unified], [unified, legacy]]) {
  test('one probe and metadata block across reloading ' + order[0] + ' and starting playback', t => {
    const h = setup(t, order.concat(order));
    const item = h.renderFile();
    h.start(file);
    assert.equal(h.probes.length, 1);
    h.probes[0].done();
    assert.equal(item.children.filter(c => !c.removed).length, 1);
    assert.equal(h.translations.tracks[0].label, 'AAC');
    h.destroy();
    h.start(file);
    assert.equal(h.probes.length, 1);
    assert.equal(h.L.HomelabDirectTracks.owner(), 'legacy');
    h.storage.set('homelab_direct_tracks', 'unified');
    assert.equal(h.L.HomelabDirectTracks.owner(), 'unified');
    h.storage.set('homelab_direct_tracks', 'legacy');
    assert.equal(h.L.HomelabDirectTracks.owner(), 'legacy');
  });
}

test('closed list and destroyed direct stream ignore late probes, leave HLS and GST alone', t => {
  const h = setup(t, [unified, legacy], 'unified');
  const item = h.renderFile();
  h.L.Listener.send('torrent_file', {type:'list_close'});
  h.L.Listener.send('torrent_file', {type:'list_open'});
  h.start(file);
  h.destroy();
  h.start({...file, url:'https://media.test/gst/1/master.m3u8'});
  h.start({...file, url:'https://media.test/video.m3u8?x=1'});
  h.start({...file, homelab_torrent_hash:'abc'});
  h.probes[0].done();
  assert.equal(h.audio, undefined);
  assert.equal(h.probes.length, 1);
  assert.equal(item.children.filter(c => !c.removed).length, 0);
});

test('unified mode preserves native menu objects, ignores unaligned metadata and retries failure', t => {
  const h = setup(t, [legacy, unified], 'unified');
  h.start(file);
  h.probes[0].fail();
  assert.equal(h.translations, undefined);
  h.start(file);
  h.probes[1].done();
  assert.equal(h.translations.tracks[0].label, 'AAC');
  assert.equal(h.audio, undefined);
  h.destroy();
  h.translations = undefined;
  h.start({...file, ffprobe: [audio('aac','One'), audio('aac','Two')]});
  assert.equal(h.translations, undefined);
  h.destroy();
  h.storage.set('homelab_direct_tracks', 'legacy');
  delete h.L.PlayerPanel.setTranslate;
  h.start(file);
  assert.equal(h.audio[0].label, 'AAC');
});

test('webOS keeps supported DTS, drops TrueHD and PGS, and never rewrites the Off row', t => {
  const h = setup(t, [unified, legacy], 'unified');
  h.L.Platform = {is: name => name === 'webos'};
  h.start({...file, ffprobe: [audio('truehd','HD'), audio('dts','DTS'), audio('aac','AAC'),
    subs('hdmv_pgs_subtitle','Image'), subs('srt','Text')]});
  const tracks = [{}, {}], subtitles = [{index:-1, label:'Off'}, {index:0}];
  h.videoEvent('webos_tracks', {tracks});
  h.videoEvent('webos_subs', {subs:subtitles});
  assert.deepEqual(tracks.map(track => track.label), ['DTS','AAC']);
  assert.deepEqual(subtitles.map(track => track.label), ['Off','Text']);
  assert.equal(h.translations, undefined);
});

test('a late callback after a failed request cannot consume the next file probe', t => {
  const h = setup(t, [unified]);
  h.start(file);
  h.probes[0].fail();
  h.start(file);
  h.probes[0].done();
  assert.equal(h.translations, undefined);
  h.probes[1].done();
  assert.equal(h.translations.tracks[0].label, 'AAC');
});

test('default Tracks keeps selected external audio through a late probe, tracks and canplay', t => {
  const h = setup(t, [legacy, unified]);
  h.start({...file});
  const external = {selected:true, playing:true, ignore_translate:true};
  const menu = h.video().audioTracks.concat(external);
  menu[0].selected = false;
  h.L.PlayerPanel.setTracks(menu);
  h.probes[0].done();
  assert.equal(h.audio, menu);
  h.videoEvent('tracks', {tracks:h.video().audioTracks});
  h.videoEvent('canplay');
  assert.equal(h.audio, menu);
  assert.equal(h.audio[1].playing, true);
  assert.equal(h.audio[0].selected, false);
  assert.equal(h.translations.tracks[0].label, 'AAC');
});

for (const plugin of [legacy, unified]) {
  test(plugin + ' probes the play URL for preload and shares it between list, player and cache', t => {
    const h = setup(t, [plugin]);
    const preload = {...file, url:file.url + '&preload'};
    const play = {...file, url:file.url + '&play'};
    h.L.Torserver.toPlayUrl = url => url.replace('&preload','&play');
    h.renderFile(preload);
    assert.equal(new URL(h.probes[0].url, 'https://media.test').searchParams.get('media'), play.url);
    h.start(play);
    assert.equal(h.probes.length, 1);
    h.probes[0].done();
    h.destroy();
    h.start(preload);
    assert.equal(h.probes.length, 1);
    assert.equal(preload.url, file.url + '&preload');
  });
}

test('single-file GST metadata probes the original file once and never opens a playlist', t => {
  const h = setup(t, [legacy, unified]);
  const element = {...file, id:7, path:'folder\\nested/a b.mkv', url:'https://media.test/ts/gst/abc/master.m3u8?index=7&audio=0'};
  const direct = 'https://media.test/ts/stream/a%20b.mkv?link=abc&index=7&play';
  h.renderFile(element);
  assert.equal(new URL(h.probes[0].url, 'https://media.test').searchParams.get('media'), direct);
  h.start({...file, url:direct});
  h.probes[0].done();
  h.renderFile({...element, id:undefined});
  const item = h.renderFile({...element, id:undefined, ffprobe:streams});
  assert.equal(item.children.filter(c => !c.removed).length, 1);
  assert.equal(h.probes.length, 1);
  assert.match(element.url, /master\.m3u8/);
});

test('late custom subtitles lose only the unified adapter’s own embedded names', t => {
  const h = setup(t, [unified]);
  h.start({...file, ffprobe:streams});
  assert.equal(h.translations.subs[0].label, 'One');
  const custom = h.video().customSubs = [{index:0, label:'[ext] Studio'}];
  h.videoEvent('subs', {subs:custom});
  assert.equal(h.translations.subs, undefined);
  assert.equal(h.translations.tracks[0].label, 'AAC');
  delete h.video().customSubs;
  h.videoEvent('subs', {subs:h.video().textTracks});
  assert.equal(h.translations.subs[0].label, 'One');
  h.translations.subs = custom;
  h.video().customSubs = custom;
  h.videoEvent('subs', {subs:custom});
  assert.equal(h.translations.subs, custom);
});

test('legacy saves the selected native subtitle index and preserves existing indices', t => {
  const h = setup(t, [legacy]);
  h.video().textTracks[0].index = 42;
  h.start({...file, ffprobe:streams});
  h.subs[1].mode = 'showing';
  assert.equal(h.video().textTracks.find(track => track.selected).index, 1);
  assert.equal(h.video().textTracks[0].index, 42);
});

test('desktop browser defaults to unified, with explicit legacy override', t => {
  const h = setup(t, [legacy, unified]);
  h.storage.delete('homelab_direct_tracks');
  h.L.Platform = {is: name => name === 'browser'};
  assert.equal(h.L.HomelabDirectTracks.owner(), 'unified');
  h.storage.set('homelab_direct_tracks', 'legacy');
  assert.equal(h.L.HomelabDirectTracks.owner(), 'legacy');
  h.storage.delete('homelab_direct_tracks');
  h.L.Platform.is = name => name === 'webos';
  assert.equal(h.L.HomelabDirectTracks.owner(), 'legacy');
});

for (const plugin of [legacy, unified]) test(plugin + ' labels paired WebKit forced subtitles by native index', t => {
  const h = setup(t, [plugin]);
  h.video().textTracks = ['en', 'ru'].flatMap(language =>
    ['subtitles', 'forced'].map(kind => ({language, kind, mode: 'disabled'})));
  h.start({...file, ffprobe: streams});
  h.tick(250);
  const rows = plugin === unified ? h.translations.subs : h.subs;
  assert.equal(rows.length, 4);
  assert.deepEqual(Array.from(rows, row => row.language), ['en', 'en', 'ru', 'ru']);
  assert.deepEqual(Array.from(rows, row => /Принудительные/.test(row.label)), [false, true, false, true]);
});
