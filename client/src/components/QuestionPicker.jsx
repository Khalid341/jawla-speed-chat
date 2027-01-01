import { useEffect, useMemo, useState } from 'react';
import { SERVER_URL } from '../socket.js';

const TYPE_LABELS = { text: 'نصي', image: 'صورة', letter: 'حرف', top5: 'توب 5' };
const MAX_SELECTED = 30;

export default function QuestionPicker({
  categories,
  selectedIds,
  onChange,
  isHost,
}) {
  const [activeCategory, setActiveCategory] = useState(categories[0] || '');
  const [cache, setCache] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [localSelected, setLocalSelected] = useState(selectedIds || []);

  useEffect(() => {
    setLocalSelected(selectedIds || []);
  }, [selectedIds]);

  useEffect(() => {
    if (!categories.length) {
      setActiveCategory('');
      return;
    }
    if (!categories.includes(activeCategory)) setActiveCategory(categories[0]);
  }, [categories, activeCategory]);

  useEffect(() => {
    if (!activeCategory || cache[activeCategory]) return undefined;
    let active = true;
    setLoading(true);
    setError('');
    fetch(`${SERVER_URL}/api/questions?category=${encodeURIComponent(activeCategory)}&limit=1000`)
      .then((response) => response.json())
      .then((data) => {
        if (!active) return;
        if (data?.ok) {
          setCache((previous) => ({ ...previous, [activeCategory]: data.questions || [] }));
        } else {
          setError(data?.error?.message || 'تعذر تحميل الأسئلة');
        }
      })
      .catch(() => {
        if (active) setError('تعذر الاتصال بالسيرفر');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeCategory, cache]);

  const questions = cache[activeCategory] || [];
  const selectedSet = useMemo(() => new Set(localSelected), [localSelected]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return questions.filter((question) => {
      if (typeFilter !== 'all' && question.type !== typeFilter) return false;
      if (term && !String(question.question || '').toLowerCase().includes(term)) return false;
      return true;
    });
  }, [questions, search, typeFilter]);

  const toggle = (id) => {
    if (!isHost) return;
    let next;
    if (selectedSet.has(id)) {
      next = localSelected.filter((item) => item !== id);
    } else {
      if (localSelected.length >= MAX_SELECTED) return;
      next = [...localSelected, id];
    }
    setLocalSelected(next);
    onChange(next);
  };

  const clear = () => {
    if (!isHost) return;
    setLocalSelected([]);
    onChange([]);
  };

  if (!categories.length) {
    return (
      <div className="question-picker">
        <div className="section-title-row">
          <div>
            <span className="eyebrow">اختيار الأسئلة</span>
            <h2>اختر الأسئلة بنفسك</h2>
          </div>
        </div>
        <div className="empty-state">اختر الفئات أولاً لتظهر لك الأسئلة المتاحة.</div>
      </div>
    );
  }

  return (
    <div className="question-picker">
      <div className="section-title-row">
        <div>
          <span className="eyebrow">اختيار الأسئلة</span>
          <h2>اختر الأسئلة بنفسك</h2>
        </div>
        <span className={`chip ${localSelected.length ? 'success' : ''}`}>
          {localSelected.length} / {MAX_SELECTED} سؤال
        </span>
      </div>

      <p className="muted small-text picker-hint">
        اختر الأسئلة التي تريد لعبها يدويًا من الفئات المحددة. يجب اختيار سؤال واحد على الأقل.
      </p>

      <div className="picker-tabs">
        {categories.map((category) => (
          <button
            key={category}
            type="button"
            className={`picker-tab ${activeCategory === category ? 'active' : ''}`}
            onClick={() => setActiveCategory(category)}
          >
            {category}
            {cache[category] ? <span>{cache[category].length}</span> : null}
          </button>
        ))}
      </div>

      <div className="picker-toolbar">
        <input
          type="search"
          className="picker-search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="ابحث في أسئلة الفئة..."
        />
        <div className="segmented small">
          {[
            ['all', 'الكل'],
            ['text', 'نصي'],
            ['image', 'صورة'],
            ['letter', 'حرف'],
            ['top5', 'توب 5'],
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={typeFilter === value ? 'active' : ''}
              onClick={() => setTypeFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {localSelected.length > 0 && isHost && (
          <button type="button" className="btn ghost small" onClick={clear}>
            مسح الاختيار
          </button>
        )}
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="question-pick-list">
        {loading && <div className="empty-state">جاري تحميل الأسئلة...</div>}
        {!loading && filtered.length === 0 && (
          <div className="empty-state">لا توجد أسئلة مطابقة في هذه الفئة.</div>
        )}
        {!loading && filtered.map((question) => {
          const active = selectedSet.has(question.id);
          const disabled = !isHost || (!active && localSelected.length >= MAX_SELECTED);
          return (
            <button
              key={question.id}
              type="button"
              className={`question-pick ${active ? 'selected' : ''}`}
              onClick={() => toggle(question.id)}
              disabled={disabled}
              aria-pressed={active}
            >
              <span className="pick-check">{active ? '✓' : '+'}</span>
              <span className="pick-body">
                <span className="pick-meta">
                  <span className={`chip type-${question.type}`}>{TYPE_LABELS[question.type] || 'نصي'}</span>
                  <span className="chip points-chip">{question.points} نقطة</span>
                  <span className="pick-category">{question.category}</span>
                </span>
                <span className="pick-question">{question.question}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
