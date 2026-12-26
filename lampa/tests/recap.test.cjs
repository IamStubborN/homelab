const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {build} = require('../tools/build.cjs');
const source = build('src/homelab-sync/recap.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
function episode(number, percent = 100, at = 1) {
  return {watched_at: at, duration: 100, position: percent, extra: {card: 'tv_123', season: 1, episode: number}};
}
function harness(rows = [episode(1), episode(2)]) {
  const calls = [], notices = [], audio = [], revoked = [], listeners = {}, activity = {};
  const h = {scope: 'owner', calls, notices, audio, revoked};
  class Element {
    constructor() { this.children = []; this.events = {}; }
    on(event, cb) { this.events[event] = cb; return this; }
    attr(key, v) { this[key] = v; return this; }
    text(value) { this.label = value; return this; }
    appendTo(parent) { parent.children.push(this); return this; }
    empty() { this.children = []; return this; }
  }
  const $ = () => new Element();
  class Address extends URL {
    static createObjectURL() { return 'blob:local'; }
    static revokeObjectURL(v) { revoked.push(v); }
  }
  class Sound {
    constructor() { audio.push(this); }
    play() { return Promise.resolve(); }
    pause() { this.paused = true; }
    removeAttribute() {}
  }
  const bus = {follow: (name, cb) => listeners[name] = cb};
  const Lampa = {
    Listener: bus, Activity: {active: () => activity}, Api: {img: p => p},
    Modal: {listener: bus, open(m) { h.modal = m; listeners.fullshow({active: m}); },
      close() { listeners.close({active: h.modal}); h.modal = null; }},
    Controller: {enabled: () => ({name: 'select'}), toggle(name) {h.controller = name;}},
    Input: {edit: (_, cb) => h.edit = cb},
    Select: {show: menu => h.menu = menu}, Noty: {show: message => notices.push(message)}
  };
  const window = h.window = {
    // The shared card button has its own tests (card-actions.test.cjs).
    homelabCardActions: {add(entry) { h.enter = () => entry.run({name: 'Test', id: 123}); }},
    appready: true, $, Lampa, location: new URL('https://example.test/'), URL: Address,
    Audio: Sound, AbortController, homelabSyncConfig: {url: 'https://example.test/?secret=never'},
    HomelabSync: {rows: () => rows, extra: row => row.extra, scope: () => h.scope, subscribe: cb => h.change = cb},
    fetch: async (url, opts) => {
      calls.push({url, data: JSON.parse(opts.body)});
      return {ok: true, json: () => h.result, blob: () => ({})};
    }
  };
  h.result = {text: '<b>story</b>', cast: [{name:'actor', character:'role'}], answer: 'yes',
    slides: [1,2].map(episode => ({season:1, episode, text: 'slide ' + episode, still_path: episode === 1 ? '/a.jpg' : '//invalid'}))};
  vm.runInNewContext(source, {window, $, setTimeout, clearTimeout});
  h.listeners = listeners;
  h.pick = index => h.menu.onSelect(h.menu.items[index]);
  h.start = index => {h.enter(); h.pick(0); h.pick(index);};
  return h;
}

test('explicit cutoff excludes unwatched, deleted, rewound and autoplayed episodes, latest 24 only', async () => {
  const h = harness([...Array.from({length: 26}, (_, i) => episode(i+1)),
    episode(27,89), episode(28), episode(28,20,2), {...episode(29), deleted:true}, episode(30)]);
  h.enter();
  assert.equal(h.menu.items.length,27);
  h.pick(1);
  assert.equal(h.calls.length,0);
  h.pick(0);
  await tick();
  assert.deepEqual(h.calls,[{url:'https://example.test/ai/recap',
    data:{id:123,watched:Array.from({length:24},(_,i)=>({season:1,episode:i+3}))}}]);
  assert.equal(h.modal.html.children[0].label,'<b>story</b>');
});
test('audio advances, invalid image URLs are dropped, modal back frees audio', async () => {
  const h=harness(); h.start(1); await tick();
  assert.equal(h.modal.html.children[1].src,'/a.jpg');
  assert.equal(h.calls[1].data.text,'slide 1');
  h.audio[0].onended(); await tick();
  assert.equal(h.calls[2].data.text,'slide 2');
  assert.ok(h.audio[0].paused);
  assert.equal(h.modal.html.children[1].src,undefined);
  h.modal.onBack();
  assert.ok(h.audio[1].paused);
  assert.equal(h.revoked.length,2);
});
test('AI consent is one request only and a partial keyboard edit does not send anything', async () => {
  const h=harness(); h.start(4); h.pick(2); h.edit('partial');
  assert.equal(h.calls.length,0);
  h.pick(0); h.pick(3); h.edit('Who?'); h.pick(1); await tick();
  assert.equal(h.calls[0].data.question,'Who?');
  assert.equal(h.calls[0].data.ai,undefined);
  h.modal.onBack(); h.pick(4); h.pick(1); await tick();
  assert.equal(h.calls[1].data.ai,true);
});
test('stale response cannot trap a restored modal or leak across profiles', async () => {
  const h=harness(); h.start(1);
  const old=h.modal;
  h.listeners.fullshow({active:{}});
  h.scope='other'; h.change(); await tick();
  assert.equal(h.audio.length,0);
  h.listeners.toggle({active:old});
  old.onBack();
  assert.equal(h.modal,null);
  assert.equal(h.controller,'content');
});
test('no history or foreign origin never sends data', () => {
  const h=harness([]); h.enter(); assert.equal(h.notices.length,1);
  const remote=harness(); remote.window.location=new URL('https://other.invalid'); remote.enter();
  assert.equal(remote.notices.length,1); assert.equal(remote.calls.length,0);
});
test('cast opens safely and scope change invalidates visible panel', async () => {
  const h=harness(); h.start(2); await tick();
  assert.equal(h.modal.html.children[0].children[0].label,'role — actor');
  h.scope='other';h.change();
  assert.equal(h.modal,null);
});
test('local speech fallback is stoppable when server speech is unavailable', async () => {
  const h=harness(), fetch=h.window.fetch;
  h.window.fetch=(url,options)=>url.endsWith('speech') ? Promise.resolve({ok:false,status:503}) : fetch(url,options);
  const local={localService:true,lang:'ru-RU'};
  let spoken, stopped=false, paused=false;
  h.window.SpeechSynthesisUtterance=class { constructor(text){this.text=text;} };
  h.window.speechSynthesis={getVoices:()=>[{localService:false,lang:'ru-RU'},local], speak(v){spoken=v;},
    cancel(){stopped=true;}, pause(){paused=true;},resume(){paused=false;}};
  h.start(1); await tick();
  assert.equal(spoken.voice,local);
  h.modal.buttons[0].onSelect(); assert.equal(paused,true);
  h.modal.buttons[0].onSelect(); assert.equal(paused,false);
  h.modal.onBack(); assert.equal(stopped,true);
});
test('a sync that arrives with a menu open never leaves the remote in it', () => {
  const steps={first:[0], ai:[0,4], question:[0,3,'text']};
  for (const [name,path] of Object.entries(steps)) for (const leave of ['onSelect','onBack']) {
    const rows=[episode(1),episode(2)], h=harness(rows);
    h.enter(); path.forEach(step => typeof step === 'string' ? h.edit(step) : h.pick(step));
    rows.push(episode(3)); h.change(); h.controller='select';
    h.menu[leave](h.menu.items[1]);
    assert.equal(h.controller,'content',name+' '+leave);
  }
  const rows=[episode(1)], h=harness(rows); h.enter(); h.pick(0); h.pick(3);
  rows.push(episode(2)); h.change(); h.controller='select'; h.edit('text');
  assert.equal(h.controller,'content','keyboard');
});
