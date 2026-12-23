/*
 * GoToCinema Bilingual Voice Search & Navigation Engine
 * Hands-free English + Bengali + Banglish voice search & navigation
 * using browser Web Speech API and existing client-side TMDB config.
 */
(function (window, document) {
  'use strict';

  var VOICE_INTERIM_COMMIT_MS = 950;
  var VOICE_DEDUPE_WINDOW_MS = 2500;
  var RETRY_DELAYS_MS = [150, 300, 600, 1000, 1500];
  var TMDB_TIMEOUT_MS = 10000;
  var MAX_PAGES = 5;
  var POSTER_PATH_RE = /^\/[a-zA-Z0-9._-]+\.(?:jpg|jpeg|png|webp)$/i;

  // ── BENGALI DIGIT HELPERS ──────────────────────────────────────────────────
  var BN_DIGIT_MAP = {
    '\u09E6': '0', '\u09E7': '1', '\u09E8': '2', '\u09E9': '3', '\u09EA': '4',
    '\u09EB': '5', '\u09EC': '6', '\u09ED': '7', '\u09EE': '8', '\u09EF': '9'
  };

  function toAsciiDigits(str) {
    return String(str || '').replace(/[\u09E6-\u09EF]/g, function (ch) {
      return BN_DIGIT_MAP[ch] || ch;
    });
  }

  function escapeHtml(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // ── 1. TRANSCRIPT HELPERS ──────────────────────────────────────────────────
  function normalizeSpokenQuery(raw) {
    return String(raw || '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[.。,!?;:।…]+$/g, '')
      .trim();
  }

  function getVoiceRetryDelayMs(attempt) {
    var idx = Math.max(0, Math.min(attempt | 0, RETRY_DELAYS_MS.length - 1));
    return RETRY_DELAYS_MS[idx];
  }

  function shouldCommitTranscript(raw, lastCommitted, now, candidateSource) {
    var normalized = normalizeSpokenQuery(raw);
    if (normalized.length < 2) return false;
    if (!lastCommitted) return true;
    // Critical: consecutive final commands (e.g., "next", "next") ALWAYS fire immediately
    if (candidateSource === 'final' && lastCommitted.source === 'final') return true;
    if (
      normalized.toLowerCase() === lastCommitted.text.toLowerCase() &&
      now - lastCommitted.at < VOICE_DEDUPE_WINDOW_MS
    ) {
      return false;
    }
    return true;
  }

  // ── 2. VOICE COMMAND PARSER ────────────────────────────────────────────────
  var CLEAR_HOME_PHRASES = new Set([
    'clear', 'cleare', 'clear all', 'clear list', 'clear home', 'cleare home',
    'home', 'go home', 'back home', 'home page', 'reset', 'new search', 'close all',
    'হোম', 'ক্লিয়ার', 'ক্লিয়ার হোম', 'হোম পেজ', 'সব মুছে ফেলো', 'মুছে ফেলো', 'নতুন সার্চ', 'রিসেট'
  ]);
  var NEXT_PHRASES = new Set([
    'next', 'next one', 'next movie', 'next show', 'next anime', 'next item', 'forward',
    'porer', 'porerta', 'porer ta', 'paser', 'paserta', 'paser ta', 'shamner', 'samner',
    'নেক্সট', 'পরের', 'পরেরটা', 'পাশেরটা', 'পাশের', 'সামনের', 'সামনেরটা'
  ]);
  var PREV_PHRASES = new Set([
    'prev', 'previous', 'previous one', 'previous movie', 'previous show', 'previous anime',
    'previous item', 'ager', 'agerta', 'ager ta',
    'আগের', 'আগেরটা', 'প্রিভিয়াস'
  ]);
  var LIST_PHRASES = new Set([
    'list', 'back to list', 'show list', 'all posters', 'all results', 'close', 'exit',
    'লিস্ট', 'সব পোস্টার', 'বন্ধ করো', 'বন্ধ করুন'
  ]);
  var BACK_PHRASES = new Set([
    'back', 'go back', 'return', 'previous page',
    'পেছনে', 'পিছনে', 'ফিরে যাও', 'ফিরে যান', 'ব্যাক'
  ]);

  var ACTION_WORDS = new Set([
    'play', 'ple', 'open', 'watch', 'start', 'chalu', 'chalao', 'chala', 'chalan',
    'kholo', 'khulun', 'dekhao', 'dekhan',
    'প্লে', 'ওপেন', 'চালাও', 'চালান', 'চালু', 'খোলো', 'খুলুন', 'দেখাও', 'দেখান'
  ]);

  var CONNECTOR_WORDS = new Set([
    'number', 'numberta', 'numer', 'numerta', 'nuber', 'numbr', 'nombor', 'nomborta',
    'nombr', 'nambor', 'namborta', 'nambar', 'no', 'num', 'ta', 'ti', 'the', 'item',
    'movie', 'movieta', 'chobi', 'chobita', 'chhobi', 'sobi', 'sobita', 'sovi',
    'boi', 'boita', 'show', 'series', 'natok', 'anime', 'video',
    'koro', 'korun', 'korben', 'dao', 'daw', 'din', 'ektu', 'please', 'eta', 'ota',
    'করে', 'করো', 'করুন', 'করবেন', 'দাও', 'দিন', 'একটু', 'নম্বর', 'নম্বরটা',
    'নাম্বার', 'নাম্বারটা', 'টা', 'টি', 'মুভি', 'মুভিটা', 'ছবি', 'ছবিটা',
    'বই', 'বইটা', 'সিরিজ', 'সিরিজটা', 'নাটক', 'নাটকটা', 'অ্যানিমে'
  ]);

  var WORD_NUMBERS = {
    one: 1, won: 1, first: 1, '1st': 1, 'এক': 1, ek: 1, ekh: 1, ec: 1, ekno: 1,
    two: 2, to: 2, too: 2, second: 2, '2nd': 2, 'দুই': 2, dui: 2, duy: 2, doy: 2,
    three: 3, tree: 3, third: 3, '3rd': 3, 'তিন': 3, tin: 3, tinn: 3, teen: 3, theen: 3,
    four: 4, 'for': 4, fourth: 4, '4th': 4, 'চার': 4, char: 4, car: 4, chaar: 4, charr: 4,
    five: 5, fifth: 5, '5th': 5, 'পাঁচ': 5, pach: 5, pachh: 5, paanch: 5, paach: 5,
    six: 6, sixth: 6, '6th': 6, 'ছয়': 6, choy: 6, chhoy: 6, chhoi: 6, soi: 6, soy: 6,
    seven: 7, seventh: 7, '7th': 7, 'সাত': 7, sat: 7, sath: 7, saat: 7, saath: 7,
    eight: 8, ate: 8, eighth: 8, '8th': 8, 'আট': 8, aat: 8, ath: 8,
    nine: 9, ninth: 9, '9th': 9, 'নয়': 9, noy: 9, noi: 9, noiy: 9,
    ten: 10, tenth: 10, '10th': 10, 'দশ': 10, dosh: 10, dos: 10, dash: 10,
    eleven: 11, 'এগারো': 11, twelve: 12, 'বারো': 12, thirteen: 13, 'তেরো': 13,
    fourteen: 14, 'চৌদ্দ': 14, fifteen: 15, 'পনেরো': 15, sixteen: 16, 'ষোলো': 16,
    seventeen: 17, 'সতেরো': 17, eighteen: 18, 'আঠারো': 18, nineteen: 19, 'উনিশ': 19,
    twenty: 20, 'বিশ': 20
  };

  var DIGIT_SUFFIX_RE = /^(\d{1,3})(?:ta|ti|number|numberta|numer|numerta|nuber|numbr|nombor|nomborta|nombr|nambor|namborta|nambar|st|nd|rd|th|টা|টি|নম্বর|নম্বরটা|নাম্বার|নাম্বারটা)?$/;
  var GLUED_WORD_RE = /^(.+?)(?:numberta|number|numerta|numer|nuber|numbr|nomborta|nombor|nombr|namborta|nambor|nambar|নম্বরটা|নম্বর|নাম্বারটা|নাম্বার|ta|ti|টা|টি)$/;

  function parseNumberToken(token) {
    var m = DIGIT_SUFFIX_RE.exec(token);
    if (m) {
      var n = parseInt(m[1], 10);
      if (n >= 1 && n <= 200) return n;
      return null;
    }
    if (Object.prototype.hasOwnProperty.call(WORD_NUMBERS, token)) {
      return WORD_NUMBERS[token];
    }
    var g = GLUED_WORD_RE.exec(token);
    if (g && Object.prototype.hasOwnProperty.call(WORD_NUMBERS, g[1])) {
      return WORD_NUMBERS[g[1]];
    }
    return null;
  }

  function normalizeCommand(raw) {
    return toAsciiDigits(raw)
      .toLowerCase()
      .replace(/[#.,!?;:।…]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseVoiceNavigationCommand(raw, options) {
    var hasActiveList = Boolean(options && options.hasActiveList);
    var norm = normalizeCommand(raw);
    if (!norm) return null;

    if (CLEAR_HOME_PHRASES.has(norm)) return { type: 'clear' };
    if (NEXT_PHRASES.has(norm)) return { type: 'next' };
    if (PREV_PHRASES.has(norm)) return { type: 'prev' };
    if (LIST_PHRASES.has(norm)) return { type: 'list' };
    if (BACK_PHRASES.has(norm)) return { type: 'back' };

    var tokens = norm.split(' ').filter(Boolean);
    if (tokens.length < 1 || tokens.length > 7) return null;

    var hasAction = false;
    var parsedNumber = null;
    var unrecognizedCount = 0;

    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      if (ACTION_WORDS.has(t)) {
        hasAction = true;
        continue;
      }
      var num = parseNumberToken(t);
      if (num !== null) {
        if (parsedNumber === null) {
          parsedNumber = num;
        } else {
          unrecognizedCount++;
        }
        continue;
      }
      if (CONNECTOR_WORDS.has(t)) {
        continue;
      }
      unrecognizedCount++;
    }

    if (unrecognizedCount > 0 || parsedNumber === null) return null;
    if (hasAction && tokens.length >= 2) return { type: 'play', index: parsedNumber };
    if (hasActiveList && !hasAction) return { type: 'play', index: parsedNumber };
    return null;
  }

  // ── 3. NATURAL-LANGUAGE DISCOVER INTENT PARSER ─────────────────────────────
  var MULTI_WORD_PHRASES = [
    { phrase: 'science fiction', genre: 'sci-fi' },
    { phrase: 'sci fi', genre: 'sci-fi' },
    { phrase: 'romantic comedy', genre: 'comedy' },
    { phrase: 'mar pit', genre: 'action' },
    { phrase: 'tv show', mediaType: 'tv' },
    { phrase: 'tv shows', mediaType: 'tv' },
    { phrase: 'tv series', mediaType: 'tv' },
    { phrase: 'web series', mediaType: 'tv' },
    { phrase: 'television show', mediaType: 'tv' },
    { phrase: 'টিভি শো', mediaType: 'tv' },
    { phrase: 'ওয়েব সিরিজ', mediaType: 'tv' },
    { phrase: 'south korea', country: 'KR' },
    { phrase: 'south korean', country: 'KR' },
    { phrase: 'united states', country: 'US' },
    { phrase: 'united kingdom', country: 'GB' },
    { phrase: 'hong kong', country: 'HK' },
    { phrase: 'new zealand', country: 'NZ' },
    { phrase: 'saudi arabia', country: 'SA' },
    { phrase: 'west bengal', country: 'IN' },
    { phrase: 'k drama', mediaType: 'tv', country: 'KR' },
    { phrase: 'j drama', mediaType: 'tv', country: 'JP' },
    { phrase: 'bangla chobi', language: 'bn', mediaType: 'movie' },
    { phrase: 'bangla chhobi', language: 'bn', mediaType: 'movie' }
  ];

  var MEDIA_TYPE_TOKENS = {
    movie: 'movie', movies: 'movie', film: 'movie', films: 'movie', cinema: 'movie',
    cinemas: 'movie', chobi: 'movie', chhobi: 'movie', shobi: 'movie', choby: 'movie',
    sobi: 'movie', sovi: 'movie', chovi: 'movie', chhovi: 'movie', shoby: 'movie',
    sobee: 'movie', chobee: 'movie', chobhi: 'movie', sobhi: 'movie', boi: 'movie',
    sinema: 'movie', picture: 'movie', pictures: 'movie',
    'মুভি': 'movie', 'সিনেমা': 'movie', 'ছবি': 'movie', 'বই': 'movie', 'চলচ্চিত্র': 'movie', 'ফিল্ম': 'movie',
    tv: 'tv', series: 'tv', show: 'tv', shows: 'tv', natok: 'tv', natak: 'tv',
    serial: 'tv', dharabahik: 'tv', kdrama: 'tv', jdrama: 'tv',
    'সিজন': 'tv', 'সিরিজ': 'tv', 'নাটক': 'tv', 'সিরিয়াল': 'tv',
    anime: 'anime', animes: 'anime', aniame: 'anime', animi: 'anime', enime: 'anime',
    'অ্যানিমে': 'anime', 'এনিমে': 'anime'
  };

  var GENRE_TOKENS = {
    action: 'action', akshan: 'action', marpit: 'action', maarpeet: 'action', maramari: 'action', lorai: 'action',
    'অ্যাকশন': 'action', 'মারামারি': 'action',
    adventure: 'adventure', 'অ্যাডভেঞ্চার': 'adventure',
    animation: 'animation', animated: 'animation', cartoon: 'animation', kartun: 'animation',
    'কার্টুন': 'animation', 'অ্যানিমেশন': 'animation',
    comedy: 'comedy', komedi: 'comedy', funny: 'comedy', hasir: 'comedy', hashir: 'comedy', mojar: 'comedy', moja: 'comedy',
    'কমেডি': 'comedy', 'হাসির': 'comedy', 'মজার': 'comedy',
    crime: 'crime', 'ক্রাইম': 'crime', 'অপরাধ': 'crime',
    documentary: 'documentary', documentaries: 'documentary', 'ডকুমেন্টারি': 'documentary',
    drama: 'drama', 'ড্রামা': 'drama',
    family: 'family', paribarik: 'family', poribarik: 'family', 'পারিবারিক': 'family',
    fantasy: 'fantasy', kalponik: 'fantasy', 'ফ্যান্টাসি': 'fantasy',
    history: 'history', historical: 'history', oitihasik: 'history', otihasik: 'history', 'ইতিহাস': 'history', 'ঐতিহাসিক': 'history',
    horror: 'horror', horor: 'horror', scary: 'horror', ghost: 'horror', vuter: 'horror', bhuter: 'horror',
    bhooter: 'horror', voot: 'horror', bhoot: 'horror', voyer: 'horror', bhoyer: 'horror',
    'হরর': 'horror', 'ভৌতিক': 'horror', 'ভয়ের': 'horror', 'ভূতের': 'horror',
    music: 'music', musical: 'music',
    mystery: 'mystery', rohosso: 'mystery', rohoshsho: 'mystery', rohosyer: 'mystery', goyenda: 'mystery',
    'রহস্য': 'mystery', 'গোয়েন্দা': 'mystery',
    romance: 'romance', romantic: 'romance', love: 'romance', prem: 'romance', premer: 'romance',
    valobasar: 'romance', valobashar: 'romance', bhalobashar: 'romance',
    'রোমান্টিক': 'romance', 'প্রেমের': 'romance', 'ভালোবাসার': 'romance',
    scifi: 'sci-fi', 'sci-fi': 'sci-fi',
    thriller: 'thriller', suspense: 'thriller', 'থ্রিলার': 'thriller',
    war: 'war', juddho: 'war', juddher: 'war', 'যুদ্ধ': 'war', 'যুদ্ধের': 'war',
    western: 'western'
  };

  var LANGUAGE_TOKENS = {
    bangla: 'bn', bengali: 'bn', bangali: 'bn', bangoli: 'bn', 'বাংলা': 'bn',
    english: 'en', inglish: 'en', ingreji: 'en', ingrazi: 'en', 'ইংরেজি': 'en', 'ইংলিশ': 'en',
    hindi: 'hi', 'হিন্দি': 'hi',
    tamil: 'ta', tamila: 'ta', 'তামিল': 'ta',
    telugu: 'te', telegu: 'te', 'তেলেগু': 'te', 'তেলুগু': 'te',
    malayalam: 'ml', 'মালয়ালম': 'ml',
    kannada: 'kn', 'কন্নড়': 'kn',
    punjabi: 'pa', 'পাঞ্জাবি': 'pa',
    marathi: 'mr',
    urdu: 'ur', 'উর্দু': 'ur',
    arabic: 'ar', arbi: 'ar', 'আরবি': 'ar',
    japanese: 'ja', japani: 'ja', 'জাপানি': 'ja',
    korean: 'ko', korian: 'ko', 'কোরিয়ান': 'ko',
    chinese: 'zh', chainij: 'zh', chainiz: 'zh', mandarin: 'zh', 'চাইনিজ': 'zh',
    spanish: 'es', 'স্প্যানিশ': 'es',
    french: 'fr', 'ফ্রেঞ্চ': 'fr',
    german: 'de', 'জার্মান': 'de',
    italian: 'it',
    russian: 'ru',
    turkish: 'tr', turki: 'tr', 'তুর্কি': 'tr',
    thai: 'th', 'থাই': 'th',
    indonesian: 'id',
    persian: 'fa', iranian: 'fa',
    portuguese: 'pt'
  };

  var COUNTRY_TOKENS = {
    bangladesh: 'BD', bangladeshi: 'BD', bangladesher: 'BD', bd: 'BD',
    'বাংলাদেশ': 'BD', 'বাংলাদেশি': 'BD', 'বাংলাদেশের': 'BD',
    india: 'IN', indian: 'IN', bharat: 'IN', bharot: 'IN', bharotio: 'IN', bharotiyo: 'IN',
    kolkata: 'IN', kolkatar: 'IN', 'কলকাতা': 'IN', 'কলকাতার': 'IN',
    'ভারত': 'IN', 'ভারতীয়': 'IN', 'ভারতের': 'IN',
    usa: 'US', us: 'US', america: 'US', american: 'US', hollywood: 'US',
    bollywood: 'IN',
    uk: 'GB', british: 'GB', britain: 'GB', england: 'GB',
    korea: 'KR', japan: 'JP', china: 'CN', france: 'FR', germany: 'DE',
    spain: 'ES', italy: 'IT', russia: 'RU', turkey: 'TR', thailand: 'TH',
    indonesia: 'ID', pakistan: 'PK', pakistani: 'PK', iran: 'IR',
    canada: 'CA', canadian: 'CA', australia: 'AU', australian: 'AU',
    mexico: 'MX', mexican: 'MX', brazil: 'BR', brazilian: 'BR',
    egypt: 'EG', egyptian: 'EG'
  };

  var FILLER_TOKENS = new Set([
    'the', 'a', 'an', 'of', 'in', 'from', 'with', 'for', 'and', 'only', 'all',
    'best', 'top', 'new', 'latest', 'recent', 'popular', 'good', 'great', 'old',
    'classic', 'please', 'show', 'me', 'find', 'list', 'give', 'year', 'language',
    'country', 'genre', 'dekhao', 'dekhaw', 'dekhte', 'chai', 'dao', 'daw', 'din',
    'sob', 'shob', 'sudhu', 'shudhu', 'notun', 'purono', 'purano', 'valo', 'bhalo',
    'sera', 'shera', 'ekta', 'akta', 'gulo', 'gula', 'sal', 'saler', 'salar',
    'vashar', 'bhashar', 'desher',
    'দেখাও', 'দেখান', 'দেখতে', 'চাই', 'দাও', 'দিন', 'সব', 'নতুন', 'পুরনো', 'পুরানো',
    'ভালো', 'সেরা', 'শুধু', 'একটা', 'গুলো', 'সাল', 'সালের', 'দেশের', 'ভাষার'
  ]);

  var MOVIE_GENRE_IDS = {
    action: 28, adventure: 12, animation: 16, comedy: 35, crime: 80, documentary: 99,
    drama: 18, family: 10751, fantasy: 14, history: 36, horror: 27, music: 10402,
    mystery: 9648, romance: 10749, 'sci-fi': 878, thriller: 53, war: 10752, western: 37
  };

  var TV_GENRE_IDS = {
    action: 10759, adventure: 10759, animation: 16, comedy: 35, crime: 80, documentary: 99,
    drama: 18, family: 10751, fantasy: 10765, history: 10768, horror: 9648, music: 10767,
    mystery: 9648, romance: 18, 'sci-fi': 10765, thriller: 9648, war: 10768, western: 37
  };

  var LANGUAGE_LABELS = {
    bn: 'Bangla', en: 'English', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', ml: 'Malayalam',
    kn: 'Kannada', pa: 'Punjabi', mr: 'Marathi', ur: 'Urdu', ar: 'Arabic', ja: 'Japanese',
    ko: 'Korean', zh: 'Chinese', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian',
    ru: 'Russian', tr: 'Turkish', th: 'Thai', id: 'Indonesian', fa: 'Persian', pt: 'Portuguese'
  };

  var COUNTRY_LABELS = {
    BD: 'Bangladesh', IN: 'India', US: 'USA', GB: 'UK', KR: 'Korea', JP: 'Japan', CN: 'China',
    FR: 'France', DE: 'Germany', ES: 'Spain', IT: 'Italy', RU: 'Russia', TR: 'Turkey',
    TH: 'Thailand', ID: 'Indonesia', PK: 'Pakistan', IR: 'Iran', CA: 'Canada', AU: 'Australia',
    MX: 'Mexico', BR: 'Brazil', EG: 'Egypt', HK: 'Hong Kong', NZ: 'New Zealand', SA: 'Saudi Arabia'
  };

  function normalizeDiscoverQuery(raw) {
    return toAsciiDigits(raw)
      .toLowerCase()
      .replace(/sci[\s-]+fi/g, 'sci-fi')
      .replace(/[^\p{L}\p{M}\p{N}\s-]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseDiscoverIntent(raw) {
    var text = normalizeDiscoverQuery(raw);
    if (!text) return null;

    var mediaType = null;
    var genres = [];
    var languageCode = null;
    var countryCode = null;
    var year = null;
    var recognized = false;

    for (var p = 0; p < MULTI_WORD_PHRASES.length; p++) {
      var entry = MULTI_WORD_PHRASES[p];
      var re = new RegExp('(?:^|\\s)' + entry.phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=\\s|$)', 'g');
      if (re.test(text)) {
        recognized = true;
        text = text.replace(re, ' ').replace(/\s+/g, ' ').trim();
        if (entry.genre && genres.indexOf(entry.genre) === -1) genres.push(entry.genre);
        if (entry.mediaType && !mediaType) mediaType = entry.mediaType;
        if (entry.country && !countryCode) countryCode = entry.country;
        if (entry.language && !languageCode) languageCode = entry.language;
      }
    }

    var tokens = text ? text.split(' ').filter(Boolean) : [];
    var unrecognizedCount = 0;

    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (/^(19\d{2}|20[0-2]\d)$/.test(tok)) {
        year = parseInt(tok, 10);
        recognized = true;
      } else if (Object.prototype.hasOwnProperty.call(MEDIA_TYPE_TOKENS, tok)) {
        if (!mediaType) mediaType = MEDIA_TYPE_TOKENS[tok];
        recognized = true;
      } else if (Object.prototype.hasOwnProperty.call(GENRE_TOKENS, tok)) {
        var g = GENRE_TOKENS[tok];
        if (genres.indexOf(g) === -1) genres.push(g);
        recognized = true;
      } else if (Object.prototype.hasOwnProperty.call(LANGUAGE_TOKENS, tok)) {
        if (!languageCode) languageCode = LANGUAGE_TOKENS[tok];
        recognized = true;
      } else if (Object.prototype.hasOwnProperty.call(COUNTRY_TOKENS, tok)) {
        if (!countryCode) countryCode = COUNTRY_TOKENS[tok];
        if (tok === 'hollywood' && !languageCode) languageCode = 'en';
        if (tok === 'bollywood' && !languageCode) languageCode = 'hi';
        recognized = true;
      } else if (FILLER_TOKENS.has(tok)) {
        continue;
      } else {
        unrecognizedCount++;
      }
    }

    if (!recognized || unrecognizedCount > 0) return null;

    var filterDimensionCount = 0;
    if (genres.length) filterDimensionCount++;
    if (languageCode) filterDimensionCount++;
    if (countryCode) filterDimensionCount++;
    if (year !== null) filterDimensionCount++;

    var shouldDiscover =
      (mediaType !== null && filterDimensionCount >= 1) ||
      (mediaType === 'anime' && filterDimensionCount === 0) ||
      filterDimensionCount >= 2;

    if (!shouldDiscover) return null;

    var parts = [];
    if (countryCode) parts.push(COUNTRY_LABELS[countryCode] || countryCode);
    if (languageCode) parts.push(LANGUAGE_LABELS[languageCode] || languageCode.toUpperCase());
    if (genres.length) {
      parts.push(genres.map(function (gk) {
        return gk.split('-').map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join('-');
      }).join(' '));
    }
    if (mediaType === 'movie') parts.push('Movies');
    else if (mediaType === 'tv') parts.push('TV Shows');
    else if (mediaType === 'anime') parts.push('Anime');
    else parts.push('Results');
    if (year !== null) parts.push(String(year));

    return {
      mediaType: mediaType,
      genres: genres,
      languageCode: languageCode,
      countryCode: countryCode,
      year: year,
      filterSummary: parts.join(' ')
    };
  }

  function buildTmdbDiscoverParams(intent, target, page) {
    var params = {
      include_adult: 'false',
      language: 'en-US',
      sort_by: 'popularity.desc',
      page: String(page || 1)
    };
    if (intent.year !== null) {
      if (target === 'movie') params.primary_release_year = String(intent.year);
      else params.first_air_date_year = String(intent.year);
    }
    var genreMap = target === 'tv' ? TV_GENRE_IDS : MOVIE_GENRE_IDS;
    var gIds = [];
    for (var i = 0; i < intent.genres.length; i++) {
      var gid = genreMap[intent.genres[i]];
      if (gid && gIds.indexOf(gid) === -1) gIds.push(gid);
    }
    if (intent.mediaType === 'anime') {
      params.with_original_language = 'ja';
      if (gIds.indexOf(16) === -1) gIds.push(16);
      params.with_genres = gIds.join(',');
    } else {
      if (intent.languageCode) params.with_original_language = intent.languageCode;
      if (intent.countryCode) params.with_origin_country = intent.countryCode;
      if (gIds.length) params.with_genres = gIds.join(',');
      if (
        (intent.mediaType === 'movie' || intent.mediaType === 'tv') &&
        intent.genres.indexOf('animation') === -1
      ) {
        params.without_genres = '16';
      }
    }
    return params;
  }

  function filterStrictDiscoverResults(items, intent) {
    return items.filter(function (item) {
      if (intent.mediaType && item.contentType !== intent.mediaType) return false;
      if (intent.mediaType !== 'anime' && intent.languageCode && item.original_language !== intent.languageCode) {
        return false;
      }
      if (intent.year !== null) {
        var d = item.release_date || item.first_air_date || '';
        if (d.slice(0, 4) !== String(intent.year)) return false;
      }
      return true;
    });
  }

  // ── 4. TMDB NORMALIZATION & PERSON MATCHING ────────────────────────────────
  function normalizePersonName(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function classifyTmdbCategory(item) {
    var rawMedia = item.media_type;
    if (rawMedia !== 'movie' && rawMedia !== 'tv') return null;
    var gIds = Array.isArray(item.genre_ids) ? item.genre_ids : [];
    var isAnim = gIds.indexOf(16) !== -1;
    var origCountry = Array.isArray(item.origin_country) ? item.origin_country : [];
    var isJP = item.original_language === 'ja' || origCountry.indexOf('JP') !== -1;
    if (isAnim && isJP) return 'anime';
    return rawMedia;
  }

  function sanitizePosterPath(p) {
    if (typeof p === 'string' && POSTER_PATH_RE.test(p)) return p;
    return null;
  }

  function normalizeTmdbResults(rawItems) {
    var seen = new Set();
    var out = [];
    for (var i = 0; i < rawItems.length; i++) {
      var item = rawItems[i];
      if (!item || !item.id) continue;
      var rawMedia = item.media_type;
      if (rawMedia !== 'movie' && rawMedia !== 'tv') continue;
      var key = rawMedia + ':' + item.id;
      if (seen.has(key)) continue;
      seen.add(key);
      var category = classifyTmdbCategory(item);
      if (!category) continue;
      var posterPath = sanitizePosterPath(item.poster_path);
      out.push(Object.assign({}, item, {
        media_type: rawMedia,
        contentType: category,
        voiceKey: key,
        poster_path: posterPath
      }));
    }
    out.sort(function (a, b) {
      var ap = a.poster_path ? 1 : 0;
      var bp = b.poster_path ? 1 : 0;
      if (ap !== bp) return bp - ap;
      return (b.popularity || 0) - (a.popularity || 0);
    });
    return out;
  }

  function selectMatchingPeople(results, rawQuery, maxPeople) {
    var limit = maxPeople || 2;
    var qNorm = normalizePersonName(rawQuery);
    if (!qNorm) return [];
    var qTokens = qNorm.split(' ').filter(Boolean);

    var firstExactTitleIndex = Infinity;
    for (var r = 0; r < results.length; r++) {
      var it = results[r];
      if (it && (it.media_type === 'movie' || it.media_type === 'tv')) {
        var tNorm = normalizePersonName(it.title || it.name || '');
        if (tNorm === qNorm) {
          firstExactTitleIndex = r;
          break;
        }
      }
    }

    var hasNonLatin = /[^\x00-\x7F]/.test(qNorm);

    var candidates = [];
    var seenIds = new Set();
    for (var i = 0; i < results.length; i++) {
      var p = results[i];
      if (!p || p.media_type !== 'person' || !p.id || seenIds.has(p.id)) continue;
      seenIds.add(p.id);
      var nameNorm = normalizePersonName(p.name || '');
      if (!nameNorm) continue;
      var nameTokens = nameNorm.split(' ').filter(Boolean);

      var score = 0;
      if (nameNorm === qNorm) {
        score = 3;
      } else if (
        qTokens.length >= 2 &&
        qTokens.every(function (qt) {
          return nameTokens.some(function (nt) { return nt === qt || nt.indexOf(qt) === 0; });
        })
      ) {
        score = 2;
      } else if (
        qTokens.length === 1 &&
        qTokens[0].length >= 4 &&
        i < 3 &&
        nameTokens.some(function (nt) { return nt === qTokens[0]; }) &&
        i < firstExactTitleIndex
      ) {
        score = 1;
      } else if (hasNonLatin && i < 3) {
        // Non-Latin queries (e.g. Bengali "শাকিব খান") matched natively via TMDB aliases
        score = 2;
      } else if (i === 0 && (p.popularity || 0) >= 0.5) {
        score = 1;
      }

      if (score > 0) {
        candidates.push({
          id: p.id,
          name: p.name,
          profile_path: sanitizePosterPath(p.profile_path),
          department: p.known_for_department || '',
          popularity: p.popularity || 0,
          rank: i,
          score: score
        });
      }
    }

    if (!candidates.length) return [];
    candidates.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (b.popularity !== a.popularity) return b.popularity - a.popularity;
      return a.rank - b.rank;
    });

    var topScore = candidates[0].score;
    if (topScore === 1) return [candidates[0]];
    return candidates.filter(function (c) { return c.score === topScore; }).slice(0, limit);
  }

  // Strip natural-language trailing/leading request words when retrying searches
  // e.g. "shakib khaner all movie list" -> "shakib khan", "শাকিব খানের সব মুভি" -> "শাকিব খান"
  var SEARCH_NOISE_WORDS = new Set([
    'all', 'full', 'list', 'collection', 'movie', 'movies', 'film', 'films', 'cinema',
    'video', 'videos', 'show', 'shows', 'tv', 'series', 'anime', 'natok', 'drama',
    'chobi', 'chhobi', 'sobi', 'sovi', 'boi', 'muvi', 'sob', 'shob', 'sokol', 'shokol',
    'er', 'r', 'ar', 'best', 'top', 'new', 'latest', 'popular', 'old', 'hit', 'superhit',
    'search', 'find', 'play', 'watch', 'open', 'dekhao', 'dekhan', 'dao', 'daw', 'din',
    'chai', 'khujo', 'koro', 'korun', 'please', 'me', 'the', 'of',
    'সব', 'সকল', 'সবগুলো', 'মুভি', 'মুভিগুলো', 'সিনেমা', 'ছবি', 'ছবিগুলো', 'বই',
    'সিরিজ', 'নাটক', 'অ্যানিমে', 'এনিমে', 'লিস্ট', 'তালিকা', 'এর', 'নতুন', 'পুরনো',
    'সেরা', 'ভালো', 'দেখাও', 'দেখান', 'দাও', 'দিন', 'চাই', 'খুঁজো', 'সার্চ', 'করো', 'করুন', 'প্লে'
  ]);

  function extractCoreSearchQuery(raw) {
    var tokens = normalizeSpokenQuery(raw).split(/\s+/).filter(Boolean);
    var cleaned = [];
    for (var i = 0; i < tokens.length; i++) {
      var low = tokens[i].toLowerCase().replace(/[.,!?;:।…'’]+$/g, '');
      if (!SEARCH_NOISE_WORDS.has(low)) {
        cleaned.push(tokens[i]);
      }
    }
    if (!cleaned.length) return [];
    // Handle Banglish/Bengali possessive suffix on the last word (e.g. "khaner" -> "khan", "খানের" -> "খান")
    var lastIdx = cleaned.length - 1;
    var last = cleaned[lastIdx];
    var lowLast = last.toLowerCase();
    var variants = [cleaned.join(' ')];
    if (cleaned.length >= 2 && /এর$/.test(last) && last.length > 3) {
      var bnStem = cleaned.slice();
      bnStem[lastIdx] = last.replace(/এর$/, '');
      variants.push(bnStem.join(' '));
    } else if (cleaned.length >= 2 && /ের$/.test(last) && last.length > 3) {
      var bnStem2 = cleaned.slice();
      bnStem2[lastIdx] = last.replace(/ের$/, '');
      variants.push(bnStem2.join(' '));
    } else if (cleaned.length >= 2 && /er$/.test(lowLast) && lowLast.length > 4) {
      var enStem = cleaned.slice();
      enStem[lastIdx] = last.slice(0, -2);
      variants.push(enStem.join(' '));
    } else if (cleaned.length >= 2 && /'s$/.test(lowLast) && lowLast.length > 3) {
      var enStem2 = cleaned.slice();
      enStem2[lastIdx] = last.slice(0, -2);
      variants.push(enStem2.join(' '));
    }
    return variants;
  }

  // ── 5. VOICE SEARCH CONTROLLER & UI ────────────────────────────────────────
  function initVoiceSearch() {
    var vBtn = document.getElementById('voice-search-btn');
    var searchInput = document.getElementById('search-input');
    if (!vBtn || !searchInput) return;

    var SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;

    var state = {
      active: false,         // user toggled mic button ON
      userPaused: true,      // starts paused until user clicks the searchbar voice icon
      micPermission: SpeechRecognitionCtor ? 'idle' : 'unsupported',
      lang: (function () {
        try { return localStorage.getItem('gtc_voice_lang') || 'en-US'; } catch (e) { return 'en-US'; }
      })(),
      isListening: false,
      interimText: '',
      voiceNotice: '',
      errorMsg: '',
      // Results list state
      hasVoiceList: false,
      allResults: [],
      visibleResults: [],
      activeFilter: 'all',
      filterSummary: '',
      matchedPeople: [],
      lastQuery: '',
      selectedIndex: -1, // index into visibleResults when detail open
      selectedKey: null
    };

    var recognition = null;
    var activeLang = null;
    var shouldKeepListening = false;
    var retryAttempt = 0;
    var retryTimer = null;
    var interimTimer = null;
    var latestInterim = '';
    var lastCommitted = null;
    var noticeTimer = null;
    var activeAbort = null;
    var voiceSeq = 0;
    var permissionStatusObj = null;

    function syncDataAttrs() {
      document.documentElement.setAttribute('data-mic-permission', state.micPermission);
      var dv = document.getElementById('detail-view');
      var mode = (dv && dv.classList.contains('open') && state.hasVoiceList)
        ? 'detail'
        : state.hasVoiceList
          ? 'results'
          : 'welcome';
      document.documentElement.setAttribute('data-hero-mode', mode);
    }

    // ── INJECT MINIMAL SCOPED CSS (matches existing dark/red theme) ──────────
    if (!document.getElementById('gtc-voice-style')) {
      var st = document.createElement('style');
      st.id = 'gtc-voice-style';
      st.textContent = [
        '.gtc-voice-hud{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9500;display:none;align-items:center;gap:10px;max-width:min(94vw,680px);padding:8px 14px;border-radius:999px;background:rgba(15,23,42,.95);border:1px solid rgba(255,255,255,.16);box-shadow:0 10px 32px rgba(0,0,0,.6);backdrop-filter:blur(10px);color:#f1f5f9;font-family:Poppins,sans-serif;font-size:12px}',
        '.gtc-voice-hud.show{display:flex;flex-wrap:nowrap}',
        '.gtc-voice-dot{width:8px;height:8px;border-radius:50%;background:#ef4444;flex-shrink:0}',
        '.gtc-voice-dot.live{background:#22c55e;box-shadow:0 0 0 4px rgba(34,197,94,.2);animation:gtcVoiceDot 1.2s ease-in-out infinite}',
        '@keyframes gtcVoiceDot{0%,100%{opacity:1}50%{opacity:.4}}',
        '.gtc-voice-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:300px;color:#cbd5e1}',
        '.gtc-voice-text.interim{color:#f472b6;font-weight:500}',
        '.gtc-voice-text.notice{color:#fbbf24;font-weight:600}',
        '.gtc-voice-text.err{color:#f87171}',
        '.gtc-voice-lang{background:#1e293b;color:#fff;border:1px solid rgba(255,255,255,.2);border-radius:6px;padding:3px 6px;font-size:11px;font-family:Poppins,sans-serif;cursor:pointer;outline:none;flex-shrink:0}',
        '.gtc-voice-stop{background:rgba(239,68,68,.18);color:#fca5a5;border:1px solid rgba(239,68,68,.4);border-radius:6px;padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer;flex-shrink:0;font-family:Poppins,sans-serif}',
        '.gtc-voice-stop:hover{background:rgba(239,68,68,.32);color:#fff}',
        '.gtc-voice-toolbar{display:none;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin:0 12px 10px;padding:8px 12px;border-radius:10px;background:rgba(15,23,42,.75);border:1px solid rgba(255,255,255,.1);color:#e2e8f0;font-size:12px}',
        '.gtc-voice-toolbar.show{display:flex}',
        '.gtc-voice-tabs{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
        '.gtc-vtab{background:rgba(255,255,255,.08);color:#cbd5e1;border:1px solid rgba(255,255,255,.12);border-radius:6px;padding:4px 10px;font-size:11px;font-weight:600;cursor:pointer;font-family:Poppins,sans-serif}',
        '.gtc-vtab.active{background:#ef4444;color:#fff;border-color:#ef4444}',
        '.gtc-voice-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
        '.gtc-voice-hint{font-size:11px;color:#94a3b8}',
        '.gtc-voice-clear{background:rgba(255,255,255,.1);color:#fff;border:1px solid rgba(255,255,255,.2);border-radius:6px;padding:4px 10px;font-size:11px;font-weight:600;cursor:pointer;font-family:Poppins,sans-serif}',
        '.gtc-voice-clear:hover{background:rgba(239,68,68,.3);border-color:rgba(239,68,68,.5)}',
        '.gtc-card-index{position:absolute;top:6px;right:6px;min-width:22px;height:22px;padding:0 5px;border-radius:6px;background:rgba(0,0,0,.82);border:1px solid rgba(255,255,255,.28);color:#fff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;z-index:5;pointer-events:none;box-shadow:0 2px 6px rgba(0,0,0,.5)}',
        '.gtc-voice-person{display:none;align-items:center;gap:12px;margin:0 12px 10px;padding:10px 14px;border-radius:10px;background:rgba(15,23,42,.82);border:1px solid rgba(255,255,255,.12)}',
        '.gtc-voice-person.show{display:flex}',
        '.gtc-voice-person img{width:44px;height:44px;border-radius:50%;object-fit:cover;border:2px solid rgba(239,68,68,.7);flex-shrink:0}',
        '.gtc-voice-person-dept{font-size:10px;text-transform:uppercase;letter-spacing:.8px;color:#f87171;font-weight:700}',
        '.gtc-voice-person-name{font-size:15px;font-weight:700;color:#fff}',
        '.gtc-dv-vbar{display:none;align-items:center;gap:6px;margin-left:auto;margin-right:8px;flex-wrap:wrap}',
        '.gtc-dv-vbar.show{display:flex}',
        '.gtc-dv-vbadge{background:#ef4444;color:#fff;font-size:11px;font-weight:800;padding:2px 7px;border-radius:5px}',
        '.gtc-dv-vcount{font-size:11px;color:#cbd5e1;font-weight:600;margin-right:2px}',
        '.gtc-dv-vbtn{background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.2);color:#f1f5f9;font-size:11px;font-weight:600;padding:4px 9px;border-radius:6px;cursor:pointer;font-family:Poppins,sans-serif}',
        '.gtc-dv-vbtn:hover:not(:disabled){background:rgba(255,255,255,.22)}',
        '.gtc-dv-vbtn:disabled{opacity:.4;cursor:not-allowed}',
        '.gtc-dv-vhint{font-size:10px;color:#94a3b8}',
        '.gtc-voice-status{margin:0 12px 6px;font-size:12px;color:#fbbf24;font-weight:600;min-height:0}',
        '@media(max-width:600px){.gtc-voice-text{max-width:150px}.gtc-dv-vhint,.gtc-voice-hint{display:none}}'
      ].join('\n');
      document.head.appendChild(st);
    }

    // ── BUILD MINIMAL VOICE UI ELEMENTS ──────────────────────────────────────
    var hud = document.createElement('div');
    hud.className = 'gtc-voice-hud';
    hud.innerHTML =
      '<span class="gtc-voice-dot" id="gtc-vdot"></span>' +
      '<span class="gtc-voice-text" id="gtc-vtext" role="status" aria-live="polite">Listening...</span>' +
      '<select class="gtc-voice-lang" id="gtc-vlang-hud" aria-label="Voice language">' +
        '<option value="en-US">EN</option>' +
        '<option value="bn-BD">বাংলা</option>' +
      '</select>' +
      '<button type="button" class="gtc-voice-stop" id="gtc-vstop" title="Stop Voice">OFF</button>';
    document.body.appendChild(hud);

    var outerWrapper = document.getElementById('outer-wrapper');
    var sectionTitle = document.getElementById('section-title');
    var personBanner = document.createElement('div');
    personBanner.className = 'gtc-voice-person';
    personBanner.id = 'gtc-voice-person';

    var toolbar = document.createElement('div');
    toolbar.className = 'gtc-voice-toolbar';
    toolbar.id = 'gtc-voice-toolbar';
    toolbar.innerHTML =
      '<div class="gtc-voice-tabs" id="gtc-vtabs"></div>' +
      '<div class="gtc-voice-controls">' +
        '<span class="gtc-voice-hint">Say &quot;1&quot;, &quot;2&quot;… or &quot;Clear Home&quot;</span>' +
        '<select class="gtc-voice-lang" id="gtc-vlang-bar" aria-label="Voice language">' +
          '<option value="en-US">EN</option>' +
          '<option value="bn-BD">বাংলা</option>' +
        '</select>' +
        '<button type="button" class="gtc-voice-clear" id="gtc-vclear">Clear</button>' +
      '</div>';

    var statusMsg = document.createElement('p');
    statusMsg.className = 'gtc-voice-status';
    statusMsg.setAttribute('role', 'status');
    statusMsg.setAttribute('aria-live', 'polite');

    if (outerWrapper && sectionTitle) {
      outerWrapper.insertBefore(personBanner, sectionTitle.nextSibling);
      outerWrapper.insertBefore(toolbar, personBanner.nextSibling);
      outerWrapper.insertBefore(statusMsg, toolbar.nextSibling);
    }

    var dvTopBar = document.querySelector('#detail-view .dv-top-bar');
    var dvCloseBtn = document.getElementById('dv-close-btn');
    var dvVbar = document.createElement('div');
    dvVbar.className = 'gtc-dv-vbar';
    dvVbar.id = 'gtc-dv-vbar';
    dvVbar.innerHTML =
      '<span class="gtc-dv-vbadge" id="gtc-dv-vpos">#1</span>' +
      '<span class="gtc-dv-vcount" id="gtc-dv-vcnt">1 / 1</span>' +
      '<button type="button" class="gtc-dv-vbtn" id="gtc-dv-vprev">Prev</button>' +
      '<button type="button" class="gtc-dv-vbtn" id="gtc-dv-vnext">Next</button>' +
      '<button type="button" class="gtc-dv-vbtn" id="gtc-dv-vlist">List</button>' +
      '<button type="button" class="gtc-dv-vbtn" id="gtc-dv-vhome">Home</button>' +
      '<span class="gtc-dv-vhint">Say &quot;Next&quot;, &quot;Back&quot;, or &quot;List&quot;</span>';
    if (dvTopBar && dvCloseBtn) {
      dvTopBar.insertBefore(dvVbar, dvCloseBtn);
    }

    var dvNotice = document.createElement('p');
    dvNotice.className = 'gtc-voice-status';
    dvNotice.setAttribute('role', 'status');
    dvNotice.setAttribute('aria-live', 'polite');
    dvNotice.style.margin = '4px 16px';
    dvNotice.style.display = 'none';
    if (dvTopBar && dvTopBar.parentNode) {
      dvTopBar.parentNode.insertBefore(dvNotice, dvTopBar.nextSibling);
    }

    var vDot = document.getElementById('gtc-vdot');
    var vText = document.getElementById('gtc-vtext');
    var vLangHud = document.getElementById('gtc-vlang-hud');
    var vLangBar = document.getElementById('gtc-vlang-bar');
    var vStop = document.getElementById('gtc-vstop');
    var vTabs = document.getElementById('gtc-vtabs');
    var vClear = document.getElementById('gtc-vclear');
    var dvVpos = document.getElementById('gtc-dv-vpos');
    var dvVcnt = document.getElementById('gtc-dv-vcnt');
    var dvVprev = document.getElementById('gtc-dv-vprev');
    var dvVnext = document.getElementById('gtc-dv-vnext');
    var dvVlist = document.getElementById('gtc-dv-vlist');
    var dvVhome = document.getElementById('gtc-dv-vhome');

    vLangHud.value = state.lang;
    vLangBar.value = state.lang;

    function updateHudUI() {
      vBtn.classList.toggle('listening', state.active || state.isListening);
      vBtn.title = state.active
        ? (state.lang === 'bn-BD' ? 'ভয়েস সার্চ বন্ধ করুন (BN)' : 'Stop Voice Search (EN)')
        : 'Voice Search (Click to turn ON)';
      hud.classList.toggle('show', state.active || Boolean(state.voiceNotice));
      vDot.classList.toggle('live', state.isListening);

      if (state.voiceNotice) {
        vText.textContent = state.voiceNotice;
        vText.className = 'gtc-voice-text notice';
        statusMsg.textContent = state.voiceNotice;
        dvNotice.textContent = state.voiceNotice;
        dvNotice.style.display = 'block';
      } else if (state.errorMsg) {
        vText.textContent = state.errorMsg;
        vText.className = 'gtc-voice-text err';
        statusMsg.textContent = '';
        dvNotice.style.display = 'none';
      } else if (state.interimText) {
        vText.textContent = state.interimText;
        vText.className = 'gtc-voice-text interim';
        statusMsg.textContent = '';
        dvNotice.style.display = 'none';
      } else {
        vText.textContent = state.isListening
          ? (state.lang === 'bn-BD' ? 'বলুন… (শুনছি)' : 'Listening… speak movie, show or command')
          : (state.active ? 'Starting mic…' : '');
        vText.className = 'gtc-voice-text';
        statusMsg.textContent = '';
        dvNotice.style.display = 'none';
      }
      syncDataAttrs();
    }

    function flashNotice(msg) {
      state.voiceNotice = msg;
      updateHudUI();
      if (noticeTimer) clearTimeout(noticeTimer);
      noticeTimer = setTimeout(function () {
        state.voiceNotice = '';
        updateHudUI();
      }, 3200);
    }

    function setLanguage(newLang) {
      if (newLang !== 'en-US' && newLang !== 'bn-BD') return;
      state.lang = newLang;
      vLangHud.value = newLang;
      vLangBar.value = newLang;
      try { localStorage.setItem('gtc_voice_lang', newLang); } catch (e) {}
      if (shouldKeepListening && activeLang !== newLang) {
        if (recognition) {
          try { recognition.stop(); } catch (e) {}
        } else {
          startRecognition(true);
        }
      }
      updateHudUI();
    }

    vLangHud.addEventListener('change', function () { setLanguage(vLangHud.value); });
    vLangBar.addEventListener('change', function () { setLanguage(vLangBar.value); });
    vStop.addEventListener('click', function () { stopVoiceByUser(); });
    vClear.addEventListener('click', function () { clearVoiceResults(); });

    // ── TMDB FETCH HELPER (uses existing client-side TMDB config) ────────────
    function fetchTmdbWithSignal(ep, params, parentSignal) {
      var apiCfg = (window.GTC_API_CONFIG && window.GTC_API_CONFIG.tmdb) || {};
      var baseUrl = apiCfg.apiBaseUrl || 'https://api.themoviedb.org/3';
      var apiKey = apiCfg.apiKey || (typeof TMDB_KEY !== 'undefined' ? TMDB_KEY : '');
      if (!apiKey) return Promise.reject(new Error('MISSING_TMDB_KEY'));

      var u = new URL(baseUrl + ep);
      u.searchParams.set('api_key', apiKey);
      Object.keys(params || {}).forEach(function (k) {
        u.searchParams.set(k, String(params[k]));
      });

      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, TMDB_TIMEOUT_MS);
      var onParentAbort = function () { ctrl.abort(); };
      if (parentSignal) {
        if (parentSignal.aborted) {
          clearTimeout(timer);
          return Promise.reject(new DOMException('Aborted', 'AbortError'));
        }
        parentSignal.addEventListener('abort', onParentAbort, { once: true });
      }

      return fetch(u.toString(), { signal: ctrl.signal })
        .then(function (r) {
          if (!r.ok) throw new Error('TMDB HTTP ' + r.status);
          return r.json();
        })
        .finally(function () {
          clearTimeout(timer);
          if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
        });
    }

    // ── RENDER VOICE RESULTS, TABS & NUMBERED BADGES ─────────────────────────
    function computeVisibleList() {
      if (state.activeFilter === 'all') return state.allResults.slice();
      return state.allResults.filter(function (it) { return it.contentType === state.activeFilter; });
    }

    function updateDetailVoiceBar() {
      var dv = document.getElementById('detail-view');
      var isOpen = dv && dv.classList.contains('open');
      if (!isOpen || !state.hasVoiceList || !state.visibleResults.length || state.selectedIndex < 0) {
        dvVbar.classList.remove('show');
        syncDataAttrs();
        return;
      }
      dvVbar.classList.add('show');
      var pos = state.selectedIndex + 1;
      var total = state.visibleResults.length;
      dvVpos.textContent = '#' + pos;
      dvVcnt.textContent = pos + ' / ' + total;
      dvVprev.disabled = state.selectedIndex <= 0;
      dvVnext.disabled = state.selectedIndex >= total - 1;
      syncDataAttrs();
    }

    function renderVoiceGrid() {
      state.visibleResults = computeVisibleList();

      // Switch away from LiveTV panel if needed so results are visible
      var lts = document.getElementById('livetv-section');
      var outerEl = document.getElementById('outer-wrapper');
      var advEl = document.getElementById('adv-bar');
      var featEl = document.getElementById('featured-wrapper');
      if (lts) lts.style.display = 'none';
      if (outerEl) outerEl.style.display = '';
      if (advEl) advEl.style.display = '';
      if (featEl) featEl.style.display = '';

      // Person banner
      var peopleSec = document.getElementById('people-section');
      if (peopleSec) peopleSec.style.display = 'none';
      if (state.matchedPeople.length === 1) {
        var mp = state.matchedPeople[0];
        var imgBase = (window.GTC_API_CONFIG && window.GTC_API_CONFIG.tmdb && window.GTC_API_CONFIG.tmdb.imageBaseUrl) || 'https://image.tmdb.org/t/p';
        var photo = mp.profile_path
          ? '<img src="' + imgBase + '/w185' + mp.profile_path + '" alt="' + escapeHtml(mp.name) + '" referrerpolicy="no-referrer">'
          : '';
        personBanner.innerHTML =
          photo +
          '<div>' +
            (mp.department ? '<div class="gtc-voice-person-dept">' + escapeHtml(mp.department) + '</div>' : '') +
            '<div class="gtc-voice-person-name">' + escapeHtml(mp.name) + '</div>' +
          '</div>';
        personBanner.classList.add('show');
      } else {
        personBanner.classList.remove('show');
        personBanner.innerHTML = '';
      }

      // Section title
      if (sectionTitle) {
        sectionTitle.textContent = state.filterSummary
          ? state.filterSummary
          : (state.matchedPeople.length === 1 ? state.matchedPeople[0].name : 'Results: "' + state.lastQuery + '"');
      }

      // Category filter tabs (hide 0-count tabs)
      var counts = { all: state.allResults.length, movie: 0, tv: 0, anime: 0 };
      state.allResults.forEach(function (it) {
        if (counts[it.contentType] !== undefined) counts[it.contentType]++;
      });
      var tabDefs = [
        { k: 'all', label: 'All (' + counts.all + ')' },
        { k: 'movie', label: 'Movies (' + counts.movie + ')' },
        { k: 'tv', label: 'TV (' + counts.tv + ')' },
        { k: 'anime', label: 'Anime (' + counts.anime + ')' }
      ];
      vTabs.innerHTML = '';
      tabDefs.forEach(function (td) {
        if (td.k !== 'all' && counts[td.k] === 0) return;
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'gtc-vtab' + (state.activeFilter === td.k ? ' active' : '');
        b.textContent = td.label;
        b.onclick = function () {
          state.activeFilter = td.k;
          renderVoiceGrid();
        };
        vTabs.appendChild(b);
      });
      toolbar.classList.add('show');

      // Render numbered poster grid (preserving exact .post-card design!)
      var grid = document.getElementById('posts-grid');
      if (!grid) return;
      grid.innerHTML = '';

      if (typeof discoverItems !== 'undefined') discoverItems = state.visibleResults;
      if (typeof discoverParams !== 'undefined') discoverParams = null;
      if (typeof displayCount !== 'undefined') displayCount = state.visibleResults.length;

      if (!state.visibleResults.length) {
        grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:40px;color:#94a3b8">No matching results found.</div>';
        syncDataAttrs();
        return;
      }

      state.visibleResults.forEach(function (item, idx) {
        var div = document.createElement('div');
        div.className = 'post-card';
        var rating = item.vote_average ? item.vote_average.toFixed(1) : '';
        var yr = typeof getYear === 'function' ? getYear(item) : ((item.release_date || item.first_air_date || '').slice(0, 4));
        var posterSrc = typeof imgUrl === 'function' ? imgUrl(item.poster_path) : '';
        var bg = typeof typeBg === 'function' ? typeBg(item) : '#b91c1c';
        var lbl = typeof typeLabel === 'function' ? typeLabel(item) : 'MOVIE';
        var ph = typeof PH !== 'undefined' ? PH : '';
        var ttl = typeof getTitle === 'function' ? getTitle(item) : (item.title || item.name || 'Unknown');

        div.innerHTML =
          '<div class="thumb-wrap">' +
            '<img src="' + escapeHtml(posterSrc) + '" alt="' + escapeHtml(ttl) + '" loading="lazy" referrerpolicy="no-referrer" onerror="this.src=\'' + ph + '\'">' +
            '<span class="card-label" style="background:' + bg + '">' + lbl + '</span>' +
            '<span class="gtc-card-index">' + (idx + 1) + '</span>' +
            (rating ? '<span class="card-rating-badge">\u2605 ' + rating + '</span>' : '') +
          '</div>' +
          '<div class="card-body">' +
            '<div class="card-title">' + escapeHtml(ttl) + '</div>' +
            '<div class="card-meta">' +
              (yr ? '<span>' + yr + '</span>' : '') +
              (rating ? '<span class="card-rating">\u2605 ' + rating + '</span>' : '') +
            '</div>' +
          '</div>';

        div.onclick = function () {
          openVoiceItem(idx, false);
        };
        grid.appendChild(div);
      });

      syncDataAttrs();
    }

    function openVoiceItem(idx, replaceHistory) {
      var list = state.visibleResults;
      if (!list || idx < 0 || idx >= list.length) return;
      var item = list[idx];
      state.selectedIndex = idx;
      state.selectedKey = item.voiceKey || (item.media_type + ':' + item.id);

      var historyState = { heroDetailKey: state.selectedKey, heroDetailIdx: idx };
      try {
        if (replaceHistory) {
          window.history.replaceState(historyState, '', location.href);
        } else {
          window.history.pushState(historyState, '', location.href);
        }
      } catch (e) {}

      if (typeof openDetail === 'function') {
        openDetail(item);
      }
      updateDetailVoiceBar();
    }

    function closeVoiceDetail() {
      var dv = document.getElementById('detail-view');
      if (dv) dv.classList.remove('open');
      var ifr = document.getElementById('dv-iframe');
      if (ifr) ifr.src = '';
      document.body.style.overflow = '';
      document.documentElement.style.overflow = '';
      if (typeof clearDetailHash === 'function') clearDetailHash();
      state.selectedIndex = -1;
      state.selectedKey = null;
      updateDetailVoiceBar();
    }

    function clearVoiceResults() {
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
      voiceSeq++;
      state.hasVoiceList = false;
      state.allResults = [];
      state.visibleResults = [];
      state.activeFilter = 'all';
      state.filterSummary = '';
      state.matchedPeople = [];
      state.lastQuery = '';
      state.selectedIndex = -1;
      state.selectedKey = null;
      state.voiceNotice = '';
      state.errorMsg = '';
      searchInput.value = '';
      toolbar.classList.remove('show');
      personBanner.classList.remove('show');
      personBanner.innerHTML = '';
      closeVoiceDetail();
      if (typeof loadTab === 'function') {
        loadTab((typeof currentTab !== 'undefined' && currentTab && currentTab !== 'livetv') ? currentTab : 'movie');
      }
      updateHudUI();
    }

    // Detail voice toolbar button clicks
    dvVprev.onclick = function () {
      if (state.selectedIndex > 0) openVoiceItem(state.selectedIndex - 1, true);
      else closeVoiceDetail();
    };
    dvVnext.onclick = function () {
      if (state.selectedIndex < state.visibleResults.length - 1) {
        openVoiceItem(state.selectedIndex + 1, true);
      } else {
        flashNotice('You are on the last item.');
      }
    };
    dvVlist.onclick = function () { closeVoiceDetail(); };
    dvVhome.onclick = function () { clearVoiceResults(); };

    // Close button & popstate sync
    if (dvCloseBtn) {
      dvCloseBtn.addEventListener('click', function () {
        state.selectedIndex = -1;
        state.selectedKey = null;
        dvVbar.classList.remove('show');
        syncDataAttrs();
      });
    }

    window.addEventListener('popstate', function (e) {
      if (!state.hasVoiceList) return;
      var st = e.state;
      if (st && st.heroDetailKey) {
        var idx = state.visibleResults.findIndex(function (it) {
          return (it.voiceKey || (it.media_type + ':' + it.id)) === st.heroDetailKey;
        });
        if (idx >= 0) {
          state.selectedIndex = idx;
          state.selectedKey = st.heroDetailKey;
          if (typeof openDetail === 'function') openDetail(state.visibleResults[idx]);
          updateDetailVoiceBar();
          return;
        }
      }
      var dv = document.getElementById('detail-view');
      if (dv && dv.classList.contains('open')) {
        dv.classList.remove('open');
        var ifr = document.getElementById('dv-iframe');
        if (ifr) ifr.src = '';
        document.body.style.overflow = '';
        document.documentElement.style.overflow = '';
        state.selectedIndex = -1;
        state.selectedKey = null;
        updateDetailVoiceBar();
      }
    });

    // Keyboard navigation on detail view
    window.addEventListener('keydown', function (e) {
      var dv = document.getElementById('detail-view');
      if (!dv || !dv.classList.contains('open') || !state.hasVoiceList) return;
      var tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === 'Escape') {
        closeVoiceDetail();
      } else if (e.key === 'ArrowRight') {
        if (state.selectedIndex < state.visibleResults.length - 1) {
          openVoiceItem(state.selectedIndex + 1, true);
        } else {
          flashNotice('You are on the last item.');
        }
      } else if (e.key === 'ArrowLeft') {
        if (state.selectedIndex > 0) {
          openVoiceItem(state.selectedIndex - 1, true);
        } else {
          closeVoiceDetail();
        }
      }
    });

    // ── RUN BILINGUAL SEARCH (DISCOVER + MULTI + PERSON CREDITS) ─────────────
    async function runVoiceSearch(rawQuery) {
      var q = normalizeSpokenQuery(rawQuery);
      if (!q) return;

      if (activeAbort) activeAbort.abort();
      activeAbort = new AbortController();
      var signal = activeAbort.signal;
      var mySeq = ++voiceSeq;

      searchInput.value = q;
      if (typeof hideSuggest === 'function') hideSuggest();
      closeVoiceDetail();
      state.lastQuery = q;
      state.activeFilter = 'all';
      state.voiceNotice = '';
      state.errorMsg = '';
      state.hasVoiceList = true;
      state.filterSummary = '';
      state.matchedPeople = [];
      if (typeof showLoading === 'function') showLoading(true);
      if (sectionTitle) sectionTitle.textContent = 'Searching: "' + q + '"...';

      try {
        var intent = parseDiscoverIntent(q);

        if (intent) {
          // DISCOVER MODE
          var tasks = [];
          if (intent.mediaType === 'movie') {
            for (var mp = 1; mp <= MAX_PAGES; mp++) {
              tasks.push({ target: 'movie', page: mp });
            }
          } else if (intent.mediaType === 'tv') {
            for (var tp = 1; tp <= MAX_PAGES; tp++) {
              tasks.push({ target: 'tv', page: tp });
            }
          } else if (intent.mediaType === 'anime') {
            tasks.push({ target: 'tv', page: 1 }, { target: 'tv', page: 2 }, { target: 'movie', page: 1 });
          } else {
            tasks.push(
              { target: 'movie', page: 1 }, { target: 'movie', page: 2 },
              { target: 'tv', page: 1 }, { target: 'tv', page: 2 }
            );
          }

          var settled = await Promise.allSettled(
            tasks.map(function (task) {
              var params = buildTmdbDiscoverParams(intent, task.target, task.page);
              return fetchTmdbWithSignal('/discover/' + task.target, params, signal).then(function (data) {
                return (data.results || []).map(function (row) {
                  return Object.assign({}, row, { media_type: task.target });
                });
              });
            })
          );

          if (mySeq !== voiceSeq) return;
          var collected = [];
          settled.forEach(function (res) {
            if (res.status === 'fulfilled' && Array.isArray(res.value)) {
              collected = collected.concat(res.value);
            }
          });
          var normalized = normalizeTmdbResults(collected);
          state.allResults = filterStrictDiscoverResults(normalized, intent);
          state.filterSummary = intent.filterSummary;
          state.matchedPeople = [];
        } else {
          // NORMAL MULTI-SEARCH + SMART NOISE-WORD FALLBACK + PERSON COMBINED CREDITS
          var runMultiQuery = async function (queryStr) {
            var first = await fetchTmdbWithSignal('/search/multi', { query: queryStr, page: 1, include_adult: 'false' }, signal);
            if (mySeq !== voiceSeq) return { raw: [], stopped: true };
            var rows = Array.isArray(first.results) ? first.results.slice() : [];
            var totalPages = Math.min(MAX_PAGES, Number(first.total_pages) || 1);
            if (totalPages > 1) {
              var moreTasks = [];
              for (var p = 2; p <= totalPages; p++) {
                moreTasks.push(fetchTmdbWithSignal('/search/multi', { query: queryStr, page: p, include_adult: 'false' }, signal));
              }
              var moreSettled = await Promise.allSettled(moreTasks);
              if (mySeq !== voiceSeq) return { raw: [], stopped: true };
              moreSettled.forEach(function (res) {
                if (res.status === 'fulfilled' && res.value && Array.isArray(res.value.results)) {
                  rows = rows.concat(res.value.results);
                }
              });
            }
            return { raw: rows, stopped: false };
          };

          var activeQ = q;
          var multiRes = await runMultiQuery(activeQ);
          if (multiRes.stopped) return;
          var allRaw = multiRes.raw;
          var people = selectMatchingPeople(allRaw, activeQ, 2);

          // If user said something like "shakib khaner all movie list" / "শাকিব খানের সব মুভি"
          // and TMDB returned nothing, retry automatically with stripped core name/title.
          if (!allRaw.length) {
            var variants = extractCoreSearchQuery(q);
            var tried = new Set([q.toLowerCase()]);
            for (var vi = variants.length - 1; vi >= 0; vi--) {
              var candidate = variants[vi];
              if (!candidate || tried.has(candidate.toLowerCase())) continue;
              tried.add(candidate.toLowerCase());
              var retryRes = await runMultiQuery(candidate);
              if (retryRes.stopped) return;
              if (retryRes.raw.length) {
                activeQ = candidate;
                allRaw = retryRes.raw;
                people = selectMatchingPeople(allRaw, candidate, 2);
                break;
              }
            }
          }

          state.matchedPeople = people;
          var merged = allRaw.slice();

          if (people.length) {
            var creditSettled = await Promise.allSettled(
              people.map(function (person) {
                var pid = parseInt(person.id, 10);
                if (!pid || pid <= 0) return Promise.resolve([]);
                return fetchTmdbWithSignal('/person/' + pid + '/combined_credits', {}, signal).then(function (cd) {
                  var cast = Array.isArray(cd.cast) ? cd.cast : [];
                  var crew = Array.isArray(cd.crew) ? cd.crew : [];
                  return cast.concat(crew);
                });
              })
            );
            if (mySeq !== voiceSeq) return;
            creditSettled.forEach(function (res) {
              if (res.status === 'fulfilled' && Array.isArray(res.value)) {
                merged = merged.concat(res.value);
              }
            });
          }

          state.allResults = normalizeTmdbResults(merged);
          state.filterSummary = '';
        }

        renderVoiceGrid();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        if (mySeq !== voiceSeq) return;
        flashNotice('Search error. Please try again.');
      } finally {
        if (mySeq === voiceSeq && typeof showLoading === 'function') {
          showLoading(false);
        }
      }
    }

    // ── UTTERANCE DISPATCH STATE MACHINE ─────────────────────────────────────
    function handleVoiceUtterance(transcript) {
      var list = state.visibleResults || [];
      var hasActiveList = state.hasVoiceList && list.length > 0;
      var dv = document.getElementById('detail-view');
      var isDetailOpen = Boolean(dv && dv.classList.contains('open'));
      var currentKey = isDetailOpen ? state.selectedKey : null;

      var command = parseVoiceNavigationCommand(transcript, { hasActiveList: hasActiveList });

      if (command) {
        if (command.type === 'clear') {
          if (hasActiveList || currentKey || state.hasVoiceList) {
            clearVoiceResults();
            return;
          }
        } else if (command.type === 'list') {
          if (isDetailOpen) {
            closeVoiceDetail();
            return;
          }
        } else if (command.type === 'next' && isDetailOpen && hasActiveList) {
          if (state.selectedIndex >= 0 && state.selectedIndex < list.length - 1) {
            openVoiceItem(state.selectedIndex + 1, true);
          } else {
            flashNotice('You are on the last item.');
          }
          return;
        } else if ((command.type === 'prev' || command.type === 'back') && isDetailOpen && hasActiveList) {
          if (state.selectedIndex > 0) {
            openVoiceItem(state.selectedIndex - 1, true);
          } else {
            closeVoiceDetail();
          }
          return;
        } else if (command.type === 'back' && isDetailOpen) {
          closeVoiceDetail();
          return;
        } else if (command.type === 'play' && hasActiveList) {
          var targetIdx = command.index - 1;
          if (targetIdx >= 0 && targetIdx < list.length) {
            openVoiceItem(targetIdx, isDetailOpen);
          } else {
            var n = list.length;
            flashNotice('Only ' + n + ' item' + (n === 1 ? '' : 's') + ' are in the current list.');
          }
          return;
        }
      }

      // Fallback: run bilingual TMDB search
      runVoiceSearch(transcript);
    }

    // ── SPEECH RECOGNITION ENGINE ────────────────────────────────────────────
    function clearTimers() {
      if (interimTimer) { clearTimeout(interimTimer); interimTimer = null; }
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    }

    function commitTranscript(raw, source) {
      var cleaned = normalizeSpokenQuery(raw);
      var now = Date.now();
      if (!shouldCommitTranscript(cleaned, lastCommitted, now, source)) {
        // Source upgrade on suppressed final so next distinct final fires immediately
        if (source === 'final' && lastCommitted && lastCommitted.source === 'interim') {
          lastCommitted = { text: lastCommitted.text, at: lastCommitted.at, source: 'final' };
        }
        return;
      }
      lastCommitted = { text: cleaned, at: now, source: source };
      latestInterim = '';
      state.interimText = '';
      if (interimTimer) { clearTimeout(interimTimer); interimTimer = null; }
      updateHudUI();
      handleVoiceUtterance(cleaned);
    }

    function startRecognition(force) {
      if (!SpeechRecognitionCtor) {
        state.micPermission = 'unsupported';
        flashNotice('Voice search is not supported in this browser.');
        return;
      }
      if (!force && state.userPaused) return;
      if (recognition) return;

      shouldKeepListening = true;
      activeLang = state.lang;

      try {
        var rec = new SpeechRecognitionCtor();
        rec.lang = state.lang;
        rec.interimResults = true;
        rec.maxAlternatives = 1;
        rec.continuous = true;

        rec.onstart = function () {
          retryAttempt = 0;
          state.isListening = true;
          state.errorMsg = '';
          updateHudUI();
        };

        rec.onresult = function (e) {
          var finalChunk = '';
          var interim = '';
          for (var i = e.resultIndex; i < e.results.length; i++) {
            var res = e.results[i];
            if (!res || !res[0]) continue;
            var txt = res[0].transcript || '';
            if (res.isFinal) finalChunk += ' ' + txt;
            else interim += ' ' + txt;
          }

          var cleanedFinal = normalizeSpokenQuery(finalChunk);
          if (cleanedFinal) {
            commitTranscript(cleanedFinal, 'final');
            return;
          }

          var cleanedInterim = normalizeSpokenQuery(interim);
          if (cleanedInterim) {
            latestInterim = cleanedInterim;
            state.interimText = cleanedInterim;
            updateHudUI();
            if (interimTimer) clearTimeout(interimTimer);
            interimTimer = setTimeout(function () {
              if (latestInterim) {
                commitTranscript(latestInterim, 'interim');
              }
            }, VOICE_INTERIM_COMMIT_MS);
          }
        };

        rec.onerror = function (e) {
          var err = e && e.error;
          if (err === 'not-allowed' || err === 'service-not-allowed') {
            shouldKeepListening = false;
            state.active = false;
            state.userPaused = true;
            state.micPermission = 'denied';
            clearTimers();
            state.errorMsg = 'Microphone permission denied.';
            updateHudUI();
            return;
          }
          if (err === 'no-speech' || err === 'aborted') return;
          state.errorMsg = 'Mic reconnecting…';
          updateHudUI();
        };

        rec.onend = function () {
          recognition = null;
          state.isListening = false;
          if (latestInterim) {
            var pending = latestInterim;
            latestInterim = '';
            commitTranscript(pending, 'interim');
          }
          updateHudUI();
          if (shouldKeepListening && state.active && !state.userPaused) {
            var delay = getVoiceRetryDelayMs(retryAttempt++);
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(function () {
              if (shouldKeepListening && state.active && !state.userPaused) {
                startRecognition(true);
              }
            }, delay);
          }
        };

        recognition = rec;
        rec.start();
      } catch (err) {
        recognition = null;
        state.isListening = false;
        state.errorMsg = 'Could not start microphone.';
        updateHudUI();
      }
    }

    function stopRecognition(abortNow) {
      shouldKeepListening = false;
      clearTimers();
      latestInterim = '';
      state.interimText = '';
      if (recognition) {
        try {
          if (abortNow) recognition.abort();
          else recognition.stop();
        } catch (e) {}
        recognition = null;
      }
      state.isListening = false;
      updateHudUI();
    }

    function stopVoiceByUser() {
      state.active = false;
      state.userPaused = true;
      state.errorMsg = '';
      stopRecognition(false);
    }

    async function requestMicAndStart() {
      if (!SpeechRecognitionCtor) {
        state.micPermission = 'unsupported';
        flashNotice('Voice search not supported in this browser.');
        return;
      }

      state.active = true;
      state.userPaused = false;
      state.errorMsg = '';
      updateHudUI();

      // Permissions API fast path
      if (navigator.permissions && navigator.permissions.query) {
        try {
          var pStatus = await navigator.permissions.query({ name: 'microphone' });
          if (!permissionStatusObj) {
            permissionStatusObj = pStatus;
            pStatus.addEventListener('change', function () {
              if (pStatus.state === 'granted') {
                state.micPermission = 'granted';
                if (state.active && !state.userPaused) startRecognition(true);
              } else if (pStatus.state === 'denied') {
                state.micPermission = 'denied';
                stopVoiceByUser();
              }
              updateHudUI();
            });
          }
          if (pStatus.state === 'granted') {
            state.micPermission = 'granted';
            startRecognition(true);
            return;
          }
          if (pStatus.state === 'denied') {
            state.micPermission = 'denied';
            state.active = false;
            state.userPaused = true;
            state.errorMsg = 'Microphone access denied. Allow mic in browser settings.';
            updateHudUI();
            return;
          }
        } catch (e) {}
      }

      // Fallback getUserMedia prompt (immediately release tracks before SpeechRecognition)
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        state.micPermission = 'unsupported';
        state.active = false;
        state.userPaused = true;
        flashNotice('Microphone not available in this browser.');
        return;
      }

      try {
        var stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(function (t) { t.stop(); });
        state.micPermission = 'granted';
        setTimeout(function () {
          if (state.active && !state.userPaused) startRecognition(true);
        }, 80);
      } catch (e) {
        state.micPermission = 'denied';
        state.active = false;
        state.userPaused = true;
        state.errorMsg = 'Microphone permission denied.';
        updateHudUI();
      }
    }

    // Single search bar mic button toggle
    vBtn.onclick = function () {
      if (state.active || state.isListening) {
        stopVoiceByUser();
      } else {
        requestMicAndStart();
      }
    };

    // Auto-recovery listeners ONLY when user has turned voice ON and mic is granted
    function tryRecoverMic() {
      if (
        state.active &&
        !state.userPaused &&
        state.micPermission === 'granted' &&
        !state.isListening &&
        document.visibilityState === 'visible'
      ) {
        startRecognition(true);
      }
    }
    document.addEventListener('visibilitychange', tryRecoverMic);
    window.addEventListener('focus', tryRecoverMic);
    window.addEventListener('pointerdown', tryRecoverMic, { passive: true });
    window.addEventListener('keydown', tryRecoverMic);

    // Cleanup on unload
    window.addEventListener('beforeunload', function () {
      stopRecognition(true);
    });

    // Clear voice list UI when user switches main tabs
    ['tab-movie', 'tab-tv', 'tab-anime', 'tab-livetv'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) {
        el.addEventListener('click', function () {
          state.hasVoiceList = false;
          state.allResults = [];
          state.visibleResults = [];
          state.selectedIndex = -1;
          state.selectedKey = null;
          toolbar.classList.remove('show');
          personBanner.classList.remove('show');
          personBanner.innerHTML = '';
          dvVbar.classList.remove('show');
          syncDataAttrs();
        });
      }
    });

    // Expose hook for normal Search button / Enter if desired
    window.GTC_VOICE = {
      search: runVoiceSearch,
      clear: clearVoiceResults,
      handleUtterance: handleVoiceUtterance,
      setLang: setLanguage,
      stop: stopVoiceByUser,
      start: requestMicAndStart
    };

    syncDataAttrs();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initVoiceSearch, { once: true });
  } else {
    initVoiceSearch();
  }
})(window, document);
