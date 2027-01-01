import { memo, useEffect, useMemo, useRef, useState } from 'react';
import Countdown from './Countdown.jsx';
import Leaderboard from './Leaderboard.jsx';
import { formatResponseTime } from '../utils.js';

function questionTypeLabel(type) {
  if (type === 'image') return 'صورة';
  if (type === 'letter') return 'حرف';
  if (type === 'top5') return 'توب 5';
  return 'نصي';
}

// --- Memoized pieces -----------------------------------------------------
// Typing an answer or receiving a guess used to re-render the whole game
// screen (36 board tiles, leaderboard, every chat row). These pieces keep
// their own state / skip renders when their inputs did not change.

const ChatMessageRow = memo(function ChatMessageRow({ message, correct, isMine }) {
  return (
    <div
      className={`chat-message ${correct ? 'correct' : ''} ${isMine ? 'mine' : ''} ${message.private && !message.pending ? 'private-wrong' : ''} ${message.pending ? 'pending' : ''}`}
    >
      <div className="chat-meta">
        <strong>{message.name}</strong>
        {correct && <span className="chat-badge">إجابة صحيحة</span>}
        {message.pending && <span className="chat-badge pending-badge">جاري الإرسال…</span>}
        {message.private && !message.pending && <span className="chat-badge private-badge">محاولة خاطئة — تظهر لك فقط</span>}
        {correct?.responseMs !== undefined && (
          <span className="chat-winner-time">
            {message.name} — {formatResponseTime(correct.responseMs)}
          </span>
        )}
      </div>
      <div className="chat-text">{message.text}</div>
      {correct?.points !== undefined && (
        <div className="chat-points">
          +{correct.points} نقطة
          {correct.rank ? ` · المركز ${correct.rank}` : ''}
        </div>
      )}
    </div>
  );
});

const ChatMessages = memo(function ChatMessages({ messages, correctEvents, playerId }) {
  const containerRef = useRef(null);
  const pinnedRef = useRef(true);
  const frameRef = useRef(0);

  // Auto-scroll ONLY inside the chat container, batched into one animation
  // frame so a burst of guesses does one layout read/write, not one each.
  // Respect a player who scrolled up to read history.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const last = messages[messages.length - 1];
    if (!pinnedRef.current && last?.playerId !== playerId) return undefined;
    cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => {
      container.scrollTop = container.scrollHeight;
    });
    return () => cancelAnimationFrame(frameRef.current);
  }, [messages, correctEvents, playerId]);

  // Track whether the player is pinned to the newest guesses without
  // reading layout on every scroll event (that forced synchronous layout
  // during touch scrolling). A passive listener + one rAF check is enough.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        pinnedRef.current = container.scrollHeight - container.scrollTop - container.clientHeight <= 80;
      });
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      container.removeEventListener('scroll', onScroll);
    };
  }, []);

  // Render only the newest rows; older guesses stay out of the DOM.
  const visible = messages.length > 60 ? messages.slice(-60) : messages;
  return (
    <div
      className="chat-messages"
      role="log"
      aria-live="polite"
      ref={containerRef}
    >
      {visible.length === 0 && (
        <div className="chat-empty">أول إجابة صحيحة تظهر هنا بالأخضر مع زمنها.</div>
      )}
      {visible.map((message) => (
        <ChatMessageRow
          key={message.messageId}
          message={message}
          correct={correctEvents?.[message.messageId]
            || (message.verdict === 'correct' ? { name: message.name } : null)}
          isMine={message.playerId === playerId}
        />
      ))}
    </div>
  );
});

// Owns the input text so each keystroke re-renders only this small form,
// not the board/chat/leaderboard. Remounted per question via `key`.
function AnswerForm({ canAnswer, questionId, onSendAnswer }) {
  const [text, setText] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || !canAnswer || !questionId) return;
    setText('');
    // Rejected (rate limit / attempts / stale): give the text back so the
    // player doesn't retype it from scratch.
    const accepted = await onSendAnswer(value, questionId);
    if (!accepted) setText((current) => current || value);
  };
  return (
    <form className="chat-form" onSubmit={submit}>
      <input
        className="chat-input"
        type="text"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={canAnswer ? 'اكتب الإجابة هنا...' : 'انتظر السؤال التالي...'}
        maxLength={200}
        disabled={!canAnswer}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="send"
        aria-label="إجابة الشات"
      />
      <button className="btn primary" type="submit" disabled={!canAnswer || !text.trim()}>
        إرسال
      </button>
    </form>
  );
}

function boardPropsEqual(previous, next) {
  return previous.isHost === next.isHost
    && previous.phase === next.phase
    && previous.activeCategory === next.activeCategory
    && previous.categories === next.categories
    && previous.selectedKey === next.selectedKey
    && previous.usedKey === next.usedKey;
}

const CategoryBoard = memo(function CategoryBoard({
  selectedCategories,
  categories,
  usedSlots,
  activeCategory,
  isHost,
  phase,
  onSelectQuestion,
}) {
  const categoryByName = useMemo(
    () => new Map((categories || []).map((category) => [category.name, category])),
    [categories],
  );
  // Instant tile feedback: the tapped tile lights up immediately instead
  // of waiting for the server round trip to change the phase.
  const [pendingTile, setPendingTile] = useState('');
  useEffect(() => {
    if (phase !== 'board') setPendingTile('');
  }, [phase]);
  if (!selectedCategories.length) return null;
  const isBoardPhase = phase === 'board';
  const renderPointButton = (category, point, side) => {
    const tileKey = `${category}|${point}|${side}`;
    const used = usedSlots.has(tileKey);
    const pending = pendingTile === tileKey;
    const disabled = !isHost || used || phase !== 'board' || Boolean(pendingTile);
    return (
      <button
        key={`${side}-${point}`}
        type="button"
        className={`category-point-btn points-${point} ${used ? 'used' : ''} ${pending ? 'pending' : ''}`}
        onClick={() => {
          if (disabled) return;
          setPendingTile(tileKey);
          onSelectQuestion(category, point, side);
          // If the server rejects/never answers, unlock the board again.
          setTimeout(() => setPendingTile((current) => (current === tileKey ? '' : current)), 4000);
        }}
        disabled={disabled}
        aria-label={used ? `سؤال ${point} في ${category} مستخدم` : `اختر سؤال ${point} في ${category}`}
        title={used ? 'تم استخدام هذا السؤال' : `اختر سؤال ${point}`}
      >
        {pending ? '…' : point}
      </button>
    );
  };
  return (
    <section className="card category-board-card compact">
      <div className="section-title-row">
        <div>
          <span className="eyebrow">{isBoardPhase ? 'اختر السؤال' : 'فئات الجولة'}</span>
          <h3>
            {isBoardPhase
              ? (isHost ? 'اضغط 200 أو 400 أو 600' : 'بانتظار اختيار المضيف')
              : 'الفئات المختارة'}
          </h3>
        </div>
        <span className="chip">{selectedCategories.length} فئات</span>
      </div>
      <div className="category-board-grid">
        {selectedCategories.map((name) => {
          const meta = categoryByName.get(name);
          const active = activeCategory === name;
          const points = [200, 400, 600];
          return (
            <div key={name} className={`category-board-item ${active ? 'active' : ''}`}>
              <div className="category-board-points">
                {points.map((point) => renderPointButton(name, point, 'right'))}
              </div>
              <div className="category-board-visual">
                {meta?.image ? (
                  <img
                    src={meta.image}
                    alt={name}
                    width="96"
                    height="96"
                    loading="lazy"
                    decoding="async"
                    fetchPriority="low"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="category-board-fallback">{meta?.shortName || name.slice(0, 4)}</span>
                )}
                <strong className="category-board-name">{name}</strong>
              </div>
              <div className="category-board-points">
                {points.map((point) => renderPointButton(name, point, 'left'))}
              </div>
              {active && <span className="category-now">السؤال الحالي</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}, boardPropsEqual);

export default function GameScreen({
  room,
  playerId,
  categories,
  questionInfo,
  reveal,
  messages,
  correctEvents,
  top5Winners,
  offsetMs,
  onSelectQuestion,
  onSendAnswer,
  onHostControl,
  notice,
}) {
  const [imageOpen, setImageOpen] = useState(false);
  const [imageState, setImageState] = useState({ id: null, state: 'loading' });
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [pendingAction, setPendingAction] = useState('');
  const [dismissedRevealKey, setDismissedRevealKey] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const questionCardRef = useRef(null);

  const question = questionInfo?.question || room.question;
  const phase = room.phase;
  const isReveal = phase === 'reveal';
  const canAnswer = phase === 'question' && Boolean(question) && !reveal;
  const endsAt = questionInfo?.endsAt ?? room.timing?.endsAt ?? null;
  const durationMs = questionInfo?.duration
    ?? room.timing?.duration
    ?? Number(room.settings?.questionDuration ?? room.settings?.duration ?? 20) * 1000;
  const questionIndex = questionInfo?.index ?? room.questionIndex ?? 0;
  const serverTotal = questionInfo?.total ?? room.questionTotal ?? 0;
  // The host's chosen count wins over a stale server total (old deploys
  // always report the full 36-slot board).
  const chosenTotal = Number(room.settings?.questionCount) || 0;
  const questionTotal = chosenTotal > 0 && (serverTotal === 0 || chosenTotal < serverTotal)
    ? chosenTotal
    : serverTotal;
  const progressPercent = questionTotal > 0
    ? Math.min(100, Math.round(((questionIndex + (isReveal ? 1 : 0)) / questionTotal) * 100))
    : 0;
  const leaderboard = room.leaderboard || room.players || [];
  const slotPoints = question?.slotPoints
    || Array(5).fill(Math.round((Number(question?.points) || 0) / 5));
  const selectedCategories = room.settings?.categories || [];
  const isHost = room.hostId === playerId;
  // Stable per question: awarding closest must not resurrect a sheet the
  // player already dismissed (the notice + leaderboard still confirm it).
  const revealKey = reveal ? `${room.round}:${questionIndex}:${question?.id || ''}:${reveal.reason || ''}` : '';
  const isBoardPhase = phase === 'board';
  const boardSlots = Array.isArray(room.board) ? room.board : [];
  const questionKey = `${room.round}:${questionIndex}:${question?.id || ''}`;
  useEffect(() => {
    setImageOpen(false);
  }, [questionKey]);
  const currentImageState = imageState.id === questionKey ? imageState.state : 'loading';

  // Mobile game viewport: lock page scroll and size the app to the
  // *visual* viewport. When the keyboard opens, visualViewport shrinks
  // while innerHeight often does not (iOS Safari), which is why the
  // question used to slide under the keyboard. CSS variables are written
  // directly (no React re-render) and only when the size actually changes
  // by more than a couple of pixels, so scrolling stays cheap.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('jawla-game-active');
    const viewport = window.visualViewport;
    let frame = 0;
    let lastHeight = 0;
    let lastTop = -1;
    let lastKeyboard = null;
    // Tallest visual viewport seen at the current width. Keyboard
    // detection cannot rely on innerHeight - visualViewport.height:
    // with interactive-widget=resizes-content Android Chrome shrinks
    // BOTH when the keyboard opens, so that difference stays ~0 and the
    // compact keyboard layout never engaged (top bar stayed, question
    // card kept its small cap and clipped). Comparing against the
    // tallest height seen at this width works on Android and iOS.
    let baselineHeight = 0;
    let baselineWidth = 0;
    const timers = new Set();
    const apply = () => {
      frame = 0;
      const vvHeight = Math.round(viewport?.height || window.innerHeight);
      const vvWidth = Math.round(viewport?.width || window.innerWidth);
      const top = Math.round(viewport?.offsetTop || 0);
      if (Math.abs(vvWidth - baselineWidth) > 40) {
        baselineWidth = vvWidth;
        baselineHeight = vvHeight;
      } else if (vvHeight > baselineHeight) {
        baselineHeight = vvHeight;
      }
      // Android (resizes-content): innerHeight already equals the
      // visible area and can be a few px taller than visualViewport
      // (toolbar/address-bar rounding) — sizing to the smaller value
      // left a dead black strip under the answer form. iOS: innerHeight
      // stays full-height while visualViewport shrinks, so only trust
      // innerHeight when it is close to the visual viewport.
      const height = window.innerHeight - vvHeight <= 120
        ? window.innerHeight
        : vvHeight;
      const keyboardInset = Math.max(0, baselineHeight - vvHeight, window.innerHeight - vvHeight - top);
      const keyboardOpen = keyboardInset > 120;
      // Positioning inset is different from detection: fixed elements
      // (reveal sheet, sidebar overlay) are placed from the layout
      // viewport's bottom. On Android that viewport already shrank, so
      // the inset must be 0 there or the sheet flies off-screen; on iOS
      // the layout viewport stays full-height and the inset is the
      // keyboard height.
      const layoutInset = Math.max(0, window.innerHeight - vvHeight - top);
      if (height === lastHeight && top === lastTop && keyboardOpen === lastKeyboard) return;
      lastHeight = height;
      lastTop = top;
      lastKeyboard = keyboardOpen;
      root.style.setProperty('--game-vvh', `${height}px`);
      root.style.setProperty('--game-vv-top', `${layoutInset > 120 ? top : 0}px`);
      root.style.setProperty('--game-keyboard-inset', `${layoutInset > 120 ? layoutInset : 0}px`);
      root.classList.toggle('jawla-keyboard-open', keyboardOpen);
    };
    const update = () => {
      if (frame) return;
      frame = requestAnimationFrame(apply);
    };
    // Keyboard open/close animations can end without a final resize on
    // some Android builds, leaving a stale height (dead space under the
    // form). Re-measure shortly after focus changes settle.
    const updateSoon = () => {
      update();
      for (const delay of [120, 350, 700]) {
        const timer = setTimeout(() => { timers.delete(timer); update(); }, delay);
        timers.add(timer);
      }
    };
    const onFocusChange = (event) => {
      if (event.target?.classList?.contains('chat-input')) updateSoon();
    };
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', updateSoon);
    document.addEventListener('focusin', onFocusChange);
    document.addEventListener('focusout', onFocusChange);
    return () => {
      cancelAnimationFrame(frame);
      for (const timer of timers) clearTimeout(timer);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', updateSoon);
      document.removeEventListener('focusin', onFocusChange);
      document.removeEventListener('focusout', onFocusChange);
      root.classList.remove('jawla-game-active', 'jawla-keyboard-open');
      root.style.removeProperty('--game-vvh');
      root.style.removeProperty('--game-vv-top');
      root.style.removeProperty('--game-keyboard-inset');
    };
  }, []);

  // A new question always starts with the standings/board overlay closed
  // so the question + answer input own the small screen.
  useEffect(() => {
    if (phase === 'question') setSidebarOpen(false);
  }, [phase, question?.id]);

  useEffect(() => {
    if (!imageOpen && !confirmEnd) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        setImageOpen(false);
        setConfirmEnd(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [imageOpen, confirmEnd]);

  const top5Slots = Array.from({ length: question?.slotCount || 5 }, (_, index) => {
    const liveWinner = top5Winners?.[index];
    const revealSlot = reveal?.slots?.find((slot) => slot.slotIndex === index);
    const wonBy = liveWinner || (revealSlot?.wonBy
      ? { ...revealSlot.wonBy, points: revealSlot.points, rank: revealSlot.rank }
      : null);
    return {
      index,
      points: slotPoints[index] ?? Math.round((Number(question?.points) || 0) / 5),
      wonBy,
      answer: revealSlot?.answer,
    };
  });

  const usedSlots = useMemo(() => {
    const set = new Set();
    for (const slot of boardSlots) {
      if (slot.used) set.add(`${slot.category}|${slot.points}|${slot.side}`);
    }
    return set;
  }, [boardSlots]);
  const categoryBoard = (
    <CategoryBoard
      selectedCategories={selectedCategories}
      selectedKey={selectedCategories.join('|')}
      categories={categories}
      usedSlots={usedSlots}
      usedKey={[...usedSlots].sort().join('|')}
      activeCategory={question?.category || ''}
      isHost={isHost}
      phase={phase}
      onSelectQuestion={onSelectQuestion}
    />
  );

  const runHostAction = async (event, payload) => {
    if (pendingAction) return;
    setPendingAction(event);
    try {
      await onHostControl(event, payload);
    } finally {
      setPendingAction('');
    }
  };

  const hostControls = isHost && ['board', 'question', 'reveal'].includes(phase) ? (
    <div className="host-controls" role="group" aria-label="تحكم المضيف">
      <span className="host-controls-label">تحكم المضيف</span>
      <div className="host-controls-actions">
        {/* Skip/reveal stay rendered (disabled outside the question phase)
            so the host bar keeps the exact same height when an answer ends
            the question — disappearing buttons used to shift the layout. */}
        <button
          type="button"
          className="btn ghost host-btn"
          disabled={Boolean(pendingAction) || phase !== 'question'}
          onClick={() => runHostAction('game:skip')}
        >
          {pendingAction === 'game:skip' ? 'جاري التخطي…' : 'تخطي السؤال'}
        </button>
        <button
          type="button"
          className="btn ghost host-btn"
          disabled={Boolean(pendingAction) || phase !== 'question'}
          onClick={() => runHostAction('game:reveal')}
        >
          {pendingAction === 'game:reveal' ? 'جاري الإظهار…' : 'إظهار الإجابة'}
        </button>
        <button
          type="button"
          className="btn ghost host-btn danger"
          disabled={Boolean(pendingAction)}
          onClick={() => setConfirmEnd(true)}
        >
          {pendingAction === 'game:end' ? 'جاري الإنهاء…' : 'إنهاء الجولة'}
        </button>
      </div>
    </div>
  ) : null;

  return (
    <main className={`game-page phase-${phase} ${sidebarOpen ? 'sidebar-open' : ''}`}>
      {notice && <div className="alert fixed-alert">{notice}</div>}

      <div className="game-layout">
        <section className="game-main">
          <div className="card question-card" ref={questionCardRef} key={question?.id || room.phase}>
            {question ? (
              <>
                <div className="question-head">
                  <span className="chip category-chip">{question.category}</span>
                  <span className="chip question-type-chip">{questionTypeLabel(question.type)}</span>
                  <span className="chip points-chip">{question.points} نقطة</span>
                  <span className="question-progress">
                    السؤال {questionIndex + 1} من {questionTotal}
                  </span>
                </div>
                <div
                  className="round-progress"
                  role="progressbar"
                  aria-valuemin="0"
                  aria-valuemax={questionTotal}
                  aria-valuenow={Math.min(questionTotal, questionIndex + (isReveal ? 1 : 0))}
                  aria-label="تقدّم الجولة"
                >
                  <div className="round-progress-fill" style={{ transform: `scaleX(${progressPercent / 100})` }} />
                </div>

                <div className={`question-prompt ${question.answerLetter ? 'has-letter' : ''}`}>
                  {question.answerLetter && (
                    <div
                      className="answer-letter-tile"
                      role="img"
                      aria-label={`حرف الإجابة: ${question.answerLetter}`}
                    >
                      <span className="answer-letter-label">حرف الإجابة</span>
                      <span className="answer-letter" aria-hidden="true">{question.answerLetter}</span>
                    </div>
                  )}
                  <h2 className={`question-text ${question.question?.length > 170 ? 'q-xlong' : question.question?.length > 95 ? 'q-long' : ''}`}>{question.question}</h2>
                </div>

                {question.type === 'image' && question.imageUrl && (
                  <div className="question-image-wrap">
                    {currentImageState === 'loading' && (
                      <div className="question-image-placeholder" role="status">
                        جاري تحميل الصورة…
                      </div>
                    )}
                    {currentImageState === 'error' ? (
                      <div className="question-image-placeholder" role="status">
                        الصورة ما تحملت — جاوب من نص السؤال، أو تخطّاه من تحكم المضيف
                      </div>
                    ) : (
                      <img
                        className="question-image"
                        src={question.imageUrl}
                        alt="صورة السؤال"
                        loading="eager"
                        decoding="async"
                        fetchPriority="high"
                        referrerPolicy="no-referrer"
                        style={currentImageState === 'loading' ? { display: 'none' } : undefined}
                        onLoad={() => setImageState({ id: questionKey, state: 'loaded' })}
                        onError={() => setImageState({ id: questionKey, state: 'error' })}
                      />
                    )}
                    {currentImageState === 'loaded' && (
                      <button
                        type="button"
                        className="btn ghost small question-image-zoom"
                        onClick={() => setImageOpen(true)}
                      >
                        تكبير الصورة
                      </button>
                    )}
                  </div>
                )}

                {question.type === 'top5' && (
                  <div className="top5-grid">
                    {top5Slots.map((slot) => (
                      <div
                        key={slot.index}
                        className={`top5-slot ${slot.wonBy ? 'won' : ''}`}
                      >
                        <span className="slot-rank">#{slot.index + 1}</span>
                        <div className="slot-content">
                          {slot.wonBy ? (
                            <>
                              <strong>{slot.wonBy.name}</strong>
                              <span className="slot-time">
                                {formatResponseTime(slot.wonBy.responseMs)}
                              </span>
                            </>
                          ) : (
                            <span className="slot-pending">بانتظار الإجابة</span>
                          )}
                          {isReveal && slot.answer && (
                            <span className="slot-answer">{slot.answer}</span>
                          )}
                        </div>
                        <span className="slot-points">+{slot.points}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="question-footer">
                  <Countdown endsAt={endsAt} offsetMs={offsetMs} durationMs={durationMs} />
                </div>
              </>
            ) : (
              <div className="question-loading">
                <span className="eyebrow">{isBoardPhase ? 'لوحة الأسئلة' : `الغرفة ${room.code}`}</span>
                <h2>
                  {isBoardPhase
                    ? (isHost ? 'اختر فئة ونقاط 200 أو 400 أو 600' : 'بانتظار المضيف ليختار السؤال...')
                    : 'استعد للسؤال التالي...'}
                </h2>
                <p className="muted">
                  {isBoardPhase
                    ? (isHost ? 'اضغط على أحد أرقام النقاط في لوحة الفئات.' : 'سيبدأ السؤال فور اختيار المضيف.')
                    : 'سيظهر السؤال للجميع في نفس اللحظة.'}
                </p>
              </div>
            )}
          </div>

          {/* Host controls live outside the (internally scrolling) question
              card so skip/reveal/end are always visible on mobile, even
              with the keyboard open and a long/image/top5 question. */}
          {hostControls}

          <section className="card chat-panel">
            <div className="chat-head">
              <div>
                <span className="eyebrow">Speed-Chat</span>
                <h3>الشات المباشر</h3>
              </div>
              <span className="chat-hint">
                {canAnswer
                  ? 'اكتب إجابتك بسرعة'
                  : isReveal
                    ? 'النتيجة تظهر الآن'
                    : isBoardPhase
                      ? (isHost ? 'اختر سؤالًا من اللوحة' : 'بانتظار المضيف')
                      : 'انتظر السؤال'}
              </span>
              <button
                type="button"
                className="btn ghost small mobile-sidebar-toggle"
                aria-expanded={sidebarOpen}
                onClick={() => setSidebarOpen((open) => !open)}
              >
                الصدارة والفئات
              </button>
            </div>

            <ChatMessages
              messages={messages}
              correctEvents={correctEvents}
              playerId={playerId}
            />

            <AnswerForm
              key={question ? questionKey : 'none'}
              canAnswer={canAnswer}
              questionId={question?.id}
              onSendAnswer={onSendAnswer}
            />
          </section>
        </section>

        <aside className="game-sidebar">
          <button
            type="button"
            className="btn ghost small mobile-sidebar-close"
            onClick={() => setSidebarOpen(false)}
          >
            إغلاق الصدارة والفئات
          </button>
          <Leaderboard leaderboard={leaderboard} playerId={playerId} />
          <div className="card room-mini-card">
            <span className="eyebrow">الغرفة</span>
            <strong dir="ltr">{room.code}</strong>
            <span className="muted small-text">الجولة {room.round}</span>
          </div>
          {categoryBoard}
        </aside>
      </div>

      {reveal && question && revealKey !== dismissedRevealKey && (
        <div className="reveal-panel" role="status" aria-live="polite">
          <div className="reveal-head">
            <button
              type="button"
              className="reveal-close"
              aria-label="إغلاق النتيجة"
              onClick={() => setDismissedRevealKey(revealKey)}
            >
              ×
            </button>
            <span className="badge success">انتهى السؤال</span>
            {reveal.reason === 'timeout' && <span className="muted">انتهى الوقت</span>}
            {reveal.reason === 'firstCorrect' && <span className="muted">أول إجابة صحيحة</span>}
            {reveal.reason === 'allFound' && <span className="muted">اكتملت الخانات الخمس</span>}
            {reveal.reason === 'skipped' && <span className="muted">تخطى المضيف السؤال</span>}
            {reveal.reason === 'revealed' && <span className="muted">أظهر المضيف الإجابة</span>}
          </div>
          {question.type === 'top5' && reveal.reason !== 'skipped' && reveal.slots?.length > 0 && (
            <div className="reveal-answer">
              <span>الإجابات الخمس</span>
              <strong>
                {reveal.slots.map((slot) => `${slot.rank}. ${slot.answer ?? '—'}`).join('، ')}
              </strong>
            </div>
          )}
          {question.type !== 'top5' && reveal.answer && (
            <div className="reveal-answer">
              <span>الإجابة الصحيحة</span>
              <strong>{Array.isArray(reveal.answer) ? reveal.answer.join('، ') : reveal.answer}</strong>
            </div>
          )}
          {reveal.publicAlternatives?.length > 0 && (
            <div className="reveal-alt">
              بدائل مقبولة: {reveal.publicAlternatives.join('، ')}
            </div>
          )}
          {reveal.clarification && (
            <div className="reveal-clarification">{reveal.clarification}</div>
          )}
          {reveal.closest?.length > 0 && !reveal.closestAwarded && (
            <div className="closest-panel">
              <div className="closest-head">
                <span className="badge closest-badge">أقرب إجابة</span>
                <span className="muted">
                  {isHost
                    ? 'ما أحد جاوب صح — تقدر تحسب النقاط لأقرب إجابة'
                    : 'ما أحد جاوب صح — المضيف يقدر يحسب النقاط لأقرب إجابة'}
                </span>
              </div>
              {reveal.closest.map((guess, index) => (
                <div key={guess.playerId} className="closest-row">
                  <span className="closest-rank">#{index + 1}</span>
                  <div className="closest-info">
                    <strong>{guess.name}</strong>
                    <span className="closest-text">«{guess.text}»</span>
                    <span className="closest-sim">قربها {guess.similarityPercent}%</span>
                  </div>
                  {isHost && (
                    <button
                      type="button"
                      className="btn primary small closest-award-btn"
                      disabled={Boolean(pendingAction)}
                      onClick={() => runHostAction('game:awardClosest', { playerId: guess.playerId })}
                    >
                      {pendingAction === 'game:awardClosest'
                        ? 'جاري الحساب…'
                        : `احسب له ${guess.points} نقطة`}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {reveal.closestAwarded && (
            <div className="closest-panel awarded">
              <span className="badge success">أقرب إجابة</span>
              <span>
                انحسبت {reveal.closestAwarded.points} نقطة لـ{' '}
                <strong>{reveal.closestAwarded.name}</strong>
                {' '}عن «{reveal.closestAwarded.text}»
              </span>
            </div>
          )}
          {reveal.winners?.length > 0 && (
            <div className="reveal-winners">
              {reveal.winners.map((winner) => (
                <span key={`${winner.playerId}-${winner.slotIndex ?? winner.rank}`} className="winner-pill">
                  {winner.name}{winner.closest ? ' — أقرب إجابة' : ` — ${formatResponseTime(winner.responseMs)}`} (+{winner.points})
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {confirmEnd && (
        <div
          className="confirm-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="تأكيد إنهاء الجولة"
          onClick={() => setConfirmEnd(false)}
        >
          <div className="confirm-card" onClick={(event) => event.stopPropagation()}>
            <h3>إنهاء الجولة الآن؟</h3>
            <p className="muted">بتتوقف الأسئلة وتظهر النتائج النهائية لكل اللاعبين.</p>
            <div className="confirm-actions">
              <button
                type="button"
                className="btn primary danger-solid"
                disabled={Boolean(pendingAction)}
                onClick={async () => {
                  setConfirmEnd(false);
                  await runHostAction('game:end');
                }}
              >
                نعم، أنهِ الجولة
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={Boolean(pendingAction)}
                onClick={() => setConfirmEnd(false)}
              >
                لا، كمّل اللعب
              </button>
            </div>
          </div>
        </div>
      )}

      {imageOpen && question?.imageUrl && (
        <div
          className="lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="تكبير صورة السؤال"
          onClick={() => setImageOpen(false)}
        >
          <div className="lightbox-inner" onClick={(event) => event.stopPropagation()}>
            <img src={question.imageUrl} alt="صورة السؤال مكبرة" referrerPolicy="no-referrer" />
            <button type="button" className="btn primary" onClick={() => setImageOpen(false)}>
              إغلاق
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
