'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { build } = require('../tools/build.cjs');
const source = build('src/homelab-sync/discover.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
const movie = (id, year = 2020) => ({id, title: 'Фильм ' + id, release_date: year + '-01-01', source: 'tmdb'});
function fixture() {
  const x = {rows: [], favorites: {}, paths: [], urls: [], routes: [], controllers: [], tmdb: {}, api: () => [], scope: 'one', generation: 1};
  const activity = {};
  const $ = () => ({});
  const Lampa = {
    Controller: {enabled: () => ({name: 'select'}), toggle(name) { x.controllers.push(name); }},
    Activity: {active: () => activity},
    Favorite: {get: ({type}) => x.favorites[type]},
    Menu: {addButton(icon, name, fn) { x.open = fn;return {attr() {}}; }},
    Select: {
      listener: {follow(name, fn) { x.preshow = fn; }},
      show(menu) { x.preshow({active: menu}); x.menu = menu; },
      closeAll() { x.menu = null; },
      opened: () => !!x.menu
    },
    Router: {call(type,card) { x.routes.push(card); }},
    Listener: {follow() {}},
    Api: {sources:{tmdb:{get(path, opts, ok, fail) {
      x.paths.push(path);
      if (x.pending) x.later = ok;
      else if (x.tmdb[path]) ok(x.tmdb[path]); else fail();
    }}}}
  };
  const window = x.window = {
    homelabCardActions: {add(entry) { x.showCard = card => { x.openOrder = () => entry.run(card); }; }},
    appready: true, Lampa, $, URL, location:new URL('https://example.test/'),
    homelabSyncConfig:{url:'https://example.test/data?private=1'},
    XMLHttpRequest: class {
      open(method,url) { this.url=url; }
      send() {
        x.urls.push(this.url);
        this.status=200;
        this.responseText=JSON.stringify(x.api(this.url));
        this.onload();
      }
      abort() { this.onabort(); }
    },
    HomelabSync: {
      rows:()=>x.rows, extra:r=>r.extra, scope:()=>x.scope, generation:()=>x.generation, subscribe:fn=>{ x.updated=fn; }
    }
  };
  x.click = i => { const menu=x.menu; x.menu=null;menu.onSelect(menu.items[i]); };
  vm.runInNewContext(source,{window,$,clearTimeout,setTimeout});
  return x;
}

test('Tonight mixes bookmarks and completed history, skips repeats and unreleased titles, checks at most five exact local matches',async()=>{
  const x=fixture();
  x.favorites.book=[movie(1),movie(2,2099)];
  x.favorites.viewed=[movie(9)];
  x.rows=[{extra:{card:'movie_7',title:'Пример <film>'},duration:100,position:97}];
  x.tmdb['movie/7/recommendations']={results:[7,9,3,3,4,5,6,8].map(n=>movie(n))};
  x.api=url=>url.includes('%203&') ? [{relased:2020,magnet:'magnet:?xt=urn:btih:'+'1'.repeat(40),types:['movie']}] : [];
  x.open();x.click(0);await tick();
  assert.equal(x.menu.items.length,5);
  assert.deepEqual(Array.from(x.menu.items,i=>i.card.id),[3,1,4,5,6]);
  assert.match(x.menu.items[0].subtitle,/Пример film.*Есть в JacRed/);
  assert.match(x.menu.items[1].subtitle,/закладок/);
  assert.equal(x.urls.length,5);
  assert.ok(x.urls.every(url=>url.startsWith('https://example.test/jacred/api/v1.0/torrents?exact=true&relased=2020') && !url.includes('private')));
  x.click(0); assert.equal(x.routes[0].id,3);
});

test('AI is explicit and keeps the seed shown to the user. No sync tokens sent',async()=>{
  const x=fixture();
  x.favorites.like=[movie(17)];
  x.open();
  assert.equal(x.urls.length,0);
  assert.match(x.menu.items.at(-1).subtitle,/Фильм 17/);
  x.favorites.like=[movie(18)];
  x.api=url=>url.includes('/ai/') ? {results:[movie(8)]} : [];
  x.click(x.menu.items.length-1);await tick();
  assert.equal(x.urls[0],'https://example.test/ai/generate/recommend/17/movie');
  assert.match(x.menu.items[0].subtitle,/Фильм 17/);
});

test('foreign config disables AI and index calls; empty history uses public results',async()=>{
  const x=fixture();
  x.window.homelabSyncConfig.url='https://elsewhere.test/';
  x.tmdb['movie/popular']={results:[movie(1)]};
  x.open();x.click(0);await tick();
  assert.equal(x.urls.length,0);
  assert.match(x.menu.items[0].subtitle,/Популярно.*недоступен/);
});

test('back or profile change discards pending selections without sending a query to the index',async()=>{
  for (const profile of [false,true]) {
    const x=fixture();
    x.favorites.like=[movie(7)];
    x.pending=true;
    x.open();x.click(0);
    if (profile) {x.generation++;x.scope='two';x.updated();}
    else {const menu=x.menu;x.menu=null;menu.onBack();}
    x.later({results:[movie(1)]});await tick();
    assert.equal(x.urls.length,0);
    assert.equal(x.menu,null);
  }
});

test('movie order uses verified collection membership, marks completed entries and selects the next released film',async()=>{
  const x=fixture();
  x.rows=[{extra:{card:'movie_1'},percent:92},{extra:{card:'movie_2'},percent:78}];
  x.tmdb['movie/1']={id:1,belongs_to_collection:{id:42}};
  x.tmdb['collection/42']={id:42,name:'Коллекция',parts:[movie(2,2021),movie(1),movie(2,2021),movie(3,2099)]};
  x.showCard(movie(1));x.openOrder();await tick();
  assert.deepEqual(Array.from(x.menu.items,i=>i.card.id),[1,2,3]);
  assert.match(x.menu.items[0].title,/✓/);
  assert.equal(x.menu.items[1].selected,true);
  assert.equal(x.menu.items[2].selected,false);
  x.click(1);assert.equal(x.routes[0].id,2);
  x.tmdb['collection/42'].parts=[movie(2)];
  x.openOrder();await tick();
  assert.match(x.menu.items[0].title,/нет данных/);
});

test('series seasons open their own episodes, handle specials and use original TMDB episode numbers',async()=>{
  const x=fixture();
  const series={id:1,name:'Пример',source:'tmdb'};
  x.window.HomelabSources={browse(item){ x.chosen=item;return true; }};
  x.tmdb['tv/1']={id:1,seasons:[{season_number:0,episode_count:1,air_date:'2021-01-01'},{season_number:1,episode_count:2,air_date:'2022-01-01'}]};
  x.tmdb['tv/1/season/1']={episodes_original:[2,1].map(n=>({episode_number:n,season_number:1,air_date:'2022-01-01'}))};
  x.rows=[{extra:{card:'tv_1',season:1,episode:1},percent:95}];
  x.showCard(series);x.openOrder();await tick();
  assert.match(x.menu.items[0].title,/Спецвыпуски/);
  assert.match(x.menu.items[1].subtitle,/1\/2/);
  x.click(1);await tick();
  assert.match(x.menu.items[0].title,/✓/);
  assert.equal(x.menu.items[1].selected,true);
  x.click(1);
  assert.equal(x.chosen.season,1);
  assert.equal(x.chosen.episode,2);
});

test('profile transition never reads favorites or history while no scope is active', async()=>{
  const x=fixture();
  x.scope='';
  let reads=0;
  x.window.HomelabSync.rows=()=>{reads++;return [];};
  x.window.Lampa.Favorite.get=()=>{reads++;return [movie(7)];};
  x.tmdb['movie/popular']={results:[movie(1)]};
  x.open();assert.ok(!x.menu.items.some(i=>i.ai));x.click(0);await tick();
  assert.equal(reads,0);
  assert.deepEqual(x.paths,['movie/popular']);
});

test('mood filters respect genre and preserve separate movie/series identifiers', async()=>{
  const x=fixture();
  x.favorites.viewed=[movie(17)];
  x.favorites.book=[{id:17,name:'Новая комедия',first_air_date:'2023-02-02',genre_ids:[35]}, {...movie(4),genre_ids:[878]}];
  x.open();x.click(1);await tick();
  assert.deepEqual(x.paths,['discover/movie?with_genres=35']);
  assert.equal(x.menu.items.length,1);
  assert.equal(x.menu.items[0].card.name,'Новая комедия');
});

test('a failed request offers a retry instead of claiming there is no data',async()=>{
  const x=fixture(), again='Не удалось загрузить. Повторить';
  x.showCard(movie(1));x.openOrder();await tick();
  assert.equal(x.menu.items[0].title,again);
  x.tmdb['movie/1']={id:1,belongs_to_collection:{id:42}};
  x.click(0);await tick();
  assert.equal(x.menu.items[0].title,again,'the collection itself failed');
  x.tmdb['collection/42']={id:42,name:'Коллекция',parts:[movie(1),movie(2)]};
  x.click(0);await tick();
  assert.equal(x.menu.items.length,2);
  x.open();x.click(0);await tick();
  assert.equal(x.menu.items[0].title,again);
  x.tmdb['movie/popular']={results:[movie(3)]};
  x.click(0);await tick();
  assert.equal(x.menu.items[0].card.id,3);
});

test('an answered request without matches still says there is nothing',async()=>{
  const x=fixture();
  x.tmdb['movie/popular']={results:[]};
  x.open();x.click(0);await tick();
  assert.equal(x.menu.items[0].title,'Нет подходящих вариантов');
});

test('a late answer does not open over whatever replaced the loading menu',async()=>{
  const x=fixture();
  x.pending=true;x.showCard(movie(1));x.openOrder();
  x.menu=null;
  x.later({id:1,belongs_to_collection:null});await tick();
  assert.equal(x.menu,null);
});

test('a profile change returns the remote to where the menu was opened from',async()=>{
  const x=fixture();x.pending=true;
  x.showCard(movie(1));x.openOrder();x.generation++;x.updated();
  assert.equal(x.menu,null);assert.deepEqual(x.controllers,['content']);
  // Back or a choice can come before the sync event.
  for (const act of ['onBack','onSelect']) {
    x.controllers.length=0;x.open();x.generation++;
    const menu=x.menu;x.menu=null;menu[act](menu.items[0]);
    assert.deepEqual(x.controllers,['menu'],act);
  }
});
