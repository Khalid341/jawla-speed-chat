import { useEffect, useState } from 'react';

export default function HomeScreen({
  initialCode,
  savedName,
  onCreate,
  onJoin,
  lastRoom,
  playedCount = 0,
  onRejoinLast,
  onResetHistory,
  busy,
  error,
  notice,
}) {
  const [name, setName] = useState(savedName || '');
  const [code, setCode] = useState(initialCode || '');
  const [copied, setCopied] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const copyLastCode = async () => {
    if (!lastRoom?.code) return;
    try {
      await navigator.clipboard.writeText(lastRoom.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCode(lastRoom.code);
    }
  };

  useEffect(() => {
    if (initialCode) setCode(initialCode);
  }, [initialCode]);

  const createRoom = (event) => {
    event.preventDefault();
    if (!name.trim()) return;
    onCreate(name.trim());
  };

  const joinRoom = (event) => {
    event.preventDefault();
    if (!name.trim() || !code.trim()) return;
    onJoin(code.trim().toUpperCase(), name.trim());
  };

  return (
    <main className="home-page">
      <section className="hero-panel">
        <div className="hero-badge">غرفة أصدقاء فقط</div>
        <h1>جولة <span>سباق الشات</span></h1>
        <p>
          اجمعوا الأصدقاء في غرفة واحدة، واكتبوا الإجابة الصحيحة بأسرع ما يمكن.
          أول إجابة صحيحة تلمع بالأخضر وتأخذ النقاط.
        </p>
        <div className="hero-chips">
          <span>6 فئات</span>
          <span>مؤقت موحّد</span>
          <span>نص وصورة وتوب 5</span>
          <span>بدون تسجيل</span>
        </div>
      </section>

      <section className="home-forms">
        {error && <div className="alert error">{error}</div>}
        {notice && <div className="alert">{notice}</div>}

        {(lastRoom?.code || playedCount > 0) && (
          <section className="card form-card last-room-card">
            {lastRoom?.code && (
              <>
                <div className="last-room-head">
                  <div>
                    <h2>آخر غرفة</h2>
                    <p>إذا راح عليك الكود، هذا آخر كود لعبت فيه على هذا الجهاز.</p>
                  </div>
                  <span className="last-room-code" dir="ltr">{lastRoom.code}</span>
                </div>
                <div className="last-room-actions">
                  <button
                    className="btn primary"
                    type="button"
                    disabled={busy}
                    onClick={() => onRejoinLast?.(name.trim())}
                  >
                    الرجوع لآخر غرفة
                  </button>
                  <button className="btn ghost" type="button" onClick={copyLastCode}>
                    {copied ? 'اننسخ ✓' : 'نسخ الكود'}
                  </button>
                </div>
              </>
            )}
            {playedCount > 0 && (
              <div className="played-history">
                <p>
                  لعبت <strong>{playedCount}</strong> سؤال على هذا الجهاز — أي غرفة
                  جديدة تنشئها تستبعدها عشان ما تتكرر، حتى لو راحت الغرفة القديمة.
                </p>
                {confirmReset ? (
                  <div className="last-room-actions">
                    <button
                      className="btn ghost danger-text"
                      type="button"
                      onClick={() => { setConfirmReset(false); onResetHistory?.(); }}
                    >
                      نعم، صفّرها
                    </button>
                    <button className="btn ghost" type="button" onClick={() => setConfirmReset(false)}>
                      إلغاء
                    </button>
                  </div>
                ) : (
                  <button className="btn ghost small" type="button" onClick={() => setConfirmReset(true)}>
                    تصفير الأسئلة المستخدمة
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        <form className="card form-card" onSubmit={createRoom}>
          <div className="form-card-head">
            <span className="step-dot">1</span>
            <div>
              <h2>أنشئ غرفة جديدة</h2>
              <p>كن المضيف واختر الفئات والقواعد قبل بدء الجولة.</p>
            </div>
          </div>
          <label className="field">
            <span>اسم اللاعب</span>
            <input
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="مثال: أحمد"
              maxLength={24}
              autoComplete="nickname"
            />
          </label>
          <button className="btn primary full" type="submit" disabled={busy || !name.trim()}>
            {busy ? 'جاري الإنشاء...' : 'إنشاء غرفة'}
          </button>
        </form>

        <div className="or-divider"><span>أو</span></div>

        <form className="card form-card" onSubmit={joinRoom}>
          <div className="form-card-head">
            <span className="step-dot alt">2</span>
            <div>
              <h2>انضم إلى غرفة</h2>
              <p>أدخل كود الغرفة الذي وصل من صديقك.</p>
            </div>
          </div>
          <label className="field">
            <span>اسم اللاعب</span>
            <input
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="مثال: سارة"
              maxLength={24}
              autoComplete="nickname"
            />
          </label>
          <label className="field">
            <span>كود الغرفة</span>
            <input
              type="text"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="JWL-482"
              maxLength={12}
              dir="ltr"
              autoCapitalize="characters"
              autoComplete="off"
            />
          </label>
          <button className="btn accent full" type="submit" disabled={busy || !name.trim() || !code.trim()}>
            {busy ? 'جاري الانضمام...' : 'انضمام'}
          </button>
        </form>
      </section>
    </main>
  );
}
