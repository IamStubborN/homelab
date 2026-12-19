const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const name of ['mods/HomelabSync/plugin', 'mods/HomelabSync/history', 'mods/HomelabSync/online',
  'mods/HomelabSync/priority',
  'mods/HomelabSync/player-care',
  'mods/HomelabSync/subscriptions',
  'mods/HomelabSync/discover',
  'mods/HomelabSync/recap',
  'mods/HomelabSync/continue', 'mods/HomelabSync/quality', 'plugins/account-sync', 'plugins/playlist-thumbnails',
  'plugins/common-sources', 'plugins/chapters', 'plugins/intro-skip']) {
  test(name + ' registers each startup listener only once before app ready', () => {
    const listeners = [];
    const Lampa = {Listener: {follow(event, callback) { if (event === 'app') listeners.push(callback); }}};
    const window = {Lampa};
    const code = fs.readFileSync(path.join(__dirname, '..', name + '.js'), 'utf8');
    const run = () => vm.runInNewContext(code, {window, Lampa, URL, console, setTimeout, clearTimeout});
    run();
    const first = listeners.length;
    assert.ok(first > 0);
    run(); run();
    assert.equal(listeners.length, first);
  });
}
