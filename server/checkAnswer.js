const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const TATWEEL = /\u0640/g;
const ARABIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;
const NON_WORD = /[^\p{L}\p{N}\s]+/gu;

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
  value = value.replace(NON_WORD, ' ').replace(/\s+/g, ' ').trim();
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
  'gaming', 'esports', 'esport', 'team', 'teams', 'club', 'clubs', 'fc', 'sc', 'the',
  'of', 'and',
  'فريق', 'نادي', 'ال', 'و', 'في', 'من', 'الي', 'عن', 'قيمينق', 'قيمنق',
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
  team: 0.15, club: 0.15, united: 0.45, city: 0.45, rovers: 0.45, wanderers: 0.45,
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

const isNumericToken = (token) => /^[0-9]+$/.test(token);
const isYearToken = (token) => isNumericToken(token) && Number(token) >= 1000;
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
  const arabicVowel = /[ايو]$/.test(ar);
  if (latinVowel && !arabicVowel) return false;
  if (arabicVowel && /[^aeiou]$/.test(la)) return false;
  return true;
}

// Two tokens match if identical, close by edit distance (typo), or sound
// alike across Arabic/Latin transliteration. Numbers/short: exact or sound.
function tokenMatches(inputToken, targetToken, maxEdits) {
  if (inputToken === targetToken) return 0;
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
  for (let i = 0; i + 1 < inputTokens.length; i += 1) {
    targetTokens.forEach((targetToken, j) => consider(
      [i, i + 1], [j], inputTokens[i] + inputTokens[i + 1], targetToken,
    ));
  }
  for (let j = 0; j + 1 < targetTokens.length; j += 1) {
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
  // «مانشستر سيتي» for «مانشستر يونايتد»).
  if (extra.some(isQualifierToken)) return null;
  // Omitting a qualifier is a half answer («أمريكا» for «أمريكا الشمالية»).
  if (missing.some(isQualifierToken)) return null;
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
    (token) => tokenWeight(token, targetTokens.indexOf(token), targetTokens.length) >= 0.75,
  );
  const maxMatched = Math.max(...[...matchedTarget].map((j) => weights[j]));
  if (!missingDistinctive && matchedWeight >= 0.7 && maxMatched >= 0.7
    && !(inputTokens.length === 1 && FRANCHISE_HALVES.has(inputTokens[0]))) {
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
  const normalized = normalizeArabic(input.trim());
  if (!normalized) return 0;
  let forms;
  if (question.type === 'top5') {
    forms = getTop5Slots(question).flatMap((slot) => formsOf(slot.acceptedAnswers));
  } else {
    forms = questionForms(question);
  }
  let best = 0;
  for (const form of forms) {
    const target = normalizeArabic(form.answer);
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
  return Math.round(best * 1000) / 1000;
}

function bestMatchForForms(input, forms) {
  let best = null;
  for (const form of forms) {
    const target = normalizeArabic(form.answer);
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
      && !inputCore.some((token, i) => isNumericToken(token) && token !== targetCore[i]);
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
    const best = bestMatchForForms(input, forms);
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
  const best = bestMatchForForms(normalized, forms);
  return best || { correct: false, reason: 'WRONG' };
}
