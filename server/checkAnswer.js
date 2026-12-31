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
  value = value.replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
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

function smartMatch(input, target, maxEdits) {
  const inputTokens = coreTokens(input);
  const targetTokens = coreTokens(target);
  if (!inputTokens.some((token) => token.length >= 4)) return null;
  if (!targetTokens.some((token) => token.length >= 4)) return null;
  if (inputTokens.join(' ') === targetTokens.join(' ')) return { distance: 0 };
  const firstCore = targetTokens.find((token) => token.length >= 4);
  if (!firstCore) return null;
  let best = null;
  for (const token of inputTokens) {
    if (token.length < 4) continue;
    if (token === firstCore) return { distance: 0 };
    const allowed = allowedDistance(token, firstCore, maxEdits);
    const distance = levenshtein(token, firstCore);
    if (distance <= allowed && (!best || distance < best.distance)) {
      best = { distance };
    }
  }
  return best;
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
  const exact = matches.filter((match) => match.distance === 0);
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
