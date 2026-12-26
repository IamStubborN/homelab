// Built by tools/build.cjs from src/common-sources: edit the sources there and rebuild.
(function install(setTimeout, clearTimeout) {
  'use strict';
  // Some clients inject both the saved and the configured plugin before app ready.
  function whenReady(key, install) {
    var listener = window.Lampa && window.Lampa.Listener;
    if (!listener || typeof listener.follow !== 'function') return;
    var waiting = window.homelabWaiting || (window.homelabWaiting = {});
    if (waiting[key] === listener) return;
    waiting[key] = listener;
    listener.follow('app', function (event) {
      if (event.type !== 'ready' || waiting[key] !== listener) return;
      delete waiting[key];
      install();
    });
  }
  if (!window.appready) return whenReady('sources', function () { install(setTimeout, clearTimeout); });
  var L = window.Lampa, sync = window.HomelabSync, $ = window.$;
  var COMPONENT = 'homelab_sources', PLAY = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';
  var CHECK = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>';
  if (window.HomelabSources || !L || !sync || !$) return;
  if (!window.fetch || typeof URL !== 'function' || !('searchParams' in URL.prototype) || typeof Promise !== 'function' || !L.Component || !L.Component.add || !L.Parser || !L.Parser.get || !L.Parser.clear || !L.Scroll || !L.Controller || !L.Controller.collectionFocus) {
    // Very old TV webviews keep a visible button that explains why instead of silently missing.
    window.HomelabSources = {unsupported: true};
    if (L.Listener && L.Noty) L.Listener.follow('full', function (event) {
      if (event.type === 'complite') addButton(event.data.movie, event.object.activity.render(), function () { L.Noty.show('«Все источники» недоступны на этом устройстве: браузер ТВ устарел. Используйте обычные источники'); });
    });
    return;
  }
  // probeCache: per page session, bounded. Measurements last 30 min, local 404/410 responses one minute.
  // paceAt: per-provider pacing, so one slow or strict provider never holds the others back.
  var parserOwner = null, paceAt = {}, probeCache = {keys: [], values: {}}, idsCache = {}, CATALOG_PARALLEL = 5, PACE = 350;
  var boot = window.homelabBootstrap;
  var monitor = boot && boot.monitor && boot.monitor('common-sources', function () { return parserOwner && parserOwner.torrentPending; });
  if (monitor) { setTimeout = monitor.setTimeout; clearTimeout = monitor.clearTimeout; }
  var sourceFetch = monitor ? monitor.fetch : fetch;
  function paced(provider) {
    if (!provider) return 0;
    var delay = Math.max(0, (paceAt[provider] || 0) - Date.now()); paceAt[provider] = Date.now() + delay + PACE; return delay;
  }
  // Tizen/webOS <= 5 lack AbortController; their fetch ignores the signal, and request() rejects on abort itself.
  function Abort() {
    if (window.AbortController) return new window.AbortController();
    var listeners = [], signal = {aborted: false, addEventListener: function (name, fn) { if (name === 'abort') listeners.push(fn); }};
    return {signal: signal, abort: function () { if (signal.aborted) return; signal.aborted = true; listeners.splice(0).forEach(function (fn) { fn(); }); }};
  }
  function always(promise, fn) { return promise.then(function (value) { fn(); return value; }, function (error) { fn(); throw error; }); }
  // ── Voice labels: studios, types, languages; torrent release voices ──
  var BLOCKED = /заблокирован|правообладател|недоступно в (?:вашем|данном) регионе|blocked by|copyright/i;
  var ITEM_TAG = /^(?:web[\s-]?dl|webrip|hdrip|bdrip|blu[\s-]?ray|hdtv|camrip|ts|4k|uhd|hdr|sdr|\d{3,4}[pi])$/i;
  function voiceKey(value) { return String(value || '').toLowerCase().replace(/[\s._-]+/g, ' ').trim(); }
  // Whole-label studio aliases (normalized: lower case, ё→е, punctuation to spaces) and a display name.
  var STUDIOS = {
    kubik: ['Кубик в Кубе', 'кубик в кубе', 'kubik v kube', 'kubikvkube'],
    rhs: ['Red Head Sound', 'red head sound', 'redheadsound', 'rhs'],
    hdrezka: ['HDRezka', 'hdrezka', 'hdrezka studio', 'hd rezka', 'hd rezka studio', 'rezka', 'резка'],
    lostfilm: ['LostFilm', 'lostfilm', 'lost film', 'lostfilm tv'],
    alexfilm: ['AlexFilm', 'alexfilm', 'alex film'], newstudio: ['NewStudio', 'newstudio', 'new studio'],
    ultradox: ['Ultradox', 'ultradox', 'ультрадокс'], leproduction: ['LE-Production', 'le production', 'leproduction'],
    // AniLibria renamed itself AniLiberty in 2025; providers use both names.
    anilibria: ['AniLibria', 'anilibria', 'anilibria tv', 'анилибрия', 'анилибриа', 'aniliberty', 'aniliberty tv', 'анилиберти'],
    jaskier: ['Jaskier', 'jaskier', 'ясkier', 'яскер'], tvshows: ['TVShows', 'tvshows', 'tv shows'],
    pifagor: ['Пифагор', 'пифагор', 'pifagor'], kravec: ['Кравец', 'кравец', 'kravec', 'кравец records'],
    coldfilm: ['ColdFilm', 'coldfilm', 'cold film'], baibako: ['BaibaKo', 'baibako'], amedia: ['Amedia', 'amedia'],
    ideafilm: ['IdeaFilm', 'ideafilm', 'idea film'], novamedia: ['NovaMedia', 'novamedia', 'nova media'],
    kurazh: ['Кураж-Бамбей', 'кураж бамбей', 'kurazh bambey'], viruseproject: ['ViruseProject', 'viruseproject'],
    anidub: ['AniDub', 'anidub', 'anidub online', 'анидаб'], anistar: ['AniStar', 'anistar', 'anistar org', 'анистар'],
    moviedubbing: ['Movie Dubbing', 'movie dubbing'], animevost: ['AnimeVost', 'animevost', 'animevost org', 'анимевост'], dreamcast: ['DreamCast', 'dreamcast'],
    sovetromantica: ['SovetRomantica', 'sovetromantica'], studioband: ['Studio Band', 'studio band', 'studioband', 'студийная банда'],
    flarrow: ['Flarrow Films', 'flarrow films', 'flarrow'], ledoyen: ['LeDoyen', 'ledoyen', 'le doyen'],
    gaevsky: ['Гаевский', 'гаевский', 'gaevsky'], gavrilov: ['Гаврилов', 'гаврилов', 'gavrilov'],
    volodarsky: ['Володарский', 'володарский', 'volodarsky'], sdi: ['SDI Media', 'sdi media', 'sdi'],
    goblin: ['Гоблин', 'гоблин', 'goblin', 'дмитрий goblin пучков', 'дмитрий гоблин пучков', 'дмитрий пучков', 'пучков'],
    netflix: ['Netflix', 'netflix'], pazl: ['Pazl Voice', 'pazl voice', 'pazl'], tvin: ['TVIN', 'tvin']
  };
  function normalized(value) {
    return voiceKey(value).replace(/ё/g, 'е')
      .replace(/(?:^|\s|[\[(])(?:0|6|12|16|18)\+([\])]|(?=\s|$))/g, ' ')
      .replace(/[^a-zа-я0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  // Spellings fold to one Latin skeleton: "ЛостФильм", "Lost Film" and "lostfilm" meet, so do "АлексФильм" and "AlexFilm".
  var TRANSLIT = {а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
    у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya'};
  function fold(text) {
    return String(text).replace(/[а-яё]/g, function (letter) { return TRANSLIT[letter]; }).replace(/x/g, 'ks').replace(/c/g, 'k').replace(/[^a-z0-9]/g, '').replace(/(.)\1+/g, '$1');
  }
  var FOLDED = null;
  function studioOf(text) {
    var exact = Object.keys(STUDIOS).find(function (key) { return STUDIOS[key].indexOf(text, 1) >= 1; });
    if (exact || !text) return exact || '';
    if (!FOLDED) {
      FOLDED = Object.create(null);
      Object.keys(STUDIOS).forEach(function (key) { STUDIOS[key].forEach(function (alias) { var folded = fold(normalized(alias)); if (folded.length >= 4 && !FOLDED[folded]) FOLDED[folded] = key; }); });
    }
    // Only skeletons of four letters and more: short codes (SDI, RHS) match exactly or not at all.
    var folded = fold(text);
    return folded.length >= 4 && FOLDED[folded] || '';
  }
  function voiceTech(value) {
    var text = normalized(value), format = /(?:^| )(hdr10|hdr|sdr|dv|dolby vision)(?: |$)/.exec(text);
    return {height: qualityHeight(text.replace(/4к/g, '4k')), format: format ? format[1].toUpperCase() : '',
      warning: /(?:^| )(?:ts|telesync)(?: |$)/.test(text) ? 'Звук TS' : ''};
  }
  var COUNTRY = /(?:^| )(?:россия|рф|ссср|украина|беларусь|казахстан|сша|великобритания|франция|германия|италия|испания|канада|австралия|япония|китай|индия|турция|южная корея|корея южная|russia|usa|japan)(?= |$)/g;
  var PLACEHOLDER = /^(?:не требуется|перевод не требуется|не нужен|без перевода|нет|не указан[ао]?|озвучка не указана|озвучка источника|без названия|неизвестно|неизвестная|по умолчанию|unknown|default|delete|deleted|null|undefined|none|und|n a)$/;
  function voiceNoise(text) {
    var rest = text.replace(COUNTRY, ' ').replace(/\s+/g, ' ').trim();
    return !rest || PLACEHOLDER.test(rest);
  }
  var SUB_TAG = /^(?:субтитры|суб|сабы|subs?|subtitles?|cc|sdh)$/;
  // Strip whole technical phrases first, preserving studio numbers ("Россия 1", "1001 Cinema").
  function voiceText(text) {
    return text.replace(/(?:^| )(?:audio(?: track| handler)?|sound ?handler|audiohandler|track|аудио(?: ?дорожка)?|дорожка)(?: ?\d+)?(?= |$)/g, ' ')
      .replace(/(?:^| )(?:(?:звук|sound) (?:ts|telesync)|dts(?: hd)?(?: ma)?|(?:e ?)?ac ?3|(?:he ?)?aac(?: lc)?|ddp?|dolby (?:vision|digital|atmos)|[12567] [01](?: ?ch)?|\d+ ?(?:kbps|khz|hz|ch|bit)|\d+x\d+|h 26[45]|web dl|blu ray)(?= |$)/g, ' ')
      .replace(/(?:^| )(?:\d{3,4}[pi]|2160|1440|1080|720|576|480|360|4[kк]|uhd|hdr|sdr|hdr10|dv|bd|web|webrip|webdl|bdrip|bdremux|hdrip|hdtv|bluray|camrip|ts|telesync|remux|av1|hevc|avc|[hx]26[45]|mp3|flac|opus|truehd|stereo|mono)(?= |$)/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  var LANGUAGES = [['RU', /^(?:рус(?:ский|ская|ское)?|ru|rus|russian)$/], ['UK', /^(?:укр(?:аинский|аинская)?|uk|ua|ukr|ukrainian)$/],
    ['EN', /^(?:англ(?:ийский|ийская)?|en|eng|english)$/], ['KZ', /^(?:каз(?:ахский)?|kz|kaz)$/], ['JA', /^(?:японский|ja|jp|jpn|japanese)$/]];
  var TYPES = [['Дубляж', /^(?:дублированный|дублированная|дубляж|дубл|dub|dubbed|лицензия|license)$/], ['Многоголосый', /^(?:многоголосый|многоголосая|mvo)$/],
    ['Двухголосый', /^(?:двухголосый|двухголосая|dvo)$/], ['Любительский', /^(?:любительский|любительская)$/],
    ['Авторский', /^(?:авторский|авторская|одноголосый|одноголосая|avo)$/], ['Оригинал', /^(?:оригинал|оригинальный|оригинальная|original|orig)$/]];
  // Tracker shorthand, only inside release names.
  var CODES = [['Дубляж', /^d$/], ['Многоголосый', /^p\d?$/], ['Любительский', /^l\d?$/], ['Авторский', /^(?:a|vo)$/]];
  // A voice label split into studio, type and language; key groups the same voice across providers and spellings.
  function canonVoice(value) {
    var raw = String(value || '').trim(), text = voiceText(normalized(raw));
    var result = Object.assign(voiceTech(raw), {studio: '', type: '', lang: '', subs: false, subLang: '', key: '', label: 'Озвучка не указана'});
    if (voiceNoise(text) || /^[0-9 ]+$/.test(text)) return result;
    var studio = studioOf(text), words = text.split(' '), rest = [];
    if (!studio) {
      words.forEach(function (word, index) {
        var lang = LANGUAGES.find(function (entry) { return entry[1].test(word); }), type = TYPES.find(function (entry) { return entry[1].test(word); });
        if (SUB_TAG.test(word)) result.subs = true;
        else if (lang && (SUB_TAG.test(words[index + 1]) || SUB_TAG.test(words[index - 1]))) result.subLang = lang[0];
        else if (lang) result.lang = result.lang || lang[0];
        else if (type) result.type = result.type || type[0];
        else if (!/^(?:профессиональный|любительский|озвучка|перевод|голос|закадровый|закадровая|studio|studios|st|студия|tv|records|version|версия)$/.test(word)) rest.push(word);
      });
      // Cyrillic initials go when a name stays and no studio needs them: "Ю. Сербин" is Сербин,
      // "Кубик в Кубе (Дубляж)" keeps its "в"; "Studio A" and "Voice 2" keep theirs.
      var leftover = rest.join(' ');
      if (!studioOf(leftover) && rest.some(function (word) { return word.length > 1; })) leftover = rest.filter(function (word) { return !/^[а-я]$/.test(word); }).join(' ');
      // A language next to a studio stays part of its identity: "HDRezka Studio (Украинский)".
      if (voiceNoise(leftover)) leftover = '';
      result.studio = studioOf(leftover) || (leftover ? 'text:' + leftover : '');
    } else result.studio = studio;
    var suffix = result.subs ? ':subs:' + result.subLang : '';
    var lang = result.lang === 'RU' ? '' : result.lang;
    if (result.studio) {
      // Providers often omit "Дубляж" on the same studio. Keep explicit voice-over variants distinct.
      var known = STUDIOS[result.studio], variant = result.type;
      if (variant === 'Дубляж' || !known && variant !== 'Оригинал') variant = '';
      result.label = known ? [known[0], lang, variant].filter(Boolean).join(' · ') : raw;
      result.key = 'studio:' + result.studio + ':' + lang + (variant ? ':' + variant : '') + suffix;
    } else {
      var LANG_NAMES = {RU: 'Русский', UK: 'Украинский', EN: 'Английский', KZ: 'Казахский', JA: 'Японский'};
      result.label = [result.type, LANG_NAMES[result.lang], result.subs ? 'Субтитры' : ''].filter(Boolean).join(' · ') || result.label;
      // A bare language or filler ("Русский", "Озвучка") says nothing about the voice: such rows stay apart.
      result.key = result.type ? 'type:' + result.type + ':' + lang + suffix : '';
    }
    return result;
  }
  // Display only. Providers put the generic part first ("Профессиональный многоголосый (Русский) NewComers"), and a
  // narrow row cuts the studio off: show "NewComers · Многоголосый". Names, keys and matching keep the original text.
  function studioFirst(text) {
    var rest = String(text || ''), type = '', lang = '', match;
    if (!canonVoice(rest).studio) return rest;
    while ((match = /^[^a-zа-яё0-9]*([а-яё]+)(?![a-zа-яё0-9])/i.exec(rest))) {
      var word = match[1].toLowerCase(), kind = TYPES.find(function (entry) { return entry[0] !== 'Оригинал' && entry[1].test(word); });
      var spoken = LANGUAGES.find(function (entry) { return entry[1].test(word); });
      if (kind) type = type || (word === 'лицензия' ? 'Дубляж (лицензия)' : kind[0]);
      else if (spoken) lang = lang || spoken[0];
      else if (!/^(?:проф|профессиональн(?:ый|ая)|закадров(?:ый|ая)|озвучка|перевод)$/.test(word)) break;
      rest = rest.slice(match[0].length);
    }
    // An opening bracket may go with the type: "Многоголосый (NewComers)".
    rest = rest.replace(/^[^a-zа-яё0-9]+/i, '').replace(/^([^(\[)\]]*)[)\]]/, '$1').trim();
    if (!type || !rest) return String(text);
    return [rest, type, lang === 'RU' ? '' : lang].filter(Boolean).join(' · ');
  }
  function voiceLabel(raw) {
    var canon = canonVoice(raw);
    return canon.key ? studioFirst(canon.label) : String(raw || '');
  }
  // A qualifier on a named studio belongs to that voice alone. Keep it attached when
  // splitting tracker fields, and omit it when checking for release-wide subtitles.
  function releaseFields(title, omitQualifiers) {
    return String(title || '').replace(/([^|,+\/\[\]()]{1,40})[\[(]([^\[\]()]{1,40})[\])]/g, function (all, name, tag) {
      if (!STUDIOS[canonVoice(name).studio]) return all;
      var voice = canonVoice(tag);
      if (voice.studio || !voice.subs && !voice.type && !voice.warning) return all;
      return omitQualifiers ? name : name + '(' + tag + ')';
    });
  }
  // Release names on Russian trackers list their voices after the title: "| D, P, A |", "Дубляж, LeDoyen", "Лицензия".
  function releaseVoices(title) {
    var found = [], parts = releaseFields(title, false).split(/[|\[\]]/).slice(1);
    parts.forEach(function (part) {
      part.split(/[,+\/]|\s+и\s+/).forEach(function (token) {
        var value = token.trim(); if (!value || value.length > 40) return;
        var word = normalized(value), studio = studioOf(word), type = TYPES.concat(CODES).find(function (entry) { return entry[1].test(word); });
        if (studio) found.push(STUDIOS[studio][0]);
        else if (type) found.push(type[0] === 'Дубляж' && /лиценз|license/.test(word) ? 'Дубляж (лицензия)' : type[0]);
        else if (STUDIOS[canonVoice(value).studio]) found.push(value);
      });
    });
    return found.filter(function (voice, index) { return found.indexOf(voice) === index; });
  }
  function voiceMatch(a, b) {
    var first = voiceKey(a), second = voiceKey(b);
    if (!first || !second || /^(неизвестно|оригинал|по умолчанию|дублированный|озвучка источника)$/.test(first)) return 0;
    var canon = canonVoice(first);
    if (!canon.key) return 0;
    if (first === second) return 2;
    var other = canonVoice(second);
    if (!STUDIOS[canon.studio] || other.studio !== canon.studio) return 0;
    if (canon.key === other.key) return 1;
    // Recovery may use an unqualified alias for a voice-over, never a conflicting explicit type.
    return !canon.subs && !other.subs && canon.lang === other.lang && (!canon.type || !other.type) &&
      canon.type !== 'Оригинал' && other.type !== 'Оригинал' ? 1 : 0;
  }
  function preferences(update) {
    var scope = L.Utils && typeof L.Utils.hash === 'function' ? sync.scope() : '', key = 'homelab_sources_preferences_' + (scope ? L.Utils.hash(scope) : '');
    var fallback = scope ? L.Storage.get(key, {}) : {};
    var stored = sync.preferences ? sync.preferences.get('sources', fallback) : fallback, value = {quality: 0, subs: false};
    if (stored && [0, 2160, 1080, 720].indexOf(stored.quality) >= 0) value.quality = stored.quality;
    if (stored && typeof stored.subs === 'boolean') value.subs = stored.subs;
    if (update) {
      if ([0, 2160, 1080, 720].indexOf(update.quality) >= 0) value.quality = update.quality;
      if (typeof update.subs === 'boolean') value.subs = update.subs;
      if (sync.preferences) sync.preferences.set('sources', value);
      else if (scope) L.Storage.set(key, value);
    }
    return value;
  }
  // Subtitle languages a source names: "RU · EN", "" when it names none it knows.
  var SUBTITLE_LANGUAGES = [['RU', /рус|russian|^ru$|^rus$/i], ['EN', /англ|english|^en$|^eng$/i], ['UK', /укр|ukrain|^uk$|^ukr$/i], ['JA', /япон|japan|^ja$|^jpn$/i]];
  function subtitleLanguages(names) {
    var found = [];
    names.forEach(function (name) {
      var text = String(name || '').trim(), words = text.split(/[^a-zа-яё]+/i);
      SUBTITLE_LANGUAGES.forEach(function (entry) {
        if ((entry[1].test(text) || words.some(function (word) { return entry[1].test(word); })) && found.indexOf(entry[0]) < 0) found.push(entry[0]);
      });
    });
    return found.join(' · ');
  }
  // Whether a release or online file carries subtitles: {langs} or null.
  function releaseSubtitles(release, streams) {
    var subs = streams.filter(function (s) { return s.codec_type === 'subtitle'; });
    if (subs.length) return {langs: subtitleLanguages(subs.map(function (s) { var tags = s.tags || {}; return tags.language || tags.title || ''; }))};
    return /(?:^|[^a-zа-яё])(?:subs?|cc|sdh|субтитры|sub\s*rus|rus\s*sub)(?=$|[^a-zа-яё])/i.test(releaseFields(release.Title, true)) ? {langs: ''} : null;
  }
  function onlineSubtitles(file) {
    var list = Array.isArray(file.subtitles) ? file.subtitles.filter(function (sub) { return sub && sub.url; }) : [];
    return list.length ? {langs: subtitleLanguages(list.map(function (sub) { return sub.label || sub.language || ''; }))} : null;
  }
  function usefulVoices(values) {
    var voices = [];
    if (Array.isArray(values)) values.forEach(function (value) {
      if (typeof value === 'string' && canonVoice(value).key && voices.indexOf(value.trim()) < 0) voices.push(value.trim());
    });
    return voices;
  }
  // The release card and the playing track must derive the same key. Russian is the default.
  function audioVoice(title, language) {
    if (typeof title !== 'string') return '';
    var voice = canonVoice(title), code = normalized(language);
    if (!voice.key) return '';
    if (!code || code === 'und') return title.trim();
    var lang = LANGUAGES.find(function (entry) { return entry[1].test(code); });
    if (!lang || voice.lang && lang[0] !== voice.lang) return '';
    return !voice.lang && lang[0] !== 'RU' ? title.trim() + ' (' + lang[0] + ')' : title.trim();
  }
  function describeRelease(release) {
    var info = release.info || {}, streams = Array.isArray(release.ffprobe) ? release.ffprobe : release.ffprobe && release.ffprobe.streams;
    var voices = [], voiceSource = 'audio', counts = {}, langs = [];
    streams = Array.isArray(streams) ? streams.filter(Boolean) : [];
    streams.forEach(function (stream) {
      if (stream.codec_type !== 'audio') return;
      var tags = stream.tags || {}, voice = audioVoice(tags.title, tags.language) || audioVoice(tags.handler_name, tags.language);
      if (voice && voices.indexOf(voice) < 0) voices.push(voice);
      var code = String(tags.language || '').toLowerCase(), lang = LANGUAGES.find(function (entry) { return entry[1].test(code); });
      var name = lang ? lang[0] : /^[a-z]{2,3}$/.test(code) && code !== 'und' ? code.toUpperCase() : '';
      if (name) { if (!counts[name]) langs.push(name); counts[name] = (counts[name] || 0) + 1; }
    });
    if (!voices.length) { voices = usefulVoices(info.voices); voiceSource = 'info'; }
    if (!voices.length) { voices = releaseVoices(release.Title); voiceSource = voices.length ? 'title' : ''; }
    // Audio track languages: "RU×3 · EN".
    var languages = langs.map(function (name) { return counts[name] > 1 ? name + '×' + counts[name] : name; }).join(' · ');
    var video = streams.find(function (s) { return s.codec_type === 'video'; }), codec = video && video.codec_name || (String(release.Title || '').match(/\b(?:HEVC|AVC|AV1|H[. ]?26[45]|x26[45]|VP9)\b/i) || [''])[0];
    codec = /hevc|265/i.test(codec) ? 'HEVC' : /avc|264/i.test(codec) ? 'AVC' : String(codec).toUpperCase();
    return {title: voices.length ? voices.slice(0, 2).join(' / ') + (voices.length > 2 ? ' +' + (voices.length - 2) : '') : languages ? 'Дорожки: ' + languages : 'Озвучка не указана', codec: codec, voices: voices, voiceSource: voiceSource, languages: languages,
      subtitles: releaseSubtitles(release, streams)};
  }
  // Local choice per device. The sidecar cache is shared, but enabling background
  // connections here should not enable them on another device.
  function autoVoices(enabled) {
    var key = 'homelab_sources_auto_voices';
    if (typeof enabled === 'boolean') L.Storage.set(key, enabled ? 'on' : 'off');
    return L.Storage.get(key, 'on') !== 'off';
  }
  var releaseVoiceCache = {};
  function cachedVoices(key) {
    var value = releaseVoiceCache[key];
    if (value && Date.now() - value.at < SEARCH_TTL) return value;
    delete releaseVoiceCache[key];
  }
  function magnetKey(link) {
    if (!/^magnet:\?/i.test(link)) return '';
    var match = /[?&]xt=urn:btih:([0-9a-f]{40}|[a-z2-7]{32})(?:&|$)/i.exec(link);
    if (!match) return '';
    if (match[1].length === 40) return match[1].toLowerCase();
    // Lampa exposes playback hashes in hex even for Base32 magnets.
    var digits = 'abcdefghijklmnopqrstuvwxyz234567', bits = 0, count = 0, hash = '';
    match[1].toLowerCase().split('').forEach(function (ch) {
      bits = (bits << 5) | digits.indexOf(ch);
      count += 5;
      while (count >= 4) { count -= 4; hash += ((bits >> count) & 15).toString(16); }
    });
    return hash;
  }
  function voiceLink(release) {
    return magnetKey(release.MagnetUri) ? release.MagnetUri : release.Link;
  }
  function canReadVoices(row) {
    return seeded(row) && !!magnetKey(voiceLink(row.release)) && row.voiceProbe !== 'pending' && row.voiceProbe !== 'done';
  }
  function applyReleaseVoices(row, value) {
    // The parser can return the very same object for two episodes. Do not mutate it.
    var release = row.release, names = usefulVoices(value.voices);
    var streams = Array.isArray(release.ffprobe) ? release.ffprobe : release.ffprobe && release.ffprobe.streams;
    var tags = value.tracks.map(function (track) { return {codec_type: 'audio', tags: track}; });
    var described = row.described = describeRelease(Object.assign({}, release, {
      info: {voices: names.length ? names : row.described.voices},
      ffprobe: (Array.isArray(streams) ? streams : []).filter(function (s) {
        return s && (s.codec_type !== 'audio' || (!tags.length && !names.length));
      }).concat(tags)
    }));
    if (names.length && !tags.length) described.voiceSource = 'audio';
    row.voice = described.title; row.voiceProbe = 'done';
    row.canon = described.voices.length ? canonVoice(described.voices[0]) : {key: '', label: described.title, subs: false};
  }
  // ── Row order and parsing provider pages ──
  // Torrents: enough seeds to stream is a threshold; above it the picture quality decides, then the seeds.
  var MIN_SEEDS = 3;
  function seeded(row) { return row.release && (Number(row.release.Seeders) || 0) >= MIN_SEEDS ? 1 : 0; }
  // An unchecked claim of a provider known to inflate its quality ranks as unknown until a probe checks it.
  function rankQuality(row) { return row.doubtful && !row.measured ? 0 : row.qualities[0] || 0; }
  function soundPenalty(row) { return row.soundWarning || row.canon && row.canon.warning ? 1 : 0; }
  function localPenalty(row) {
    var status = window.homelabPlaybackStatus;
    return row.kind === 'online' && status && status.penalty ? status.penalty(row.provider) : 0;
  }
  function reliability(row) { return row.rating && !row.rating.neutral ? row.rating.score || 0 : 0; }
  // tie (optional) breaks equal-quality rows before the name order; groups use it for their source count.
  function compareRows(a, b, tie) {
    var match = (a.unavailable ? 1 : 0) - (b.unavailable ? 1 : 0); if (match) return match;
    function group(row) { return row.native ? 2 : row.kind === 'online' ? 0 : 1; }
    match = group(a) - group(b); if (match) return match;
    if (a.release && b.release) { match = seeded(b) - seeded(a); if (match) return match; }
    match = localPenalty(a) - localPenalty(b); if (match) return match;
    match = rankQuality(b) - rankQuality(a); if (match) return match;
    match = soundPenalty(a) - soundPenalty(b); if (match) return match;
    match = reliability(b) - reliability(a); if (match) return match;
    if (a.release && b.release) { match = (Number(b.release.Seeders) || 0) - (Number(a.release.Seeders) || 0); if (match) return match; }
    match = tie ? tie(a, b) : 0;
    return match || String(a.providerName).localeCompare(String(b.providerName)) || a.key.localeCompare(b.key);
  }
  // Quality labels and picture sizes, the same in every plugin.
  // "4K", "UHD", "1080p", "720i", "WEB-DL 2160p" → 2160, 1080, 720, 2160; anything else → 0.
  function qualityHeight(label) {
    var text = String(label || '');
    if (/\b(4k|uhd)\b/i.test(text)) return 2160;
    // «1080 серия» is an episode number, not a picture size.
    var match = /(?:^|\D)(2160|1440|1080|720|576|480|360)(?!(?:-?[яй])?\s*(?:серия|эпизод|выпуск|episode)(?!\s*\d{1,2}(?:\D|$)))(?:p|i|\D|$)/i.exec(text);
    return match ? +match[1] : 0;
  }
  // A decoded or announced picture size → its quality. Width first: cinema crops (1920x800) still count as 1080p.
  function pictureHeight(width, height) {
    var steps = [[3800, 2160], [2500, 1440], [1800, 1080], [1200, 720], [1000, 576], [800, 480]];
    for (var i = 0; i < steps.length; i++) if (width >= steps[i][0] || height >= steps[i][1] * 0.9) return steps[i][1];
    return width || height ? 360 : 0;
  }
  // 2160 → "4K", 1080 → "1080p", 0 → "".
  function qualityLabel(value) { return value === 2160 ? '4K' : value ? value + 'p' : ''; }
  // A TV page can name a studio on its button and repeat the same translation
  // (e.g. "Дубляж") across studios, or carry several translations under one button.
  function episodeFactVoice(voice, translate) {
    voice = String(voice || '').trim();
    translate = String(translate || '').trim();
    if (!translate || translate === voice) return voice;
    return (voice ? voice + ' · ' + translate : translate).slice(0, 200);
  }
  // Heights a provider page names for a file, best first: its quality map, a tag in its text, else maxquality.
  // Lampa's online screen moves the map to "qualitys" and leaves the first label in "quality".
  function listedQualities(file) {
    var map = [file.quality, file.qualitys].filter(function (value) { return value && typeof value === 'object'; })[0] || {};
    var found = Object.keys(map).map(qualityHeight).filter(Boolean);
    var named = qualityHeight(file.text || file.Title || file.title) || qualityHeight(file.info && file.info.quality);
    if (named) found.push(named);
    if (!found.length) {
      named = qualityHeight(file.maxquality) || qualityHeight(typeof file.quality === 'string' && file.quality) ||
        qualityHeight(file.translate) || qualityHeight(file.voice_name);
      if (named) found.push(named);
    }
    return found.filter(function (q, i) { return found.indexOf(q) === i; }).sort(function (a, b) { return b - a; });
  }
  function heights(list) {
    return list.filter(function (q, i) { return q && list.indexOf(q) === i; }).sort(function (a, b) { return b - a; });
  }
  // The source gave its whole quality map, not just a maximum.
  function hasHeights(file) {
    return [file.quality, file.qualitys].some(function (map) { return !!map && typeof map === 'object' && Object.keys(map).some(qualityHeight); });
  }
  function hlsQualities(text) {
    var list = [];
    String(text).replace(/RESOLUTION=(\d+)x(\d+)/gi, function (all, width, height) { list.push(pictureHeight(+width, +height)); return all; });
    return heights(list);
  }
  // Measuring the top stream caps inflated claims, but says nothing against lower options.
  function withLowerQualities(list, previous) {
    return heights(list.concat((previous || []).filter(function (q) { return q < list[0]; })));
  }
  function measuredQualities(row, list, source) {
    row.qualities = withLowerQualities(list, row.available || row.qualities);
    row.available = row.qualities.slice();
    row.measured = true; row.verified = source; row.doubtful = false;
  }
  function covers(release, selection) {
    var seasons = release.info && release.info.seasons;
    if (Array.isArray(seasons) && seasons.length && seasons.every(function (n) { return (typeof n === 'number' || typeof n === 'string' && n.trim() !== '') && Number.isInteger(+n) && +n >= 0; }) && seasons.map(Number).indexOf(selection.season) < 0) return false;
    var title = release.Title || '', match = /(?:^|[\s.\[(_-])S(\d{1,2})(?:\s*[-–]\s*S?(\d{1,2}))?(?:E(\d{1,3})(?:\s*[-–]\s*E?(\d{1,3}))?)?/i.exec(title);
    if (match) return selection.season >= +match[1] && selection.season <= +(match[2] || match[1]) && (!match[3] || selection.episode >= +match[3] && selection.episode <= +(match[4] || match[3]));
    match = /сезон[ыа]?\s*:?\s*(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?/i.exec(title);
    if (!match) match = /(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*сезон/i.exec(title);
    return !match || selection.season >= +match[1] && selection.season <= +(match[2] || match[1]);
  }
  function nodes(text, selector) {
    // A detached template keeps provider HTML inert: never append it to the UI.
    var template = document.createElement('template'); template.innerHTML = text;
    return Array.prototype.map.call(template.content.querySelectorAll(selector), function (node) {
      try {
        var data = JSON.parse(node.getAttribute('data-json'));
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
        data.text = node.textContent.trim() || (typeof data.text === 'string' ? data.text.trim() : ''); data.active = node.classList.contains('active');
        if (node.getAttribute('s')) data.season = +node.getAttribute('s');
        if (node.getAttribute('e')) data.episode = +node.getAttribute('e');
        return data;
      } catch (_) { return null; }
    }).filter(Boolean);
  }
  function movieCard(value) {
    var movie = Object.assign({}, value);
    // The native Jackett parser maps genres even for partial catalogue cards.
    if (!Array.isArray(movie.genres)) movie.genres = [];
    if (movie.name) movie.title = movie.name;
    return movie;
  }
  // Only the empty catalog reply is a miss. Preserve messages, access prompts and RCH.
  function rezkaMiss(json) {
    return json && !json.rch && json.accsdb === true && json.msg === '';
  }
  function rezkaEnglishTitle(movie) {
    var tmdb = L.Api && L.Api.sources && L.Api.sources.tmdb;
    var tv = !!movie.name, id = movie.tmdb_id || ((!movie.source || movie.source === 'tmdb') && movie.id);
    var original = movie.original_title || movie.original_name;
    var year = String(movie.release_date || movie.first_air_date || '').slice(0, 4);
    if (!tmdb || typeof tmdb.get !== 'function' || !/^[1-9]\d*$/.test(id) || !/^\d{4}$/.test(year) ||
        !original || !movie.original_language || /^(en|ru)(-|$)/i.test(movie.original_language)) return Promise.resolve();
    return new Promise(function (resolve) {
      var timer = setTimeout(finish, 3500);
      function finish(data) {
        clearTimeout(timer);
        var title = data && (tv ? data.name : data.title);
        var date = data && (tv ? data.first_air_date : data.release_date);
        if (!data || +data.id !== +id || String(date).slice(0, 4) !== year ||
            (tv ? data.original_name : data.original_title) !== original ||
            typeof title !== 'string' || !/[a-z]/i.test(title) || title.length > 250 ||
            title.trim() === original) return resolve();
        resolve(title.trim());
      }
      try { tmdb.get((tv ? 'tv/' : 'movie/') + id, {langs: 'en-US'}, finish, function () { finish(); }); }
      catch (_) { finish(); }
    });
  }
  // ── Search: the catalog walk across providers (one closure, continued in 05 and 06) ──
  var UNNAMED = 'Без названия', NO_TORRENTS = 'Торрент-поиск недоступен', SEARCH_FRESH = 120000, SEARCH_TTL = 600000, RETRY = 60000, runningSearches = {}, searchCache = {keys: [], values: {}};
  // One search per profile, title, episode and torrent lane: the cache and a prefetched search share it.
  function searchKey(movie, selection, torrents) { return [sync.scope(), movie.name ? 'tv' : 'movie', movie.id, selection.season, selection.episode, torrents === false ? 0 : 1].join('|'); }
  function cachedSearch(key) {
    var entry = searchCache.values[key];
    return entry && Date.now() - entry.at < SEARCH_TTL ? entry : null;
  }
  // Each screen owns a subscription. Closing one cannot cancel another screen's identical search.
  function Search(movie, selection, changed, options) {
    options = options || {};
    var self = this, scope = sync.scope(), key, run, closed = false;
    var initial = {rows: [], errors: [], onlinePending: false, torrentPending: false, interrupted: false, providers: {total: 0, done: 0}};
    function update() { if (!closed) changed(self); }
    ['rows', 'errors', 'providers', 'cachedAt', 'onlinePending', 'torrentPending', 'interrupted'].forEach(function (name) {
      Object.defineProperty(self, name, {get: function () { return (run || initial)[name]; }});
    });
    this.follow = function (fn) { changed = fn; };
    this.alive = function () { return !closed && run && run.alive(); };
    this.found = function () { return run && run.rows.length ? run.found() : null; };
    this.checking = function () { return self.alive() ? run.checking() : 0; };
    this.probe = function (rows, lazy) { if (self.alive()) run.probe(rows, lazy); };
    this.voices = function (row) { return !closed && run.voices(row); };
    this.autoVoices = function (enabled, rows) { if (!closed && run) run.autoVoices(update, enabled, rows); };
    this.voiceProgress = function () { return run ? run.voiceProgress() : {done: 0, total: 0}; };
    this.resumeVoices = function () {
      if (!closed || !run) return;
      closed = false; run.listeners.push(update); run.resumeVoices();
    };
    this.activate = function () { if (self.alive()) { run.activate(); run.watch(); } };
    this.start = function () {
      if (run || closed) return;
      if (!scope || scope !== sync.scope() || !sync.url('/lite/events')) {
        closed = true;
        initial.errors.push('Профиль ещё не загружен. Повторите поиск позже');
        changed(self); return;
      }
      key = self.key = searchKey(movie, selection, options.torrents);
      run = runningSearches[key];
      if (run) {
        run.listeners.push(update);
        if (!options.warm) self.activate();
        update(); return;
      }
      run = runningSearches[key] = new SearchRun(movie, selection, function (session) {
        if (session.complete()) {
          session.unwatch();
          if (runningSearches[key] === session) delete runningSearches[key];
        }
        session.listeners.slice().forEach(function (fn) { fn(); });
      }, options);
      run.listeners = [update];
      run.start();
      // Individual fetches have timeouts, but a stalled callback can strand the whole run.
      // Bound the shared search (not each subscriber), leaving completed results on screen.
      run.watch();
    };
    this.cancel = function () {
      if (closed) return;
      closed = true; if (!run) return;
      run.listeners.splice(run.listeners.indexOf(update), 1);
      run.autoVoices(update, false);
      if (run.listeners.length) return;
      if (runningSearches[key] === run) delete runningSearches[key];
      run.cancel();
    };
  }
  function SearchRun(movie, selection, changed, options) {
    // The episode selector is mutable, including during cancellation of its previous search.
    selection = Object.assign({}, selection);
    movie = movieCard(movie); options = options || {};
    function titleLike(text) {
      var value = normalized(text);
      if (!value || ITEM_TAG.test(String(text).trim()) || /(?:^|\s)(?:19|20)\d\d(?:\s|$)/.test(value) || /(?:^|\s)(?:4k|4к|uhd|hdr|2160p?|1080p?|720p?|web ?dl|webrip|bdrip|hdrip)(?:\s|$)/.test(value)) return true;
      return [movie.title, movie.original_title, movie.name, movie.original_name].some(function (name) {
        var known = normalized(name); return known.length >= 3 && (value === known || value.indexOf(known + ' ') === 0);
      });
    }
    // Uploads (VK Видео and the like) label a file with the film's own name: "🎬Интерстеллар (2014) - 4K UHD".
    function namesFilm(text) {
      var value = ' ' + normalized(text) + ' ';
      return [movie.title, movie.original_title].some(function (name) { var known = normalized(name); return known.length >= 4 && value.indexOf(' ' + known + ' ') >= 0; });
    }
    // Two lanes: first pages of every provider go before alternate-voice pages, so all providers show up early.
    var self = this, scope = sync.scope(), alive = true, queue = [], voiceQueue = [], requests = [], timers = [], running = 0, discovered = {}, seenRows = {}, visited = {}, voicesSeen = {};
    var sourceCount = {}, deadline = Date.now() + 60000, pollUntil = 0, parserTimer, parserPending = false, started = false;
    var pendingBy = {}, runningBy = {}, finishedAt = null;
    this.rows = []; this.onlinePending = true; this.torrentPending = false; this.errors = []; this.interrupted = false; this.providers = {total: 0, done: 0};
    this.checking = function () { return alive ? probeQueue.length + probing : 0; };
    function live() { return alive && sync.scope() === scope; }
    var cacheKey = searchKey(movie, selection, options.torrents);
    var preparing = !!options.warm, preparedPages = 0, pendingPoll, staging = null, previousUrls, stale = null, failedProviders = {}, retrySoon = false;
    this.alive = live;
    this.complete = function () { return !preparing && !self.onlinePending && !self.torrentPending; };
    // Persist only in this page's memory. The resolver URLs never enter preferences or history.
    function remember() {
      if (!started || !self.complete() || self.interrupted || !alive) return;
      if (staging) {
        if (!self.errors.length) { self.rows = staging; self.cachedAt = null; }
        else probeUrls = previousUrls;
        previousUrls = null;
        staging = null;
      }
      if (stale) {
        // Rows nobody confirmed go only where their search, and their own provider, answered.
        var torrentsFailed = self.errors.indexOf(NO_TORRENTS) >= 0, onlineFailed = self.errors.length > (torrentsFailed ? 1 : 0), old = stale;
        self.rows = self.rows.filter(function (row) { return old.indexOf(row) < 0 || (row.kind === 'torrent' ? torrentsFailed : onlineFailed || failedProviders[row.provider]); });
        stale = null;
      }
      if (self.cachedAt != null || self.errors.length || finishedAt != null) return;
      if (searchCache.keys.indexOf(cacheKey) < 0) { searchCache.keys.push(cacheKey); if (searchCache.keys.length > 20) delete searchCache.values[searchCache.keys.shift()]; }
      finishedAt = Date.now();
      searchCache.values[cacheKey] = {at: finishedAt, rows: self.rows.slice(), urls: probeUrls, retrySoon: retrySoon};
    }
    var watchdog;
    this.unwatch = function () { clearTimeout(watchdog); watchdog = null; };
    this.watch = function () {
      // Warm searches may wait indefinitely for the viewer to open the picker.
      if (preparing || watchdog != null || !live() || self.complete()) return;
      watchdog = setTimeout(function () {
        if (!alive || self.complete()) return;
        var current = live();
        self.cancel();
        if (runningSearches[cacheKey] === self) delete runningSearches[cacheKey];
        if (!current) return;
        if (window.HomelabPlayerCare) window.HomelabPlayerCare.timeout();
        changed(self);
      }, 90000);
      timers.push(watchdog);
    };
    function notify() { if (live()) { remember(); changed(self); } }
    function later(fn, delay) { var timer = setTimeout(function () { if (live()) fn(); }, delay); timers.push(timer); }
    // Household quality log (HomelabSync): heights a probe or a playback really showed, per provider voice.
    var facts = null, Q = window.HomelabQuality && typeof window.HomelabQuality.load === 'function' ? window.HomelabQuality : null;
    function factSeason() { return movie.name ? selection.season : 0; }
    function known(row) {
      if (!facts || row.native || row.kind !== 'online') return;
      if (Q.rating) row.rating = Q.rating(facts, row.provider);
      var fact = Q.fact(facts, row.provider, factSeason(), row.factVoice || '', row.claimed || 0);
      if (fact && Array.isArray(fact.available)) row.available = heights(row.available.concat(fact.available));
      if (row.measured) {
        row.available = withLowerQualities(row.qualities, row.available);
        return;
      }
      if (fact && fact.height) measuredQualities(row, [fact.height], fact.source);
      else row.doubtful = !!row.claimed && Q.doubtful(facts, row.provider);
    }
    function loadFacts() {
      if (!Q) return;
      Q.load(movie).then(function (data) {
        if (!live() || !data) return;
        facts = data; self.rows.forEach(known);
        if (staging) staging.forEach(known);
        notify();
      }).catch(function () {});
    }
    this.found = function () { return {rows: self.rows.slice(), urls: probeUrls}; };
    // A manual refresh starts from the rows on screen: a new answer replaces its old row in place.
    function renew(row) {
      var index = stale ? self.rows.findIndex(function (entry) { return entry.key === row.key; }) : -1;
      if (index >= 0) self.rows[index] = row;
      return index >= 0;
    }
    function add(row) { if (!live() || seenRows[row.key]) return; seenRows[row.key] = true; known(row); if (!renew(row)) (staging || self.rows).push(row); if (!staging) notify(); return true; }
    function server(path) {
      var address = sync.url(path); if (!address) throw new Error('identity'); return new URL(address);
    }
    function address(raw, metadata) {
      var auth = server('/lite/events'), url = new URL(raw, auth.origin);
      // Identity/header material belongs only to this Lampac instance.
      if (url.origin !== auth.origin || !/^\/(?:lite\/|lifeevents$|externalids$)/.test(url.pathname)) throw new Error('origin');
      ['uid', 'token', 'account_email', 'profile_id'].forEach(function (key) { if (auth.searchParams.has(key)) url.searchParams.set(key, auth.searchParams.get(key)); });
      var uid = L.Storage.get('lampac_unic_id', ''), nws = L.Storage.get('lampac_nws_id', '');
      if (uid && !url.searchParams.has('uid')) url.searchParams.set('uid', uid);
      if (nws) url.searchParams.set('nws_id', nws);
      if (metadata) {
        var params = {id: movie.id, title: movie.title || movie.name || '', original_title: movie.original_title || movie.original_name || '', serial: movie.name ? 1 : 0,
          original_language: movie.original_language || '', year: String(movie.release_date || movie.first_air_date || '').slice(0, 4), source: movie.source || 'tmdb', clarification: 0, similar: false};
        ['imdb_id', 'kinopoisk_id', 'tmdb_id'].forEach(function (key) { if (movie[key]) params[key] = movie[key]; });
        if (movie.keywords && movie.keywords.results && movie.keywords.results.some(function (k) { return k.name === 'anime'; })) params.anime = 1;
        Object.keys(params).forEach(function (key) { url.searchParams.set(key, params[key]); });
      }
      return url.href;
    }
    // Keep cancellation in the race until the body is read. Some TV fetch
    // implementations ignore the signal once they have returned the headers.
    function fetchPage(url, headers, own, delay, timeout, read) {
      var abort = Abort(), timer = setTimeout(function () { abort.abort(); }, timeout);
      requests.push(abort);
      var fetching = new Promise(function (resolve, reject) {
        var wait;
        function start() {
          if (!live() || abort.signal.aborted) return reject(new Error('cancelled'));
          sourceFetch(url, {signal: abort.signal, credentials: own ? 'same-origin' : 'omit', cache: 'no-store', headers: headers}).then(function (response) {
            if (!live() || abort.signal.aborted) throw new Error('cancelled');
            return read(response, abort.signal);
          }).then(resolve, reject);
        }
        abort.signal.addEventListener('abort', function () { clearTimeout(wait); reject(new Error('cancelled')); }, {once: true});
        if (delay) wait = setTimeout(start, delay);
        else start();
      });
      return always(fetching, function () {
        clearTimeout(timer); requests = requests.filter(function (entry) { return entry !== abort; });
        // A probe may have stopped at headers or at its byte limit.
        abort.abort();
      });
    }
    function request(raw, metadata, timeout, provider) {
      if (!live()) return Promise.reject(new Error('cancelled'));
      var url;
      try { url = address(raw, metadata); } catch (error) { return Promise.reject(error); }
      var headers = {}, kit = L.Storage.get('kit_aesgcmkey', ''); if (kit) headers['X-Kit-AesGcm'] = kit;
      return fetchPage(url, headers, true, paced(provider), timeout || 8000, function (response) {
        if (!response.ok) throw new Error('request');
        return response.text();
      });
    }
    function fallback(source, label) {
      if (!label) retrySoon = true;
      add({key: 'source:' + source.key, kind: 'online', provider: source.key, providerName: source.name, voice: label || 'Выбрать в источнике', native: true, qualities: []});
    }
    // ── Search: checking the real quality of rows ──
    // Rows without quality ask their source once, after the catalog is done: the call JSON or the HLS master
    // (RESOLUTION) gives the real height. The UI asks only for each voice card's leader (at most 12 per search) and,
    // lazily, for the alternatives of a card whose source list is opened (24 in total). Only an own-Lampac 404/410 or an
    // explicit "not found" error means the source hands out no video; auth/quota answers (401/403, accsdb, other
    // errors), rch/ws handshakes, timeouts and foreign CDN refusals change nothing. Media is never read.
    var probeQueue = [], probing = 0, probes = 0, leaders = 0, probeUrls = {}, probed = {}, PROBE_TTL = 30 * 60000;
    function probeApply(row, value) {
      if (value.unavailable) row.unavailable = true;
      else { measuredQualities(row, value.qualities, 'probe'); row.listed = true; }
    }
    function probeCached(key) {
      var entry = probeCache.values[key];
      if (entry && Date.now() - entry.at < (entry.value.unavailable ? RETRY : PROBE_TTL)) return entry.value;
    }
    // A direct play item may open a lower rendition by default. Only the URL
    // associated with the maximum can verify the provider's claim.
    function topStream(file, claimed) {
      var map = file.quality && typeof file.quality === 'object' ? file.quality : file.qualitys;
      var labels = map && typeof map === 'object' ? Object.keys(map) : [];
      if (!labels.length) return file.url;
      var top = labels.reduce(function (a, b) { return qualityHeight(b) > qualityHeight(a) ? b : a; });
      if (qualityHeight(top) && qualityHeight(top) >= claimed) return map[top];
    }
    // Catalog rows only remember where they could be probed; a cached answer applies at once without a request.
    function probeable(row, raw) {
      // These providers start browser sessions on /video. Reserve them for actual playback.
      if (row.provider === 'phantom' || row.provider === 'spectre') return;
      // Without a native AbortController a hung or media response could not be stopped: skip probing entirely.
      // A claimed quality is checked too: sources name heights their stream does not have.
      if (row.native || typeof raw !== 'string' || !raw || !window.AbortController) return;
      var key = scope + '\n' + row.provider + '\n' + raw, cached = probeCached(key);
      probeUrls[row.key] = {url: raw, key: key};
      // An earlier household fact supplies the maximum only. Keep the resolver's lower options.
      if (row.measured) {
        if (cached && cached.qualities) {
          row.qualities = withLowerQualities(row.qualities, cached.qualities);
          row.available = withLowerQualities(row.qualities, row.available);
        }
        return;
      }
      if (cached) probeApply(row, cached);
    }
    function probeRemember(key, value) {
      if (!probeCache.values[key]) { probeCache.keys.push(key); if (probeCache.keys.length > 200) delete probeCache.values[probeCache.keys.shift()]; }
      probeCache.values[key] = {value: value, at: Date.now()};
    }
    // lazy: alternatives the user asked to see; they do not use the leader budget.
    this.probe = function (rows, lazy) {
      if (staging || preparing) return;
      (rows || []).forEach(function (row) {
        var target = row && probeUrls[row.key];
        // A refresh replaces old rows: a check spent on one would never reach its successor.
        if (stale && stale.indexOf(row) >= 0) return;
        if (!live() || !target || probed[target.key] || row.measured || row.unavailable || probes >= 24 || !lazy && leaders >= 12) return;
        probed[target.key] = true; probes++; if (!lazy) leaders++;
        probeQueue.push({row: row, url: target.url, key: target.key});
      });
      probeNext();
    };
    function probeRead(response, signal) {
      var type = String(response.headers.get('content-type') || '').toLowerCase(), length = Number(response.headers.get('content-length'));
      var known = response.headers.get('content-length') != null && response.headers.get('content-length') !== '' && Number.isFinite(length);
      var readable = /json|mpegurl|m3u8/.test(type) || /^text\/html/.test(type) || /^text\/plain/.test(type) && known && length <= 65536;
      if (!readable || known && length > 262144) return Promise.resolve('');
      if (known) return response.text();
      // Unknown length: stream with a byte cap, or give up where streams are missing.
      var reader = response.body && typeof response.body.getReader === 'function' ? response.body.getReader() : null;
      if (!reader || typeof window.TextDecoder !== 'function') return Promise.resolve('');
      var decoder = new window.TextDecoder(), text = '', total = 0;
      function next() {
        return reader.read().then(function (chunk) {
          if (chunk.done) return text + decoder.decode();
          total += chunk.value.byteLength;
          if (signal.aborted || total > 262144) return '';
          text += decoder.decode(chunk.value, {stream: true}); return next();
        });
      }
      return next();
    }
    function probeFetch(raw, provider) {
      var auth, url, own;
      try {
        auth = server('/lite/events'); url = new URL(raw, auth.origin); own = url.origin === auth.origin;
        if (own && /^\/lite\//.test(url.pathname)) url = new URL(address(url.href, false));
      } catch (error) { return Promise.reject(error); }
      if (!/^https?:$/.test(url.protocol)) return Promise.reject(new Error('url'));
      var trusted = own && /^\/(?:lite|proxy)\//.test(url.pathname);
      var headers = {}, kit = own && L.Storage.get('kit_aesgcmkey', ''); if (kit) headers['X-Kit-AesGcm'] = kit;
      // Own-Lampac probes share their provider's pacing; foreign CDNs are not rate limited by us.
      var delay = own ? paced(provider) : 0;
      return fetchPage(url.href, headers, own, delay, 10000, function (response, signal) {
        return probeRead(response, signal).then(function (text) {
          return {status: response.status, trusted: trusted && !response.redirected && (!response.url || response.url === url.href), text: text};
        });
      });
    }
    // declared: heights the resolved JSON named; its stream manifest (when it is the top quality's) decides.
    function probeJob(job, raw, hop, declared) {
      var row = job.row;
      function apply(value) {
        self.rows.forEach(function (entry) {
          var target = probeUrls[entry.key];
          if (target && target.key === job.key && !entry.measured) probeApply(entry, value);
        });
      }
      function settle(list) {
        var value = {qualities: withLowerQualities(list, declared)};
        probeRemember(job.key, value); apply(value);
        if (Q && row.kind === 'online' && !row.native) Q.report(movie, row.provider, factSeason(), row.factVoice || '', row.claimed || 0, list[0], 'probe', {available: row.available});
        notify();
      }
      // Heights the resolver only named. A row the listing gave no quality takes them as before; a listing claim
      // is only shown, neither «проверено» nor logged, until its manifest is read.
      function asDeclared(list) {
        list = list || declared; if (!live() || !list || !list.length || row.measured) return;
        row.available = heights(row.available.concat(list));
        row.qualities = withLowerQualities(list, row.qualities); notify();
      }
      return probeFetch(raw, row.provider).then(function (result) {
        if (!live()) return;
        if (result.status === 404 || result.status === 410) {
          if (result.trusted) {
            probeRemember(job.key, {unavailable: true}); apply({unavailable: true});
            if (Q && Q.report) Q.report(movie, row.provider, factSeason(), row.factVoice || '', row.claimed || 0, 0, 'error', {error: 'source'});
            notify();
          }
          return;
        }
        if (result.status >= 300) return asDeclared();
        var json; try { json = JSON.parse(result.text); } catch (_) {}
        if (json && typeof json === 'object') {
          var map = json.quality || json.qualitys, found = listedQualities({quality: map, maxquality: json.maxquality});
          row.available = heights(row.available.concat(found)); row.listed = row.listed || hasHeights(json);
          if (typeof json.url === 'string' && json.url && !hop) {
            if (topStream(json, row.claimed) === json.url) return probeJob(job, json.url, 1, found).catch(function () { asDeclared(found); });
          }
          if (found.length) return asDeclared(found);
          // Explicit "file not found" style errors only; not cached, since providers reuse error texts for quota.
          if (!json.accsdb && /not\s*found|не\s*найден|удал[её]н|removed|deleted|нет\s+видео|no\s+video/i.test(typeof json.error === 'string' ? json.error : '')) { row.unavailable = true; notify(); }
          return;
        }
        var variants = /^\s*#EXTM3U/.test(result.text) ? hlsQualities(result.text) : [];
        if (variants.length) settle(variants); else asDeclared();
      });
    }
    // A row is probed as soon as its own provider has no catalog page left, not after the whole search.
    function probeNext() {
      while (live() && probing < 2) {
        var index = -1;
        for (var i = 0; i < probeQueue.length; i++) if (!pendingBy[probeQueue[i].row.provider]) { index = i; break; }
        if (index < 0) return;
        (function (job) {
          probing++;
          always(probeJob(job, job.url, 0).catch(function () {}), function () { probing--; probeNext(); notify(); });
        })(probeQueue.splice(index, 1)[0]);
      }
    }
    // ── Search: provider catalog pages, seasons and voices ──
    function voiceSeen(source, seasonIndex, text) {
      var key = source.key + ':' + seasonIndex + ':' + voiceKey(text);
      if (voicesSeen[key]) return true;
      voicesSeen[key] = true; return false;
    }
    function enqueue(source, url, state, lane) {
      var absolute;
      try { absolute = address(url, false); } catch (_) { fallback(source); return; }
      var key = source.key + ':' + absolute;
      if (visited[key] || !live()) return;
      visited[key] = true;
      // ponytail: cap catalog traversal per provider; remaining choices stay available natively.
      if ((sourceCount[source.key] || 0) >= 32) { fallback(source, 'Другие варианты в источнике'); return; }
      sourceCount[source.key] = (sourceCount[source.key] || 0) + 1;
      pendingBy[source.key] = (pendingBy[source.key] || 0) + 1;
      (lane ? voiceQueue : queue).push({source: source, url: absolute, state: state}); pump();
    }
    function retryRezka(job, json) {
      if (job.source.key !== 'rezka' || !job.state.root || !rezkaMiss(json)) return fallback(job.source);
      var url = new URL(job.url);
      if (url.pathname !== '/lite/rezka' || url.searchParams.has('href')) return fallback(job.source);
      return rezkaEnglishTitle(movie).then(function (title) {
        if (!live()) return;
        if (!title) return fallback(job.source);
        url.searchParams.set('original_title', title);
        job.source.rezkaTitle = title;
        enqueue(job.source, url.href, {seasonIndex: 0, voice: ''});
      });
    }
    function catalog(job, text) {
      var source = job.source, state = job.state, json;
      try { json = JSON.parse(text); } catch (_) {}
      if (json && (json.rch || json.accsdb)) return retryRezka(job, json);
      var items = nodes(text, '.videos__item'), voices = nodes(text, '.videos__button');
      var files = items.filter(function (file) { return file.method === 'play' || file.method === 'call'; });
      if (files.length) {
        var active = voices.find(function (voice) { return voice.active; });
        var voice = active ? active.text : state.voice || '';
        if (voice) voiceSeen(source, state.seasonIndex, voice);
        if (state.voice && state.voice !== voice) voiceSeen(source, state.seasonIndex, state.voice);
        var matching = files.filter(function (file) { return !movie.name || Number.isInteger(file.season) && file.season >= 0 && Number.isInteger(file.episode) && file.episode > 0 && file.season === selection.season && file.episode === selection.episode; });
        var labels = {}, episodeFiles = {};
        // A rights-holder notice stands where the voice should ("Заблокировано правообладателем!"): nothing plays behind
        // it, though the page's other voices still get asked below.
        if (BLOCKED.test(voice)) matching = [];
        matching.forEach(function (file) {
          if (BLOCKED.test(file.voice_name || '') || BLOCKED.test(file.translate || '')) return;
          var index = files.indexOf(file), translate = typeof file.translate === 'string' ? file.translate.trim() : '';
          var tag = typeof file.voice_name === 'string' ? file.voice_name.trim() : '';
          var nativeVoice = voice || tag, identityVoice = UNNAMED;
          var row = {kind: 'online', provider: source.key, providerName: source.name, seasonIndex: state.seasonIndex,
            qualities: listedQualities(voice ? Object.assign({}, file, {voice_name: voice}) : file), listed: hasHeights(file), subtitles: onlineSubtitles(file)};
          if (source.rezkaTitle) row.rezkaTitle = source.rezkaTitle;
          var qualities = row.qualities.join(',');
          var tech = voiceTech([voice, tag, translate, file.text].join(' '));
          if (!row.qualities.length && tech.height) row.qualities.push(tech.height);
          row.available = row.qualities.slice();
          row.claimed = row.qualities[0] || 0;
          // Native voice buttons select a page. Each file on it can still have its own translation.
          var names = movie.name ? [episodeVoice(nativeVoice, translate), tag] : [voice, translate, file.text, tag];
          // "Не требуется" alone does not establish either the audio language or the original.
          var original = movie.original_language === 'ru' && [voice, tag, translate, file.text].some(function (name) { return voiceText(normalized(name)) === 'не требуется'; }) &&
            [file.audio_language, file.audio, voice, tag, translate].some(function (value) { return /^(?:ru|rus|рус|русский|russian)$/.test(normalized(value)); });
          if (original) names.unshift('Оригинал · Русский');
          names.some(function (name) {
            if (!name || ITEM_TAG.test(name)) return false;
            var canon = canonVoice(name);
            if (!canon.key && !canon.subs && !canon.lang) return false;
            if (!movie.name && (namesFilm(name) || titleLike(voiceText(normalized(name))))) return false;
            identityVoice = name; row.canon = canon; return true;
          });
          row.canon = Object.assign(row.canon || {key: '', label: UNNAMED, subs: false}, tech);
          row.key = source.key + ':' + state.seasonIndex + ':' + index + ':' + nativeVoice + ':' + identityVoice + ':' + row.qualities.join(',');
          row.factVoice = movie.name ? episodeFactVoice(nativeVoice, translate) : (translate || file.text || '').slice(0, 200);
          var url = typeof file.url === 'string' ? file.url : '';
          if (movie.name) {
            // Keep the original quality signature even if a probe corrects the displayed heights.
            row.match = {episode: true, url: url, voice_name: nativeVoice, translate: translate, qualities: qualities};
            // If one identical sibling disappears before draw, its survivor is not a safe fallback.
            var signature = JSON.stringify([nativeVoice, translate, qualities]);
            if (episodeFiles[signature]) episodeFiles[signature].requireUrl = row.match.requireUrl = true;
            episodeFiles[signature] = row.match;
          } else {
            // Lampac replaces labels containing a resolution with the movie title before draw().
            var filmText = /\d+p/i.test(file.text) || file.text === 'По умолчанию' ? movie.title : file.text;
            row.tag = tag && tag !== identityVoice ? tag : '';
            row.match = {index: index, count: files.length, url: url, text: filmText || '', translate: translate, voice_name: nativeVoice};
          }
          var label = identityVoice + (row.tag ? ' · ' + row.tag : '');
          labels[label] = (labels[label] || 0) + 1;
          row.voice = labels[label] > 1 ? label + ' · вариант ' + labels[label] : label;
          row.identityVoice = identityVoice;
          if (add(row)) probeable(row, file.method === 'play' ? topStream(file, row.claimed) : file.url);
        });
        if (!matching.length && !voices.length) fallback(source, 'Уточнить серию в источнике');
        voices.forEach(function (choice) { if (!choice.active && choice.url && choice.text && !voiceSeen(source, state.seasonIndex, choice.text)) enqueue(source, choice.url, {seasonIndex: state.seasonIndex, voice: choice.text}, 1); });
      } else {
        var folders = items.filter(function (item) { return item.method === 'link' && !item.similar; });
        var selected = folders.findIndex(function (folder) {
          var number = Number.isInteger(folder.season) ? folder.season : (String(folder.text).match(/\d+/) || [])[0];
          return number != null && +number === selection.season;
        });
        if (selected < 0 && folders.length === 1 && (!movie.name || selection.season === 1)) selected = 0;
        if (selected >= 0) enqueue(source, folders[selected].url, {seasonIndex: selected, voice: state.voice});
        else fallback(source, movie.name ? 'Уточнить сезон в источнике' : 'Выбрать фильм в источнике');
      }
    }
    var discoveryDone = false;
    function settle() {
      self.onlinePending = live() && (!discoveryDone || running > 0 || queue.length > 0 || voiceQueue.length > 0);
      // A provider has answered once none of its catalog pages is queued or running.
      var keys = Object.keys(discovered); self.providers = {total: keys.length, done: keys.filter(function (key) { return !pendingBy[key]; }).length};
      probeNext(); notify();
    }
    function firstFree(list) { for (var i = 0; i < list.length; i++) if ((runningBy[list[i].source.key] || 0) < 2) return i; return -1; }
    function pump() {
      if (!live()) return;
      while (running < CATALOG_PARALLEL && (queue.length || voiceQueue.length)) {
        if (preparing && preparedPages >= 2) break;
        if (Date.now() >= deadline) { queue.splice(0).concat(voiceQueue.splice(0)).forEach(function (job) { pendingBy[job.source.key]--; failedProviders[job.source.key] = true; fallback(job.source, 'Другие варианты в источнике'); }); break; }
        // At most two pages per provider at once, so one slow provider cannot hold every slot.
        var list = queue, index = firstFree(queue);
        if (index < 0) { list = voiceQueue; index = firstFree(voiceQueue); }
        if (index < 0) break;
        (function (job) {
          if (preparing) preparedPages++;
          var key = job.source.key; running++; runningBy[key] = (runningBy[key] || 0) + 1;
          always(request(job.url, false, 0, key).then(function (text) { return catalog(job, text); }).catch(function () { if (live()) { failedProviders[key] = true; fallback(job.source); } }), function () { running--; runningBy[key]--; pendingBy[key]--; pump(); settle(); });
        })(list.splice(index, 1)[0]);
      }
      settle();
    }
    function sources(rows) {
      (Array.isArray(rows) ? rows : []).forEach(function (source) {
        var key = String(source.balanser || source.name && source.name.split(' ')[0] || '').toLowerCase();
        if (!/^[a-z0-9_.-]{1,80}$/i.test(key) || discovered[key] || source.show === false || !source.url) return;
        discovered[key] = true;
        var value = {key: key, name: String(source.name || key).replace(/\s*~.*$/, '').replace(/\s+-\s+(?:\d{3,4}p|4k|uhd|hd)$/i, '') || key};
        // Zetflix opens a browser to resolve movie streams even for a catalog request.
        if (key === 'zetflix' && !movie.name) { fallback(value, 'Открыть в источнике'); return; }
        try { enqueue(value, address(source.url, true), {root: true, seasonIndex: 0, voice: ''}); } catch (_) { fallback(value); }
      });
    }
    function poll(memkey, seen) {
      // The live window starts with polling itself, as in native Lampac, not when the picker opened.
      if (preparing && pollUntil) { pendingPoll = function () { poll(memkey, seen); }; return; }
      if (!pollUntil) pollUntil = Date.now() + 15000;
      request(server('/lifeevents').href + '&memkey=' + encodeURIComponent(memkey) + '&seen=' + seen, true, 4000).then(function (text) {
        var json = JSON.parse(text); sources(json.online);
        if (!json.ready && Date.now() < pollUntil) later(function () { poll(memkey, (json.online || []).length); }, 750);
        else { discoveryDone = true; settle(); }
      }).catch(function () { if (Date.now() < pollUntil) later(function () { poll(memkey, seen); }, 1000); else { discoveryDone = true; self.errors.push('Не все онлайн-источники ответили'); settle(); } });
    }
    function online() {
      request(server('/lite/events').href + '&life=true', true).then(function (text) {
        var data = JSON.parse(text);
        if (data.life && data.memkey) poll(data.memkey, 0);
        else { sources(data); discoveryDone = true; settle(); }
      }).catch(function () { discoveryDone = true; self.errors.push('Онлайн-поиск недоступен'); settle(); });
    }
    function torrents() {
      if (options.torrents === false || !L.Storage.field('parser_use') || window.lampa_settings && window.lampa_settings.torrents_use === false) return;
      parserOwner = self; parserPending = true; self.torrentPending = true;
      function done(result, failed) {
        if (!live() || parserOwner !== self || !parserPending) return;
        parserPending = false; clearTimeout(parserTimer);
        if (failed) self.errors.push(NO_TORRENTS);
        (result && Array.isArray(result.Results) ? result.Results : []).forEach(function (release) {
          var magnet = release.MagnetUri || release.Link;
          if (!magnet || typeof release.Title !== 'string' || movie.name && !covers(release, selection)) return;
          var described = describeRelease(release);
          var row = {key: 'torrent:' + (release.hash || magnet), kind: 'torrent', voice: described.title, providerName: release.Tracker || 'Торрент', qualities: listedQualities(release), release: release, described: described,
            canon: described.voices.length ? canonVoice(described.voices[0]) : {key: '', label: described.title, subs: false}};
          var lookupKey = releaseKey(release);
          row.soundWarning = voiceTech(releaseFields(release.Title, true)).warning;
          var cached = cachedVoices(lookupKey);
          if (cached) applyReleaseVoices(row, cached);
          if (voiceBusy && voiceBusy === lookupKey) row.voiceProbe = 'pending';
          add(row);
        });
        self.torrentPending = false; notify();
      }
      parserTimer = setTimeout(function () { if (live() && parserOwner === self && parserPending) { L.Parser.clear(); done(null, true); } }, 45000);
      var name = movie.title || movie.name || '', original = movie.original_title || movie.original_name || name;
      try { L.Parser.get({movie: movie, search: original, search_one: name, search_two: original, page: 1}, function (json) { done(json); }, function () { done(null, true); }); }
      catch (_) { done(null, true); }
    }
    this.cancel = function () {
      if (alive && started && (self.onlinePending || self.torrentPending)) self.interrupted = true;
      voiceEnabled = false;
      alive = false; timers.forEach(clearTimeout); clearTimeout(parserTimer); requests.forEach(function (abort) { abort.abort(); }); queue = []; voiceQueue = []; probeQueue = [];
      if (parserOwner === self && parserPending) L.Parser.clear();
      if (parserOwner === self) parserOwner = null;
      parserPending = false;
      self.onlinePending = false; self.torrentPending = false;
    };
    // Returning from playback leaves a cancelled catalog on screen. Enable manual checks
    // on those rows without waking its old requests, timers or probes.
    var voiceBusy = '', voiceEnabled = true, autoOwners = [], autoTimer, autoAbort;
    var batch = null, attempted = 0;
    function releaseKey(release) {
      var hash = magnetKey(voiceLink(release));
      return hash && hash + (movie.name ? ':' + selection.season + ':' + selection.episode : ':movie');
    }
    this.resumeVoices = function () { voiceEnabled = true; };
    // Only an explicit expansion can start the batch. A redraw, prefetch or
    // collapse/reopen cannot replenish its three-slot budget.
    this.autoVoices = function (owner, enabled, rows) {
      var index = autoOwners.findIndex(function (entry) { return entry.owner === owner; });
      if (enabled) autoOwners[index < 0 ? autoOwners.length : index] = {owner: owner, rows: rows || self.rows};
      if (!enabled && index >= 0) autoOwners.splice(index, 1);
      if (!autoOwners.length) {
        clearTimeout(autoTimer); autoTimer = null;
        if (autoAbort) autoAbort.abort();
      } else scheduleVoice();
    };
    this.voiceProgress = function () {
      if (!autoOwners.length || !batch) return {done: 0, total: 0};
      return {done: attempted - (autoAbort ? 1 : 0), total: batch.length};
    };
    function inSection(row) {
      return autoOwners.some(function (entry) { return entry.rows.indexOf(row) >= 0; });
    }
    function scheduleVoice() {
      if (!voiceEnabled || !autoOwners.length || voiceBusy || autoTimer || self.torrentPending || staging || scope !== sync.scope()) return;
      if (!batch) {
        var seen = {};
        batch = self.rows.filter(function (row) {
          if (!canReadVoices(row) || !inSection(row) || row.voiceProbe || row.described.voices.length) return false;
          var key = releaseKey(row.release);
          if (seen[key]) return false;
          seen[key] = true; return true;
        }).sort(compareRows).slice(0, 3);
      }
      if (attempted >= batch.length) return;
      autoTimer = setTimeout(function () {
        autoTimer = null;
        if (!voiceEnabled || !autoOwners.length || scope !== sync.scope() || voiceBusy) return;
        while (attempted < batch.length) {
          var row = batch[attempted++];
          if (inSection(row) && !row.voiceProbe && !row.described.voices.length && self.voices(row, true)) return;
        }
        changed(self);
      }, 350);
    }
    this.voices = function (row, automatic) {
      var key = row && row.release && releaseKey(row.release);
      if (!key || !voiceEnabled || scope !== sync.scope() || voiceBusy) return false;
      function matches(entry) { return entry.release && releaseKey(entry.release) === key; }
      row = self.rows.find(matches);
      if (!row || !canReadVoices(row)) return false;
      var release = row.release, link = voiceLink(release);
      function updateRows(state, value) {
        var rows = self.rows.concat(staging || []);
        if (rows.indexOf(row) < 0) rows.push(row);
        rows.forEach(function (entry) {
          if (!matches(entry)) return;
          if (value) applyReleaseVoices(entry, value);
          else entry.voiceProbe = state;
        });
      }
      var cached = cachedVoices(key);
      if (cached) { updateRows('done', cached); changed(self); scheduleVoice(); return true; }
      var abort = Abort(), timer = setTimeout(function () { abort.abort(); }, 90000), url = new URL('/homelab-media/voices', window.location.href);
      url.searchParams.set('link', link); url.searchParams.set('title', String(release.Title).slice(0, 150));
      if (movie.name) {
        url.searchParams.set('season', selection.season);
        url.searchParams.set('episode', selection.episode);
      }
      if (automatic) autoAbort = abort;
      voiceBusy = key; updateRows('pending'); requests.push(abort);
      function strings(list) { return list.filter(function (item) { return typeof item === 'string' && item.trim(); }).slice(0, 24); }
      function finish(data) {
        voiceBusy = ''; autoAbort = null; clearTimeout(timer); requests = requests.filter(function (entry) { return entry !== abort; });
        if (!voiceEnabled || scope !== sync.scope() || automatic && !autoOwners.length) { updateRows(''); return; }
        if (data && Number.isInteger(data.file_id) && Array.isArray(data.voices) && Array.isArray(data.languages)) {
          var tracks = Array.isArray(data.tracks) ? data.tracks.filter(function (tag) {
            return tag && typeof tag.title === 'string' && typeof tag.language === 'string';
          }).slice(0, 48) : strings(data.languages).map(function (language) { return {language: language}; });
          var value = {at: Date.now(), voices: strings(data.voices), tracks: tracks};
          var keys = Object.keys(releaseVoiceCache);
          if (keys.length >= 128) delete releaseVoiceCache[keys[0]];
          releaseVoiceCache[key] = value;
          updateRows('done', value);
        } else updateRows('failed');
        changed(self); scheduleVoice();
      }
      // Old TV fetch implementations ignore abort, so settle synchronously and ignore late answers.
      abort.signal.addEventListener('abort', function () { finish(null); }, {once: true});
      sourceFetch(url.href, {signal: abort.signal, credentials: 'same-origin', cache: 'no-store', headers: {'X-Homelab-Voices': '1'}}).then(function (response) {
        if (!response.ok) throw new Error('voices');
        return response.text().then(function (text) { return JSON.parse(text); });
      }).catch(function () { return null; }).then(function (data) { if (!abort.signal.aborted) finish(data); });
      changed(self);
      return true;
    };
    this.activate = function () {
      if (!preparing || !live()) return;
      preparing = false; deadline = Date.now() + 60000;
      torrents();
      if (pendingPoll) { pollUntil = 0; pendingPoll(); pendingPoll = null; }
      pump();
    };
    this.start = function () {
      started = true;
      loadFacts();
      var kept = !options.fresh && cachedSearch(cacheKey);
      if (kept) {
        self.cachedAt = kept.at; self.rows = kept.rows.slice();
        if (Date.now() - kept.at < (kept.retrySoon ? RETRY : SEARCH_FRESH)) {
          probeUrls = kept.urls;
          self.rows.forEach(function (row) {
            var target = probeUrls[row.key];
            if (row.unavailable && target && !probeCached(target.key)) row.unavailable = false;
          });
          discoveryDone = true; self.onlinePending = false; self.torrentPending = false; changed(self); return;
        }
        // Keep the entire old list stable until both lanes settle, including its focused source.
        staging = []; previousUrls = kept.urls;
      }
      if (options.known) { stale = options.known.rows; self.rows = stale.slice(); probeUrls = Object.assign({}, options.known.urls); }
      if (!preparing) torrents();
      // External ids are remembered per card; with one id already known the wait is short.
      var idKey = (movie.name ? 'tv:' : 'movie:') + movie.id, ids = Promise.resolve();
      function applyIds(data) { ['imdb_id', 'kinopoisk_id', 'tmdb_id'].forEach(function (key) { if (!movie[key] && (typeof data[key] === 'string' || Number.isInteger(data[key]))) movie[key] = data[key]; }); }
      if (idsCache[idKey]) applyIds(idsCache[idKey]);
      if (!movie.imdb_id || !movie.kinopoisk_id) ids = request(server('/externalids').href + '&id=' + encodeURIComponent(movie.id) + '&serial=' + (movie.name ? 1 : 0), false, movie.imdb_id || movie.kinopoisk_id ? 1500 : 4000).then(function (text) {
        var data = JSON.parse(text); if (data && typeof data === 'object') { idsCache[idKey] = data; applyIds(data); }
      }).catch(function () {});
      ids.then(function () { if (live()) online(); }); notify();
    };
  }
  // ── Grouping rows into voice cards ──
  function plural(n, forms) {
    var a = n % 10, b = n % 100;
    return n + ' ' + (a === 1 && b !== 11 ? forms[0] : a >= 2 && a <= 4 && (b < 12 || b > 14) ? forms[1] : forms[2]);
  }
  var SOURCES = ['источник', 'источника', 'источников'], VARIANTS = ['вариант', 'варианта', 'вариантов'];
  // A probe replaces the description. Cache the parsed labels only for its lifetime.
  function releaseLabels(row) {
    var description = row.described;
    if (!description) return [];
    if (!description.labels) description.labels = description.voices.map(canonVoice).filter(function (voice) { return voice.key; });
    return description.labels;
  }
  function labelsFor(row, voice) {
    if (!row.release) return row.canon ? [row.canon] : [];
    var labels = releaseLabels(row);
    return voice ? labels.filter(function (label) { return label.key === voice.key; }) : labels;
  }
  // Sorting must use the selected track of this particular release, even if the
  // same studio has a clean track in another release. Keep search rows intact.
  function rankedRow(row, voice) {
    if (!row.release) return row;
    var ranked = Object.create(row);
    ranked.canon = labelsFor(row, voice).find(function (label) { return label.warning; }) || null;
    return ranked;
  }
  // Inside one voice: playable first, then the highest quality, a measured height over a declared one.
  function bestFirst(a, b) {
    var match = (a.unavailable ? 1 : 0) - (b.unavailable ? 1 : 0); if (match) return match;
    match = seeded(b) - seeded(a); if (match) return match;
    match = localPenalty(a) - localPenalty(b); if (match) return match;
    match = rankQuality(b) - rankQuality(a); if (match) return match;
    match = soundPenalty(a) - soundPenalty(b); if (match) return match;
    match = reliability(b) - reliability(a); if (match) return match;
    if (a.release && b.release) { match = (Number(b.release.Seeders) || 0) - (Number(a.release.Seeders) || 0); if (match) return match; }
    match = (b.measured ? 1 : 0) - (a.measured ? 1 : 0);
    return match || String(a.providerName).localeCompare(String(b.providerName)) || a.key.localeCompare(b.key);
  }
  function unnamedOnline(row) {
    return row.kind === 'online' && !row.native && (row.identityVoice === UNNAMED || !(row.canon || canonVoice(row.identityVoice)).key);
  }
  function groupKey(row) {
    if (row.native) return 'native';
    if (row.identityVoice === UNNAMED) return 'unnamed:' + row.provider;
    var canon = row.canon || canonVoice(row.identityVoice);
    return canon.key ? 'voice:' + canon.key : 'row:' + row.key;
  }
  // Keep the search row shared across voices: probing a release updates every card.
  // The chosen voice belongs to the group, never to the shared row.
  function groupRows(rows, byRelease, includeVoice) {
    var groups = [], byKey = {};
    function add(key, row, voice) {
      if (!byKey[key]) {
        byKey[key] = {key: key, rows: [], torrentVoice: voice};
        groups.push(byKey[key]);
      }
      var list = byKey[key].rows;
      if (list[list.length - 1] !== row) list.push(row);
    }
    rows.forEach(function (row) {
      if (row.kind !== 'torrent') return add(groupKey(row), row);
      var labels = releaseLabels(row);
      if (byRelease || !labels.length) return add('row:' + row.key, row);
      labels.forEach(function (voice) {
        if (!includeVoice || includeVoice(row, voice)) add('torrent:' + voice.key, row, voice);
      });
    });
    groups.forEach(function (group) {
      group.rows.sort(function (a, b) { return bestFirst(rankedRow(a, group.torrentVoice), rankedRow(b, group.torrentVoice)); });
      group.best = group.rows[0];
    });
    return groups;
  }
  // ── The «Все источники» screen ──
  // Where a title stands. The home row (list) is capped and drops snoozed series, so ask for this card.
  // A caught-up series has no next episode to continue: its newest watched one is the place to open.
  function viewing(movie) {
    var api = window.homelabContinue, card = (movie.name ? 'tv_' : 'movie_') + movie.id, item = null, best = null;
    try {
      if (api) item = typeof api.find === 'function' ? api.find(card) : api.list().find(function (entry) { return entry && entry.card === card; });
      if (item || !movie.name || typeof sync.rows !== 'function') return item || null;
      sync.rows().forEach(function (row) {
        var x = sync.extra(row);
        if (row.deleted || x.card !== card || !Number.isInteger(x.season) || x.season < 0 || !(x.episode > 0)) return;
        if (!best || (row.watched_at || 0) > best.observed) best = {card: card, season: x.season, episode: x.episode, observed: row.watched_at || 0, position: 0, duration: 0};
      });
      // Synced rows carry no voice. A finished record keeps it, without a position to seek to.
      var last = best && typeof api.last === 'function' ? api.last(card) : null;
      if (last && last.online && last.season === best.season && last.episode === best.episode) { best.kind = last.kind; best.online = last.online; }
    } catch (_) {}
    return best;
  }
  // The opening episode: an explicit one, else the last watched season and episode, else S1E1.
  function initialSelection(object, movie) {
    var saved = viewing(movie);
    var season = Number.isInteger(object.season) && object.season >= 0 ? object.season : saved && Number.isInteger(saved.season) && saved.season >= 0 ? saved.season : 1;
    return {season: season, episode: saved && saved.season === season && saved.episode || 1};
  }
  // TMDB image paths go into CSS url(): anything but a plain path is dropped.
  function imagePath(path) { return typeof path === 'string' && /^\/[A-Za-z0-9_.\-\/]{1,200}$/.test(path) ? path : ''; }
  function withMetadata(base, data) {
    var tv = !!base.name;
    if (!data || +data.id !== base.id || !!(data.name || data.original_name || data.number_of_seasons) !== tv) return null;
    var original = data.original_title || (tv ? data.original_name : null);
    if (typeof original !== 'string' || !original || (tv && !(data.number_of_seasons > 0))) return null;
    var value = Object.assign({}, base, data, {id: base.id});
    // Native torrent hashes depend on the canonical title, including punctuation.
    value.original_title = original;
    if (tv) { value.original_name = data.original_name || original; value.title = value.name; }
    var ids = data.external_ids || {};
    ['imdb_id', 'kinopoisk_id', 'tmdb_id'].forEach(function (key) { if (!value[key] && ids[key]) value[key] = ids[key]; });
    delete value.params;
    return value;
  }
  // Display only. A missing season is different from season zero (specials).
  function episodeLabel(season, episode) {
    if (!/^\d+$/.test(episode) || +episode < 1) return '';
    return (/^\d+$/.test(season) ? 'S' + (+season) + ' ' : '') + 'E' + (+episode);
  }
  // TMDB keeps some series, mostly anime, as one long season. Lampa splits it where more than
  // 90 days pass between episodes, and the sources number it the same way: E25 is S2 E1 there.
  // Give the card data that numbering. A viewing past the first part (S1 E30) follows a source
  // that does not split, so it keeps the numbers of TMDB. failed: the split could not be checked.
  function splitCard(data, viewing, done) {
    var seasons = data && Array.isArray(data.seasons) ? data.seasons : [], split = L.Utils && L.Utils.splitEpisodesIntoSeasons;
    var regular = seasons.filter(function (season) { return season && season.season_number > 0 && season.episode_count > 0; });
    var tmdb = L.Api && L.Api.sources && L.Api.sources.tmdb;
    if (typeof split !== 'function' || regular.length !== 1 || regular[0].season_number !== 1 || !tmdb || typeof tmdb.get !== 'function') return done(data);
    function number(a, b) { return a - b; }
    function apply(answer) {
      var all = answer && answer.episodes_original, parts = answer && answer.seasons_count > 1 && Array.isArray(all) ? split.call(L.Utils, all) : null;
      if (!parts || !parts[1] || viewing && viewing.season === 1 && viewing.episode > parts[1].length) return done(data);
      // Splitting keeps the order of the original numbers.
      var originals = all.map(function (ep) { return ep.episode_number; }).sort(number), placed = {}, dates = {}, at = 0;
      var numbers = Object.keys(parts).map(Number).sort(number);
      numbers.forEach(function (season) {
        parts[season].forEach(function (ep) {
          placed[originals[at++]] = ep;
          dates[season + ':' + ep.episode_number] = ep.air_date || '';
        });
      });
      function moved(ep) { return ep && ep.season_number === 1 && placed[ep.episode_number] || ep; }
      done(Object.assign({}, data, {
        seasons: seasons.filter(function (season) { return season && season.season_number === 0; }).concat(numbers.map(function (season) {
          return {season_number: season, episode_count: parts[season].length};
        })),
        number_of_seasons: numbers.length, homelab_dates: dates,
        last_episode_to_air: moved(data.last_episode_to_air), next_episode_to_air: moved(data.next_episode_to_air)
      }));
    }
    tmdb.get('tv/' + data.id + '/season/1', {}, apply, function () { done(data, true); });
  }
  // Only short-lived season metadata, never the activity, viewing or provider data.
  var seasonCache = [];
  function Common(object) {
    var self = this, movie = movieCard(object.movie), tv = !!movie.name;
    var recovery = object.homelab_recovery, pref = preferences();
    if (recovery && recovery.scope !== sync.scope()) recovery = null;
    var start = object.homelab_start;
    if (start && start.scope !== sync.scope()) start = null;
    var browsing = object.homelab_browse === sync.scope() && object.homelab_browse !== undefined;
    var preparation = null, linked = false;
    var origin = recovery || start;
    var selection = origin ? {season: origin.season, episode: origin.episode} : initialSelection(object, movie);
    var root = $('<div class="homelab-common layer--wheight"></div>'), art = $('<div class="homelab-common-art"></div>'), head = $('<div class="homelab-common-head"></div>');
    var status = $('<div class="homelab-common-status" aria-live="polite"></div>'), statusText = $('<div class="homelab-common-status-text"></div>'), bar = $('<div class="homelab-common-bar"></div>'), barFill = $('<div class="homelab-common-bar-fill"></div>');
    var main = $('<div class="homelab-common-main"></div>'), body = $('<div class="homelab-common-list"></div>'), scroll = new L.Scroll({over: true}), hint = $('<div class="homelab-common-hint hide"></div>');
    var detail = $('<div class="homelab-common-detail hide"></div>'), picking = null, PICK = 'homelab_common_pick';
    var search, last = null, kind = recovery ? 'online' : 'all', q = recovery ? 0 : pref.quality, subsOnly = !recovery && pref.subs, tiles = {}, models = {}, shown = 20, visibleItems = [], order = [], locked = false, restoringFocus = false, more = null, torrentsOpen = null, toggled = false, rerank = null, fresh = 0, freshKeys = {}, sequence = '', sequenceKeys = [], reorderAt = 0, dead = false, started = false, refresh, uiIntent = 0, currentScope = sync.scope();
    // Grouped by voice, recovery too: its providers mostly carry the same voice, so one card leads to all of them.
    // Focus follows the recommendation until the first user action.
    var byRelease = false, grouped = true, untouched = true, placeholder = null, placeholderState = '', retry = null;
    // A single backdrop behind the title, playback action and scrolling voice list.
    var title = $('<div class="homelab-common-heading"></div>');
    var facts = $('<div class="homelab-common-facts"></div>'), part = $('<span class="homelab-common-part"></span>');
    var strip = $('<div class="homelab-common-eps hide"></div>'), stripPage = 0;
    status.append($('<div class="homelab-common-spinner"></div>')).append(statusText).append(bar.append(barFill));
    function renderTitle() {
      title.text(movie.title || movie.name || 'Все источники');
      title.toggleClass('is-long', title.text().length > 18);
      facts.empty();
      if (tv) facts.append(part);
      var year = String(movie.release_date || movie.first_air_date || '').slice(0, 4), rating = Number(movie.vote_average);
      var genres = movie.genres.map(function (genre) { return genre && typeof genre.name === 'string' ? genre.name.toLowerCase() : ''; }).filter(Boolean).slice(0, 2).join(' · ');
      [/^\d{4}$/.test(year) ? year : '', rating > 0 ? '★ ' + rating.toFixed(1) : '', genres].forEach(function (fact) { if (fact) facts.append($('<div class="homelab-common-year"></div>').text(fact)); });
      var backdrop = imagePath(movie.backdrop_path);
      if (backdrop && L.Api && L.Api.img) art.css('background-image', 'url("' + L.Api.img(backdrop, 'w1280') + '")');
    }
    head.append(title).append(facts);
    renderTitle();
    var filters = $('<div class="homelab-common-filters"></div>');
    filters.append($('<div class="homelab-common-path"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M2 8l10-5 10 5-10 5zM2 13l10 5 10-5M2 17l10 5 10-5"/></svg><span>Смотреть</span>Все источники</div>'));
    var episodes = tv && !recovery ? button('', 'homelab-common-filter', function () {
      if (strip.hasClass('is-expanded')) return collapseStrip();
      strip.addClass('is-expanded');
      stripPage = selection.episode; drawStrip();
      last = strip[0].querySelectorAll('.is-current')[0] || episodes[0];
      focus(false);
    }) : null;
    var episodeText = $('<span></span>');
    if (episodes) filters.append(episodes.append(episodeText));
    var otherButton = button('', 'homelab-common-filter homelab-common-other-voices hide', otherVoices); filters.append(otherButton);
    // Torrent-only lists have no disclosure to opt in to a check.
    var batchRequested = false;
    var checkButton = button('Проверить раздачи', 'homelab-common-filter homelab-common-check-releases hide', function () {
      batchRequested = !batchRequested; locked = true; last = this; draw();
    });
    filters.append(checkButton);
    var summary = button('', 'homelab-common-summary', function () { openSettings(); }), summaryText = $('<span class="homelab-common-summary-text"></span>');
    summary.append($('<span class="homelab-common-summary-icon"></span>')).append(summaryText).append($('<span class="homelab-common-summary-go"></span>').text('›'));
    filters.append(summary); root.append(art).append(filters).append(strip).append(head);
    // The hero: the top recommendation; the list continues under it.
    var recommendation = '', hoveredKey = '', torrentsFirst = false, onlineDeadline = 0, readyAt = 0, recommendationTimer;
    var waiting = $('<div class="homelab-common-wait hide" role="status"></div>').text('Подбираем источник…');
    root.append(waiting);
    var heroBox = $('<div class="homelab-common-herobox hide"></div>'); root.append(heroBox);
    // A finger scroll started between rows fixes the order like a touch on a row.
    scroll.render().on('touchmove', function () { locked = true; });
    body.appendTo(scroll.body()); main.append(scroll.render()); root.append(main).append($('<div class="homelab-common-footer"></div>').append(hint).append(status)).append(detail);
    var recoveryLabel = recovery ? $('<div class="homelab-common-recovery"></div>') : null;
    // Recovery banner: the kept voice and the one caveat; the hero says what resumes where.
    function recoveryText() {
      if (!recoveryLabel) return;
      recoveryLabel.empty().append($('<span class="homelab-common-recovery-voice' + (recovery.voice ? '' : ' is-none') + '"></span>').text(recovery.voice ? 'Озвучка: ' + voiceLabel(recovery.voice) : 'Выберите озвучку'));
      if (!recovery.next) recoveryLabel.append($('<span class="homelab-common-recovery-note"></span>').text('тайминги версий могут отличаться'));
    }
    if (recoveryLabel) { head.after(recoveryLabel); recoveryText(); }
    function active() { return !dead && L.Activity.active() === object; }
    // The list owns focus only while both panels are closed.
    function ownList() { return L.Controller.own(self) && !settingsOpen && !picking; }
    // With nothing focused yet: the top of the list, else the parameters (never the episode strip by accident).
    function focus(background) { restoringFocus = !!background; L.Controller.collectionSet(root, false, true); L.Controller.collectionFocus(last && root[0].contains(last) ? last : listNodes()[0] || summary[0], root, true); restoringFocus = false; }
    function touch() { untouched = false; hoveredKey = ''; }
    function button(text, cls, fn) {
      return $('<div class="selector ' + cls + '"></div>').text(text).on('hover:focus', function () {
        last = this;
        if (!strip[0].contains(this)) strip.removeClass('is-expanded');
        showHints(null, this === summary[0] ? 'Параметры' : 'Выбрать');
        if (!restoringFocus && body[0].contains(this)) scroll.update(this, true);
      }).on('hover:hover hover:touch', touch).on('hover:enter', function () { touch(); fn.apply(this, arguments); });
    }
    function choose(titleText, values, onSelect) {
      values = values.map(function (value) {
        var item = Object.assign({}, value), html = $('<div class="selectbox-item selector"></div>');
        html.append($('<div class="selectbox-item__title"></div>').text(item.title || ''));
        html.append($('<div class="selectbox-item__subtitle"></div>').text(item.subtitle || ''));
        item.html = html; return item;
      });
      // Native Select hides itself before onSelect. Restore the list first:
      // a later toggle to content would close Torrent.start's loading modal.
      var intent = uiIntent;
      function restore() {
        if (!active() || intent !== uiIntent || sync.scope() !== currentScope) return false;
        L.Controller.toggle('content'); return true;
      }
      L.Select.show({title: titleText, items: values, onSelect: function (value) { if (restore()) onSelect(value); }, onBack: restore});
    }
    function resetList() {
      Object.keys(tiles).forEach(function (key) { tiles[key].remove(); }); tiles = {}; models = {};
      recommendation = ''; readyAt = 0; hoveredKey = ''; torrentsFirst = false; locked = false; order = []; shown = 20; last = null; fresh = 0; freshKeys = {}; sequence = ''; sequenceKeys = []; scroll.reset();
    }
    // OK expands the torrent group below online voices. Torrent-only results remain visible.
    function section(count, open) {
      var tile = tiles['section:torrents'];
      if (!tile) tile = tiles['section:torrents'] = button('', 'homelab-common-section', function () {
        last = this; torrentsOpen = !sectionOpen; toggled = true; batchRequested = torrentsOpen && autoVoices();
        locked = true; draw();
      });
      if (!tile.hasClass('is-torrent')) {
        tile.addClass('is-torrent').append(rowIcon()).append($('<span class="homelab-common-voice"></span>').text('Торренты'))
          .append($('<span class="homelab-common-count"></span>')).append($('<span class="homelab-common-disclosure"></span>'));
      }
      tile.find('.homelab-common-count').text(plural(count, ['раздача', 'раздачи', 'раздач']));
      tile.find('.homelab-common-disclosure').text(open ? '⌃' : '›');
      tile.attr('aria-expanded', String(open));
      return tile;
    }
    // Keep the display choice inside the torrent list. Each segment has its
    // own click target, while vertical navigation treats the pair as one row.
    function torrentDisplay(count, standalone) {
      var key = 'section:display', row = tiles[key];
      if (!row) {
        row = tiles[key] = $('<div class="homelab-common-display"></div>');
        row.append($('<span class="homelab-common-display-title"></span>'));
        var tabs = $('<div class="homelab-common-view" role="group" aria-label="Группировка торрентов"></div>');
        ['По озвучкам', 'По раздачам'].forEach(function (label, i) {
          var tab = button(label, 'homelab-common-tab', function () {
            last = this;
            if (byRelease === !!i) return;
            byRelease = !!i; draw();
          }).attr('role', 'button');
          tab[0].homelabMode = i;
          tabs.append(tab);
        });
        row.append(tabs);
      }
      row.find('.homelab-common-display-title').text(standalone ? 'Торренты · ' + plural(count, ['раздача', 'раздачи', 'раздач']) : 'Группировка');
      Array.prototype.forEach.call(row[0].querySelectorAll('.homelab-common-tab'), function (tab) {
        var selected = tab.homelabMode === Number(byRelease);
        $(tab).toggleClass('selected', selected).attr('aria-pressed', String(selected));
      });
    }
    function modeTab(node) { return node && typeof node.homelabMode === 'number'; }
    var sectionOpen = false, voicesOpen = null;
    // Recovery keeps the voice: its sources are the list, other voices fold below.
    function voicesSection(count, open) {
      var tile = tiles['section:voices'];
      if (!tile) tile = tiles['section:voices'] = button('', 'homelab-common-section', function () { voicesOpen = !voicesShown; locked = true; draw(); });
      tile.text((open ? '▾ Другие озвучки · ' : '▸ Другие озвучки · ') + count + (open ? '' : ' — показать'));
      return tile;
    }
    var voicesShown = false;
    // Voices whose quality nobody checked fold below the checked ones.
    var checkedKeys = {}, uncheckedOpen = true, uncheckedShown = true;
    function uncheckedSection(count, open) {
      var tile = tiles['section:unchecked'];
      if (!tile) tile = tiles['section:unchecked'] = button('', 'homelab-common-section', function () { uncheckedOpen = !uncheckedShown; locked = true; draw(); });
      tile.text((open ? '▾ Ещё ' : '▸ Ещё ') + plural(count, ['озвучка', 'озвучки', 'озвучек']) + ' · качество не проверено');
      return tile;
    }
    var unknownOpen = null, unknownShown = false;
    function unknownSection(count) {
      var tile = tiles['section:unknown'];
      if (!tile) tile = tiles['section:unknown'] = button('', 'homelab-common-section homelab-common-unknown', function () {
        last = this; unknownOpen = !unknownShown; locked = true; draw();
      });
      tile.text((unknownShown ? '▾ ' : '▸ ') + 'Другие источники (' + count + ')').attr('aria-expanded', String(unknownShown));
    }
    function sourceMode() { return grouped && !!(recovery && recovery.voice); }
    // The voice this title is being watched in (Continue): its card leads, from the source that played it.
    function watchedVoice() {
      var item = recovery ? null : viewing(movie);
      var voice = item && item.kind === 'online' && item.online && sourceVoice(item.online, movie);
      var canon = voice ? canonVoice(voice) : null;
      return canon && canon.key ? {key: 'voice:' + canon.key, provider: item.online.provider, cursor: progressCursor(item.card, item.revision), label: canon.label, season: item.season || 0, episode: item.episode || 0, position: Number(item.position) || 0, duration: Number(item.duration) || 0} : null;
    }
    var mine = watchedVoice();
    function otherVoices() {
      if (!recovery || !active() || sync.scope() !== currentScope) return;
      recovery.voice = ''; recoveryText(); locked = false; order = []; shown = 20; last = null; scroll.reset(); updateSummary(); draw();
      if (ownList()) focus(true);
    }
    function matchLabel(tile, row) {
      tile.find('.homelab-common-match').toggleClass('hide', !recovery || !recovery.voice || voiceMatch(recovery.voice, row.identityVoice) !== 1);
    }
    function seasonTitle(value) { return value === 0 ? 'Спецвыпуски' : 'Сезон ' + value; }
    // Keep an explicit label for settings even when a season or quality is selected.
    function updateSummary() {
      var parts = [];
      if (tv) part.text(episodeLabel(selection.season, selection.episode));
      if (episodes) episodeText.text(part.text() + '  ▾');
      if (!recovery && kind !== 'all') parts.push(kind === 'torrent' ? 'Торренты' : 'Онлайн');
      if (q) parts.push(qualityLabel(q));
      if (subsOnly) parts.push('Субтитры');
      if (!grouped) parts.push('все источники');
      summaryText.text(['Параметры'].concat(parts).join(' · '));
    }
    // Keep episode positions stable until the user actually changes pages.
    function seasonEntry(season) { return Array.isArray(movie.seasons) ? movie.seasons.find(function (entry) { return entry && entry.season_number === season; }) : null; }
    var seasonJob = null, seasonRetry = null, seasonMenuReady = null, seasonAttempts = 0;
    function knownCount() {
      var entry = seasonEntry(selection.season);
      return entry && Number.isInteger(entry.episode_count) && entry.episode_count >= selection.episode ? Math.min(entry.episode_count, 999) : 0;
    }
    function cacheSeasons() {
      if (!tv || recovery) return;
      var now = Date.now();
      seasonCache = seasonCache.filter(function (item) { return item.scope === currentScope && item.until > now; });
      var cached = seasonCache.find(function (item) { return item.id === movie.id; });
      if (!knownCount()) {
        if (cached && !(movie.seasons && movie.seasons.length)) movie.seasons = cached.seasons;
        return;
      }
      var seasons = movie.seasons.filter(validSeason).map(function (entry) {
        return {season_number: entry.season_number, episode_count: entry.episode_count, name: entry.name};
      });
      if (cached) seasonCache.splice(seasonCache.indexOf(cached), 1);
      seasonCache.push({id: movie.id, scope: currentScope, until: now + 900000, seasons: seasons});
      if (seasonCache.length > 32) seasonCache.shift();
    }
    function validSeason(entry) {
      return entry && Number.isInteger(entry.season_number) && entry.season_number >= 0 && entry.season_number <= 9999;
    }
    // The card brings the seasons of TMDB: one of them may be several for Lampa and the sources.
    function checkSplit() {
      if (!tv || recovery || seasonJob || !Array.isArray(movie.seasons)) return;
      splitCard(movie, selection, function (data) {
        if (data === movie || dead || sync.scope() !== currentScope) return;
        movie.seasons = data.seasons; movie.number_of_seasons = data.number_of_seasons;
        cacheSeasons(); drawStrip();
        if (settingsOpen) { renderSettings(); focusSetting(); }
      });
    }
    function stopSeasons() {
      if (seasonJob) clearTimeout(seasonJob.timer);
      clearTimeout(seasonRetry);
      seasonRetry = seasonJob = seasonMenuReady = null;
    }
    function askSeasons(menu, force) {
      if (!tv || recovery || !active() || sync.scope() !== currentScope) return;
      if (menu) seasonMenuReady = menu;
      if (seasonJob || !menu && !force && (knownCount() || seasonAttempts >= 2)) return;
      clearTimeout(seasonRetry);
      var job = seasonJob = {};
      seasonAttempts++;
      function finish(data) {
        if (seasonJob !== job || !active() || sync.scope() !== currentScope) return;
        clearTimeout(job.timer); seasonJob = null;
        var seasons = data && +data.id === movie.id && Array.isArray(data.seasons) && data.seasons.filter(validSeason);
        if (seasons && seasons.length) {
          var previous = movie.seasons, hadCount = knownCount();
          movie.seasons = seasons;
          if (hadCount && !knownCount()) movie.seasons = previous;
          cacheSeasons();
          drawStrip();
          if (settingsOpen) { renderSettings(); focusSetting(); }
        }
        var ready = seasonMenuReady;
        seasonMenuReady = null;
        if (!knownCount() && seasonAttempts < 2) seasonRetry = setTimeout(askSeasons, 1500);
        if (ready) ready(movie);
      }
      job.timer = setTimeout(finish, 5000);
      var tmdb = L.Api.sources && L.Api.sources.tmdb;
      if (tmdb && typeof tmdb.get === 'function') tmdb.get('tv/' + movie.id, {}, function (data) { splitCard(data, selection, finish); }, function () { finish(); });
      else finish();
    }
    var narrowStrip = tv && !recovery && window.matchMedia && window.matchMedia('(max-width:600px)');
    function resizeStrip() {
      if (dead || !strip.hasClass('is-expanded')) return;
      if (last && last.homelabEpisode > 0) stripPage = last.homelabEpisode;
      drawStrip();
    }
    if (narrowStrip && narrowStrip.addListener) narrowStrip.addListener(resizeStrip);
    // Positive numbers identify episodes, negative numbers identify the season and page controls.
    function drawStrip(keep) {
      if (!tv || recovery) return;
      var count = knownCount(), limit = count || selection.episode;
      var size = (narrowStrip ? narrowStrip.matches : window.innerWidth <= 600) ? 10 : 20;
      var center = Math.min(stripPage || selection.episode, limit);
      var from = count ? Math.floor((center - 1) / size) * size + 1 : selection.episode, to = Math.min(limit, from + size - 1);
      var focused = keep || (last && strip[0].contains(last) ? last.homelabEpisode : 0), target = null;
      var top = $('<div class="homelab-common-eps-top"></div>'), grid = $('<div class="homelab-common-eps-grid"></div>');
      var seasonButton = button(seasonTitle(selection.season), 'homelab-common-season', function () { seasonMenu(); });
      seasonButton[0].homelabEpisode = -1;
      top.append(seasonButton);
      var counter = episodeLabel(selection.season, selection.episode) + (count ? ' из ' + count : ' · Количество серий уточняется');
      top.append($('<span class="homelab-common-eps-total"></span>').text(counter));
      if (count && from > 1) top.append(stripArrow('‹', from - 1, 'Предыдущие серии'));
      if (to < limit) top.append(stripArrow('›', to + 1, 'Следующие серии'));
      for (var ep = from; ep <= to; ep++) grid.append(episodeTile(ep, limit));
      strip.empty().removeClass('hide').append(top).append(grid);
      refreshEpisodeProgress();
      Array.prototype.forEach.call(strip[0].querySelectorAll('.selector'), function (node) { if (focused && node.homelabEpisode === focused) target = node; });
      if (focused && ownList()) {
        last = target || grid[0].querySelectorAll('.is-current')[0] || grid[0].querySelectorAll('.selector')[0] || seasonButton[0];
        focus(true);
      }
    }
    function collapseStrip() {
      seasonMenuReady = null;
      strip.removeClass('is-expanded');
      last = episodes[0]; focus(false);
    }
    function showEpisode(ep) {
      if (!active() || !strip.hasClass('is-expanded')) return;
      var tiles = strip[0].querySelectorAll('.homelab-common-ep');
      for (var i = 0; i < tiles.length; i++) {
        if (tiles[i].homelabEpisode === ep) return L.Controller.collectionFocus(tiles[i], root, true);
      }
      stripPage = ep;
      drawStrip(ep);
    }
    function stripArrow(text, ep, label) {
      var arrow = button(text, 'homelab-common-eps-arrow', function () { showEpisode(ep); }).attr('aria-label', label);
      arrow[0].homelabEpisode = text === '‹' ? -2 : -3;
      return arrow;
    }
    function seasonProgress() {
      var api = window.homelabContinue;
      if (api && typeof api.episodeProgress === 'function') return api.episodeProgress('tv_' + movie.id, selection.season);
      // Older sync bundles only know one viewing. Never infer earlier episodes.
      var seen = viewing(movie), episode = seen && (seen.advance || seen), result = {};
      if (episode && episode.season === selection.season && episode.episode > 0) {
        result[episode.episode] = seen.advance ? 100 : seen.duration > 0 ? 100 * seen.position / seen.duration : 0;
      }
      return result;
    }
    function refreshEpisodeProgress() {
      if (!tv || recovery) return;
      var progress = seasonProgress();
      Array.prototype.forEach.call(strip[0].querySelectorAll('.homelab-common-ep'), function (node) {
        var percent = progress[node.homelabEpisode] || 0;
        if (node.homelabPercent === percent) return;
        node.homelabPercent = percent;
        var tile = $(node), bar = node.querySelectorAll('.homelab-common-ep-bar')[0];
        tile.toggleClass('is-watched', percent >= 90);
        if (percent > 0 && percent < 90) {
          var fill = bar ? $(bar) : $('<span class="homelab-common-ep-bar"></span>').appendTo(tile);
          fill.css('width', Math.max(1, Math.round(percent)) + '%');
        } else if (bar) $(bar).remove();
      });
    }
    function episodeTile(ep, limit) {
      var cls = 'homelab-common-ep' + (ep === selection.episode ? ' is-current' : '');
      var tile = button(String(ep), cls, function () {
        if (!active()) return;
        if (strip.hasClass('is-expanded')) collapseStrip();
        if (ep === selection.episode) return;
        selection.episode = ep; untouched = true; restart();
      });
      tile[0].homelabEpisode = ep;
      tile[0].homelabLimit = limit;
      tile.attr('aria-label', 'Серия ' + ep).attr('aria-current', ep === selection.episode ? 'true' : 'false');
      return tile;
    }
    function seasonMenu(preferred) {
      var token = ++uiIntent, marked = Number.isInteger(preferred) ? preferred : selection.season;
      function complete(data) {
        if (!active() || token !== uiIntent || !ownList() || sync.scope() !== currentScope) return;
        var seasons = data && Array.isArray(data.seasons) ? data.seasons : [];
        var values = seasons.filter(validSeason).map(function (entry) {
          return {title: entry.name || seasonTitle(entry.season_number), value: entry.season_number, selected: entry.season_number === marked};
        });
        if (!values.length) return L.Noty.show('Не удалось получить список сезонов');
        movie.seasons = seasons;
        choose('Сезон', values, function (value) { selection.season = value.value; selection.episode = 1; untouched = true; restart(); });
      }
      if (Array.isArray(movie.seasons) && movie.seasons.length) return complete(movie);
      askSeasons(complete);
    }
    // The list of a season picked in the panel but not yet searched: choosing an episode applies both.
    function episodeMenu(wanted) {
      var season = wanted ? wanted.season : selection.season, marked = wanted ? wanted.episode : selection.episode, token = ++uiIntent, from = selection.season;
      L.Api.sources.tmdb.get('tv/' + movie.id + '/season/' + season, {}, function (data) {
        if (!active() || token !== uiIntent || from !== selection.season || !ownList() || sync.scope() !== currentScope) return;
        choose('Серия', (data.episodes || []).map(function (episode) { return {title: episodeLabel(season, episode.episode_number) + (episode.name ? ' · ' + episode.name : ''), value: episode.episode_number, selected: episode.episode_number === marked}; }), function (value) { selection.season = season; selection.episode = value.value; untouched = true; restart(); });
      }, function () { if (active()) L.Noty.show('Не удалось получить список серий'); });
    }
    // ── Parameters and extended filters ──
    var SETTINGS = 'homelab_common_settings', panel = $('<div class="homelab-common-settings hide"></div>'), panelList = $('<div class="homelab-common-settings-list"></div>');
    var settingsOpen = false, settingIndex = 0, settingRows = [], pending = null;
    panel.append($('<div class="homelab-common-settings-title"></div>').text('Параметры')).append(panelList)
      .append($('<div class="homelab-common-settings-hint"></div>').text('↑↓ выбор · ←→ значение · ОК — список · Назад — закрыть'));
    root.append(panel);
    // A click (mouse, touch) outside the panel closes it, as Back does; the click that opened it (on the chip) bubbles here too.
    root.on('click', function (event) {
      if (picking && event && event.target && !detail[0].contains(event.target)) stopPick();
      if (settingsOpen && event && event.target && !panel[0].contains(event.target) && !summary[0].contains(event.target)) closeSettings();
    });
    function seasonList() {
      var known = Array.isArray(movie.seasons) ? movie.seasons.map(function (entry) { return entry && entry.season_number; }).filter(function (value) { return Number.isInteger(value) && value >= 0 && value <= 9999; }) : [];
      if (!known.length && Number.isInteger(movie.number_of_seasons) && movie.number_of_seasons > 0) for (var i = 1; i <= Math.min(movie.number_of_seasons, 999); i++) known.push(i);
      if (known.indexOf(pending.season) < 0) known.push(pending.season);
      return known.sort(function (a, b) { return a - b; });
    }
    function episodeList() {
      var entry = Array.isArray(movie.seasons) && movie.seasons.find(function (value) { return value && value.season_number === pending.season; }), count = entry && Number.isInteger(entry.episode_count) ? Math.min(entry.episode_count, 999) : 0, list = [];
      for (var i = 1; i <= count; i++) list.push(i);
      if (list.indexOf(pending.episode) < 0) list.push(pending.episode);
      return list.sort(function (a, b) { return a - b; });
    }
    function reorder() { recommendation = ''; hoveredKey = ''; shown = 20; torrentsFirst = false; locked = false; order = []; scroll.reset(); }
    function settingEntries() {
      var list = [];
      if (tv && !recovery) {
        list.push({label: 'Сезон', values: seasonList().map(function (value) { return {value: value, title: seasonTitle(value)}; }), current: pending.season,
          set: function (value) { pending.season = value; pending.episode = 1; }, enter: function (wanted) { seasonMenu(wanted.season); }, edge: true});
        list.push({label: 'Серия', values: episodeList().map(function (value) { return {value: value, title: episodeLabel(pending.season, value)}; }), current: pending.episode,
          set: function (value) { pending.episode = value; }, enter: episodeMenu, edge: true});
      }
      list.push({label: 'Что искать', values: [['all', 'Всё'], ['online', 'Онлайн'], ['torrent', 'Торренты']].filter(function (value) { return !recovery || value[0] !== 'torrent'; }).map(function (value) { return {value: value[0], title: value[1]}; }),
        current: kind, set: function (value) { kind = value; reorder(); }});
      list.push({label: 'Качество', values: [0, 2160, 1080, 720].map(function (value) { return {value: value, title: value ? qualityLabel(value) : 'Любое'}; }),
        current: q, set: function (value) { q = value; if (!recovery) pref = preferences({quality: value}); reorder(); }});
      list.push({label: 'Показывать', values: [{value: true, title: 'По озвучкам'}, {value: false, title: 'Все источники'}], current: grouped,
        set: function (value) { grouped = value; resetList(); }});
      list.push({label: 'Субтитры', values: [{value: false, title: 'Неважно'}, {value: true, title: 'Только с субтитрами'}], current: subsOnly,
        set: function (value) { subsOnly = value; if (!recovery) pref = preferences({subs: value}); reorder(); }});
      if (!recovery) list.push({label: 'Проверять раздачи', note: 'При раскрытии раздела TorrServer подключится максимум к трём раздачам',
        values: [{value: false, title: 'Нет'}, {value: true, title: 'Да'}], current: autoVoices(), set: autoVoices});
      if (recovery && recovery.voice) list.push({button: 'Другие озвучки', enter: otherVoices});
      list.push({button: 'Обновить поиск', refresh: true});
      return list;
    }
    function currentIndex(entry) { for (var i = 0; i < entry.values.length; i++) if (entry.values[i].value === entry.current) return i; return 0; }
    function renderSettings() {
      settingRows = settingEntries(); settingIndex = Math.max(0, Math.min(settingIndex, settingRows.length - 1)); panelList.empty();
      settingRows.forEach(function (entry, index) {
        var row = $('<div class="selector homelab-common-setting' + (entry.button ? ' is-button' : '') + '"></div>');
        if (entry.button) row.text(entry.button);
        else {
          var values = $('<div class="homelab-common-setting-values"></div>'), at = currentIndex(entry), from = entry.values.length > 5 ? Math.max(0, Math.min(at - 2, entry.values.length - 5)) : 0;
          entry.values.slice(from, from + 5).forEach(function (value, offset) {
            // A tap on a value picks it; the row's own OK still steps or opens the full list.
            values.append($('<span class="homelab-common-setting-value' + (from + offset === at ? ' selected' : '') + '"></span>').text(value.title).on('click', function (event) {
              event.stopPropagation(); settingIndex = index;
              if (value.value === entry.current) return;
              entry.set(value.value); updateSummary(); draw(); renderSettings(); focusSetting();
            }));
          });
          if (from + 5 < entry.values.length) values.append($('<span class="homelab-common-setting-more"></span>').text('…'));
          row.append($('<div class="homelab-common-setting-label"></div>').text(entry.label)).append(values);
          if (entry.note) row.append($('<div class="homelab-common-setting-note"></div>').text(entry.note));
        }
        row.on('hover:focus', function () { settingIndex = index; }).on('hover:enter', function () { settingIndex = index; activateSetting(); });
        entry.node = row; panelList.append(row);
      });
    }
    function focusSetting() {
      var entry = settingRows[settingIndex];
      if (!entry) return;
      L.Controller.collectionSet(panel, false, true); L.Controller.collectionFocus(entry.node[0], panel, true);
      var box = panelList[0], top = entry.node[0].offsetTop, bottom = top + entry.node[0].offsetHeight;
      if (top < box.scrollTop) box.scrollTop = top;
      else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
    }
    function stepSetting(direction, closes) {
      var entry = settingRows[settingIndex];
      if (!entry) return;
      var next = entry.values ? currentIndex(entry) + direction : -1;
      if (!entry.values || next < 0 || next >= entry.values.length) { if (closes && !entry.edge) closeSettings(); return; }
      entry.set(entry.values[next].value); updateSummary(); draw(); renderSettings(); focusSetting();
    }
    // OK on a value row: the full list where there is one (seasons, episodes), else the next value.
    function activateSetting() {
      var entry = settingRows[settingIndex];
      if (!entry) return;
      if (entry.refresh) { closeSettings(false, true); if (!search.rows.length) untouched = true; restart(true); return; }
      if (entry.enter) { var wanted = pending; closeSettings(true); entry.enter(wanted); return; }
      var next = (currentIndex(entry) + 1) % entry.values.length;
      entry.set(entry.values[next].value); updateSummary(); draw(); renderSettings(); focusSetting();
    }
    function openSettings() {
      if (!active() || settingsOpen || picking) return;
      touch(); settingsOpen = true; pending = {season: selection.season, episode: selection.episode}; settingIndex = 0;
      panel.removeClass('hide'); root.addClass('is-settings'); renderSettings();
      L.Controller.toggle(SETTINGS);
    }
    // Closing applies a changed episode; discard drops it (a full season or episode list replaces it).
    // quiet: apply the episode but leave the search to the caller.
    function closeSettings(discard, quiet) {
      if (!settingsOpen) return;
      var wanted = pending; settingsOpen = false; pending = null; panel.addClass('hide'); root.removeClass('is-settings');
      if (!discard && wanted && (wanted.season !== selection.season || wanted.episode !== selection.episode)) {
        selection.season = wanted.season; selection.episode = wanted.episode; untouched = true;
        if (!quiet) restart();
      }
      // A filter change may have removed the focused card: return to the top of the list, not the header.
      if (!last || !inList(last) || !visibleNode(last)) last = listNodes()[0] || last;
      if (active()) L.Controller.toggle('content');
    }
    function openNative(row, item) {
      var point = resumePoint(item), title = movie.name || movie.title;
      if (!recovery && !browsing) {
        var saved = viewing(movie);
        point = selectedEpisode(saved) && saved.online && saved.online.provider === row.provider ? browsePoint(saved, movie, progressCursor(saved.card, saved.revision)) : null;
      }
      var menu = {scope: currentScope, provider: row.provider, card: (tv ? 'tv_' : 'movie_') + movie.id,
        season: selection.season, episode: selection.episode, linked: browsing ? linked : !!point && !recovery,
        observed: point && point.observed, position: point && point.position, duration: point && point.duration, cursor: point && point.cursor};
      // Some providers expose only their own picker, with no episode identifiers.
      if (tv) L.Noty.show('Выберите ' + episodeLabel(menu.season, menu.episode) + ' в источнике');
      else if (!row.native) L.Noty.show('Выберите озвучку в источнике');
      pushPicker({component: 'lampac', movie: Object.assign({}, movie, {title: title}), title: 'Онлайн', search: title, search_one: title,
        search_two: movie.original_title || movie.original_name, page: 1, lampac_custom_select: row.provider}, {homelab_provider: menu});
    }
    // A user may seek backwards or switch provider without closing this screen.
    // Time, duration and the write predecessor always come from the same viewing.
    function selectedEpisode(point) {
      return point && (!tv || point.season === selection.season && point.episode === selection.episode);
    }
    function refreshPoint() {
      if (!browsing || !active() || currentScope !== sync.scope()) return;
      var api = window.homelabContinue, key = (tv ? 'tv_' : 'movie_') + movie.id;
      var entry = api && typeof api.find === 'function' ? api.find(key) : viewing(movie);
      if (entry && entry.card === key && selectedEpisode(entry)) {
        if (selectedEpisode(start) && start.observed && entry.observed && entry.observed < start.observed) return;
        start = browsePoint(entry, movie, progressCursor(key, entry.revision));
        linked = true;
      } else if (linked) {
        // Finished, dismissed, or superseded by another episode while away.
        start = null;
        linked = false;
      }
    }
    function resumePoint(item) {
      if (recovery) return recovery;
      if (browsing) return selectedEpisode(start) ? start : null;
      if (!item || !item.mine || !mine || !(mine.position > 30) || !Number.isFinite(mine.position)) return null;
      if (tv && (mine.season !== selection.season || mine.episode !== selection.episode)) return null;
      var point = {scope: currentScope, position: mine.position, duration: mine.duration};
      if (mine.cursor) point.cursor = mine.cursor;
      return point;
    }
    function open(row, item) {
      if (!active() || sync.scope() !== currentScope) return;
      refreshPoint();
      // Another voice is a choice made in the "Другие озвучки" fold (or after clearing the voice); the failed provider never is.
      if (recovery && (row.native || row.kind !== 'online' || row.provider === recovery.excludeProvider || recovery.voice && !sourceMode() && !voiceMatch(recovery.voice, row.identityVoice))) return;
      // Online handoffs push an activity, whose pause() cancels the search; a refused handoff keeps it running.
      if (row.kind === 'torrent') {
        cancel(); draw();
        var release = Object.assign({}, row.release, {title: row.release.Title, poster: movie.img || (movie.poster_path ? L.Api.img(movie.poster_path) : '')});
        var cursor = progressCursor((tv ? 'tv_' : 'movie_') + movie.id);
        var point = start && resumePoint(item);
        clearTorrentSelection();
        var operation = torrentSelection = {owner: object, scope: currentScope, cursor: point && point.cursor || cursor, point: point,
          tv: tv, season: selection.season, episode: selection.episode, voiceKey: item.torrentVoice && item.torrentVoice.key || '', hash: magnetKey(voiceLink(release))};
        L.Torrent.back(function () {
          if (torrentSelection !== operation) return;
          clearTorrentSelection();
          if (active()) self.start();
        });
        launchTorrent(operation, release, movie);
      } else if (row.native || !directIdentity(row, tv)) {
        // The bridge only accepts bounded identities; open the provider natively rather than claim it is loading.
        openNative(row, item);
      } else if (!window.HomelabOnlineResume || !window.HomelabOnlineResume.select(row, movie, selection, q || recovery && recovery.quality, resumePoint(item))) {
        L.Noty.show('Онлайн-источник ещё загружается. Повторите выбор');
      }
    }
    function rowSubtitles(row) {
      if (row.subtitles !== undefined) return row.subtitles;
      if (row.release && !row.described) row.described = describeRelease(row.release);
      return row.described && row.described.subtitles || null;
    }
    function hasSubtitles(row, voice) {
      return !!rowSubtitles(row) || labelsFor(row, voice).some(function (label) { return label.subs; });
    }
    // File-level subtitles are shared. Label-level qualifiers only apply to the selected voice.
    function subtitleLanguagesOf(rows, voice) {
      var langs = [], found = false;
      function add(value) {
        found = true;
        (value || '').split(' · ').forEach(function (lang) { if (lang && langs.indexOf(lang) < 0) langs.push(lang); });
      }
      rows.forEach(function (row) {
        var subtitles = rowSubtitles(row);
        if (subtitles) add(subtitles.langs);
        labelsFor(row, voice).forEach(function (label) { if (label.subs) add(label.subLang); });
      });
      return found ? langs.join(' · ') : null;
    }
    function subtitleNote(row, voice) {
      var langs = subtitleLanguagesOf([row], voice);
      return langs === null ? '' : 'субтитры' + (langs ? ' ' + langs : '');
    }
    function qualityClass(value) { return value >= 2160 ? 'is-uhd' : value >= 1080 ? 'is-hd' : value ? 'is-sd' : 'is-none'; }
    function gigabytes(release) { var size = Number(release.Size || release.size); return size > 0 ? (size / 1073741824).toFixed(1).replace('.', ',') + ' ГБ' : ''; }
    // Lampa starts an online stream in the profile's default quality when the source lists it, else in the best one.
    // Without an explicit quality that is the picture to announce; a complete list without the default proves the best plays.
    function playedHeight(row) {
      var best = row.qualities[0] || 0, usual = parseInt(L.Storage.field('video_quality_default'), 10);
      if (row.kind !== 'online' || q || recovery && recovery.quality || !(usual >= 360) || usual >= best) return best;
      return (row.available || row.qualities).indexOf(usual) >= 0 || !row.listed ? usual : best;
    }
    function betterNote(row) { return playedHeight(row) < (row.qualities[0] || 0) ? 'есть ' + qualityLabel(row.qualities[0]) : ''; }
    // What a card shows; the signature lets draw() skip unchanged cards instead of rebuilding them.
    function view(item, hero) {
      var row = item.best, count = item.rows.length, best = row.qualities[0] || 0, played = playedHeight(row), better = row.unavailable ? '' : betterNote(row);
      if (item.key === 'native') {
        var names = item.rows.map(function (entry) { return entry.providerName; }).filter(function (name, index, all) { return all.indexOf(name) === index; });
        var nativeModel = {voice: 'Открыть в источниках', details: plural(names.length, SOURCES) + ': ' + names.slice(0, 4).join(', ') + (names.length > 4 ? '…' : '') + ' · выбор внутри источника',
          badges: [], cls: 'is-native', note: '', quality: '', qcls: 'is-none'};
        nativeModel.sig = [nativeModel.voice, nativeModel.details].join('|');
        return nativeModel;
      }
      if (item.nativeOne) {
        var oneModel = {voice: row.providerName, details: row.voice === 'Выбрать в источнике' ? 'Выбрать озвучку' : row.voice, badges: [], cls: 'is-native', note: '', quality: '', qcls: 'is-none'};
        oneModel.sig = ['one', oneModel.voice, oneModel.details].join('|');
        return oneModel;
      }
      if (item.source) {
        var sourceModel = {voice: sourceName(row), badges: [], cls: 'is-online is-source', note: ''};
        sourceModel.details = [shownVoice(row), row.unavailable ? 'Не отдаёт видео' : !best ? 'Качество уточняется' : better].filter(Boolean).join(' · ');
        var sourceLangs = subtitleLanguagesOf([row]);
        if (sourceLangs !== null) sourceModel.badges.push([sourceLangs || 'субтитры', 'is-subs']);
        if (row.unavailable) { sourceModel.quality = 'нет видео'; sourceModel.qcls = 'is-off'; sourceModel.cls += ' is-unavailable'; }
        else if (best) { sourceModel.quality = qualityLabel(played); sourceModel.qcls = qualityClass(played); }
        else { sourceModel.quality = '—'; sourceModel.qcls = 'is-none'; }
        sourceModel.cls += ' has-' + sourceModel.qcls.slice(3);
        if (!row.unavailable && best) sourceModel.note = row.verified === 'play' ? 'по просмотру' : row.measured ? 'проверено' : row.doubtful ? 'заявлено, не проверено' : 'заявлено';
        sourceModel.measured = !!row.measured;
        return finishModel(sourceModel, item, hero);
      }
      var voice = !grouped ? (row.release ? row.voice : studioFirst(row.voice)) : row.kind === 'torrent' ? (item.torrentVoice && studioFirst(item.torrentVoice.label) || (byRelease ? row.release.Title : row.voice)) : shownVoice(row) || row.voice;
      if (voice === UNNAMED) voice = row.providerName;
      var label = item.torrentVoice || (!row.release && row.canon);
      if (grouped && label && label.subs && label.studio && STUDIOS[label.studio]) voice += ' · Субтитры' + (label.subLang ? ' ' + label.subLang : '');
      var langs = subtitleLanguagesOf(item.rows, item.torrentVoice);
      var model = {voice: voice, badges: [], cls: row.kind === 'torrent' ? 'is-torrent' : 'is-online', note: ''};
      model.details = (row.identityVoice === UNNAMED ? 'Озвучка не указана' : row.providerName) + ' · ' + (count > 1 ? 'ещё ' + plural(count - 1, row.kind === 'torrent' ? ['раздача', 'раздачи', 'раздач'] : item.key.indexOf('unnamed:') === 0 ? ['видео', 'видео', 'видео'] : SOURCES) : row.kind === 'torrent' ? 'Торрент' : 'Онлайн');
      if (row.release) {
        var described = row.described || (row.described = describeRelease(row.release)), size = gigabytes(row.release), seeds = Number(row.release.Seeders);
        if (Number.isFinite(seeds)) model.badges.push([plural(seeds, ['сид', 'сида', 'сидов']), seeds >= MIN_SEEDS ? 'is-seeds' : 'is-dead']);
        if (size) model.badges.push([size, '']);
        if (described.codec) model.badges.push([described.codec, '']);
        if (described.languages) model.badges.push([described.languages, '']);
        if (byRelease) model.details = described.title + ' · ' + row.providerName;
        else if (described.voices.length > 1 && item.torrentVoice) {
          var others = releaseLabels(row).filter(function (label) { return label.key !== item.torrentVoice.key; }).map(function (label) { return studioFirst(label.label); });
          if (others.length) model.details += ' · ' + others.slice(0, 2).join(', ');
        }
        if (tv) model.details += ' · Выбор серии в раздаче';
        if (row.voiceProbe === 'pending') model.details = 'Определяю озвучки…';
        else if (row.voiceProbe === 'failed') model.details = 'Не удалось определить озвучки · Можно повторить';
        else if (row.voiceProbe === 'done' && !described.voices.length) model.details = 'Названия озвучек не найдены';
        else if (!described.voices.length && canReadVoices(row)) model.details = 'Можно определить озвучки · ' + model.details;
      } else if (row.unavailable) model.details += ' · Не отдаёт видео';
      else if (!best) model.details += row.native ? ' · Качество неизвестно · Открыть источник' : ' · Качество уточняется';
      else if (better) model.details += ' · ' + better;
      // Subtitle tracks (an online file, a release's streams or title), or a subtitled voice: the CC mark carries the word.
      if (langs !== null) model.badges.push([langs || 'субтитры', 'is-subs']);
      if (row.unavailable) { model.quality = 'нет видео'; model.qcls = 'is-off'; model.cls += ' is-unavailable'; }
      else if (best) { model.quality = qualityLabel(played); model.qcls = qualityClass(played); }
      else { model.quality = '—'; model.qcls = 'is-none'; }
      model.cls += ' has-' + model.qcls.slice(3);
      if (!row.unavailable && best && row.kind === 'online') {
        model.note = row.verified === 'play' ? 'по просмотру' : row.measured ? 'проверено' : row.doubtful ? 'заявлено, не проверено' : 'заявлено';
        // The source said more than its stream has.
        if (row.measured && row.claimed > best) model.note += ' · заявлено ' + qualityLabel(row.claimed);
      }
      model.measured = !!row.measured;
      if (item.mine) model.cls += ' is-mine';
      return finishModel(model, item, hero);
    }
    // OK plays the best source of a named voice. Only a card with nothing definite to play opens its list:
    // unnamed uploads, twin files, an identity the bridge refuses, or no source with video.
    function choiceLabel(item) {
      var row = item.best;
      if (!grouped || item.source || row.native || row.release) return '';
      return unnamedOnline(row) || row.unavailable || !directIdentity(row, tv) || row.match && row.match.requireUrl ? 'Выбрать источник' : '';
    }
    function technicalDetails(row, voice) {
      var details = [row.soundWarning, row.release && voiceTech(row.release.Title).format];
      labelsFor(row, voice).forEach(function (label) { details.push(label.warning, label.format); });
      return details.filter(function (value, index) { return value && details.indexOf(value) === index; }).join(' · ');
    }
    function primaryAction(item, point) {
      // A release opens Lampa's file list, so it does not promise playback.
      return choiceLabel(item) || (item.best.release ? 'Открыть раздачу' : point && point.position > 0 ? 'Продолжить' : 'Смотреть');
    }
    function finishModel(model, item, hero) {
      var tech = technicalDetails(item.best, item.torrentVoice);
      if (tech) model.badges.unshift([tech, soundPenalty(rankedRow(item.best, item.torrentVoice)) ? 'is-warn' : '']);
      model.choice = choiceLabel(item);
      if (hero) {
        model.cls += ' is-hero';
        var point = resumePoint(item), at = point && point.position, duration = point && point.duration;
        model.action = primaryAction(item, point);
        if (at > 0) {
          model.time = L.Utils.secondsToTime(at).replace(/^00:/, '');
          if (duration > at) {
            model.time += ' · Осталось ' + Math.ceil((duration - at) / 60) + ' мин';
            model.progress = Math.max(1, Math.round(at / duration * 100));
          }
        }
      }
      model.sig = [model.voice, model.details, model.quality, model.qcls, model.note, model.measured, model.cls, model.badges.join(','), model.action, model.time, model.progress].join('|');
      return model;
    }
    function fill(tile, model) {
      if (tile.data('sig') === model.sig) return;
      tile.data('sig', model.sig);
      // Swap only the modifier classes so Lampa's own focus class survives.
      tile.removeClass(tile.data('cls') || '').addClass(model.cls).data('cls', model.cls);
      tile.find('.homelab-common-action').text(model.action || '');
      tile.find('.homelab-common-action-icon').html(model.choice ? '<svg viewBox="0 0 24 24"><path stroke="currentColor" stroke-width="2" d="M2 5h3m3 0h14M2 12h3m3 0h14M2 19h3m3 0h14"/></svg>' : PLAY);
      tile.attr('aria-label', [model.voice, model.action || model.choice].filter(Boolean).join(' · '));
      tile.find('.homelab-common-time').text(model.time || '').toggleClass('hide', !model.time);
      tile.find('.homelab-common-progress').toggleClass('hide', !model.progress).find('.homelab-common-progress-fill').css('width', (model.progress || 0) + '%');
      tile.find('.homelab-common-voice').text(model.voice);
      tile.find('.homelab-common-details').text(model.details);
      var badges = tile.find('.homelab-common-badges').empty().toggleClass('hide', !model.badges.length);
      model.badges.forEach(function (badge) { badges.append($('<span class="homelab-common-badge ' + badge[1] + '"></span>').text(badge[0])); });
      var badge = tile.find('.homelab-common-q'); badge.removeClass(badge.data('cls') || '').addClass(model.qcls).data('cls', model.qcls).text(model.quality);
      var note = tile.find('.homelab-common-q-note').toggleClass('hide', !model.note).toggleClass('is-measured', !!model.measured).empty();
      if (model.measured) note.append($('<span class="homelab-common-check"></span>').html(CHECK));
      if (model.note) note.append($('<span></span>').text(model.note));
    }
    function rowIcon() {
      return $('<div class="homelab-common-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 10v4m4-8v12m5-15v18m5-13v8m4-6v4"/><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg></div>');
    }
    function card(key) {
      var tile = $('<div class="selector homelab-common-result"></div>'), text = $('<div class="homelab-common-text"></div>'), side = $('<div class="homelab-common-quality"></div>');
      var play = $('<div class="homelab-common-play"></div>').append($('<span class="homelab-common-action-icon"></span>')).append($('<span class="homelab-common-action"></span>'));
      text.append($('<div class="homelab-common-name"></div>').append($('<span class="homelab-common-voice"></span>')).append($('<span class="homelab-common-tag">ваша</span>')))
        .append($('<div class="homelab-common-line"></div>').append($('<span class="homelab-common-details"></span>')).append($('<span class="homelab-common-badges hide"></span>')));
      side.append($('<div class="homelab-common-q"></div>')).append($('<div class="homelab-common-q-note hide"></div>'));
      // The play action and its adjacent source information share a single remote focus.
      function disclose(event) {
        event.stopPropagation();
        if (picking || settingsOpen || !active() || !models[key]) return;
        last = tile[0];
        if (models[key].nativeOne) { touch(); open(models[key].best, models[key]); }
        else startPick();
      }
      var arrow = $('<span class="homelab-common-disclosure" role="button" aria-label="Источники">›</span>').on('click', disclose);
      var meta = $('<div class="homelab-common-meta"></div>').on('click', function (event) {
        if (heroBox[0].contains(tile[0])) disclose(event);
      });
      meta.append(text.append(side).append(arrow))
        .append($('<div class="homelab-common-progress hide"></div>').append($('<div class="homelab-common-progress-fill"></div>')))
        .append($('<div class="homelab-common-time hide"></div>'))
        .append($('<div class="homelab-common-match hide"></div>').text('Та же студия · проверьте версию'));
      tile.append(play).append(rowIcon()).append(meta);
      tile.on('hover:focus', function () {
        last = this; if (!restoringFocus) { hoveredKey = ''; locked = true; if (body[0].contains(this)) scroll.update(this, true); else scroll.reset(); }
        strip.removeClass('is-expanded');
        showHints(models[key]);
      })
        .on('hover:hover hover:touch', function () { locked = true; touch(); hoveredKey = key; })
        .on('mouseleave', function () { if (hoveredKey === key) hoveredKey = ''; })
        .on('hover:enter', function () {
          var item = models[key];
          if (!item || picking || settingsOpen || !active()) return;
          touch(); last = tile[0];
          if (choiceLabel(item) || key === 'native') startPick();
          else open(item.best, item);
        })
        .on('hover:long', function () { touch(); if (models[key]) sourceMenu(models[key]); });
      return tile;
    }
    // One source of a card, as the detail panel and the source menu name it.
    function shownVoice(row) { return studioFirst(row.canon && row.canon.label || row.identityVoice); }
    function sourceName(entry) {
      if (entry.release || entry.native) return entry.providerName;
      // What sets this source's track apart within the card: «Дублированный HDrezka» under HDRezka reads «Дублированный».
      var identity = entry.canon && entry.canon.label || entry.identityVoice || '';
      var type = TYPES.find(function (pair) { return pair[0] === identity; });
      // Match whole aliases, never a prefix such as «Оригинал» in «Оригинальный».
      // Keep edition tags and track numbers. Resolution has its own column.
      var voice = String(entry.voice || '').replace(/[\s·,|()[\]\-–]+/g, ' ').trim();
      var label = identity.replace(/[\s·,|()[\]\-–]+/g, ' ').trim();
      var at = (' ' + voice + ' ').toLowerCase().indexOf(' ' + label.toLowerCase() + ' ');
      if (label && at >= 0) voice = voice.slice(0, at) + ' ' + voice.slice(at + label.length);
      var extra = voice.split(' ').filter(function (word) {
        return word && !(type && type[1].test(word.toLowerCase())) && !/^(?:\d{3,4}[pi]|4[kк])$/i.test(word);
      }).join(' ');
      return entry.providerName + (extra ? ' · ' + extra : '');
    }
    // A compact label must not make two files of one provider indistinguishable.
    function sourceNames(rows) {
      function repeated(names) { return names.map(function (name) { return names.indexOf(name) !== names.lastIndexOf(name); }); }
      var names = rows.map(sourceName), twins = repeated(names);
      var full = rows.map(function (row) { return row.providerName + ' · ' + studioFirst(row.voice); }), same = repeated(full);
      return names.map(function (name, index) {
        return !twins[index] ? name : same[index] ? rows[index].providerName + ' · ' + rows[index].voice : full[index];
      });
    }
    function rowLine(row) {
      if (row.unavailable) return 'Не отдаёт видео';
      if (row.native) return 'Открыть в источнике';
      var note = subtitleNote(row), subtitles = note ? ' · ' + note : '';
      if (!row.qualities.length) return 'Качество уточняется' + subtitles;
      return (betterNote(row) ? qualityLabel(playedHeight(row)) + ' · ' + betterNote(row) : row.qualities.map(qualityLabel).join(' / ')) + (row.kind === 'online' ? (row.verified === 'play' ? ' · по просмотру' : row.measured ? ' · проверено' : ' · заявлено') + (row.measured && row.claimed > (row.qualities[0] || 0) ? ' (заявлено ' + qualityLabel(row.claimed) + ')' : '') : '') + subtitles;
    }
    function releaseLine(entry, voice) {
      var seeds = Number(entry.release.Seeders);
      return [entry.qualities.length ? qualityLabel(entry.qualities[0]) : '', Number.isFinite(seeds) ? plural(seeds, ['сид', 'сида', 'сидов']) : '', gigabytes(entry.release), technicalDetails(entry, voice), voice ? voice.label : entry.described.voices.join(', '), subtitleNote(entry, voice), entry.providerName].filter(Boolean).join(' · ');
    }
    // ── Detail panel: the focused card's sources and how far their quality can be trusted ──
    function verdict(item) {
      var row = item.best, best = row.unavailable ? 0 : row.qualities[0] || 0;
      if (row.unavailable) return ['is-bad', 'Источник не отдаёт видео'];
      if (row.measured && row.claimed > best) return ['is-warn', 'Заявлено ' + qualityLabel(row.claimed) + ', поток ' + qualityLabel(best)];
      if (row.verified === 'play') return ['is-ok', '✓ Подтверждено просмотром'];
      if (row.measured) return ['is-ok', '✓ Проверено по потоку'];
      if (best) return ['', row.doubtful ? 'Заявлено источником, который часто завышает' : 'Заявлено источником, ещё не проверено'];
      return ['', 'Качество уточняется'];
    }
    function sourceValue(entry) {
      if (entry.unavailable) return ['is-bad', 'нет видео'];
      if (entry.native) return ['', 'выбор в источнике'];
      if (entry.release) { var seeds = Number(entry.release.Seeders); return [Number.isFinite(seeds) && seeds < MIN_SEEDS ? 'is-bad' : '', [entry.qualities.length ? qualityLabel(entry.qualities[0]) : '', Number.isFinite(seeds) ? plural(seeds, ['сид', 'сида', 'сидов']) : '', gigabytes(entry.release)].filter(Boolean).join(' · ')]; }
      var best = entry.qualities[0] || 0;
      if (!best) return ['', 'уточняется'];
      if (entry.measured && entry.claimed > best) return ['is-warn', [qualityLabel(playedHeight(entry)), betterNote(entry)].filter(Boolean).join(' · ') + ' · заявлено ' + qualityLabel(entry.claimed)];
      return [entry.measured ? 'is-ok' : '', [qualityLabel(playedHeight(entry)), betterNote(entry)].filter(Boolean).join(' · ') + (entry.verified === 'play' ? ' · по просмотру' : entry.measured ? ' · проверено' : ' · заявлено')];
    }
    function showHints(item, action) {
      var row = item && item.best;
      var choice = row && choiceLabel(item);
      var point = row && resumePoint(item);
      var ok = action || choice || (!row ? 'Выбрать' : row.native ? 'Открыть источник' : primaryAction(item, point));
      var right = !row ? '' : choice || (row.native || !grouped ? 'Подробнее' : row.release ? 'Раздачи' : 'Источники');
      var key = ok + right;
      if (hint.data('keys') === key) return;
      hint.data('keys', key).empty();
      function addKey(label, text) {
        hint.append($('<kbd></kbd>').text(label)).append($('<span></span>').text(text));
      }
      if (right === ok) {
        hint.append($('<kbd></kbd>').text('ОК'));
        addKey('→', right);
      } else {
        addKey('ОК', ok);
        if (right) addKey('→', right);
      }
      addKey('↑↓', 'Выбор');
    }
    function sourceDetails(entry) {
      var stats = entry.rating, parts = [], available = entry.available || entry.qualities;
      if (localPenalty(entry)) parts.push('Недавняя ошибка на этом устройстве');
      var tech = technicalDetails(entry); if (tech) parts.push(tech);
      if (available.length) parts.push('Доступно ' + available.map(qualityLabel).join(' / '));
      if (stats) {
        var score = reliability(entry), errors = stats.errors || {};
        if (!stats.neutral) parts.push('Надёжность ' + (score > 0 ? '+' : '') + score);
        if (stats.total) {
          parts.push('Успешно ' + stats.successes + '/' + stats.total);
          if (stats.startupMs != null) parts.push('Старт ' + (stats.startupMs / 1000).toFixed(1).replace('.', ',') + ' с');
          if (stats.stalls) parts.push('Остановок ' + stats.stalls);
          if (errors.source) parts.push('Ошибок источника ' + errors.source);
          if (stats.at) parts.push('Последняя проверка ' + new Date(stats.at).toLocaleDateString('ru-RU'));
        }
        if (errors.decode) parts.push('Ошибок декодирования ' + errors.decode);
      }
      return parts.join(' · ');
    }
    function showDetail(item, state, names) {
      var row = item.best, model = view(item, false);
      var said = verdict(item), langs = subtitleLanguagesOf(item.rows);
      var subs = langs !== null ? langs || 'есть' : '';
      var kindLabel = item.source ? shownVoice(row) : 'Онлайн · ' + plural(item.rows.length, SOURCES);
      var stamp = JSON.stringify([model.qcls, model.quality, model.voice, kindLabel, said, subs, row.key,
        item.rows.map(function (entry, index) { return [entry.key, entry.match && entry.match.url, names[index], sourceValue(entry), sourceDetails(entry)]; })]);
      if (state.stamp === stamp) return null;
      state.stamp = stamp;
      detail.empty().removeClass('hide');
      var top = $('<div class="homelab-common-detail-top"></div>'), named = $('<div class="homelab-common-detail-name"></div>');
      state.ring = $('<div class="homelab-common-ring"></div>');
      top.append(state.ring);
      named.append($('<div class="homelab-common-detail-voice"></div>').text(model.voice));
      named.append($('<div class="homelab-common-detail-kind"></div>').text(kindLabel));
      detail.append(top.append(named));
      state.verdict = $('<div class="homelab-common-verdict"></div>');
      detail.append(state.verdict);
      if (subs) detail.append($('<div class="homelab-common-detail-subs"></div>').text('Субтитры: ' + subs));
      state.info = $('<div class="homelab-common-reliability"></div>');
      detail.append(state.info);
      detail.append($('<div class="homelab-common-detail-label"></div>').text('Источники'));
      var list = $('<div class="homelab-common-sources"></div>');
      detail.append(list).append($('<div class="homelab-common-keys"></div>').text('ОК — смотреть этот источник · ← назад'));
      return list;
    }
    function describeSource(state, entry) {
      var said = verdict({best: entry}), height = playedHeight(entry);
      state.ring.removeClass('is-uhd is-hd is-sd is-none is-off').addClass(entry.unavailable ? 'is-off' : qualityClass(height))
        .text(entry.unavailable ? 'нет видео' : qualityLabel(height) || '—');
      state.verdict.removeClass('is-ok is-warn is-bad').addClass(said[0]).text(said[1]);
      state.info.text([entry.unavailable ? '' : betterNote(entry), sourceDetails(entry)].filter(Boolean).join(' · '));
    }
    function sourceLine(entry, best, name) {
      var value = sourceValue(entry), line = $('<div class="homelab-common-source' + (best ? ' is-best' : '') + '"></div>');
      return line.append($('<span class="homelab-common-source-name"></span>').text(name)).append($('<span class="homelab-common-source-value ' + value[0] + '"></span>').text(value[1]));
    }
    // Every result has the same Right action, even before a second source arrives.
    function startPick() {
      var key = ''; Object.keys(tiles).forEach(function (name) { if (tiles[name][0] === last) key = name; });
      var item = key && models[key];
      if (!item || item.section) return false;
      touch(); locked = true;
      if (item.best.release || item.best.native) { sourceMenu(item); return true; }
      var state = {key: key, index: 0};
      renderPick(state, item);
      if (detail[0].offsetParent === null) { detail.addClass('hide'); sourceMenu(item); return true; }
      picking = state;
      detail.addClass('is-picking'); root.addClass('is-picking');
      L.Controller.toggle(PICK);
      return true;
    }
    // Changing the advertised resolution or movie index changes a row key.
    // Only fall back to a provider/voice match if it identifies one file.
    function sameSource(rows, previous) {
      if (!previous) return null;
      if (rows.indexOf(previous) >= 0) return previous;
      if (!previous.match) {
        var exact = rows.find(function (entry) { return entry.key === previous.key; });
        if (exact || !previous.provider) return exact;
      }
      var matches = rows.filter(function (entry) { return entry.provider === previous.provider; });
      if (previous.match && previous.match.episode) {
        matches = matches.filter(function (entry) {
          var match = entry.match;
          return match && match.episode && match.voice_name === previous.match.voice_name &&
            match.translate === previous.match.translate &&
            (match.qualities === previous.match.qualities || !previous.match.qualities && match.url && match.url === previous.match.url);
        });
      }
      if (previous.match && previous.match.url) {
        var files = matches.filter(function (entry) { return entry.match && entry.match.url === previous.match.url; });
        if (files.length === 1) return files[0];
      }
      if (previous.match && previous.match.requireUrl) return null;
      matches = matches.filter(function (entry) { return entry.identityVoice === previous.identityVoice && entry.tag === previous.tag; });
      return matches.length === 1 ? matches[0] : null;
    }
    function renderPick(state, item) {
      var previous = state.item && state.item.rows[state.index];
      var selected = previous ? sameSource(item.rows, previous) : item.best;
      if (!selected) {
        stopPick();
        L.Noty.show('Список изменился. Выберите источник заново');
        return false;
      }
      var scrollTop = state.list ? state.list[0].scrollTop : 0;
      state.item = item;
      if (search) search.probe(item.rows, true);
      var names = sourceNames(item.rows), list = showDetail(item, state, names);
      if (!list) return false;
      state.nodes = [];
      state.index = item.rows.indexOf(selected);
      item.rows.forEach(function (entry, index) {
        var line = sourceLine(entry, entry === item.best, names[index]).addClass('selector');
        line.on('hover:focus hover:hover', function () {
          state.index = index; describeSource(state, state.item.rows[index]);
          // The list clips its overflow: keep the focused source in view.
          var box = list[0], top = this.offsetTop - box.offsetTop, bottom = top + this.offsetHeight;
          if (top < box.scrollTop) box.scrollTop = top; else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
        }).on('hover:enter', function () {
          if (state !== picking || state.nodes[index] !== line[0]) return;
          var selected = state.item.rows[index];
          touch(); stopPick();
          if (search.rows.indexOf(selected) >= 0) open(selected, state.item);
          else L.Noty.show('Список изменился. Выберите источник заново');
        });
        state.nodes.push(line[0]); list.append(line);
      });
      state.list = list; list[0].scrollTop = scrollTop;
      describeSource(state, item.rows[state.index]);
      return true;
    }
    function focusPick() {
      if (!picking) return L.Controller.toggle('content');
      L.Controller.collectionSet(detail, false, true); L.Controller.collectionFocus(picking.nodes[picking.index], detail, true);
    }
    function stepPick(delta) { if (picking && picking.nodes[picking.index + delta]) { picking.index += delta; focusPick(); } }
    // quiet: the panel is being redrawn or hidden anyway; only the state goes.
    function stopPick(quiet) {
      if (!picking) return;
      var on = L.Controller.enabled && L.Controller.enabled();
      picking = null; detail.removeClass('is-picking').addClass('hide').empty(); root.removeClass('is-picking');
      // The keys go back to the list whenever they are still in the panel.
      if ((!quiet || on && on.name === PICK) && active()) L.Controller.toggle('content');
    }
    function leavePick() { if (picking) stopPick(); else L.Controller.toggle('content'); }
    // Long press: every source behind the card, or every release of a torrent group.
    function sourceMenu(item) {
      var row = item.best, items = [];
      if (search) search.probe(item.rows, true);
      if (item.key === 'native' || row.native) item.rows.forEach(function (entry) { items.push({title: entry.providerName, subtitle: entry.voice, open: entry}); });
      else if (row.release && (item.rows.length > 1 || item.torrentVoice)) item.rows.forEach(function (entry) { items.push({title: String(entry.release.Title).slice(0, 160), subtitle: releaseLine(entry, item.torrentVoice) + (entry === row ? (entry === item.rows[0] ? ' · лучшая' : ' · выбрана') : ''), open: entry, selected: entry === row}); });
      else if (row.release) {
        items.push({title: row.release.Title, subtitle: releaseLine(row, item.torrentVoice), noenter: true}, {title: 'Смотреть', open: row});
      }
      else {
        var names = sourceNames(item.rows);
        item.rows.forEach(function (entry, index) {
          items.push({title: names[index] + (entry === row && item.rows.length > 1 ? ' · лучший' : ''), subtitle: [rowLine(entry), sourceDetails(entry)].filter(Boolean).join(' · '), open: entry, selected: entry === row});
        });
      }
      if (row.release) item.rows.forEach(function (entry, index) {
        if (canReadVoices(entry)) items.push({title: 'Определить озвучки', subtitle: 'TorrServer подключится к раздаче и прочитает сведения о дорожках' +
          (item.rows.length > 1 ? ' · №' + (index + 1) + ' · ' + entry.release.Title : ''), voices: entry});
      });
      var heading = item.key === 'native' || row.native ? row.providerName || 'Открыть в источнике' : row.release ? (item.rows.length > 1 ? plural(item.rows.length, ['раздача', 'раздачи', 'раздач']) : 'Раздача') : (item.rows.length > 1 ? plural(item.rows.length, SOURCES) + ' · ' : '') + shownVoice(row);
      var owner = search, intent = uiIntent;
      choose(heading, items, function (value) {
        if (!active() || owner !== search || intent !== uiIntent || sync.scope() !== currentScope) return;
        if (value.voices) {
          locked = true;
          if (!owner.voices(value.voices)) L.Noty.show('Проверка уже идёт или раздача изменилась');
          else draw();
        }
        if (value.open) {
          var current = models[item.key], selected = current && sameSource(current.rows, value.open);
          if (selected && search.rows.indexOf(selected) >= 0) open(selected, current);
          else L.Noty.show('Список изменился. Выберите источник заново');
        }
      });
    }
    function showPlaceholder(state, loading) {
      if (state === placeholderState) { if (placeholder) body.append(placeholder); return; }
      placeholderState = state; retry = null; if (placeholder) { placeholder.remove(); placeholder = null; }
      if (!state) return;
      if (loading) {
        placeholder = $('<div class="homelab-common-skeletons"></div>');
        for (var i = 0; i < 4; i++) placeholder.append($('<div class="homelab-common-skeleton"></div>'));
      } else {
        placeholder = $('<div class="homelab-common-empty"></div>');
        // Nothing was found because nothing answered: name the failure, not the title.
        var none = !search.rows.length, failed = none && search.errors.length;
        placeholder.append($('<div class="homelab-common-empty-title"></div>').text(failed ? 'Не удалось выполнить поиск' : recovery ? 'Других подходящих источников нет' : 'Ничего не нашлось'));
        placeholder.append($('<div class="homelab-common-empty-hint"></div>').text(failed ? search.errors.join(' · ') : subsOnly ? 'Вариантов с субтитрами нет — снимите фильтр в «Параметрах»' : q ? 'В качестве ' + qualityLabel(q) + ' вариантов нет — выберите «Любое» в «Параметрах»' : kind !== 'all' ? 'Попробуйте «Всё» в «Параметрах»' : 'Источники могли не успеть ответить'));
        if (none) {
          retry = button('Повторить поиск', 'homelab-common-retry', function () { untouched = true; restart(true); });
          placeholder.append(retry);
        }
      }
      body.append(placeholder);
    }
    function checkedHD(row) {
      return !!(row.measured || row.verified === 'play') && rankQuality(row) >= 1080 && !row.unavailable && !soundPenalty(row);
    }
    // Only the primary action uses this order. Keep the online list and the
    // order within each torrent group independent of the recommendation.
    function priority(item) {
      var row = item.best;
      if (item.other || row.native || row.unavailable) return Infinity;
      if (item.mine) return 0;
      if (row.release) {
        if (!releaseLabels(row).length) return 6;
        return seeded(row) ? 3 : 5;
      }
      if (unnamedOnline(row)) return 4;
      return checkedHD(row) ? 1 : 2;
    }
    function readyToPlay(item) { return priority(item) < 3 && !choiceLabel(item); }
    function recommend(items) {
      clearTimeout(recommendationTimer);
      var wasWaiting = !waiting.hasClass('hide');
      waiting.addClass('hide');
      if (recovery) return items.length && priority(items[0]) < Infinity ? items[0] : null;
      var best = null, level = Infinity;
      items.forEach(function (item) {
        var next = priority(item);
        if (next < level) { level = next; best = item; }
      });
      // Do not turn a late answer into a different button under the pointer.
      if (locked) {
        var current = items.find(function (item) { return item.key === recommendation; });
        if (current && priority(current) < Infinity) return current;
        if (!recommendation) {
          // Preserve the vertical space above a list already in use.
          if (torrentsFirst || wasWaiting && items.length) waiting.text('Выберите источник').removeClass('hide');
          return null;
        }
      }
      var delay = onlineDeadline - Date.now();
      // A button that is ready to play keeps its voice: OK now starts it at once. Only the saved voice may
      // take its place; a chooser, a torrent or an unnamed upload still gives way to a named stream.
      // For two seconds, until the first key, a sharper named voice (no less verified) may still replace it.
      var shownItem = items.find(function (item) { return item.key === recommendation; });
      if (shownItem && readyToPlay(shownItem) && level > 0) {
        if (!untouched || Date.now() - readyAt >= 2000) return shownItem;
        return items.reduce(function (chosen, item) {
          return readyToPlay(item) && priority(item) <= priority(chosen) && playedHeight(item.best) > playedHeight(chosen.best) &&
            compareRows(item.best, chosen.best) < 0 ? item : chosen;
        }, shownItem);
      }
      if (kind === 'all' && search.onlinePending && level >= 3 && delay > 0) {
        waiting.text('Подбираем источник…').removeClass('hide');
        recommendationTimer = setTimeout(function () {
          if (active() && currentScope === sync.scope()) draw();
        }, delay);
        return null;
      }
      if (best && !readyAt && readyToPlay(best)) readyAt = Date.now();
      return best;
    }
    function draw() {
      if (dead || !search || sync.scope() !== currentScope) return;
      // Re-read each time: playing another voice from here makes it the watched one on return.
      refreshPoint();
      mine = watchedVoice();
      // Groups merge while results stream in; a focused row that disappears
      // hands focus to the row now in its place, never to the filters above.
      var focusedKey = '', focusedIndex = -1;
      Object.keys(tiles).forEach(function (key) { if (tiles[key][0] === last) focusedKey = key; });
      if (focusedKey) focusedIndex = sequenceKeys.indexOf(focusedKey);
      var candidates = search.rows.filter(function (row) { return (kind === 'all' || row.kind === kind) && (!q || row.kind === 'online' && !row.qualities.length || (row.available || row.qualities).indexOf(q) >= 0) && (!subsOnly || hasSubtitles(row)) && (!recovery || !row.native && row.kind === 'online' && row.provider !== recovery.excludeProvider && (!recovery.excludeVoice || !voiceMatch(recovery.excludeVoice, row.identityVoice))); });
      var exact = recovery && recovery.voice ? candidates.filter(function (row) { return voiceMatch(recovery.voice, row.identityVoice) === 2; }).length : 0;
      function rank(a, b, tie) {
        var match = recovery && recovery.voice ? voiceMatch(recovery.voice, b.identityVoice) - voiceMatch(recovery.voice, a.identityVoice) : 0;
        return match || compareRows(a, b, tie);
      }
      var available = candidates.filter(function (row) { return !recovery || !recovery.voice || voiceMatch(recovery.voice, row.identityVoice) > 0; }).sort(function (a, b) { return rank(rankedRow(a), rankedRow(b)); });
      var showOther = !sourceMode() && recovery && recovery.voice && candidates.length > 0 && (!exact || last === otherButton[0]);
      otherButton.text('Другие озвучки · ' + candidates.length).toggleClass('hide', !showOther);
      var byVoice = function (list) { return groupRows(list, byRelease, subsOnly && hasSubtitles).map(function (item) {
        if (!recovery && !item.best.release && !item.best.native && !unnamedOnline(item.best) && !checkedHD(item.best)) {
          var checked = item.rows.find(checkedHD);
          if (checked) { item.rows.splice(item.rows.indexOf(checked), 1); item.rows.unshift(checked); item.best = checked; }
        }
        // The watched voice plays from the source it played from, while that source still has the video.
        if (mine && item.key === mine.key) {
          var same = item.rows.find(function (entry) { return entry.provider === mine.provider && !entry.unavailable; });
          if (same && same !== item.best) { item.rows.splice(item.rows.indexOf(same), 1); item.rows.unshift(same); item.best = same; }
          item.mine = !!item.best && !item.best.unavailable;
        }
        return item;
      }).sort(function (a, b) {
        if (!!a.mine !== !!b.mine) return a.mine ? -1 : 1;
        // Uploads without a named voice (VK, Rutube) are a last resort, however many of them there are.
        var unnamedA = unnamedOnline(a.best), unnamedB = unnamedOnline(b.best);
        if (unnamedA !== unnamedB) return unnamedA ? 1 : -1;
        return rank(rankedRow(a.best, a.torrentVoice), rankedRow(b.best, b.torrentVoice), function () { return b.rows.length - a.rows.length || (b.best.measured ? 1 : 0) - (a.best.measured ? 1 : 0); });
      }); };
      var groups = sourceMode() ? available.map(function (row) { return {key: 'row:' + row.key, rows: [row], best: row, source: true}; })
        .concat(byVoice(candidates.filter(function (row) { return !voiceMatch(recovery.voice, row.identityVoice); })).map(function (item) { item.other = true; return item; }))
        : grouped ? byVoice(available) : available.map(function (row) {
          var watched = mine && row.provider === mine.provider && !row.unavailable && groupKey(row) === mine.key;
          return {key: 'row:' + row.key, rows: [row], best: row, mine: !!watched};
        });
      var byKey = {}; groups.forEach(function (item) { byKey[item.key] = item; });
      // A lookup can rename a focused torrent card or merge it into an existing voice.
      // Keep OK on the actual release under the cursor, even if another has more seeds.
      var focusedRow = models[focusedKey] && models[focusedKey].best;
      // A pointer can rest on another row without taking keyboard focus.
      // Keep the displayed chooser even when a late probe confirms playback.
      function preserve(key) {
        var previous = models[key], item = byKey[key];
        if (!previous || !previous.best || !item) return;
        var same = sameSource(item.rows, previous.best);
        // The saved provider still wins when it answers late.
        if (item.mine && item.best.provider === mine.provider && previous.best.provider !== mine.provider) return;
        if (same && !same.unavailable) item.best = same;
      }
      if (locked) {
        preserve(focusedKey);
        if (hoveredKey && hoveredKey !== focusedKey) preserve(hoveredKey);
      }
      if (grouped && focusedRow && focusedRow.release) {
        var target = byKey[focusedKey];
        if (!target || target.rows.indexOf(focusedRow) < 0) target = groups.find(function (item) { return item.rows.indexOf(focusedRow) >= 0; });
        if (target && target.rows.indexOf(focusedRow) >= 0) {
          target.best = focusedRow;
          if (focusedKey !== target.key) {
            order = order.filter(function (key) { return key !== target.key; })
              .map(function (key) { return key === focusedKey ? target.key : key; });
            focusedKey = target.key;
          }
        }
      }
      var loading = search.onlinePending || search.torrentPending, now = Date.now();
      // Untouched lists re-rank at most once a second while results stream in; once the user moved, rows keep their places.
      if (!locked && (!loading || !order.length || now - reorderAt >= 1000)) { order = groups.map(function (item) { return item.key; }); reorderAt = now; freshKeys = {}; }
      else {
        if (!locked) { clearTimeout(rerank); rerank = setTimeout(function () { rerank = null; draw(); }, reorderAt + 1000 - now); }
        order = order.filter(function (key) { return !!byKey[key]; });
        groups.forEach(function (item) { if (order.indexOf(item.key) < 0) { order.push(item.key); if (locked) freshKeys[item.key] = true; } });
      }
      var items = order.map(function (key) { return byKey[key]; }), torrents = [];
      // The hero is the top playable item; it sits above the list, which goes on from the next one.
      // A torrent list already under the pointer must stay in place when
      // slower online results arrive. Append those results after the list.
      if (locked && !recommendation && visibleItems[0] && visibleItems[0].key === 'section:display' && !modeTab(last)) torrentsFirst = true;
      var heroItem = recommend(items);
      recommendation = heroItem ? heroItem.key : '';
      if (!grouped && heroItem && heroItem !== items[0]) {
        items.splice(items.indexOf(heroItem), 1);
        items.unshift(heroItem);
      }
      var releaseCount = available.filter(function (row) { return row.kind === 'torrent'; }).length;
      if (grouped && !sourceMode()) {
        var rest = items.filter(function (item) { return item !== heroItem; });
        torrents = rest.filter(function (item) { return item.best.kind === 'torrent'; });
        var online = rest.filter(function (item) { return item.best.kind !== 'torrent' && !item.best.native; }), natives = rest.filter(function (item) { return item.best.native; });
        var unknown = online.filter(function (item) { return unnamedOnline(item.best); });
        online = online.filter(function (item) { return !unnamedOnline(item.best); });
        // Checked voices lead; the rest fold away once there are enough checked ones. Membership holds once the user moved.
        if (!locked) { checkedKeys = {}; online.forEach(function (item) { if (isChecked(item)) checkedKeys[item.key] = true; }); }
        var checked = online.filter(function (item) { return checkedKeys[item.key]; }), unchecked = online.filter(function (item) { return !checkedKeys[item.key]; }), list = online;
        if (checked.length >= 2 && unchecked.length) {
          uncheckedShown = !!uncheckedOpen;
          list = [{key: 'label:checked', label: 'Проверенные · ' + plural(checked.length, ['озвучка', 'озвучки', 'озвучек'])}].concat(checked, [{key: 'section:unchecked', section: true, rows: unchecked}], uncheckedShown ? unchecked : []);
        }
        var hasNamed = online.length || heroItem && heroItem.best.kind === 'online' && !unnamedOnline(heroItem.best);
        var hasStreams = hasNamed || unknown.length;
        // A provider-only menu belongs with other alternatives, but it does
        // not count as a playable stream for collapsing the torrent list.
        natives.forEach(function (item) { item.rows.forEach(function (row) {
          var key = 'native:' + row.provider;
          if (byKey[key]) return;
          byKey[key] = {key: key, rows: [row], best: row, nativeOne: true};
          unknown.push(byKey[key]);
        }); });
        // Keep the list heading separate from the primary action, even with no torrents.
        if (online.length && list[0] === online[0]) list.unshift({key: 'label:online', label: heroItem && heroItem.best.kind === 'online' ? 'Другие озвучки' : 'Онлайн'});
        if (unknown.length) {
          if (unknownOpen === null && locked && unknown.some(function (item) { return item.key === focusedKey || item.key === hoveredKey; })) unknownOpen = true;
          unknownShown = unknownOpen === null ? !hasNamed : unknownOpen;
          // Keep the rows already in use before late streams and named voices.
          var split = list.length;
          if (locked && unknownShown) {
            var positions = Object.create(null), end = sequenceKeys.length + 1;
            sequenceKeys.forEach(function (key, index) { positions[key] = index + 1; });
            unknown.sort(function (a, b) { return (positions[a.key] || end) - (positions[b.key] || end); });
            var prior = positions['section:unknown'];
            if (prior) {
              split = 0;
              while (split < list.length && positions[list[split].key] < prior) split++;
            }
          }
          var alternatives = [{key: 'section:unknown', section: true, rows: unknown}].concat(unknownShown ? unknown : []);
          if (split && split < list.length && !list[split].label) alternatives.push({key: 'label:late', label: 'Ещё озвучки'});
          list = list.slice(0, split).concat(alternatives, list.slice(split));
        }
        var fold = !torrentsFirst && kind === 'all' && torrents.length && (hasStreams || toggled);
        // Never fold away a torrent the user reached before online results arrived.
        if (fold && torrentsOpen === null && (modeTab(last) || locked && torrents.some(function (item) { return item.key === focusedKey; }))) torrentsOpen = true;
        sectionOpen = !!torrentsOpen;
        if (fold) list.push({key: 'section:torrents', section: true, rows: torrents});
        if (releaseCount && (!fold || sectionOpen)) {
          var block = [{key: 'section:display', section: true}].concat(torrents);
          list = torrentsFirst ? block.concat(list) : list.concat(block);
        }
        items = (heroItem ? [heroItem] : []).concat(list);
      }
      if (sourceMode()) {
        var others = items.filter(function (item) { return item.other; });
        items = items.filter(function (item) { return !item.other; });
        voicesShown = voicesOpen === null ? !items.length && !loading : voicesOpen;
        if (others.length) items = items.concat([{key: 'section:voices', section: true, rows: others}], voicesShown ? others : []);
      }
      var canCheck = grouped && !recovery && releaseCount && autoVoices();
      var hasSection = items.some(function (item) { return item.key === 'section:torrents'; });
      var showCheck = canCheck && !hasSection && (batchRequested || available.some(function (row) {
        return row.release && !row.described.voices.length && !row.voiceProbe && canReadVoices(row);
      }));
      if (!canCheck || hasSection && !sectionOpen) batchRequested = false;
      search.autoVoices(batchRequested, available);
      var progress = search.voiceProgress(), checking = progress.done < progress.total;
      checkButton.toggleClass('hide', !showCheck).text(!batchRequested ? 'Проверить раздачи' : checking ? 'Остановить проверку' : 'Проверка завершена');
      if (last === checkButton[0] && !showCheck) last = hasSection && tiles['section:torrents'] ? tiles['section:torrents'][0] : null;
      visibleItems = items; models = byKey;
      // New rows the user can see: not those folded away.
      fresh = items.filter(function (item) { return freshKeys[item.key]; }).length;
      var real = function (item) { return !item.section && !item.label; };
      showPlaceholder(items.length ? '' : loading ? 'loading' : 'empty:' + q + ':' + kind + ':' + subsOnly + ':' + search.rows.length + ':' + search.errors.join(), loading);
      // Late online rows may push the user's selection beyond the current page.
      // Keep the expanded controls and their first release together as well.
      var anchor = modeTab(last) ? 'section:display' : focusedKey;
      var anchorIndex = anchor ? items.findIndex(function (item) { return item.key === anchor; }) : -1;
      var keepThrough = anchorIndex + 1;
      if (anchor === 'section:display' || anchor === 'section:torrents' && sectionOpen) {
        keepThrough = Math.max(keepThrough, items.findIndex(function (item) { return item.key === 'section:display'; }) + 2);
      }
      if (keepThrough > shown) shown = Math.ceil(keepThrough / 20) * 20;
      var wanted = {}, page = items.slice(0, shown), keys = [];
      search.probe(page.filter(real).map(function (item) { return item.best; }));
      var heroKey = heroItem && page[0] === heroItem ? heroItem.key : '';
      page.forEach(function (item) {
        wanted[item.key] = true; keys.push(item.key);
        if (item.label) { (tiles[item.key] || (tiles[item.key] = $('<div class="homelab-common-label"></div>'))).text(item.label); return; }
        if (item.key === 'section:voices') { voicesSection(item.rows.length, voicesShown); return; }
        if (item.key === 'section:unchecked') { uncheckedSection(item.rows.length, uncheckedShown); return; }
        if (item.key === 'section:unknown') { unknownSection(item.rows.length); return; }
        if (item.key === 'section:display') { torrentDisplay(releaseCount, !hasSection); return; }
        if (item.section) { section(releaseCount, sectionOpen); return; }
        var tile = tiles[item.key] || (tiles[item.key] = card(item.key));
        fill(tile, view(item, item.key === heroKey));
        matchLabel(tile, item.best);
      });
      Object.keys(tiles).forEach(function (key) { if (!wanted[key]) { tiles[key].remove(); delete tiles[key]; } });
      if (modeTab(last) && !wanted['section:display']) last = tiles['section:torrents'] ? tiles['section:torrents'][0] : null;
      heroBox.toggleClass('hide', !heroKey);
      // Re-append only when the sequence changed: moving a focused node replays Lampa's focus animation.
      var seq = heroKey + '#' + keys.join('\n'), moved = seq !== sequence;
      if (moved) { sequence = seq; sequenceKeys = keys; keys.forEach(function (key) { (key === heroKey ? heroBox : body).append(tiles[key]); }); }
      var heirChanged = false;
      if (focusedKey && tiles[focusedKey]) last = tiles[focusedKey][0];
      else if (focusedKey) {
        // The row now in its place, never a heading.
        var at = Math.max(0, Math.min(focusedIndex, page.length - 1)), heir = null;
        for (var i = at; i < page.length && !heir; i++) if (real(page[i]) || page[i].section && page[i].key !== 'section:display') heir = page[i];
        for (var j = at - 1; j >= 0 && !heir; j--) if (real(page[j]) || page[j].section && page[j].key !== 'section:display') heir = page[j];
        last = heir && tiles[heir.key] ? tiles[heir.key][0] : null; heirChanged = true;
      }
      if (items.length > shown) {
        if (!more) more = button('', 'homelab-common-more', function () {
          var first = visibleItems[shown]; shown += 20; draw();
          if (first && tiles[first.key] && ownList()) {
            var next = tiles[first.key][0];
            if (first.key === 'section:display') next = next.querySelectorAll('.homelab-common-tab')[Number(byRelease)];
            L.Controller.collectionFocus(next, root, true);
          }
        });
        more.text('Показать ещё · ' + (items.length - shown));
        if (moved || !body[0].contains(more[0]) || body[0].lastElementChild !== more[0]) { body.append(more); moved = true; }
      } else if (more) { more.remove(); more = null; moved = true; }
      drawStatus(loading, items.filter(real), available, exact);
      hint.toggleClass('hide', !items.length);
      if (focusedKey && models[focusedKey]) showHints(models[focusedKey]);
      var firstCard = keys.filter(function (key) { return key.indexOf('section:') !== 0 && key.indexOf('label:') !== 0; })[0], top = firstCard && tiles[firstCard] ? tiles[firstCard][0] : null;
      // The card being chosen from was regrouped away: leave the panel for the list.
      if (picking && !models[picking.key]) stopPick();
      if (picking && renderPick(picking, models[picking.key]) && active() && L.Controller.enabled().name === PICK) focusPick();
      if (ownList()) {
        var before = last;
        if (untouched && (top || retry)) last = top || retry[0];
        if (moved || heirChanged || last !== before || !last) focus(true);
        if (moved && anchorIndex >= 0 && anchorIndex !== focusedIndex && !untouched && last && body[0].contains(last)) scroll.update(last, true);
      }
    }
    function isChecked(item) { return !item.best.unavailable && (!!item.best.measured || item.best.verified === 'play'); }
    function drawStatus(loading, items, rows, exact) {
      var voices = rows.filter(function (row) { return row.kind === 'online' && !row.native && !unnamedOnline(row); }), releases = rows.filter(function (row) { return row.kind === 'torrent'; }).length;
      var top = rows.reduce(function (max, row) { return Math.max(max, row.unavailable ? 0 : row.qualities[0] || 0); }, 0), counted = {};
      voices.forEach(function (row) { counted[row.canon && row.canon.key || row.identityVoice] = true; });
      var summaryLine = [Object.keys(counted).length ? plural(Object.keys(counted).length, ['озвучка', 'озвучки', 'озвучек']) : '', top ? 'до ' + qualityLabel(top) : '', releases ? plural(releases, ['раздача', 'раздачи', 'раздач']) : ''].filter(Boolean).join(' · ');
      var found = grouped ? summaryLine || plural(items.length, VARIANTS) : plural(rows.length, VARIANTS), parts = [], providers = search.providers || {total: 0, done: 0};
      if (loading) {
        parts.push(search.onlinePending && providers.total ? 'Ищу: ' + providers.done + ' из ' + plural(providers.total, ['источника', 'источников', 'источников']) : 'Ищем варианты…');
        if (search.onlinePending && !providers.total) parts.push('опрашиваем онлайн-источники');
        if (search.torrentPending) parts.push('торренты ищутся');
        if (rows.length) parts.push('найдено ' + found);
      } else {
        parts.push(rows.length ? 'Найдено: ' + found : 'Ничего не найдено');
        if (search.checking()) parts.push('проверяем качество');
        if (search.interrupted) parts.push('Поиск прерван: «Параметры» → «Обновить поиск»');
        if (search.cachedAt) { var minutes = Math.floor((Date.now() - search.cachedAt) / 60000); parts.push(minutes ? 'обновлено ' + minutes + ' мин назад' : 'обновлено только что'); }
        if (fresh) parts.push('ниже ещё ' + plural(fresh, ['новый', 'новых', 'новых']));
        if (recovery && recovery.voice && !exact && rows.length) parts.push('Точного совпадения нет; показаны похожие озвучки');
      }
      var progress = search.voiceProgress();
      if (batchRequested && progress.done < progress.total) parts.push('Проверяю раздачи · ' + progress.done + ' из ' + progress.total);
      statusText.text(parts.concat(search.errors).join(' · '));
      status.toggleClass('is-loading', loading).toggleClass('has-errors', !!search.errors.length || !!search.interrupted && !loading);
      // Online answers drive the bar; the last stretch waits for torrents.
      var share = search.onlinePending ? (providers.total ? providers.done / providers.total : 0) * 0.85 + 0.05 : 0.92;
      barFill.css('transform', 'scaleX(' + share.toFixed(3) + ')').css('-webkit-transform', 'scaleX(' + share.toFixed(3) + ')');
    }
    function changed() { if (!refresh) refresh = setTimeout(function () { refresh = null; draw(); }, 150); }
    function cancel() {
      clearTimeout(recommendationTimer);
      stopSeasons();
      if (preparation) {
        clearTimeout(preparation.timer);
        preparation = null;
      }
      batchRequested = false; uiIntent++; clearTimeout(refresh); refresh = null; clearTimeout(rerank); rerank = null; if (search) search.cancel();
    }
    // Render the cached card first. The shared TMDB transport has no per-request
    // abort, so invalidate only this screen's callback on Back or profile change.
    function prepare() {
      if (preparation) return;
      var job = preparation = {};
      summary.addClass('hide');
      if (episodes) episodes.addClass('hide');
      showPlaceholder('metadata', true);
      status.addClass('is-loading');
      statusText.text('Ищем варианты…');
      hint.addClass('hide');
      // An empty collection only clears the previous poster's Enter/long
      // target when the controller allows an empty screen.
      L.Controller.add('content', {link: self, invisible: true, toggle: function () { L.Controller.collectionSet(root, false, true); },
        back: function () { cancel(); L.Activity.backward(); }});
      L.Controller.toggle('content');
      function finish(data) {
        if (preparation !== job || !active() || currentScope !== sync.scope()) return;
        clearTimeout(job.timer); preparation = null;
        var full = withMetadata(movie, data);
        if (full) {
          movie = movieCard(full); object.movie = movie;
          renderTitle();
        }
        summary.removeClass('hide');
        if (episodes) episodes.removeClass('hide');
        seasonAttempts = 1;
        prepared = true;
        self.start();
      }
      job.timer = setTimeout(finish, 5000);
      var tmdb = L.Api.sources && L.Api.sources.tmdb;
      if (!tmdb || typeof tmdb.get !== 'function') return finish();
      tmdb.get((tv ? 'tv/' : 'movie/') + movie.id + '?append_to_response=external_ids,keywords', {}, finish, function () { finish(); });
    }
    function restart(fresh) {
      // Keep focus on the episode shortcut until the first result arrives.
      var shortcut = episodes && last === episodes[0];
      var keep = last && strip[0].contains(last) ? last.homelabEpisode : 0;
      // The same episode searched again: what is already found stays until the new answers replace it.
      var known = fresh === true && search && search.key === searchKey(movie, selection, !recovery) && search.found();
      cancel(); currentScope = sync.scope(); resetList();
      onlineDeadline = Date.now() + 2000;
      if (fresh) seasonAttempts = 0;
      toggled = false; torrentsOpen = null; unknownOpen = null;
      if (shortcut) last = episodes[0];
      stopPick(true); body.empty(); heroBox.empty().addClass('hide'); more = null; placeholder = null; placeholderState = ''; retry = null; detail.addClass('hide'); updateSummary(); stripPage = 0; drawStrip(keep); askSeasons(null, fresh);
      var options = {torrents: !recovery, fresh: fresh === true, known: known}, warmed = fresh === true ? null : adoptWarm(searchKey(movie, selection, options.torrents));
      if (warmed) { search = warmed; search.follow(changed); }
      else { search = new Search(Object.assign({}, movie), selection, changed, options); search.start(); }
      draw();
    }
    function visibleNode(node) { return node.offsetParent !== null; }
    // The hero and the list are one column: Up/Down walk it in order.
    function listNodes() { return Array.prototype.filter.call(heroBox[0].querySelectorAll('.selector'), visibleNode).concat(Array.prototype.filter.call(body[0].querySelectorAll('.selector'), visibleNode)); }
    function inList(node) { return heroBox[0].contains(node) || body[0].contains(node); }
    function move(dx, dy) {
      touch();
      var all = Array.prototype.filter.call(root[0].querySelectorAll('.selector'), visibleNode), list = listNodes();
      var from = last && root[0].contains(last) && visibleNode(last) ? last : all[0]; if (!from) return;
      // Left/Right follow episode numbers across row and page boundaries.
      if (dx && strip.hasClass('is-expanded') && from.homelabEpisode > 0) {
        var next = from.homelabEpisode + dx;
        if (next < 1 || dx < 0 && !knownCount()) L.Controller.collectionFocus(strip[0].querySelectorAll('.homelab-common-season')[0], root, true);
        else if (next <= from.homelabLimit) showEpisode(next);
        return true;
      }
      if (dx && modeTab(from)) {
        var tab = tiles['section:display'][0].querySelectorAll('.homelab-common-tab')[from.homelabMode + dx];
        if (tab) L.Controller.collectionFocus(tab, root, true);
        return true;
      }
      if (dy) list = list.filter(function (node) { return !modeTab(node) || (modeTab(from) ? node === from : node.homelabMode === Number(byRelease)); });
      var index = list.indexOf(from);
      // Inside the single-column list, Up/Down follow list order (the tile's focus handler scrolls it into view).
      if (index >= 0 && dy && list[index + dy]) return L.Controller.collectionFocus(list[index + dy], root, true);
      if (index >= 0 && dy > 0) return;
      if (index < 0 && dy > 0 && list.length && !strip.hasClass('is-expanded')) return L.Controller.collectionFocus(list[0], root, true);
      if (index >= 0 && dx < 0) return L.Controller.toggle('menu');
      var view = scroll.render(true).getBoundingClientRect();
      var a = from.getBoundingClientRect(), x = a.left + a.width / 2, y = a.top + a.height / 2, best, distance = Infinity;
      all.forEach(function (node) {
        if (node === from) return; var b = node.getBoundingClientRect(), px = b.left + b.width / 2, py = b.top + b.height / 2;
        // List entries are reachable from outside only while visible; scrolled-out tiles may sit behind the header.
        if (list.indexOf(node) >= 0 && (index >= 0 || body[0].contains(node) && !(py >= view.top && py <= view.bottom))) return;
        if (dx && (px - x) * dx <= 1 || dy && (py - y) * dy <= 1) return;
        // Left and Right stay in their row (the episode strip, the chips).
        if (dx && Math.abs(py - y) > Math.max(a.height, b.height) / 2) return;
        // Up/Down take the nearest row first (the expanded strip before the toolbar), then the closest node in it.
        var along = dx ? Math.abs(px - x) : Math.abs(py - y), across = dx ? Math.abs(py - y) : Math.abs(px - x), score = dx ? along + across * 4 : along * 10 + across;
        if (score < distance) { distance = score; best = node; }
      });
      if (best) { L.Controller.collectionFocus(best, root, true); return true; }
      if (dy < 0) L.Controller.toggle('head');
      else if (dx < 0) L.Controller.toggle('menu');
      return false;
    }
    var prepared = !browsing || !!(movie.imdb_id || movie.kinopoisk_id);
    this.create = function () { updateSummary(); };
    this.render = function (js) { return js ? root[0] : root; };
    this.start = function () {
      if (!active()) return;
      if (sync.scope() !== currentScope || object.homelab_browse !== undefined && !browsing) { cancel(); return L.Activity.backward(); }
      if (!prepared) {
        refreshPoint();
        return prepare();
      }
      if (settingsOpen) { settingsOpen = false; pending = null; panel.addClass('hide'); root.removeClass('is-settings'); }
      stopPick(true);
      L.Controller.add('content', {link: self, invisible: true, toggle: function () { focus(locked && last && inList(last)); }, up: function () { move(0, -1); }, down: function () { move(0, 1); }, left: function () { move(-1, 0); },
        right: function () {
          if (last && (strip[0].contains(last) || modeTab(last))) { move(1, 0); return; }
          if (last && last !== summary[0] && filters[0].contains(last) && move(1, 0)) return;
          if (!startPick()) openSettings();
        },
        back: function () {
          if (strip.hasClass('is-expanded')) return collapseStrip();
          cancel(); L.Activity.backward();
        }
      });
      L.Controller.add(PICK, {link: self, invisible: true, toggle: focusPick, up: function () { stepPick(-1); }, down: function () { stepPick(1); },
        left: leavePick, right: function () {}, back: leavePick});
      L.Controller.add(SETTINGS, {link: self, invisible: true, toggle: focusSetting, up: function () { if (settingIndex > 0) { settingIndex--; focusSetting(); } },
        down: function () { if (settingIndex < settingRows.length - 1) { settingIndex++; focusSetting(); } }, left: function () { stepSetting(-1, true); }, right: function () { stepSetting(1); }, back: function () { closeSettings(); }});
      L.Controller.toggle('content');
      if (!started) { started = true; cacheSeasons(); restart(); checkSplit(); }
      else { askSeasons(); search.resumeVoices(); refreshEpisodeProgress(); draw(); }
    };
    this.pause = cancel;
    this.stop = function () {};
    var unsubscribe = sync.subscribe(function () { if (sync.scope() !== currentScope) { cancel(); if (active()) L.Activity.backward(); } });
    var resumeApi = window.homelabContinue;
    var unsubscribeProgress = (browsing || tv && !recovery) && resumeApi && typeof resumeApi.subscribe === 'function' && resumeApi.subscribe(function () {
      if (!started || !active() || currentScope !== sync.scope()) return;
      refreshEpisodeProgress();
      if (browsing) changed();
    });
    this.destroy = function () {
      if (typeof unsubscribeProgress === 'function') unsubscribeProgress();
      if (torrentSelection && torrentSelection.owner === object) clearTorrentSelection();
      if (narrowStrip && narrowStrip.removeListener) narrowStrip.removeListener(resizeStrip);
      dead = true; cancel(); unsubscribe(); scroll.destroy(); root.remove();
    };
  }
  // ── Entry points: the card button, Continue resume and playback recovery ──
  function addButton(movie, render, unsupported) {
    if (!movie || !render || render.find('.view--homelab-sources').length) return;
    var container = render.find('.buttons--container'); if (!container.length) return;
    var button = $('<div class="full-start__button selector view--homelab-sources">' + PLAY + '<span>Все источники</span></div>');
    button.on('hover:enter', unsupported || function (_, context) {
      L.Activity.push({component: COMPONENT, title: 'Все источники', movie: movie, season: context && context.season, page: 1});
    }); container.prepend(button);
  }
  // The native Watch button is also auto-focused. Only a directional key on this
  // card, mouse hover or touch authorises preparation. JacRed belongs to the picker.
  var warm = null, warmOwner = null, warmTimer = 0, warmScope, navigationOwner;
  function cancelWarm() {
    clearTimeout(warmTimer); warmOwner = null; navigationOwner = null;
    if (warm) { warm.cancel(); warm = null; }
  }
  if (L.Keypad && L.Keypad.listener) L.Keypad.listener.follow('keydown', function (event) {
    if (!warmOwner) return;
    navigationOwner = event && event.enabled !== false && [37, 38, 39, 40, 4, 29460, 5, 29461].indexOf(event.code) >= 0 ? L.Activity.active() : null;
    // Lampa dispatches focus synchronously during Controller.move.
    setTimeout(function () { navigationOwner = null; }, 0);
  });
  if (sync.subscribe) sync.subscribe(function () { if (warmOwner && sync.scope() !== warmScope) cancelWarm(); });
  function adoptWarm(key) {
    var found = warm && warm.key === key && warm.alive() ? warm : null;
    if (found) warm = null;
    cancelWarm();
    if (found) found.activate();
    return found;
  }
  function prefetch(card, owner, render) {
    cancelWarm();
    if (!card || !Number.isInteger(card.id) || card.id <= 0 || !owner) return;
    var movie = movieCard(card), selection = initialSelection({}, movie), key = searchKey(movie, selection, true);
    var button = render.find('.button--play'), known = cachedSearch(key), Q = window.HomelabQuality;
    if (Q && Q.peek) Q.peek(movie).then(function (facts) {
      if (!facts || !known || !Q.rating || warmOwner !== owner || sync.scope() !== warmScope) return;
      known.rows.forEach(function (row) { if (row.provider) row.rating = Q.rating(facts, row.provider); });
    });
    warmOwner = owner; warmScope = sync.scope();
    function intent() {
      if (warmOwner !== owner || warm || button.hasClass('button--kinopoisk')) return;
      clearTimeout(warmTimer);
      warmTimer = setTimeout(function () {
        if (L.Activity.active() !== owner || warmOwner !== owner || sync.scope() !== warmScope || L.Player.opened()) return;
        // A ready snapshot already covers the first paint. Its refresh waits for entry.
        if (cachedSearch(key)) return;
        warm = new Search(movie, selection, function () {}, {warm: true});
        warm.start();
      }, 250);
    }
    // Lampa unbinds jQuery handlers on .button--play when it groups the buttons.
    // Its custom events do not bubble, so listen on the button itself.
    if (!button.length || !button[0].addEventListener) return;
    button[0].addEventListener('hover:hover', intent);
    button[0].addEventListener('hover:touch', intent);
    button[0].addEventListener('hover:focus', function () { if (navigationOwner === owner) intent(); });
  }
  // A trailer played from the card is not a screen change; it stops the prefetch as well.
  if (L.Player && L.Player.listener) L.Player.listener.follow('start', cancelWarm);
  L.Listener.follow('activity', function (event) {
    if (!event || (event.type !== 'init' && event.type !== 'start') || event.component === COMPONENT) return;
    if (event.object !== warmOwner) cancelWarm();
  });
  // The provider button selects a page, while translate describes a file on it.
  // Keep the same variant in the catalog, watched marker and recovery picker.
  function episodeVoice(button, translate) {
    if (!translate || translate === button) return button;
    var page = canonVoice(button), file = canonVoice(translate);
    var useFile = file.studio || !page.studio && (file.key || file.subs || !page.key && !page.subs && file.lang);
    var name = useFile ? translate : button, selected = useFile ? file : page, other = useFile ? page : file;
    if (other.lang && other.lang !== 'RU' && !selected.lang && selected.studio) name = other.lang + ' · ' + name;
    if (other.type && !selected.type) name += ' · ' + other.type;
    else if (!useFile && file.type && file.type !== page.type) name = file.type + ' · ' + name;
    if (other.subs && !selected.subs) name += ' · ' + (other.subLang ? other.subLang + ' ' : '') + 'SUB';
    return name;
  }
  // Movie rows carry the dub in match.translate/text; their voice_name is often a release tag (WEB-DL) that matches no row.
  function sourceVoice(source, card) {
    var match = source && source.match || {}, pick = function (value) { return typeof value === 'string' ? value.trim() : ''; };
    var voice = pick(source && source.voice);
    if (ITEM_TAG.test(voice)) voice = '';
    if (card && card.name) voice = episodeVoice(voice, pick(source && source.text));
    if (card && !card.name) {
      var text = pick(match.text) || pick(source && source.text);
      if (text && (text === card.title || text === card.original_title)) text = '';
      voice = pick(match.translate) || text || voice;
    }
    return /^(неизвестно|оригинал|по умолчанию|дублированный|озвучка источника)$/i.test(voice) || ITEM_TAG.test(voice) ? '' : voice;
  }
  // Lampa copies the active movie with Arrays.extend before rendering each
  // torrent file. Attach the selection to the finished work and its playlist
  // copy here, keeping it out of torrent metadata and history.
  var torrentSelection = null;
  function clearTorrentSelection() {
    if (torrentSelection && torrentSelection.restore) torrentSelection.restore();
    torrentSelection = null;
  }
  function currentTorrent(operation) {
    return torrentSelection === operation && sync.scope() === operation.scope && L.Activity.active() === operation.owner;
  }
  function manualTorrent(operation) {
    if (operation.warned) return;
    operation.warned = true;
    L.Noty.show('Не удалось подтвердить файл. Выберите файл и озвучку вручную');
  }
  // The native connection check and files poll are bounded by 5 and 90 seconds.
  // Stop observing on completion, cancellation or timeout. Never remove another
  // plugin's wrapper, or intercept an unrelated call it forwards later.
  function observeServer(operation, name, timeout, matches, capture) {
    var server = L.Torserver, original = server && server[name], timer;
    if (typeof original !== 'function') return;
    function restore() {
      clearTimeout(timer);
      if (server[name] === observe) server[name] = original;
      operation.restore = null;
    }
    function observe(params, done, fail) {
      // Native list polling uses two arguments. Continue's separate, three-
      // argument lookup must remain independent even for the same torrent.
      var add = name === 'hash', settled = false;
      if (operation.restore !== restore || !matches(params) || !add && fail) return original.apply(this, arguments);
      if (add) restore();
      return original.call(this, params, function (result) {
        if (settled || !currentTorrent(operation) || !add && operation.restore !== restore) return;
        settled = true;
        if (operation.restore === restore) restore();
        capture(result);
        return done.apply(this, arguments);
      }, function () { if (!settled && currentTorrent(operation) && fail) { settled = true; return fail.apply(this, arguments); } });
    }
    try { server[name] = observe; } catch (_) {}
    if (server[name] === observe) {
      operation.restore = restore;
      timer = setTimeout(restore, timeout);
    }
  }
  function launchTorrent(operation, release, movie) {
    var link = release.MagnetUri || release.Link;
    if (!/^https?:\/\//i.test(link)) return L.Torrent.start(release, movie);
    // Lampa hashes release.Title for release.hash. The real hash is available
    // only in the native add response. Match the private launch movie and link.
    operation.http = true;
    operation.hash = '';
    var launched = Object.assign({}, movie);
    var expected = release.InfoHash || release.infoHash || release.infohash || release.info_hash;
    observeServer(operation, 'hash', 7000, function (params) {
      return params && params.link === link && params.data && params.data.movie === launched;
    }, function (result) {
      var hash = String(result && result.hash || '').toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(hash) || expected && magnetKey('magnet:?xt=urn:btih:' + expected) !== hash) return manualTorrent(operation);
      operation.hash = hash;
      // show() waits for seasons; a late list may be stamped with the next
      // launch's global SERVER.hash. Native params.files keeps the original array.
      observeServer(operation, 'files', 95000, function (key) {
        return String(key).toLowerCase() === hash;
      }, function (json) {
        if (json && Array.isArray(json.file_stats) && (!json.hash || String(json.hash).toLowerCase() === hash)) operation.files = json.file_stats;
        else manualTorrent(operation);
      });
    });
    try { L.Torrent.start(release, launched); }
    catch (error) { if (operation.restore) operation.restore(); throw error; }
  }
  function ambiguousTorrentPath(path) {
    if (typeof path !== 'string' || !path || /(?:^|[\\/ ._-])(?:samples?|trailers?|трейлеры?|пробник)(?:[\\/ ._-]|$)/i.test(path)) return true;
    var name = path.split(/[\\/]/).pop();
    return /(?:s\d+e\d+|ep?\d+|\d+x\d+)(?:[ ._&,+–-]*(?:s\d+)?ep?\d+\b|[ ._&,+–-]+\d+x\d+\b|\s*[-–+&]\s*\d{1,3}\b)/i.test(name);
  }
  // The matcher travels with this playlist only. A later manual choice
  // disables it for every episode without retaining the picker activity.
  function torrentVoice(hash, key) {
    return {hash: hash, matches: function (track) {
      var title = track.gstTitle;
      if (track.external && track.location && (!title || title === track.location)) title = track.location.split(' / ').pop();
      var voice = canonVoice(audioVoice(title, track.language));
      return !!voice.key && !voice.subs && voice.key === key;
    }};
  }
  L.Listener.follow('torrent_file', function (event) {
    var selection = torrentSelection;
    if (!selection || !event || event.type !== 'render' || !currentTorrent(selection)) return;
    var element = event.element, list = element && element.playlist, resumeGroup;
    var copy = list && list[list.length - 1];
    if (selection.http) {
      // Native render fills the files in order. Only the last event has a
      // complete playlist, so duplicate encodes cannot steal each other's seek.
      var items = event.items;
      if (!items || !items.length || element !== items[items.length - 1] || !event.params || event.params.movie !== selection.owner.movie) return;
      if (!selection.hash || !selection.files) return manualTorrent(selection);
      if (selection.files !== event.params.files || String(element.torrent_hash).toLowerCase() !== selection.hash) return;
      var matches = items.filter(function (file) {
        return selection.tv ? file.season === selection.season && file.episode === selection.episode : !file.episode && items.length === 1;
      });
      if (matches.length !== 1 || !list || list.length !== items.length) return manualTorrent(selection);
      element = matches[0]; copy = list[items.indexOf(element)];
      if (!copy || !Number.isInteger(element.id) || element.id < 1 || selection.files.indexOf(element) < 0 ||
          ambiguousTorrentPath(element.path) || copy.id !== element.id || copy.path !== element.path ||
          copy.season !== element.season || copy.episode !== element.episode ||
          String(element.torrent_hash).toLowerCase() !== selection.hash || copy.torrent_hash !== element.torrent_hash) return manualTorrent(selection);
    }
    [element, copy].forEach(function (work) {
      if (!work) return;
      if (selection.cursor) Object.defineProperty(work, 'homelab_cursor', {value: selection.cursor, configurable: true});
      if (!selection.hash || selection.hash !== String(work.torrent_hash).toLowerCase()) return;
      var point = selection.point;
      if (point && point.position > 0 && (selection.tv ? work.season === point.season && work.episode === point.episode : !work.episode && event.items && event.items.length === 1)) {
        // The modal and playlist share a timeline. Whichever plays first consumes both seeks.
        if (!resumeGroup) {
          var road = work.timeline || {};
          resumeGroup = {copies: [], initial: {updated: road.updated, time: road.time, duration: road.duration, percent: road.percent}};
        }
        resumeGroup.copies.push(work);
        Object.defineProperty(work, 'homelab_resume_group', {value: resumeGroup, configurable: true});
        work.homelab_resume_at = point.position;
        if (point.duration > 0) work.homelab_resume_from_duration = point.duration;
      }
      if (!selection.voiceKey || selection.voiceKey.indexOf(':subs:') >= 0) return;
      if (!selection.voice) selection.voice = torrentVoice(selection.hash, selection.voiceKey);
      Object.defineProperty(work, 'homelab_torrent_voice', {value: selection.voice, configurable: true});
    });
  });
  function progressCursor(card, revision, work) {
    var api = window.homelabContinue;
    return api && typeof api.cursor === 'function' ? api.cursor(card, revision, work) : undefined;
  }
  // Lampa persists enumerable activity fields. Scope, cursor and playback
  // position belong only to the live screen, including during recovery.
  function pushPicker(activity, transient) {
    Object.keys(transient).forEach(function (name) {
      Object.defineProperty(activity, name, {value: transient[name], configurable: true});
    });
    L.Activity.push(activity);
  }
  function canBrowse(item, movie) {
    return item && movie && Number.isInteger(movie.id) && item.card === (movie.name ? 'tv_' : 'movie_') + movie.id && !L.Player.opened();
  }
  function browsePoint(item, movie, cursor) {
    return {scope: sync.scope(), cursor: cursor, season: movie.name ? item.season : 0, episode: movie.name ? item.episode : 1,
      observed: item.observed || 0,
      position: !item.advance && item.position > 0 && Number.isFinite(item.position) ? item.position : 0,
      duration: !item.advance && item.duration > 0 && Number.isFinite(item.duration) ? item.duration : 0};
  }
  function browse(item, movie, cursor) {
    if (!canBrowse(item, movie)) return false;
    var state = {homelab_browse: sync.scope()};
    if (!movie.name || Number.isInteger(item.season) && item.season >= 0 && Number.isInteger(item.episode) && item.episode > 0) {
      state.homelab_start = browsePoint(item, movie, cursor);
    }
    var active = L.Activity.active();
    if (active && active.component === COMPONENT && active.homelab_browse === state.homelab_browse &&
        active.movie && active.movie.id === movie.id && !!active.movie.name === !!movie.name) {
      var before = active.homelab_start, next = state.homelab_start;
      if (!before && !next || before && next && before.season === next.season && before.episode === next.episode) return true;
    }
    pushPicker({component: COMPONENT, title: 'Все источники', movie: movie, page: 1}, state);
    return true;
  }
  function resumeSource(item, movie, cursor) {
    if (!canBrowse(item, movie)) return false;
    if (movie.name && (!Number.isInteger(item.season) || item.season < 0 || !Number.isInteger(item.episode) || item.episode <= 0)) return false;
    var voice = sourceVoice(item.online || item.heard, movie);
    pushPicker({component: COMPONENT, title: 'Выбор источника', movie: movie}, {homelab_recovery: {
      scope: sync.scope(), cursor: cursor || progressCursor(item.card, item.revision), season: movie.name ? item.season : 0, episode: item.episode || 1, voice: voice, excludeProvider: '',
      position: Number.isFinite(item.position) ? Math.max(0, item.position) : 0,
      duration: Number.isFinite(item.duration) ? item.duration : 0, quality: preferences().quality
    }});
    return true;
  }
  function directIdentity(row, tv) {
    if (tv && row.match && ((row.match.voice_name || '').length > 200 || (row.match.translate || '').length > 200)) return false;
    return /^[a-z0-9_.-]{1,80}$/i.test(row.provider) && typeof row.identityVoice === 'string' && row.identityVoice.length <= 200 && Number.isInteger(row.seasonIndex) && row.seasonIndex >= 0 && row.seasonIndex <= 999;
  }
  function recover(work, snapshot, sameProvider) {
    if (!snapshot || !work || !work.card || !Number.isInteger(work.card.id) || L.Player.playdata() !== work || !L.Player.opened() || typeof L.Player.close !== 'function') return false;
    var selected = snapshot.selectedRow, playing = work;
    if (selected && (!directIdentity(selected, work.card.name) || sameProvider || selected.native || selected.kind !== 'online' || selected.unavailable ||
        !window.HomelabOnlineResume || typeof window.HomelabOnlineResume.select !== 'function')) return false;
    if (snapshot.target) {
      if (!snapshot.target.card || snapshot.target.card.id !== work.card.id || !!snapshot.target.card.name !== !!work.card.name) return false;
      work = snapshot.target;
    }
    if (work.card.name && (!Number.isInteger(work.season) || work.season < 0 || !Number.isInteger(work.episode) || work.episode <= 0)) return false;
    var scope = sync.scope(), activity = L.Activity.active(), source = work.homelab_online, movie = Object.assign({}, work.card), pref = preferences();
    var tracks = L.HomelabGstAudio && L.HomelabGstAudio.preferences ? L.HomelabGstAudio.preferences(work) : work.homelab_track_preferences;
    var voice = sourceVoice(source, work.card) || sourceVoice({voice: tracks && tracks.audio && tracks.audio.title}, work.card);
    var cursor = progressCursor((movie.name ? 'tv_' : 'movie_') + movie.id, null, work);
    var context = {scope: scope, cursor: cursor, season: work.card.name ? work.season : 0, episode: +work.episode || 1, voice: voice, excludeProvider: source && source.provider || '',
      position: Number.isFinite(snapshot.position) ? Math.max(0, snapshot.position) : 0, duration: Number.isFinite(snapshot.duration) ? snapshot.duration : 0, quality: qualityHeight(Object.keys(work.quality || {}).length === 1 ? Object.keys(work.quality)[0] : '') || pref.quality};
    context.next = !!work.card.name && (work.season !== +playing.season || work.episode !== +playing.episode);
    if (snapshot.otherVoice) { context.excludeVoice = voice; context.voice = ''; }
    var modal = L.Modal, torrentModal = modal && modal.opened && modal.opened() && modal.render && modal.render().find('.torrent-files').length ? modal.render()[0] : null;
    var care = window.HomelabPlayerCare;
    if (care && care.handoff) care.handoff(L.Player.playdata());
    L.Player.close();
    if (torrentModal && sync.scope() === scope && !L.Player.opened() && L.Activity.active() === activity && modal.opened() && modal.render()[0] === torrentModal) modal.close();
    setTimeout(function () {
      if (sync.scope() !== scope || L.Activity.active() !== activity || L.Player.opened()) return;
      var adapter = window.HomelabOnlineResume;
      if (selected && adapter && adapter.select && adapter.select(selected, movie,
        {season: context.season, episode: context.episode}, context.quality, context)) return;
      if (sameProvider && source && adapter && adapter.valid(source)) {
        if (!adapter.resume({card: (movie.name ? 'tv_' : 'movie_') + movie.id, online: Object.assign({}, source), season: context.season, episode: context.episode, position: context.position}, movie,
          function () { L.Noty.show('Источник не ответил. Выберите другой вариант'); }, {quality: context.quality, fromDuration: context.duration, cursor: cursor})) L.Noty.show('Откройте источник заново');
      } else pushPicker({component: COMPONENT, title: context.next ? 'Следующая серия' : 'Другой источник', movie: movie}, {homelab_recovery: context});
    }, 0);
    return true;
  }
  // ── Styles, registration and the public API ──
  $('head').append($('<style></style>').text([
    '.homelab-common{position:relative;background:#0d0f13;color:#fafafa;height:100%;display:flex;flex-direction:column;padding:1.15em 4.5% .85em;box-sizing:border-box;overflow:hidden}',
    '.homelab-common>*{position:relative;flex-shrink:0}',
    // Fixed: like on the native card the picture runs under Lampa's transparent header, past the clipped screen.
    '.homelab-common:before{content:"";position:fixed;left:0;top:0;right:0;bottom:0;background:#0d0f13}',
    '.homelab-common>.homelab-common-art{position:fixed;left:0;top:0;right:0;bottom:0;background:radial-gradient(ellipse at 80% 6%,#6a5046,#303b51 38%,#0d0f13 74%) center 28% no-repeat;background-color:#202836;background-size:cover}',
    '.homelab-common-art:after{content:"";position:absolute;left:0;top:0;right:0;bottom:0;background:linear-gradient(180deg,rgba(8,10,14,.5),rgba(8,10,14,0) 18%),linear-gradient(90deg,rgba(8,10,14,.94),rgba(8,10,14,.64) 38%,rgba(8,10,14,.08) 80%),linear-gradient(0deg,#0d0f13 0%,#0d0f13 43%,rgba(13,15,19,.72) 58%,rgba(13,15,19,.05) 87%)}',
    '.homelab-common-head{padding:1.7em 0 .35em;text-shadow:0 .1em .45em rgba(0,0,0,.7)}',
    '.homelab-common-heading{font-size:3.75em;font-weight:800;letter-spacing:.105em;text-transform:uppercase;line-height:1.12;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.homelab-common-heading.is-long{font-size:2.4em;letter-spacing:.01em;text-transform:none}',
    '.homelab-common-facts{display:flex;align-items:center;color:#e5e6e9;white-space:nowrap;overflow:hidden}',
    '.homelab-common-facts:not(:empty){margin-top:.55em}',
    '.homelab-common-facts>*+*:before{content:"·";padding:0 .65em;opacity:.7}',
    '.homelab-common-year{color:#d2d5db}',
    '.homelab-common-footer{display:flex;align-items:center;padding-top:.7em;color:#c1c5cb;font-size:.86em}',
    '.homelab-common-status{min-width:0;margin-left:auto;padding-left:1em;display:flex;align-items:center;opacity:.78}',
    '.homelab-common-status.is-loading{opacity:.9}.homelab-common-status.has-errors .homelab-common-status-text{color:#dfc154}',
    '.homelab-common-status-text{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.homelab-common-spinner{display:none;width:.8em;height:.8em;margin-right:.5em;flex-shrink:0;border-radius:100%;border:.14em solid rgba(255,255,255,.2);border-top-color:#fff;-webkit-animation:homelab-common-spin .9s linear infinite;animation:homelab-common-spin .9s linear infinite}',
    '.homelab-common-status.is-loading .homelab-common-spinner{display:block}',
    '.homelab-common-bar{display:none;width:5em;height:.2em;margin-left:.8em;flex-shrink:0;border-radius:.2em;background:rgba(255,255,255,.12);overflow:hidden}',
    '.homelab-common-status.is-loading .homelab-common-bar{display:block}',
    '.homelab-common-bar-fill{height:100%;background:#fff;-webkit-transform-origin:0 50%;transform-origin:0 50%;-webkit-transform:scaleX(0);transform:scaleX(0);-webkit-transition:-webkit-transform .4s;transition:transform .4s}',
    '@-webkit-keyframes homelab-common-spin{to{-webkit-transform:rotate(360deg)}}@keyframes homelab-common-spin{to{transform:rotate(360deg)}}',
    '@-webkit-keyframes homelab-common-pulse{50%{opacity:.4}}@keyframes homelab-common-pulse{50%{opacity:.4}}',
    // Episode strip.
    '.homelab-common-eps{display:none;width:100%;max-width:36em;margin-top:1em;font-variant-numeric:tabular-nums}',
    '.homelab-common-eps.is-expanded{display:block}',
    '.homelab-common-eps-top{display:flex;align-items:center;flex-wrap:wrap;margin-bottom:.3em}',
    '.homelab-common-eps-top>*{margin-bottom:.35em}',
    '.homelab-common-season,.homelab-common-ep,.homelab-common-eps-arrow{box-sizing:border-box;position:relative;display:flex;align-items:center;justify-content:center;height:2.55em;border-radius:.58em;background:#202b33;color:#f6f7f8;font-weight:600;white-space:nowrap}',
    '.homelab-common-season{padding:0 .9em;margin-right:auto}',
    '.homelab-common-season:after{content:"";width:.38em;height:.38em;border:solid currentColor;border-width:0 .11em .11em 0;transform:rotate(45deg);margin:-.2em .08em 0 .8em}',
    '.homelab-common-eps-total{font-size:.92em;color:#e3e8ec;text-shadow:0 .08em .25em #080b10;padding-left:.6em}',
    '.homelab-common-eps-arrow{width:2.55em;margin-left:.45em}',
    '.homelab-common-eps-grid{display:flex;flex-wrap:wrap;margin:0 -.2em -.4em}',
    '.homelab-common-ep{width:calc(10% - .4em);margin:0 .2em .4em}',
    '.homelab-common-ep.is-watched{color:#b6c1ca}',
    '.homelab-common-ep.is-watched:after,.homelab-common-ep-bar{position:absolute;left:.48em;bottom:.22em;height:.14em;border-radius:.1em;background:currentColor}',
    '.homelab-common-ep.is-watched:after{content:"";right:.48em;opacity:.65}',
    '.homelab-common-ep-bar{max-width:calc(100% - .96em)}',
    '.homelab-common-ep.is-current{background:#302c24;color:#f1ce7b;box-shadow:inset 0 0 0 .1em #f1ce7b}',
    '.homelab-common .homelab-common-eps .selector.focus{outline:0;background:#fafbfc;color:#101419;box-shadow:none}',
    '.homelab-common .homelab-common-eps .is-current.focus{box-shadow:inset 0 -.19em 0 #f1ce7b}',
    '.homelab-common-eps.is-expanded+.homelab-common-head{padding-top:.85em}',
    // Filters.
    '.homelab-common-filters,.homelab-common-path{display:flex;align-items:center;white-space:nowrap}',
    '.homelab-common-path{margin-right:auto;letter-spacing:.145em;font-size:.77em;font-weight:700;text-transform:uppercase}',
    '.homelab-common-path svg{width:1.45em;height:1.45em;margin-right:.65em}',
    '.homelab-common-path span:after{content:"";display:inline-block;width:1.3em;height:1px;background:rgba(255,255,255,.55);margin:0 .75em;vertical-align:middle}',
    '.homelab-common-filter,.homelab-common-summary{display:flex;align-items:center;min-height:2.65em;font-size:.93em;padding:.6em 1em;margin-left:.72em;border-radius:2em;background:rgba(18,21,28,.84);box-sizing:border-box}',
    '.homelab-common .homelab-common-filter.selector.focus{outline:0;background:#fff;color:#101419}',
    '.homelab-common-display{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;margin:.4em 0 .65em;line-height:1.3}',
    '.homelab-common-display-title{font-weight:600;margin:.45em .75em .45em 0}',
    '.homelab-common-view{display:flex;border-radius:2em;padding:.22em;background:#171a22;box-shadow:inset 0 0 0 1px #414651}',
    '.homelab-common-tab{padding:.52em 1em;color:#d4d8e1;font-size:.92em;white-space:nowrap;border-radius:2em;text-align:center}',
    '.homelab-common-tab.selected{background:#444c5c;color:#fff;box-shadow:inset 0 0 0 1px #677286}',
    '.homelab-common-tab:before{content:"";display:inline-block;width:.44em;height:.44em;border-radius:50%;margin-right:.45em;vertical-align:.12em}.homelab-common-tab.selected:before{background:currentColor}',
    '.homelab-common .homelab-common-tab.selector.focus{background:#fff;color:#101419;outline:0;box-shadow:0 0 0 .1em #fff}',
    '@media(hover:hover){.homelab-common .homelab-common-tab.selector:hover{background:#fff;color:#101419;box-shadow:0 0 0 .1em #fff}}',
    '.homelab-common-other-voices,.homelab-common-summary{min-width:0;max-width:46%;overflow:hidden;text-overflow:ellipsis}',
    '.homelab-common-summary-icon{flex-shrink:0;width:1.1em;height:1.1em;margin-right:.5em;opacity:.75;background:url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%23fff%27 stroke-width=%272%27 stroke-linecap=%27round%27%3E%3Cpath d=%27M4 7h9M19 7h1M4 17h3M13 17h7%27/%3E%3Ccircle cx=%2716%27 cy=%277%27 r=%272.4%27/%3E%3Ccircle cx=%2710%27 cy=%2717%27 r=%272.4%27/%3E%3C/svg%3E") center/contain no-repeat}',
    '.homelab-common-summary-text{min-width:0;line-height:1.35;opacity:.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.homelab-common-summary-go{flex-shrink:0;margin-left:.45em;font-size:1.35em;line-height:1;opacity:.75}',
    '.homelab-common .homelab-common-summary.selector.focus{outline:0;background:#fff;color:#000;box-shadow:none}.homelab-common-summary.focus .homelab-common-summary-text,.homelab-common-summary.focus .homelab-common-summary-icon{opacity:1}.homelab-common-summary.focus .homelab-common-summary-go{opacity:.7}.homelab-common-summary.focus .homelab-common-summary-icon{background-image:url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%272%27 stroke-linecap=%27round%27%3E%3Cpath d=%27M4 7h9M19 7h1M4 17h3M13 17h7%27/%3E%3Ccircle cx=%2716%27 cy=%277%27 r=%272.4%27/%3E%3Ccircle cx=%2710%27 cy=%2717%27 r=%272.4%27/%3E%3C/svg%3E")}',
    '.homelab-common-recovery{display:flex;align-items:center;flex-wrap:wrap;margin:.7em 0 0;line-height:1.3;font-size:.9em;color:#efe1bf}',
    '.homelab-common-recovery-voice{padding:.25em .8em;border-radius:1em;background:rgba(255,255,255,.12);color:#fff;font-weight:600;margin-right:1em}.homelab-common-recovery-voice.is-none{background:transparent;color:#efe1bf;padding-left:0}',
    '.homelab-common-recovery-note{font-size:.9em;opacity:.65}',
    '.homelab-common .selector.focus{outline:.16em solid #fff;outline-offset:.12em;background:rgba(255,255,255,.16)}',
    '.homelab-common-main{flex:1;min-height:0;display:flex;-webkit-transition:opacity .25s;transition:opacity .25s}',
    '.homelab-common.is-settings .homelab-common-main,.homelab-common.is-settings .homelab-common-head,.homelab-common.is-settings .homelab-common-filters,.homelab-common.is-settings .homelab-common-herobox{opacity:.35}',
    '.homelab-common-main>.scroll{flex:1 1 0;min-width:0;height:100%}',
    // The screen takes Lampa's layer height (window minus head and the phone's bottom bar); the list fills what the
    // head leaves instead of its own window-based height, so its end stays above the bottom bar and it scrolls.
    '.homelab-common-list{padding:.32em}',
    '.homelab-common-result{position:relative;display:flex;align-items:center;width:100%;padding:.52em 1em;min-height:3.1em;border-radius:.56em;margin:0 0 .46em;box-sizing:border-box;background:rgba(35,38,46,.86)}',
    '.homelab-common .homelab-common-result.focus{outline:0;opacity:1;background:#32363f;box-shadow:0 0 0 .17em #fff}',
    '.homelab-common-icon{flex-shrink:0;width:1.15em;height:1.15em;margin-right:1em;color:#c3c6cd}',
    '.homelab-common-icon svg{display:block;width:100%;height:100%}',
    '.homelab-common-icon path:last-child,.is-torrent .homelab-common-icon path:first-child{display:none}',
    '.is-torrent .homelab-common-icon path:last-child{display:block}',
    '.homelab-common-disclosure{display:flex;align-items:center;justify-content:center;flex-shrink:0;font-size:1.65em;line-height:1;width:1.6em;height:1.6em;min-width:40px;min-height:40px;margin:-.2em -.52em -.2em .1em;color:#c4c6cf}',
    '.homelab-common-result.is-native{opacity:.85}.homelab-common-result.is-unavailable{opacity:.55}',
    '.homelab-common-meta{min-width:0;flex:1}',
    '.homelab-common-text{display:flex;align-items:center;min-width:0}',
    '.homelab-common-name{flex:1 1 0;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.homelab-common-voice{font-size:1.08em;font-weight:600}',
    '.homelab-common-tag{display:none;margin-left:.6em;font-size:.62em;font-weight:800;letter-spacing:.1em;text-transform:uppercase;opacity:.7;vertical-align:.2em}',
    '.homelab-common-result.is-mine .homelab-common-tag{display:inline}',
    '.homelab-common-match{font-size:.82em;color:#d8c39a;margin-top:.2em}',
    '.homelab-common-line{flex:0 1 auto;max-width:55%;margin-left:1em;font-size:.92em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right}',
    '.homelab-common-details{opacity:.8}',
    '.homelab-common-badge{display:inline-block;margin-left:.8em;opacity:.8}',
    '.homelab-common-badge.is-seeds{color:#a5d15f;opacity:1}.homelab-common-badge.is-dead{color:#e17171;opacity:1}',
    '.homelab-common-badge.is-warn{color:#ffc579;opacity:1;font-weight:600}',
    '.homelab-common-badge.is-subs{opacity:.7}',
    '.homelab-common-badge.is-subs:before{content:"CC";display:inline-block;font-size:.72em;font-weight:800;line-height:1.2;border:.14em solid currentColor;border-radius:.25em;padding:0 .25em;margin-right:.35em;vertical-align:.1em}',
    '.homelab-common-quality{flex-shrink:0;display:flex;align-items:center;margin-left:1em}',
    // Quality: Lampa's outlined age-badge look, one colour for every height.
    '.homelab-common-q{display:inline-block;font-size:.8em;padding:.2em .5em;border-radius:.2em;min-width:3em;text-align:center;white-space:nowrap;box-sizing:border-box;border:1px solid rgba(255,255,255,.6)}',
    '.homelab-common-q.is-none{border:0;opacity:.4}.homelab-common-q.is-off{border:0;color:#e17171;font-size:.74em}',
    '.homelab-common-q-note{width:1.2em;margin-left:.5em;font-size:.8em;white-space:nowrap;overflow:hidden}',
    '.homelab-common-q-note>span:not(.homelab-common-check),.homelab-common-q-note:not(.is-measured){display:none}',
    '.homelab-common-q-note.is-measured{color:#a5d15f}',
    '.homelab-common-check{display:inline-block;width:1.1em;height:1.1em;vertical-align:-.2em;margin-right:.15em}.homelab-common-check svg{display:block;width:100%;height:100%}',
    '.homelab-common-play,.homelab-common-progress,.homelab-common-time{display:none}',
    '.homelab-common-wait{align-self:flex-start;line-height:1.35;padding:.85em 1.25em;margin:1em 0 1.1em;color:#e5e8ed;background:#242831;border-radius:.56em}',
    '.homelab-common-herobox{margin:1em 0 1.1em}',
    '.homelab-common .homelab-common-result.is-hero{padding:0;margin:0;width:fit-content;max-width:78%;background:none;box-shadow:none}',
    '.homelab-common-result.is-hero .homelab-common-icon,.homelab-common-result.is-hero .homelab-common-tag{display:none}',
    '.homelab-common-result.is-hero .homelab-common-play{display:flex;align-items:center;flex-shrink:0;padding:.88em 1.27em .88em .98em;font-size:1.1em;font-weight:700;margin-right:1em;border-radius:.52em;background:#30343c;color:white}',
    '.homelab-common-play svg{width:1.32em;height:1.32em;margin-right:.52em}',
    '.homelab-common-result.is-hero.focus .homelab-common-play{background:#fbfaf7;color:#121419;box-shadow:0 .3em 1.3em rgba(9,14,22,.45)}',
    '.homelab-common-result.is-hero .homelab-common-meta{flex:0 1 auto;min-width:0;text-shadow:0 .08em .35em #080a0e}',
    '.homelab-common-result.is-hero .homelab-common-name{flex:0 0 auto;max-width:42%}',
    '.homelab-common-result.is-hero .homelab-common-line{font-size:.84em;margin-left:.75em;min-width:0;max-width:none}',
    '.homelab-common-result.is-hero .homelab-common-quality{margin-left:.7em;order:1}',
    '.homelab-common-result.is-hero .homelab-common-disclosure{order:2}',
    '.homelab-common-result.is-hero .homelab-common-progress{display:block;margin:.35em 0;height:.24em;background:rgba(255,255,255,.25);border-radius:1em;overflow:hidden}',
    '.homelab-common-progress-fill{height:100%;background:#ffc180}',
    '.homelab-common-result.is-hero .homelab-common-time{display:block;font-size:.84em;color:#e4e6eb}',
    '.homelab-common-result.is-hero .homelab-common-time.hide,.homelab-common-result.is-hero .homelab-common-progress.hide{display:none}',
    // Headings and folds.
    '.homelab-common-label{margin:.9em 0 .65em;font-size:1.12em;font-weight:600;letter-spacing:-.02em}',
    '.homelab-common-label:first-child{margin-top:0}',
    '.homelab-common-section{margin:0 0 .46em;padding:.9em 1em;border-radius:.56em;background:#20232b;color:#e0e5eb}',
    '.homelab-common .homelab-common-section.focus{outline:0;box-shadow:0 0 0 .17em #fff;background:#32363f;color:#fff}',
    '.homelab-common-more{padding:.7em;text-align:center;border-radius:.7em;background:rgba(255,255,255,.04)}',
    '.homelab-common-skeleton{height:2.6em;margin-bottom:.3em;border-radius:.7em;background:rgba(255,255,255,.05);-webkit-animation:homelab-common-pulse 1.4s ease-in-out infinite;animation:homelab-common-pulse 1.4s ease-in-out infinite}',
    '.homelab-common-empty{padding:3em 1em;text-align:center}.homelab-common-empty-title{font-size:1.5em;font-weight:600;margin-bottom:.5em}.homelab-common-empty-hint{opacity:.6}.homelab-common-retry{display:inline-block;margin-top:1.2em;padding:.8em 1.4em;border-radius:.56em;background:#30343c}.homelab-common .homelab-common-retry.selector.focus{outline:0;background:#fff;color:#101419}',
    '.homelab-common>.homelab-common-detail{position:absolute;top:0;bottom:0;right:0;width:30em;max-width:94%;z-index:5;box-sizing:border-box;display:flex;flex-direction:column;padding:2em 1.6em;background:#14171d;box-shadow:-1em 0 3em rgba(0,0,0,.4);overflow:hidden}',
    '.homelab-common-detail-top{display:flex;align-items:center;margin-bottom:1em}',
    '.homelab-common-ring{min-width:3.4em;height:2.1em;padding:0 .7em;flex-shrink:0;margin-right:.9em;border-radius:.2em;border:1px solid #fff;box-sizing:border-box;display:flex;align-items:center;justify-content:center;font-size:.95em;white-space:nowrap}',
    '.homelab-common-ring.is-off{border-color:#e17171;color:#e17171;font-size:.6em}',
    '.homelab-common-detail-name{min-width:0}',
    '.homelab-common-detail-voice{font-size:1.3em;font-weight:700;letter-spacing:-.01em;line-height:1.2;max-height:2.4em;overflow:hidden}',
    '.homelab-common-detail-kind{font-size:.85em;opacity:.55;margin-top:.25em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.homelab-common-verdict{font-size:.88em;padding:.6em .9em;border-radius:.7em;margin-bottom:.9em;background:rgba(255,255,255,.06);color:rgba(255,255,255,.7)}',
    '.homelab-common-verdict.is-ok{background:rgba(165,209,95,.12);color:#a5d15f}.homelab-common-verdict.is-warn{background:rgba(223,193,84,.12);color:#dfc154}.homelab-common-verdict.is-bad{background:rgba(225,113,113,.12);color:#e17171}',
    '.homelab-common-detail-subs{font-size:.86em;opacity:.7;margin:-.2em 0 .9em}',
    '.homelab-common-detail-label{font-size:1em;opacity:.8;margin-bottom:.6em}',
    '.homelab-common-reliability{font-size:.87em;line-height:1.4;margin-bottom:.9em;color:#d4dae4}',
    '.homelab-common-sources{min-height:0;overflow-x:hidden;overflow-y:auto}',
    '.homelab-common-source{display:flex;align-items:center;padding:.85em .8em;border-radius:.5em;background:rgba(255,255,255,.07);margin-bottom:.55em}',
    '.homelab-common-source-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.homelab-common-source.is-best .homelab-common-source-name{font-weight:700}',
    '.homelab-common-source-value{flex-shrink:0;margin-left:.6em;font-size:.92em;opacity:.8;white-space:nowrap}',
    '.homelab-common-source-value.is-ok{opacity:1;color:#a5d15f}.homelab-common-source-value.is-warn{opacity:1;color:#dfc154}.homelab-common-source-value.is-bad{opacity:1;color:#e17171}',
    '.homelab-common .homelab-common-detail .homelab-common-source.focus{outline:0;background:#fff;color:#000}',
    '.homelab-common-source.focus .homelab-common-source-value{color:#000;opacity:.8}',
    '.homelab-common.is-picking>div:not(.homelab-common-detail){opacity:.35;pointer-events:none}',
    '.homelab-common-keys{margin-top:auto;padding-top:1em;font-size:.95em;opacity:.85}',
    '.homelab-common-hint{display:flex;align-items:center;white-space:nowrap;flex-shrink:0}',
    '.homelab-common-hint kbd{font:inherit;font-weight:600;padding:.12em .46em;color:#f2f4f8;border-radius:.34em;border:1px solid rgba(255,255,255,.4);margin-right:.6em}',
    '.homelab-common-hint span{margin-right:1.5em}',
    '.homelab-common-section.is-torrent{display:flex;align-items:center;padding:.55em 1em;min-height:3.1em}',
    '.homelab-common-count{margin-left:auto;color:#c3c6cd;font-size:.92em}',
    '.homelab-common-settings{position:absolute;top:0;right:0;bottom:0;width:26em;max-width:92%;z-index:5;box-sizing:border-box;display:flex;flex-direction:column;padding:2em 1.6em 1.4em;background:rgba(16,19,22,.98);border-left:.08em solid rgba(255,255,255,.08);box-shadow:-2em 0 4em rgba(0,0,0,.5)}',
    '.homelab-common-settings-title{font-size:1.5em;font-weight:700;margin-bottom:1em}',
    '.homelab-common-settings-list{position:relative;flex:1;min-height:0;overflow:hidden}',
    // Phones scroll natively and have no remote: the parameters list scrolls, values are tapped, the side panel
    // (its list is picked with →) and the key hints are left out.
    'body.true--mobile .homelab-common-settings-list{overflow-y:auto;-webkit-overflow-scrolling:touch}',
    'body.true--mobile .homelab-common-detail,body.true--mobile .homelab-common-hint,body.true--mobile .homelab-common-keys,body.true--mobile .homelab-common-settings-hint{display:none!important}',
    '.homelab-common-setting{padding:.65em .8em .4em;border-radius:.9em;margin-bottom:.4em;border:.12em solid transparent}',
    '.homelab-common-setting-label{font-size:.7em;font-weight:600;letter-spacing:.14em;text-transform:uppercase;opacity:.5;margin-bottom:.45em}',
    '.homelab-common-setting-note{font-size:.8em;color:#c3c6cd;margin:.2em 0 .45em;line-height:1.35}',
    '.homelab-common-setting-values{display:flex;flex-wrap:wrap}',
    '.homelab-common-setting-value,.homelab-common-setting-more{padding:.35em .85em;border-radius:2em;margin:0 .35em .35em 0;font-size:.9em;background:rgba(255,255,255,.07);opacity:.7}',
    '.homelab-common-setting-more{background:none}',
    '.homelab-common-setting-value.selected{background:rgba(255,255,255,.22);opacity:1;font-weight:600}',
    '.homelab-common .homelab-common-setting.focus{outline:0;border-color:rgba(255,255,255,.55);background:rgba(255,255,255,.05)}',
    '.homelab-common-setting.focus .homelab-common-setting-value.selected{background:#fff;color:#000}',
    '.homelab-common-setting.is-button{text-align:center;padding:.8em;margin-top:.4em;background:rgba(255,255,255,.07)}',
    '.homelab-common .homelab-common-setting.is-button.focus{background:#fff;color:#000}',
    '.homelab-common-settings-hint{font-size:.78em;opacity:.4;margin-top:1em}',
    '.homelab-common .hide{display:none}',
    '@media(max-width:900px){.homelab-common>.homelab-common-detail{display:none}.homelab-common-summary{max-width:48%}.homelab-common .homelab-common-result.is-hero{max-width:100%}}',
    '@media(max-width:600px){',
    '.homelab-common{padding:1em;font-size:14px}',
    '.homelab-common-filter,.homelab-common-summary{min-height:3.55em}',
    '.homelab-common-summary-icon{margin-right:.3em}',
    '.homelab-common-ep,.homelab-common-season,.homelab-common-eps-arrow{height:44px}',
    '.homelab-common-ep{width:calc(20% - .4em)}',
    '.homelab-common-eps-arrow{width:44px}',
    '.homelab-common-path span,.homelab-common-path svg,.homelab-common-hint{display:none}',
    '.homelab-common-path{font-size:.72em;letter-spacing:.06em}',
    '.homelab-common-filters{flex-wrap:wrap}',
    '.homelab-common-heading,.homelab-common-heading.is-long{font-size:1.85em}',
    '.homelab-common-filter,.homelab-common-summary{font-size:.84em;padding:.55em .72em;margin-left:.35em;max-width:100%}',
    '.homelab-common-summary-go{display:none}',
    '.homelab-common-summary{min-width:9.2em;max-width:46%}',
    '.homelab-common-view{width:100%;box-sizing:border-box}.homelab-common-tab{flex:1;padding:.55em .25em;display:flex;align-items:center;justify-content:center;min-height:44px;box-sizing:border-box}',
    '.homelab-common-status{padding-left:0;margin-left:0}.homelab-common-status.has-errors .homelab-common-status-text{white-space:normal}',
    '.homelab-common-settings{width:100%;max-width:100%}',
    '.homelab-common-text{flex-wrap:wrap}',
    '.homelab-common-result .homelab-common-line,.homelab-common-result.is-hero .homelab-common-line{order:3;flex-basis:100%;max-width:100%;margin:.28em 0 0;text-align:left}',
    '.homelab-common-result.is-hero .homelab-common-name{flex:1 1 0;max-width:none;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:break-word}',
    '.homelab-common-year:last-child{min-width:0;overflow:hidden;text-overflow:ellipsis}',
    '.homelab-common-facts>*:not(:last-child){flex-shrink:0}',
    '.homelab-common-result.is-hero .homelab-common-meta{flex:1}',
    '.homelab-common-result.is-hero .homelab-common-play{padding:.9em .7em;font-size:.94em;margin-right:.75em}',
    '.homelab-common-result.is-hero .homelab-common-quality{margin-left:.35em}',
    '.homelab-common-icon{display:none}',
    '}',
    '@media(max-width:500px){.homelab-common-path,.homelab-common-part~.homelab-common-year:nth-child(n+4){display:none}.homelab-common-filters{justify-content:space-between}.homelab-common .homelab-common-result.is-hero{width:100%;flex-direction:column;align-items:stretch}.homelab-common-result.is-hero .homelab-common-play{align-self:flex-start;margin:0 0 .8em}.homelab-common-result.is-hero .homelab-common-meta{flex:auto}}',
    '@media(max-height:500px) and (orientation:landscape){.homelab-common{padding-top:.4em;padding-bottom:.3em;font-size:12px}.homelab-common-head{padding:.45em 0 0}.homelab-common-heading,.homelab-common-heading.is-long{font-size:1.6em}.homelab-common-facts{display:none}.homelab-common-footer{padding-top:.25em}.homelab-common-empty{padding:.6em 1em}.homelab-common-herobox{margin:.45em 0}.homelab-common-result.is-hero .homelab-common-play{padding:.55em .8em}}'
  ].join('')));
  L.Component.add(COMPONENT, Common);
  L.Listener.follow('full', function (event) {
    if (event.type !== 'complite') return;
    addButton(event.data.movie, event.object.activity.render());
    prefetch(event.data.movie, event.object, event.object.activity.render());
  });
  var active = L.Activity.active(); if (active && active.component === 'full' && active.activity) addButton(active.card, active.activity.render());
  window.HomelabSources = {Search: Search, sourceVoice: sourceVoice, directIdentity: directIdentity, quality: qualityHeight, voiceMatch: voiceMatch, preferences: preferences, describeRelease: describeRelease, canonVoice: canonVoice, voiceLabel: voiceLabel, releaseVoices: releaseVoices, compareRows: compareRows, groupRows: groupRows, browse: browse, resume: resumeSource, recover: recover};
})(typeof setTimeout === 'function' && setTimeout, typeof clearTimeout === 'function' && clearTimeout);
