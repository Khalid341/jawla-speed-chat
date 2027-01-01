import express from 'express';
import cors from 'cors';
import http from 'node:http';
import { randomInt, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Server } from 'socket.io';
import { answerSimilarity, checkAnswer, getTop5Slots, normalizeArabic } from './checkAnswer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const questions = JSON.parse(readFileSync(join(__dirname, 'questions.json'), 'utf8'));
const QUESTION_BY_ID = new Map(questions.map((question) => [question.id, question]));
const categoryLibrary = JSON.parse(readFileSync(join(__dirname, 'categories.json'), 'utf8'));
const CATEGORY_LIBRARY = categoryLibrary.categories;
const questionCategoryNames = new Set(questions.map((question) => question.category));
const CATEGORIES = [...new Set([
  ...CATEGORY_LIBRARY
    .filter((category) => questionCategoryNames.has(category.name))
    .map((category) => category.name),
  ...questions.map((question) => question.category),
])];
const DEFAULT_SETTINGS = {
  categories: [],
  questionDuration: 20,
  // Default: play the whole board (6 categories x 6 slots = 36). The round
  // never ends on a points threshold — only when the chosen question count
  // is done, the board is exhausted, or the host ends it manually. A host
  // who wants a shorter round lowers this in the lobby.
  questionCount: 36,
  antiSpam: { enabled: true, mode: 'cooldown', cooldownMs: 1000, maxAttempts: 3 },
  scoring: 'top3',
  manualQuestionIds: [],
};
const PORT = Number(process.env.PORT) || 3001;
const REVEAL_MS = 4000;
// When nobody got it right, the host gets longer to award closest answer.
const CLOSEST_REVEAL_MS = 15000;
const TOP5_STALL_MS = 60000;
const ROOM_TTL_MS = 30 * 60 * 1000;
const MAX_NAME = 24;
const MAX_ANSWER = 200;
// Played-question history the host's browser sends when creating a room, so
// questions don't repeat even after the old room is gone (rooms live only
// in server memory and Render restarts wipe them). Capped to keep the
// payload and the room's used-set bounded; oldest entries drop first.
const MAX_HISTORY_IDS = 12000;
const MAX_PLAYERS = 30;
const MAX_ROOMS = 500;
// Wrong guesses kept for "closest answer" — bounded so a spam flood with
// anti-spam off cannot grow server memory without limit.
const MAX_STORED_GUESSES = 1000;

const CLIENT_ORIGIN = process.env.CLIENT_URL || '*';
const app = express();
app.use(cors({ origin: CLIENT_ORIGIN, credentials: true }));
app.use(express.json());
// Bump on every server change so a stale deploy is visible at a glance:
// if /health has no `version`, Render is still running old code.
const SERVER_VERSION = '2027-01-01.11-smarter-verification';
app.get('/health', (_request, response) => {
  response.json({
    ok: true,
    version: SERVER_VERSION,
    features: ['host-controls', 'question-count', 'top5-split', 'private-wrong-guesses', 'smart-answer-matching', 'closest-answer-award', 'full-board-default', 'played-history', 'picture-images', 'audit-fixes', 'strict-smart-answers', 'huroof-letter', 'smarter-verification'],
  });
});
app.get('/api/categories', (_request, response) => {
  response.json({ categories: CATEGORIES, library: CATEGORY_LIBRARY });
});
app.get('/api/category-library', (_request, response) => {
  response.json({
    version: categoryLibrary.version,
    source: categoryLibrary.source,
    groups: categoryLibrary.groups,
    categories: CATEGORY_LIBRARY,
  });
});
app.get('/api/questions', (request, response) => {
  const category = typeof request.query.category === 'string' ? request.query.category.trim() : '';
  if (!category) {
    return response.status(400).json({ ok: false, error: { code: 'CATEGORY_REQUIRED', message: 'حدد الفئة' } });
  }
  if (!CATEGORIES.includes(category)) {
    return response.status(404).json({ ok: false, error: { code: 'CATEGORY_NOT_FOUND', message: 'الفئة غير موجودة' } });
  }
  const limit = Math.min(1000, Math.max(1, Number(request.query.limit) || 1000));
  const search = typeof request.query.search === 'string' ? request.query.search.trim().toLowerCase() : '';
  const all = questions.filter((question) => question.category === category);
  const filtered = search
    ? all.filter((question) => String(question.question || '').toLowerCase().includes(search))
    : all;
  return response.json({
    ok: true,
    category,
    total: all.length,
    questions: filtered.slice(0, limit).map(sanitizeQuestion),
  });
});

const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: { origin: CLIENT_ORIGIN, credentials: true },
  connectionStateRecovery: { maxDisconnectionDuration: 2 * 60 * 1000 },
});
const rooms = new Map();

const cleanName = (value) => [...(typeof value === 'string' ? value : '').trim().replace(/\s+/g, ' ')].slice(0, MAX_NAME).join('');
const nameKey = (value) => cleanName(value).toLowerCase();
const normalizeCode = (value) => String(value ?? '').trim().toUpperCase();
const ok = (data = {}) => ({ ok: true, ...data });
const fail = (code, message) => ({ ok: false, error: { code, message } });
const ackSafe = (ack, payload) => {
  if (typeof ack === 'function') ack(payload);
};

function shuffle(items) {
  const array = [...items];
  for (let index = array.length - 1; index > 0; index -= 1) {
    const randomIndex = randomInt(0, index + 1);
    [array[index], array[randomIndex]] = [array[randomIndex], array[index]];
  }
  return array;
}

function generateRoomCode() {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const code = `JWL-${randomInt(100, 1000)}`;
    if (!rooms.has(code)) return code;
  }
  throw new Error('No room code available');
}

function createPlayer(name, joinOrder) {
  return {
    id: randomUUID(),
    name,
    resumeToken: randomUUID(),
    score: 0,
    fastestWins: 0,
    top5Slots: 0,
    wonSlots: 0,
    connected: true,
    socketId: null,
    joinOrder,
  };
}

// Keep only real question ids from a client-sent played history.
function sanitizeHistoryIds(value) {
  if (!Array.isArray(value)) return [];
  const ids = [...new Set(value.slice(-MAX_HISTORY_IDS * 2).map(String))].filter((id) => QUESTION_BY_ID.has(id));
  return ids.slice(-MAX_HISTORY_IDS);
}

// Exact-content fingerprint: a few text questions exist twice under
// different ids (e.g. أكمل المثل), so id-only exclusion let the same
// question repeat. Image questions differ by image/answer, so generic
// prompts ("مين هذا اللاعب؟") stay distinct.
const contentKeyCache = new Map();
function contentKey(question) {
  let key = contentKeyCache.get(question.id);
  if (key) return key;
  const answer = getCanonicalAnswer(question);
  const answerText = Array.isArray(answer) ? answer.join('|') : String(answer ?? '');
  key = [question.category, normalizeArabic(question.question || ''), normalizeArabic(answerText), normalizeImageUrl(question) || ''].join('|');
  contentKeyCache.set(question.id, key);
  return key;
}

function createRoom(code, hostPlayer, playedQuestionIds = []) {
  return {
    code,
    hostId: hostPlayer.id,
    players: new Map([[hostPlayer.id, hostPlayer]]),
    settings: structuredClone(DEFAULT_SETTINGS),
    phase: 'lobby',
    round: 0,
    questionList: [],
    board: null,
    answeredCount: 0,
    current: null,
    // Seeded with the host browser's played history: those questions are
    // excluded in this room too, so losing the old room code (or a server
    // restart) doesn't make questions repeat. A category+points pool that
    // is fully exhausted resets itself in selectBoardQuestion.
    usedQuestionIds: new Set(playedQuestionIds),
    usedContentKeys: new Set(playedQuestionIds.map((id) => QUESTION_BY_ID.get(id)).filter(Boolean).map(contentKey)),
    revealTimer: null,
    timerToken: 0,
    createdAt: Date.now(),
    lastActivity: Date.now(),
  };
}

function publicPlayer(player) {
  return {
    id: player.id,
    name: player.name,
    score: player.score,
    fastestWins: player.fastestWins,
    top5Slots: player.top5Slots,
    wonSlots: player.wonSlots,
    connected: player.connected,
  };
}

function leaderboard(room) {
  return [...room.players.values()]
    .filter((player) => !player.spectator)
    .sort((a, b) => b.score - a.score
      || b.fastestWins - a.fastestWins
      || b.wonSlots - a.wonSlots
      || a.joinOrder - b.joinOrder)
    .map((player, index) => ({ ...publicPlayer(player), rank: index + 1 }));
}

// Top 5: the five slots split the board slot value equally, so together
// they pay roughly the slot's points (e.g. a 200 slot pays 40 per entry).
function top5SlotPoints(question) {
  return Math.round((Number(question.points) || 0) / 5);
}

// Picture questions: 626 imageUrls in the data are relative ("img/…") and
// only exist on jawlagame.com — sent as-is they resolve against the Vercel
// client, which returns the SPA's HTML instead of an image, so the picture
// never shows. Absolutize them. The 139 "حروف" images
// (jawlagame.com/huroof/*.webp) are gone from the source (404); those
// questions are served with a self-rendered answer-letter tile instead
// (see answerLetter below), so no external image is needed.
function normalizeImageUrl(question) {
  const url = typeof question.imageUrl === 'string' ? question.imageUrl.trim() : '';
  if (!url) return null;
  if (url.includes('jawlagame.com/huroof/')) return null;
  if (url.startsWith('img/')) return `https://jawlagame.com/${url}`;
  return url;
}

// "حروف" categories are letter-prompt questions: the player must see the
// first letter of the answer. The data's filename sequence confirms the
// intended letter is the first letter of the primary accepted answer as
// written — including «ا» for answers starting with «ال» (المشتري، الخرطوم
// sit in the ا group) and hamza forms as written (آسيا، أسد). Only the
// letter leaves the server; the rest of the answer stays hidden.
function answerLetter(question) {
  if (!String(question.category || '').includes('حروف')) return null;
  const answer = Array.isArray(question.acceptedAnswers) ? question.acceptedAnswers[0] : question.answer;
  if (typeof answer !== 'string') return null;
  const match = answer.replace(/[ً-ٰٟ]/g, '').match(/[ء-يٮ-ۓ]/);
  return match ? match[0] : null;
}

function sanitizeQuestion(question) {
  const letter = answerLetter(question);
  const imageUrl = !letter && question.type === 'image' ? normalizeImageUrl(question) : null;
  const result = {
    id: question.id,
    category: question.category,
    type: letter ? 'letter' : question.type === 'image' && !imageUrl ? 'text' : question.type,
    points: question.points,
    question: question.question,
  };
  if (letter) result.answerLetter = letter;
  if (imageUrl) result.imageUrl = imageUrl;
  if (question.type === 'top5') {
    result.slotCount = 5;
    result.slotPoints = Array(5).fill(top5SlotPoints(question));
  }
  return result;
}

// How many questions this round actually runs: the host's chosen count,
// capped by the 36 board slots.
function roundQuestionTotal(room) {
  const boardSize = Array.isArray(room.board) ? room.board.length : 36;
  const chosen = Number(room.settings.questionCount) || boardSize;
  return Math.max(1, Math.min(chosen, boardSize));
}

function getCanonicalAnswer(question) {
  if (question.type === 'top5') return getTop5Slots(question).map((slot) => slot.acceptedAnswers[0] ?? null);
  return question.answer ?? question.acceptedAnswers?.[0] ?? null;
}

function roomState(room) {
  const current = room.current;
  const top5 = current && current.question.type === 'top5'
    ? {
      found: [...current.top5Found].map((slotIndex) => {
        const winner = current.top5Winners.get(slotIndex);
        return {
          slotIndex,
          rank: slotIndex + 1,
          points: top5SlotPoints(current.question),
          playerId: winner?.playerId ?? null,
          name: winner?.name ?? null,
          responseMs: winner?.responseMs ?? null,
        };
      }),
    }
    : null;
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    settings: room.settings,
    round: room.round,
    players: leaderboard(room),
    leaderboard: leaderboard(room),
    question: current ? sanitizeQuestion(current.question) : null,
    questionIndex: current ? current.index : null,
    questionTotal: room.board ? roundQuestionTotal(room) : room.questionList.length,
    board: room.board,
    timing: current ? { serverNow: Date.now(), startedAt: current.startedAt, endsAt: current.endsAt, duration: current.durationMs } : null,
    reveal: room.phase === 'reveal' && current?.reveal ? current.reveal : null,
    top5,
  };
}

function emitRoom(room, event, payload) {
  io.to(room.code).emit(event, payload);
}

function bindSocket(socket, room, player) {
  // Same player resuming in a second tab/socket: the old socket must not
  // keep acting as the player (both could answer / use host controls).
  if (player.socketId && player.socketId !== socket.id) {
    const previous = io.sockets.sockets.get(player.socketId);
    if (previous) {
      previous.emit('session:replaced', { message: 'فتحت اللعبة في نافذة ثانية — هذي النافذة توقفت' });
      previous.disconnect(true);
    }
  }
  socket.data.roomCode = room.code;
  socket.data.playerId = player.id;
  player.left = false;
  player.socketId = socket.id;
  player.connected = true;
  socket.join(room.code);
  const host = room.players.get(room.hostId);
  if (!host || !host.connected) migrateHost(room);
}

function migrateHost(room) {
  const candidates = [...room.players.values()]
    .filter((player) => player.connected)
    .sort((a, b) => a.joinOrder - b.joinOrder);
  if (!candidates.length) return;
  if (candidates[0].id === room.hostId) return;
  room.hostId = candidates[0].id;
  emitRoom(room, 'room:hostChanged', { hostId: room.hostId });
}

function detachSocket(socket, { explicit = false } = {}) {
  const oldCode = socket.data?.roomCode;
  const oldId = socket.data?.playerId;
  if (!oldCode) return;
  const oldRoom = rooms.get(oldCode);
  if (oldRoom) {
    const player = oldRoom.players.get(oldId);
    if (player && player.socketId === socket.id) {
      player.connected = false;
      player.socketId = null;
      // Leaving on purpose removes the player entirely, so the name is
      // free again and no ghost blocks rejoining with the same name
      // (disconnects still keep the record for resume). Finished rooms
      // keep the player so final standings don't change for everyone.
      if (explicit && oldRoom.phase !== 'finished') oldRoom.players.delete(player.id);
      else if (explicit) player.left = true; // finished: keep standings, drop on rematch/lobby
      if (oldRoom.hostId === player.id) migrateHost(oldRoom);
      oldRoom.lastActivity = Date.now();
      emitRoom(oldRoom, 'room:state', roomState(oldRoom));
      maybeEndIfAllAnswered(oldRoom);
    }
  }
  socket.leave(oldCode);
  delete socket.data.roomCode;
  delete socket.data.playerId;
}

function pickQuestions(room) {
  const categories = room.settings.categories;
  const manualIds = Array.isArray(room.settings.manualQuestionIds) ? room.settings.manualQuestionIds : [];
  if (!manualIds.length) return [];
  return manualIds
    .map((id) => QUESTION_BY_ID.get(id))
    .filter((question) => question && categories.includes(question.category));
}

function clearRevealTimer(room) {
  if (room.revealTimer) {
    clearTimeout(room.revealTimer);
    room.revealTimer = null;
  }
}

function scheduleQuestionTimeout(room) {
  const current = room.current;
  if (!current) return;
  clearTimeout(current.timer);
  const token = current.token;
  const remaining = Math.max(0, current.deadlineMono - performance.now());
  current.timer = setTimeout(() => {
    if (room.current !== current || current.token !== token || room.phase !== 'question') return;
    endQuestion(room, 'timeout');
  }, remaining);
  current.timer.unref?.();
}

// Best wrong guesses for "closest answer": one entry per player (their
// most similar guess), ranked by similarity. Only meaningful when nobody
// answered correctly; Top 5 is excluded (slots are awarded individually).
function closestGuesses(current) {
  if (!current || current.question.type === 'top5') return [];
  if (current.correctRanks.length > 0) return [];
  const bestByPlayer = new Map();
  for (const guess of current.guesses || []) {
    const previous = bestByPlayer.get(guess.playerId);
    if (!previous || guess.similarity > previous.similarity) {
      bestByPlayer.set(guess.playerId, guess);
    }
  }
  return [...bestByPlayer.values()]
    .filter((guess) => guess.similarity >= 0.3)
    .sort((a, b) => b.similarity - a.similarity || a.ts - b.ts)
    .slice(0, 3)
    .map((guess) => ({
      playerId: guess.playerId,
      name: guess.name,
      text: guess.text,
      similarity: guess.similarity,
      similarityPercent: Math.round(guess.similarity * 100),
      points: Number(current.question.points) || 0,
    }));
}

function scheduleRevealAdvance(room, current, delayMs) {
  clearRevealTimer(room);
  const token = current.token;
  room.revealTimer = setTimeout(() => {
    if (room.current !== current || current.token !== token || room.phase !== 'reveal') return;
    room.revealTimer = null;
    const hasUnusedSlot = Array.isArray(room.board) && room.board.some((slot) => !slot.used);
    // The ONLY automatic round end: chosen question count done (default is
    // the full 36-slot board) or no slots left. Score never ends a round.
    const reachedQuestionCount = room.answeredCount >= roundQuestionTotal(room);
    if (hasUnusedSlot && !reachedQuestionCount) {
      room.current = null;
      room.phase = 'board';
      emitRoom(room, 'room:state', roomState(room));
    } else {
      finishGame(room);
    }
  }, delayMs);
  room.revealTimer.unref?.();
}

// In top3 scoring the question ends early once every CONNECTED player has
// answered correctly. Disconnected/left players must not hold the round
// hostage until the timer expires (checked on answer and on disconnect).
function maybeEndIfAllAnswered(room) {
  const current = room.current;
  if (!current || current.ended || room.phase !== 'question') return;
  if (current.question.type === 'top5') return;
  if ((room.settings.scoring || 'top3') === 'first') return;
  const connected = [...room.players.values()].filter((player) => player.connected).length;
  if (connected > 0 && current.correctRanks.length >= connected) {
    endQuestion(room, 'allAnswered');
  }
}

function endQuestion(room, reason) {
  const current = room.current;
  if (!current || current.ended) return;
  current.ended = true;
  clearTimeout(current.timer);
  current.timer = null;
  room.phase = 'reveal';
  const question = current.question;
  // A host skip moves on without showing the answer; every other ending
  // (timeout, reveal, correct answers) shows it — for Top 5 that means all
  // five entries, including the ones nobody found.
  const hideAnswer = reason === 'skipped';
  const reveal = {
    questionId: question.id,
    reason,
    answer: hideAnswer ? null : getCanonicalAnswer(question),
    publicAlternatives: hideAnswer || !Array.isArray(question.publicAlternatives) ? [] : question.publicAlternatives,
    clarification: hideAnswer ? null : question.clarification ?? null,
    slots: question.type === 'top5'
      ? getTop5Slots(question).map((slot, slotIndex) => {
        const winner = current.top5Winners.get(slotIndex);
        return {
          slotIndex,
          rank: slot.rank,
          points: top5SlotPoints(question),
          answer: hideAnswer ? null : slot.acceptedAnswers[0] ?? null,
          wonBy: winner
            ? { playerId: winner.playerId, name: winner.name, responseMs: winner.responseMs }
            : null,
        };
      })
      : undefined,
    winners: [...current.correctRanks],
    // Closest wrong guesses the host may award points to (empty when
    // someone answered correctly, on skip, or for Top 5).
    closest: hideAnswer ? [] : closestGuesses(current),
    closestAwarded: current.closestAwarded || null,
    leaderboard: leaderboard(room),
  };
  current.reveal = reveal;
  emitRoom(room, 'question:ended', reveal);
  emitRoom(room, 'room:state', roomState(room));
  scheduleRevealAdvance(
    room,
    current,
    reveal.closest.length > 0 ? CLOSEST_REVEAL_MS : REVEAL_MS,
  );
}

function startQuestion(room, question) {
  clearRevealTimer(room);
  if (room.current?.timer) clearTimeout(room.current.timer);
  room.usedQuestionIds.add(question.id);
  room.usedContentKeys.add(contentKey(question));
  room.phase = 'question';
  const now = Date.now();
  const mono = performance.now();
  const questionDuration = Number(room.settings.questionDuration ?? room.settings.duration ?? 20);
  const durationMs = questionDuration * 1000;
  const endsAt = now + durationMs;
  const deadlineMono = mono + durationMs;
  room.current = {
    question,
    index: Math.max(0, room.answeredCount - 1),
    startedAt: now,
    startedAtMono: mono,
    endsAt,
    durationMs,
    deadlineMono,
    timer: null,
    token: ++room.timerToken,
    answers: new Map(),
    seenClientIds: new Map(),
    correctRanks: [],
    guesses: [],
    closestAwarded: null,
    reveal: null,
    top5Found: new Set(),
    top5Winners: new Map(),
    ended: false,
  };
  scheduleQuestionTimeout(room);
  emitRoom(room, 'question:started', {
    question: sanitizeQuestion(question),
    index: room.current.index,
    total: room.board ? roundQuestionTotal(room) : 0,
    serverNow: now,
    startedAt: now,
    endsAt,
    duration: durationMs,
  });
  emitRoom(room, 'room:state', roomState(room));
}

function selectBoardQuestion(room, category, points, side) {
  if (!Array.isArray(room.board)) return fail('NO_BOARD', 'لا توجد لوحة أسئلة');
  const slot = room.board.find((item) => (
    item.category === category && item.points === points && item.side === side && !item.used
  ));
  if (!slot) return fail('SLOT_UNAVAILABLE', 'هذا السؤال مستخدم بالفعل');
  // Top-5 categories also hold 500-point questions (147 of them) that no
  // board tile could ever serve; include them in every tier's pool and
  // serve at the slot's points (below).
  let pool = questions.filter((question) => question.category === category
    && (question.points === points || (question.type === 'top5' && question.points === 500)));
  if (!pool.length) pool = questions.filter((question) => question.category === category);
  let available = pool.filter((question) => !room.usedQuestionIds.has(question.id)
    && !room.usedContentKeys.has(contentKey(question)));
  if (!available.length) {
    // Whole pool already played: reset just this category+points pool so
    // the game can continue, and tell clients to drop these ids from
    // their local played history (the question about to be served is
    // re-added by question:started).
    for (const question of pool) { room.usedQuestionIds.delete(question.id); room.usedContentKeys.delete(contentKey(question)); }
    available = pool;
    emitRoom(room, 'questions:poolReset', { questionIds: pool.map((question) => question.id) });
  }
  if (!available.length) return fail('NO_QUESTIONS', 'لا توجد أسئلة متاحة لهذه الفئة');
  const picked = available[randomInt(0, available.length)];
  // A category missing this points tier (e.g. لوحة المباراة only has 600s)
  // falls back to its whole pool — serve it at the SLOT's points so a 200
  // tile never pays 600.
  const question = picked.points === points ? picked : { ...picked, points };
  slot.used = true;
  room.answeredCount += 1;
  startQuestion(room, question);
  return ok({ started: true });
}

function finishGame(room) {
  clearRevealTimer(room);
  if (room.current?.timer) clearTimeout(room.current.timer);
  room.current = null;
  room.questionList = [];
  room.phase = 'finished';
  room.lastActivity = Date.now();
  emitRoom(room, 'game:finished', {
    round: room.round,
    leaderboard: leaderboard(room),
    standings: leaderboard(room),
  });
  emitRoom(room, 'room:state', roomState(room));
}

function startGame(room) {
  clearRevealTimer(room);
  if (room.current?.timer) clearTimeout(room.current.timer);
  if (room.settings.categories.length !== 6) return false;
  room.round += 1;
  room.questionList = [];
  room.board = [];
  for (const category of room.settings.categories) {
    for (const points of [200, 400, 600]) {
      for (const side of ['right', 'left']) {
        room.board.push({ category, points, side, used: false });
      }
    }
  }
  room.answeredCount = 0;
  for (const player of [...room.players.values()]) {
    if (player.left) { room.players.delete(player.id); continue; }
    if (!player.spectator) {
      player.score = 0;
      player.fastestWins = 0;
      player.top5Slots = 0;
      player.wonSlots = 0;
    }
  }
  room.current = null;
  room.phase = 'board';
  emitRoom(room, 'game:started', {
    round: room.round,
    questionCount: roundQuestionTotal(room),
    categories: room.settings.categories,
  });
  emitRoom(room, 'room:state', roomState(room));
  return true;
}

function requireHost(socket, ack) {
  const room = rooms.get(socket.data?.roomCode);
  if (!room) {
    ackSafe(ack, fail('ROOM_NOT_FOUND', 'الغرفة غير موجودة'));
    return null;
  }
  if (room.hostId !== socket.data?.playerId) {
    ackSafe(ack, fail('NOT_HOST', 'المضيف فقط'));
    return null;
  }
  return room;
}

function applySettings(room, payload) {
  const input = payload && typeof payload === 'object' ? payload : {};
  const next = structuredClone(room.settings);
  if (input.randomCategories === true || input.random === true) {
    next.categories = shuffle(CATEGORIES).slice(0, 6);
    if (Array.isArray(next.manualQuestionIds)) {
      next.manualQuestionIds = next.manualQuestionIds.filter((id) => {
        const question = QUESTION_BY_ID.get(id);
        return question && next.categories.includes(question.category);
      });
    }
  }
  if (input.categories !== undefined) {
    const categories = Array.isArray(input.categories) && input.categories.length <= 6
      ? [...new Set(input.categories.map(String))] : null;
    if (!categories || categories.length > 6 || !categories.every((category) => CATEGORIES.includes(category))) {
      return fail('INVALID_CATEGORIES', 'اختر حتى 6 فئات صحيحة');
    }
    next.categories = categories;
    if (Array.isArray(next.manualQuestionIds)) {
      next.manualQuestionIds = next.manualQuestionIds.filter((id) => {
        const question = QUESTION_BY_ID.get(id);
        return question && categories.includes(question.category);
      });
    }
  }
  if (input.questionDuration !== undefined || input.duration !== undefined) {
    const duration = Number(input.questionDuration ?? input.duration);
    if (![10, 20, 30].includes(duration)) {
      return fail('INVALID_DURATION', 'المدة يجب أن تكون 10 أو 20 أو 30 ثانية');
    }
    next.questionDuration = duration;
    delete next.duration;
  }
  if (input.questionCount !== undefined) {
    const count = Number(input.questionCount);
    if (!Number.isInteger(count) || count < 6 || count > 36) return fail('INVALID_QUESTION_COUNT', 'عدد الأسئلة من 6 إلى 36');
    next.questionCount = count;
  }
  if (input.scoring !== undefined) {
    const scoring = String(input.scoring);
    if (['first', 'first-only', 'firstOnly'].includes(scoring)) next.scoring = 'first';
    else if (['top3', 'top-three', 'topThree', 'top_three'].includes(scoring)) next.scoring = 'top3';
    else return fail('INVALID_SCORING', 'نظام النقاط غير صحيح');
  }
  if (input.antiSpam === false) {
    next.antiSpam = { ...next.antiSpam, enabled: false };
  } else if (input.antiSpam && typeof input.antiSpam === 'object') {
    const antiSpam = input.antiSpam;
    next.antiSpam = {
      enabled: antiSpam.enabled !== false,
      mode: antiSpam.mode === 'maxAttempts' || antiSpam.mode === 'attempts' ? 'maxAttempts' : 'cooldown',
      cooldownMs: Math.max(0, Math.min(5000, Number.isFinite(Number(antiSpam.cooldownMs)) ? Number(antiSpam.cooldownMs) : 1000)),
      maxAttempts: Math.max(1, Math.min(20, Number.isFinite(Number(antiSpam.maxAttempts)) ? Number(antiSpam.maxAttempts) : 3)),
    };
  }
  if (input.manualQuestionIds !== undefined) {
    if (!Array.isArray(input.manualQuestionIds)) {
      return fail('INVALID_QUESTIONS', 'قائمة الأسئلة غير صحيحة');
    }
    if (input.manualQuestionIds.length > 30) {
      return fail('INVALID_QUESTIONS', 'اختر 30 سؤالًا كحد أقصى');
    }
    const ids = [...new Set(input.manualQuestionIds.map(String))];
    if (ids.length > 30) {
      return fail('INVALID_QUESTIONS', 'اختر 30 سؤالًا كحد أقصى');
    }
    const invalid = ids.some((id) => {
      const question = QUESTION_BY_ID.get(id);
      return !question || !next.categories.includes(question.category);
    });
    if (invalid) {
      return fail('INVALID_QUESTIONS', 'اختر أسئلة من الفئات المحددة');
    }
    next.manualQuestionIds = ids;
  }
  return ok({ settings: next });
}

io.on('connection', (socket) => {
  // Brute-forcing 3-digit room codes / spamming room creation: cap
  // create+join attempts per connection.
  const authAttempts = [];
  const authRateLimited = () => {
    const now = Date.now();
    while (authAttempts.length && now - authAttempts[0] > 60000) authAttempts.shift();
    authAttempts.push(now);
    return authAttempts.length > 20;
  };
  socket.on('room:create', (payload, ack) => {
    if (authRateLimited()) return ackSafe(ack, fail('RATE_LIMITED', 'محاولات كثيرة — انتظر دقيقة وحاول مرة ثانية'));
    if (rooms.size >= MAX_ROOMS) return ackSafe(ack, fail('SERVER_BUSY', 'السيرفر مشغول الحين، حاول بعد شوي'));
    const name = cleanName(payload?.displayName ?? payload?.name);
    if (!name) return ackSafe(ack, fail('INVALID_NAME', 'أدخل اسمًا صحيحًا'));
    detachSocket(socket, { explicit: true });
    const code = generateRoomCode();
    const hostPlayer = createPlayer(name, 1);
    const playedQuestionIds = sanitizeHistoryIds(payload?.playedQuestionIds);
    const room = createRoom(code, hostPlayer, playedQuestionIds);
    rooms.set(code, room);
    bindSocket(socket, room, hostPlayer);
    const state = roomState(room);
    ackSafe(ack, ok({
      roomCode: code,
      inviteLink: `/?room=${code}`,
      excludedQuestions: playedQuestionIds.length,
      playerId: hostPlayer.id,
      resumeToken: hostPlayer.resumeToken,
      room: state,
      roomState: state,
    }));
    emitRoom(room, 'room:state', state);
  });

  socket.on('room:join', (payload, ack) => {
    if (authRateLimited()) return ackSafe(ack, fail('RATE_LIMITED', 'محاولات كثيرة — انتظر دقيقة وحاول مرة ثانية'));
    const code = normalizeCode(payload?.roomCode ?? payload?.code);
    const room = rooms.get(code);
    if (!room) return ackSafe(ack, fail('ROOM_NOT_FOUND', 'الغرفة غير موجودة'));
    const token = payload?.resumeToken;
    if (token) {
      const existing = [...room.players.values()].find((player) => player.resumeToken === token);
      if (existing) {
        if (socket.data?.roomCode && socket.data.roomCode !== room.code) detachSocket(socket, { explicit: true });
        bindSocket(socket, room, existing);
        room.lastActivity = Date.now();
        const state = roomState(room);
        ackSafe(ack, ok({
          roomCode: room.code,
          inviteLink: `/?room=${room.code}`,
          playerId: existing.id,
          resumeToken: existing.resumeToken,
          room: state,
          roomState: state,
          resumed: true,
        }));
        emitRoom(room, 'room:state', state);
        return;
      }
    }
    // Late joiners are welcome mid-round (score starts at 0, they play
    // from the current question on) — friends arriving late used to be
    // locked out until the round ended.
    if (room.players.size >= MAX_PLAYERS) return ackSafe(ack, fail('ROOM_FULL', 'الغرفة ممتلئة'));
    const name = cleanName(payload?.displayName ?? payload?.name);
    if (!name) return ackSafe(ack, fail('INVALID_NAME', 'أدخل اسمًا صحيحًا'));
    const key = nameKey(name);
    if ([...room.players.values()].some((player) => !player.left && nameKey(player.name) === key)) {
      return ackSafe(ack, fail('NAME_TAKEN', 'الاسم مستخدم'));
    }
    detachSocket(socket, { explicit: true });
    const player = createPlayer(name, Math.max(0, ...[...room.players.values()].map((p) => p.joinOrder)) + 1);
    room.players.set(player.id, player);
    bindSocket(socket, room, player);
    room.lastActivity = Date.now();
    const state = roomState(room);
    ackSafe(ack, ok({
      roomCode: room.code,
      inviteLink: `/?room=${room.code}`,
      playerId: player.id,
      resumeToken: player.resumeToken,
      room: state,
      roomState: state,
    }));
    emitRoom(room, 'room:state', state);
  });

  socket.on('room:settings:update', (payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    if (room.phase !== 'lobby') return ackSafe(ack, fail('INVALID_PHASE', 'يمكن تعديل الإعدادات في اللوبي فقط'));
    const result = applySettings(room, payload);
    if (!result.ok) return ackSafe(ack, result);
    room.settings = result.settings;
    room.lastActivity = Date.now();
    ackSafe(ack, ok({ settings: room.settings, room: roomState(room) }));
    emitRoom(room, 'room:state', roomState(room));
  });

  socket.on('room:categories:update', (payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    if (room.phase !== 'lobby') return ackSafe(ack, fail('INVALID_PHASE', 'يمكن تعديل الفئات في اللوبي فقط'));
    const result = applySettings(room, payload);
    if (!result.ok) return ackSafe(ack, result);
    room.settings = result.settings;
    room.lastActivity = Date.now();
    ackSafe(ack, ok({ categories: room.settings.categories, room: roomState(room) }));
    emitRoom(room, 'room:state', roomState(room));
  });

  socket.on('game:start', (_payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    if (room.phase !== 'lobby') return ackSafe(ack, fail('INVALID_PHASE', 'لا يمكن بدء اللعبة الآن'));
    if (room.settings.categories.length !== 6) return ackSafe(ack, fail('INVALID_CATEGORIES', 'اختر 6 فئات'));
    const started = startGame(room);
    if (!started) return ackSafe(ack, fail('NO_QUESTIONS', 'لا توجد أسئلة متاحة'));
    ackSafe(ack, ok({ round: room.round }));
  });

  socket.on('game:select', (payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    if (room.phase !== 'board') return ackSafe(ack, fail('INVALID_PHASE', 'اختر السؤال من اللوحة بعد انتهاء السؤال الحالي'));
    const category = typeof payload?.category === 'string' ? payload.category : '';
    const points = Number(payload?.points);
    const side = payload?.side === 'left' ? 'left' : payload?.side === 'right' ? 'right' : null;
    if (!room.settings.categories.includes(category) || ![200, 400, 600].includes(points) || !side) {
      return ackSafe(ack, fail('INVALID_SELECTION', 'اختر فئة ونقاطًا صحيحة'));
    }
    const result = selectBoardQuestion(room, category, points, side);
    if (!result.ok) return ackSafe(ack, result);
    ackSafe(ack, ok({ started: true }));
  });

  // Host controls during play (host-only, enforced by requireHost).
  socket.on('game:skip', (_payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    if (room.phase !== 'question' || !room.current) return ackSafe(ack, fail('INVALID_PHASE', 'لا يوجد سؤال جارٍ لتخطيه'));
    endQuestion(room, 'skipped');
    ackSafe(ack, ok({ skipped: true }));
  });

  socket.on('game:reveal', (_payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    if (room.phase !== 'question' || !room.current) return ackSafe(ack, fail('INVALID_PHASE', 'لا يوجد سؤال جارٍ لإظهار إجابته'));
    endQuestion(room, 'revealed');
    ackSafe(ack, ok({ revealed: true }));
  });

  // Host awards the slot points to the closest wrong guess (reveal phase,
  // nobody answered correctly, once per question, non-Top-5 only).
  socket.on('game:awardClosest', (payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    const current = room.current;
    if (room.phase !== 'reveal' || !current) {
      return ackSafe(ack, fail('INVALID_PHASE', 'حساب أقرب إجابة متاح بعد انتهاء السؤال'));
    }
    if (current.closestAwarded) {
      return ackSafe(ack, fail('ALREADY_AWARDED', 'انحسبت النقاط لأقرب إجابة خلاص'));
    }
    const candidates = closestGuesses(current);
    const target = payload?.playerId
      ? candidates.find((guess) => guess.playerId === payload.playerId)
      : candidates[0];
    if (!target) {
      return ackSafe(ack, fail('NO_CLOSEST', 'ما فيه إجابة قريبة تنحسب لها النقاط'));
    }
    const player = room.players.get(target.playerId);
    if (!player) return ackSafe(ack, fail('NOT_IN_ROOM', 'اللاعب غير موجود'));
    const points = Number(current.question.points) || 0;
    player.score += points;
    player.wonSlots += 1;
    current.closestAwarded = {
      playerId: player.id,
      name: player.name,
      text: target.text,
      similarityPercent: target.similarityPercent,
      points,
    };
    current.correctRanks.push({
      playerId: player.id,
      name: player.name,
      rank: 1,
      points,
      responseMs: null,
      closest: true,
    });
    if (current.reveal) {
      current.reveal.closestAwarded = current.closestAwarded;
      current.reveal.winners = [...current.correctRanks];
      current.reveal.leaderboard = leaderboard(room);
    }
    emitRoom(room, 'question:closestAwarded', {
      ...current.closestAwarded,
      leaderboard: leaderboard(room),
    });
    emitRoom(room, 'leaderboard:updated', { leaderboard: leaderboard(room) });
    emitRoom(room, 'room:state', roomState(room));
    // Decision made — move on sooner instead of waiting out the long reveal.
    scheduleRevealAdvance(room, current, 2500);
    ackSafe(ack, ok({ awarded: true, ...current.closestAwarded }));
  });

  socket.on('game:end', (_payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    if (!['board', 'question', 'reveal'].includes(room.phase)) return ackSafe(ack, fail('INVALID_PHASE', 'لا توجد جولة جارية لإنهائها'));
    finishGame(room);
    ackSafe(ack, ok({ ended: true }));
  });

  socket.on('game:rematch', (_payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    if (room.phase !== 'finished') return ackSafe(ack, fail('INVALID_PHASE', 'إعادة الجولة متاحة بعد انتهاء الجولة'));
    const started = startGame(room);
    if (!started) return ackSafe(ack, fail('NO_QUESTIONS', 'لا توجد أسئلة متاحة'));
    ackSafe(ack, ok({ round: room.round }));
  });

  // Back to the lobby after results so the host can change categories
  // without everyone leaving and rejoining a new room.
  socket.on('game:lobby', (_payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    if (room.phase !== 'finished') return ackSafe(ack, fail('INVALID_PHASE', 'الرجوع للوبي متاح بعد انتهاء الجولة'));
    clearRevealTimer(room);
    if (room.current?.timer) clearTimeout(room.current.timer);
    room.current = null;
    room.board = null;
    room.questionList = [];
    room.answeredCount = 0;
    for (const player of [...room.players.values()]) {
      if (player.left) room.players.delete(player.id);
    }
    room.phase = 'lobby';
    room.lastActivity = Date.now();
    emitRoom(room, 'room:state', roomState(room));
    ackSafe(ack, ok({ lobby: true }));
  });

  socket.on('clock:sync', (payload, ack) => {
    ackSafe(ack, ok({ serverNow: Date.now(), clientSentAt: Number(payload?.clientSentAt) || null }));
  });

  socket.on('chat:send', (payload, ack) => {
    const room = rooms.get(socket.data?.roomCode);
    if (!room) return ackSafe(ack, fail('ROOM_NOT_FOUND', 'الغرفة غير موجودة'));
    const player = room.players.get(socket.data?.playerId);
    if (!player) return ackSafe(ack, fail('NOT_IN_ROOM', 'أنت لست في الغرفة'));
    room.lastActivity = Date.now();
    const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
    if (!text) return ackSafe(ack, fail('EMPTY_ANSWER', 'اكتب إجابة'));
    if (text.length > MAX_ANSWER) return ackSafe(ack, fail('ANSWER_TOO_LONG', 'الإجابة طويلة'));
    const current = room.current;
    if (room.phase !== 'question' || !current || current.ended) {
      return ackSafe(ack, fail('QUESTION_CLOSED', 'السؤال مغلق'));
    }
    if (payload?.questionId && payload.questionId !== current.question.id) {
      return ackSafe(ack, fail('STALE_QUESTION', 'سؤال قديم'));
    }
    // The timer callback can lag under load; an answer after the deadline
    // must not count even if the reveal has not fired yet.
    if (performance.now() > current.deadlineMono) {
      endQuestion(room, 'timeout');
      return ackSafe(ack, fail('QUESTION_CLOSED', 'انتهى وقت السؤال'));
    }
    // One correct answer per player per question (non-Top-5): without this
    // a fast player could re-send the answer and farm ranks 1+2+3 alone.
    if (current.question.type !== 'top5'
      && current.correctRanks.some((entry) => entry.playerId === player.id)) {
      return ackSafe(ack, fail('ALREADY_CORRECT', 'جاوبت صح خلاص — انتظر بقية اللاعبين'));
    }
    const clientMessageId = typeof payload?.clientMessageId === 'string' ? payload.clientMessageId : null;
    if (clientMessageId) {
      const key = `${player.id}:${clientMessageId}`;
      if (current.seenClientIds.has(key)) {
        return ackSafe(ack, ok({ received: true, duplicate: true, messageId: current.seenClientIds.get(key) }));
      }
    }
    const antiSpam = room.settings.antiSpam;
    const now = Date.now();
    const mono = performance.now();
    let stats = current.answers.get(player.id);
    if (!stats) {
      stats = { count: 0, lastAt: 0 };
      current.answers.set(player.id, stats);
    }
    // Hard floor even with anti-spam off, so one client cannot flood the
    // server with similarity checks.
    if (stats.lastAt && now - stats.lastAt < 120) {
      return ackSafe(ack, fail('RATE_LIMITED', 'انتظر قليلاً قبل المحاولة التالية'));
    }
    if (antiSpam?.enabled) {
      if (antiSpam.mode === 'cooldown') {
        const cooldownMs = Number(antiSpam.cooldownMs) || 1000;
        if (stats.lastAt && now - stats.lastAt < cooldownMs) {
          return ackSafe(ack, fail('RATE_LIMITED', 'انتظر قليلاً قبل المحاولة التالية'));
        }
      } else if (antiSpam.mode === 'maxAttempts') {
        const maxAttempts = Number(antiSpam.maxAttempts) || 3;
        if (stats.count >= maxAttempts) {
          return ackSafe(ack, fail('ATTEMPTS_EXHAUSTED', 'انتهت محاولاتك لهذا السؤال'));
        }
      }
    }
    stats.count += 1;
    stats.lastAt = now;
    const messageId = randomUUID();
    if (clientMessageId) current.seenClientIds.set(`${player.id}:${clientMessageId}`, messageId);
    const question = current.question;
    const result = checkAnswer(text, question);
    let isCorrect = result.correct;
    let slotIndex = typeof result.slotIndex === 'number' ? result.slotIndex : null;
    if (question.type === 'top5') {
      if (isCorrect && (slotIndex === null || current.top5Found.has(slotIndex))) {
        isCorrect = false;
      }
    }
    const responseMs = Math.max(0, Math.round((mono - current.startedAtMono) * 100) / 100);
    // Decide the final verdict before broadcasting: in top3 scoring a 4th
    // correct answer earns nothing and counts as a wrong guess.
    const scoring = room.settings.scoring || 'top3';
    if (isCorrect && question.type !== 'top5' && scoring !== 'first'
      && current.correctRanks.length >= 3) {
      isCorrect = false;
    }
    const chatMessage = {
      messageId,
      clientMessageId,
      playerId: player.id,
      name: player.name,
      text,
      ts: now,
      verdict: isCorrect ? 'correct' : 'wrong',
      private: !isCorrect,
    };
    // Correct answers are public; wrong guesses go only to the guesser so
    // nobody can brute-force or learn from other players' eliminations.
    if (isCorrect) emitRoom(room, 'chat:message', chatMessage);
    else socket.emit('chat:message', chatMessage);

    if (!isCorrect) {
      // Remember wrong guesses (with similarity) for "closest answer".
      if (current.guesses.length < MAX_STORED_GUESSES) current.guesses.push({
        playerId: player.id,
        name: player.name,
        text,
        similarity: answerSimilarity(text, question),
        ts: now,
      });
      return ackSafe(ack, ok({ received: true, messageId }));
    }

    if (question.type === 'top5') {
      const slots = getTop5Slots(question);
      const slot = slots[slotIndex] || { rank: slotIndex + 1 };
      const points = top5SlotPoints(question);
      const rank = slot.rank;
      current.top5Found.add(slotIndex);
      current.top5Winners.set(slotIndex, { playerId: player.id, name: player.name, responseMs });
      player.score += points;
      player.top5Slots += 1;
      player.wonSlots += 1;
      current.correctRanks.push({ playerId: player.id, name: player.name, rank, points, responseMs, slotIndex });
      emitRoom(room, 'answer:correct', {
        messageId,
        playerId: player.id,
        name: player.name,
        responseMs,
        rank,
        points,
        slotIndex,
        slotRank: rank,
        slotsFound: current.top5Found.size,
      });
      emitRoom(room, 'leaderboard:updated', { leaderboard: leaderboard(room) });
      if (current.top5Found.size >= 5) {
        endQuestion(room, 'allFound');
      }
      return ackSafe(ack, ok({ received: true, messageId }));
    }

    let rank;
    let points = 0;
    if (scoring === 'first') {
      rank = 1;
      points = question.points;
    } else {
      rank = current.correctRanks.length + 1;
      const factor = rank === 1 ? 1 : rank === 2 ? 0.5 : 0.25;
      points = Math.round(question.points * factor);
    }
    if (rank === 1) player.fastestWins += 1;
    player.wonSlots += 1;
    player.score += points;
    current.correctRanks.push({ playerId: player.id, name: player.name, rank, points, responseMs });
    emitRoom(room, 'answer:correct', {
      messageId,
      playerId: player.id,
      name: player.name,
      responseMs,
      rank,
      points,
    });
    emitRoom(room, 'leaderboard:updated', { leaderboard: leaderboard(room) });
    if (scoring === 'first' || rank >= 3) {
      endQuestion(room, scoring === 'first' ? 'firstCorrect' : 'topThreeFilled');
    } else {
      maybeEndIfAllAnswered(room);
    }
    return ackSafe(ack, ok({ received: true, messageId }));
  });

  // Host merges their browser's played history into an existing room
  // (e.g. room created before this feature, or host role migrated).
  socket.on('room:history:sync', (payload, ack) => {
    const room = requireHost(socket, ack);
    if (!room) return;
    const ids = sanitizeHistoryIds(payload?.playedQuestionIds);
    for (const id of ids) { room.usedQuestionIds.add(id); const q = QUESTION_BY_ID.get(id); if (q) room.usedContentKeys.add(contentKey(q)); }
    ackSafe(ack, ok({ excludedQuestions: room.usedQuestionIds.size }));
  });

  socket.on('room:leave', (_payload, ack) => {
    detachSocket(socket, { explicit: true });
    ackSafe(ack, ok());
  });

  socket.on('disconnect', () => {
    const code = socket.data?.roomCode;
    const playerId = socket.data?.playerId;
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    const player = room.players.get(playerId);
    if (player && player.socketId === socket.id) {
      player.connected = false;
      player.socketId = null;
      if (room.hostId === player.id) migrateHost(room);
      room.lastActivity = Date.now();
      emitRoom(room, 'room:state', roomState(room));
      maybeEndIfAllAnswered(room);
    }
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    const anyConnected = [...room.players.values()].some((player) => player.connected);
    if (!anyConnected && now - room.lastActivity > ROOM_TTL_MS) {
      if (room.current?.timer) clearTimeout(room.current.timer);
      clearRevealTimer(room);
      rooms.delete(code);
    }
  }
}, 60000).unref?.();

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  httpServer.listen(PORT, () => {
    console.log(`Jawla server listening on http://localhost:${PORT}`);
  });
}

export { app, httpServer, io, rooms, questions };
