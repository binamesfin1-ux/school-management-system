import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import { EmptyState, ErrorState } from '../../components/ui/States';
import ExamCard from '../../components/exam/ExamCard';
import FeaturedExam from '../../components/exam/FeaturedExam';
import ExamResults from '../../components/exam/ExamResults';
import ExamSkeleton from '../../components/exam/ExamSkeleton';
import { groupAvailable, pickFeatured, resultOverview, TONE } from '../../components/exam/examUtils';
import '../../components/exam/exam.css';
import '../pages.css';

function messageFrom(error, fallback) {
  return error?.response?.data?.error || fallback;
}

function ExamStat({ label, value, foot, icon, tone }) {
  return (
    <article className={`exam-stat ${tone || ''}`}>
      <div className="exam-stat-head">
        <span className="exam-stat-label">{label}</span>
        <span className="exam-stat-icon"><Icon name={icon} size={16} /></span>
      </div>
      <strong className="exam-stat-value">{value}</strong>
      {foot && <span className="exam-stat-foot">{foot}</span>}
    </article>
  );
}

export default function Exams() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [tab, setTab] = useState('available');

  const [years, setYears] = useState([]);
  const [historyMeta, setHistoryMeta] = useState({ totalExams: 0, releasedCount: 0, passMark: null, academicYear: '' });
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  // Available exams refresh on a timer because a scheduled paper opens on the
  // server's clock, not the browser's: re-fetching is what turns "opens in 3 min"
  // into a Start button. The same tick keeps every countdown honest.
  useEffect(() => {
    let alive = true;
    const loadAvailable = (silent = false) => api.get('/exams/available', silent ? { silent: true } : undefined)
      .then((res) => { if (alive) { setData(res.data); setError(''); } })
      .catch((err) => { if (alive) setError(messageFrom(err, 'Your exams could not be refreshed.')); });

    setLoading(true);
    loadAvailable().finally(() => { if (alive) setLoading(false); });

    const id = setInterval(() => {
      setNow(Date.now());
      loadAvailable(true);
    }, 30000);
    return () => { alive = false; clearInterval(id); };
  }, [reloadKey]);

  useEffect(() => {
    let alive = true;
    setHistoryLoading(true);
    api.get('/student/exam-history')
      .then((res) => {
        if (!alive) return;
        setYears(res.data.years || []);
        setHistoryMeta({
          totalExams: res.data.totalExams || 0,
          releasedCount: res.data.releasedCount || 0,
          passMark: res.data.passMark,
          academicYear: res.data.currentAcademicYear || ''
        });
        setHistoryError('');
      })
      .catch((err) => { if (alive) setHistoryError(messageFrom(err, 'Could not load your exam history.')); })
      .finally(() => { if (alive) setHistoryLoading(false); });
    return () => { alive = false; };
  }, [reloadKey]);

  const items = data?.exams || [];
  const groups = useMemo(() => groupAvailable(items), [items]);
  const featured = useMemo(() => pickFeatured(items), [items]);
  const overview = useMemo(() => resultOverview(years, historyMeta), [years, historyMeta]);

  const inProgressCount = items.filter(i => i.session?.status === 'in_progress').length;
  const awaitingCount = items.filter(i => i.session?.status === 'submitted' && !i.resultsReleased).length;

  const featuredId = featured.item?.exam?._id ? String(featured.item.exam._id) : null;
  const withoutFeatured = (list) => list.filter(i => String(i.exam?._id) !== featuredId);
  const openGrid = withoutFeatured(groups.open);
  const upcomingGrid = withoutFeatured(groups.upcoming);
  const satGrid = withoutFeatured(groups.sat);
  const closedGrid = withoutFeatured(groups.closed);

  const actionableCount = groups.open.length + groups.upcoming.length;

  const reload = useCallback(() => {
    setReloadKey(k => k + 1);
  }, []);

  if (loading && !data) return <ExamSkeleton />;

  if (!data) {
    return (
      <div className="page fade-in exam-page">
        <div className="glass panel">
          <ErrorState
            title="We couldn't load your exams"
            message={error || 'The server did not return your exam list.'}
            onRetry={reload}
          />
        </div>
      </div>
    );
  }

  const grade = items[0]?.exam?.gradeLevel;
  const contextChips = (
    <>
      {historyMeta.academicYear && (
        <span className="exam-chip"><Icon name="grad" size={13} /> {historyMeta.academicYear}</span>
      )}
      {grade ? (
        <span className="exam-chip"><Icon name="user" size={13} /> Grade {grade}</span>
      ) : null}
      <span className="exam-chip"><Icon name="zap" size={13} /> {actionableCount} to sit</span>
      {overview.releasedCount > 0 && (
        <span className="exam-chip is-muted">
          <Icon name="trophy" size={13} /> {overview.releasedCount} result{overview.releasedCount === 1 ? '' : 's'} published
        </span>
      )}
    </>
  );

  // The four headline numbers follow whichever tab is open: the exam list when
  // you are sitting papers, the performance summary when you are reviewing them.
  const overviewCards = tab === 'results' ? (
    <div className={`exam-stat-grid${historyLoading ? ' is-updating' : ''}`}>
      <ExamStat
        label="Average score" value={overview.average ?? '—'} tone={TONE.blue} icon="trend"
        foot="Across released papers"
      />
      <ExamStat
        label="Pass rate" value={overview.passRate == null ? '—' : `${overview.passRate}%`}
        tone={overview.passRate == null ? TONE.gray : (overview.passRate < 50 ? TONE.red : TONE.green)} icon="award"
        foot={overview.passMark ? `Pass mark ${overview.passMark}` : 'Released papers only'}
      />
      <ExamStat
        label="Published results" value={overview.releasedCount} tone={TONE.green} icon="trophy"
        foot="Results you can view"
      />
      <ExamStat
        label="Papers sat" value={overview.completedCount} tone={TONE.gray} icon="checkCircle"
        foot="Papers you have submitted"
      />
    </div>
  ) : (
    <div className={`exam-stat-grid${loading ? ' is-updating' : ''}`}>
      <ExamStat
        label="Open now" value={groups.open.length} tone={TONE.green} icon="zap"
        foot={inProgressCount > 0 ? `${inProgressCount} in progress` : 'Ready to start'}
      />
      <ExamStat
        label="Upcoming" value={groups.upcoming.length} tone={TONE.blue} icon="calendar"
        foot="Papers still ahead"
      />
      <ExamStat
        label="Awaiting release" value={awaitingCount} tone={TONE.amber} icon="history"
        foot="Sat, results still withheld"
      />
      <ExamStat
        label="Completed" value={groups.sat.length} tone={TONE.gray} icon="checkCircle"
        foot="Papers you have sat"
      />
    </div>
  );

  return (
    <div className="page fade-in exam-page">
      <header className="exam-hero">
        <div className="exam-hero-main">
          <span className="exam-eyebrow"><span className="exam-eyebrow-dot" /> Exam center</span>
          <h1 className="exam-title">Exam Center</h1>
          <p className="exam-subtitle">
            Your examinations, organized around your academic journey.
          </p>
        </div>
        <div className="exam-hero-aside">
          <div className="exam-hero-context">{contextChips}</div>
        </div>
      </header>

      {overviewCards}

      <div className="exam-toolbar">
        <div className="exam-tabs" role="tablist" aria-label="Exam center views">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'available'}
            className={`exam-tab${tab === 'available' ? ' is-active' : ''}`}
            onClick={() => setTab('available')}
          >
            <Icon name="zap" size={15} /> Available exams
            {actionableCount > 0 && <span className="exam-tab-count">{actionableCount}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'results'}
            className={`exam-tab${tab === 'results' ? ' is-active' : ''}`}
            onClick={() => setTab('results')}
          >
            <Icon name="trophy" size={15} /> My results
            {overview.totalExams > 0 && <span className="exam-tab-count">{overview.totalExams}</span>}
          </button>
        </div>
        <div className="exam-toolbar-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={reload}>
            <Icon name="refresh" size={14} /> Refresh
          </button>
        </div>
      </div>

      {tab === 'available' && (
        <>
          {error && (
            <div className="exam-banner is-danger" role="alert">
              <span className="exam-banner-icon"><Icon name="alertCircle" size={16} /></span>
              <span className="exam-banner-body">Could not refresh your exams. Showing the last loaded list. {error}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={reload}>Retry</button>
            </div>
          )}

          {featured.item && <FeaturedExam item={featured.item} reason={featured.reason} now={now} />}

          {openGrid.length > 0 && (
            <section className="exam-section" aria-label="Open exams">
              <div className="exam-section-head">
                <h3 className="exam-section-title"><Icon name="zap" size={17} /> Open now</h3>
                <span className="exam-section-count">{openGrid.length} paper{openGrid.length === 1 ? '' : 's'}</span>
              </div>
              <div className="exam-card-grid">
                {openGrid.map((item) => <ExamCard key={item.exam._id} item={item} now={now} />)}
              </div>
            </section>
          )}

          {upcomingGrid.length > 0 && (
            <section className="exam-section" aria-label="Upcoming exams">
              <div className="exam-section-head">
                <h3 className="exam-section-title"><Icon name="calendar" size={17} /> Upcoming</h3>
                <span className="exam-section-count">{upcomingGrid.length} scheduled</span>
              </div>
              <div className="exam-card-grid">
                {upcomingGrid.map((item) => <ExamCard key={item.exam._id} item={item} now={now} />)}
              </div>
            </section>
          )}

          {satGrid.length > 0 && (
            <section className="exam-section" aria-label="Completed exams">
              <div className="exam-section-head">
                <h3 className="exam-section-title"><Icon name="checkCircle" size={17} /> You have sat these</h3>
                <span className="exam-section-count">{satGrid.length} paper{satGrid.length === 1 ? '' : 's'}</span>
              </div>
              <div className="exam-card-grid">
                {satGrid.map((item) => <ExamCard key={item.exam._id} item={item} now={now} />)}
              </div>
            </section>
          )}

          {closedGrid.length > 0 && (
            <section className="exam-section" aria-label="Closed exams">
              <div className="exam-section-head">
                <h3 className="exam-section-title"><Icon name="lock" size={17} /> Closed</h3>
                <span className="exam-section-count">{closedGrid.length} missed</span>
              </div>
              <div className="exam-card-grid">
                {closedGrid.map((item) => <ExamCard key={item.exam._id} item={item} now={now} />)}
              </div>
            </section>
          )}

          {inProgressCount === 0 && openGrid.length === 0 && upcomingGrid.length === 0 && satGrid.length === 0 && closedGrid.length === 0 && (
            <div className="glass card">
              <EmptyState
                icon="clipboardList"
                title="Nothing open right now"
                hint="No paper is open to start at the moment. Your exam-day schedule lives under My Timetable, and your marks under My results."
                action={(
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setTab('results')}>
                    <Icon name="trophy" size={14} /> View results
                  </button>
                )}
              />
            </div>
          )}

          {awaitingCount > 0 && (
            <p className="text-muted" style={{ fontSize: 12.5, marginTop: 8 }}>
              {awaitingCount} paper{awaitingCount === 1 ? '' : 's'} you have sat {awaitingCount === 1 ? 'is' : 'are'} still awaiting result release.
            </p>
          )}
        </>
      )}

      {tab === 'results' && (
        <ExamResults
          years={years}
          meta={historyMeta}
          loading={historyLoading}
          error={historyError}
          onRetry={reload}
        />
      )}
    </div>
  );
}
