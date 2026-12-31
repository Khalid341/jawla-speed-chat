import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { socket, SERVER_URL } from './socket.js';
import { createClientMessageId } from './utils.js';
import TopBar from './components/TopBar.jsx';
import HomeScreen from './components/HomeScreen.jsx';

// Split the heavier screens out of the first mobile download. They are
// preloaded while the browser is idle (below), so entering a room does
// not wait for a chunk at the moment the player taps create/join/start.
const loadLobbyScreen = () => import('./components/LobbyScreen.jsx');
const loadGameScreen = () => import('./components/GameScreen.jsx');
const loadResultsScreen = () => import('./components/ResultsScreen.jsx');
const LobbyScreen = lazy(loadLobbyScreen);
const GameScreen = lazy(loadGameScreen);
const ResultsScreen = lazy(loadResultsScreen);

function ScreenSkeleton() {
  return (
    <main className="screen-skeleton" role="status" aria-label="جاري تجهيز الشاشة">
      <div className="skeleton-card skeleton-wide" />
      <div className="skeleton-card" />
      <div className="skeleton-card skeleton-short" />
      <span>جاري تجهيز الشاشة…</span>
    </main>
  );
}

const SESSION_KEY = 'jawla_session';
const HISTORY_KEY = 'jawla_played_questions';
const LAST_ROOM_KEY = 'jawla_last_room';
// Cap the local played history so localStorage stays small; the server
// applies the same cap. Oldest questions drop out first.
const MAX_HISTORY_IDS = 12000;

// Questions this browser has already seen. Sent to the server when
// creating a room so they are excluded there too — losing the room code
// (or the server restarting) no longer makes questions repeat.
function readHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeHistory(ids) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(ids.slice(-MAX_HISTORY_IDS)));
  } catch {
    // ignore storage errors
  }
}

function readLastRoom() {
  try {
    const raw = localStorage.getItem(LAST_ROOM_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed?.code ? parsed : null;
  } catch {
    return null;
  }
}
const FALLBACK_CATEGORIES = [
  { id: 'lol', name: 'League of Legends', groupName: 'الألعاب', questionCount: 199 },
  { id: 'val', name: 'Valorant', groupName: 'الألعاب', questionCount: 142 },
  { id: 'ksa', name: 'السعودية', groupName: 'السعودية', questionCount: 121 },
  { id: 'worldcaps', name: 'عواصم العالم', groupName: 'الخليج والعالم', questionCount: 119 },
  { id: 'isl', name: 'إسلاميات', groupName: 'دين', questionCount: 186 },
  { id: 'gen', name: 'معلومات عامة', groupName: 'ثقافة عامة', questionCount: 314 },
  { id: 'food', name: 'أكل وطبخ', groupName: 'المجتمع والحياة', questionCount: 133 },
  { id: 'foot', name: 'كرة القدم العالمية', groupName: 'رياضة وترفيه', questionCount: 104 },
  { id: 't5film', name: 'توب 5 مسلسلات وأفلام', groupName: 'توب 5', questionCount: 44 },
];

function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function readTheme() {
  try {
    const saved = localStorage.getItem('jawla_theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

function readMuted() {
  try {
    return localStorage.getItem('jawla_muted') === '1';
  } catch {
    return false;
  }
}

export default function App() {
  const urlRoom = useMemo(
    () => (new URLSearchParams(window.location.search).get('room') || '').trim().toUpperCase(),
    [],
  );
  const initialSession = useMemo(() => readSession(), []);
  const [theme, setTheme] = useState(readTheme);
  const [muted, setMuted] = useState(readMuted);
  // 'connecting' until the first connect/disconnect, so a first-time
  // visitor sees "جاري الاتصال" instead of "انقطع الاتصال".
  const [connection, setConnection] = useState(socket.connected ? 'online' : 'connecting');
  // Render's free tier sleeps after idle; first connect can take ~50s.
  // After a few seconds say so plainly instead of looking broken.
  const [waking, setWaking] = useState(false);
  useEffect(() => {
    if (connection === 'online') { setWaking(false); return undefined; }
    const timer = setTimeout(() => setWaking(true), 4000);
    return () => clearTimeout(timer);
  }, [connection]);
  useEffect(() => {
    const preload = () => {
      loadLobbyScreen();
      loadGameScreen();
      loadResultsScreen();
    };
    if ('requestIdleCallback' in window) {
      const idleId = window.requestIdleCallback(preload, { timeout: 2500 });
      return () => window.cancelIdleCallback?.(idleId);
    }
    const timer = setTimeout(preload, 1200);
    return () => clearTimeout(timer);
  }, []);
  const [room, setRoom] = useState(null);
  const [playerId, setPlayerId] = useState(null);
  const [session, setSession] = useState(null);
  const [categories, setCategories] = useState(FALLBACK_CATEGORIES);
  const [questionInfo, setQuestionInfo] = useState(null);
  const [messages, setMessages] = useState([]);
  const [correctEvents, setCorrectEvents] = useState({});
  const [top5Winners, setTop5Winners] = useState({});
  const [reveal, setReveal] = useState(null);
  const [standings, setStandings] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [offsetMs, setOffsetMs] = useState(0);
  const [playedCount, setPlayedCount] = useState(() => readHistory().length);
  const [lastRoom, setLastRoom] = useState(readLastRoom);

  const sessionRef = useRef(null);
  // Played-history cache: room:state fires often during a question, and
  // re-parsing up to 12,000 ids from localStorage on every broadcast was
  // a main-thread stall. Load once, keep a Set, write through on change.
  const historyRef = useRef(null);
  const getHistory = useCallback(() => {
    if (!historyRef.current) {
      const ids = readHistory();
      historyRef.current = { ids, set: new Set(ids) };
    }
    return historyRef.current;
  }, []);
  const mutedRef = useRef(muted);
  const noticeTimer = useRef(null);
  const audioRef = useRef(null);
  const offsetRef = useRef(0);
  const prevPhaseRef = useRef(null);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    mutedRef.current = muted;
    try {
      localStorage.setItem('jawla_muted', muted ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [muted]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('jawla_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    offsetRef.current = offsetMs;
  }, [offsetMs]);

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  const showNotice = useCallback((message) => {
    if (!message) return;
    setNotice(message);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 2800);
  }, []);

  const saveSession = useCallback((next) => {
    setSession(next);
    sessionRef.current = next;
    try {
      if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
      else localStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore storage errors
    }
  }, []);

  const rememberQuestion = useCallback((questionId) => {
    if (!questionId) return;
    const history = getHistory();
    if (history.set.has(questionId)) return;
    history.set.add(questionId);
    history.ids.push(questionId);
    if (history.ids.length > MAX_HISTORY_IDS) {
      history.ids = history.ids.slice(-MAX_HISTORY_IDS);
      history.set = new Set(history.ids);
    }
    writeHistory(history.ids);
    setPlayedCount(history.ids.length);
  }, [getHistory]);

  const forgetQuestions = useCallback((questionIds) => {
    if (!Array.isArray(questionIds) || !questionIds.length) return;
    const drop = new Set(questionIds);
    const history = getHistory();
    history.ids = history.ids.filter((id) => !drop.has(id));
    history.set = new Set(history.ids);
    writeHistory(history.ids);
    setPlayedCount(history.ids.length);
  }, [getHistory]);

  const resetHistory = useCallback(() => {
    historyRef.current = { ids: [], set: new Set() };
    writeHistory([]);
    setPlayedCount(0);
    showNotice('تصفّرت الأسئلة المستخدمة — الغرف الجديدة ممكن تعيد أسئلة لعبتها قبل');
  }, [showNotice]);

  const playTone = useCallback((frequency = 880, duration = 0.12) => {
    if (mutedRef.current) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioRef.current) audioRef.current = new AudioCtx();
      const ctx = audioRef.current;
      if (ctx.state === 'suspended') ctx.resume();
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start();
      oscillator.stop(ctx.currentTime + duration);
    } catch {
      // ignore audio errors
    }
  }, []);

  const syncClock = useCallback(() => {
    const clientSentAt = Date.now();
    socket.emit('clock:sync', { clientSentAt }, (response) => {
      if (!response?.ok) return;
      const receivedAt = Date.now();
      const offset = response.serverNow - Math.round((clientSentAt + receivedAt) / 2);
      // Only publish meaningful corrections; a few ms of drift must not
      // re-render the whole screen every sync.
      if (Math.abs(offset - offsetRef.current) > 250) setOffsetMs(offset);
      offsetRef.current = offset;
    });
  }, []);

  const applyAuthAck = useCallback((response, name, resume = false) => {
    if (!response?.ok) {
      const message = response?.error?.message || 'تعذر إكمال العملية';
      setError(message);
      showNotice(message);
      return false;
    }
    const state = response.roomState || response.room;
    const nextSession = {
      roomCode: response.roomCode,
      playerId: response.playerId,
      resumeToken: response.resumeToken,
      name,
    };
    saveSession(nextSession);
    const last = { code: response.roomCode, name, ts: Date.now() };
    setLastRoom(last);
    try {
      localStorage.setItem(LAST_ROOM_KEY, JSON.stringify(last));
    } catch {
      // ignore storage errors
    }
    // If we are the host of an existing room, merge this browser's played
    // history into it so repeats stay excluded after a resume/migration.
    if (resume && state?.hostId === response.playerId) {
      socket.emit('room:history:sync', { playedQuestionIds: getHistory().ids }, () => {});
    }
    setPlayerId(response.playerId);
    setRoom(state);
    setError('');
    prevPhaseRef.current = null;
    if (!resume || (state?.phase !== 'question' && state?.phase !== 'reveal')) {
      setQuestionInfo(null);
      setMessages([]);
      setCorrectEvents({});
      setTop5Winners({});
      setReveal(null);
      setStandings(null);
    }
    if (resume && state?.phase === 'reveal' && state.reveal) setReveal(state.reveal);
    if (resume && state?.question) {
      setQuestionInfo((previous) => ({
        ...(previous || {}),
        question: state.question,
        index: state.questionIndex,
        total: state.questionTotal,
        startedAt: state.timing?.startedAt ?? previous?.startedAt ?? null,
        endsAt: state.timing?.endsAt ?? previous?.endsAt ?? null,
        duration: state.timing?.duration ?? previous?.duration ?? null,
      }));
    }
    window.history.replaceState(null, '', `/?room=${response.roomCode}`);
    return true;
  }, [getHistory, saveSession, showNotice]);

  const resumeWithSession = useCallback((saved) => {
    if (!saved?.roomCode || !saved?.resumeToken) return;
    socket.emit(
      'room:join',
      { roomCode: saved.roomCode, resumeToken: saved.resumeToken },
      (response) => {
        if (response?.ok) {
          applyAuthAck(response, saved.name, true);
          return;
        }
        if (response?.error?.code === 'ROOM_NOT_FOUND') {
          saveSession(null);
          setRoom(null);
          setPlayerId(null);
          setError('الغرفة السابقة انتهت — أنشئ غرفة جديدة، والأسئلة اللي لعبتها ما بتتكرر');
          window.history.replaceState(null, '', '/');
        }
      },
    );
  }, [applyAuthAck, saveSession]);

  useEffect(() => {
    const saved = initialSession;
    if (!saved) return;
    // Resume the saved room even if the ?room= code was lost from the URL;
    // only skip when opening an invite to a different room.
    if (!urlRoom || saved.roomCode === urlRoom) {
      setSession(saved);
      sessionRef.current = saved;
      setPlayerId(saved.playerId);
    }
  }, [initialSession, urlRoom]);

  const categoriesLoadedRef = useRef(false);
  const categoriesFetchingRef = useRef(false);
  const fetchCategories = useCallback(() => {
    if (categoriesLoadedRef.current || categoriesFetchingRef.current) return;
    categoriesFetchingRef.current = true;
    fetch(`${SERVER_URL}/api/category-library`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (Array.isArray(data?.categories) && data.categories.length) {
          categoriesLoadedRef.current = true;
          setCategories(data.categories);
        }
      })
      .catch(() => {})
      .finally(() => { categoriesFetchingRef.current = false; });
  }, []);
  useEffect(() => { fetchCategories(); }, [fetchCategories]);

  useEffect(() => {
    const onConnect = () => {
      setConnection('online');
      syncClock();
      // If the first category fetch raced a sleeping server, retry now —
      // otherwise the lobby stays on the 9 fallback categories forever.
      fetchCategories();
      if (sessionRef.current) resumeWithSession(sessionRef.current);
    };
    const onDisconnect = () => setConnection('offline');
    const onConnectError = () => setConnection('offline');
    const onReconnectAttempt = () => setConnection('connecting');
    const onRoomState = (state) => {
      setRoom(state);
      // Clearing chat/reveal on EVERY lobby/board broadcast created fresh
      // arrays each time and re-rendered the whole screen (slider drags in
      // the lobby broadcast constantly). Only clear on phase transitions.
      const phaseChanged = prevPhaseRef.current !== state.phase;
      prevPhaseRef.current = state.phase;
      if (!phaseChanged && (state.phase === 'lobby' || state.phase === 'board')) return;
      if (state.phase === 'lobby') {
        setQuestionInfo(null);
        setReveal(null);
        setStandings(null);
        setTop5Winners({});
        setMessages([]);
        setCorrectEvents({});
      } else if (state.phase === 'board') {
        setQuestionInfo(null);
        setReveal(null);
        setTop5Winners({});
      } else if (state.question && (state.phase === 'question' || state.phase === 'reveal')) {
        rememberQuestion(state.question.id);
        setQuestionInfo((previous) => {
          const endsAt = state.timing?.endsAt ?? previous?.endsAt ?? null;
          if (previous?.question?.id === state.question.id
            && previous.index === state.questionIndex
            && previous.endsAt === endsAt) return previous;
          return {
            question: state.question,
            index: state.questionIndex,
            total: state.questionTotal,
            startedAt: state.timing?.startedAt ?? previous?.startedAt ?? null,
            endsAt,
            duration: state.timing?.duration ?? previous?.duration ?? null,
          };
        });
        if (state.phase === 'reveal' && state.reveal) {
          setReveal((previous) => (
            previous?.questionId === state.reveal.questionId
            && previous?.reason === state.reveal.reason
            && Boolean(previous?.closestAwarded) === Boolean(state.reveal.closestAwarded)
              ? previous
              : state.reveal
          ));
        }
        if (state.top5?.found) {
          const winners = {};
          for (const slot of state.top5.found) {
            winners[slot.slotIndex] = {
              slotIndex: slot.slotIndex,
              rank: slot.rank,
              points: slot.points,
              playerId: slot.playerId,
              name: slot.name,
              responseMs: slot.responseMs,
            };
          }
          setTop5Winners((previous) => (
            JSON.stringify(previous) === JSON.stringify(winners) ? previous : winners
          ));
        }
      } else if (state.phase === 'finished') {
        setStandings((previous) => previous || state.leaderboard || state.players);
      }
    };
    const onGameStarted = () => {
      setStandings(null);
      setReveal(null);
      setMessages([]);
      setCorrectEvents({});
      setTop5Winners({});
      setQuestionInfo(null);
    };
    const onQuestionStarted = (payload) => {
      rememberQuestion(payload.question?.id);
      setQuestionInfo({
        question: payload.question,
        index: payload.index,
        total: payload.total,
        startedAt: payload.startedAt,
        endsAt: payload.endsAt,
        duration: payload.duration,
      });
      setReveal(null);
      setMessages([]);
      setCorrectEvents({});
      setTop5Winners({});
      if (payload.serverNow) {
        const offset = payload.serverNow - Date.now();
        if (Math.abs(offset - offsetRef.current) > 250) setOffsetMs(offset);
        offsetRef.current = offset;
      }
    };
    const onQuestionUpdated = (payload) => {
      setQuestionInfo((previous) => (previous ? { ...previous, endsAt: payload.endsAt } : previous));
      if (payload.serverNow) {
        const offset = payload.serverNow - Date.now();
        if (Math.abs(offset - offsetRef.current) > 250) setOffsetMs(offset);
        offsetRef.current = offset;
      }
    };
    const onChatMessage = (message) => {
      setMessages((previous) => {
        if (previous.some((item) => item.messageId === message.messageId)) return previous;
        // Replace the optimistic copy of our own guess in place: the
        // player sees it instantly, and the confirmed server message does
        // not append a duplicate or move the feed.
        const pendingIndex = message.clientMessageId
          ? previous.findIndex((item) => item.pending && item.clientMessageId === message.clientMessageId)
          : -1;
        if (pendingIndex >= 0) {
          const next = [...previous];
          next[pendingIndex] = message;
          return next;
        }
        // Cap the feed: rendering an ever-growing list on every guess is
        // what made scrolling and typing stutter in long questions.
        const next = [...previous, message];
        return next.length > 80 ? next.slice(-80) : next;
      });
    };
    const onAnswerCorrect = (payload) => {
      setCorrectEvents((previous) => ({ ...previous, [payload.messageId]: payload }));
      if (payload.slotIndex !== undefined) {
        setTop5Winners((previous) => ({ ...previous, [payload.slotIndex]: payload }));
      }
      playTone(880, 0.14);
    };
    const onLeaderboardUpdated = (payload) => {
      setRoom((previous) => (previous
        ? { ...previous, leaderboard: payload.leaderboard, players: payload.leaderboard }
        : previous));
    };
    const onQuestionEnded = (payload) => {
      setReveal(payload);
      if (Array.isArray(payload.slots)) {
        const winners = {};
        for (const slot of payload.slots) {
          if (slot.wonBy) {
            winners[slot.slotIndex] = {
              ...slot.wonBy,
              slotIndex: slot.slotIndex,
              rank: slot.rank,
              points: slot.points,
            };
          }
        }
        setTop5Winners((previous) => ({ ...previous, ...winners }));
      }
    };
    const onGameFinished = (payload) => {
      setStandings(payload.standings || payload.leaderboard);
      setRoom((previous) => (previous
        ? { ...previous, phase: 'finished', leaderboard: payload.leaderboard, players: payload.leaderboard }
        : previous));
    };
    const onClosestAwarded = (payload) => {
      setReveal((previous) => (previous ? {
        ...previous,
        closestAwarded: payload,
        winners: [...(previous.winners || []), {
          playerId: payload.playerId,
          name: payload.name,
          rank: 1,
          points: payload.points,
          responseMs: null,
          closest: true,
        }],
      } : previous));
      if (payload.leaderboard) {
        setRoom((previous) => (previous
          ? { ...previous, leaderboard: payload.leaderboard, players: payload.leaderboard }
          : previous));
      }
      showNotice(`انحسبت ${payload.points} نقطة لـ ${payload.name} — أقرب إجابة`);
    };
    const onHostChanged = (payload) => {
      setRoom((previous) => (previous ? { ...previous, hostId: payload.hostId } : previous));
    };
    const onRoomClosed = (payload) => {
      showNotice(payload?.message || 'أُغلقت الغرفة');
      saveSession(null);
      setRoom(null);
      setPlayerId(null);
      setQuestionInfo(null);
      setStandings(null);
      setMessages([]);
      window.history.replaceState(null, '', '/');
    };
    const onServerError = (payload) => showNotice(payload?.message || 'حدث خطأ في السيرفر');
    // Same player resumed in another tab: this tab must stop acting (and
    // must not auto-resume and fight the other tab). localStorage is
    // shared with the winning tab, so only clear in-memory state.
    const onSessionReplaced = (payload) => {
      sessionRef.current = null;
      setSession(null);
      setRoom(null);
      setPlayerId(null);
      setQuestionInfo(null);
      setMessages([]);
      setReveal(null);
      setStandings(null);
      prevPhaseRef.current = null;
      showNotice(payload?.message || 'فتحت اللعبة في نافذة ثانية — هذي النافذة توقفت');
      window.history.replaceState(null, '', '/');
    };
    // A category pool was fully played and reset on the server: drop those
    // ids locally so future rooms exclude only what was replayed since.
    const onPoolReset = (payload) => forgetQuestions(payload?.questionIds);

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.io.on('reconnect_attempt', onReconnectAttempt);
    socket.on('room:state', onRoomState);
    socket.on('game:started', onGameStarted);
    socket.on('question:started', onQuestionStarted);
    socket.on('question:updated', onQuestionUpdated);
    socket.on('chat:message', onChatMessage);
    socket.on('answer:correct', onAnswerCorrect);
    socket.on('leaderboard:updated', onLeaderboardUpdated);
    socket.on('question:ended', onQuestionEnded);
    socket.on('game:finished', onGameFinished);
    socket.on('room:hostChanged', onHostChanged);
    socket.on('question:closestAwarded', onClosestAwarded);
    socket.on('room:closed', onRoomClosed);
    socket.on('server:error', onServerError);
    socket.on('session:replaced', onSessionReplaced);
    socket.on('questions:poolReset', onPoolReset);

    if (socket.connected) {
      setConnection('online');
      syncClock();
      if (sessionRef.current) resumeWithSession(sessionRef.current);
    } else if (!socket.active) {
      socket.connect();
    }

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.io.off('reconnect_attempt', onReconnectAttempt);
      socket.off('room:state', onRoomState);
      socket.off('game:started', onGameStarted);
      socket.off('question:started', onQuestionStarted);
      socket.off('question:updated', onQuestionUpdated);
      socket.off('chat:message', onChatMessage);
      socket.off('answer:correct', onAnswerCorrect);
      socket.off('leaderboard:updated', onLeaderboardUpdated);
      socket.off('question:ended', onQuestionEnded);
      socket.off('game:finished', onGameFinished);
      socket.off('room:hostChanged', onHostChanged);
      socket.off('question:closestAwarded', onClosestAwarded);
      socket.off('room:closed', onRoomClosed);
      socket.off('server:error', onServerError);
      socket.off('session:replaced', onSessionReplaced);
      socket.off('questions:poolReset', onPoolReset);
    };
  }, [fetchCategories, forgetQuestions, playTone, rememberQuestion, resumeWithSession, saveSession, showNotice, syncClock]);

  useEffect(() => {
    const timer = setInterval(syncClock, 30000);
    return () => clearInterval(timer);
  }, [syncClock]);

  const handleCreate = (name) => {
    if (!socket.connected) {
      setError(waking ? 'السيرفر يصحى من النوم — انتظر ثواني وحاول مرة ثانية' : 'جاري الاتصال بالسيرفر، انتظر لحظة وحاول مرة ثانية');
      return;
    }
    setBusy(true);
    setError('');
    socket.timeout(10000).emit('room:create', { displayName: name, playedQuestionIds: getHistory().ids }, (error, response) => {
      setBusy(false);
      if (error) { setError('السيرفر ما رد — حاول مرة ثانية'); return; }
      applyAuthAck(response, name, false);
    });
  };

  const handleJoin = (code, name) => {
    if (!socket.connected) {
      setError(waking ? 'السيرفر يصحى من النوم — انتظر ثواني وحاول مرة ثانية' : 'جاري الاتصال بالسيرفر، انتظر لحظة وحاول مرة ثانية');
      return;
    }
    setBusy(true);
    setError('');
    socket.timeout(10000).emit('room:join', { roomCode: code, displayName: name }, (error, response) => {
      setBusy(false);
      if (error) { setError('السيرفر ما رد — حاول مرة ثانية'); return; }
      applyAuthAck(response, name, false);
    });
  };

  const handleRejoinLast = (name) => {
    if (!lastRoom?.code) return;
    const saved = sessionRef.current || readSession();
    if (saved?.roomCode === lastRoom.code && saved?.resumeToken) {
      if (!socket.connected) {
        setError('تعذر الاتصال بالسيرفر، حاول مرة أخرى');
        return;
      }
      setBusy(true);
      socket.timeout(10000).emit(
        'room:join',
        { roomCode: saved.roomCode, resumeToken: saved.resumeToken },
        (error, response) => {
          setBusy(false);
          if (error) { setError('السيرفر ما رد — حاول مرة ثانية'); return; }
          if (!applyAuthAck(response, saved.name, true)
            && response?.error?.code === 'ROOM_NOT_FOUND') {
            saveSession(null);
            setError('الغرفة السابقة انتهت — أنشئ غرفة جديدة، والأسئلة اللي لعبتها ما بتتكرر');
          }
        },
      );
      return;
    }
    handleJoin(lastRoom.code, name || lastRoom.name || savedName);
  };

  const handleUpdateSettings = useCallback((patch) => {
    if (!sessionRef.current) return;
    socket.timeout(6000).emit('room:settings:update', patch, (error, response) => {
      if (error) {
        showNotice('السيرفر ما رد على تحديث الإعدادات — حاول مرة ثانية');
      } else if (!response?.ok) {
        showNotice(response?.error?.message || 'تعذر تحديث الإعدادات');
      } else if (response.room) {
        setRoom(response.room);
      }
    });
  }, [showNotice]);

  const handleStart = () => {
    if (!room) return;
    setBusy(true);
    socket.timeout(8000).emit('game:start', {}, (error, response) => {
      setBusy(false);
      if (error) showNotice('السيرفر ما رد — حاول مرة ثانية');
      else if (!response?.ok) showNotice(response?.error?.message || 'تعذر بدء الجولة');
    });
  };

  const handleRematch = () => {
    if (!room) return;
    setBusy(true);
    socket.timeout(8000).emit('game:rematch', {}, (error, response) => {
      setBusy(false);
      if (error) showNotice('السيرفر ما رد — حاول مرة ثانية');
      else if (!response?.ok) showNotice(response?.error?.message || 'تعذر بدء جولة جديدة');
    });
  };

  const handleBackToLobby = () => {
    if (!room) return;
    setBusy(true);
    socket.timeout(8000).emit('game:lobby', {}, (error, response) => {
      setBusy(false);
      if (error) showNotice('السيرفر ما رد — حاول مرة ثانية');
      else if (!response?.ok) showNotice(response?.error?.message || 'تعذر الرجوع للوبي');
    });
  };

  const handleSelectQuestion = useCallback((category, points, side) => {
    if (!sessionRef.current) return;
    socket.emit('game:select', { category, points, side }, (response) => {
      if (!response?.ok) showNotice(response?.error?.message || 'تعذر اختيار السؤال');
    });
  }, [showNotice]);

  // Host actions must never fail silently: if the server does not ack
  // within 4s (e.g. it is still running an old deploy without these
  // handlers), tell the host plainly instead of doing nothing.
  const handleHostControl = useCallback((event, payload = {}) => new Promise((resolve) => {
    if (!sessionRef.current) {
      resolve(false);
      return;
    }
    if (!socket.connected) {
      showNotice('غير متصل بالسيرفر — انتظر رجوع الاتصال وحاول مرة ثانية');
      resolve(false);
      return;
    }
    socket.timeout(4000).emit(event, payload, (error, response) => {
      if (error) {
        showNotice('السيرفر ما رد على الإجراء — غالبًا نسخته المنشورة قديمة وتحتاج تحديث النشر في Render');
        resolve(false);
        return;
      }
      if (!response?.ok) {
        showNotice(response?.error?.message || 'تعذر تنفيذ الإجراء');
        resolve(false);
        return;
      }
      resolve(true);
    });
  }), [showNotice]);

  const handleSendAnswer = useCallback((text, questionId) => new Promise((resolve) => {
    const clientMessageId = createClientMessageId();
    const me = sessionRef.current;
    // Optimistic own guess: on mobile networks the round trip is the
    // delay players feel. Show it immediately; the server message with
    // the same clientMessageId replaces it, and a rejection removes it
    // (AnswerForm also restores the typed text in that case).
    if (me?.playerId) {
      setMessages((previous) => {
        const next = [...previous, {
          messageId: `pending:${clientMessageId}`,
          clientMessageId,
          playerId: me.playerId,
          name: me.name || 'أنت',
          text,
          ts: Date.now(),
          pending: true,
          private: true,
        }];
        return next.length > 80 ? next.slice(-80) : next;
      });
    }
    const dropPending = () => setMessages((previous) => (
      previous.filter((item) => item.messageId !== `pending:${clientMessageId}`)
    ));
    socket.timeout(6000).emit('chat:send', { questionId, clientMessageId, text }, (error, response) => {
      if (error) {
        dropPending();
        showNotice('السيرفر ما رد على الإجابة — حاول مرة ثانية');
        resolve(false);
        return;
      }
      if (!response?.ok) {
        dropPending();
        showNotice(response?.error?.message || 'تعذر إرسال الإجابة');
        resolve(false);
        return;
      }
      resolve(true);
    });
  }), [showNotice]);

  const handleLeave = useCallback(() => {
    socket.emit('room:leave', {}, () => {});
    saveSession(null);
    setRoom(null);
    setPlayerId(null);
    setQuestionInfo(null);
    setMessages([]);
    setCorrectEvents({});
    setTop5Winners({});
    setReveal(null);
    setStandings(null);
    setError('');
    prevPhaseRef.current = null;
    window.history.replaceState(null, '', '/');
  }, [saveSession]);

  const toggleTheme = useCallback(
    () => setTheme((value) => (value === 'dark' ? 'light' : 'dark')),
    [],
  );
  const toggleMute = useCallback(() => setMuted((value) => !value), []);

  const isHost = Boolean(room && room.hostId === playerId);
  const savedName = session?.name || initialSession?.name || '';

  let screen = null;
  if (!room) {
    screen = (
      <HomeScreen
        initialCode={urlRoom}
        savedName={savedName}
        onCreate={handleCreate}
        onJoin={handleJoin}
        lastRoom={lastRoom}
        playedCount={playedCount}
        onRejoinLast={handleRejoinLast}
        onResetHistory={resetHistory}
        busy={busy}
        error={error}
        notice={notice}
      />
    );
  } else if (room.phase === 'lobby') {
    screen = (
      <LobbyScreen
        room={room}
        playerId={playerId}
        categories={categories}
        isHost={isHost}
        onUpdateSettings={handleUpdateSettings}
        onStart={handleStart}
        busy={busy}
        notice={notice}
      />
    );
  } else if (room.phase === 'finished') {
    screen = (
      <ResultsScreen
        room={room}
        standings={standings}
        playerId={playerId}
        isHost={isHost}
        onRematch={handleRematch}
        onBackToLobby={handleBackToLobby}
        onLeave={handleLeave}
        busy={busy}
        notice={notice}
      />
    );
  } else {
    screen = (
      <GameScreen
        room={room}
        playerId={playerId}
        categories={categories}
        questionInfo={questionInfo}
        reveal={reveal}
        messages={messages}
        correctEvents={correctEvents}
        top5Winners={top5Winners}
        offsetMs={offsetMs}
        onSelectQuestion={handleSelectQuestion}
        onSendAnswer={handleSendAnswer}
        onHostControl={handleHostControl}
        notice={notice}
      />
    );
  }

  return (
    <div className="app-shell">
      <TopBar
        roomCode={room?.code || ''}
        theme={theme}
        onToggleTheme={toggleTheme}
        muted={muted}
        onToggleMute={toggleMute}
        connection={connection}
        waking={waking}
        onLeave={handleLeave}
      />
      <Suspense fallback={<ScreenSkeleton />}>{screen}</Suspense>
    </div>
  );
}
