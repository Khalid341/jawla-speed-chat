import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { copyText, inviteLinkFor } from '../utils.js';
import CategoryIcon from './CategoryIcon.jsx';

// Arabic-insensitive search: ة/ه, ي/ى and hamza variants shouldn't hide
// a category ("اسلاميات" must find "إسلاميات").
function normalizeSearch(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

// Memoized: toggling one category (or a player joining) must not re-render
// all ~190 category buttons and their images — that was the lobby lag.
const CategoryButton = memo(function CategoryButton({ category, active, disabled, onToggle }) {
  const name = category.name;
  const unavailable = category.questionCount === 0;
  return (
    <button
      type="button"
      className={`category-btn ${active ? 'active' : ''}`}
      onClick={() => onToggle(name)}
      disabled={disabled}
      aria-pressed={active}
      title={unavailable ? 'لا توجد أسئلة متاحة لهذه الفئة' : undefined}
    >
      <span className="category-thumb">
        {category.image ? (
          <img src={category.image} alt="" width="42" height="42" loading="lazy" decoding="async" fetchPriority="low" referrerPolicy="no-referrer" />
        ) : (
          <CategoryIcon name={category.icon} size={18} />
        )}
      </span>
      <span className="category-btn-text">
        <strong>{name}</strong>
        <small>{unavailable ? 'غير متاح' : `${category.questionCount || 0} سؤال`}</small>
      </span>
      <span className="category-mark">{unavailable ? '—' : active ? '✓' : '+'}</span>
    </button>
  );
});

// Local slider state + debounced emit: dragging used to fire a settings
// update (and a full room broadcast + lobby re-render) on every tick.
function QuestionCountSlider({ value, disabled, onCommit }) {
  const [local, setLocal] = useState(value);
  const timerRef = useRef(null);
  useEffect(() => { setLocal(value); }, [value]);
  useEffect(() => () => clearTimeout(timerRef.current), []);
  const change = (next) => {
    setLocal(next);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => onCommit(next), 350);
  };
  return (
    <>
      <span className="setting-label">عدد الأسئلة: <strong>{local}</strong>{local >= 36 ? ' (كل خانات الفئات)' : ''}</span>
      <input
        type="range"
        min="6"
        max="36"
        step="1"
        value={local}
        aria-label="عدد الأسئلة"
        onChange={(event) => change(Number(event.target.value))}
        onPointerUp={() => { clearTimeout(timerRef.current); onCommit(local); }}
        onBlur={() => { clearTimeout(timerRef.current); onCommit(local); }}
        disabled={disabled}
      />
      <div className="range-labels"><span>6</span><span>36 (الكل)</span></div>
    </>
  );
}

export default function LobbyScreen({
  room,
  playerId,
  categories,
  isHost,
  onUpdateSettings,
  onStart,
  busy,
  notice,
}) {
  const [copied, setCopied] = useState('');
  const settings = room.settings || {};
  const selected = settings.categories || [];
  const antiSpam = settings.antiSpam || { enabled: true, mode: 'cooldown', cooldownMs: 1000, maxAttempts: 3 };
  const normalizedCategories = useMemo(
    () => categories.map((category) => (
      typeof category === 'string'
        ? { name: category, groupName: 'فئات أخرى', questionCount: null }
        : category
    )),
    [categories],
  );
  // Grouping depends only on the library, NOT on the selection — otherwise
  // every toggle rebuilt all groups and re-rendered the whole grid.
  const groupedCategories = useMemo(() => {
    const groups = new Map();
    const known = new Set();
    for (const category of normalizedCategories) {
      known.add(category.name);
      const groupName = category.groupName || 'فئات أخرى';
      if (!groups.has(groupName)) groups.set(groupName, []);
      groups.get(groupName).push(category);
    }
    return { groups: [...groups.entries()], known };
  }, [normalizedCategories]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const [activeGroup, setActiveGroup] = useState('all');
  const [categorySearch, setCategorySearch] = useState('');
  // Defer filtering ~190 categories so typing in search stays responsive.
  const deferredSearch = useDeferredValue(categorySearch);
  const visibleGroups = useMemo(() => {
    const term = normalizeSearch(deferredSearch);
    return groupedCategories.groups
      .filter(([groupName]) => activeGroup === 'all' || activeGroup === groupName)
      .map(([groupName, list]) => [
        groupName,
        list.filter((category) => !term || normalizeSearch(category.name).includes(term)),
      ])
      .filter(([, list]) => list.length > 0);
  }, [groupedCategories, activeGroup, deferredSearch]);

  const copyValue = async (value, label) => {
    const success = await copyText(value);
    if (success) {
      setCopied(label);
      setTimeout(() => setCopied(''), 1600);
    }
  };

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const isHostRef = useRef(isHost);
  isHostRef.current = isHost;
  const toggleCategory = useCallback((category) => {
    if (!isHostRef.current) return;
    const current = selectedRef.current;
    if (current.includes(category)) {
      onUpdateSettings({ categories: current.filter((item) => item !== category) });
      return;
    }
    if (current.length >= 6) return;
    onUpdateSettings({ categories: [...current, category] });
  }, [onUpdateSettings]);

  const updateAntiSpam = (patch) => {
    if (!isHost) return;
    onUpdateSettings({ antiSpam: { ...antiSpam, ...patch } });
  };

  // If the library reloads and the active group disappears, fall back to all.
  useEffect(() => {
    if (activeGroup !== 'all' && !groupedCategories.groups.some(([name]) => name === activeGroup)) {
      setActiveGroup('all');
    }
  }, [activeGroup, groupedCategories]);

  const players = room.players || [];
  const link = inviteLinkFor(room.code);
  const canStart = isHost && selected.length === 6 && players.length > 0;

  return (
    <main className="lobby-page">
      {notice && <div className="alert fixed-alert">{notice}</div>}

      <div className="lobby-grid">
        <section className="lobby-main">
          <div className="card invite-card">
            <div className="section-title-row">
              <div>
                <span className="eyebrow">ادعُ أصدقاءك</span>
                <h2>كود الغرفة</h2>
              </div>
              <button type="button" className="btn ghost small" onClick={() => copyValue(link, 'link')}>
                {copied === 'link' ? 'تم النسخ' : 'نسخ الرابط'}
              </button>
            </div>
            <div className="code-row">
              <strong className="room-code" dir="ltr">{room.code}</strong>
              <button type="button" className="btn primary" onClick={() => copyValue(room.code, 'code')}>
                {copied === 'code' ? 'تم النسخ' : 'نسخ الكود'}
              </button>
            </div>
            <p className="muted small-text">شارك الكود أو الرابط، وسيدخل أصدقاؤك بأسمائهم فقط.</p>
          </div>

          <div className="card players-card">
            <div className="section-title-row">
              <h2>اللاعبون</h2>
              <span className="chip">{players.length} لاعب</span>
            </div>
            <ul className="player-list">
              {players.map((player) => (
                <li key={player.id} className={`player-row ${player.id === playerId ? 'is-me' : ''}`}>
                  <span className={`presence-dot ${player.connected ? 'online' : 'offline'}`} />
                  <div className="player-info">
                    <strong>{player.name}</strong>
                    <span>
                      {player.id === playerId ? 'أنت' : player.connected ? 'متصل' : 'غير متصل'}
                    </span>
                  </div>
                  {player.id === room.hostId && <span className="badge host">المضيف</span>}
                </li>
              ))}
            </ul>
          </div>

          <div className="card settings-card">
            <div className="section-title-row">
              <div>
                <span className="eyebrow">مكتبة الفئات</span>
                <h2>اختر 6 فئات</h2>
              </div>
              <span className={`chip ${selected.length === 6 ? 'success' : 'warning'}`}>
                تم اختيار {selected.length} / 6 فئات
              </span>
            </div>
            <div className="selection-progress" aria-hidden="true">
              <div
                className="selection-progress-fill"
                style={{ transform: `scaleX(${Math.min(1, selected.length / 6)})` }}
              />
            </div>

            <div className="selected-categories-bar">
              <span className="selected-label">الفئات المختارة</span>
              <div className="selected-chips">
                {selected.length === 0 && <span className="muted small-text">لم تختر فئات بعد</span>}
                {selected.map((name) => (
                  <button
                    key={name}
                    type="button"
                    className="selected-chip"
                    onClick={() => toggleCategory(name)}
                    disabled={!isHost}
                    title="إزالة الفئة"
                  >
                    {name}
                    <span>×</span>
                  </button>
                ))}
              </div>
              {isHost && selected.length > 0 && (
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => onUpdateSettings({ categories: [] })}
                >
                  مسح الكل
                </button>
              )}
            </div>

            <div className="category-toolbar">
              <input
                type="search"
                className="picker-search"
                value={categorySearch}
                onChange={(event) => setCategorySearch(event.target.value)}
                placeholder="ابحث عن فئة..."
                aria-label="ابحث عن فئة"
              />
              <div className="group-tabs">
                <button
                  type="button"
                  className={activeGroup === 'all' ? 'active' : ''}
                  onClick={() => setActiveGroup('all')}
                >
                  الكل
                </button>
                {groupedCategories.groups.map(([groupName, list]) => (
                  <button
                    key={groupName}
                    type="button"
                    className={activeGroup === groupName ? 'active' : ''}
                    onClick={() => setActiveGroup(groupName)}
                  >
                    {groupName}
                    <span>{list.length}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="btn accent small random-btn"
                onClick={() => isHost && onUpdateSettings({ randomCategories: true })}
                disabled={!isHost}
              >
                اختيار عشوائي
              </button>
            </div>

            {visibleGroups.map(([groupName, list]) => (
              <div className="category-group" key={groupName}>
                <h3 className="category-group-title">{groupName}</h3>
                <div className="category-grid">
                  {list.map((category) => {
                    const active = selectedSet.has(category.name);
                    return (
                      <CategoryButton
                        key={`${category.id || category.name}-${category.name}`}
                        category={category}
                        active={active}
                        disabled={!isHost || category.questionCount === 0 || (!active && selected.length >= 6)}
                        onToggle={toggleCategory}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
            {visibleGroups.length === 0 && (
              <div className="empty-state">لا توجد فئات تطابق البحث.</div>
            )}

            <div className="settings-row">
              <span className="muted small-text">اختر 6 فئات يدويًا، ثم اختر الأسئلة التي تريد لعبها.</span>
            </div>

            <div className="settings-divider" />

            <div className="settings-grid">
              <div className="setting-block">
                <span className="setting-label">مدة السؤال</span>
                <div className="segmented">
                  {[10, 20, 30].map((duration) => (
                    <button
                      key={duration}
                      type="button"
                      className={(settings.questionDuration ?? settings.duration ?? 20) === duration ? 'active' : ''}
                      onClick={() => isHost && onUpdateSettings({ questionDuration: duration })}
                      disabled={!isHost}
                    >
                      {duration} ثانية
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-block">
                <span className="setting-label">نظام النقاط</span>
                <div className="segmented">
                  <button
                    type="button"
                    className={settings.scoring === 'first' ? 'active' : ''}
                    onClick={() => isHost && onUpdateSettings({ scoring: 'first' })}
                    disabled={!isHost}
                  >
                    الأول فقط
                  </button>
                  <button
                    type="button"
                    className={settings.scoring === 'top3' ? 'active' : ''}
                    onClick={() => isHost && onUpdateSettings({ scoring: 'top3' })}
                    disabled={!isHost}
                  >
                    الثلاثة الأوائل
                  </button>
                </div>
              </div>

              <div className="setting-block">
                <QuestionCountSlider
                  value={settings.questionCount || 36}
                  disabled={!isHost}
                  onCommit={(count) => isHost && onUpdateSettings({ questionCount: count })}
                />
              </div>

              <div className="setting-block">
                <span className="setting-label">منع السبام</span>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={antiSpam.enabled !== false}
                    onChange={(event) => updateAntiSpam({ enabled: event.target.checked })}
                    disabled={!isHost}
                  />
                  <span>تفعيل منع السبام</span>
                </label>
                <div className="segmented small">
                  <button
                    type="button"
                    className={antiSpam.mode === 'cooldown' ? 'active' : ''}
                    onClick={() => updateAntiSpam({ mode: 'cooldown' })}
                    disabled={!isHost || antiSpam.enabled === false}
                  >
                    مهلة ثانية
                  </button>
                  <button
                    type="button"
                    className={antiSpam.mode === 'maxAttempts' ? 'active' : ''}
                    onClick={() => updateAntiSpam({ mode: 'maxAttempts' })}
                    disabled={!isHost || antiSpam.enabled === false}
                  >
                    حد المحاولات
                  </button>
                </div>
                {antiSpam.mode === 'maxAttempts' && (
                  <label className="inline-select">
                    <span>المحاولات لكل سؤال</span>
                    <select
                      value={antiSpam.maxAttempts || 3}
                      onChange={(event) => updateAntiSpam({ maxAttempts: Number(event.target.value) })}
                      disabled={!isHost || antiSpam.enabled === false}
                    >
                      {[1, 2, 3, 4, 5].map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </div>
          </div>

        </section>

        <aside className="lobby-side">
          <div className="card side-card">
            <span className="eyebrow">جاهز للبدء؟</span>
            <h2>ملخص الجولة</h2>
            <div className="side-summary">
              <span>الفئات المختارة <strong>{selected.length} / 6</strong></span>
              <span>اختيار النقاط <strong>200 / 400 / 600</strong></span>
            </div>
            <ul className="rules-list">
              <li>السؤال يظهر للجميع في نفس اللحظة.</li>
              <li>اكتب الإجابة في شريط الشات بالأسفل.</li>
              <li>أول إجابة صحيحة تظهر بالأخضر مع زمنها.</li>
              <li>توب 5: كل خانة تُكتشف تأخذ نقاطها.</li>
            </ul>
            {isHost ? (
              <button
                type="button"
                className="btn primary full big"
                onClick={onStart}
                disabled={!canStart || busy}
              >
                {busy ? 'جاري البدء...' : 'ابدأ الجولة'}
              </button>
            ) : (
              <div className="waiting-box">بانتظار المضيف لبدء الجولة...</div>
            )}
            {isHost && selected.length !== 6 && (
              <p className="hint-text">اختر 6 فئات أولاً لتفعيل زر البدء.</p>
            )}
            {isHost && selected.length === 6 && (
              <p className="hint-text success-hint">
                بعد البدء اختر فئة ونقاط 200 أو 400 أو 600 من اللوحة.
              </p>
            )}
          </div>
        </aside>
      </div>
    </main>
  );
}
