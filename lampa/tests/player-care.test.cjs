const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {build} = require('../tools/build.cjs');

function setup() {
  let now = 0, tick = null, scope = 'token=secret';
  const events = {}, controls = {}, settings = {}, storage = new Map(), messages = [];
  const video = {currentTime: 121, duration: 300, readyState: 4, currentSrc: 'video'};
  const data = {timeline: {hash: 'private-title'}};
  const source = namespace => (name, fn) => (events[namespace+name] ||= []).push(fn);
  const emit = (key, event) => (events[key] || []).forEach(fn => fn(event));
  const document = {addEventListener: source(''), querySelector: () => false};
  const Lampa = {
    Controller: {enabled: () => ({name:'player'})},
    SettingsApi: {addParam: item => {controls[item.param.name] = item;}},
    Storage: {get: (k,d) => settings[k] ?? d},
    Player: {listener:{follow:source('p:')}},
    PlayerVideo: {listener:{follow:source('v:')},video: () => video},
    Utils: {hash: s => require('node:crypto').createHash('sha256').update(s).digest('hex')},
    Noty: {show: s => messages.push(s)}
  };
  const window = {appready:true, document,Lampa, HomelabSync:{scope:()=>scope},addEventListener:source(''),
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}};
  vm.runInNewContext(build('src/homelab-sync/player-care.js'), {window,document,Date:{now:()=>now},
    setInterval:fn=>{tick=fn; return 1;},clearInterval:()=>{tick=null;}});
  function set(k,v) {settings[k]=v; controls[k].onChange(v);}
  function pause() {emit('keydown',{type:'keydown',keyCode:13}); video.paused=true;emit('v:pause');}
  function play() {video.paused=false;emit('v:play');}
  emit('p:start', data);
  return {emit,pause,play,data,window,document,storage,video,set, advance:ms=>{now+=ms;},scope:s=>{scope=s;},
    diagnostics:()=>{controls.homelab_diagnostic_counts.onRender({on:(_,fn)=>fn()});return messages.at(-1);},tick:()=>tick?.()};
}

test('intentional pause rewinds once according to elapsed time',()=>{
  for (const [seconds,by] of [[29,0],[30,3],[120,5],[300,7],[900,15]]) {
    const h=setup(); h.pause();h.advance(seconds*1000);h.play();h.play();
    assert.equal(h.video.currentTime,121-by);
  }
});
test('no rewind on seek, buffer, background, media change, disabled mode or live video',()=>{
  for(const action of ['rewind','error','loadeddata','destroy','seeking','hidden','off','position','source','profile','iptv','buffer']){
    const h=setup();
    if(action==='iptv') h.emit('p:start',{iptv:true});
    if(action==='buffer'){h.video.paused=true;h.emit('v:pause');} else h.pause();
    if(action==='seeking') h.video.seeking=true;
    if(action==='hidden') h.emit('visibilitychange');
    if(action==='off') h.set('homelab_rewind_mode','off');
    if(action==='position') h.video.currentTime=85;
    if(action==='source') h.video.currentSrc='new';
    if(action==='profile') h.scope('other');
    h.emit('v:'+action);h.advance(180000);h.play();
    assert.equal(h.video.currentTime,action==='position'?85:121,action);
  }
});
test('return after exit is profile scoped and consumed once, with no raw keys in storage',()=>{
  const h=setup(),resume=h.window.HomelabPlayerCare.resume;
  h.emit('v:timeupdate',{current:121});h.emit('p:destroy');h.advance(86400000);
  assert.doesNotMatch([...h.storage.values()].join(),/secret|title|121/);
  h.scope('other');assert.equal(resume(h.data,121),121);h.scope('token=secret');
  assert.equal(resume(h.data,121),101);assert.equal(resume(h.data,121),121);
});
test('diagnostics only count opt-in, anonymous events and reset on disable',()=>{
  const h=setup();
  h.emit('error');h.tick();assert.match(h.diagnostics(),/выключена/);
  h.set('homelab_diagnostics','on');
  h.emit('error',{message:'secret'});h.emit('unhandledrejection');h.emit('v:error');
  h.advance(5000);h.tick();h.window.HomelabPlayerCare.timeout();
  assert.match(h.diagnostics(),/JS — 2.*— 1.*— 1.*— 1$/);
  h.window.performance = {memory:{usedJSHeapSize:10485760}};
  h.emit('p:start',h.data);h.advance(782);h.emit('v:canplay');h.advance(502);h.emit('v:canplay');
  assert.match(h.diagnostics(),/782 мс.*10 МиБ/);
  h.window.performance = null;
  assert.equal(h.storage.size,0);
  h.set('homelab_diagnostics','off');h.set('homelab_diagnostics','on');
  assert.doesNotMatch(h.diagnostics(),/[1-9]/);
});

test('stalled shared search relinquishes UI and ignores late replies',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  let changes=0, timeouts=0, resolve;
  const Lampa={Storage:{get:()=>''}, Component:{add(){}}, Listener:{follow(){}}, Activity:{active:()=>null},
    Parser:{get(){},clear(){}},Scroll(){},Controller:{collectionFocus(){}}};
  const fetch=()=>new Promise(r=>{resolve=r;});
  const window={Lampa,appready:true,fetch,$:()=>({text(){return this;},append(){return this;}}),
    HomelabSync:{scope:()=> 'profile',url:p=>'https://example.test'+p+'?profile=1'},
    HomelabPlayerCare:{timeout:()=>timeouts++}};
  vm.runInNewContext(build('src/common-sources'),{window,fetch,URL,AbortController,Date,setTimeout,clearTimeout,console});
  const search=(warm=false)=>new window.HomelabSources.Search({id:42,title:'Example'},{season:1,episode:1},()=>changes++,{torrents:false,warm});
  const a=search(true),b=search();
  a.start();t.mock.timers.tick(150000);
  assert.equal(timeouts,0);assert.equal(a.alive(),true);
  b.start();a.cancel();
  t.mock.timers.tick(89999);assert.equal(timeouts,0);
  t.mock.timers.tick(1);
  assert.equal(b.interrupted,true);assert.equal(b.onlinePending,false);assert.equal(timeouts,1);
  const before=changes;
  resolve({ok:true,text:async()=>'{}'});await new Promise(r=>setImmediate(r));
  assert.equal(changes,before);
  const c=search();c.start();assert.equal(c.onlinePending,true);c.cancel();
  t.mock.timers.tick(90000);assert.equal(timeouts,1);
});

test('a slow source change preserves position even on the same timeline',()=>{
  const h=setup(),care=h.window.HomelabPlayerCare;
  h.emit('v:timeupdate',{current:121});care.handoff(h.data);
  h.emit('p:destroy');h.advance(180000);
  assert.equal(care.resume(h.data,121),121);
});
