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
  'فريق', 'نادي', 'ال',
]);

function coreTokens(normalized) {
  const tokens = normalized.split(' ').filter(Boolean);
  const result = [];
  for (let token of tokens) {
    if (STOP_WORDS.has(token)) continue;
    if (/^ال[\u0600-\u06FF]{2,}$/.test(token)) {
      const withoutAl = token.slice(2);
      if (withoutAl.length >= 3) token = withoutAl;
    }
    if (STOP_WORDS.has(token)) continue;
    result.push(token);
  }
  return result;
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

const isNumericToken = (token) => /^[0-9]+$/.test(token);

// Two tokens match if identical, close by edit distance, or sound alike
// across Arabic/Latin transliteration. Numbers and short tokens: exact only.
function tokenMatches(inputToken, targetToken, maxEdits) {
  if (inputToken === targetToken) return 0;
  if (isNumericToken(inputToken) || isNumericToken(targetToken)) return null;
  if (Math.min(inputToken.length, targetToken.length) < 4) {
    // Short tokens may still match by sound across scripts
    // ("فيز" = FaZe, "ميسي" = Messi) — same-script short tokens stay exact.
    const a = soundKey(inputToken);
    const b = soundKey(targetToken);
    const arabic = /[\u0600-\u06FF]/;
    const crossScript = arabic.test(inputToken) !== arabic.test(targetToken);
    return crossScript && a.length >= 2 && a === b ? 0 : null;
  }
  const allowed = allowedDistance(inputToken, targetToken, maxEdits);
  const distance = levenshtein(inputToken, targetToken);
  if (distance <= allowed) return distance;
  const a = soundKey(inputToken);
  const b = soundKey(targetToken);
  const arabic = /[\u0600-\u06FF]/;
  const crossScript = arabic.test(inputToken) !== arabic.test(targetToken);
  if (a.length >= 3 && b.length >= 3) {
    if (a === b) return 0;
    if (Math.min(a.length, b.length) >= 5 && levenshtein(a, b) <= 1) return 1;
  }
  // Short sound keys still count across scripts ("ميسي" = Messi, ms = ms).
  if (crossScript && a.length >= 2 && a === b) return 0;
  // Meaningful partial: one token contains the other ("optic" in "optics",
  // "رياض" in "الرياض" after ال-stripping is already handled by coreTokens).
  const shorter = inputToken.length < targetToken.length ? inputToken : targetToken;
  const longer = shorter === inputToken ? targetToken : inputToken;
  if (shorter.length >= 4 && longer.includes(shorter)) return 1;
  return null;
}

function smartMatch(input, target, maxEdits) {
  const inputTokens = coreTokens(input);
  const targetTokens = coreTokens(target);
  if (!inputTokens.length || !targetTokens.length) return null;
  if (inputTokens.join(' ') === targetTokens.join(' ')) return { distance: 0 };
  // Whole-answer sound equality (covers transliteration of full names).
  const inputSound = inputTokens.map(soundKey).join('');
  const targetSound = targetTokens.map(soundKey).join('');
  if (inputSound.length >= 3 && inputSound === targetSound
    && !inputTokens.some(isNumericToken) && !targetTokens.some(isNumericToken)) {
    return { distance: 0 };
  }
  // Token matching: a guess counts when it matches the majority of the
  // answer's significant tokens, or the single significant token of a
  // multi-word name ("optic" for "OpTic Gaming" — gaming is a stop word,
  // so optic is the only core token; "اوبتيك" matches it by sound).
  const significant = targetTokens.filter((token) => token.length >= 3);
  if (!significant.length) return null;
  let matched = 0;
  let totalDistance = 0;
  const matchedTokens = [];
  for (const targetToken of significant) {
    let bestForToken = null;
    for (const inputToken of inputTokens) {
      const distance = tokenMatches(inputToken, targetToken, maxEdits);
      if (distance !== null && (bestForToken === null || distance < bestForToken)) {
        bestForToken = distance;
      }
    }
    if (bestForToken !== null) {
      matched += 1;
      totalDistance += bestForToken;
      matchedTokens.push(targetToken);
    }
  }
  if (matched === significant.length) return { distance: totalDistance };
  if (significant.length >= 2 && matched > significant.length / 2) {
    return { distance: totalDistance + 1 };
  }
  // A single distinctive name token counts on its own ("ronaldo" /
  // "رونالدو" for "Cristiano Ronaldo", "ميسي" for "Lionel Messi").
  if (inputTokens.length === 1 && matched === 1
    && (matchedTokens[0].length >= 5
      || matchedTokens[0] === significant[significant.length - 1])) {
    return { distance: totalDistance + 1 };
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
    if (inputSound.length >= 3 && inputSound === targetSound) score = Math.max(score, 0.95);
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
    const allowed = distance === 0 ? 0 : allowedDistance(input, target, form.maxEdits);
    if (distance <= allowed) {
      const candidate = {
        correct: true,
        reason: distance === 0 ? 'CORRECT_EXACT' : 'CORRECT_FUZZY',
        matchedAnswer: form.answer,
        distance,
      };
      if (!best || distance < best.distance) best = candidate;
    }
    const smart = smartMatch(input, target, form.maxEdits);
    if (smart) {
      const candidate = {
        correct: true,
        reason: 'CORRECT_SMART',
        matchedAnswer: form.answer,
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
