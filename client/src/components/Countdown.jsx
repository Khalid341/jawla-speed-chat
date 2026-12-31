import { useEffect, useState } from 'react';

export default function Countdown({ endsAt, offsetMs, durationMs }) {
  const [now, setNow] = useState(() => Date.now() + offsetMs);

  useEffect(() => {
    setNow(Date.now() + offsetMs);
    // 500ms is plenty for a seconds display + bar and halves timer paints
    // while the player is scrolling/typing on a phone.
    const timer = setInterval(() => setNow(Date.now() + offsetMs), 500);
    return () => clearInterval(timer);
  }, [offsetMs, endsAt]);

  if (!endsAt) {
    return (
      <div className="countdown countdown-idle">
        <span className="countdown-label">المؤقت</span>
        <strong className="countdown-value">--</strong>
      </div>
    );
  }

  const remaining = Math.max(0, endsAt - now);
  const percent = durationMs > 0 ? Math.max(0, Math.min(100, (remaining / durationMs) * 100)) : 0;
  const urgent = remaining > 0 && remaining <= 5000;
  const totalSeconds = Math.max(1, Math.ceil((durationMs || 0) / 1000));
  const remainingSeconds = Math.max(0, Math.ceil(remaining / 1000));

  return (
    <div className={`countdown ${urgent ? 'urgent' : ''}`}>
      <div className="countdown-head">
        <span className="countdown-label">الوقت المتبقي</span>
        <div className="countdown-numbers">
          <strong className="countdown-value">{remainingSeconds}</strong>
          <span className="countdown-total">/ {totalSeconds} ثانية</span>
        </div>
      </div>
      <div className="countdown-track">
        <div
          className="countdown-fill"
          style={{ transform: `scaleX(${percent / 100})` }}
        />
      </div>
    </div>
  );
}
