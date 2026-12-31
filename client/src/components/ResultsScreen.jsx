export default function ResultsScreen({
  room,
  standings,
  playerId,
  isHost,
  onRematch,
  onBackToLobby,
  onLeave,
  busy,
  notice,
}) {
  const rows = standings || room.leaderboard || room.players || [];
  const winner = rows[0];

  return (
    <main className="results-page">
      {notice && <div className="alert fixed-alert">{notice}</div>}

      <section className="results-hero card">
        <span className="eyebrow">انتهت الجولة {room.round}</span>
        {winner ? (
          <>
            <h1>الفائز <span>{winner.name}</span></h1>
            <p className="winner-score">{winner.score} نقطة</p>
            <div className="winner-stats">
              <span>{winner.fastestWins || 0} أسرع إجابة</span>
              <span>{winner.wonSlots ?? winner.top5Slots ?? 0} خانات</span>
            </div>
          </>
        ) : (
          <h1>انتهت الجولة</h1>
        )}
        {rows.length >= 2 && (
          <div className="podium" aria-label="منصة التتويج">
            {rows.slice(0, 3).map((player, index) => (
              <div
                key={player.id}
                className={`podium-step podium-${index + 1} ${player.id === playerId ? 'is-me' : ''}`}
              >
                <span className="podium-medal">{index + 1}</span>
                <strong className="podium-name">{player.name}</strong>
                <span className="podium-score">{player.score} نقطة</span>
                <span className="podium-block" aria-hidden="true" />
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card results-table-card">
        <div className="section-title-row">
          <h2>الترتيب النهائي</h2>
          <span className="chip" dir="ltr">{room.code}</span>
        </div>
        <div className="results-table-wrap">
          <table className="results-table">
            <thead>
              <tr>
                <th>المركز</th>
                <th>اللاعب</th>
                <th>النقاط</th>
                <th>أسرع إجابة</th>
                <th>خانات</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((player, index) => {
                const rank = player.rank ?? index + 1;
                return (
                  <tr key={player.id} className={player.id === playerId ? 'is-me' : ''}>
                    <td><span className={`rank-pill rank-${rank}`}>{rank}</span></td>
                    <td>
                      <strong>{player.name}</strong>
                      {player.id === playerId && <span className="you-tag">أنت</span>}
                    </td>
                    <td><strong>{player.score}</strong></td>
                    <td>{player.fastestWins || 0}</td>
                    <td>{player.wonSlots ?? player.top5Slots ?? 0}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="results-actions">
        {isHost ? (
          <>
            <button type="button" className="btn primary big" onClick={onRematch} disabled={busy}>
              {busy ? 'جاري تجهيز الجولة...' : 'جولة جديدة بنفس الفئات'}
            </button>
            <button type="button" className="btn ghost" onClick={onBackToLobby} disabled={busy}>
              تغيير الفئات (رجوع للوبي)
            </button>
          </>
        ) : (
          <div className="waiting-box">بانتظار المضيف لبدء جولة جديدة...</div>
        )}
        <button type="button" className="btn ghost" onClick={onLeave}>
          العودة للرئيسية
        </button>
      </section>
    </main>
  );
}
