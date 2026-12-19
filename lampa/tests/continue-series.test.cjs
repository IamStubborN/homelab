const {test} = require('node:test');
const assert = require('node:assert/strict');
const {harness, flush} = require('./ux-harness.cjs');

const saved = {card:'tv_42', title:'Series', observed:500, season:2, episode:5, duration:300, position:210,
  kind:'torrent', torrent:'c'.repeat(40), timeline:'88', index:4};
async function setup(t, configure = () => {}) {
  const h = harness(t);
  configure(h);
  h.run('mods/HomelabSync/continue.js');
  h.rows[0].call()(data => data.params.createInstance().create());
  h.calls[0].finish({version:1,items:[saved]}); await flush();
  const tile = name => h.elements.filter(e => e.classes.has(name) && !e.removed).at(-1);
  function open(action) {
    tile('homelab-resume-card').trigger('hover:long');
    const entry = h.select().items.find(x => x.action === action);
    assert.ok(entry, action); h.choose(entry);
  }
  return {...h, tile, open, api:h.window.homelabContinue};
}
function previous(episode, at) {
  return {extra:JSON.stringify({card:'tv_42',season:1,episode}), position:60,duration:60,watched_at:at};
}

test('replay confirms a specific episode from history, never copies another source, then undoes locally',async t=>{
  const h=await setup(t, h => h.syncRows([previous(3,10),previous(3,20),{...previous(4,30),deleted:true}]));
  h.open('sleep');
  assert.deepEqual([...h.select().items].map(e=>e.title),['S2 E5','S1 E3']);
  h.choose(h.select().items[1]); h.choose(h.select().items[0]);
  assert.equal(h.api.list()[0].episode,5);
  h.api.recoverSeries('tv_42');
  h.choose(h.select().items[1]); h.choose(h.select().items[1]);
  const replay=h.api.find('tv_42');
  assert.equal(replay.episode,3);
  assert.equal(replay.season,1);
  assert.equal(replay.position,.1);
  assert.equal(replay.timeline,undefined);
  assert.equal(replay.torrent,undefined);
  let picked;
  h.window.HomelabSources={browse(item){picked=item;return true;}};
  h.api.resume(replay);
  assert.equal(picked.episode,3);
  assert.ok(picked.position>0 && picked.position<1);
  h.open('undo-replay');
  assert.equal(h.api.find('tv_42').position,210);
  assert.equal(h.api.find('tv_42').episode,5);
  assert.equal(h.calls.length,1);
});

test('snooze hides without dismissing and an empty row offers immediate restoration',async t=>{
  const h=await setup(t);
  h.open('snooze');h.choose(h.select().items[0]);
  assert.equal(h.api.list().length,0);
  assert.equal(h.api.find(saved.card).position,210);
  h.tile('homelab-resume-empty').trigger('hover:enter');
  h.choose(h.select().items[0]);
  assert.equal(h.api.list()[0].episode,5);
  h.open('snooze');h.choose(h.select().items[0]);
  h.tick(7*86400000-1); assert.equal(h.api.list().length,0);
  h.tick(1); assert.equal(h.api.list().length,1);
  assert.equal(h.calls.length,1);
});

test('snooze for a new airing uses the latest aired episode, never the number announced',async t=>{
  let aired=8;
  const h=await setup(t, h => {
    h.L.Api.sources.tmdb.get=(path,params,done)=>done({seasons:[{season_number:2,episode_count:12}],
      last_episode_to_air:{season_number:2,episode_number:aired,air_date:'2026-03-20'}});
  });
  h.open('snooze');h.choose(h.select().items[2]);
  assert.equal(h.api.list().length,0);
  h.tick(7*3600000);aired++;
  h.api.load();h.calls.at(-1).finish({version:1,items:[saved]});await flush();
  assert.equal(h.api.list()[0].episode,5);
});

test('unavailable schedule leaves the tile visible',async t=>{
  const h=await setup(t);
  h.open('snooze');h.choose(h.select().items[2]);
  assert.match(h.notices.at(-1),/Расписание недоступно/);
  assert.equal(h.api.list().length,1);
});

test('old recovery confirmation cannot change another profile',async t=>{
  const h=await setup(t, h=>h.syncRows([previous(1,10)]));
  h.open('sleep');h.choose(h.select().items[1]);const confirm=h.select().items[1];
  h.profile('other');h.choose(confirm);
  assert.equal(h.storage.get('homelab_continue_series'),undefined);
});

test('snooze survives a profile switch and does not apply to a different profile or newer progress',async t=>{
  const h=await setup(t);
  h.open('snooze');h.choose(h.select().items[1]);
  h.profile('other');h.calls.at(-1).finish({version:1,items:[saved]});await flush();
  assert.equal(h.api.list().length,1);
  h.profile('a');h.calls.at(-1).finish({version:1,items:[saved]});await flush();
  assert.equal(h.api.list().length,0);
  h.tick(16000);
  h.api.load();h.calls.at(-1).finish({version:1,items:[{...saved,position:250,observed:501}]});await flush();
  assert.equal(h.api.list()[0].position,250);
});

test('snoozed episode schedule must not transfer the preference to a new profile',async t=>{
  let reply;
  const h=await setup(t,h=>{h.L.Api.sources.tmdb.get=(path,params,done)=>{reply=done;};});
  h.open('snooze');h.choose(h.select().items[2]);
  h.profile('other');reply({last_episode_to_air:{season_number:2,episode_number:9}});
  assert.equal(h.storage.get('homelab_continue_series'),undefined);
});

test('a late schedule cannot overwrite a manual snooze or an undo',async t=>{
  let reply;
  const h=await setup(t,h=>{h.L.Api.sources.tmdb.get=(path,params,done)=>{reply=done;};});
  h.open('snooze');h.choose(h.select().items[2]);
  h.open('snooze');h.choose(h.select().items[0]);
  h.tile('homelab-resume-empty').trigger('hover:enter');h.choose(h.select().items[0]);
  reply({last_episode_to_air:{season_number:2,episode_number:9}});
  assert.equal(h.api.list().length,1);
});
