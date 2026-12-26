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
