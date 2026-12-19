'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('../tools/build.cjs').build('src/homelab-sync/subscriptions.js');
function fixture() {
  const events = {}, store = {}, timers = [], notices = [], requests = [], routes = [];
  let panel, enter, calendar, interval, profile = 'one', switchProfile, playing = false, callback;
  function $() { return {append(){return this;}, text(){return this;}, attr(){return this;}, on(name, fn){enter=fn;return this;}}; }
  const window = {appready:true, $, HomelabSync:{scope:()=> profile + 'secret', ownerKey:()=>profile, subscribe(fn){switchProfile=fn;}},
    HomelabSources: { Search: function(card,selection,changed,options) {
      this.cancel=()=>{this.cancelled=true;};
      this.start=()=>{requests.push({card,selection,options,search:this});callback=(rows,errors=[])=>changed({rows,errors});};
    },canonVoice:v=>({studio:v.toLowerCase()}), browse(item){routes.push(item.card);return true;} },
    Lampa: { Storage:{get:(k,d)=>store[k]||d,set:(k,v)=>{store[k]=JSON.parse(JSON.stringify(v));}},
      Api:{sources:{tmdb:{get:(path,params,ok)=>{routes.push(path);ok({});}}}},
      Listener:{follow:(n,fn)=>events[n]=fn},Controller:{toggle(){}},Menu:{addButton(i,t,f){calendar=f;return $();}},
      Select:{show(p){panel=p;},closeAll(){panel=null;}},Noty:{show:m=>notices.push(m)},Router:{call:(n,v)=>routes.push(v)},
      Utils:{hash:x=>x}, Player:{opened:()=>playing,listener:{follow:(n,fn)=>events[n]=fn}},Activity:{active:()=>({component:'main'})} }};
  let now=Date.now();
  class Clock extends Date {static now(){return now;}}
  vm.runInNewContext(src,{Date:Clock,window,$,document:{hidden:false},setTimeout:f=>timers.push(f),clearTimeout(){},setInterval:f=>interval=f});
  return {store,requests,routes,notices,events,advance(ms){now+=ms;},wake(){timers.at(-1)();},
    open(card){events.full({type:'complite',data:{movie:card},object:{activity:{render:()=>({find:()=>$()})}}});enter();},
    profile(s){profile=s;switchProfile();},playing(v){playing=v;}, tick(){interval();}, done(rows,errors){callback(rows,errors);},
    calendar(){calendar();}, rows(){return panel.items;}, pick(i){panel.onSelect(panel.items[i]);}};
}
const card = {id:1,title:'Film',release_date:'2021-01-02'};
const row = {kind:'online',qualities:[1080],canon:{type:'Дубляж'},url:'private-url'};
test('wait for quality and dub, inside Lampa, one notification, no raw rows or route credentials',()=>{
 const f=fixture();f.open(card);f.pick(2);f.pick(1);
 f.done([{...row,qualities:[720]},{...row,canon:{type:'Авторский'}},{...row,native:true},{...row,unavailable:true}]);
 f.calendar();assert.match(f.rows()[0].subtitle,/Ожидание/);f.pick(0);f.pick(2);f.done([row]);
 assert.match(f.notices.at(-1),/Найден вариант/);f.tick();assert.equal(f.requests.length,2);
 assert.doesNotMatch(JSON.stringify(f.store),/private-url|secret/);
 f.calendar();assert.match(f.rows()[0].subtitle,/Вариант найден/);f.pick(0);f.pick(1);assert.equal(f.routes.at(-1),'movie_1');
 f.calendar();f.pick(0);f.pick(4);f.calendar();assert.match(f.notices.at(-1),/Ждать выхода/);
});
test('upcoming cards defer provider scans, date is shown as premiere only, check on demand',()=>{
 const f=fixture();f.open({...card,release_date:'2099-12-01'});f.pick(3);f.pick(0);f.tick();
 assert.equal(f.requests.length,0);f.calendar();assert.match(f.rows()[0].subtitle,/Премьера 01.12.2099/);
 f.pick(0);f.pick(2);f.done([{kind:'torrent',release:{Seeders:2},qualities:[2160]}]);assert.match(f.notices.at(-1),/Найден вариант/);
});
test('subscription is tied to exact episode, season packs alone do not prove availability',()=>{
 const f=fixture();f.open({name:'Series',id:10,next_episode_to_air:{season_number:2,episode_number:4,air_date:'2025-02-01'}});
 f.pick(0);f.pick(1);f.pick(2);assert.equal(f.routes[0],'tv/10/season/2/episode/4');
 assert.equal(f.requests[0].selection.episode,4);assert.equal(f.requests[0].options.torrents,false);
 f.done([{kind:'torrent',release:{Seeders:50},qualities:[1080],canon:{studio:'lostfilm'}}]);
 f.calendar();assert.match(f.rows()[0].subtitle,/Ожидание/);f.pick(0);f.pick(2);f.done([{...row,canon:{studio:'lostfilm'}}]);assert.match(f.notices.at(-1),/Найден вариант/);
});
test('scope change invalidates both a pending result and stale menu callbacks',()=>{
 const f=fixture();f.open(card);f.pick(0);f.pick(0);f.calendar();f.profile('two');f.done([row]);
 assert.equal(f.requests[0].search.cancelled,true);f.calendar();assert.match(f.notices.at(-1),/Ждать выхода/);
 f.profile('one');f.calendar();assert.match(f.rows()[0].subtitle,/Ожидание/);
});
test('navigation and playback cancel pending work, no stale notifications',()=>{
 for(const event of ['activity','start']){
  const f=fixture();f.open(card);f.pick(0);f.pick(0);f.events[event]({type:'init'});f.done([row]);
  assert.equal(f.requests[0].search.cancelled,true);assert.doesNotMatch(f.notices.at(-1),/Найден вариант/);
 }
});
test('a cancelled scan retries on the home screen after a short cooldown, completed scan waits six hours',()=>{
 const f=fixture();f.open(card);f.pick(0);f.pick(0);
 f.events.activity({type:'init'});f.tick();assert.equal(f.requests.length,1);
 f.advance(120000);f.events.activity({type:'start'});f.wake();assert.equal(f.requests.length,2);
 f.done([]);f.advance(3600000);f.tick();assert.equal(f.requests.length,2);
 f.advance(5*3600000);f.tick();assert.equal(f.requests.length,3);
});
test('unfinished scans back off from 20 minutes to 6 hours, a complete one resets that',()=>{
 const f=fixture();f.open(card);f.pick(0);f.pick(0);f.done([]);
 let n=f.requests.length;
 const due=ms=>{f.advance(ms-60000);f.tick();assert.equal(f.requests.length,n);f.advance(60000);f.tick();assert.equal(f.requests.length,++n);};
 due(6*3600000);
 for(const wait of [20*60000,3600000,6*3600000,6*3600000]){f.done([],['source']);due(wait);}
 f.done([]);due(6*3600000);f.done([],['source']);due(20*60000);
});
test('a scan cancelled by navigation does not restart the backoff, new conditions clear it',()=>{
 const f=fixture();f.open(card);f.pick(0);f.pick(0);f.done([],['source']);
 for(const wait of [20*60000,3600000]){f.advance(wait);f.tick();f.done([],['source']);}
 f.advance(6*3600000);f.tick();const n=f.requests.length;
 f.events.activity({type:'init'});f.advance(120000);f.tick();assert.equal(f.requests.length,n+1);
 f.done([],['source']);f.calendar();f.pick(0);f.pick(3);f.pick(0);f.pick(0);
 f.events.activity({type:'init'});f.advance(20*60000);f.tick();assert.equal(f.requests.length,n+3);
});
test('unknown episode is never taken to mean season 1 episode 1',()=>{
 const f=fixture();f.open({name:'Series',id:10,number_of_seasons:10});
 assert.match(f.notices.at(-1),/Нет данных/);assert.equal(f.requests.length,0);assert.deepEqual(f.store,{});
});
