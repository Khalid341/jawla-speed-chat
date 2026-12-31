import { useEffect, useState } from 'react';

export default function HomeScreen({
  initialCode,
  savedName,
  onCreate,
  onJoin,
  busy,
  error,
  notice,
}) {
  const [name, setName] = useState(savedName || '');
  const [code, setCode] = useState(initialCode || '');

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
