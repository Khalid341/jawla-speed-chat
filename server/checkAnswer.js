const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const TATWEEL = /\u0640/g;
const ARABIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;
const NON_WORD = /[^\p{L}\p{N}\s\uE000\uE001]+/gu; // placeholders for decimal/fraction

export function normalizeArabic(input) {
  if (typeof input !== 'string') return '';
  let value = input.normalize('NFKC').toLowerCase();
  value = value.replace(ARABIC_DIGITS, (char) => {
    const code = char.codePointAt(0);
    if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
    if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
    return char;
  });
  value = value.replace(DIACRITICS, '').replace(TATWEEL, '');
  value = value.replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ء/g, '');
  // Keep ++ and # meaningful (C vs C++ vs C#): stripping them made all
  // three normalize to the same answer and top-5 slots ambiguous.
  value = value.replace(/\+\+/g, ' بلس بلس ').replace(/#/g, ' شارب ');
  value = value.replace(/[%٪]/g, ' بالمئه ');
  // Thousands separators (9,000) vanish; a decimal point/comma (3.5 / 3,5)
  // and a fraction slash (1/2) stay meaningful, so 35 is not 3.5.
  let previous;
  do {
    previous = value;
    value = value.replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1');
  } while (value !== previous);
  value = value.replace(/(\d)[.,](\d)/g, '$1\uE000$2')
    .replace(/(\d)\/(\d)/g, '$1\uE001$2');
  value = value.replace(NON_WORD, ' ').replace(/\s+/g, ' ').trim();
  value = value.replace(/\uE000/g, '.').replace(/\uE001/g, '/');
  return value;
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  let current = new Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    [previous, current] = [current, previous];
  }
  return previous[b.length];
}

function toForm(item) {
  if (typeof item === 'string') return { answer: item, maxEdits: undefined };
  if (item && typeof item === 'object') {
    return {
      answer: String(item.answer ?? item.text ?? ''),
      maxEdits: Number.isFinite(item.maxEdits) ? item.maxEdits : undefined,
    };
  }
  return { answer: '', maxEdits: undefined };
}

function formsOf(value) {
  if (Array.isArray(value)) return value.map(toForm).filter((form) => form.answer);
  if (typeof value === 'string') return [toForm(value)];
  return [];
}

function questionForms(question) {
  const forms = [];
  if (question?.answer) forms.push(toForm(question.answer));
  if (Array.isArray(question?.acceptedAnswers)) forms.push(...question.acceptedAnswers.map(toForm));
  if (Array.isArray(question?.publicAlternatives)) forms.push(...question.publicAlternatives.map(toForm));
  return forms.filter((form) => normalizeArabic(form.answer));
}

export function getTop5Slots(question) {
  if (!question || question.type !== 'top5') return [];
  if (Array.isArray(question.slots) && question.slots.length) {
    return question.slots.map((slot, index) => {
      const rank = Number(slot.rank) || index + 1;
      const points = Number(slot.points) || rank * 100;
      const acceptedAnswers = Array.isArray(slot.acceptedAnswers)
        ? slot.acceptedAnswers
        : slot.answer
          ? [slot.answer]
          : [];
      return { rank, points, acceptedAnswers };
    });
  }
  if (Array.isArray(question.acceptedAnswers)) {
    return question.acceptedAnswers.map((item, index) => ({
      rank: index + 1,
      points: (index + 1) * 100,
      acceptedAnswers: Array.isArray(item) ? item : [item],
    }));
  }
  return [];
}

function allowedDistance(input, target, maxEdits) {
  const minLength = Math.min(input.length, target.length);
  const numeric = /^[0-9]+$/.test(input) || /^[0-9]+$/.test(target);
  let allowed = numeric || minLength <= 3 ? 0 : minLength >= 8 ? 2 : 1;
  if (Number.isFinite(maxEdits)) allowed = Math.min(allowed, Math.max(0, maxEdits));
  return allowed;
}

const STOP_WORDS = new Set([
  'the', 'of', 'and',
  'ال', 'و', 'في', 'من', 'الي', 'عن',
]);

function coreTokens(normalized) {
  const tokens = normalized.split(' ').filter(Boolean);
  const result = [];
  for (let token of tokens) {
    if (STOP_WORDS.has(token)) continue;
    if (token.startsWith('و') && token.length >= 4) {
      const rest = token.slice(1).replace(/^ال/, '');
      if (GENERIC_WEIGHTS.has(rest) || QUALIFIERS.has(rest)) token = rest;
    }
    if (/^ال[\u0600-\u06FF]{2,}$/.test(token)) {
      const withoutAl = token.slice(2);
      if (withoutAl.length >= 3) token = withoutAl;
    }
    if (STOP_WORDS.has(token)) continue;
    result.push(token);
  }
  return result;
}

// --- Distinctiveness weights -------------------------------------------------
// Answer acceptance is weighted, not a plain token count: writing the
// identifying part counts («optic», «رونالدو», «صلاح»), writing only the
// generic/shared part does not («جامعة الملك», «المنتخب», «gaming»).
// Generic descriptors, titles and institutions weigh little; rare/long
// tokens weigh ~1; common first names weigh little in first position but
// more as a surname (last token of a two-token name).
const GENERIC_WEIGHTS = new Map(Object.entries({
  team: 0.15, teams: 0.15, club: 0.15, clubs: 0.15, gaming: 0.15,
  esports: 0.15, esport: 0.15, fc: 0.15, sc: 0.15, clan: 0.15,
  فريق: 0.15, نادي: 0.15, قيمينق: 0.15, قيمنق: 0.15, united: 0.45, city: 0.45, rovers: 0.45, wanderers: 0.45,
  real: 0.3, saint: 0.25, san: 0.25, st: 0.25, new: 0.3, brand: 0.45, day: 0.3,
  legend: 0.3, modern: 0.4, warfare: 0.45, duty: 0.45, call: 0.45, league: 0.3,
  cup: 0.3, championship: 0.3, world: 0.45, king: 0.3, prince: 0.3,
  university: 0.15, school: 0.15, college: 0.15, hospital: 0.15, museum: 0.2,
  park: 0.25, road: 0.3, street: 0.25, river: 0.3, mountain: 0.3, island: 0.3,
  part: 0.25, chapter: 0.25, season: 0.25, episode: 0.25, movie: 0.2, film: 0.2,
  game: 0.2, games: 0.2, story: 0.3, tale: 0.3, water: 0.3, way: 0.3,
  stone: 0.45, fire: 0.35, earth: 0.35, air: 0.3, light: 0.35, dark: 0.35,
  mission: 0.35, project: 0.3, time: 0.3, man: 0.3, boy: 0.3, girl: 0.3, mr: 0.2, dr: 0.2,
  منتخب: 0.2, جامعه: 0.15, مدرسه: 0.15, كليه: 0.15, مستشفي: 0.15, مدينه: 0.2,
  مملكه: 0.15, جمهوريه: 0.15, دوله: 0.2, ولايه: 0.2, محافظه: 0.2, منطقه: 0.25,
  حي: 0.25, شارع: 0.25, طريق: 0.4, جسر: 0.3, مطار: 0.2, شركه: 0.2, مؤسسه: 0.2,
  وزاره: 0.2, هيئه: 0.2, مجلس: 0.25, لجنه: 0.25, بطوله: 0.25, كاس: 0.25,
  دوري: 0.3, مباراه: 0.25, لعبه: 0.2, فيلم: 0.2, مسلسل: 0.2, كتاب: 0.25,
  روايه: 0.25, اغنيه: 0.25, جزء: 0.25, موسم: 0.25, حلقه: 0.25, ملك: 0.3,
  امير: 0.3, شيخ: 0.3, امام: 0.3, خليفه: 0.3, سلطان: 0.3, رئيس: 0.3, وزير: 0.3,
  دكتور: 0.25, استاذ: 0.25, سيد: 0.25, ابو: 0.2, ام: 0.2, ابن: 0.15, بن: 0.15,
  عبد: 0.25, حجر: 0.45, فيلسوف: 0.5, ماء: 0.4, نار: 0.35, ارض: 0.35, سماء: 0.35,
  نور: 0.35, ظلام: 0.4, كبير: 0.4, صغير: 0.4, جديد: 0.35, قديم: 0.35,
  عربيه: 0.35, سعودي: 0.35, مصري: 0.35, مصريه: 0.35,
  مكرمه: 0.35, منوره: 0.35, يونايتد: 0.45, سيتي: 0.45, روفرز: 0.45,
  واندررز: 0.45, ريال: 0.3, سان: 0.25, سانت: 0.25, براند: 0.45, نيو: 0.3,
  داي: 0.3, ليجند: 0.3, مودرن: 0.4, اند: 0.45, قيم: 0.45, مهمه: 0.35,
  الله: 0.45, بلس: 0.3, شارب: 0.3, الما: 0.45, سما: 0.35, هوا: 0.35,
  howling: 0.45, hunter: 0.45, viper: 0.5, mercury: 0.45, weak: 0.4, strong: 0.4,
  face: 0.4, snow: 0.4, goal: 0.4, heat: 0.4, deep: 0.4, cave: 0.4, rock: 0.45,
  aunt: 0.3, uncle: 0.3, random: 0.35, resident: 0.45, rocket: 0.45, dream: 0.45,
  mount: 0.35, sucker: 0.4, android: 0.45, zen: 0.45, chapter: 0.25, super: 0.35,
  hammer: 0.4, sword: 0.4, blade: 0.4, shield: 0.4, armor: 0.4, boots: 0.4,
  ring: 0.4, staff: 0.4, bow: 0.4, axe: 0.4, dagger: 0.4, cloak: 0.4, crown: 0.45,
  crystal: 0.45, orb: 0.4, potion: 0.4, elixir: 0.45, gage: 0.4, gauge: 0.4,
  fury: 0.45, pit: 0.4, stats: 0.45, system: 0.4, explosion: 0.6, foot: 0.4,
  dragon: 0.5, knight: 0.6, finger: 0.5, death: 0.7, engine: 0.6, tactical: 0.45,
  global: 0.5, elite: 0.8, skull: 0.6, access: 0.45, memory: 0.6, spider: 0.7,
  credits: 0.3, dollars: 0.3, minutes: 0.3, seconds: 0.3, million: 0.3,
  billion: 0.3, players: 0.35, meters: 0.3, kilometers: 0.3, years: 0.3,
  days: 0.3, hours: 0.3, points: 0.3, percent: 0.3,
  محيط: 0.35, بحر: 0.35, نهر: 0.35, جبل: 0.35, جزيره: 0.35, صحراء: 0.4,
  وادي: 0.35, صندوق: 0.3, مساعد: 0.3, سيف: 0.4, درع: 0.4, خوذه: 0.4,
  خاتم: 0.4, عصا: 0.4, قوس: 0.4, فاس: 0.4, خنجر: 0.4, تاج: 0.45,
  دولار: 0.3, دقايق: 0.3, ثواني: 0.3, مليون: 0.3, مليار: 0.3, لاعب: 0.35,
  متر: 0.3, كيلو: 0.3, سنه: 0.3, سنوات: 0.3, يوم: 0.3, ايام: 0.3, ساعه: 0.3,
  ساعات: 0.3, نقطه: 0.3, نقاط: 0.3,
  // Role/descriptor words a player may add around the real answer
  // («اللاعب ميسي», «عاصمة فرنسا»): they describe, they do not identify.
  مسابقه: 0.25, جائزه: 0.25, لقب: 0.3, اسم: 0.2, شخصيه: 0.3, بطل: 0.35,
  بطله: 0.35, مدرب: 0.3, حارس: 0.35, مهاجم: 0.35, مدافع: 0.35, فنان: 0.3,
  فنانه: 0.3, مغني: 0.3, مغنيه: 0.3, ممثل: 0.3, ممثله: 0.3, كاتب: 0.3,
  شاعر: 0.3, عالم: 0.3, مخترع: 0.3, ملكه: 0.3, اميره: 0.3, عاصمه: 0.25,
  قاره: 0.3, كوكب: 0.3, نجم: 0.35, حيوان: 0.3, طائر: 0.3, سمكه: 0.3,
  player: 0.3, pro: 0.35, coach: 0.3, singer: 0.3, actor: 0.3, actress: 0.3,
  writer: 0.3, artist: 0.3, character: 0.3, capital: 0.25, country: 0.25,
  // Nationality adjectives are descriptors, not identifiers.
  اماراتي: 0.35, قطري: 0.35, كويتي: 0.35, بحريني: 0.35, عماني: 0.35,
  اردني: 0.35, لبناني: 0.35, سوري: 0.35, عراقي: 0.35, يمني: 0.35,
  فلسطيني: 0.35, مغربي: 0.35, جزائري: 0.35, تونسي: 0.35, ليبي: 0.35,
  سوداني: 0.35, فرنسي: 0.35, الماني: 0.35, ايطالي: 0.35, اسباني: 0.35,
  برتغالي: 0.35, هولندي: 0.35, بلجيكي: 0.35, سويسري: 0.35, نمساوي: 0.35,
  سويدي: 0.35, نرويجي: 0.35, دنماركي: 0.35, فنلندي: 0.35, بولندي: 0.35,
  يوناني: 0.35, تركي: 0.35, روسي: 0.35, اوكراني: 0.35, صيني: 0.35,
  ياباني: 0.35, هندي: 0.35, باكستاني: 0.35, كوري: 0.35, استرالي: 0.35,
  كندي: 0.35, مكسيكي: 0.35, برازيلي: 0.35, ارجنتيني: 0.35, امريكي: 0.35,
  بريطاني: 0.35, انجليزي: 0.35, افريقي: 0.35, اسيوي: 0.35, اوروبي: 0.35,
  عربي: 0.35, سعوديه: 0.35, مصريه: 0.35, اماراتيه: 0.35,
}));

// Qualifiers distinguish one answer from a sibling («أفاتار 2», «أمريكا
// الشمالية», «مانشستر يونايتد»): omitting or changing one is a half answer,
// even though the word alone is generic. Years are descriptors, not qualifiers.
const QUALIFIERS = new Set([
  'اول', 'ثاني', 'ثالث', 'رابع', 'خامس', 'سادس', 'سابع', 'ثامن', 'تاسع', 'عاشر',
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth',
  'شمال', 'جنوب', 'شرق', 'غرب', 'شماليه', 'جنوبيه', 'شرقيه', 'غربيه',
  'north', 'south', 'east', 'west', 'northern', 'southern', 'eastern', 'western',
  'united', 'city', 'rovers', 'wanderers', 'يونايتد', 'سيتي', 'روفرز', 'واندررز',
  'اسود', 'ابيض', 'احمر', 'ازرق', 'اخضر', 'اصفر', 'برتقالي', 'بنفسجي', 'وردي',
  'ذهبي', 'فضي', 'black', 'white', 'red', 'blue', 'green', 'yellow', 'orange',
  'purple', 'pink', 'gold', 'silver', 'golden', 'junior', 'senior', 'جونيور', 'سينيور',
]);

const COMMON_FIRST_NAMES = new Set([
  'محمد', 'احمد', 'علي', 'خالد', 'عمر', 'يوسف', 'حسن', 'حسين', 'ابراهيم', 'اسماعيل',
  'سعيد', 'ناصر', 'ماجد', 'فيصل', 'تركي', 'بندر', 'وليد', 'راشد', 'حمد', 'صالح',
  'طارق', 'سامي', 'كريم', 'فهد', 'سلمان', 'سعود', 'عبدالله', 'صلاح', 'هاري', 'عثمان', 'مصطفى',
  'harry', 'james', 'john', 'michael', 'david', 'chris', 'alex', 'sam', 'ben',
  'tom', 'jack', 'luke', 'adam', 'ryan', 'brandon', 'kevin', 'brian', 'jason',
  'justin', 'daniel', 'matthew', 'andrew', 'joshua', 'joseph', 'thomas', 'charles',
  'liam', 'jeff', 'koji', 'toru', 'wayne', 'kevin', 'brian', 'jason',
]);

// Franchise words that do not identify a specific installment on their own:
// «Avengers» for «Avengers Endgame» is half an answer, unlike a person's
// distinctive name or a coined main token («سبايدرمان», «zelda»).
const FRANCHISE_HALVES = new Set([
  'avengers', 'افنجرز', 'jurassic', 'جوراسيك', 'transformers', 'ترانسفورمرز',
  'pirates', 'قراصنه',
]);

const isNumericToken = (token) => /^[0-9]+(?:[./][0-9]+)?$/.test(token);
const isYearToken = (token) => /^[0-9]+$/.test(token) && Number(token) >= 1000;
const isQualifierToken = (token) => QUALIFIERS.has(token) || token.length === 1
  || (isNumericToken(token) && !isYearToken(token))
  || (/[0-9]/.test(token) && /\p{L}/u.test(token));

function tokenWeight(token, index, total) {
  if (isNumericToken(token)) return isYearToken(token) ? 0.2 : 0.85;
  if (GENERIC_WEIGHTS.has(token)) return GENERIC_WEIGHTS.get(token);
  if (QUALIFIERS.has(token)) return 0.55;
  if (COMMON_FIRST_NAMES.has(token)) {
    if (index === total - 1 && total === 2) return 0.75; // surname position
    if (index === total - 1) return 0.5;
    return 0.45;
  }
  if (token.length >= 8) return 1;
  if (token.length >= 6) return 0.95;
  if (token.length >= 5) return 0.9;
  if (token.length >= 4) return 0.8;
  if (token.length === 3) return 0.7;
  if (token.length === 2) return 0.35;
  return 0.25;
}

// --- Semantic canonicalization ----------------------------------------------
// The same fact written differently must verify the same: «خمسة» = 5,
// «ألفين وتسعة» = 2009, «10 كيلومترات» = «10 كم», «مرتين» = «2 مرة»,
// «الثاني» = 2, «نصف» = 1/2, «ابن» = «بن». Both the guess and every
// accepted form pass through canonicalize() before comparison.
const NUMBER_VALUES = new Map(Object.entries({
  صفر: 0, واحد: 1, واحده: 1, احد: 1, احدي: 1, اثنان: 2, اثنين: 2, اثنتان: 2,
  اثنتين: 2, ثنتين: 2, اثنا: 2, اثني: 2, ثلاث: 3, ثلاثه: 3, اربع: 4, اربعه: 4,
  خمس: 5, خمسه: 5, ست: 6, سته: 6, سبع: 7, سبعه: 7, ثمان: 8, ثمانيه: 8,
  ثماني: 8, تسع: 9, تسعه: 9, عشر: 10, عشره: 10, عشرون: 20, عشرين: 20,
  ثلاثون: 30, ثلاثين: 30, اربعون: 40, اربعين: 40, خمسون: 50, خمسين: 50,
  ستون: 60, ستين: 60, سبعون: 70, سبعين: 70, ثمانون: 80, ثمانين: 80,
  تسعون: 90, تسعين: 90, مئه: 100, مائه: 100, ميه: 100, مايه: 100, مئتان: 200, مئتين: 200, ميتان: 200, ميتين: 200,
  ثلاثمئه: 300, ثلاثمائه: 300, ثلاثميه: 300, اربعمئه: 400, اربعمائه: 400, اربعميه: 400,
  خمسمئه: 500, خمسمائه: 500, خمسميه: 500, ستمئه: 600, ستمائه: 600, ستميه: 600,
  سبعمئه: 700, سبعمائه: 700, سبعميه: 700, ثمانمئه: 800, ثمانمائه: 800, ثمانميه: 800,
  تسعمئه: 900, تسعمائه: 900, تسعميه: 900,
  الفان: 2000, الفين: 2000, مليونان: 2000000, مليونين: 2000000,
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90,
  // Ordinals: «الجزء الثاني» = «الجزء 2».
  الاول: 1, الثاني: 2, الثالث: 3, الرابع: 4, الخامس: 5, السادس: 6,
  السابع: 7, الثامن: 8, التاسع: 9, العاشر: 10,
  // Roman numerals of length >= 2 (single letters stay letters).
  ii: 2, iii: 3, iv: 4, vi: 6, vii: 7, viii: 8, ix: 9, xi: 11, xii: 12,
  xiii: 13, xiv: 14, xv: 15, xvi: 16, xvii: 17, xviii: 18, xix: 19, xx: 20,
}));
const NUMBER_MULTIPLIERS = new Map(Object.entries({
  الف: 1000, الاف: 1000, مليون: 1000000, ملايين: 1000000,
  مليار: 1000000000, مليارات: 1000000000,
  thousand: 1000, million: 1000000, billion: 1000000000,
}));
const EN_ORDINALS = new Map(Object.entries({
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6,
  seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12,
}));
const MONTH_VALUES = new Map(Object.entries({
  يناير: 1, فبراير: 2, مارس: 3, ابريل: 4, مايو: 5, يونيو: 6, يوليو: 7,
  اغسطس: 8, سبتمبر: 9, اكتوبر: 10, نوفمبر: 11, ديسمبر: 12,
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7,
  august: 8, september: 9, october: 10, november: 11, december: 12,
}));
const UNIT_CANON = new Map(Object.entries({
  كيلومتر: 'كم', كيلومترات: 'كم', كيلومترا: 'كم', kilometers: 'كم',
  kilometre: 'كم', kilometres: 'كم', km: 'كم',
  امتار: 'متر', meters: 'متر', metres: 'متر', meter: 'متر',
  ثواني: 'ثانيه', ثوان: 'ثانيه', seconds: 'ثانيه', second: 'ثانيه',
  دقائق: 'دقيقه', دقايق: 'دقيقه', minutes: 'دقيقه', minute: 'دقيقه',
  ساعات: 'ساعه', hours: 'ساعه', hour: 'ساعه',
  ايام: 'يوم', days: 'يوم', day: 'يوم',
  سنوات: 'سنه', عام: 'سنه', اعوام: 'سنه', سنين: 'سنه', years: 'سنه', year: 'سنه',
  اشهر: 'شهر', شهور: 'شهر', months: 'شهر', month: 'شهر',
  اسابيع: 'اسبوع', weeks: 'اسبوع', week: 'اسبوع',
  دولارات: 'دولار', dollars: 'دولار', dollar: 'دولار',
  ريالات: 'ريال', اهداف: 'هدف', goals: 'هدف', goal: 'هدف',
  نقاط: 'نقطه', points: 'نقطه', point: 'نقطه',
  مرات: 'مره', times: 'مره',
  لاعبين: 'لاعب', لاعبون: 'لاعب', players: 'لاعب',
  فرق: 'فريق', teams: 'فريق',
  كيلوغرام: 'كجم', كيلوجرام: 'كجم', كيلو: 'كجم', kg: 'كجم',
  جرام: 'غرام', grams: 'غرام', gram: 'غرام',
  ليتر: 'لتر', لترات: 'لتر', liters: 'لتر', litres: 'لتر',
  درجات: 'درجه', degrees: 'درجه', degree: 'درجه',
  غيغابايت: 'gb', جيجابايت: 'gb', ميغابايت: 'mb', ميجابايت: 'mb',
  ابن: 'بن',
}));
const DUAL_TOKENS = new Map(Object.entries({
  مرتين: ['2', 'مره'], مرتان: ['2', 'مره'], ساعتين: ['2', 'ساعه'],
  يومين: ['2', 'يوم'], سنتين: ['2', 'سنه'], عامين: ['2', 'سنه'],
  شهرين: ['2', 'شهر'], اسبوعين: ['2', 'اسبوع'], دقيقتين: ['2', 'دقيقه'],
  ثانيتين: ['2', 'ثانيه'], هدفين: ['2', 'هدف'], نقطتين: ['2', 'نقطه'],
}));
const FRACTION_TOKENS = new Map(Object.entries({
  نصف: '1/2', النصف: '1/2', ربع: '1/4', الربع: '1/4',
  ثلث: '1/3', الثلث: '1/3',
}));

function bareNumberToken(token) {
  if (NUMBER_VALUES.has(token) || NUMBER_MULTIPLIERS.has(token) || token === 'hundred') return token;
  if (token.startsWith('و') && token.length > 2) {
    const rest = token.slice(1);
    if (NUMBER_VALUES.has(rest) || NUMBER_MULTIPLIERS.has(rest)) return rest;
  }
  return null;
}

// Parse a maximal number-word phrase starting at tokens[start]:
// «ألفين وتسعة» 2009, «خمسة وعشرون ألف» 25000, «مئة ألف» 100000,
// «ثلاثة عشر» 13. Adjacent bare units do not sum («أربعة ثلاثة» is a
// score 4-3, not 7), except teen formation (unit + عشر).
function parseNumberPhrase(tokens, start) {
  let total = 0;
  let segment = 0;
  let consumed = 0;
  let lastValue = null;
  let connector = false;
  let i = start;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === 'و' || token === 'and') {
      const next = i + 1 < tokens.length ? bareNumberToken(tokens[i + 1]) : null;
      if (consumed && next) { connector = true; i += 1; continue; }
      break;
    }
    const bare = bareNumberToken(token);
    if (!bare) break;
    const attachedConnector = bare !== token;
    if (NUMBER_MULTIPLIERS.has(bare) || bare === 'hundred') {
      const multiplier = bare === 'hundred' ? 100 : NUMBER_MULTIPLIERS.get(bare);
      if (bare === 'hundred') segment = (segment || 1) * multiplier;
      else { total += (segment || 1) * multiplier; segment = 0; }
      lastValue = multiplier;
    } else {
      const value = NUMBER_VALUES.get(bare);
      if (consumed && segment > 0 && !connector && !attachedConnector
        && lastValue !== null && lastValue < 10 && value < 10) break;
      if (value === 100 && segment >= 1 && segment <= 9 && total === 0
        && !connector && !attachedConnector) {
        segment *= 100; // «خمس مئة» = 500
      } else {
        segment += value;
      }
      lastValue = value;
    }
    connector = false;
    consumed += 1;
    i += 1;
  }
  if (!consumed) return null;
  return { value: total + segment, next: i };
}

export function canonicalize(normalized, { months = false } = {}) {
  if (!normalized) return '';
  let tokens = normalized.split(' ').filter(Boolean);
  // «الحادي عشر» = 11 (not 1 + 10 via الحادي).
  tokens = tokens.flatMap((token, i) => {
    if (token === 'الحادي' && tokens[i + 1] === 'عشر') return ['11', ''];
    if (token === 'عشر' && tokens[i - 1] === 'الحادي') return [''];
    return [token];
  }).filter(Boolean);
  const out = [];
  for (let i = 0; i < tokens.length;) {
    const token = tokens[i];
    if (token === 'بالمئه' || token === 'بالمائه' || token === 'بالميه' || token === 'بالمايه' || token === 'percent') { i += 1; continue; }
    if (DUAL_TOKENS.has(token)) { out.push(...DUAL_TOKENS.get(token)); i += 1; continue; }
    if (FRACTION_TOKENS.has(token) && FRACTION_TOKENS.get(token)) {
      out.push(FRACTION_TOKENS.get(token)); i += 1; continue;
    }
    if (months && MONTH_VALUES.has(token)) { out.push(String(MONTH_VALUES.get(token))); i += 1; continue; }
    // English ordinals only standalone or next to part-words, so titles
    // («First Aid», «First Person») are not mangled into «1 Aid».
    if (EN_ORDINALS.has(token)) {
      const neighbor = tokens[i - 1] || tokens[i + 1] || '';
      const partContext = ['part', 'chapter', 'season', 'episode', 'book', 'volume',
        'جزء', 'موسم', 'حلقه', 'فصل', 'كتاب'].includes(neighbor)
        || ['part', 'chapter', 'season', 'episode', 'book', 'volume',
          'جزء', 'موسم', 'حلقه', 'فصل', 'كتاب'].includes(tokens[i + 1] || '');
      if (tokens.length === 1 || partContext) {
        out.push(String(EN_ORDINALS.get(token))); i += 1; continue;
      }
    }
    if (bareNumberToken(token)) {
      const parsed = parseNumberPhrase(tokens, i);
      if (parsed) { out.push(String(parsed.value)); i = parsed.next; continue; }
    }
    if (/^[0-9]+$/.test(token)) {
      // «100 ألف» = 100000, «5 مليون» = 5000000.
      const next = tokens[i + 1];
      if (next && NUMBER_MULTIPLIERS.has(next)) {
        out.push(String(Number(token) * NUMBER_MULTIPLIERS.get(next)));
        i += 2;
      } else {
        out.push(String(Number(token)));
        i += 1;
      }
      continue;
    }
    if (/^[0-9]+\.[0-9]+$/.test(token)) {
      out.push(String(Number(token))); i += 1; continue;
    }
    out.push(UNIT_CANON.get(token) || token);
    i += 1;
  }
  return out.join(' ');
}

// Country/place aliases: «أمريكا» = «الولايات المتحدة» = USA. Applied as
// extra accepted forms when a form is exactly one alias member.
const ALIAS_GROUPS = [
  ['امريكا', 'الولايات المتحده', 'الولايات المتحده الامريكيه', 'usa', 'us', 'united states', 'america'],
  ['بريطانيا', 'المملكه المتحده', 'uk', 'united kingdom', 'britain'],
  ['السعوديه', 'المملكه العربيه السعوديه', 'saudi arabia', 'ksa'],
  ['الامارات', 'دوله الامارات العربيه المتحده', 'uae', 'united arab emirates'],
  ['كوريا الجنوبيه', 'south korea'], ['كوريا الشماليه', 'north korea'],
  ['جنوب افريقيا', 'south africa'],
  ['هولندا', 'الاراضي المنخفضه', 'netherlands', 'holland'],
  ['التشيك', 'جمهوريه التشيك', 'czechia', 'czech republic'],
  ['ايران', 'جمهوريه ايران الاسلاميه', 'iran'],
  ['روسيا', 'الاتحاد الروسي', 'russia'],
  ['الصين', 'جمهوريه الصين الشعبيه', 'china'],
  ['مصر', 'جمهوريه مصر العربيه', 'egypt'],
  ['المغرب', 'المملكه المغربيه', 'morocco'],
  ['الاردن', 'المملكه الاردنيه الهاشميه', 'jordan'],
  ['عمان', 'سلطنه عمان', 'oman'], ['الكويت', 'دوله الكويت', 'kuwait'],
  ['قطر', 'دوله قطر', 'qatar'], ['البحرين', 'مملكه البحرين', 'bahrain'],
  ['فرنسا', 'france'], ['المانيا', 'germany'], ['ايطاليا', 'italy'],
  ['اسبانيا', 'spain'], ['البرتغال', 'portugal'], ['بلجيكا', 'belgium'],
  ['سويسرا', 'switzerland'], ['النمسا', 'austria'], ['السويد', 'sweden'],
  ['النرويج', 'norway'], ['الدنمارك', 'denmark'], ['فنلندا', 'finland'],
  ['بولندا', 'poland'], ['اليونان', 'greece'], ['تركيا', 'turkey'],
  ['اوكرانيا', 'ukraine'], ['اليابان', 'japan'], ['الهند', 'india'],
  ['باكستان', 'pakistan'], ['استراليا', 'australia'], ['كندا', 'canada'],
  ['المكسيك', 'mexico'], ['البرازيل', 'brazil'], ['الارجنتين', 'argentina'],
  ['تشيلي', 'chile'], ['كولومبيا', 'colombia'], ['بيرو', 'peru'],
  ['نيجيريا', 'nigeria'], ['كينيا', 'kenya'], ['اثيوبيا', 'ethiopia'],
  ['افغانستان', 'afghanistan'], ['اندونيسيا', 'indonesia'],
  ['ماليزيا', 'malaysia'], ['تايلاند', 'thailand'], ['فيتنام', 'vietnam'],
  ['الفلبين', 'philippines'], ['العراق', 'iraq'], ['سوريا', 'syria'],
  ['لبنان', 'lebanon'], ['اليمن', 'yemen'], ['فلسطين', 'palestine'],
  ['الجزائر', 'algeria'], ['تونس', 'tunisia'], ['ليبيا', 'libya'],
  ['السودان', 'sudan'],
];
const ALIAS_LOOKUP = new Map();
for (const group of ALIAS_GROUPS) {
  for (const member of group) ALIAS_LOOKUP.set(member, group);
}

// Expand accepted forms: parenthetical main part / short alternative
// («البرازيل (5 مرات)» accepts «البرازيل»; «الحين (الآن)» accepts «الآن»)
// and alias equivalents.
function expandForms(forms) {
  const expanded = [];
  const seen = new Set();
  const push = (answer, maxEdits) => {
    const key = `${answer}|${maxEdits ?? ''}`;
    if (!answer || seen.has(key)) return;
    seen.add(key);
    expanded.push({ answer, maxEdits });
  };
  for (const form of forms) {
    push(form.answer, form.maxEdits);
    const paren = form.answer.match(/\(([^)]*)\)/);
    if (paren) {
      push(form.answer.replace(/\s*\([^)]*\)\s*/g, ' ').trim(), form.maxEdits);
      const inner = paren[1].trim();
      if (inner && inner.split(/\s+/).length <= 2) push(inner, form.maxEdits);
    }
    const canonical = canonicalize(normalizeArabic(form.answer));
    const group = ALIAS_LOOKUP.get(canonical);
    if (group) for (const member of group) push(member, form.maxEdits);
  }
  return expanded;
}

function monthsContext(question, forms) {
  if (/شهر|month|تاريخ|date/i.test(question?.question || '')) return true;
  return forms.some((form) => /[0-9]\/[0-9]/.test(form.answer)
    || form.answer.split(/\s+/).some((t) => MONTH_VALUES.has(normalizeArabic(t))));
}

// Phonetic "sound key": maps Arabic letters to Latin sounds, merges
// look-alike consonants (p/b, c/k/q/g, v/f) and drops vowels, so a
// transliterated guess sounds like the original:
//   "OpTic" -> btk   "اوبتيك" -> btk   "Gaming" -> kmnk   "قيمينق" -> kmnk
const ARABIC_SOUNDS = {
  ا: '', ب: 'b', ت: 't', ث: 's', ج: 'j', ح: 'h', خ: 'k', د: 'd', ذ: 'z',
  ر: 'r', ز: 'z', س: 's', ش: 's', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: '',
  غ: 'k', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: '', ي: '',
};
export function soundKey(token) {
  let value = '';
  for (const char of String(token || '')) value += ARABIC_SOUNDS[char] ?? char;
  value = value
    .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/ch/g, 's')
    .replace(/sh/g, 's').replace(/th/g, 's')
    .replace(/[cqg]/g, 'k').replace(/p/g, 'b').replace(/v/g, 'f')
    .replace(/x/g, 'ks')
    .replace(/[aeiouwy]/g, '')
    .replace(/(.)\1+/g, '$1');
  if (value.length > 3 && value.endsWith('h')) value = value.slice(0, -1);
  return value;
}

// A truncated token («ليفربو», «سبايدر», «رونالد», «الريا») is a half
// answer, not a typo: prefix truncation never matches. Genuine typos
// (substitution, internal deletion, a doubled final letter, Latin plural)
// still do.
function isPrefixTruncation(a, b) {
  if (a === b) return false;
  const shorter = a.length < b.length ? a : b;
  const longer = shorter === a ? b : a;
  if (shorter.length < 2 || !longer.startsWith(shorter)) return false;
  const extra = longer.slice(shorter.length);
  if (/^(.)\1*$/.test(extra) && extra[0] === shorter[shorter.length - 1]) return false;
  if (/^[a-z]+$/.test(shorter) && (extra === 's' || extra === 'es')) return false;
  return true;
}

// Cross-script sound matches must respect the ending: «ميس» is not Messi
// and «رونالد» is not Ronaldo (missing final vowel), while «فيز» is FaZe
// (final e is silent) and «اوبتيك» is OpTic.
function soundEndingOk(inputToken, targetToken) {
  const arabic = /[\u0600-\u06FF]/;
  const ar = arabic.test(inputToken) ? inputToken : targetToken;
  const la = arabic.test(inputToken) ? targetToken : inputToken;
  if (!arabic.test(ar) || arabic.test(la)) return true;
  const latinVowel = /[aiou]$/.test(la);
  const arabicVowel = /[ايوه]$/.test(ar);
  if (latinVowel && !arabicVowel) return false;
  if (arabicVowel && /[^aeiou]$/.test(la)) return false;
  return true;
}

// Two tokens match if identical, close by edit distance (typo), or sound
// alike across Arabic/Latin transliteration. Numbers/short: exact or sound.
function tokenMatches(inputToken, targetToken, maxEdits) {
  if (inputToken === targetToken) return 0;
  if (COMMON_FIRST_NAMES.has(inputToken) && COMMON_FIRST_NAMES.has(targetToken)) return null;
  if (isNumericToken(inputToken) || isNumericToken(targetToken)) return null;
  if (isPrefixTruncation(inputToken, targetToken)) return null;
  const arabic = /[\u0600-\u06FF]/;
  const crossScript = arabic.test(inputToken) !== arabic.test(targetToken);
  if (Math.min(inputToken.length, targetToken.length) < 4) {
    const a = soundKey(inputToken);
    const b = soundKey(targetToken);
    return crossScript && a.length >= 2 && a === b && soundEndingOk(inputToken, targetToken)
      ? 0 : null;
  }
  const allowed = allowedDistance(inputToken, targetToken, maxEdits);
  const distance = levenshtein(inputToken, targetToken);
  const ratio = 1 - distance / Math.max(inputToken.length, targetToken.length);
  if (distance <= allowed && ratio >= 0.72) return distance;
  const a = soundKey(inputToken);
  const b = soundKey(targetToken);
  const lengthRatio = Math.min(inputToken.length, targetToken.length)
    / Math.max(inputToken.length, targetToken.length);
  if (a.length >= 3 && b.length >= 3 && lengthRatio >= 0.7
    && soundEndingOk(inputToken, targetToken)) {
    if (a === b) return 0;
    if (Math.min(a.length, b.length) >= 5 && levenshtein(a, b) <= 1) return 1;
  }
  if (crossScript && a.length >= 2 && a === b && soundEndingOk(inputToken, targetToken)) return 0;
  return null;
}

const NEGATIONS = new Set([
  'لا', 'ليس', 'ليست', 'مو', 'غير', 'ابدا', 'never', 'not', 'no', 'none',
]);
const UNIT_TOKENS = new Set(UNIT_CANON.values());
// Descriptors that may accompany a partial-but-identifying answer
// («صلاح المصري», «ميسي الأرجنتيني», «اللاعب ميسي»). Anything else extra
// while part of the answer is missing is a substitution, not a descriptor
// («Faceless دقايق», «James Depository», «أحمد صلاح» for «محمد صلاح»).
const DESCRIPTOR_SAFE = new Set([
  'منتخب', 'جامعه', 'مدرسه', 'كليه', 'مستشفي', 'مدينه', 'مملكه', 'جمهوريه',
  'دوله', 'ولايه', 'محافظه', 'منطقه', 'حي', 'شارع', 'جسر', 'مطار', 'شركه',
  'مؤسسه', 'وزاره', 'هيئه', 'مجلس', 'لجنه', 'بطوله', 'كاس', 'دوري', 'مباراه',
  'لعبه', 'فيلم', 'مسلسل', 'كتاب', 'روايه', 'اغنيه', 'جزء', 'موسم', 'حلقه',
  'ملك', 'امير', 'شيخ', 'امام', 'خليفه', 'سلطان', 'رئيس', 'وزير', 'دكتور',
  'استاذ', 'سيد', 'ابو', 'ام', 'بن', 'عبد', 'مسابقه', 'جائزه', 'لقب', 'اسم',
  'شخصيه', 'بطل', 'بطله', 'مدرب', 'حارس', 'مهاجم', 'مدافع', 'فنان', 'فنانه',
  'مغني', 'مغنيه', 'ممثل', 'ممثله', 'كاتب', 'شاعر', 'عالم', 'مخترع', 'ملكه',
  'اميره', 'عاصمه', 'قاره', 'كوكب', 'نجم', 'حيوان', 'طائر', 'سمكه', 'لاعب',
  'ريال', 'سان', 'سانت', 'نيو', 'الله',
  'player', 'coach', 'singer', 'actor', 'actress', 'writer', 'artist',
  'character', 'capital', 'country', 'team', 'club', 'university', 'school',
  'college', 'hospital', 'museum', 'king', 'prince', 'mr', 'dr', 'saint',
  'san', 'st', 'new', 'real',
]);
// Nationality adjectives are safe descriptors.
for (const token of [
  'سعودي', 'مصري', 'اماراتي', 'قطري', 'كويتي', 'بحريني', 'عماني', 'اردني',
  'لبناني', 'سوري', 'عراقي', 'يمني', 'فلسطيني', 'مغربي', 'جزائري', 'تونسي',
  'ليبي', 'سوداني', 'فرنسي', 'الماني', 'ايطالي', 'اسباني', 'برتغالي',
  'هولندي', 'بلجيكي', 'سويسري', 'نمساوي', 'سويدي', 'نرويجي', 'دنماركي',
  'فنلندي', 'بولندي', 'يوناني', 'تركي', 'روسي', 'اوكراني', 'صيني',
  'ياباني', 'هندي', 'باكستاني', 'كوري', 'استرالي', 'كندي', 'مكسيكي',
  'برازيلي', 'ارجنتيني', 'امريكي', 'بريطاني', 'انجليزي', 'افريقي',
  'اسيوي', 'اوروبي', 'عربي', 'سعوديه', 'مصريه', 'اماراتيه', 'عربيه',
]) DESCRIPTOR_SAFE.add(token);

function extraIsDistinctive(token) {
  if (NEGATIONS.has(token)) return true;
  if (UNIT_TOKENS.has(token)) return false;
  if (GENERIC_WEIGHTS.has(token)) return GENERIC_WEIGHTS.get(token) > 0.6;
  if (COMMON_FIRST_NAMES.has(token)) return false;
  // Conjoined second identity: «الهلال والنصر», «ميسي ورونالدو».
  if (token.startsWith('و') && token.length >= 4) {
    const rest = token.slice(1).replace(/^ال/, '');
    if (rest.length >= 3 && extraIsDistinctive(rest)) return true;
  }
  if (isQualifierToken(token)) return true;
  if (isNumericToken(token)) return true; // «2015 Barkov» is not Barkov
  if (token.length <= 2 && !DESCRIPTOR_SAFE.has(token)) return true; // EA/Ed junk
  return tokenWeight(token, 0, 1) >= 0.65;
}

function smartMatch(input, target, maxEdits) {
  const inputTokens = coreTokens(input);
  const targetTokens = coreTokens(target);
  if (!inputTokens.length || !targetTokens.length) return null;
  if (inputTokens.join(' ') === targetTokens.join(' ')) return { distance: 0 };

  // Whole-answer sound equality (transliteration of the full name), unless
  // a distinguishing number is involved («أفاتار» is not «أفاتار 2»).
  const inputSound = inputTokens.map(soundKey).join('');
  const targetSound = targetTokens.map(soundKey).join('');
  const hasSmallNumber = [...inputTokens, ...targetTokens]
    .some((token) => isNumericToken(token) && !isYearToken(token));
  const joinedInput = inputTokens.join('');
  const joinedTarget = targetTokens.join('');
  const joinedRatio = Math.min(joinedInput.length, joinedTarget.length)
    / Math.max(joinedInput.length, joinedTarget.length);
  if (!hasSmallNumber && inputSound.length >= 3 && inputSound === targetSound
    && Math.abs(inputTokens.length - targetTokens.length) <= 1
    && joinedRatio >= 0.8 && !isPrefixTruncation(joinedInput, joinedTarget)) {
    return { distance: 0 };
  }

  // One-to-one token assignment (a guess token cannot cover two answer
  // tokens). Adjacent-token concatenation covers «إند قيم» = Endgame and
  // «سبايدر مان» = سبايدرمان in both directions.
  const pairs = [];
  const consider = (inputIdxs, targetIdxs, inputText, targetText) => {
    const distance = tokenMatches(inputText, targetText, maxEdits);
    if (distance !== null) pairs.push({ inputIdxs, targetIdxs, distance });
  };
  inputTokens.forEach((inputToken, i) => {
    targetTokens.forEach((targetToken, j) => consider([i], [j], inputToken, targetToken));
  });
  // Concatenation only within one script: «لا Lucian» must not fuse into
  // a sound-match for Lucian, while «إند قيم» = Endgame still works.
  const sameScript = (a, b) => /[\u0600-\u06FF]/.test(a) === /[\u0600-\u06FF]/.test(b)
    && !NEGATIONS.has(a) && !NEGATIONS.has(b)
    && !STOP_WORDS.has(a) && !STOP_WORDS.has(b);
  for (let i = 0; i + 1 < inputTokens.length; i += 1) {
    if (!sameScript(inputTokens[i], inputTokens[i + 1])) continue;
    targetTokens.forEach((targetToken, j) => consider(
      [i, i + 1], [j], inputTokens[i] + inputTokens[i + 1], targetToken,
    ));
  }
  for (let j = 0; j + 1 < targetTokens.length; j += 1) {
    if (!sameScript(targetTokens[j], targetTokens[j + 1])) continue;
    inputTokens.forEach((inputToken, i) => consider(
      [i], [j, j + 1], inputToken, targetTokens[j] + targetTokens[j + 1],
    ));
  }
  pairs.sort((a, b) => a.distance - b.distance
    || (b.inputIdxs.length + b.targetIdxs.length) - (a.inputIdxs.length + a.targetIdxs.length));
  const usedInput = new Set();
  const matchedTarget = new Set();
  let totalDistance = 0;
  for (const pair of pairs) {
    if (pair.inputIdxs.some((i) => usedInput.has(i))) continue;
    if (pair.targetIdxs.some((j) => matchedTarget.has(j))) continue;
    pair.inputIdxs.forEach((i) => usedInput.add(i));
    pair.targetIdxs.forEach((j) => matchedTarget.add(j));
    totalDistance += pair.distance;
  }
  if (!matchedTarget.size) return null;

  const weights = targetTokens.map((token, j) => tokenWeight(token, j, targetTokens.length));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const matchedWeight = [...matchedTarget].reduce((sum, j) => sum + weights[j], 0);
  const coverage = totalWeight ? matchedWeight / totalWeight : 0;
  const missing = targetTokens.filter((_, j) => !matchedTarget.has(j));
  const extra = inputTokens.filter((_, i) => !usedInput.has(i));
  const partial = { distance: totalDistance + 1 };

  // Changing/adding a qualifier is a different answer («أفاتار 3»,
  // «مانشستر سيتي» for «مانشستر يونايتد»). More generally, an extra
  // DISTINCTIVE word changes the answer («ليونيل رونالدو» for «ليونيل
  // ميسي», «برشلونة مدريد» for «مدريد», «لا مدريد»): descriptors, titles,
  // units and nationality adjectives may be added («نادي الهلال السعودي»,
  // «اللاعب ميسي», «مدينة الرياض»), another identity may not.
  if (extra.some(extraIsDistinctive)) return null;
  // Omitting a qualifier is a half answer («أمريكا» for «أمريكا الشمالية»),
  // and omitting a negation flips the answer («ولا واحد» is not «واحد»).
  if (missing.some(isQualifierToken)) return null;
  if (missing.some((token) => NEGATIONS.has(token) || token === 'ولا')) return null;
  // An extra word cannot substitute for a missing part of the answer:
  // while anything is missing, extras must be safe descriptors (or a unit
  // next to a matched number). «Roman 2015», «أحمد صلاح», «Pro Hunter»
  // are different answers, not partial ones.
  if (missing.length && extra.length) {
    const matchedNumeric = [...matchedTarget].some((j) => isNumericToken(targetTokens[j]));
    const safe = extra.every((token) => DESCRIPTOR_SAFE.has(token)
      || (UNIT_TOKENS.has(token) && matchedNumeric));
    if (!safe) return null;
  }
  // Truncating the identifying token itself («ليونيل ميس», «Orbital Stri»)
  // is a half answer even when the rest of the phrase matched, unless
  // coverage is already near-complete (a final-letter typo in a long title).
  if (coverage < 0.8 && extra.some((token) => missing.some(
    (missingToken) => isPrefixTruncation(token, missingToken)
      && tokenWeight(missingToken, targetTokens.indexOf(missingToken), targetTokens.length) >= 0.65,
  ))) return null;

  if (!missing.length) return { distance: totalDistance };

  // All identifying tokens present; only generic/title/institution words
  // missing («الهلال» for «نادي الهلال», «الملك سعود», «مكة», «فهد»).
  const missingDistinctive = missing.some(
    (token) => tokenWeight(token, targetTokens.indexOf(token), targetTokens.length) >= 0.7,
  );
  const maxMatched = Math.max(...[...matchedTarget].map((j) => weights[j]));
  if (!missingDistinctive && matchedWeight >= 0.7 && maxMatched >= 0.7
    && !(inputTokens.length === 1 && FRANCHISE_HALVES.has(inputTokens[0]))) {
    return partial;
  }
  // Short team/code names with only an org suffix missing («G2» for
  // «G2 Esports», «BB» for «BB Team»): the code itself is the identity.
  const missingWeight = missing.reduce(
    (sum, token) => sum + tokenWeight(token, targetTokens.indexOf(token), targetTokens.length), 0,
  );
  if (missing.length && missingWeight <= 0.2 && !extra.length
    && [...matchedTarget].every((j) => !GENERIC_WEIGHTS.has(targetTokens[j]))) {
    return partial;
  }

  // Single-token guess: only a genuinely distinctive token counts alone.
  if (usedInput.size === 1 && matchedTarget.size === 1) {
    const [j] = [...matchedTarget];
    const token = targetTokens[j];
    if (FRANCHISE_HALVES.has(token) || FRANCHISE_HALVES.has(inputTokens[0])) return null;
    if (GENERIC_WEIGHTS.has(token) || QUALIFIERS.has(token)) return null;
    if (COMMON_FIRST_NAMES.has(token) && j === 0) return null;
    if (isNumericToken(token)) return null;
    if (weights[j] < 0.75) return null;
    if (targetTokens.length === 2) {
      // First token of a two-token answer must be strongly distinctive
      // («ليونيل», «كريستيانو»); descriptive halves do not count.
      if (j === 0 && weights[j] < 0.9) return null;
      return partial;
    }
    // Longer answers: a rare/coined token can identify («zelda», «بوتر»,
    // «الصديق», «سبايدرمان»); a first token of a 3+ token name cannot
    // («باريس» for «باريس سان جيرمان», «سعود», «أفنجرز»).
    if (coverage >= 0.3 && (j > 0 || token.length >= 7 || (token.length >= 6 && weights[j] >= 0.95))) return partial;
    return null;
  }

  // Multi-token guess with high weighted coverage («الملك سعود»,
  // «العربية السعودية», «محمد بن سلمان»).
  if (coverage >= 0.62 && matchedWeight >= 0.8) return partial;

  // A contiguous main-title/subtitle phrase («هاري بوتر», «حجر الفيلسوف»,
  // «call of duty», «modern warfare», «أبو بكر», «طريق الماء»), but not a
  // generic half («جامعة الملك», «المملكة العربية», «عبد الله» alone for a
  // longer name) and not a prefix missing a distinctive suffix
  // («باريس سان» missing «جيرمان»).
  const matchedIdxs = [...matchedTarget].sort((a, b) => a - b);
  const contiguous = matchedIdxs.every((j, k) => k === 0 || j === matchedIdxs[k - 1] + 1);
  const maxMatchedWeight = Math.max(...matchedIdxs.map((j) => weights[j]));
  const maxMissingWeight = missing.length
    ? Math.max(...missing.map((token) => tokenWeight(
      token, targetTokens.indexOf(token), targetTokens.length,
    ))) : 0;
  const isSuffix = matchedIdxs[matchedIdxs.length - 1] === targetTokens.length - 1;
  if (contiguous && !extra.length && coverage >= 0.4 && matchedWeight >= 0.85
    && maxMatchedWeight >= 0.45 && (isSuffix || maxMissingWeight <= 0.8)) {
    return partial;
  }
  // Distinctive subtitle token reached via a two-token transliteration
  // («إند قيم» = Endgame in «Avengers Endgame»).
  if (matchedTarget.size === 1 && usedInput.size >= 2
    && weights[[...matchedTarget][0]] >= 0.85 && coverage >= 0.42) {
    return partial;
  }
  return null;
}

// 0..1 similarity of a guess to the correct answer, for "closest answer".
// Combines edit-distance ratio, token overlap and sound-key equality.
export function answerSimilarity(input, question) {
  if (typeof input !== 'string' || !question) return 0;
  const rawNormalized = normalizeArabic(input.trim());
  if (!rawNormalized) return 0;
  let forms;
  if (question.type === 'top5') {
    forms = getTop5Slots(question).flatMap((slot) => formsOf(slot.acceptedAnswers));
  } else {
    forms = questionForms(question);
  }
  forms = expandForms(forms);
  const months = monthsContext(question, forms);
  const normalized = canonicalize(rawNormalized, { months });
  let best = 0;
  for (const form of forms) {
    const target = canonicalize(normalizeArabic(form.answer), { months });
    if (!target) continue;
    if (normalized === target) return 1;
    const maxLength = Math.max(normalized.length, target.length);
    let score = maxLength ? 1 - levenshtein(normalized, target) / maxLength : 0;
    const inputTokens = coreTokens(normalized);
    const targetTokens = coreTokens(target);
    if (targetTokens.length) {
      let matched = 0;
      for (const targetToken of targetTokens) {
        if (inputTokens.some((token) => tokenMatches(token, targetToken, form.maxEdits) !== null)) {
          matched += 1;
        }
      }
      score = Math.max(score, matched / targetTokens.length);
      // A guess close to one answer token is a strong "closest" candidate
      // even if it is not close to the full answer ("ronaldinho").
      for (const targetToken of targetTokens) {
        for (const inputToken of inputTokens) {
          if (Math.min(inputToken.length, targetToken.length) < 4) continue;
          const ratio = 1 - levenshtein(inputToken, targetToken)
            / Math.max(inputToken.length, targetToken.length);
          score = Math.max(score, ratio * 0.85);
        }
      }
    }
    const inputSound = inputTokens.map(soundKey).join('');
    const targetSound = targetTokens.map(soundKey).join('');
    if (inputSound.length >= 2 && inputSound === targetSound) score = Math.max(score, 0.95);
    else if (inputSound.length >= 3 && targetSound.length >= 3) {
      const soundScore = 1 - levenshtein(inputSound, targetSound)
        / Math.max(inputSound.length, targetSound.length);
      score = Math.max(score, soundScore * 0.9);
    }
    if (score > best) best = score;
  }
  // A negated guess («لا أمريكا») is not a 100% closest answer.
  const inputCore = coreTokens(normalized);
  if (inputCore.some((token) => NEGATIONS.has(token) || token === 'ولا')) best *= 0.5;
  return Math.round(best * 1000) / 1000;
}

function bestMatchForForms(rawInput, rawForms, question) {
  const forms = expandForms(rawForms);
  const months = monthsContext(question, forms);
  const input = canonicalize(rawInput, { months });
  let best = null;
  for (const form of forms) {
    const target = canonicalize(normalizeArabic(form.answer), { months });
    if (!target) continue;
    const distance = levenshtein(input, target);
    if (distance === 0) {
      // Literal exact wins outright within the slot, even if an earlier
      // alternative smart-matched at distance 0 («Avatar» vs «أفاتار»).
      return { correct: true, reason: 'CORRECT_EXACT', matchedAnswer: form.answer, distance: 0 };
    }
    // Whole-answer fuzzy is typo tolerance only: same core-token count,
    // high similarity, and never a prefix truncation («الريا», «ليفربو»,
    // «محمد صلا») or a changed number («أفاتار 3» for «أفاتار 2»). Partial
    // answers are judged by smartMatch's weighted policy, not bypassed here.
    const inputCore = coreTokens(input);
    const targetCore = coreTokens(target);
    const sameShape = inputCore.length === targetCore.length
      && !isPrefixTruncation(input, target)
      && !inputCore.some((token, i) => isPrefixTruncation(token, targetCore[i]))
      && !inputCore.some((token, i) => isNumericToken(token) && token !== targetCore[i])
      && !inputCore.some((token, i) => token !== targetCore[i]
        && COMMON_FIRST_NAMES.has(token) && COMMON_FIRST_NAMES.has(targetCore[i]))
      // A substituted short word is not a typo («RGB Tracing» ≠ «Ray Tracing»).
      && !inputCore.some((token, i) => token !== targetCore[i]
        && levenshtein(token, targetCore[i]) > (Math.max(token.length, targetCore[i].length) >= 7 ? 2 : 1)
        && soundKey(token) !== soundKey(targetCore[i]));
    const allowed = allowedDistance(input, target, form.maxEdits);
    const ratio = 1 - distance / Math.max(input.length, target.length);
    if (sameShape && distance <= allowed && ratio >= 0.8) {
      const candidate = {
        correct: true, reason: 'CORRECT_FUZZY', matchedAnswer: form.answer, distance,
      };
      if (!best || distance < best.distance) best = candidate;
    }
    const smart = smartMatch(input, target, form.maxEdits);
    if (smart) {
      const candidate = {
        correct: true, reason: 'CORRECT_SMART', matchedAnswer: form.answer,
        distance: smart.distance,
      };
      if (!best || candidate.distance < best.distance) best = candidate;
    }
  }
  return best;
}

function checkTop5(input, question) {
  const slots = getTop5Slots(question);
  if (!slots.length) return { correct: false, reason: 'NO_ANSWER_CONFIGURED' };
  const matches = [];
  slots.forEach((slot, slotIndex) => {
    const forms = formsOf(slot.acceptedAnswers);
    const best = bestMatchForForms(input, forms, question);
    if (best) matches.push({ ...best, slotIndex, slotRank: slot.rank, slotPoints: slot.points });
  });
  if (!matches.length) return { correct: false, reason: 'WRONG' };
  // A literal exact match wins outright: smart matching also reports
  // distance 0 for partial token matches ("أفاتار" vs the "أفاتار 2" slot),
  // which used to make even the exact slot answer AMBIGUOUS (269 of 6,470
  // slot answers could never be accepted).
  const exact = matches.filter((match) => match.reason === 'CORRECT_EXACT');
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return { correct: false, reason: 'AMBIGUOUS' };
  matches.sort((a, b) => a.distance - b.distance);
  if (matches.length > 1 && matches[0].distance === matches[1].distance) {
    return { correct: false, reason: 'AMBIGUOUS' };
  }
  return matches[0];
}

export function checkAnswer(input, question) {
  if (typeof input !== 'string') return { correct: false, reason: 'INVALID' };
  const raw = input.trim();
  if (!raw) return { correct: false, reason: 'EMPTY' };
  if (raw.length > 200) return { correct: false, reason: 'TOO_LONG' };
  const normalized = normalizeArabic(raw);
  if (!normalized) return { correct: false, reason: 'EMPTY' };
  if (question?.type === 'top5') return checkTop5(normalized, question);
  const forms = questionForms(question || {});
  if (!forms.length) return { correct: false, reason: 'NO_ANSWER_CONFIGURED' };
  const best = bestMatchForForms(normalized, forms, question);
  return best || { correct: false, reason: 'WRONG' };
}
