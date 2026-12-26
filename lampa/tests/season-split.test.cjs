'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {harness, flush} = require('./ux-harness.cjs');
const {long, split} = require('./split-series.cjs');
const saved = {card: 'tv_42', timeline: '123', season: 1, episode: 2, position: 118, duration: 120, observed: Date.parse('2024-02-01T00:00:00Z'), revision: 'r1',
  kind: 'online', index: 0, online: {provider: 'fictional', voice: 'Voice', season_index: 0}};

async function open(t, item, {failing = false, setup} = {}) {
  const h = harness(t), asked = [];
  h.L.Utils.splitEpisodesIntoSeasons = split;
  h.L.Api.sources.tmdb.get = (path, params, done, fail) => {
    asked.push(path);
    if (!/season/.test(path)) return done({id: 42, ...long.card});
    if (failing) return fail();
    done({seasons_count: 3, episodes: split(long.episodes)[1], episodes_original: long.episodes});
  };
  if (setup) setup(h);
  h.run('mods/HomelabSync/continue.js');
  h.window.homelabContinue.load(); h.calls[0].finish({version: 1, items: [item]}); await flush();
  return {...h, asked, api: h.window.homelabContinue};
}

test('after the last episode of a part Continue offers the next season, as the sources number it', async t => {
  const h = await open(t, saved), [item] = h.api.list();
  assert.deepEqual([item.season, item.episode, item.fresh], [2, 1, true]);
  assert.deepEqual({...item.nextAired}, {season: 2, episode: 1, date: '2025-01-01'});
  assert.equal(item.heard.voice, 'Voice'); assert.equal(item.online, undefined);
  assert.ok(!h.asked.some(path => /season\/2/.test(path)), 'TMDB has no such season to ask about');
});

test('a season of a source is no longer endless, and an unaired part is not offered', async t => {
  const [item] = (await open(t, {...saved, season: 2, episode: 2})).api.list();
  assert.deepEqual([item.season, item.episode], [3, 1]);
  t.mock.timers.reset();
  assert.equal((await open(t, {...saved, season: 3, episode: 1})).api.list().length, 0, 'S3 E2 has not aired');
});

test('a viewing past the first part follows the numbers of its source', async t => {
  const [item] = (await open(t, {...saved, episode: 3})).api.list();
  assert.deepEqual([item.season, item.episode], [1, 4]);
});

test('an unchecked split never brings the one-season schedule of TMDB', async t => {
  const h = await open(t, saved, {failing: true}), [item] = h.api.list();
  assert.equal(item.seasons, undefined); assert.equal(item.aired, undefined);
});

test('a source without the next episode leads to the picker for it, not to its old list', async t => {
  const picks = []; let missing;
  const h = await open(t, {...saved, episode: 1}, {setup(h) {
    h.window.HomelabSources = {resume(item, movie) { picks.push([item.season, item.episode, item.online.voice, movie.id]); return true; }};
    h.window.HomelabOnlineResume = {cancel() {}, resume(item, movie, failed) { missing = failed; return true; }};
  }});
  h.api.resume(h.api.list()[0]); missing('missing');
  assert.deepEqual(picks, [[1, 2, 'Voice', 42]]);
  h.api.resume(h.api.list()[0]); missing('changed');
  assert.equal(picks.length, 1, 'a changed voice is still chosen in the source');
  assert.match(h.notices.at(-1), /озвучка не найдена/);
});

test('at the boundary a source that does not split the season continues in it', async t => {
  const tried = [], picks = []; let failed;
  const h = await open(t, saved, {setup(h) {
    h.window.HomelabSources = {resume(item) { picks.push([item.season, item.episode]); return true; }};
    h.window.HomelabOnlineResume = {cancel() {}, resume(item, movie, fail) { tried.push([item.season, item.episode, item.online.voice]); failed = fail; return true; }};
  }});
  h.api.resume(h.api.list()[0]);
  assert.deepEqual(tried, [[1, 3, 'Voice']], 'the same source is asked first'); assert.deepEqual(picks, []);
  failed('missing'); assert.deepEqual(picks, [[2, 1]], 'the others are searched by the split number');
});

for (const [name, season, wanted] of [['one season', 1, 3], ['parts', 2, 4]]) test('a release numbered as ' + name + ' plays its own next file', async t => {
  const h = await open(t, {...saved, kind: 'torrent', online: undefined, torrent: 'a'.repeat(40), index: 2});
  h.api.resume(h.api.list()[0]);
  h.L.sourceLookup.success({file_stats: [{id: 1, path: 'S/S01E01.mkv'}, {id: 2, path: 'S/S01E02.mkv'},
    season === 1 ? {id: 3, path: 'S/S01E03.mkv'} : {id: 4, path: 'S/S02E01.mkv'}]});
  h.tick(3000); await flush();
  assert.equal(h.work()?.homelab_file_index ?? h.work()?.id, wanted);
});

test('going on past the boundary in such a source does not offer the watched episode again', async t => {
  const h = await open(t, saved);
  assert.equal(h.api.list()[0].season, 2);
  h.syncRows([{hash: '9', watched_at: saved.observed + 3600000, position: 119, duration: 120, extra: JSON.stringify({card: 'tv_42', season: 1, episode: 3})}]); await flush();
  const [item] = h.api.list();
  assert.deepEqual([item.season, item.episode], [1, 4]);
});

for (const [name, first, then] of [['parts to one season', saved, [1, 5]], ['one season to parts', {...saved, episode: 3}, [3, 1]]])
  test('going from ' + name + ' asks for the schedule in the new numbers once', async t => {
    const h = await open(t, first); h.api.list();
    const before = h.asked.length;
    h.syncRows([{hash: '9', watched_at: saved.observed + 3600000, position: 119, duration: 120, extra: JSON.stringify({card: 'tv_42', season: then[0], episode: then[0] === 3 ? 1 : then[1]})}]); await flush();
    const read = async () => { h.tick(61000); h.api.load(); const count = h.calls.length; h.calls[count - 1].finish({version: 1, items: [first]}); await flush(); };
    await read();
    assert.equal(h.api.list().length, 0, 'the next episode has not aired');
    const asked = h.asked.length; assert.ok(asked > before);
    await read(); await read();
    assert.equal(h.asked.length, asked, 'no repeated requests');
  });
