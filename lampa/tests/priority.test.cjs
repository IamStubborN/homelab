const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {build} = require('../tools/build.cjs');

test('priority heartbeat follows playback, does not send title, stops on destroy', async t => {
  t.mock.timers.enable({apis: ['Date','setInterval','setTimeout']});
  const signals = [], handlers = {}, video = {paused: true};
  const listener = {follow: (name, fn) => {handlers[name]=fn;}};
  const window = {
    appready: true, AbortController,
    Lampa: {Player:{listener},PlayerVideo:{listener,video:()=>video}},
    HomelabSync:{url:path=>path},
    fetch: async (url,options) => {signals.push({url,options});}
  };
  const ctx=vm.createContext({window,Date,setInterval,clearInterval,setTimeout,clearTimeout});
  for (let i=0;i<2;i++) vm.runInContext(build('src/homelab-sync/priority.js'),ctx);
  handlers.ready(); assert.equal(signals.length,0);
  video.paused=false;
  handlers.playing(); await Promise.resolve();
  handlers.playing(); assert.equal(signals.length,1);
  assert.equal(signals[0].url,'/homelab-sync/playing');
  assert.equal(signals[0].options.method,'POST');
  assert.equal(signals[0].options.body,undefined);
  t.mock.timers.tick(30000); await Promise.resolve(); assert.equal(signals.length,2);
  video.paused=true; t.mock.timers.tick(30000); assert.equal(signals.length,2);
  video.paused=false; handlers.destroy(); t.mock.timers.tick(90000); assert.equal(signals.length,2);
});
