const {test} = require('node:test');
const assert = require('node:assert/strict');
const {harness, flush} = require('./ux-harness.cjs');

// Fictional fixtures only.
const hash = 'c'.repeat(40), DAY = 86400000;
const saved = {card: 'tv_42', title: 'Series', kind: 'torrent', torrent: hash, index: 2, timeline: '123', season: 1, episode: 2, position: 30, duration: 120, observed: 1000};
async function row(t, items, setup = () => {}, params) {
  const h = harness(t); setup(h); h.run('mods/HomelabSync/continue.js'); let instance;
  h.rows[0].call(params)(data => { instance = data.params.createInstance(); instance.create(); });
  h.calls[0].finish({version: 1, items}); await flush();
  const last = name => h.elements.filter(e => e.classes.has(name) && !e.removed).at(-1);
  const overlay = () => h.elements.filter(e => e.classes.has('homelab-resume-progress') && !e.removed).at(-1).find('.card-watched__body').children[0].find('span').content;
  const all = name => h.elements.filter(e => e.classes.has(name) && !e.removed);
  return {...h, row: instance, last, all, overlay};
}

test('a tile has no footer: episode and remaining time are in the focus overlay, progress and source on the poster', async t => {
  const h = await row(t, [saved]);
  assert.equal(h.all('homelab-resume-meta').length, 0);
  assert.equal(h.overlay(), 'S1 E2 · осталось 2 мин');
  const bar = h.last('homelab-resume-bar');
  assert.equal(bar.hasClass('hide'), false); assert.equal(bar.find('div').attrs['style:width'], '25%');
  assert.equal(h.last('homelab-resume-badge').text(), 'Торрент');
  assert.equal(h.last('card').find('.card__age').removed, true, 'no year/time line under the title');
});

test('a finished episode reads as the next one without a progress bar, and online records show their provider', async t => {
  const h = await row(t, [{...saved, position: 110, kind: 'online', torrent: null, index: 0, online: {provider: 'fictional', voice: 'Voice', season_index: 0}}]);
  assert.equal(h.overlay(), 'Следующая: S1 E3');
  assert.equal(h.last('homelab-resume-bar').hasClass('hide'), true);
  assert.equal(h.last('homelab-resume-badge').text(), 'Fictional');
});

test('episode progress combines the actual captured episode with individual synced rows, including specials', async t => {
  function record(card, season, episode, position, watched_at, deleted) {
    return {duration:100, position, watched_at, deleted, extra: JSON.stringify({card,season,episode})};
  }
  const h = await row(t, [saved], h => h.syncRows([
    record('tv_42', 1, 2, 55, 10), record('tv_42', 1, 3, 92, 12), record('tv_42', 1, 3, 9, 8),
    record('tv_42', 1, 5, 65, 16), record('tv_42', 0, 4, 76, 17), record('tv_42', 1, 6, 90, 19, true),
    record('tv_43', 1, 4, 90, 20), record('tv_42', 2, 4, 90, 21)
  ]));
  const api = h.window.homelabContinue;
  assert.deepEqual({...api.episodeProgress('tv_42', 1)}, {2:25, 3:92, 5:65});
  assert.deepEqual({...api.episodeProgress('tv_42', 0)}, {4:76});
  h.syncRows([record('tv_42', 1, 5, 5, 23)]); h.syncPublish();
  assert.deepEqual({...api.episodeProgress('tv_42', 1)}, {2:25, 5:5});
});

test('auto-advance marks the completed episode, not the next episode', async t => {
  const h = await row(t, [{...saved, position:120}]);
  const api = h.window.homelabContinue;
  assert.equal(api.find('tv_42').episode, 3);
  assert.deepEqual({...api.episodeProgress('tv_42', 1)}, {2:100});
});

test('unknown season keeps an episode number without inventing a special', async t => {
  const h = await row(t, [], h => h.syncRows([{hash: '9', watched_at: 5, position: 40, duration: 120, extra: JSON.stringify({card: 'tv_44', episode: 7})}]));
  assert.match(h.overlay(), /^E7 · /);
  h.last('homelab-resume-card').trigger('hover:long');
  assert.match(h.select().items[0].subtitle, /^E7 · /);
});

test('long remaining time uses short human Russian copy in the overlay', async t => {
  const h = await row(t, [{...saved, card: 'movie_7', season: 0, episode: 0, position: 600, duration: 6000}]);
  assert.equal(h.overlay(), 'осталось 1 ч 30 мин');
});

test('the focus overlay marks watched and started episodes of the season and highlights the current one', async t => {
  const season = Array.from({length: 6}, (_, i) => ({season_number: 1, episode_number: i + 1, name: 'Episode ' + (i + 1)}));
  const h = await row(t, [saved], h => {
    h.syncRows([
      {hash: '3', watched_at: 2, position: 118, duration: 120, extra: JSON.stringify({card: 'tv_42', season: 1, episode: 3})},
      {hash: '4', watched_at: 2, position: 60, duration: 120, extra: JSON.stringify({card: 'tv_42', season: 1, episode: 4})},
      {hash: '5', watched_at: 2, position: 60, duration: 120, extra: JSON.stringify({card: 'tv_42', season: 2, episode: 5})}]);
  });
  h.L.Api.sources.tmdb.get = (path, params, done) => done({episodes: season});
  h.last('homelab-resume-card').addClass('focus').trigger('hover:focus'); h.tick(500);
  const lines = h.last('homelab-resume-progress').find('.card-watched__body').children;
  assert.deepEqual(lines.map(x => x.find('span').content), ['S1 E2 · Episode 2', 'S1 E3 · Episode 3', 'S1 E4 · Episode 4', 'S1 E5 · Episode 5', 'S1 E6 · Episode 6']);
  assert.ok(lines[0].hasClass('homelab-ep--current'));
  assert.ok(lines[1].hasClass('homelab-ep--watched')); assert.equal(lines[1].children.length, 0);
  assert.equal(lines[2].children[0].find('div').attrs['style:width'], '50%');
  assert.equal(lines[3].children.length, 0, 'another season never marks this one');
});

test('a long title stays intact and both actions use Latin S1 E10', async t => {
  const title = 'Длинное название сериала с дополнительным описанием второго приключения';
  const h = await row(t, [{...saved, title, episode: 10}]);
  h.last('homelab-resume-card').trigger('hover:long');
  const menu = h.select();
  assert.equal(menu.title, title);
  assert.equal(typeof menu.onFullDraw, 'function');
  assert.equal(menu.items.find(x => x.action === 'source').subtitle, 'S1 E10 · Все озвучки, источники и торренты');
  assert.equal(menu.items.find(x => x.action === 'watched').subtitle, 'S1 E10 · в ряду останется следующая');
});

test('long press puts browsing and details first; marking watched advances the series with its captured source', async t => {
  const h = await row(t, [saved, {...saved, card: 'tv_43', title: 'Other'}]);
  h.elements.find(e => e.classes.has('homelab-resume-card')).trigger('hover:long');
  assert.deepEqual([...h.select().items].map(x => x.title), ['Все источники', 'Открыть карточку', 'Отметить просмотренным', 'Я уснул', 'Отложить сериал', 'Убрать из ряда']);
  h.choose(h.select().items.find(x => x.action === 'watched'));
  const body = JSON.parse(h.calls.at(-1).options.body);
  assert.equal(body.position, 120); assert.equal(body.duration, 120); assert.equal(body.episode, 2);
  assert.equal(body.kind, 'torrent'); assert.equal(body.torrent, hash); assert.equal(body.timeline, '123');
  const item = h.window.homelabContinue.list().find(x => x.card === 'tv_42');
  assert.equal(item.episode, 3); assert.deepEqual({...item.advance}, {season: 1, episode: 2});
  assert.equal(h.overlay().length > 0, true);
});

test('marking a movie watched removes it from the row', async t => {
  const h = await row(t, [{...saved, card: 'movie_7', season: 0, episode: 0}]);
  assert.equal(h.window.homelabContinue.watched(h.window.homelabContinue.list()[0]), true);
  assert.equal(h.window.homelabContinue.list().length, 0);
});

test('native-only progress without a captured source cannot be marked watched', async t => {
  const native = await row(t, [], h => h.syncRows([{hash: '9', watched_at: 5, position: 40, duration: 120, extra: JSON.stringify({card: 'tv_44', season: 1, episode: 1})}]));
  native.elements.filter(e => e.classes.has('homelab-resume-card')).at(-1).trigger('hover:long');
  assert.deepEqual([...native.select().items].map(x => x.title), ['Все источники', 'Открыть карточку', 'Я уснул', 'Отложить сериал', 'Убрать из ряда']);
});

test('choose source opens the picker for the exact episode and position instead of the captured source', async t => {
  const picks = [];
  const h = await row(t, [saved], h => { h.window.HomelabSources = {browse(item, movie) { picks.push({item, movie}); return true; }}; });
  h.elements.find(e => e.classes.has('homelab-resume-card')).trigger('hover:long');
  h.choose(h.select().items.find(x => x.action === 'source'));
  assert.equal(picks.length, 1); assert.equal(picks[0].item.episode, 2); assert.equal(picks[0].item.position, 30);
  assert.equal(h.L.sourceLookup, undefined, 'the captured torrent is not opened');
});

test('an online next episode in another season cannot be marked watched with the old season index', async t => {
  const online = {...saved, kind: 'online', torrent: null, index: 0, online: {provider: 'fictional', voice: 'Voice', season_index: 0}, title: undefined, season: 1, episode: 2, position: 115};
  const h = await row(t, [online], h => { h.L.Api.sources.tmdb.get = (path, params, done) => done({id: 42, name: 'Series', original_name: 'Series', seasons: [{season_number: 1, episode_count: 2}, {season_number: 2, episode_count: 5}]}); });
  const [item] = h.window.homelabContinue.list();
  assert.equal(item.season, 2); assert.equal(item.episode, 1);
  assert.equal(h.window.homelabContinue.watched(item), false);
  h.elements.filter(e => e.classes.has('homelab-resume-card')).at(-1).trigger('hover:long');
  assert.deepEqual([...h.select().items].map(x => x.title), ['Все источники', 'Открыть карточку', 'Я уснул', 'Отложить сериал', 'Убрать из ряда']);
});

test('programmatic refocus of the row does not replay the card bounce; a remote move does', async t => {
  const h = await row(t, [saved, {...saved, card: 'tv_43', title: 'Other', observed: 900}]);
  const element = h.all('homelab-resume-row')[0];
  h.tick(1000); h.row.toggle();
  assert.equal(element.hasClass('homelab-resume-quiet'), true, 'startup and reload refocus stay still');
  h.L.Controller.controllers.homelab_resume.right();
  assert.equal(element.hasClass('homelab-resume-quiet'), false, 'a remote move bounces the next card');
});

test('at start the cursor stays at the start of the row when the server reorders the cached list', async t => {
  const h = harness(t), a = {...saved, card: 'tv_42', title: 'A', observed: 1000}, b = {...saved, card: 'tv_43', title: 'B', observed: 900};
  h.storage.set('homelab_continue_cache', {scope: 'a', items: [a, b], metadata: {}});
  h.run('mods/HomelabSync/continue.js'); let instance;
  h.rows[0].call()(data => { instance = data.params.createInstance(); instance.create(); });
  const tiles = h.elements.filter(e => e.classes.has('homelab-resume-card')), [tileA, tileB] = tiles, focused = [];
  const original = h.L.Controller.collectionFocus; h.L.Controller.collectionFocus = node => { focused.push(node); original(node); };
  instance.toggle(); assert.equal(focused.at(-1), tileA);
  h.calls[0].finish({version: 1, items: [a, {...b, observed: 3000}]}); await flush();
  assert.equal(focused.at(-1), tileB, 'B moved to the front and takes the cursor');
  h.L.Controller.controllers.homelab_resume.right(); assert.equal(focused.at(-1), tileA);
  h.window.homelabContinue.load(); h.calls.at(-1).finish({version: 1, items: [a, {...b, observed: 6000}]}); await flush();
  assert.equal(focused.at(-1), tileA, 'after a remote move the cursor follows its card');
});

test('titles, posters and the episode list from the last session render at once on the next start', async t => {
  const h = await row(t, [{...saved, title: undefined}], h => {
    h.L.Api.sources.tmdb.get = () => {};
    h.storage.set('homelab_continue_cache', {scope: 'a', items: [], metadata: {tv_42: {title: 'Cached title', poster: '/cached.jpg', bad: '<x>'}, 'bad key': {title: 'x'}}});
    h.storage.set('homelab_continue_episodes', {'a|tv_42:1:2': [{episode_number: 2, name: 'Second'}, {episode_number: 3, name: 'Third'}]});
  });
  const shown = h.window.homelabContinue.list()[0];
  assert.equal(shown.title, 'Cached title'); assert.equal(shown.poster, '/cached.jpg');
  assert.equal(h.overlay(), 'S1 E2 · Second', 'the cached episode list is painted before any lookup');
  const stored = h.storage.get('homelab_continue_cache');
  assert.deepEqual(Object.keys(stored.metadata), ['tv_42']);
  assert.equal(stored.metadata.tv_42.bad, undefined);
});

test('titles of cards known only from Lampa history are kept for the next start', async t => {
  let done;
  const h = await row(t, [], h => {
    h.L.Api.sources.tmdb.get = (url, params, ok) => { done = ok; };
    h.syncRows([{hash: '7', watched_at: 5, position: 30, duration: 120, extra: JSON.stringify({card: 'tv_77', season: 1, episode: 1})}]);
  });
  assert.ok(done, 'the native-only card asks TMDB for its title');
  done({name: 'Native Series', poster_path: '/native.jpg', seasons: [{season_number: 1, episode_count: 10}]}); await flush();
  const stored = h.storage.get('homelab_continue_cache');
  assert.equal(stored.metadata.tv_77.title, 'Native Series');
  assert.equal(stored.metadata.tv_77.poster, '/native.jpg');
});

const finished = {...saved, position: 110, observed: Date.parse('2026-10-01T20:00:00Z')};
const cachedMeta = aired => h => {
  h.L.Api.sources.tmdb.get = () => {};
  h.storage.set('homelab_continue_cache', {scope: 'a', items: [], metadata: {tv_42: {title: 'Series', seasons: {1: 10}, aired}}});
};

test('an episode released after the last viewing is marked new', async t => {
  const h = await row(t, [finished], cachedMeta({season: 1, episode: 3, date: '2026-10-08'}));
  assert.equal(h.overlay(), 'Новая серия: S1 E3');
  const badge = h.last('homelab-resume-badge');
  assert.equal(badge.text(), 'Новая серия'); assert.equal(badge.hasClass('is-new'), true);
});

test('an episode that has not aired yet is not offered', async t => {
  const h = await row(t, [finished], cachedMeta({season: 1, episode: 2, date: '2026-09-30'}));
  assert.equal(h.window.homelabContinue.list().length, 0);
});

test('a source season missing from TMDB keeps its next episode in Continue', async t => {
  let done;
  const h = await row(t, [{...finished, season: 2, episode: 5}], h => {
    h.L.Api.sources.tmdb.get = (url, params, ok) => { done = ok; };
  });
  assert.equal(h.window.homelabContinue.list()[0].episode, 6);
  done({name: 'Series', seasons: [{season_number: 1, episode_count: 24}], last_episode_to_air: {season_number: 1, episode_number: 19, air_date: '2026-10-08'}});
  await flush();
  const [item] = h.window.homelabContinue.list();
  assert.equal(item.season, 2);
  assert.equal(item.episode, 6);
  assert.equal(item.fresh, undefined);
  assert.equal(h.overlay(), 'Следующая: S2 E6');
});

test('an older release is the plain next episode', async t => {
  const h = await row(t, [finished], cachedMeta({season: 1, episode: 10, date: '2026-09-01'}));
  assert.equal(h.overlay(), 'Следующая: S1 E3');
  assert.equal(h.last('homelab-resume-badge').hasClass('is-new'), false);
});

test('the last aired episode from TMDB is kept with the cached metadata', async t => {
  let done;
  const h = await row(t, [finished], h => { h.L.Api.sources.tmdb.get = (url, params, ok) => { done = ok; }; });
  done({name: 'Series', seasons: [{season_number: 1, episode_count: 10}], last_episode_to_air: {season_number: 1, episode_number: 3, air_date: '2026-10-08'}}); await flush();
  assert.equal(JSON.stringify(h.storage.get('homelab_continue_cache').metadata.tv_42.aired), JSON.stringify({season: 1, episode: 3, date: '2026-10-08'}));
});

const lines = h => { const [watching, fresh] = h.all('homelab-resume-row'); return {watching, fresh}; };
const tiles = line => line.querySelectorAll('.homelab-resume-card').length;

test('new episodes get their own line under the one being watched, which keeps its own order', async t => {
  const h = await row(t, [finished, {...saved, card: 'tv_43', title: 'Other', observed: 900}], cachedMeta({season: 1, episode: 3, date: '2026-10-08'}));
  const {watching, fresh} = lines(h);
  assert.equal(watching.find('.homelab-resume-title').text(), 'Продолжить просмотр');
  assert.equal(fresh.find('.homelab-resume-title').text(), 'Новые серии');
  assert.equal(tiles(watching), 1); assert.equal(tiles(fresh), 1);
  assert.equal(fresh.hasClass('hide'), false);
});

// Main sends vertical wheel steps straight to its own scroll, bypassing the
// active row controller. Its default toggle handler scrolls to the whole group.
async function home(t, items) {
  const targets = [], main = {active: 0, items: []};
  function next(step) {
    main.active = Math.min(main.items.length - 1, main.active + Math.sign(step));
    main.items[main.active]?.toggle();
  }
  main.scroll = {onWheel: next, update: node => targets.push(node)};
  const h = await row(t, items, cachedMeta({season: 1, episode: 3, date: '2026-10-08'}), {activity: {component: main}});
  main.items.push(h.row, {toggle: () => h.L.Controller.toggle('items_line')});
  h.row.use({onToggle: () => main.scroll.update(h.row.render(true)), onDown: () => next(1), onUp: () => next(-1)});
  return {...h, main, next, target: () => targets.at(-1), wheel: step => main.scroll.onWheel(step)};
}

const both = [finished, {...saved, card: 'tv_43', title: 'Other', observed: 900}];

test('one vertical wheel step stops at each visible home line, including on the way back', async t => {
  const h = await home(t, both);
  // Mouse mode can start on Main without a focused card.
  h.wheel(150);
  assert.equal(h.main.active, 0, 'must not skip new episodes');
  assert.equal(h.target(), lines(h).fresh);
  h.wheel(150); assert.equal(h.main.active, 1);
  h.wheel(-150); assert.equal(h.target(), lines(h).fresh);
  h.wheel(-150); assert.equal(h.target(), lines(h).watching);
  h.row.destroy();
  assert.equal(h.main.scroll.onWheel, h.next);
});

test('scrolling beyond the final row does not wrap to the first line', async t => {
  const h = await home(t, both);
  h.main.items.length = 1;
  h.wheel(150); h.wheel(150);
  assert.equal(h.target() === lines(h).fresh, true);
});

test('remote navigation scrolls the actual line into view, not the combined group', async t => {
  const h = await home(t, both);
  h.row.toggle(); h.L.Controller.controllers.homelab_resume.down();
  assert.equal(h.target(), lines(h).fresh);
  h.L.Controller.controllers.homelab_resume.up();
  assert.equal(h.target(), lines(h).watching);
});

test('a single populated home line takes one step and leaves other wheel handlers intact', async t => {
  const h = await home(t, [finished]);
  h.row.toggle();
  assert.equal(h.target(), lines(h).fresh);
  h.wheel(150); assert.equal(h.main.active, 1);
  const replacement = () => {};
  h.main.scroll.onWheel = replacement;
  h.row.destroy(); assert.equal(h.main.scroll.onWheel, replacement);
});

test('removing the sole fresh card restores the empty message without jumping to the catalog', async t => {
  const h = await home(t, [finished]);
  h.row.toggle();
  h.window.homelabContinue.dismiss('tv_42'); await flush();
  assert.equal(h.main.active, 0);
  assert.equal(h.target(), lines(h).watching);
  assert.equal(lines(h).watching.hasClass('hide'), false);
  h.wheel(150); assert.equal(h.main.active, 1);
});

test('wheel skips a missing fresh line in both directions', async t => {
  const h = await home(t, [saved]);
  h.wheel(150); assert.equal(h.main.active, 1);
  h.wheel(-150); assert.equal(h.target(), lines(h).watching);
});

test('the remote walks down into new episodes and back up', async t => {
  const h = await row(t, [finished, {...saved, card: 'tv_43', title: 'Other', observed: 900}], cachedMeta({season: 1, episode: 3, date: '2026-10-08'}));
  const moves = []; h.row.use({onDown: () => moves.push('down'), onUp: () => moves.push('up')});
  h.row.toggle(); const top = h.L.Controller.enabled().link;
  h.L.Controller.controllers.homelab_resume.down();
  assert.notEqual(h.L.Controller.enabled().link, top, 'into the new episodes');
  h.L.Controller.controllers.homelab_resume.up();
  assert.equal(h.L.Controller.enabled().link, top, 'back to watching');
  h.L.Controller.controllers.homelab_resume.up(); assert.deepEqual(moves, ['up'], 'above the row');
  h.L.Controller.controllers.homelab_resume.down(); h.L.Controller.controllers.homelab_resume.down();
  assert.deepEqual(moves, ['up', 'down'], 'below the row');
});

test('without new episodes the second line is hidden and never a stop', async t => {
  const plain = await row(t, [saved]), seen = []; plain.row.use({onDown: () => seen.push('down')});
  assert.equal(lines(plain).fresh.hasClass('hide'), true);
  plain.row.toggle(); plain.L.Controller.controllers.homelab_resume.down();
  assert.deepEqual(seen, ['down'], 'no empty stop');
});

test('when the last new episode leaves its line, focus goes back up', async t => {
  const h = await row(t, [finished, {...saved, card: 'tv_43', title: 'Other', observed: 900}], cachedMeta({season: 1, episode: 3, date: '2026-10-08'}));
  h.row.toggle(); const top = h.L.Controller.enabled().link;
  h.L.Controller.controllers.homelab_resume.down();
  h.window.homelabContinue.dismiss('tv_42'); await flush();
  assert.equal(lines(h).fresh.hasClass('hide'), true);
  assert.equal(h.L.Controller.enabled().link, top);
});

test('coming back up from the row below lands on the new episodes line it was left from', async t => {
  const h = await row(t, [finished, {...saved, card: 'tv_43', title: 'Other', observed: 900}], cachedMeta({season: 1, episode: 3, date: '2026-10-08'}));
  h.row.toggle(); const top = h.L.Controller.enabled().link;
  h.L.Controller.controllers.homelab_resume.down(); const lower = h.L.Controller.enabled().link;
  h.L.Controller.toggle('items_line');
  h.row.toggle();
  assert.equal(h.L.Controller.enabled().link, lower);
  assert.notEqual(lower, top);
});

test('an emptied new episodes line toggled again by name hands focus back up', async t => {
  const h = await row(t, [finished, {...saved, card: 'tv_43', title: 'Other', observed: 900}], cachedMeta({season: 1, episode: 3, date: '2026-10-08'}));
  h.row.toggle(); const top = h.L.Controller.enabled().link;
  h.L.Controller.controllers.homelab_resume.down(); h.L.Controller.toggle('select');
  h.window.homelabContinue.dismiss('tv_42'); await flush();
  h.L.Controller.toggle('homelab_resume');
  assert.equal(h.L.Controller.enabled().link, top);
});

for (const tv of [true, false]) test('full card action opens details without changing progress, tv=' + tv, async t => {
  const h = await row(t, [tv ? saved : {...saved, card: 'movie_43', season: 0, episode: 0}]);
  h.all('homelab-resume-card')[0].trigger('hover:long');
  const action = h.select().items[1];
  assert.equal(action.action, 'open'); assert.equal(action.subtitle.includes('сезоны'), tv);
  h.choose(action);
  assert.equal(h.L.routed.name, 'full'); assert.equal(h.L.routed.value.id, tv ? 42 : 43);
  assert.equal(!!h.L.routed.value.name, tv);
  assert.equal(h.calls.some(c => c.options.method === 'POST'), false);
});

test('new episodes use the displayed episode with zero position on explicit search', async t => {
  const picks = [];
  const h = await row(t, [{...saved, position: 115, aired: {season: 1, episode: 3, date: '2024-01-01'}}],
    h => { h.window.HomelabSources = {browse(item) { picks.push(item); return true; }}; });
  h.all('homelab-resume-card').at(-1).trigger('hover:long');
  assert.match(h.select().items[0].subtitle, /S1 E3/);
  h.choose(h.select().items[0]);
  assert.equal(picks[0].episode, 3); assert.equal(picks[0].position, 0); assert.ok(picks[0].fresh);
});
