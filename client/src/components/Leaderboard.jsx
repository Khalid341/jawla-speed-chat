import { memo } from 'react';

// Memoized: guesses and typing must not re-render the standings. The
// leaderboard array only changes identity on score/presence updates.
export default memo(function Leaderboard({ leaderboard, playerId, title = 'المتصدرون' }) {
  const entries = Array.isArray(leaderboard) ? leaderboard : [];

  return (
    <section className="leaderboard-card">
      <div className="section-title-row">
        <h3>{title}</h3>
        <span className="live-dot">مباشر</span>
      </div>
      {entries.length === 0 ? (
        <div className="empty-state">لا يوجد لاعبون بعد</div>
      ) : (
        <ol className="leaderboard-list">
          {entries.map((player, index) => {
            const rank = player.rank ?? index + 1;
            return (
              <li
                key={player.id}
                className={`leaderboard-row ${player.id === playerId ? 'is-me' : ''} ${rank <= 3 ? `top-${rank}` : ''}`}
              >
                <span className="leaderboard-rank">{rank}</span>
                <div className="leaderboard-person">
                  <strong>{player.name}</strong>
                  <span>{player.connected ? 'متصل' : 'غير متصل'}</span>
                </div>
                <div className="leaderboard-score">
                  <strong>{player.score}</strong>
                  <span>نقطة</span>
                </div>
                <div className="leaderboard-stats">
                  <span>{player.fastestWins || 0} أسرع</span>
                  <span>{player.wonSlots ?? player.top5Slots ?? 0} خانات</span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
});
