import { memo, useEffect, useRef, useState } from 'react';

export default memo(function TopBar({
  roomCode,
  theme,
  onToggleTheme,
  muted,
  onToggleMute,
  connection,
  waking,
  onLeave,
}) {
  // Two-tap leave: one accidental tap mid-game used to drop the player.
  const [confirmLeave, setConfirmLeave] = useState(false);
  const leaveTimer = useRef(null);
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  const handleLeave = () => {
    if (confirmLeave) {
      clearTimeout(leaveTimer.current);
      setConfirmLeave(false);
      onLeave();
      return;
    }
    setConfirmLeave(true);
    leaveTimer.current = setTimeout(() => setConfirmLeave(false), 3000);
  };
  const connectionLabel = connection === 'online'
    ? 'متصل'
    : waking
      ? 'السيرفر يصحى… انتظر شوي'
      : connection === 'connecting'
        ? 'جاري الاتصال…'
        : 'انقطع الاتصال — جاري إعادة الاتصال';
  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-mark">جولة</div>
        <div className="brand-text">
          <strong>سباق الشات</strong>
          <span>أسئلة سريعة بين الأصدقاء</span>
        </div>
      </div>

      {roomCode && (
        <div className="room-pill">
          <span>الغرفة</span>
          <strong dir="ltr">{roomCode}</strong>
        </div>
      )}

      <div className="topbar-actions">
        <span className={`connection-dot ${connection}`}>
          {connectionLabel}
        </span>
        <button type="button" className="icon-btn" onClick={onToggleTheme} aria-label="تبديل الوضع">
          {theme === 'dark' ? 'فاتح' : 'داكن'}
        </button>
        <button type="button" className="icon-btn" onClick={onToggleMute} aria-label="تبديل الصوت">
          {muted ? 'تشغيل الصوت' : 'كتم الصوت'}
        </button>
        {roomCode && (
          <button type="button" className="icon-btn danger" onClick={handleLeave}>
            {confirmLeave ? 'متأكد؟ اضغط مرة ثانية' : 'مغادرة'}
          </button>
        )}
      </div>
    </header>
  );
});
