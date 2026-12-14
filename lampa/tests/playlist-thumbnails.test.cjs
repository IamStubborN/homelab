const {test} = require('node:test');
const assert = require('node:assert/strict');
const {harness} = require('./ux-harness.cjs');

function bus() {
  const handlers = {};
  return {follow(name, fn) { (handlers[name] ||= []).push(fn); }, send(name, value = {}) { for (const fn of [...(handlers[name] || [])]) fn(value); }};
}

// Models the native Lampa player/playlist ordering of the deployed client:
// the playlist module's start listener runs before the player marks itself opened,
// destroy empties the playlist, and the native "select" flow is destroy -> play -> set(saved).
function lampa(t, options = {}) {
  const h = harness(t), playerEvents = bus(), playlistEvents = bus(), lookups = [], renders = [];
  let opened = false, work = null, list = [], current = '', position = 0;
  function active() {
    const found = list.find(item => item.url === current) || (work && list.find(item => item.url === work.url)) ||
      (work && list.find(item => item.episode === work.episode && item.season === work.season));
    if (found) position = list.indexOf(found);
  }
  function set(value) { list = value; active(); playlistEvents.send('set', {playlist: list, position}); }
  h.L.PlayerPlaylist = {listener: playlistEvents, get: () => list, position: () => position, set, url: value => { current = value; }};
  h.L.Player = {listener: playerEvents, opened: () => opened, playdata: () => work, playlist: set};
  playerEvents.follow('start', data => { current = data.url; set(data.playlist && data.playlist.length ? data.playlist : list); });
  playerEvents.follow('destroy', () => { current = ''; list = []; position = 0; });
  playerEvents.follow('start', () => { opened = true; });
  // Native Next renderer: redraws on every set.
  playlistEvents.follow('set', e => { const next = e.playlist[e.position + 1]; if (next) renders.push(next.thumbnail); });
  h.L.Api.seasons = (card, seasons, done) => lookups.push({card, seasons, done});
  if (options.preferences) h.sync.preferences = options.preferences;
  h.run('plugins/playlist-thumbnails.js');
  const card = options.card || {id: 42, name: 'Fictional Series', backdrop_path: '/backdrop.jpg', source: 'tmdb'};
  const playlist = [1, 2, 3, 4].map(episode => ({season: 1, episode, url: 'media-' + episode, title: 'Episode ' + episode, card}));
  const model = {
    ...h, lookups, renders, playlist, position: () => position,
    play(data) { work = data; playerEvents.send('start', data); playerEvents.send('ready', data); },
    close() { work = false; opened = false; playerEvents.send('destroy'); },
    select(index) { const saved = list; model.close(); model.play(playlist[index]); set(saved); h.tick(0); },
    lampacStart(index = 0) { const first = playlist[index]; first.playlist = playlist; model.play(first); set(playlist); h.tick(0); },
    stills(at, values) { lookups[at].done({1: {episodes: values.map(([episode_number, still_path]) => ({episode_number, still_path}))}}); h.tick(0); },
  };
  return model;
}

const all = [[1, '/one.jpg'], [2, '/two.jpg'], [3, '/three.jpg'], [4, '/four.jpg']];

test('a fast still replaces the missing thumbnail with a single native re-render and no backdrop flash', t => {
  const h = lampa(t);
  h.lampacStart();
  assert.equal(h.lookups.length, 1);
  assert.equal(JSON.stringify(h.lookups[0].card), JSON.stringify({id: 42, source: 'tmdb'}));
  const before = h.renders.length;
  h.tick(200); h.stills(0, all);
  assert.equal(h.renders.length, before + 1);
  assert.equal(h.renders.at(-1), '/image/two.jpg');
  assert.ok(!h.renders.includes('/image/backdrop.jpg'));
  assert.deepEqual(h.playlist.map(x => x.url), ['media-1', 'media-2', 'media-3', 'media-4']);
  assert.equal(h.position(), 0);
});

test('the first set happens before the player is opened, so the ready path decorates', t => {
  const h = lampa(t);
  const first = h.playlist[0]; first.playlist = h.playlist;
  h.play(first);
  assert.equal(h.lookups.length, 0);
  h.tick(0);
  assert.equal(h.lookups.length, 1);
  h.stills(0, all);
  assert.equal(h.renders.at(-1), '/image/two.jpg');
});

test('a slow still shows a provisional backdrop and still applies when it arrives before the Lampa timeout', t => {
  const h = lampa(t);
  h.lampacStart();
  h.tick(2000);
  assert.equal(h.renders.at(-1), '/image/backdrop.jpg');
  h.tick(6000);
  h.stills(0, all);
  assert.equal(h.renders.at(-1), '/image/two.jpg');
  assert.equal(h.playlist[1].thumbnail, '/image/two.jpg');
});

test('episode switches reuse season metadata across the native destroy/start/set sequence', t => {
  const h = lampa(t);
  h.lampacStart(); h.stills(0, all);
  h.select(1);
  assert.equal(h.position(), 1);
  assert.equal(h.lookups.length, 1);
  assert.equal(h.renders.at(-1), '/image/three.jpg');
  h.select(2);
  assert.equal(h.lookups.length, 1);
  assert.equal(h.renders.at(-1), '/image/four.jpg');
});

test('empty metadata falls back to the backdrop once without refresh loops or repeated lookups', t => {
  const h = lampa(t);
  h.lampacStart(); h.stills(0, []);
  assert.equal(h.renders.at(-1), '/image/backdrop.jpg');
  const count = h.renders.length;
  h.tick(20000);
  assert.equal(h.renders.length, count);
  h.select(1);
  assert.equal(h.lookups.length, 1);
  assert.equal(h.renders.at(-1), '/image/backdrop.jpg');
});

test('valid native thumbnails are preserved and native null placeholders are repaired', t => {
  const h = lampa(t);
  h.playlist[1].thumbnail = 'https://images.example/t/p/w300null';
  h.playlist[2].thumbnail = 'https://images.example/provider.jpg';
  h.lampacStart(); h.stills(0, all);
  assert.equal(h.renders.at(-1), '/image/two.jpg');
  h.select(1);
  assert.equal(h.renders.at(-1), 'https://images.example/provider.jpg');
  assert.equal(h.playlist[2].thumbnail, 'https://images.example/provider.jpg');
});

test('non-TMDB cards look up stills by tmdb_id', t => {
  const h = lampa(t, {card: {id: 777, tmdb_id: 42, name: 'Fictional Series', source: 'catalog', backdrop_path: '/backdrop.jpg'}});
  h.lampacStart();
  assert.equal(JSON.stringify(h.lookups[0].card), JSON.stringify({id: 42, source: 'tmdb'}));
});

test('non-TMDB cards without tmdb_id skip the lookup and keep only the backdrop', t => {
  const h = lampa(t, {card: {id: 777, name: 'Fictional Series', source: 'catalog', backdrop_path: '/backdrop.jpg'}});
  h.lampacStart();
  assert.equal(h.lookups.length, 0);
  assert.equal(h.renders.at(-1), '/image/backdrop.jpg');
});

test('string item cards fall back to the playing card', t => {
  const h = lampa(t);
  const card = h.playlist[0].card;
  h.playlist.forEach(item => { item.card = 'tv_42'; });
  h.playlist[0].card = card;
  h.lampacStart();
  assert.equal(h.lookups.length, 1);
});

test('late stills cannot repaint after a profile change', t => {
  const h = lampa(t);
  h.lampacStart();
  const count = h.renders.length;
  h.profile('other'); h.stills(0, all); h.tick(20000);
  assert.equal(h.renders.length, count);
  assert.notEqual(h.playlist[1].thumbnail, '/image/two.jpg');
});

test('late stills cannot repaint after the player closes', t => {
  const h = lampa(t);
  h.lampacStart();
  const count = h.renders.length;
  h.close(); h.stills(0, all); h.tick(20000);
  assert.equal(h.renders.length, count);
});

test('a known season map fills every episode, so episode switches draw the still with no extra re-set', t => {
  const h = lampa(t);
  h.lampacStart(); h.stills(0, all);
  assert.deepEqual(h.playlist.map(x => x.thumbnail), ['/image/one.jpg', '/image/two.jpg', '/image/three.jpg', '/image/four.jpg']);
  const before = h.renders.length;
  h.select(1);
  assert.deepEqual(h.renders.slice(before), ['/image/three.jpg']);
  h.tick(5000);
  assert.equal(h.renders.length, before + 1);
});

test('a still arriving after the safety timeout replaces the backdrop on every row', t => {
  const h = lampa(t);
  h.lampacStart(); h.tick(16000);
  assert.equal(h.renders.at(-1), '/image/backdrop.jpg');
  h.stills(0, all);
  assert.equal(h.renders.at(-1), '/image/two.jpg');
  assert.ok(h.playlist.every(x => x.homelab_thumbnail === 'still'));
});

test('a miss is re-queried after its TTL and earlier backdrop rows are replaced', t => {
  const h = lampa(t);
  h.lampacStart(); h.stills(0, []);
  assert.equal(h.playlist[1].thumbnail, '/image/backdrop.jpg');
  h.tick(5 * 60 * 1000 + 1);
  h.select(1);
  assert.equal(h.lookups.length, 2);
  h.stills(1, all);
  assert.equal(h.playlist[1].thumbnail, '/image/two.jpg');
  assert.equal(h.renders.at(-1), '/image/three.jpg');
});

test('found season maps expire so airing shows pick up new stills', t => {
  const h = lampa(t);
  h.lampacStart(); h.stills(0, [[1, '/one.jpg'], [2, '/two.jpg']]);
  h.tick(6 * 60 * 60 * 1000 + 1);
  h.select(1);
  assert.equal(h.lookups.length, 2);
  h.stills(1, all);
  assert.equal(h.renders.at(-1), '/image/three.jpg');
});

test('the season cache evicts the least recently used entry beyond 32 seasons', t => {
  const h = lampa(t);
  h.lampacStart(); h.stills(0, all);
  const show = id => [1, 2].map(episode => ({card: {id, name: 'Show ' + id, source: 'tmdb'}, season: 1, episode, url: 'show-' + id + '-' + episode}));
  for (let id = 100; id < 132; id++) { h.L.Player.playlist(show(id)); h.stills(h.lookups.length - 1, [[2, '/s' + id + '.jpg']]); }
  assert.equal(h.lookups.length, 33);
  h.L.Player.playlist(show(100)); h.tick(0);
  assert.equal(h.lookups.length, 33);
  h.L.Player.playlist(show(42)); h.tick(0);
  assert.equal(h.lookups.length, 34);
});

test('a profile change drops a pending lookup and queries again for the new profile', t => {
  const h = lampa(t);
  h.lampacStart();
  h.profile('other');
  h.L.Player.playlist(h.playlist); h.tick(0);
  assert.equal(h.lookups.length, 2);
  h.stills(0, [[2, '/stale.jpg']]);
  assert.notEqual(h.playlist[1].thumbnail, '/image/stale.jpg');
  h.stills(1, all);
  assert.equal(h.renders.at(-1), '/image/two.jpg');
});

test('repeated re-sets during a stuck lookup still produce a single still repaint', t => {
  const h = lampa(t);
  h.lampacStart();
  for (let i = 0; i < 20; i++) h.L.Player.playlist(h.playlist);
  const before = h.renders.length;
  h.stills(0, all);
  assert.equal(h.renders.length, before + 1);
  assert.equal(h.lookups.length, 1);
});

test('the native playlist list shows progress, a watched mark and «Сейчас» on episode stills', t => {
  const h = lampa(t);
  h.lampacStart(); h.stills(0, all);
  const list = h.L.PlayerPlaylist.get();
  list[0].selected = true; list[0].timeline = {percent: 10, time: 12, duration: 120};
  list[1].timeline = {percent: 95, time: 1140, duration: 1200};
  list[2].timeline = {percent: 50, time: 600, duration: 1200};
  h.video().currentTime = 60; h.video().duration = 120;
  const active = {title: 'Плейлист', items: list};
  h.L.Select.listener.send('preshow', {active});
  assert.equal(typeof active.onDraw, 'function');
  const rows = active.items.map(entry => { const row = h.window.$('<div class="selectbox-item selector"></div>'); active.onDraw(row, entry); return row; });
  const parts = row => ({state: row.find('.selectbox-item__title').children[0], icon: row.find('.selectbox-item__icon')});
  const current = parts(rows[0]);
  assert.ok(rows[0].hasClass('homelab-playlist-item--current'));
  assert.equal(current.state.children[0].text(), 'Сейчас'); assert.equal(current.state.children[1].text(), ' осталось 1 мин');
  assert.equal(current.icon.children[0].find('div').attrs['style:width'], '50%', 'current progress is live from the video');
  assert.ok(rows[1].hasClass('homelab-playlist-item--watched'));
  assert.equal(parts(rows[1]).state.children[0].text(), 'Просмотрено');
  assert.ok(parts(rows[1]).icon.children.some(child => child.classes.has('homelab-playlist-done')));
  assert.equal(parts(rows[2]).state.children[0].text(), 'осталось 10 мин');
  assert.ok(!rows[3].find('.selectbox-item__title').children.some(child => child.hasClass('homelab-playlist-state')));
});

test('other selects and a closed player are never decorated', t => {
  const h = lampa(t);
  const other = {title: 'Другое', items: [{title: 'x'}]};
  h.L.Select.listener.send('preshow', {active: other}); assert.equal(other.onDraw, undefined);
  h.lampacStart(); const list = h.L.PlayerPlaylist.get(); h.close();
  const late = {items: list}; h.L.Select.listener.send('preshow', {active: late}); assert.equal(late.onDraw, undefined);
});

test('the last episode still loads the season stills for the list without a Next card', t => {
  const h = lampa(t);
  h.lampacStart(3);
  assert.equal(h.lookups.length, 1);
  h.stills(0, all);
  assert.equal(h.playlist[0].thumbnail, '/image/one.jpg');
});

test('a Lampac episode started with a quality URL and no numbers is still found as the playing item', t => {
  const h = lampa(t), card = h.playlist[0].card, nexts = [];
  // Fictional provider without season/episode on its items; the episode plays a quality URL, so the
  // native matcher (url, then numbers where undefined matches undefined) lands on item 0.
  const list = [1, 2, 3, 4].map(n => ({url: 'call-' + n, title: 'Серия ' + n + ' · Name ' + n, card}));
  list[2].url = 'master-3';
  h.L.PlayerPlaylist.listener.follow('set', e => nexts.push(e.playlist[e.position + 1] && e.playlist[e.position + 1].title));
  h.play({url: 'q1080-3', quality: {'1080p': 'q1080-3'}, title: 'Серия 3 · Name 3', card, playlist: list}); h.tick(0);
  assert.equal(h.position(), 2, 'the playing episode is the current item');
  assert.equal(nexts.at(-1), 'Серия 4 · Name 4', 'Next points at the following episode');
  list[0].selected = true;
  h.L.Select.listener.send('preshow', {active: {items: list}});
  assert.deepEqual(list.map(entry => !!entry.selected), [false, false, true, false], 'the playlist opens on the playing episode');
});

test('the Next card shows the episode name without the number prefix', t => {
  const h = lampa(t);
  const title = h.L.PlayerPanel.render().find('.player-next__episode-title');
  title.text('Серия 33 · Когда-нибудь');
  h.lampacStart(); h.tick(0);
  assert.equal(title.text(), 'Когда-нибудь');
});

test('compact episode labels survive Next and do not repeat in playlist metadata', t => {
  const h = lampa(t);
  const title = h.L.PlayerPanel.render().find('.player-next__episode-title');
  title.text('S1 E2 · Story');
  h.playlist[1].title = 'S1 E2 · Story';
  h.lampacStart(); h.tick(0);
  assert.equal(title.text(), 'S1 E2 · Story');
  const row = openCinema(h).rows[1];
  assert.equal(row.find('.selectbox-item__title').text(), 'Story');
  assert.match(row.find('.homelab-playlist-meta').text(), /^S1 E2(?: · |$)/);
});

test('older special titles preserve season zero and movie titles are left alone', t => {
  const h = lampa(t);
  h.playlist[1] = {url:'special', title:'Спецвыпуск 3 · Bonus', card:h.playlist[0].card};
  h.playlist[2] = {url:'movie', title:'E5 · Film', card:{id:99, title:'E5 · Film'}};
  h.lampacStart();
  const {rows} = openCinema(h);
  assert.equal(rows[1].find('.selectbox-item__title').text(), 'Bonus');
  assert.match(rows[1].find('.homelab-playlist-meta').text(), /^S0 E3/);
  assert.equal(rows[2].find('.selectbox-item__title').text(), 'E5 · Film');
  assert.equal(rows[2].find('.homelab-playlist-meta').text(), '');
});

test('the playing item is found through its quality map when titles do not help', t => {
  const h = lampa(t), card = h.playlist[0].card;
  const list = [1, 2, 3].map(n => ({url: 'master-' + n, title: 'Same', card}));
  h.play({url: 'q1080-2', quality: {'1080p': 'q1080-2', '720p': 'master-2'}, title: 'Other', card, playlist: list}); h.tick(0);
  assert.equal(h.position(), 1);
});

test('the first opening sizes the playlist window before Lampa scrolls to the playing episode', t => {
  const h = lampa(t), sized = [];
  // Lampa scrolls to the selected row in toggle(), then sets the window height in Layer.update():
  // with no height yet the first opening clamped the scroll to the top of the list.
  h.L.Layer.update = where => sized.push(where);
  h.lampacStart(); const list = h.L.PlayerPlaylist.get(), html = h.window.$('<div class="selectbox"></div>');
  const active = {items: list};
  h.L.Select.listener.send('preshow', {active});
  h.L.Select.listener.send('fullshow', {active, html});
  assert.equal(sized.length, 1); assert.equal(sized[0], html);
  h.L.Select.listener.send('fullshow', {active: {items: [{title: 'x'}]}, html});
  assert.equal(sized.length, 1, 'other selects are left alone');
});

test('a single-item playlist hides the native playlist button; a series keeps it', t => {
  const h = lampa(t);
  const box = h.L.PlayerPanel.render().find('.player-panel__playlist-buttons');
  h.L.PlayerPlaylist.listener.follow('set', () => {});
  const movie = {url: 'movie', title: 'Fictional Movie', card: {id: 7, title: 'Fictional Movie', source: 'tmdb'}};
  box.removeClass('hide'); h.play({...movie, playlist: [movie]}); h.tick(0);
  assert.ok(box.hasClass('hide'), 'a movie has nothing to pick');
  let menus = 0; h.L.PlayerPanel.listener.follow('playlist', () => menus++);
  h.L.PlayerPanel.listener.send('playlist', {}); assert.equal(menus, 0, 'the Down key opens no one-row menu either');
  h.close(); box.removeClass('hide'); h.lampacStart();
  assert.ok(!box.hasClass('hide'), 'episodes keep the button');
  h.L.PlayerPanel.listener.send('playlist', {}); assert.equal(menus, 1, 'episodes still open the playlist');
});

function openCinema(h, onSelect = () => {}) {
  const active = {items: h.playlist, onSelect}, html = h.window.$('<div class="selectbox"></div>');
  h.L.Select.listener.send('preshow', {active});
  html.append(html.find('.selectbox__head'));
  const rows = active.items.map(item => {
    const row = h.window.$('<div class="selectbox-item selector"></div>');
    row.append(row.find('.selectbox-item__icon')).append(row.find('.selectbox-item__title'));
    active.onDraw(row, item);
    return row;
  });
  h.L.Select.listener.send('fullshow', {active, html});
  return {active, html, rows, toggle: html.find('.homelab-playlist-spoilers')};
}

test('a provider still arriving during lookup wins over both the timer and the TMDB result', t => {
  const h = lampa(t);
  h.lampacStart();
  h.playlist[1].thumbnail = '/provider.jpg';
  h.tick(2000); h.stills(0, all);
  assert.equal(h.playlist[1].thumbnail, '/provider.jpg');
});

test('cinema keeps native selection, jumps seasons and only loads frames around remote focus', t => {
  const h = lampa(t), chosen = [];
  for (let i = 4; i < 300; i++) h.playlist.push({season: i < 150 ? 1 : 2, episode: i % 150 + 1, title: 'Film ' + i, url: 'call-' + i});
  h.playlist.forEach((item, i) => { item.thumbnail = '/frame-' + i; });
  h.lampacStart(75);
  const {active, rows, html} = openCinema(h, item => chosen.push(item));
  assert.ok(html.hasClass('homelab-playlist'));
  assert.ok(active.items[75].selected);
  assert.ok(active.items.every(item => !item.thumbnail), 'native Select would load every thumbnail eagerly');
  assert.equal(rows[75].find('.homelab-playlist-image').attr('src'), '/frame-75');
  assert.equal(rows[150].find('.homelab-playlist-image').attr('src'), undefined);
  html.find('.homelab-playlist-season').trigger('hover:enter');
  assert.equal(rows[150].find('.homelab-playlist-image').attr('src'), '/frame-150');
  assert.match(rows[150].find('.homelab-playlist-meta').text(), /S2 E1/);
  h.L.Select.listener.send('hide', {active});
  assert.ok(!html.hasClass('homelab-playlist'));
  active.onSelect(active.items[150]);
  assert.deepEqual(chosen, [h.playlist[150]]);
  assert.equal(h.position(), 75);
});

test('spoiler protection masks unwatched titles and stills while keeping progress and watched rows', t => {
  const h = lampa(t), writes = [];
  h.sync.preferences = {get: (key, fallback) => key === 'spoilers' && fallback === false,
    set: (key, value) => writes.push([key, value])};
  h.playlist[2].timeline = {percent: 98};
  h.lampacStart(); h.stills(0, all);
  const {rows, toggle} = openCinema(h);
  assert.equal(rows[1].find('.selectbox-item__title').text(), 'S1 E2');
  assert.equal(rows[1].find('.homelab-playlist-image').attr('src'), undefined);
  assert.equal(rows[2].find('.homelab-playlist-image').attr('src'), '/image/three.jpg');
  toggle.trigger('hover:enter');
  assert.deepEqual(writes, [['spoilers', false]]);
  assert.equal(rows[1].find('.homelab-playlist-image').attr('src'), '/image/two.jpg');
  assert.equal(rows[1].find('.selectbox-item__title').text(), 'Episode 2');
  assert.equal(h.playlist[1].title, 'Episode 2');
});

test('spoiler fallback is profile specific and removes already loaded frames', t => {
  const h = lampa(t);
  h.lampacStart(); h.stills(0, all);
  const view = openCinema(h);
  view.toggle.trigger('hover:enter');
  assert.equal(view.rows[1].find('.homelab-playlist-image').attr('src'), undefined);
  h.L.Select.listener.send('hide', {active: view.active});
  assert.equal(openCinema(h).rows[1].find('.selectbox-item__title').text(), 'S1 E2');
  h.profile('other');
  assert.equal(openCinema(h).rows[1].find('.selectbox-item__title').text(), 'Episode 2');
});

test('late season metadata upgrades a fallback in place with duration and recovers from missing images', t => {
  const h = lampa(t);
  h.playlist[1].card.seasons = [{season_number: 1, poster_path: '/season.jpg'}];
  h.playlist[1].title = 'Серия 2';
  h.lampacStart(); h.tick(1800);
  const {rows} = openCinema(h), row = rows[1], image = row.find('.homelab-playlist-image');
  assert.equal(image.attr('src'), '/image/season.jpg');
  h.lookups[0].done({1: {episodes: [{episode_number: 2, still_path: '/two.jpg', name: 'Пилот', runtime: 43}]}});
  h.tick(0);
  assert.equal(image.attr('src'), '/image/two.jpg');
  assert.equal(row.find('.selectbox-item__title').text(), 'Пилот');
  assert.match(row.find('.homelab-playlist-meta').text(), /43 мин/);
  image.trigger('error'); assert.equal(image.attr('src'), '/image/season.jpg');
  image.trigger('error'); assert.equal(image.attr('src'), '/image/backdrop.jpg');
  image.trigger('error'); assert.equal(image.attr('src'), undefined);
});

test('saved TMDB paths survive a cold season lookup without persisting provider URLs', t => {
  const h = lampa(t);
  h.playlist[2].thumbnail = 'https://images.example/private?token=temporary';
  h.lampacStart(); h.stills(0, all);
  assert.ok(!JSON.stringify([...h.storage]).includes('temporary'));
  h.close();
  h.tick(6 * 60 * 60 * 1000 + 1);
  h.playlist.forEach(item => { delete item.thumbnail; delete item.homelab_thumbnail; });
  h.lampacStart();
  h.stills(1, []);
  assert.equal(h.playlist[1].thumbnail, '/image/two.jpg');
  assert.equal(openCinema(h).rows[1].find('.homelab-playlist-image').attr('src'), '/image/two.jpg');
});

test('profile change closes the old panel and disconnects lazy image observers', t => {
  const h = lampa(t);
  let disconnected = false;
  h.window.IntersectionObserver = class { observe() {} disconnect() { disconnected = true; } };
  h.lampacStart();
  const {html, rows} = openCinema(h);
  h.profile('other');
  assert.equal(html.hasClass('homelab-playlist'), false);
  assert.equal(disconnected, true);
  h.stills(0, all);
  assert.notEqual(rows[1].find('.homelab-playlist-image').attr('src'), '/image/two.jpg');
});

test('native trailer playlists retain titles, images and selection with or without spoiler protection', t => {
  const h = lampa(t);
  const trailers = ['Teaser', 'Trailer'].map(title => ({title, thumbnail: '/' + title, url: 'clip-' + title}));
  for (const hidden of [true, false]) {
    h.sync.preferences = {get: () => hidden};
    h.play(trailers[0]); h.L.Player.playlist(trailers); h.tick(0);
    const onSelect = () => {}, active = {items: trailers, onSelect};
    h.L.Select.listener.send('preshow', {active});
    assert.equal(active.items, trailers);
    assert.equal(active.onSelect, onSelect);
    assert.equal(active.onDraw, undefined);
    assert.ok(!h.L.PlayerPanel.render().find('.player-next').hasClass('homelab-playlist-mask'));
    assert.equal(h.lookups.length, 0);
    h.close();
  }
});

test('timeline-only numbering resolves repeated titles, native Next, TMDB stills and season navigation', t => {
  const h = lampa(t);
  h.playlist.forEach((entry, i) => {
    entry.timeline = {season: i === 3 ? '4' : '3', episode: i === 3 ? '1' : String(7 + i)};
    entry.title = 'Same';
    delete entry.episode; delete entry.season;
  });
  h.play({...h.playlist[1], url: 'quality-8', playlist: h.playlist}); h.tick(0);
  assert.equal(h.position(), 1);
  assert.equal(h.lookups[0].seasons[0], 3);
  h.lookups[0].done({3: {episodes: [{episode_number: 9, still_path: '/nine.jpg'}]}}); h.tick(0);
  assert.equal(h.renders.at(-1), '/image/nine.jpg');
  const {rows, html, active} = openCinema(h);
  assert.ok(active.items[1].selected);
  assert.match(rows[0].find('.homelab-playlist-meta').text(), /S3 E7/);
  assert.equal(rows[2].find('.homelab-playlist-image').attr('src'), '/image/nine.jpg');
  assert.match(html.find('.homelab-playlist-season').text(), /4/);
  assert.equal(h.lookups[1].seasons[0], 4);
  assert.ok(h.playlist.every(item => item.episode === undefined && item.season === undefined));
});

test('reopening a playlist under another owner never reveals the old timeline or selection', t => {
  const h = lampa(t, {preferences: {get: () => true}});
  h.playlist[1].timeline = {percent: 95};
  h.lampacStart(); h.stills(0, all);
  const a = openCinema(h);
  assert.ok(a.rows[1].hasClass('homelab-playlist-item--watched'));
  h.profile('other');
  h.L.Player.playlist(h.playlist);
  const b = openCinema(h, () => assert.fail('must not launch the previous owner timeline'));
  b.active.onSelect(b.active.items[1]);
  assert.ok(!b.rows.some(row => row.hasClass('homelab-playlist-item--watched')));
  assert.ok(!b.active.items.some(item => item.selected));
  assert.equal(b.rows[1].find('.selectbox-item__title').text(), 'S1 E2');
  assert.equal(b.rows[1].find('.homelab-playlist-image').attr('src'), undefined);
  assert.ok(h.L.PlayerPanel.render().find('.player-next').hasClass('homelab-playlist-mask'));
  h.profile('a');
  assert.ok(openCinema(h).rows[1].hasClass('homelab-playlist-item--watched'));
});

test('late profile preferences mask and restore an open menu and Next without reopening', t => {
  let hidden = false, notify;
  const h = lampa(t, {preferences: {get: () => hidden, subscribe(fn) { notify = fn; }}});
  h.lampacStart(); h.stills(0, all);
  const {rows, toggle} = openCinema(h), next = h.L.PlayerPanel.render().find('.player-next');
  const img = rows[1].find('.homelab-playlist-image');
  assert.equal(img.attr('src'), '/image/two.jpg');
  hidden = true; notify();
  assert.equal(img.attr('src'), undefined);
  assert.match(toggle.text(), /Вкл/);
  assert.ok(next.hasClass('homelab-playlist-mask'));
  hidden = false; notify();
  assert.equal(img.attr('src'), '/image/two.jpg');
  assert.ok(!next.hasClass('homelab-playlist-mask'));
});

test('manual watch marks survive runtime enrichment while live playback at zero stays at zero', t => {
  const h = lampa(t, {preferences: {get: () => true}});
  h.playlist.forEach(item => { item.timeline = {percent: 95, time: 0, duration: 2800}; });
  h.lampacStart(); h.stills(0, all);
  const {rows} = openCinema(h);
  assert.ok(rows[1].hasClass('homelab-playlist-item--watched'));
  assert.ok(!h.L.PlayerPanel.render().find('.player-next').hasClass('homelab-playlist-mask'));
  assert.equal(rows[0].find('.selectbox-item__icon').children[0].find('div').attrs['style:width'], '0%');
});

for (const hidden of [true, false]) test('rapid focus bounds pending season requests and owner checks, spoilers=' + hidden, t => {
  const h = lampa(t, {preferences: {get: () => hidden}});
  const card = h.playlist[0].card;
  h.playlist.length = 0;
  for (let season = 1; season <= 300; season++) h.playlist.push({season, episode: 1, title: 'Episode', url: 'call-' + season, card});
  h.lampacStart();
  const {rows} = openCinema(h);
  let checks = 0;
  const scope = h.sync.scope;
  h.sync.scope = () => { checks++; return scope(); };
  rows.forEach(row => row.trigger('hover:focus'));
  h.tick(200);
  assert.ok(checks <= 5, 'focus should reuse the subscribed profile, got ' + checks);
  assert.ok(h.lookups.length <= (hidden ? 2 : 4), 'season lookups: ' + h.lookups.length);
  if (!hidden) {
    h.lookups[0].done({});
    h.tick(200);
    assert.ok(h.lookups.some(job => job.seasons[0] === 300), 'retry the current focus when capacity returns');
  }
});

test('a bonus keeps its own title and frame without disabling episode spoiler protection', t => {
  const h = lampa(t, {preferences: {get: () => true}});
  const bonus = {season: 0, episode: 0, title: 'EXTRA', thumbnail: '/extra.jpg', url: 'bonus'};
  h.playlist.push(bonus);
  h.lampacStart(); h.stills(0, all);
  const {active, rows, html} = openCinema(h);
  assert.equal(rows[1].find('.selectbox-item__title').text(), 'S1 E2');
  assert.equal(rows[1].find('.homelab-playlist-image').attr('src'), undefined);
  assert.equal(rows[4].find('.selectbox-item__title').text(), 'EXTRA');
  assert.equal(rows[4].find('.homelab-playlist-meta').text(), '');
  assert.equal(rows[4].find('.homelab-playlist-image').attr('src'), '/extra.jpg');
  assert.equal(html.querySelectorAll('.homelab-playlist-season').length, 0);
  assert.ok(active.items.every(item => !item.thumbnail && !item.title));
});
