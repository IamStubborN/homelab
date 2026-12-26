const {test} = require('node:test');
const assert = require('node:assert/strict');
const {harness} = require('./ux-harness.cjs');
const hash = 'b'.repeat(40);

// A media element the way hls.js leaves it before MANIFEST_LOADED: paused,
// no data. play()/pause() fire events like a browser, time advances in
// 250 ms timeupdate steps.
function realistic(h, video = h.video()) {
  Object.assign(video, {paused: true, readyState: 0, currentTime: 0, duration: NaN, seeking: false, ended: false,
    play() { if (!video.paused) return; video.paused = false; video.fire('play'); if (video.readyState < 3) video.fire('waiting'); },
    pause() { if (video.paused) return; video.paused = true; video.fire('pause'); },
    data() { video.readyState = 4; video.fire('canplay'); if (!video.paused) video.fire('playing'); },
    advance(seconds) { for (let i = 0; i < seconds * 4; i++) { video.currentTime += .25; video.fire('timeupdate'); h.tick(250); } },
    seek(to) { video.seeking = true; video.currentTime = to; video.readyState = 1; video.fire('seeking'); if (!video.paused) video.fire('waiting'); }});
  return video;
}
// Upstream Player's own error listener is registered before any plugin.
function upstreamReserve(h) {
  h.L.PlayerVideo.listener.follow('error', event => {
    const work = h.work();
    if (event.fatal && work && work.url_reserve) { h.videoEvent('destroy', {savemeta: true}); realistic(h, h.replaceVideo()); delete work.url_reserve; }
  });
}
const buttons = h => ({retry: h.elements.find(e => e.classes.has('homelab-playback-retry')), source: h.elements.find(e => e.classes.has('homelab-playback-source'))});
const shown = node => !node.hasClass('hide');

test('a GST manifest that never arrives offers recovery after thirty seconds although the video is still paused', t => {
  const h = harness(t); realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  const {retry} = buttons(h);
  h.tick(29000); assert.ok(!shown(retry));
  h.tick(1000); assert.ok(shown(retry), 'never-started loading is a stall');
});

test('a user pause is never a stall, while a slow start after the pause timer still is', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  const {retry} = buttons(h);
  video.play(); video.data(); video.advance(2); video.pause();
  h.tick(120000); assert.ok(!shown(retry), 'paused by the user');
  video.play(); video.readyState = 2; video.fire('waiting'); h.tick(30000);
  assert.ok(shown(retry), 'resuming re-arms the stall timer');
  video.data(); assert.ok(!shown(retry));
});

test('autoplay blocked with playable data is not a stall', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.readyState = 4; video.fire('canplay'); h.tick(90000);
  assert.ok(!shown(buttons(h).retry));
});

test('a seek that never completes offers recovery and transfers the seek target', t => {
  const h = harness(t), calls = [];
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  const video = realistic(h); h.run('plugins/playback-status.js'); h.start({card: {id: 7}, homelab_torrent_hash: hash});
  const {retry, source} = buttons(h);
  video.play(); video.data(); video.advance(3);
  video.seek(900); h.tick(29000); assert.ok(!shown(retry));
  h.tick(1000); assert.ok(shown(retry) && shown(source), 'stuck seeking is a stall');
  source.trigger('hover:enter'); assert.equal(calls[0][1].position, 900);
});

test('a completed seek resumes normally without recovery actions', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); video.advance(2);
  video.seek(60); h.tick(5000); video.seeking = false; video.fire('seeked'); video.data(); video.advance(40);
  assert.ok(!shown(buttons(h).retry));
});

test('normal playback progress hides actions shown by a stall without a playing event', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  const {retry} = buttons(h);
  video.play(); h.tick(30000); assert.ok(shown(retry));
  video.readyState = 4; video.advance(1); assert.ok(!shown(retry), 'small timeupdate steps count as progress');
});

test('an early failure of a timeline-resumed episode keeps the saved position for another source', t => {
  const h = harness(t), calls = [];
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  realistic(h); h.run('plugins/playback-status.js');
  h.start({card: {id: 7}, homelab_torrent_hash: hash, timeline: {hash: 'x', time: 600, percent: 40}});
  h.videoEvent('error', {fatal: true, error: 'manifestLoadError'});
  buttons(h).source.trigger('hover:enter'); assert.equal(calls[0][1].position, 600);
});

test('the timeline fallback follows Lampa resume rules and stays clear of the end', t => {
  const cases = [
    [{time: 600, percent: 40}, {}, 600],
    [{time: 600, percent: 95}, {}, 0],
    [{time: 8, percent: 1}, {}, 0],
    [{time: 600, percent: 40, continued_bloc: true}, {}, 0],
    [{time: 600, percent: 40}, {player_timecode: 'again'}, 0],
    [{time: 1195, percent: 89, duration: 1200}, {}, 1185],
    [{percent: 50, duration: 1200}, {}, 600],
  ];
  for (const [timeline, settings, expected] of cases) {
    const h = harness(t), calls = [];
    for (const [name, value] of Object.entries(settings)) h.storage.set(name, value);
    h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
    realistic(h); h.run('plugins/playback-status.js');
    h.start({card: {id: 7}, homelab_torrent_hash: hash, timeline: {hash: 'x', ...timeline}});
    h.videoEvent('error', {fatal: true});
    buttons(h).source.trigger('hover:enter');
    assert.equal(calls[0][1].position, expected, JSON.stringify([timeline, settings]));
    t.mock.timers.reset();
  }
});

test('a user pause on a player without pause events or readyState is not a stall', t => {
  const h = harness(t);
  // Tizen AVPlay wrapper: custom addEventListener only, paused from the player state.
  const video = h.video(); delete video.readyState; delete video.removeEventListener; Object.assign(video, {currentTime: 0, paused: false});
  h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  const {retry} = buttons(h);
  h.tick(30000); assert.ok(shown(retry), 'a Tizen start that never plays is a stall');
  video.fire('playing'); for (let i = 0; i < 8; i++) { video.currentTime += .25; video.fire('timeupdate'); }
  assert.ok(!shown(retry));
  video.paused = true; h.tick(120000); assert.ok(!shown(retry), 'paused after playback started');
  assert.doesNotThrow(() => { h.videoEvent('destroy', {savemeta: true}); h.destroy(); });
});

test('Retry stays hidden while the GST plugin recovers on its own, Other source does not', t => {
  const h = harness(t); h.window.HomelabSources = {recover: () => true};
  const video = realistic(h); h.run('plugins/playback-status.js'); h.start({card: {id: 7}, homelab_torrent_hash: hash});
  const {retry, source} = buttons(h);
  video.play(); video.data(); video.advance(2);
  h.phase('recovering'); video.readyState = 2; video.fire('waiting'); h.tick(30000);
  assert.ok(!shown(retry) && shown(source));
  h.phase('failed'); assert.ok(shown(retry) && shown(source));
});

test('retry is offered only when the GST plugin can retry the work', t => {
  const h = harness(t); realistic(h);
  let possible = false; h.L.HomelabGstAudio.canRetry = work => possible && work === h.work();
  h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  const {retry} = buttons(h);
  h.videoEvent('error', {fatal: true}); assert.ok(!shown(retry), 'plain stream torrent cannot be retried');
  h.destroy(); possible = true; realistic(h); h.start({homelab_torrent_hash: hash});
  h.videoEvent('error', {fatal: true}); assert.ok(shown(retry));
});

test('Lampa switching to its reserve URL is not reported as a failure', t => {
  const h = harness(t); upstreamReserve(h); realistic(h); h.run('plugins/playback-status.js');
  h.start({card: {id: 7}, homelab_online: {provider: 'one', voice: 'A'}, url_reserve: 'https://media.example/reserve.m3u8'});
  h.window.HomelabSources = {recover: () => true};
  const {retry} = buttons(h);
  h.videoEvent('error', {fatal: true, error: 'manifestLoadError'}); h.tick(0);
  assert.ok(!shown(retry), 'the reserve is loading');
  h.videoEvent('error', {fatal: true, error: 'manifestLoadError'});
  assert.ok(shown(retry), 'a failure of the reserve itself is fatal');
});

test('hiding a focused recovery button moves focus to play/pause', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  const {retry} = buttons(h), playpause = h.L.PlayerPanel.render().find('.player-panel__playpause');
  let focused = 0; playpause.on('hover:focus', () => { focused++; });
  h.videoEvent('error', {fatal: true}); retry.addClass('focus');
  video.play(); video.data(); assert.ok(!shown(retry)); assert.equal(focused, 1);
  h.videoEvent('error', {fatal: true}); retry.removeClass('focus'); video.fire('playing'); assert.equal(focused, 1, 'unfocused buttons leave focus alone');
});

test('a failed retry can be pressed again, a running one explains why a repeat is ignored', t => {
  const h = harness(t); realistic(h);
  let works = false; h.L.HomelabGstAudio.retryCurrent = () => works;
  h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  h.videoEvent('error', {fatal: true});
  const {retry} = buttons(h);
  retry.trigger('hover:enter'); retry.trigger('hover:enter');
  assert.equal(h.notices.length, 2); assert.equal(h.notices[0], h.notices[1], 'nothing is running after a failed attempt');
  works = true; retry.trigger('hover:enter'); assert.equal(h.notices.length, 2);
  h.videoEvent('error', {fatal: true}); retry.trigger('hover:enter');
  assert.equal(h.notices.length, 3); assert.match(h.notices[2], /уже выполняется/);
});

// ---- State card
const card = h => {
  const node = cls => h.elements.find(e => e.classes.has('homelab-playback-card' + cls));
  return {root: node(''), title: node('__title'), detail: node('__detail'), hint: node('__hint'), retry: node('__retry'), source: node('__source'), voice: node('__voice'), exit: node('__exit'), bar: node('__bar'), fill: node('__fill')};
};
const focusLog = h => { const log = [], original = h.L.Controller.collectionFocus; h.L.Controller.collectionFocus = (node, html) => { log.push(node); original(node, html); }; return log; };
const controllerName = h => h.L.Controller.enabled().name;

test('a short buffering blip never shows the card, a longer one counts seconds and hides when playback resumes', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); video.advance(2);
  const c = card(h); assert.ok(!shown(c.root));
  assert.ok(h.L.Player.render().classes.has('homelab-played'), "Lampa's spinner waits too");
  video.readyState = 2; video.fire('waiting'); h.tick(4900); assert.ok(!shown(c.root), 'debounced for five seconds');
  video.data(); h.tick(2000); assert.ok(!shown(c.root));
  video.readyState = 2; video.fire('waiting'); h.tick(5000); assert.ok(shown(c.root));
  assert.equal(c.title.text(), 'Буферизация… 5 с');
  h.tick(3000); assert.equal(c.title.text(), 'Буферизация… 8 с');
  assert.ok(!shown(c.retry) && !shown(c.source), 'no actions before a stall');
  video.data(); assert.ok(!shown(c.root), 'resumed playback hides at once');
});

test('preparation shows a live timer and after fifteen seconds suggests another source without a stall', t => {
  const h = harness(t), calls = [];
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  realistic(h); h.run('plugins/playback-status.js'); const log = focusLog(h);
  h.start({card: {id: 7}, homelab_torrent_hash: hash});
  const c = card(h), panelButtons = buttons(h);
  h.tick(4900); assert.ok(!shown(c.root), "Lampa's loader covers a fast start");
  assert.ok(!h.L.Player.render().hasClass('homelab-card-wait'), "Lampa's loader is the wait mark until the card shows");
  h.tick(100); assert.ok(shown(c.root)); assert.equal(c.title.text(), 'Подготовка видео… 5 с');
  assert.ok(h.L.Player.render().hasClass('homelab-card-wait'), 'one spinner: the card hides Lampa\'s loader');
  h.tick(3000); assert.equal(c.title.text(), 'Подготовка видео… 8 с');
  assert.equal(c.detail.text(), 'Подключаемся к раздаче'); assert.ok(!shown(c.hint) && !shown(c.source));
  assert.equal(controllerName(h), 'player', 'nothing to focus yet');
  h.tick(7000);
  assert.match(c.hint.text(), /другой источник/); assert.ok(shown(c.source) && !shown(c.retry));
  assert.ok(shown(panelButtons.source) && !shown(panelButtons.retry), 'the panel offers the same action');
  assert.equal(controllerName(h), 'homelab_playback_card'); assert.equal(log.at(-1), c.source);
  c.retry.trigger('hover:enter'); assert.equal(calls.length, 0, 'retry needs a real stall');
  c.source.trigger('hover:enter'); assert.equal(calls.length, 1); assert.equal(calls[0][2], false);
});

test('playback starting after an escalated preparation removes the suggestion and returns the remote to the player', t => {
  const h = harness(t); h.window.HomelabSources = {recover: () => true};
  const video = realistic(h); h.run('plugins/playback-status.js'); h.start({card: {id: 7}, homelab_torrent_hash: hash});
  h.tick(21000); assert.equal(controllerName(h), 'homelab_playback_card');
  video.play(); video.data();
  assert.ok(!shown(card(h).root) && !shown(buttons(h).source)); assert.equal(controllerName(h), 'player');
});

test('the failure card focuses Retry first, Other source after a retry that failed, and Back leaves the player', t => {
  const h = harness(t); h.window.HomelabSources = {recover: () => true};
  realistic(h); h.run('plugins/playback-status.js'); const log = focusLog(h);
  h.start({card: {id: 7}, homelab_torrent_hash: hash});
  h.videoEvent('error', {fatal: true, error: 'http://private.example/?token=secret'});
  const c = card(h);
  assert.ok(shown(c.root)); assert.equal(c.title.text(), 'Не удалось воспроизвести');
  assert.equal(c.hint.text(), 'Торрент');
  assert.match(c.detail.text(), /загрузить данные/);
  assert.ok(![c.title, c.detail, c.hint].some(node => /token|http|Error/.test(node.text())), 'no raw error text');
  assert.ok(shown(c.retry) && shown(c.source)); assert.equal(controllerName(h), 'homelab_playback_card'); assert.equal(log.at(-1), c.retry);
  c.retry.trigger('hover:enter'); assert.equal(h.retryCount(), 1);
  assert.equal(controllerName(h), 'player', 'a running retry leaves the card');
  h.tick(6000); h.videoEvent('error', {fatal: true});
  assert.equal(controllerName(h), 'homelab_playback_card'); assert.equal(log.at(-1), c.source, 'a retry already failed once');
  const nav = h.L.Controller.controllers.homelab_playback_card;
  c.source.addClass('focus'); nav.down(); assert.equal(log.at(-1), c.voice);
  c.source.removeClass('focus'); c.voice.addClass('focus'); nav.up(); assert.equal(log.at(-1), c.source);
  c.voice.removeClass('focus'); c.exit.addClass('focus'); nav.down(); assert.equal(controllerName(h), 'player_panel');
  h.video().fire('pause'); h.videoEvent('error', {fatal: true}); assert.equal(controllerName(h), 'player_panel', 'the card does not pull the remote back');
  h.L.Controller.toggle('homelab_playback_card');
  let backs = 0; h.L.Controller.back = () => { backs++; };
  h.L.Controller.controllers.homelab_playback_card.back();
  assert.ok(!shown(c.root)); assert.equal(controllerName(h), 'player'); assert.equal(backs, 1, 'Back on the card is the player\'s Back');
  assert.ok(shown(buttons(h).retry) && shown(buttons(h).source), 'the panel keeps the actions');
  assert.equal(h.notices.length, 0);
});

test('the card never takes the remote from a menu and left/right move between its actions', t => {
  const h = harness(t); h.window.HomelabSources = {recover: () => true};
  realistic(h); h.run('plugins/playback-status.js'); const log = focusLog(h);
  h.start({card: {id: 7}, homelab_torrent_hash: hash});
  h.L.Controller.toggle('select');
  h.videoEvent('error', {fatal: true}); const c = card(h);
  assert.ok(shown(c.root)); assert.equal(controllerName(h), 'select');
  h.L.Controller.toggle('homelab_playback_card'); assert.equal(log.at(-1), c.retry);
  c.retry.addClass('focus'); h.L.Controller.controllers.homelab_playback_card.right(); assert.equal(log.at(-1), c.source);
  c.retry.removeClass('focus'); c.source.addClass('focus'); h.L.Controller.controllers.homelab_playback_card.right();
  assert.equal(log.at(-1), c.voice);
  c.source.removeClass('focus'); c.voice.addClass('focus'); h.L.Controller.controllers.homelab_playback_card.right();
  assert.equal(log.at(-1), c.exit);
  c.voice.removeClass('focus'); c.exit.addClass('focus'); h.L.Controller.controllers.homelab_playback_card.right();
  assert.equal(controllerName(h), 'player_panel', 'the last action hands off to the panel');
  h.L.Controller.toggle('homelab_playback_card'); c.source.removeClass('focus'); c.retry.addClass('focus');
  h.L.Controller.controllers.homelab_playback_card.left(); assert.equal(controllerName(h), 'player_panel', 'so does the first');
});

test('a stall card names a stuck seek and a started playback differently', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); video.advance(2);
  video.seek(900); h.tick(30000); assert.equal(card(h).title.text(), 'Перемотка не завершилась');
  assert.equal(card(h).hint.text(), 'Попробуйте повторить');
  video.seeking = false; video.fire('seeked'); video.data();
  video.readyState = 2; video.fire('waiting'); h.tick(30000); assert.equal(card(h).title.text(), 'Воспроизведение остановилось');
});

test('GST recovery shows only while the picture is stuck', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); video.advance(2);
  h.phase('recovering'); h.tick(2000); assert.ok(!shown(card(h).root), 'still playing from the buffer');
  video.readyState = 2; video.fire('waiting'); h.tick(1000); assert.ok(shown(card(h).root));
  assert.match(card(h).title.text(), /^Восстановление… \d с$/);
  video.advance(1); assert.ok(!shown(card(h).root), 'progress without a playing event');
  video.readyState = 2; video.fire('waiting'); h.tick(30000);
  assert.ok(!shown(card(h).retry) && !shown(buttons(h).retry), 'GST is still recovering on its own');
  h.phase('buffered'); video.data(); assert.ok(!shown(card(h).root));
});

test('torrent statistics come from Lampa TorrServer cache only while the card is visible, at most every two seconds', t => {
  const h = harness(t), asked = [];
  h.L.Torserver.url = () => 'https://lampa.test/torrserver';
  h.L.Torserver.cache = (value, ok, fail) => asked.push({value, ok, fail});
  const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  h.tick(4900); assert.equal(asked.length, 0, 'nothing is polled behind a hidden card');
  h.tick(100); assert.equal(asked.length, 1); assert.equal(asked[0].value, hash);
  asked[0].ok({Torrent: {active_peers: 12, download_speed: 3.4 * 1048576}, Readers: [{Reader: 100, End: 110}],
    Pieces: {100: {Completed: true}, 101: {Completed: true}, 102: {Completed: true}, 103: {Completed: true}, 105: {Completed: true}}});
  assert.equal(card(h).detail.text(), 'Торрент: 12 пиров · 3,4 МБ/с · буфер 40%');
  h.tick(2000); assert.equal(asked.length, 2);
  h.tick(2000); assert.equal(asked.length, 2, 'an unanswered request is not repeated at once');
  asked[1].ok({Torrent: {active_peers: 1, download_speed: 300 * 1024}});
  assert.equal(card(h).detail.text(), 'Торрент: 1 пир · 300 КБ/с');
  video.play(); video.data(); const count = asked.length; h.tick(20000);
  assert.equal(asked.length, count, 'polling stops when the card hides');
});

test('online playback shows no torrent statistics', t => {
  const h = harness(t), asked = [];
  h.L.Torserver.url = () => 'https://lampa.test/torrserver'; h.L.Torserver.cache = (...args) => asked.push(args);
  realistic(h); h.run('plugins/playback-status.js'); h.start({card: {id: 7}, homelab_online: {provider: 'one'}});
  h.tick(5000); assert.equal(asked.length, 0); assert.equal(card(h).detail.text(), 'Загружаем видео');
});

test('Back on an automatically focused card hides it and still reaches the player', t => {
  const h = harness(t); h.window.HomelabSources = {recover: () => true};
  realistic(h); h.run('plugins/playback-status.js');
  const backs = []; h.L.Controller.back = () => backs.push(controllerName(h));
  h.start({card: {id: 7}, homelab_torrent_hash: hash});
  h.videoEvent('error', {fatal: true}); assert.equal(controllerName(h), 'homelab_playback_card');
  h.L.Controller.controllers.homelab_playback_card.back();
  assert.ok(!shown(card(h).root)); assert.deepEqual(backs, ['player'], "one Back is the player's Back");
});

test('the card never takes the remote from the panel', t => {
  const h = harness(t); h.window.HomelabSources = {recover: () => true};
  const video = realistic(h); h.run('plugins/playback-status.js'); h.start({card: {id: 7}, homelab_torrent_hash: hash});
  video.play(); video.data(); video.advance(2);
  h.L.PlayerPanel.toggle(); assert.equal(controllerName(h), 'player_panel');
  video.readyState = 2; video.fire('waiting'); h.tick(30000);
  assert.ok(shown(card(h).root) && shown(card(h).retry)); assert.equal(controllerName(h), 'player_panel');
  h.videoEvent('error', {fatal: true}); assert.equal(controllerName(h), 'player_panel');
  assert.ok(shown(buttons(h).retry) && shown(buttons(h).source));
});

test('mid-play buffering keeps the five-second delay and the card steps aside while a menu is open', t => {
  const h = harness(t); let open = false; h.L.Select.opened = () => open;
  const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); video.advance(2);
  video.readyState = 2; video.fire('waiting'); h.tick(5000); assert.ok(shown(card(h).root));
  open = true; h.L.Select.show({items: []}); h.tick(0); assert.ok(!shown(card(h).root));
  h.tick(3000); assert.ok(!shown(card(h).root), 'the timer does not bring it back');
  open = false; h.L.Select.closeAll(); h.tick(0); assert.ok(shown(card(h).root));
});

test('playback frozen after a seek with data buffered is nudged once, then shown as buffering', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); video.advance(2);
  const c = card(h);
  // An intro skip: the target is buffered, WebKit answers seeked and then never moves the clock.
  video.currentTime = 153.03; video.fire('seeking'); video.fire('seeked');
  h.tick(2900); assert.equal(video.currentTime, 153.03);
  h.tick(100); assert.equal(video.currentTime, 153.53, 'nudged half a second ahead');
  video.fire('seeking'); video.fire('seeked'); h.tick(3000);
  assert.equal(video.currentTime, 153.53, 'nudged only once');
  h.tick(5000); assert.ok(shown(c.root)); assert.match(c.title.text(), /^Буферизация/);
  video.advance(1); assert.ok(!shown(c.root), 'progress hides the card');
});

test('a seek or a resume that plays on is never nudged', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); video.advance(2);
  video.currentTime = 100; video.fire('seeking'); video.fire('seeked'); video.advance(4);
  assert.equal(video.currentTime, 104);
  video.pause(); h.tick(300000); video.paused = false; video.fire('play'); video.advance(4);
  assert.equal(video.currentTime, 108);
  assert.ok(!shown(card(h).root));
});

test('a resume after a long pause that never moves the clock is nudged', t => {
  const h = harness(t); const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); video.advance(2); video.pause(); h.tick(300000);
  const at = video.currentTime; video.paused = false; video.fire('play'); h.tick(3000);
  assert.equal(video.currentTime, at + .5);
});

test('resuming a hung seek without an in-player URL waits for an explicit Retry', t => {
  const h = harness(t), calls = [];
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  const video = realistic(h); h.run('plugins/playback-status.js');
  h.start({card: {id: 7}, homelab_online: {provider: 'one', voice: 'A'}});
  video.play(); video.data(); video.advance(2);
  video.buffered = {length: 1, start: () => 0, end: () => 1250};
  // After a long pause WebKit is left seeking with the target buffered; Play changes nothing.
  video.paused = true; video.seeking = true; video.currentTime = 1159; video.fire('seeking');
  h.tick(30000); assert.equal(calls.length, 0, 'never while paused');
  video.paused = false; video.fire('play'); h.tick(3000);
  assert.equal(calls.length, 0);
  card(h).retry.trigger('hover:enter');
  assert.equal(calls.length, 1); assert.equal(calls[0][2], true, 'same source');
  assert.equal(Math.round(calls[0][1].position), 1159);
  assert.match(card(h).title.text(), /Перемотка не завершилась/);
});

test('a slow seek outside the buffer waits for the usual stall timer', t => {
  const h = harness(t), calls = [];
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  const video = realistic(h); h.run('plugins/playback-status.js');
  h.start({card: {id: 7}, homelab_online: {provider: 'one', voice: 'A'}});
  video.play(); video.data(); video.advance(2);
  video.buffered = {length: 1, start: () => 0, end: () => 60};
  video.seek(900); h.tick(10000);
  assert.equal(calls.length, 0);
});

test('the first Retry of an online stream reloads it in the player at the same point, the second looks it up again', t => {
  const h = harness(t), calls = [], loads = [];
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  let video = realistic(h); h.run('plugins/playback-status.js');
  h.L.PlayerVideo.destroy = savemeta => loads.push(['destroy', savemeta]);
  h.L.PlayerVideo.url = (url, keep) => { loads.push(['url', url, keep]); video = realistic(h, h.replaceVideo()); };
  h.start({card: {id: 7}, homelab_online: {provider: 'one', voice: 'A'}, url: 'https://lampa.example/lite/one/video.m3u8'});
  video.play(); video.data(); video.advance(2);
  video.buffered = {length: 1, start: () => 0, end: () => 1250};
  video.seeking = true; video.currentTime = 1159; video.fire('seeking');
  h.tick(29000); assert.equal(loads.length, 0, 'a slow seek is given thirty seconds');
  h.tick(1000);
  assert.deepEqual(loads, [['destroy', true], ['url', 'https://lampa.example/lite/one/video.m3u8', true]]);
  assert.equal(calls.length, 0, 'no lookup on the first Retry');
  const fresh = h.L.PlayerVideo.video(); fresh.fire('loadedmetadata');
  assert.equal(Math.round(fresh.currentTime), 1159, 'resumes at the same point');
  fresh.paused = false; fresh.seeking = true; fresh.fire('seeking');
  h.tick(30000); assert.ok(shown(card(h).retry), 'still stuck: Retry is offered again');
  card(h).retry.trigger('hover:enter');
  assert.equal(calls.length, 1, 'the second Retry looks the episode up again');
});

test('Play on a seek left hanging during a long pause reloads the stream at once', t => {
  const h = harness(t), loads = [];
  h.window.HomelabSources = {recover() { return true; }};
  let video = realistic(h); h.run('plugins/playback-status.js');
  h.L.PlayerVideo.destroy = () => loads.push('destroy');
  h.L.PlayerVideo.url = url => { loads.push(url); video = realistic(h, h.replaceVideo()); };
  h.start({card: {id: 7}, homelab_online: {provider: 'one', voice: 'A'}, url: 'https://lampa.example/lite/one/video.m3u8'});
  video.play(); video.data(); video.advance(2); video.pause();
  video.buffered = {length: 1, start: () => 1106, end: () => 1250};
  video.seeking = true; video.currentTime = 1159; video.fire('seeking'); h.tick(3 * 3600000);
  assert.equal(loads.length, 0, 'nothing while paused');
  video.paused = false; video.fire('play');
  assert.deepEqual(loads, ['destroy', 'https://lampa.example/lite/one/video.m3u8']);
});

// The installed Lampa bundle's real button gate, which direct video.play() tests bypass.
function nativeToggle(h, video) {
  const context = {_video: video, wait$1: false, rewind_position: 0, play$4: () => video.play(), pause: () => video.pause()};
  const toggle = require('node:vm').runInNewContext(`(function playpause() {
    if (wait$1 || rewind_position) return;
    if (_video.paused) play$4();else pause();
  })`, context);
  h.L.PlayerVideo.playpause = toggle;
  video.addEventListener('waiting', () => { context.wait$1 = true; });
  video.addEventListener('playing', () => { context.wait$1 = false; });
  let click, panelVisible = true;
  h.L.PlayerPanel.visibleStatus = () => panelVisible;
  h.L.PlayerVideo.render = () => [{addEventListener(name, handler, capture) {
    assert.equal(name, 'click'); assert.equal(capture, true); click = handler;
  }}];
  return {context, hide() { panelVisible = false; }, click() {
    let stopped = false;
    click?.({stopImmediatePropagation() { stopped = true; }});
    if (!stopped) { if (panelVisible) toggle(); else panelVisible = true; }
  }};
}

for (const control of ['button', 'video surface']) test(`${control} resumes a buffered seek left hanging during a two-hour pause despite Lampa's loading gate`, t => {
  const h = harness(t), loads = [], video = realistic(h), native = nativeToggle(h, video);
  h.window.HomelabSources = {recover: () => true};
  h.L.PlayerVideo.destroy = () => loads.push('destroy');
  h.L.PlayerVideo.url = url => { loads.push(url); realistic(h, h.replaceVideo()); };
  h.run('plugins/playback-status.js');
  h.start({card: {id: 7, name: 'Series'}, season: 1, episode: 3, homelab_online: {provider: 'one', voice: 'A'}, url: 'https://lampa.example/lite/one/video.m3u8'});
  video.play(); video.data(); video.advance(2); video.pause();
  video.buffered = {length: 1, start: () => 740, end: () => 851.7};
  video.seeking = true; video.currentTime = 797; video.fire('seeking'); video.fire('waiting'); h.tick(2 * 3600000);
  assert.deepEqual(loads, [], 'a pause alone never restarts playback');
  if (control === 'button') h.L.PlayerVideo.playpause(); else {
    native.hide(); native.click();
    assert.deepEqual(loads, [], 'the first click with hidden controls only reveals the panel');
    native.click();
  }
  assert.deepEqual(loads, ['destroy', 'https://lampa.example/lite/one/video.m3u8']);
  h.video().fire('loadedmetadata'); assert.equal(h.video().currentTime, 797, 'the resume point survives');
});

for (const situation of ['normal', 'fresh seek', 'outside buffer', 'closed', 'unmanaged']) test(`the play/pause control preserves native behavior for ${situation}`, t => {
  const h = harness(t), video = realistic(h), native = nativeToggle(h, video), loads = [];
  h.window.HomelabSources = {recover: () => { loads.push('lookup'); return true; }};
  h.run('plugins/playback-status.js');
  h.start({card: {id: 7}, homelab_online: {provider: 'one', voice: 'A'}});
  video.play(); video.data(); video.advance(2);
  if (situation === 'normal') {
    h.L.PlayerVideo.playpause(); assert.equal(video.paused, true);
    h.L.PlayerVideo.playpause(); assert.equal(video.paused, false);
  } else {
    video.pause(); video.buffered = {length: 1, start: () => 0, end: () => situation === 'outside buffer' ? 60 : 300};
    video.seeking = true; video.currentTime = 100; video.fire('seeking'); video.fire('waiting');
    h.tick(situation === 'fresh seek' ? 1000 : 120000);
    if (situation === 'closed') h.destroy();
    if (situation === 'unmanaged') h.start({url: 'https://media.example/video.mp4'});
    native.context.rewind_position = 120;
    h.L.PlayerVideo.playpause(); native.click();
    assert.equal(video.paused, true, 'the native loading/rewind guard remains in charge');
  }
  assert.deepEqual(loads, []);
});

test('a pending native rewind replaces an old hung seek before the delayed seeking event', t => {
  const h = harness(t), video = realistic(h), native = nativeToggle(h, video), loads = [];
  h.window.HomelabSources = {recover: () => { loads.push('lookup'); return true; }};
  h.L.PlayerVideo.destroy = () => loads.push('destroy');
  h.L.PlayerVideo.url = () => { loads.push('reload'); realistic(h, h.replaceVideo()); };
  h.run('plugins/playback-status.js');
  h.start({card: {id: 7}, homelab_online: {provider: 'one', voice: 'A'}, url: 'https://lampa.example/lite/one/video.m3u8'});
  video.play(); video.data(); video.advance(2); video.pause();
  video.buffered = {length: 1, start: () => 740, end: () => 851.7};
  video.seeking = true; video.currentTime = 797; video.fire('seeking'); video.fire('waiting'); h.tick(120000);
  // Lampa signals rewind now but assigns currentTime only after its one-second debounce.
  native.context.rewind_position = 807; h.videoEvent('rewind');
  h.L.PlayerVideo.playpause(); native.click();
  assert.deepEqual(loads, [], 'Play must let the pending rewind finish instead of reopening the old point');
  assert.equal(video.paused, true);
  h.tick(1000); video.currentTime = 807; native.context.rewind_position = 0; video.fire('seeking');
  native.context.play$4(); h.tick(2000);
  video.seeking = false; video.fire('seeked'); video.data(); video.advance(4);
  assert.deepEqual(loads, [], 'a completed native rewind remains normal playback');
  assert.equal(video.currentTime, 811);
});

test('Play right after a fresh seek waits for it as usual', t => {
  const h = harness(t), loads = [];
  h.window.HomelabSources = {recover() { return true; }};
  const video = realistic(h); h.run('plugins/playback-status.js');
  h.L.PlayerVideo.destroy = () => loads.push('destroy'); h.L.PlayerVideo.url = url => loads.push(url);
  h.start({card: {id: 7}, homelab_online: {provider: 'one', voice: 'A'}, url: 'u'});
  video.play(); video.data(); video.advance(2); video.pause();
  video.buffered = {length: 1, start: () => 0, end: () => 300};
  video.seeking = true; video.currentTime = 100; video.fire('seeking'); h.tick(1000);
  video.paused = false; video.fire('play'); h.tick(2000);
  assert.equal(loads.length, 0);
});

test('Lampa rewind (currentTime then play, seeking event still queued) does not reload the stream', t => {
  const h = harness(t), loads = [];
  h.window.HomelabSources = {recover() { return true; }};
  const video = realistic(h); h.run('plugins/playback-status.js');
  h.L.PlayerVideo.destroy = () => loads.push('destroy'); h.L.PlayerVideo.url = url => loads.push(url);
  h.start({card: {id: 7}, homelab_online: {provider: 'one', voice: 'A'}, url: 'u'});
  video.play(); video.data(); video.advance(2);
  video.buffered = {length: 1, start: () => 0, end: () => 300};
  // An earlier seek, long finished.
  video.seeking = true; video.currentTime = 40; video.fire('seeking'); video.seeking = false; video.fire('seeked'); h.tick(60000);
  // Native rewind: pause, a second later currentTime= and play(); play's event runs before seeking's.
  video.pause(); h.tick(1000);
  video.seeking = true; video.currentTime = 60; video.paused = false; video.fire('play');
  assert.equal(loads.length, 0, 'the old seek does not make this one look hung');
  video.fire('seeking'); h.tick(2000); video.seeking = false; video.fire('seeked'); video.data(); h.tick(30000);
  assert.equal(loads.length, 0);
});

test('after a fallback to the reserve, Retry does not reload the primary that failed', t => {
  const h = harness(t), loads = [], calls = [];
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  const video = realistic(h); h.run('plugins/playback-status.js');
  h.L.PlayerVideo.destroy = () => loads.push('destroy'); h.L.PlayerVideo.url = url => loads.push(url);
  h.start({card: {id: 7}, homelab_online: {provider: 'one', voice: 'A'}, url: 'https://lampa.example/lite/one/primary.m3u8'});
  video.src = 'https://media.example/reserve.m3u8';
  video.play(); video.data(); video.advance(2);
  video.buffered = {length: 1, start: () => 0, end: () => 300};
  video.seeking = true; video.currentTime = 100; video.fire('seeking'); h.tick(30000);
  assert.equal(loads.length, 0); assert.equal(calls.length, 0);
  card(h).retry.trigger('hover:enter');
  assert.equal(calls.length, 1, 'looked up again on request');
});

function idlePanel(h) {
  const log = []; let visible = true;
  Object.assign(h.L.PlayerPanel, {visibleStatus: () => visible, toPlayer() { log.push('hidden'); visible = false; h.L.Controller.toggle('player'); }});
  return {log, show() { visible = true; }};
}

test('the player panel hides after 10 s without a key while the video plays, like Plex', t => {
  const h = harness(t), video = realistic(h); h.run('plugins/playback-status.js');
  const panel = idlePanel(h); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); h.L.Controller.toggle('player_panel');
  h.tick(6000); h.L.Keypad.listener.send('keydown', {code: 39});
  h.tick(6000); assert.deepEqual(panel.log, [], 'a key restarts the wait');
  h.tick(5000); assert.deepEqual(panel.log, ['hidden']);
  assert.equal(h.L.Controller.enabled().name, 'player');
});

test('the panel stays while paused, under a menu, and after the player closed', t => {
  const h = harness(t), video = realistic(h); h.run('plugins/playback-status.js');
  const panel = idlePanel(h); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); h.L.Controller.toggle('player_panel');
  video.pause(); h.tick(15000); assert.deepEqual(panel.log, [], 'paused');
  video.play(); h.L.Controller.toggle('select'); h.tick(15000); assert.deepEqual(panel.log, [], 'a menu is open');
  h.L.Controller.toggle('player_panel'); h.L.Player.listener.send('destroy'); h.L.Player.opened = () => false;
  h.tick(15000); assert.deepEqual(panel.log, [], 'closed');
});

test('the TV remote Play/Pause keys keep working while the player panel is open', t => {
  const h = harness(t); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  const calls = [];
  Object.assign(h.L.PlayerVideo, {playpause: () => calls.push('playpause'), play: () => calls.push('play'), pause: () => calls.push('pause'), rewind: forward => calls.push(forward ? 'ff' : 'rw')});
  const panel = {toggle() {}, up() {}}, footer = {toggle() {}, playpause: () => calls.push('own')};
  h.L.Controller.add('player_panel', panel); h.L.Controller.add('player_footer', footer); h.L.Controller.add('player_tv', {toggle() {}});
  // Lampa's Controller.enabled() hands out the active controller object itself.
  const enabled = h.L.Controller.enabled; h.L.Controller.enabled = () => { const active = enabled(); return {name: active.name, controller: h.L.Controller.controllers[active.name]}; };
  const press = name => { h.L.Keypad.listener.send('keydown', {code: 0}); const c = h.L.Controller.enabled().controller; if (c && c[name]) c[name](); };
  h.L.Controller.toggle('player_panel');
  press('playpause'); press('play'); press('pause'); press('rewindForward'); press('rewindBack');
  assert.deepEqual(calls, ['playpause', 'play', 'pause', 'ff', 'rw']);
  h.L.Controller.toggle('player_footer'); press('playpause');
  assert.equal(calls.at(-1), 'own', 'a controller with its own handler keeps it');
  h.L.Controller.toggle('player_tv'); press('playpause');
  assert.equal(h.L.Controller.controllers.player_tv.playpause, undefined, 'IPTV keeps its channel controls');
  h.L.Controller.toggle('player_panel'); h.work().iptv = true; press('play');
  assert.equal(calls.at(-1), 'own', 'an IPTV stream is left alone');
});

test('a torrent read-ahead fills the bar but does not hold back the stall: TorrServer reads ahead without the player', t => {
  const h = harness(t), asked = [];
  h.L.Torserver.url = () => 'https://lampa.test/torrserver';
  h.L.Torserver.cache = (value, ok) => asked.push(ok);
  const reports = []; h.L.HomelabGstAudio = Object.assign(h.L.HomelabGstAudio || {}, {report: (name, fields) => reports.push({name, fields})});
  realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  const answer = done => { const pieces = {}; for (let i = 0; i < done; i++) pieces[100 + i] = {Completed: true};
    asked.at(-1)({Torrent: {active_peers: 50, download_speed: 20 * 1048576}, Readers: [{Reader: 100, End: 200}], Pieces: pieces}); };
  h.tick(5000); answer(1);
  for (let i = 2; i <= 12; i++) { h.tick(2000); answer(i * 2); }
  assert.ok(!card(h).bar.hasClass('hide')); assert.equal(card(h).fill.attrs['style:width'], '24%');
  for (let i = 0; i < 4; i++) { h.tick(2000); answer(30 + i * 5); }
  assert.ok(shown(card(h).retry), 'no frame for 30 s: Retry is offered even while the read-ahead grows');
  const stall = reports.find(entry => entry.name === 'playback-stall');
  assert.ok(stall, 'the alert reports the player state once'); assert.equal(reports.filter(entry => entry.name === 'playback-stall').length, 1);
  assert.equal(stall.fields.kind, 'stall'); assert.match(stall.fields.torrent, /^Торрент: 50 пиров/);
  assert.ok(h.L.Player.render().hasClass('homelab-card-wait'), "the alert also hides Lampa's spinner");
});

test('Retry of an expired proxied CDN link looks the episode up again at once instead of reloading it', t => {
  const h = harness(t), calls = [], loads = [];
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  const video = realistic(h); h.run('plugins/playback-status.js');
  h.L.PlayerVideo.destroy = () => loads.push('destroy'); h.L.PlayerVideo.url = url => loads.push(url);
  h.start({card: {id: 7}, homelab_online: {provider: 'aladin', voice: 'A'}, url: 'https://lampa.example/proxy/abc.m3u8'});
  video.play(); video.data(); video.advance(2); video.fire('error');
  card(h).retry.trigger('hover:enter');
  assert.deepEqual(loads, [], 'the dead link is not opened again');
  assert.equal(calls.length, 1); assert.equal(calls[0][2], true, 'the same provider is asked for a new link');
});

for (const mode of ['proxy', 'unsupported TV', 'reload throws']) test('a hung seek never leaves the player automatically for ' + mode, t => {
  const h = harness(t), calls = [], loads = [];
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  const video = realistic(h);
  h.L.PlayerVideo.destroy = () => { loads.push('destroy'); h.videoEvent('destroy', {savemeta: true}); };
  h.L.PlayerVideo.url = () => { throw Error('cannot reload'); };
  if (mode === 'unsupported TV') h.L.Platform = {is: platform => platform === 'webos'};
  h.run('plugins/playback-status.js');
  h.start({card: {id: 7}, homelab_online: {provider: 'one'}, url: mode === 'proxy' ? '/proxy/one' : '/lite/one.m3u8'});
  video.play(); video.data(); video.advance(2);
  video.buffered = {length: 1, start: () => 0, end: () => 300};
  video.seek(100); h.tick(30000);
  assert.equal(calls.length, 0);
  assert.equal(loads.length, mode === 'reload throws' ? 1 : 0);
  assert.doesNotMatch(card(h).detail.text(), /30 с/);
  assert.ok(shown(card(h).retry));
  card(h).retry.trigger('hover:enter');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].position, 100);
});

for (const failure of ['video', 'audio']) test('final ' + failure + ' failure stops polling and rejects late stats', t => {
  const h = harness(t), asked = [];
  h.L.Torserver.url = () => 'https://lampa.test/torrserver';
  h.L.Torserver.cache = (value, ok) => asked.push(ok);
  const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  h.tick(5000); assert.equal(asked.length, 1);
  if (failure === 'video') h.videoEvent('error', {fatal: true}); else h.phase('failed');
  asked[0]({Torrent: {active_peers: 10}}); video.fire('waiting');
  h.tick(35000);
  assert.equal(asked.length, 1);
  assert.equal(card(h).title.text(), 'Не удалось воспроизвести');
  card(h).retry.trigger('hover:enter'); h.tick(5000);
  assert.equal(asked.length, 2);
  assert.doesNotMatch(card(h).detail.text(), /пиров/);
});

test('late canplay cannot restart polling after failure, actual playback clears the failure', t => {
  const h = harness(t), asked = [];
  h.L.Torserver.url = () => 'https://lampa.test/torrserver';
  h.L.Torserver.cache = (value, ok) => asked.push(ok);
  const video = realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  h.tick(5000); h.phase('failed');
  video.fire('canplay'); video.fire('waiting'); h.tick(11000);
  assert.equal(asked.length, 1);
  assert.equal(card(h).title.text(), 'Не удалось воспроизвести');
  video.readyState = 4; video.fire('canplay');
  assert.ok(shown(card(h).retry));
  video.play(); video.fire('playing');
  assert.ok(!shown(card(h).root));
});

test('late sync is bound once and a profile round trip clears the active card', t => {
  const h = harness(t), subscribe = h.sync.subscribe;
  let subscriptions = 0;
  delete h.window.HomelabSync;
  realistic(h); h.run('plugins/playback-status.js');
  h.sync.subscribe = fn => { subscriptions++; return subscribe(fn); };
  h.window.HomelabSync = h.sync;
  h.start({homelab_torrent_hash: hash}); h.destroy();
  h.start({homelab_torrent_hash: hash}); h.tick(5000);
  assert.ok(shown(card(h).root));
  h.profile('b'); h.profile('a');
  assert.ok(!shown(card(h).root));
  assert.equal(subscriptions, 1);
});

for (const action of ['voice', 'exit', 'resume']) test('proxy seek explains the delay, then allows ' + action, t => {
  const h = harness(t), calls = [], video = realistic(h);
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  let exits = 0; h.L.Player.close = () => { exits++; h.destroy(); };
  h.run('plugins/playback-status.js');
  const work = {card: {id: 7, name: 'Series'}, season: 0, episode: 3, url: '/proxy/test', homelab_online: {provider: 'one', voice: 'A'}};
  h.start(work); video.play(); video.data(); video.advance(2);
  video.buffered = {length: 1, start: () => 0, end: () => 300};
  video.currentTime = 77; video.seeking = true; video.fire('seeking');
  const c = card(h);
  h.tick(4999); assert.ok(!shown(c.root)); h.tick(1); assert.ok(shown(c.root));
  h.tick(10000); assert.match(c.hint.text(), /перемотк/i); assert.ok(!shown(c.retry));
  h.tick(15000); assert.equal(calls.length, 0); assert.equal(exits, 0);
  assert.ok([c.retry, c.source, c.voice, c.exit].every(shown));
  if (action === 'resume') {
    video.seeking = false; video.advance(1);
    assert.ok(!shown(c.root)); assert.equal(controllerName(h), 'player'); return;
  }
  c[action].trigger('hover:enter');
  if (action === 'exit') return assert.equal(exits, 1);
  assert.equal(calls[0][0], work); assert.equal(calls[0][1].position, 77);
  assert.equal(calls[0][1].otherVoice, true); assert.equal(calls[0][2], false);
});

test('GST owns the switch until final failure, then offers its native track picker even without Common', t => {
  const h = harness(t), video = realistic(h), work = {homelab_torrent_hash: hash};
  let switching = true, chosen = null;
  Object.assign(h.L.HomelabGstAudio, {
    canChooseAudio: value => value === work,
    switching: value => value === work && switching,
    chooseAudio(value) { chosen = value; return true; }
  });
  h.run('plugins/playback-status.js'); h.start(work); video.play(); video.data();
  h.phase('preparing'); video.fire('waiting'); h.tick(30000);
  assert.ok(!shown(card(h).retry)); assert.ok(!shown(card(h).voice));
  switching = false; h.phase('failed');
  assert.ok(shown(card(h).retry)); assert.ok(shown(card(h).voice));
  card(h).voice.trigger('hover:enter');
  assert.equal(chosen, work); assert.equal(h.retryCount(), 0);
});

test('a late seeked does not erase the failure card without actual playback', t => {
  const h = harness(t), video = realistic(h);
  h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); video.seek(90); video.fire('error');
  video.readyState = 4; video.seeking = false; video.fire('seeked');
  assert.ok(shown(card(h).root) && shown(card(h).retry));
});

test('a blob-backed HLS reserve never returns to the failed primary after a hung seek', t => {
  const h = harness(t), loads = [], calls = [], V = h.L.PlayerVideo;
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  V.destroy = savemeta => h.videoEvent('destroy', {savemeta});
  V.url = url => {
    loads.push(url);
    h.replaceVideo();
    realistic(h).currentSrc = 'blob:https://lampa.example/media';
  };
  V.listener.follow('error', event => {
    const work = h.work();
    if (event.fatal && work.url_reserve) {
      V.destroy(true); V.url(work.url_reserve, true); delete work.url_reserve;
    }
  });
  realistic(h); h.run('plugins/playback-status.js');
  const work = {card: {id: 7}, homelab_online: {provider: 'one'}, url: '/lite/broken.m3u8', url_reserve: '/lite/good.m3u8'};
  h.start(work); h.videoEvent('error', {fatal: true}); h.tick(0);
  const video = h.video();
  video.play(); video.data(); video.advance(2);
  video.buffered = {length: 1, start: () => 0, end: () => 300};
  video.seek(100); h.tick(30000);
  assert.deepEqual(loads, ['/lite/good.m3u8']); assert.equal(calls.length, 0);
  card(h).retry.trigger('hover:enter');
  assert.deepEqual(loads, ['/lite/good.m3u8']); assert.equal(calls.length, 1);
  assert.equal(calls[0][1].position, 100); assert.equal(calls[0][2], true);
});

for (const proxy of [false, true]) test('canplay does not end a pending ' + (proxy ? 'proxy' : 'direct') + ' seek until seeked or progress', t => {
  const h = harness(t), video = realistic(h), loads = [], calls = [];
  h.window.HomelabSources = {recover: (...args) => { calls.push(args); return true; }};
  h.L.PlayerVideo.destroy = savemeta => h.videoEvent('destroy', {savemeta});
  h.L.PlayerVideo.url = url => { loads.push(url); h.replaceVideo(); realistic(h); };
  h.run('plugins/playback-status.js');
  const url = proxy ? '/proxy/video.m3u8' : '/lite/video.m3u8';
  h.start({card: {id: 7}, homelab_online: {provider: 'one'}, url});
  video.play(); video.data(); video.advance(2);
  video.currentTime = 83; video.seeking = true; video.readyState = 1; video.fire('seeking');
  h.tick(1000);
  video.buffered = {length: 1, start: () => 0, end: () => 180};
  video.readyState = 4; video.fire('canplay');
  h.tick(4000); assert.ok(shown(card(h).root));
  h.tick(25000); assert.equal(calls.length, 0);
  if (proxy) {
    assert.deepEqual(loads, []); assert.ok(shown(card(h).retry));
    video.seeking = false; video.fire('seeked'); assert.ok(!shown(card(h).root));
  } else {
    assert.deepEqual(loads, [url]);
    h.video().fire('loadedmetadata'); assert.equal(h.video().currentTime, 83);
  }
});

test('paused GST audio switch and rollback show their own status until the switch completes', t => {
  const h = harness(t), video = realistic(h);
  let switching = false, returning = false;
  Object.assign(h.L.HomelabGstAudio, {switching: () => switching, returning: () => returning});
  h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  video.play(); video.data(); video.advance(2); video.pause();
  switching = true; h.phase('preparing'); h.tick(1000);
  assert.ok(shown(card(h).root)); assert.match(card(h).title.text(), /Переключаем озвучку/);
  returning = true; h.phase('recovering'); h.phase('preparing'); h.tick(30000);
  assert.match(card(h).title.text(), /Возвращаем прежнюю озвучку/);
  assert.ok(!shown(card(h).retry)); assert.equal(controllerName(h), 'player');
  switching = false; h.phase('switched');
  assert.ok(!shown(card(h).root)); assert.ok(video.paused);
});

for (const common of [false, true]) test('direct torrent uses native audio tracks in place, Common=' + common, t => {
  const h = harness(t), calls = [];
  if (common) h.window.HomelabSources = {recover: () => { calls.push('lookup'); return true; }};
  Object.assign(h.L.HomelabGstAudio, {canRetry: () => false, canChooseAudio: () => false, chooseAudio: () => false});
  const native = h.L.PlayerPanel.render().find('.player-panel__tracks');
  native.on('hover:enter', () => calls.push('native'));
  h.run('plugins/playback-status.js'); h.start({card: {id: 42}, torrent_hash: hash, url: '/stream/file'});
  h.videoEvent('tracks', {tracks: [{}, {}]}); h.videoEvent('error', {fatal: true});
  assert.ok(shown(card(h).voice)); card(h).voice.trigger('hover:enter');
  assert.deepEqual(calls, ['native']); assert.equal(h.notices.length, 0);
});

for (const mode of ['hidden', 'single', 'GST']) test('voice button needs an available alternative for ' + mode, t => {
  const h = harness(t);
  Object.assign(h.L.HomelabGstAudio, {canRetry: () => mode === 'GST', canChooseAudio: () => false, chooseAudio: () => false});
  const native = h.L.PlayerPanel.render().find('.player-panel__tracks');
  if (mode === 'hidden') native.addClass('hide');
  h.run('plugins/playback-status.js'); h.start({torrent_hash: hash, url: '/stream/file'});
  if (mode === 'single') h.videoEvent('tracks', {tracks: [{}]});
  h.videoEvent('error', {fatal: true});
  assert.ok(!shown(card(h).voice));
  assert.ok(!shown(h.elements.find(e => e.classes.has('homelab-playback-voice'))));
});

for (const [code, reason] of [[2, /соединение/i], [3, /декодировать/i], [4, /открыть поток/i]]) {
  test('native failure shows safe cause and exact source for media error ' + code, t => {
    const h = harness(t), video = realistic(h);
    h.window.HomelabSources = {recover: () => true};
    h.run('plugins/playback-status.js');
    const url = 'https://video.example/clip.mp4?token=private';
    h.start({card: {id: 42}, homelab_online: {provider: 'filmix'}, url, quality: {'480p': url}, homelab_claimed: 2160});
    const reports = []; h.L.HomelabGstAudio.report = (name, data) => reports.push(data);
    video.networkState = 3; video.error = {code, message: url};
    h.videoEvent('error', {fatal: true, error: url});
    const c = card(h);
    assert.deepEqual(reports.map(r => r.mediaCode), [code]);
    assert.doesNotMatch(JSON.stringify(reports), /private|http/);
    assert.match(c.detail.text(), reason);
    assert.equal(c.hint.text(), 'Filmix · 480p');
    assert.doesNotMatch(c.detail.text() + c.hint.text(), /private|http|429|2160|4K/);
    assert.ok([c.retry, c.source, c.voice, c.exit].every(shown));
  });
}

test('vertical movement skips unavailable actions and stops at the panel', t => {
  const h = harness(t), log = focusLog(h);
  h.L.HomelabGstAudio.canRetry = () => true;
  realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  h.videoEvent('error', {fatal: true});
  const c = card(h), nav = h.L.Controller.controllers.homelab_playback_card;
  c.retry.addClass('focus'); nav.down(); assert.equal(log.at(-1), c.exit);
  c.retry.removeClass('focus'); c.exit.addClass('focus'); nav.up(); assert.equal(log.at(-1), c.retry);
  nav.down(); assert.equal(controllerName(h), 'player_panel');
});

test('the reserve stream never inherits a quality badge from the failed primary', t => {
  const h = harness(t); upstreamReserve(h); realistic(h); h.run('plugins/playback-status.js');
  const url = 'https://media.example/main.mp4';
  h.start({card: {id: 42}, homelab_online: {provider: 'one'}, url, quality: {'480p': url}, url_reserve: 'https://media.example/second.mp4'});
  h.videoEvent('error', {fatal: true}); h.tick(0);
  h.videoEvent('error', {fatal: true});
  assert.equal(card(h).hint.text(), 'One');
});

test('each failed session reports its own media error even if the layout stays the same', t => {
  const h = harness(t), codes = [];
  h.L.HomelabGstAudio.report = (name, data) => codes.push(data.mediaCode);
  h.run('plugins/playback-status.js');
  for (const code of [2, 3]) {
    h.replaceVideo();
    const video = realistic(h);
    const url = 'https://media.example/main.mp4';
    h.start({card: {id: 42}, homelab_online: {provider: 'one'}, url, quality: {'480p': url}});
    video.error = {code}; video.currentSrc = 'https://media.example/changed.mp4';
    h.videoEvent('error', {fatal: true}); video.fire('error');
    h.destroy();
  }
  assert.deepEqual(codes, [2, 3]);
  assert.equal(card(h).hint.text(), 'One');
});

test('playback diagnostics retire a silent cache lookup and all owned timers on close', t => {
  const h = harness(t);
  h.L.Torserver.url = () => 'https://lampa.test/torrserver';
  h.L.Torserver.cache = () => {};
  realistic(h);
  h.run('config/lampainit-invc.js');
  h.run('plugins/playback-status.js');
  const read = () => h.window.homelabBootstrap.activeOperations()[0];
  h.start({homelab_torrent_hash: hash});
  h.tick(5000);
  assert.equal(read().requests, 1);
  assert.ok(read().timers > 0);
  h.videoEvent('error', {fatal: true});
  assert.equal(read().requests, 0);
  h.destroy();
  assert.deepEqual({...read()}, {id: 'playback-status', requests: 0, timers: 0});
});

function sourcePicker(t, {automatic = false, delayed = false} = {}) {
  const h = harness(t), calls = [], searches = [];
  let saved = JSON.stringify({automatic});
  h.window.localStorage = {getItem: () => saved, setItem(key, value) { saved = value; }};
  const row = (provider, identityVoice) => ({kind: 'online', provider, identityVoice, match: {episode: true}, qualities: [1080]});
  const rows = [row('one', 'Studio'), row('two', 'Other'), row('three', 'Studio'), {...row('four', 'Studio'), unavailable: true}];
  h.window.HomelabOnlineResume = {select() {}};
  h.window.HomelabSources = {
    directIdentity: () => true, canonVoice: () => ({studio:'lostfilm'}), sourceVoice: s => s.voice, voiceMatch: (a,b) => a === b ? 2 : 0, compareRows: () => 0,
    Search: function (movie, selection, changed, options) {
      this.rows = rows; this.selection = selection; this.options = options;
      this.cancel = () => {this.cancelled = true;}; this.start = () => {searches.push(this); if (!delayed) changed();};
      this.finish = changed;
    },
    recover: (...args) => { calls.push(args); return true; }
  };
  const video = realistic(h);
  h.run('plugins/playback-status.js');
  const work = {card:{id:5, name:'Fixture'}, season:2, episode:3, homelab_online:{provider:'one',voice:'Studio'}};
  h.start(work); video.play(); video.data(); video.duration=900; video.currentTime=85;
  return {h,work,video,rows,calls,searches,source:buttons(h).source,saved:()=>saved};
}
test('in-player picker searches only this episode, keeps video on cancel and captures at confirmation', t => {
  const {h, source, video, searches, calls} = sourcePicker(t);
  assert.ok(shown(source)); source.trigger('hover:enter');
  assert.equal(searches[0].selection.season,2); assert.equal(searches[0].selection.episode,3);
  assert.equal(searches[0].options.torrents,false); assert.ok(searches[0].cancelled);
  const menu = h.select();
  assert.deepEqual(Array.from(menu.items.slice(0, 5), item => item.title), ['Та же озвучка', 'three', 'Все источники и озвучки', 'Другие озвучки', 'two']);
  h.L.Select.closeAll(); menu.onBack(); assert.equal(calls.length,0);
  source.trigger('hover:enter'); video.currentTime=113; h.choose(h.select().items.find(item => item.title === 'two'));
  assert.equal(calls[0][1].selectedRow.provider,'two'); assert.equal(calls[0][1].position,113);
  assert.equal(calls[0][1].duration,900);
  h.destroy(); assert.ok(!shown(source));
});
test('failed attempts stay local, resettable and auto replacement is off by default', t => {
  const {h, source, searches, saved} = sourcePicker(t);
  h.videoEvent('error',{fatal:true});h.tick(4000);
  assert.equal(searches.length,0); assert.equal(h.window.homelabPlaybackStatus.penalty('one'),1);
  assert.doesNotMatch(saved(),/Fixture|Studio|https/);
  source.trigger('hover:enter');h.choose(h.select().items.find(item=>item.action==='reset'));
  assert.equal(h.window.homelabPlaybackStatus.penalty('one'),0);
  source.trigger('hover:enter');h.choose(h.select().items.find(item=>item.action==='auto'));
  assert.equal(JSON.parse(saved()).automatic,true);
});
test('automatic replacement is exact voice only, and a replacement failure cannot loop', t => {
  const {h,work,calls} = sourcePicker(t,{automatic:true});
  h.videoEvent('error',{fatal:true});h.tick(2500);assert.equal(calls.length,1);
  assert.equal(calls[0][1].selectedRow.provider,'three');
  h.start({...work,homelab_online:{provider:'three',voice:'Studio'}});
  h.videoEvent('error',{fatal:true});h.tick(4000);assert.equal(calls.length,1);
});
test('automatic replacement rejects non-matching voices and offline failures', t => {
  const {h,rows,calls,searches,work} = sourcePicker(t,{automatic:true});
  rows[2].identityVoice='Other';
  h.videoEvent('error',{fatal:true});h.tick(2500);assert.equal(calls.length,0);
  h.start({...work,homelab_online:{provider:'three',voice:'Studio'}});
  h.window.navigator={onLine:false}; h.videoEvent('error',{fatal:true}); h.tick(3000);
  assert.equal(searches.length,1);assert.equal(h.window.homelabPlaybackStatus.penalty('three'),0);
});
test('profile change cancels pending in-player searches and stale callbacks', t => {
  const {h,source,searches,calls} = sourcePicker(t,{delayed:true});
  source.trigger('hover:enter'); h.profile('other'); searches[0].finish();
  assert.ok(searches[0].cancelled);assert.equal(calls.length,0);assert.equal(h.select(),null);
});
test('a later successful playback clears local penalties, while a stuck clock does not', t => {
  const {h,work,video} = sourcePicker(t);
  h.videoEvent('error',{fatal:true});
  h.start({...work});video.fire('playing');video.fire('timeupdate');
  h.tick(10500);video.fire('timeupdate');
  assert.equal(h.window.homelabPlaybackStatus.penalty('one'),1);
  video.advance(2);
  assert.equal(h.window.homelabPlaybackStatus.penalty('one'),0);
});
test('identical free-form translations do not qualify for automatic replacement', t => {
  const {h,calls,searches} = sourcePicker(t,{automatic:true});
  h.window.HomelabSources.canonVoice=()=>({studio:'text:free label'});
  h.videoEvent('error',{fatal:true});h.tick(4000);
  assert.equal(searches.length,0);assert.equal(calls.length,0);
});

const online = (provider, identityVoice) => ({kind: 'online', provider, identityVoice, match: {episode: true}, qualities: [1080]});
test('the in-player list is short: the same voice first, no duplicates, no unnamed streams', t => {
  const {h, source, rows, calls} = sourcePicker(t);
  h.window.HomelabSources.canonVoice = name => ({key: name === 'Без названия' ? '' : name.toLowerCase()});
  rows.length = 0;
  for (let i = 0; i < 13; i++) rows.push(online('vk', 'Без названия'));
  for (let i = 0; i < 20; i++) rows.push(online('many', 'Dub ' + i));
  rows.push(online('two', 'Studio'), online('two', 'Studio'), online('three', 'Studio'));
  source.trigger('hover:enter');
  const items = Array.from(h.select().items);
  assert.deepEqual(items.slice(0, 5).map(item => item.title), ['Та же озвучка', 'two', 'three', 'Все источники и озвучки', 'Другие озвучки']);
  assert.ok(items[0].separator && items[4].separator, 'headings take no focus');
  assert.equal(items.filter(item => item.index !== undefined).length, 12);
  assert.ok(!items.some(item => item.title === 'vk'));
  assert.deepEqual(items.filter(item => item.selected).map(item => item.title), ['two'], 'the remote starts on the first source');
  assert.deepEqual(items.slice(-2).map(item => item.action), ['auto', 'reset']);
  h.choose(items[2]); assert.equal(calls[0][1].selectedRow.provider, 'three');
});
test('without a known voice the full screen leads, and unnamed streams collapse to one per source', t => {
  const {h, source, rows, work} = sourcePicker(t);
  work.homelab_online.voice = ''; rows.length = 0;
  rows.push(online('vk', 'Без названия'), online('vk', 'Без названия'), online('ok', ''));
  source.trigger('hover:enter');
  const items = Array.from(h.select().items);
  assert.deepEqual(items.slice(0, 3).map(item => item.title), ['Все источники и озвучки', 'vk', 'ok']);
  assert.match(items[1].subtitle, /^Озвучка не указана/); assert.ok(items[1].selected);
  assert.ok(!items.some(item => item.separator));
});
test('found sources open from the timeline too, and hide only the search notice', t => {
  const {h, source, searches} = sourcePicker(t, {delayed: true});
  let text = 'Ищем другие источники…'; const hidden = [];
  h.L.Noty.render = () => ({length: 1, find: () => ({text: () => text}), removeClass: name => hidden.push(name)});
  source.trigger('hover:enter'); h.L.Controller.toggle('player_rewind'); searches[0].finish();
  assert.ok(h.select()?.items.length, 'the timeline does not swallow the answer');
  assert.deepEqual(hidden, ['noty--visible']);
  h.L.Select.closeAll(); h.select()?.onBack(); h.L.Controller.toggle('player');
  text = 'Другое'; source.trigger('hover:enter'); searches[1].finish();
  assert.equal(hidden.length, 1);
});
test('an answer that finds another screen in front says so instead of vanishing', t => {
  const {h, source, searches} = sourcePicker(t, {delayed: true});
  source.trigger('hover:enter'); h.L.Controller.toggle('elsewhere'); searches[0].finish();
  assert.equal(h.select(), null); assert.match(h.notices.at(-1), /источники найдены/);
});
test('an error card that appeared over the panel takes the remote when it returns to the player', t => {
  const h = harness(t), follow = [];
  const toggle = h.L.Controller.toggle;
  h.L.Controller.listener = {follow: (name, fn) => follow.push(fn)};
  h.L.Controller.toggle = name => { toggle(name); follow.forEach(fn => fn({name})); };
  realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  h.L.Controller.toggle('player_panel'); h.tick(30000);
  assert.ok(shown(buttons(h).retry)); assert.equal(h.L.Controller.enabled().name, 'player_panel', 'the panel keeps it');
  h.L.Controller.toggle('player'); h.tick(0);
  assert.equal(h.L.Controller.enabled().name, 'homelab_playback_card');
  h.L.Controller.controllers.homelab_playback_card.back(); h.tick(1000);
  assert.notEqual(h.L.Controller.enabled().name, 'homelab_playback_card', 'a dismissed card does not take it again');
});

for (const via of ['card', 'panel']) test('an error card takes the remote back after a menu opened from the ' + via, t => {
  const h = harness(t); let open = null;
  h.L.Select.opened = () => !!open;
  const show = h.L.Select.show; h.L.Select.show = value => { open = value; show.call(h.L.Select, value); };
  realistic(h); h.run('plugins/playback-status.js'); h.start({homelab_torrent_hash: hash});
  h.videoEvent('error', {fatal: true}); h.tick(1000);
  assert.equal(h.L.Controller.enabled().name, 'homelab_playback_card');
  if (via === 'panel') h.L.Controller.toggle('player_panel');
  h.L.Select.show({items: []}); h.tick(10);
  const closed = open; open = null; h.L.Select.listener.send('hide', {active: closed}); h.L.Controller.toggle('player'); h.tick(1000);
  assert.equal(h.L.Controller.enabled().name, 'homelab_playback_card');
});
test('another source opens at the position a track switch returns to, not at the short playlist clock', t => {
  const {h, video, source, calls} = sourcePicker(t);
  h.L.HomelabGstAudio = {...h.L.HomelabGstAudio, restoring: () => 85};
  video.duration = 10.2; video.currentTime = 10; video.fire('timeupdate');
  source.trigger('hover:enter'); h.choose(h.select().items.find(item => item.title === 'two'));
  assert.equal(calls[0][1].position, 85); assert.notEqual(calls[0][1].duration, 10.2);
});

test('a hiccup the player recovers from leaves no technical line, a real failure keeps its text', t => {
  const h = harness(t), classes = new Set(['hide']);
  const line = {classes, addClass: name => classes.add(name)};
  h.L.PlayerInfo = {render: () => ({find: name => { assert.equal(name, '.player-info__error'); return line; }}), line};
  // Lampa's own listener is registered first and shows the text.
  h.L.PlayerVideo.listener.follow('error', () => classes.delete('hide'));
  h.run('plugins/playback-status.js');
  const hidden = () => h.L.PlayerInfo.line.classes.has('hide');
  h.videoEvent('error', {fatal: false, error: 'details [bufferStalledError] fatal [false]'});
  assert.equal(hidden(), true);
  h.videoEvent('error', {error: 'device error without a severity'});
  assert.equal(hidden(), false);
});
