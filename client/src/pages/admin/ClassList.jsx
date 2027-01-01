import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import { EmptyState, ErrorState } from '../../components/ui/States';
import StudentQuickView from '../../components/students/StudentQuickView';
import {
  PerformanceMeter, RankValue, StatusBadge, StreamValue, StudentAvatar
} from '../../components/students/StudentVisuals';
import { formatAverage, fullName, studentIdOf } from '../../components/students/studentUtils';
import { useRoleFlags } from '../../utils/portal';
import '../pages.css';
import './Students.css';
import './ClassList.css';

const DEFAULT_FILTERS = {
  search: '', grade: '', section: '', sex: '', stream: '', year: '', suspended: ''
};

const GRADES = [7, 8, 9, 10, 11, 12];

// Average bands used by Class Pulse. They mirror the school's existing 0–100
// marking scale; a student with no complete set of subject marks lands in
// `none` instead of being counted as a zero.
const BANDS = [
  { id: 'high', label: '85+', longLabel: 'Average 85 and above', tone: 'green', test: (avg) => avg != null && avg >= 85 },
  { id: 'good', label: '70–84', longLabel: 'Average 70 to under 85', tone: 'blue', test: (avg) => avg != null && avg >= 70 && avg < 85 },
  { id: 'fair', label: '50–69', longLabel: 'Average 50 to under 70', tone: 'amber', test: (avg) => avg != null && avg >= 50 && avg < 70 },
  { id: 'low', label: 'Below 50', longLabel: 'Average below 50', tone: 'red', test: (avg) => avg != null && avg < 50 },
  { id: 'none', label: 'No marks', longLabel: 'No complete marks', tone: 'muted', test: (avg) => avg == null }
];
const BAND_BY_ID = Object.fromEntries(BANDS.map((band) => [band.id, band]));

function gradeOf(student) {
  return student?.grade ?? student?.grade_level ?? null;
}

function groupKeyOf(student) {
  return `${gradeOf(student)}|${student?.section ?? ''}`;
}

function sexLabel(value) {
  if (value === 'M') return 'Male';
  if (value === 'F') return 'Female';
  return value || '—';
}

function classLabel(student) {
  return `Grade ${gradeOf(student) ?? '—'} · Section ${student?.section || '—'}`;
}

function roleCopy(role, isHomeroomRole, isTeacher) {
  if (isHomeroomRole) {
    return {
      eyebrow: 'Homeroom workspace',
      subtitle: 'Your homeroom at a glance: a live class pulse, recorded averages, ranks and quick access to marks.',
      scope: 'Scoped to your assigned homeroom classes only — other classes stay out of view.',
      emptyTitle: 'No homeroom class assigned yet',
      emptyHint: 'Your account is not assigned to a homeroom class. Ask the director or academic coordinator to assign one, and the roster will appear here.'
    };
  }
  if (isTeacher) {
    return {
      eyebrow: 'Teaching workspace',
      subtitle: 'Every class grouped by section with a live class pulse, recorded averages, ranks and quick access to marks.',
      scope: 'Read-only teaching view. Open a student to see their quick profile or jump straight to marks.',
      emptyTitle: 'No students found',
      emptyHint: 'Students appear here once they are enrolled in the classes you can view.'
    };
  }
  if (role === 'academics') {
    return {
      eyebrow: 'Academic workspace',
      subtitle: 'Every class grouped by section with a live class pulse, recorded averages, ranks and quick access to marks.',
      scope: 'Academic workspace view across every grade and section.',
      emptyTitle: 'No students found',
      emptyHint: 'Students appear here once they are enrolled and placed in a class.'
    };
  }
  return {
    eyebrow: 'School roster',
    subtitle: 'Every class grouped by section with a live class pulse, recorded averages, ranks and quick access to marks.',
    scope: 'School-wide view across every grade and section.',
    emptyTitle: 'No students found',
    emptyHint: 'Students appear here once they are enrolled and placed in a class.'
  };
}

function summarize(rows) {
  const total = rows.length;
  const marked = rows.filter((row) => row.avg != null && Number.isFinite(row.avg));
  const average = marked.length
    ? Math.round((marked.reduce((sum, row) => sum + row.avg, 0) / marked.length) * 100) / 100
    : null;
  const sortedDesc = [...marked].sort((a, b) => b.avg - a.avg);
  const sortedAsc = [...marked].sort((a, b) => a.avg - b.avg);
  const belowAverage = average == null
    ? []
    : sortedAsc.filter((row) => row.avg < average);
  const bandCounts = Object.fromEntries(
    BANDS.map((band) => [band.id, rows.filter((row) => band.test(row.avg)).length])
  );
  return {
    total,
    markedCount: marked.length,
    average,
    top: sortedDesc[0] || null,
    topThree: sortedDesc.slice(0, 3),
    belowAverage,
    belowAverageCount: belowAverage.length,
    bandCounts
  };
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const copied = document.execCommand && document.execCommand('copy');
  document.body.removeChild(area);
  if (!copied) throw new Error('Clipboard is unavailable.');
}

function LoadingSkeleton() {
  return (
    <div role="status" aria-live="polite">
      <span className="cl-sr">Loading class roster…</span>
      <div className="cl-pulse cl-skel-panel" aria-hidden="true">
        <div className="cl-skel cl-skel-title" />
        <div className="cl-pulse-body">
          <div className="cl-skel cl-skel-ring" />
          <div className="cl-skel-lines">
            {[0, 1, 2, 3].map((i) => <span className="cl-skel cl-skel-line" key={i} />)}
          </div>
          <div className="cl-skel-lines">
            {[0, 1, 2].map((i) => <span className="cl-skel cl-skel-line" key={i} />)}
          </div>
        </div>
      </div>
      <div className="cl-directory cl-skel-panel" aria-hidden="true">
        <div className="cl-skel cl-skel-title" />
        {[0, 1, 2, 3, 4].map((i) => (
          <div className="cl-skel-row" key={i}>
            <span className="cl-skel cl-skel-avatar" />
            <span className="cl-skel cl-skel-line cl-skel-grow" />
            <span className="cl-skel cl-skel-pill" />
          </div>
        ))}
      </div>
    </div>
  );
}

function StudentCell({ row, onOpen }) {
  const name = fullName(row.student);
  const id = studentIdOf(row.student);
  return (
    <button
      type="button"
      className="cl-person"
      onClick={() => onOpen(row)}
      aria-label={`Open quick profile for ${name}`}
    >
      <StudentAvatar student={row.student} size={36} />
      <span className="cl-person-copy">
        <span className="cl-person-name">{name}</span>
        <span className="cl-person-id">{id || 'No student ID'}</span>
      </span>
    </button>
  );
}

function PulseList({ title, hint, icon, rows, onOpen, empty, showClass }) {
  return (
    <div className="cl-mini-list">
      <div className="cl-block-head">
        <h3><Icon name={icon} size={14} /> {title}</h3>
        <span>{hint}</span>
      </div>
      {rows.length ? (
        <div className="cl-mini-rows">
          {rows.map((row) => (
            <button
              type="button"
              key={row.student._id || studentIdOf(row.student)}
              className="cl-mini-row"
              onClick={() => onOpen(row)}
              aria-label={`Open quick profile for ${fullName(row.student)}`}
            >
              <StudentAvatar student={row.student} size={28} />
              <span className="cl-mini-copy">
                <strong>{fullName(row.student)}</strong>
                <small>
                  {showClass
                    ? `${classLabel(row.student)} · ${studentIdOf(row.student)}`
                    : `${studentIdOf(row.student)} · Rank #${row.rank ?? '—'}`}
                </small>
              </span>
              <span className="cl-mini-score">{formatAverage(row.avg)}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="cl-mini-empty">{empty}</p>
      )}
    </div>
  );
}

function ClassPulse({
  groups, allSummary, groupSummaries, currentKey, onChooseClass,
  bandFilter, onToggleBand, onOpenRow
}) {
  const pulse = currentKey === 'all' ? allSummary : (groupSummaries.get(currentKey) || allSummary);
  const currentGroup = currentKey === 'all' ? null : groups.find((group) => group.key === currentKey);
  const ringValue = pulse.average == null ? 0 : Math.max(0, Math.min(100, pulse.average));
  const scopeLabel = currentGroup
    ? `Grade ${currentGroup.grade} · Section ${currentGroup.section}`
    : 'All classes in view';

  return (
    <section className="cl-pulse" aria-labelledby="cl-pulse-title">
      <div className="cl-pulse-head">
        <div className="cl-pulse-heading">
          <div className="cl-section-title">
            <span className="cl-section-icon"><Icon name="activity" size={17} /></span>
            <h2 id="cl-pulse-title">Class Pulse</h2>
            <span className="cl-live-badge"><span className="cl-live-dot" aria-hidden="true" /> Live</span>
          </div>
          <p className="cl-section-sub">
            {scopeLabel} · computed from the averages and ranks already recorded, with nothing predicted.
          </p>
        </div>
        {groups.length > 1 && (
          <div className="cl-tabs cl-no-print" role="group" aria-label="Choose a class for Class Pulse">
            <button
              type="button"
              className={currentKey === 'all' ? 'is-active' : ''}
              aria-pressed={currentKey === 'all'}
              onClick={() => onChooseClass('all')}
            >
              All classes <span className="cl-tab-count">{allSummary.total}</span>
            </button>
            {groups.map((group) => (
              <button
                type="button"
                key={group.key}
                className={currentKey === group.key ? 'is-active' : ''}
                aria-pressed={currentKey === group.key}
                onClick={() => onChooseClass(group.key)}
              >
                Grade {group.grade} · {group.section} <span className="cl-tab-count">{group.rows.length}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="cl-pulse-body">
        <div className="cl-pulse-score">
          <div
            className="cl-ring-wrap"
            role="img"
            aria-label={pulse.average != null
              ? `Class average ${formatAverage(pulse.average)} out of 100`
              : 'No class average yet — no complete marks in this view'}
          >
            <svg viewBox="0 0 120 120" className="cl-ring" aria-hidden="true">
              <defs>
                <linearGradient id="clRingGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="var(--primary)" />
                  <stop offset="100%" stopColor="var(--secondary)" />
                </linearGradient>
              </defs>
              <circle className="cl-ring-track" cx="60" cy="60" r="50" />
              {pulse.average != null && (
                <circle
                  key={`${currentKey}-${pulse.average}`}
                  className="cl-ring-fill"
                  cx="60"
                  cy="60"
                  r="50"
                  pathLength="100"
                  strokeDasharray="100"
                  strokeDashoffset={100 - ringValue}
                  stroke="url(#clRingGradient)"
                />
              )}
            </svg>
            <div className="cl-ring-center">
              <strong>{pulse.average != null ? formatAverage(pulse.average) : '—'}</strong>
              <span>{pulse.average != null ? '/ 100' : 'no marks yet'}</span>
            </div>
          </div>
          <div className="cl-score-copy">
            <span className="cl-kicker">Class average</span>
            <strong>
              {pulse.markedCount
                ? `${pulse.markedCount} of ${pulse.total} student${pulse.total === 1 ? '' : 's'} with complete marks`
                : 'No complete mark sets yet'}
            </strong>
            <span>
              {pulse.top
                ? `Top recorded average: ${fullName(pulse.top.student)} · ${formatAverage(pulse.top.avg)}`
                : 'Averages appear once every subject has a recorded mark.'}
            </span>
          </div>
        </div>

        <div className="cl-pulse-dist">
          <div className="cl-block-head">
            <h3>Score distribution</h3>
            <span>Click a band to filter the roster</span>
          </div>
          <div className="cl-band-list" role="group" aria-label="Average score bands">
            {BANDS.map((band) => {
              const count = pulse.bandCounts[band.id] || 0;
              const pct = pulse.total ? Math.round((count / pulse.total) * 100) : 0;
              const active = bandFilter === band.id;
              return (
                <button
                  type="button"
                  key={band.id}
                  className={`cl-band-row cl-band-${band.tone}${active ? ' is-active' : ''}`}
                  onClick={() => onToggleBand(band.id)}
                  aria-pressed={active}
                  aria-label={`${band.longLabel}: ${count} student${count === 1 ? '' : 's'}. ${active ? 'Selected; click to clear.' : 'Click to filter the roster.'}`}
                  title={`${pct}% of students in view`}
                >
                  <span className="cl-band-label">{band.label}</span>
                  <span className="cl-band-track">
                    <span className="cl-band-fill" style={{ width: count ? `${Math.max(4, pct)}%` : '0%' }} />
                  </span>
                  <span className="cl-band-count">{count}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="cl-pulse-lists">
          <PulseList
            icon="trophy"
            title={currentGroup ? 'Top of class' : 'Top performers'}
            hint="Highest recorded averages"
            rows={pulse.topThree}
            onOpen={onOpenRow}
            empty="No complete averages yet."
            showClass={!currentGroup}
          />
          <PulseList
            icon="heart"
            title={currentGroup ? 'Below class average' : 'Below average'}
            hint={pulse.belowAverageCount
              ? `${pulse.belowAverageCount} below the mean`
              : 'Nobody below the mean'}
            rows={pulse.belowAverage.slice(0, 3)}
            onOpen={onOpenRow}
            empty="Every student with complete marks is at or above the average."
            showClass={!currentGroup}
          />
        </div>
      </div>

      <p className="cl-pulse-note">
        <Icon name="info" size={13} />
        Missing marks are never counted as zero. Averages and ranks use the school's existing subject and marking rules.
      </p>
    </section>
  );
}

export default function AdminClassList() {
  const { base, isRegistrar, isTeacher, role } = useRoleFlags();
  const isHomeroomRole = role === 'homeroom_teacher';
  const canViewMarks = !isRegistrar;

  const [students, setStudents] = useState([]);
  const [metrics, setMetrics] = useState({});
  const [sections, setSections] = useState([]);
  const [knownStreams, setKnownStreams] = useState([]);
  const [knownYears, setKnownYears] = useState([]);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [activeClass, setActiveClass] = useState('all');
  const [bandFilter, setBandFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [quickView, setQuickView] = useState(null);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const copy = roleCopy(role, isHomeroomRole, isTeacher);

  const params = useMemo(() => {
    const next = {};
    Object.entries(filters).forEach(([key, value]) => {
      const trimmed = String(value || '').trim();
      if (trimmed) next[key] = trimmed;
    });
    return next;
  }, [filters]);

  useEffect(() => {
    let live = true;
    // Text search waits for typing to settle; selects and dropdowns apply at
    // once so the roster feels immediate.
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError('');
      api.get('/admin/class-list', { params })
        .then((res) => {
          if (!live) return;
          const nextStudents = Array.isArray(res.data?.students) ? res.data.students : [];
          setStudents(nextStudents);
          setMetrics(res.data?.metrics || {});
          setSections(Array.isArray(res.data?.sections) ? res.data.sections : []);
          setKnownStreams((prev) => [
            ...new Set([...prev, ...nextStudents.map((student) => student.stream).filter(Boolean)])
          ].sort());
          setKnownYears((prev) => [
            ...new Set([...prev, ...nextStudents.map((student) => student.academicYear).filter(Boolean)])
          ].sort());
        })
        .catch((err) => {
          if (!live) return;
          setError(err?.response?.data?.error || 'Could not load the class list.');
          setStudents([]);
          setMetrics({});
          setSections([]);
        })
        .finally(() => {
          if (!live) return;
          setLoading(false);
          setLoaded(true);
        });
    }, filters.search.trim() ? 280 : 0);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [params, reloadTick, filters.search]);

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  const showToast = (kind, message) => {
    setToast({ kind, message });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  };

  const setFilter = (key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setActiveClass('all');
    setBandFilter('');
  };

  const resetAll = () => {
    setFilters(DEFAULT_FILTERS);
    setActiveClass('all');
    setBandFilter('');
  };

  const chooseClass = (key) => {
    setActiveClass(key);
    setBandFilter('');
  };

  const toggleBand = (id) => {
    setBandFilter((prev) => (prev === id ? '' : id));
  };

  const copyStudentId = async (student) => {
    try {
      await copyText(studentIdOf(student));
      showToast('success', `Student ID ${studentIdOf(student)} copied.`);
    } catch {
      showToast('error', 'Could not copy the student ID. Select it manually instead.');
    }
  };

  const activeFilterChips = useMemo(() => {
    const chips = [];
    if (filters.search.trim()) chips.push({ key: 'search', label: `Search: “${filters.search.trim()}”` });
    if (filters.grade) chips.push({ key: 'grade', label: `Grade ${filters.grade}` });
    if (filters.section) chips.push({ key: 'section', label: `Section ${filters.section}` });
    if (filters.stream) chips.push({ key: 'stream', label: filters.stream });
    if (filters.sex) chips.push({ key: 'sex', label: sexLabel(filters.sex) });
    if (filters.suspended) chips.push({ key: 'suspended', label: filters.suspended === 'true' ? 'Suspended' : 'Active' });
    if (filters.year.trim()) chips.push({ key: 'year', label: `Year ${filters.year.trim()}` });
    return chips;
  }, [filters]);

  const hasActiveFilters = activeFilterChips.length > 0;

  const enriched = useMemo(() => students.map((student) => {
    const key = groupKeyOf(student);
    const metric = (metrics[key] || []).find(
      (entry) => String(entry.studentId) === String(studentIdOf(student))
    );
    const rawAvg = metric?.avg;
    const numericAvg = rawAvg != null && rawAvg !== '' ? Number(rawAvg) : NaN;
    return {
      student,
      key,
      avg: Number.isFinite(numericAvg) ? numericAvg : null,
      rank: metric?.rank ?? null
    };
  }), [students, metrics]);

  const groups = useMemo(() => {
    const byKey = new Map();
    enriched.forEach((row) => {
      if (!byKey.has(row.key)) {
        byKey.set(row.key, {
          key: row.key,
          grade: gradeOf(row.student),
          section: row.student.section || '—',
          rows: []
        });
      }
      byKey.get(row.key).rows.push(row);
    });
    return [...byKey.values()];
  }, [enriched]);

  const allSummary = useMemo(() => summarize(enriched), [enriched]);
  const groupSummaries = useMemo(
    () => new Map(groups.map((group) => [group.key, summarize(group.rows)])),
    [groups]
  );

  // With a single homeroom class there is nothing to switch between, so the
  // pulse opens on that class instead of showing a redundant "All classes" tab.
  const soleGroupKey = groups.length === 1 ? groups[0].key : 'all';
  const requestedKey = activeClass === 'all' ? soleGroupKey : activeClass;
  const currentKey = requestedKey !== 'all' && groups.some((group) => group.key === requestedKey)
    ? requestedKey
    : 'all';
  const currentGroup = currentKey === 'all' ? null : groups.find((group) => group.key === currentKey);
  const scopedRows = currentKey === 'all' ? enriched : (currentGroup?.rows || []);

  const bandDef = bandFilter ? BAND_BY_ID[bandFilter] : null;
  const visibleGroups = groups
    .filter((group) => currentKey === 'all' || group.key === currentKey)
    .map((group) => ({
      ...group,
      visibleRows: bandDef ? group.rows.filter((row) => bandDef.test(row.avg)) : group.rows,
      summary: groupSummaries.get(group.key)
    }))
    .filter((group) => group.visibleRows.length > 0);
  const visibleCount = visibleGroups.reduce((sum, group) => sum + group.visibleRows.length, 0);

  const sectionOptions = useMemo(() => {
    const baseSections = sections.length ? sections : ['A', 'B', 'C', 'D'];
    const merged = new Set(baseSections.filter(Boolean));
    if (filters.section) merged.add(filters.section);
    return [...merged];
  }, [sections, filters.section]);

  const hasEmptyFilters = hasActiveFilters || Boolean(bandFilter);
  const emptyTitle = hasEmptyFilters ? 'No students match these filters' : copy.emptyTitle;
  const emptyHint = hasEmptyFilters
    ? 'Try a different search or clear one of the active filters to bring the roster back.'
    : copy.emptyHint;

  const resultCount = hasEmptyFilters && visibleCount !== scopedRows.length
    ? `${visibleCount} of ${scopedRows.length} students shown`
    : `${visibleCount} student${visibleCount === 1 ? '' : 's'}`;

  return (
    <div className="page fade-in cl-page">
      <header className="cl-hero">
        <div className="cl-hero-copy">
          <div className="cl-eyebrow"><Icon name="clipboard" size={14} /> {copy.eyebrow}</div>
          <div className="cl-title-row">
            <h1>Class list</h1>
            <span className="cl-count-pill">
              <Icon name="users" size={13} />
              {loaded ? `${students.length} student${students.length === 1 ? '' : 's'}` : 'Loading'}
            </span>
          </div>
          <p className="cl-hero-sub">{copy.subtitle}</p>
          <p className="cl-scope"><Icon name="shield" size={13} /> {copy.scope}</p>
        </div>
        <div className="cl-hero-actions cl-no-print">
          <button
            type="button"
            className="btn btn-outline cl-hero-button"
            onClick={() => window.print()}
            disabled={!loaded || loading}
          >
            <Icon name="print" size={16} /> Print roster
          </button>
          <button
            type="button"
            className="btn btn-outline cl-hero-button"
            onClick={() => setReloadTick((tick) => tick + 1)}
            disabled={loading}
          >
            <Icon name="refresh" size={16} className={loading ? 'cl-spin' : ''} /> Refresh
          </button>
        </div>
      </header>

      {loading && !loaded ? (
        <LoadingSkeleton />
      ) : error ? (
        <div className="cl-directory cl-state-panel">
          <ErrorState title="Could not load the class list" message={error} onRetry={() => setReloadTick((tick) => tick + 1)} />
        </div>
      ) : (
        <>
          {students.length > 0 && (
            <ClassPulse
              groups={groups}
              allSummary={allSummary}
              groupSummaries={groupSummaries}
              currentKey={currentKey}
              onChooseClass={chooseClass}
              bandFilter={bandFilter}
              onToggleBand={toggleBand}
              onOpenRow={setQuickView}
            />
          )}

          <section className="cl-directory" aria-busy={loading} aria-label="Class roster">
            {loading && <span className="cl-load-bar" aria-hidden="true" />}
            <div className="cl-directory-head">
              <div>
                <div className="cl-dir-title-row">
                  <h2>
                    {currentGroup
                      ? `Grade ${currentGroup.grade} · Section ${currentGroup.section}`
                      : 'Class roster'}
                  </h2>
                  <span className="cl-result-count" aria-live="polite">{resultCount}</span>
                  {bandDef && (
                    <button
                      type="button"
                      className="cl-chip cl-chip-band"
                      onClick={() => setBandFilter('')}
                      aria-label={`Remove average band filter ${bandDef.label}`}
                    >
                      {bandDef.label} average <Icon name="x" size={12} />
                    </button>
                  )}
                </div>
                <p>Open a student for a quick profile, or jump straight to their marks.</p>
              </div>
            </div>

            <div className="cl-filters cl-no-print">
              <div className="cl-filter-grid">
                <label className="cl-field cl-filter-search">
                  <span>Search</span>
                  <span className="cl-search-control">
                    <Icon name="search" size={16} />
                    <input
                      type="search"
                      placeholder="Name or student ID…"
                      value={filters.search}
                      onChange={(event) => setFilter('search', event.target.value)}
                    />
                  </span>
                </label>
                <label className="cl-field">
                  <span>Grade</span>
                  <select value={filters.grade} onChange={(event) => setFilter('grade', event.target.value)}>
                    <option value="">All grades</option>
                    {GRADES.map((grade) => <option key={grade} value={String(grade)}>Grade {grade}</option>)}
                  </select>
                </label>
                <label className="cl-field">
                  <span>Section</span>
                  <select value={filters.section} onChange={(event) => setFilter('section', event.target.value)}>
                    <option value="">All sections</option>
                    {sectionOptions.map((section) => (
                      <option key={section} value={section}>Section {section}</option>
                    ))}
                  </select>
                </label>
                <label className="cl-field">
                  <span>Stream</span>
                  <select value={filters.stream} onChange={(event) => setFilter('stream', event.target.value)}>
                    <option value="">All streams</option>
                    {knownStreams.map((stream) => (
                      <option key={stream} value={stream}>{stream}</option>
                    ))}
                    {filters.stream && !knownStreams.includes(filters.stream) && (
                      <option value={filters.stream}>{filters.stream}</option>
                    )}
                  </select>
                </label>
                <label className="cl-field">
                  <span>Sex</span>
                  <select value={filters.sex} onChange={(event) => setFilter('sex', event.target.value)}>
                    <option value="">All</option>
                    <option value="M">Male</option>
                    <option value="F">Female</option>
                  </select>
                </label>
                <label className="cl-field">
                  <span>Status</span>
                  <select value={filters.suspended} onChange={(event) => setFilter('suspended', event.target.value)}>
                    <option value="">All statuses</option>
                    <option value="false">Active</option>
                    <option value="true">Suspended</option>
                  </select>
                </label>
                <label className="cl-field">
                  <span>Academic year</span>
                  <input
                    type="text"
                    list="cl-year-options"
                    placeholder="e.g. 2026"
                    value={filters.year}
                    onChange={(event) => setFilter('year', event.target.value)}
                  />
                  <datalist id="cl-year-options">
                    {knownYears.map((year) => <option key={year} value={year} />)}
                  </datalist>
                </label>
                <button
                  type="button"
                  className="btn btn-outline btn-sm cl-filter-reset"
                  onClick={resetAll}
                  disabled={!hasActiveFilters && !bandFilter && (groups.length <= 1 || activeClass === 'all')}
                >
                  <Icon name="x" size={14} /> Reset
                </button>
              </div>

              {activeFilterChips.length > 0 && (
                <div className="cl-chips">
                  <span className="cl-chips-label">Filters</span>
                  {activeFilterChips.map((chip) => (
                    <button
                      type="button"
                      key={chip.key}
                      className="cl-chip"
                      onClick={() => setFilter(chip.key, '')}
                      aria-label={`Remove filter ${chip.label}`}
                    >
                      {chip.label} <Icon name="x" size={12} />
                    </button>
                  ))}
                  <button type="button" className="cl-chip-clear" onClick={resetAll}>Clear all</button>
                </div>
              )}
            </div>

            {loading && loaded && <span className="cl-updating"><span className="cl-updating-dot" /> Updating roster…</span>}

            {visibleGroups.length === 0 ? (
              <div className="cl-empty-wrap">
                <EmptyState
                  icon={hasEmptyFilters ? 'search' : isHomeroomRole ? 'usersRound' : 'users'}
                  title={emptyTitle}
                  hint={emptyHint}
                  action={hasEmptyFilters ? (
                    <button type="button" className="btn btn-outline btn-sm" onClick={resetAll}>
                      <Icon name="refresh" size={14} /> Clear filters
                    </button>
                  ) : undefined}
                />
              </div>
            ) : (
              visibleGroups.map((group) => {
                const groupAvg = group.summary?.average;
                return (
                  <section
                    className="cl-group"
                    key={group.key}
                    aria-label={`Grade ${group.grade}, Section ${group.section}`}
                  >
                    {!currentGroup && (
                      <div className="cl-group-head">
                        <h3>Grade {group.grade} <span aria-hidden="true">·</span> Section {group.section}</h3>
                        <span className="cl-group-meta">
                          {group.visibleRows.length} shown{groupAvg != null ? ` · class average ${formatAverage(groupAvg)}` : ''}
                        </span>
                      </div>
                    )}

                    <div className="cl-table-wrap">
                      <table className="cl-table">
                        <thead>
                          <tr>
                            <th scope="col">Student</th>
                            <th scope="col">Stream</th>
                            <th scope="col">Sex</th>
                            <th scope="col">Average</th>
                            <th scope="col">Rank</th>
                            <th scope="col">Status</th>
                            <th scope="col" className="cl-table-action"><span className="cl-sr">Actions</span></th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.visibleRows.map((row) => {
                            const student = row.student;
                            const suspended = Boolean(student.isSuspended || student.is_suspended);
                            return (
                              <tr key={student._id || studentIdOf(student)}>
                                <td className="cl-student-cell">
                                  <StudentCell row={row} onOpen={setQuickView} />
                                </td>
                                <td><StreamValue stream={student.stream} /></td>
                                <td className="cl-muted">{sexLabel(student.sex)}</td>
                                <td><PerformanceMeter avg={row.avg} compact /></td>
                                <td><RankValue rank={row.rank} compact /></td>
                                <td><StatusBadge status={student.status} isSuspended={suspended} /></td>
                                <td className="cl-table-action">
                                  {canViewMarks ? (
                                    <Link
                                      className="cl-row-link"
                                      to={`${base}/student-marks/${student._id}`}
                                      aria-label={`View marks for ${fullName(student)}`}
                                    >
                                      Marks <Icon name="chevronRight" size={13} />
                                    </Link>
                                  ) : (
                                    <span className="cl-muted">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="cl-cards">
                      {group.visibleRows.map((row) => {
                        const student = row.student;
                        const suspended = Boolean(student.isSuspended || student.is_suspended);
                        return (
                          <article className="cl-card" key={`card-${student._id || studentIdOf(student)}`}>
                            <div className="cl-card-top">
                              <StudentCell row={row} onOpen={setQuickView} />
                              <StatusBadge status={student.status} isSuspended={suspended} />
                            </div>
                            <div className="cl-card-meta">
                              <span className="cl-card-tag"><Icon name="bookOpen" size={12} /> {student.stream || 'No stream'}</span>
                              <span className="cl-card-tag"><Icon name="user" size={12} /> {sexLabel(student.sex)}</span>
                              <span className="cl-card-rank">Rank <RankValue rank={row.rank} compact /></span>
                            </div>
                            <div className="cl-card-bottom">
                              <PerformanceMeter avg={row.avg} compact />
                              {canViewMarks && (
                                <Link
                                  className="btn btn-outline btn-sm cl-card-marks"
                                  to={`${base}/student-marks/${student._id}`}
                                  aria-label={`View marks for ${fullName(student)}`}
                                >
                                  Marks <Icon name="chevronRight" size={13} />
                                </Link>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </section>
                );
              })
            )}
          </section>
        </>
      )}

      {quickView && (
        <StudentQuickView
          student={quickView.student}
          metric={{ avg: quickView.avg, rank: quickView.rank }}
          base={base}
          canEdit={false}
          canViewMarks={canViewMarks}
          canDiscipline={false}
          onClose={() => setQuickView(null)}
          onCopyId={copyStudentId}
        />
      )}

      {toast && (
        <div className={`cl-toast cl-toast-${toast.kind}`} role="status" aria-live="polite">
          <Icon name={toast.kind === 'success' ? 'checkCircle' : 'alertCircle'} size={16} />
          <span>{toast.message}</span>
          <button type="button" className="cl-toast-close" onClick={() => setToast(null)} aria-label="Dismiss notification">
            <Icon name="x" size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
