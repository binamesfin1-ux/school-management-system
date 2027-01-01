import { useState, useEffect, useCallback } from 'react';
import api from '../../api';
import { useRoleFlags } from '../../utils/portal';
import Icon from '../../components/Icon';
import Markdown from '../../components/studio/Markdown';
import Modal from '../../components/ui/Modal';
import '../pages.css';
import '../../components/charts.css';
import './AnalyticsReport.css';
import {
  Donut, GroupedBars, HorizontalBars, DivergingBars, Scatter, StackedBar, Sparkline
} from '../../components/charts';

const FAIL_PER_PAGE = 20;
const GRADES = [7, 8, 9, 10, 11, 12];
const SECTIONS = ['A', 'B', 'C', 'D'];
const CURRENT_YEAR = new Date().getFullYear();
const YEARS = [String(CURRENT_YEAR), String(CURRENT_YEAR - 1)];

const C = {
  pass: 'var(--accent)',
  fail: 'var(--danger)',
  male: '#3b82f6',
  female: '#ec4899',
  subject: 'var(--primary)',
  amber: 'var(--amber)'
};

const RISK_COLORS = {
  Safe: C.pass,
  Watch: C.amber,
  'High Risk': '#f97316',
  Critical: C.fail
};

// Category metadata drives both the section order and the per-finding badge, so
// the rule engine on the server and the layout here stay in step.
const CATEGORIES = {
  summary: { label: 'Overall', icon: 'trend' },
  'at-risk-grades': { label: 'At-Risk Grades', icon: 'shield' },
  'subject-weakness': { label: 'Subject Weakness', icon: 'book' },
  'attendance-impact': { label: 'Attendance Impact', icon: 'calendar' },
  'improvement-trends': { label: 'Improvement Trends', icon: 'trend' },
  'gender-gap': { label: 'Gender Gap', icon: 'users' },
  'teacher-effectiveness': { label: 'Teacher Effectiveness', icon: 'users' }
};

// Category colour is layout metadata only — every category keeps the same
// information, the tint just makes the board scannable when several are open.
const CATEGORY_TONE = {
  summary: 'blue',
  'at-risk-grades': 'red',
  'subject-weakness': 'amber',
  'attendance-impact': 'cyan',
  'improvement-trends': 'violet',
  'gender-gap': 'pink',
  'teacher-effectiveness': 'green'
};

const SEVERITY_META = {
  critical: { label: 'Critical', order: 0 },
  warning: { label: 'Warning', order: 1 },
  info: { label: 'Info', order: 2 }
};

function severityRank(severity) {
  return SEVERITY_META[severity] ? SEVERITY_META[severity].order : 3;
}

// Categories are ranked by the risk they carry, not by the order the rule
// engine happened to walk. A category with two critical findings belongs above
// one that only repeats a healthy pass rate.
function categoryWeight(findings) {
  return findings.reduce((sum, f) => sum + (3 - Math.min(2, severityRank(f.severity))), 0);
}

// BnexusAI is asked for labelled sections, not bullet lists, so its prose may
// be one paragraph or several lines. Split only when the model actually gave
// line breaks; never chop a sentence to manufacture a list.
function narrativeLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map(line => line.replace(/^(?:[-•*]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
}

function fmtDate(d) {
  if (!d) return '—';
  // Date-only values are calendar dates, not instants. Parsing them as UTC can
  // move the event to the previous day in western timezones.
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const [y, m, day] = d.split('-').map(Number);
    return new Date(y, m - 1, day).toLocaleDateString();
  }
  return new Date(d).toLocaleDateString();
}
function n1(v) { return v == null || Number.isNaN(Number(v)) ? '—' : Number(Number(v).toFixed(1)); }
function pctText(v) { return v == null || Number.isNaN(Number(v)) ? '—' : `${n1(v)}%`; }
function safePct(v) {
  if (v == null || Number.isNaN(Number(v))) return 0;
  return Math.max(0, Math.min(100, Number(v)));
}
function initials(name) {
  return String(name || '').split(' ').filter(Boolean).map(p => p[0]).slice(0, 2).join('').toUpperCase();
}
function fmtStamp(value) {
  if (!value) return 'Not loaded yet';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return 'Not loaded yet';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function trendText(value) {
  if (value == null) return '—';
  return `${value > 0 ? '+' : ''}${n1(value)}`;
}

// The charts stay usable in place, while the eye control opens a larger copy
// for a projector or a closer read. Interactive bars keep their own click.
function ChartCard({ title, note, children, footer = null, className = '' }) {
  const [open, setOpen] = useState(false);
  const expand = (e) => {
    if (e.target.closest && e.target.closest('.viz-group, .viz-clickable, button, a')) return;
    setOpen(true);
  };
  return (
    <>
      <article className={`ar-card ar-chart-card ${className}`}>
        <div className="ar-card-head">
          <div>
            <h4>{title}</h4>
            {note && <p>{note}</p>}
          </div>
          <button
            type="button"
            className="ar-icon-btn"
            onClick={() => setOpen(true)}
            title="Expand chart"
            aria-label={`Expand ${title}`}
          >
            <Icon name="eye" size={16} />
          </button>
        </div>
        <div className="ar-chart-body viz-expandable" onClick={expand}>{children(false)}</div>
        {footer && <div className="ar-chart-foot">{footer}</div>}
      </article>
      <Modal open={open} onClose={() => setOpen(false)} title={title} maxWidth={980} label={title}>
        <div className="ar-chart-modal-body">{children(true)}</div>
      </Modal>
    </>
  );
}

function ReportSection({ id, kicker, title, note, action, children, className = '' }) {
  return (
    <section className={`ar-section ${className}`} id={id}>
      <div className="ar-section-head">
        <div className="ar-section-copy">
          {kicker && <div className="ar-section-kicker">{kicker}</div>}
          <h3>{title}</h3>
          {note && <p>{note}</p>}
        </div>
        {action && <div className="ar-section-action">{action}</div>}
      </div>
      {children}
    </section>
  );
}

function MetricCard({ icon, label, value, suffix = '', hint, meter, tone = 'blue', onClick }) {
  const Tag = onClick ? 'button' : 'article';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      className={`ar-kpi ar-tone-${tone}${onClick ? ' ar-kpi-action' : ''}`}
      onClick={onClick}
    >
      <div className="ar-kpi-top">
        <span className="ar-kpi-icon"><Icon name={icon} size={18} /></span>
        <span className="ar-kpi-label">{label}</span>
        {onClick && <Icon name="chevronRight" size={15} className="ar-kpi-arrow" />}
      </div>
      <div className="ar-kpi-value">{value}<small>{suffix}</small></div>
      {hint && <div className="ar-kpi-hint">{hint}</div>}
      {meter != null && (
        <div className="ar-kpi-meter" aria-hidden="true">
          <span style={{ width: `${safePct(meter)}%` }} />
        </div>
      )}
    </Tag>
  );
}

function MiniMetric({ icon, label, value, hint, tone = 'blue' }) {
  return (
    <div className={`ar-mini ar-tone-${tone}`}>
      <span className="ar-mini-icon"><Icon name={icon} size={16} /></span>
      <div>
        <div className="ar-mini-value">{value}</div>
        <div className="ar-mini-label">{label}</div>
        {hint && <div className="ar-mini-hint">{hint}</div>}
      </div>
    </div>
  );
}

function EmptyState({ icon = 'inbox', title = 'Nothing to show yet', hint }) {
  return (
    <div className="ar-state">
      <span className="ar-state-icon"><Icon name={icon} size={24} /></span>
      <div className="ar-state-title">{title}</div>
      {hint && <div className="ar-state-hint">{hint}</div>}
    </div>
  );
}

function ErrorState({ message, onRetry }) {
  return (
    <div className="ar-state ar-state-error" role="alert">
      <span className="ar-state-icon"><Icon name="alertTriangle" size={24} /></span>
      <div className="ar-state-title">This report could not be loaded</div>
      <div className="ar-state-hint">{message}</div>
      {onRetry && (
        <button type="button" className="btn btn-outline btn-sm" onClick={onRetry}>
          <Icon name="refresh" size={14} /> Try again
        </button>
      )}
    </div>
  );
}

function Avatar({ src, name }) {
  return src
    ? <img className="ar-avatar" src={src} alt="" />
    : <span className="ar-avatar">{initials(name)}</span>;
}

function PersonRow({ rank, row, value, tone = 'default', spark = false, detail }) {
  const meta = detail || [
    row.studentId,
    `Grade ${row.grade}${row.section ? `-${row.section}` : ''}`,
    row.strongestSubject ? `best ${row.strongestSubject}` : ''
  ].filter(Boolean).join(' · ');
  return (
    <div className="ar-person">
      {rank != null && <span className="ar-rank">{rank}</span>}
      <Avatar src={row.profileImage} name={row.fullName} />
      <div className="ar-person-main">
        <div className="ar-person-name" title={row.fullName}>{row.fullName}</div>
        <div className="ar-person-meta">{meta}</div>
      </div>
      <div className="ar-person-side">
        {spark && <Sparkline points={[row.sem1Average, row.sem2Average]} width={58} height={22} />}
        <span className={`ar-person-score ar-tone-${tone}`}>{value ?? n1(row.average)}</span>
      </div>
    </div>
  );
}

function PersonList({ people, mode = 'average', emptyHint }) {
  if (!people || !people.length) {
    return <EmptyState icon="users" title="No students to list" hint={emptyHint} />;
  }
  return (
    <div className="ar-people">
      {people.map((row, i) => {
        if (mode === 'risers' || mode === 'decliners') {
          return (
            <PersonRow
              key={row.studentId}
              row={row}
              value={trendText(row.trend)}
              tone={mode === 'risers' ? 'green' : 'red'}
              spark
              detail={`Sem 1 ${n1(row.sem1Average)} → Sem 2 ${n1(row.sem2Average)} · Grade ${row.grade}${row.section ? `-${row.section}` : ''}`}
            />
          );
        }
        return (
          <PersonRow
            key={row.studentId}
            rank={i + 1}
            row={row}
            value={n1(row.average)}
            tone="green"
            spark
          />
        );
      })}
    </div>
  );
}

function FindingCard({ finding }) {
  const severity = SEVERITY_META[finding.severity] ? finding.severity : 'info';
  return (
    <article className={`ar-finding ar-sev-${severity}`}>
      <div className="ar-finding-top">
        <span className={`ar-finding-sev ar-sev-text-${severity}`}>{SEVERITY_META[severity].label}</span>
        <span className="ar-finding-title">{finding.title}</span>
        {finding.metric != null && (
          <span className={`ar-badge ar-badge-${severity}`}>{finding.metric}</span>
        )}
      </div>
      {finding.detail && <p>{finding.detail}</p>}
      {finding.recommendation && (
        <div className="ar-finding-rec">
          <Icon name="sparkles" size={14} />
          <span>{finding.recommendation}</span>
        </div>
      )}
    </article>
  );
}

const FINDINGS_PREVIEW = 3;

function InsightCategoryCard({ category, findings }) {
  const [expanded, setExpanded] = useState(false);
  const meta = CATEGORIES[category] || { label: category, icon: 'activity' };
  const tone = CATEGORY_TONE[category] || 'blue';
  const worst = findings.reduce((current, finding) => (
    severityRank(finding.severity) < severityRank(current) ? finding.severity : current
  ), 'info');
  const critical = findings.filter(f => f.severity === 'critical').length;
  const visible = expanded ? findings : findings.slice(0, FINDINGS_PREVIEW);
  const hidden = findings.length - FINDINGS_PREVIEW;

  return (
    <article className={`ar-insight-card ar-tone-${tone}`}>
      <div className="ar-insight-head">
        <span className="ar-insight-icon"><Icon name={meta.icon} size={17} /></span>
        <div className="ar-insight-heading">
          <h4>{meta.label}</h4>
          <p>
            {findings.length} finding{findings.length === 1 ? '' : 's'}
            {critical > 0 && <> · <span className="ar-insight-critical">{critical} critical</span></>}
          </p>
        </div>
        <span className={`ar-insight-flag ar-sev-text-${worst}`}>{SEVERITY_META[worst]?.label || 'Info'}</span>
      </div>
      <div className="ar-findings">
        {visible.map((finding, index) => (
          <FindingCard finding={finding} key={`${category}-${index}`} />
        ))}
      </div>
      {findings.length > FINDINGS_PREVIEW && (
        <button
          type="button"
          className="ar-insight-more"
          onClick={() => setExpanded(value => !value)}
          aria-expanded={expanded}
        >
          {expanded ? 'Show fewer' : `Show ${hidden} more`}
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
        </button>
      )}
    </article>
  );
}

// A student's two semester averages on one 0–100 rail: the dots are the terms,
// the connecting bar is the distance travelled. It makes the size of a move
// legible without another chart.
function MoverRow({ row, direction }) {
  const sem1 = row.sem1Average;
  const sem2 = row.sem2Average;
  const hasTrack = sem1 != null && sem2 != null;
  const low = hasTrack ? Math.min(sem1, sem2) : 0;
  const high = hasTrack ? Math.max(sem1, sem2) : 0;
  return (
    <div className={`ar-mover ar-mover-${direction}`}>
      <Avatar src={row.profileImage} name={row.fullName} />
      <div className="ar-mover-main">
        <div className="ar-mover-name" title={row.fullName}>{row.fullName}</div>
        <div className="ar-mover-meta">
          Grade {row.grade}{row.section ? `-${row.section}` : ''} · {n1(sem1)} → {n1(sem2)}
        </div>
        {hasTrack && (
          <div className="ar-mover-track" aria-hidden="true">
            <span className="ar-mover-rail" />
            <span
              className="ar-mover-span"
              style={{ left: `${safePct(low)}%`, width: `${Math.max(1.5, safePct(high) - safePct(low))}%` }}
            />
            <span className="ar-mover-dot" style={{ left: `${safePct(sem1)}%` }} />
            <span className="ar-mover-dot is-end" style={{ left: `${safePct(sem2)}%` }} />
          </div>
        )}
      </div>
      <span className="ar-mover-delta">{trendText(row.trend)}</span>
    </div>
  );
}

function ListCard({ title, note, count, children, className = '' }) {
  return (
    <article className={`ar-card ar-list-card ${className}`}>
      <div className="ar-card-head">
        <div>
          <h4>{title}</h4>
          {note && <p>{note}</p>}
        </div>
        {count != null && <span className="ar-count">{count}</span>}
      </div>
      {children}
    </article>
  );
}

function ReportSkeleton() {
  return (
    <div className="ar-skeleton" aria-hidden="true">
      <div className="ar-skeleton-kpis">
        {Array.from({ length: 6 }).map((_, i) => <div className="ar-skeleton-card" key={i} />)}
      </div>
      <div className="ar-skeleton-panels">
        <div className="ar-skeleton-panel" />
        <div className="ar-skeleton-panel" />
      </div>
    </div>
  );
}

export default function AnalyticsReport() {
  const [school, setSchool] = useState(null);
  const [insights, setInsights] = useState(null);
  const [insightsLoading, setInsightsLoading] = useState(true);
  const [insightsErr, setInsightsErr] = useState('');
  const [schoolErr, setSchoolErr] = useState('');
  const [schoolLoading, setSchoolLoading] = useState(true);
  const [year, setYear] = useState(String(CURRENT_YEAR));
  const [reloadKey, setReloadKey] = useState(0);

  const [grade, setGrade] = useState('');
  const [section, setSection] = useState('');
  const [classData, setClassData] = useState(null);
  const [classLoading, setClassLoading] = useState(false);
  const [classMsg, setClassMsg] = useState('');

  const [failGrade, setFailGrade] = useState('');
  const [failData, setFailData] = useState(null);
  const [failPage, setFailPage] = useState(1);
  const [failLoading, setFailLoading] = useState(true);
  const [failMsg, setFailMsg] = useState('');

  const [report, setReport] = useState(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportErr, setReportErr] = useState('');
  const [insightSeverity, setInsightSeverity] = useState('all');

  // The class-level deep dive is director-only. Which workspace pages the
  // director opens at all is the specialist office's oversight call, enforced
  // in the workspace layouts.
  const { isDirector } = useRoleFlags();

  // A cancelled request must not write into state after the year has changed,
  // so each load carries a flag and the response is dropped when it is stale.
  const loadAnalytics = useCallback((forYear) => {
    let live = true;
    api.get('/analytics/school', { params: { year: forYear } })
      .then(res => { if (live) setSchool(res.data); })
      .catch(e => { if (live) setSchoolErr(e.response?.data?.error || 'Failed to load school analytics.'); })
      .finally(() => { if (live) setSchoolLoading(false); });
    api.get('/analytics/insights', { params: { year: forYear } })
      .then(res => { if (live) setInsights(res.data); })
      .catch(e => { if (live) setInsightsErr(e.response?.data?.error || 'Failed to load insights.'); })
      .finally(() => { if (live) setInsightsLoading(false); });
    return () => { live = false; };
  }, []);

  useEffect(() => loadAnalytics(year), [loadAnalytics, year, reloadKey]);

  useEffect(() => {
    let live = true;
    api.get('/analytics/failed-students', { params: { grade: failGrade || undefined, year, page: failPage, perPage: FAIL_PER_PAGE } })
      .then(res => { if (live) { setFailData(res.data); setFailMsg(''); } })
      .catch(e => { if (live) setFailMsg(e.response?.data?.error || 'Failed to load failing students.'); })
      .finally(() => { if (live) setFailLoading(false); });
    return () => { live = false; };
  }, [failGrade, failPage, year, reloadKey]);

  const openFailureReport = (g) => {
    const target = g && g.grade != null ? `Grade ${g.grade}` : 'All Grades';
    setReport({ grade: g && g.grade != null ? g.grade : null, title: target, page: 1, data: null });
    setReportErr('');
    setReportLoading(true);
    api.get('/analytics/failed-students', { params: { grade: g && g.grade != null ? g.grade : undefined, year, page: 1, perPage: FAIL_PER_PAGE } })
      .then(res => setReport(cur => (cur ? { ...cur, data: res.data } : cur)))
      .catch(e => setReportErr(e.response?.data?.error || 'Failed to load failing students.'))
      .finally(() => setReportLoading(false));
  };

  const loadReportPage = (page) => {
    if (!report) return;
    setReportLoading(true);
    setReportErr('');
    api.get('/analytics/failed-students', { params: { grade: report.grade, year, page, perPage: FAIL_PER_PAGE } })
      .then(res => setReport(cur => (cur ? { ...cur, page, data: res.data } : cur)))
      .catch(e => setReportErr(e.response?.data?.error || 'Failed to load failing students.'))
      .finally(() => setReportLoading(false));
  };

  const goToFailPage = (page) => {
    setFailLoading(true);
    setFailMsg('');
    setFailData(null);
    setFailPage(page);
  };

  const loadClass = () => {
    if (!grade) { setClassMsg('Select a grade first.'); return; }
    setClassLoading(true);
    setClassMsg('');
    api.get('/analytics/class', { params: { grade, section, year } })
      .then(res => setClassData(res.data))
      .catch(e => setClassMsg(e.response?.data?.error || 'Failed to load class analytics.'))
      .finally(() => setClassLoading(false));
  };

  const changeYear = (nextYear) => {
    if (nextYear === year) return;
    // Do not leave last year's figures under this year's label while the new
    // request is in flight.
    setSchool(null);
    setInsights(null);
    setSchoolLoading(true);
    setInsightsLoading(true);
    setSchoolErr('');
    setInsightsErr('');
    setFailData(null);
    setFailLoading(true);
    setFailMsg('');
    setFailPage(1);
    setClassData(null);
    setClassMsg('');
    setInsightSeverity('all');
    setYear(nextYear);
  };

  const handleRefresh = () => {
    setReloadKey(k => k + 1);
    setSchoolLoading(true);
    setInsightsLoading(true);
    setSchoolErr('');
    setInsightsErr('');
    setFailLoading(true);
    if (grade && classData) loadClass();
  };

  const failTotal = Math.max(1, Math.ceil((failData?.total || 0) / FAIL_PER_PAGE));

  // ---------- derived chart data ----------
  const grades = school?.grades || [];
  const subjects = school?.subjects || [];
  const perf = school?.performance || {};
  const gender = school?.gender || {};
  const attendance = school?.attendance || {};
  const trends = school?.trends || {};
  const teachers = school?.teachers || [];
  const totals = school?.totals || {};
  const riskRows = school?.risk || [];
  const topPerformers = school?.topPerformers || [];
  const risers = trends.risers || [];
  const decliners = trends.decliners || [];
  const attendanceGrades = attendance.grades || [];
  const riskTotal = riskRows.reduce((sum, row) => sum + (row.count || 0), 0);
  const atRisk = riskRows.filter(row => row.level !== 'Safe').reduce((sum, row) => sum + (row.count || 0), 0);
  const activeStudents = totals.activeStudents ?? 0;
  const evaluatedStudents = totals.evaluatedStudents ?? 0;
  const teacherCount = school?.teacherCount ?? teachers.length;
  const semesterChange = trends.sem1Average != null && trends.sem2Average != null
    ? trends.sem2Average - trends.sem1Average
    : null;
  const lastUpdated = fmtStamp(school?.generatedAt);

  const gradePassChart = {
    categories: grades.map(g => ({
      key: `g${g.grade}`,
      label: `G${g.grade}`,
      sublabel: g.passRate != null ? `${n1(g.passRate)}%` : '',
      values: [g.passRate, g.failRate],
      grade: g.grade
    })),
    series: [
      { key: 'pass', label: 'Passed', color: C.pass },
      { key: 'fail', label: 'Failed', color: C.fail }
    ]
  };

  const gradeGenderChart = {
    categories: grades.map(g => ({
      key: `g${g.grade}`,
      label: `G${g.grade}`,
      sublabel: `${g.male}M / ${g.female}F`,
      values: [g.malePassRate, g.femalePassRate],
      grade: g.grade
    })),
    series: [
      { key: 'm', label: 'Male', color: C.male },
      { key: 'f', label: 'Female', color: C.female }
    ]
  };

  // Attendance bands are already the aggregate behind the correlation, so the
  // scatter shows one bubble per band rather than one per student.
  const attendanceBands = attendance.bands || [];
  const attendancePoints = attendanceBands
    .filter(b => b.studentCount > 0 && b.average != null)
    .map(b => {
      const [low, high] = String(b.key).split('-').map(Number);
      return {
        key: b.key,
        x: low + (high - low) / 2,
        y: b.average,
        count: b.studentCount,
        label: `${b.label} attendance`
      };
    });

  const hasInsights = (insights?.total || 0) > 0 && Array.isArray(insights?.categories);
  const evaluatedClassSubjects = classData?.subjects?.filter(s => s.evaluatedAverage != null).length || 0;
  const failingClassSubjects = classData?.subjects?.filter(s => (s.failingCount || 0) > 0).length || 0;

  // ---------- insight board ----------
  const insightCategories = insights?.categories || [];
  const insightFindings = insightCategories.flatMap(c => c.findings || []);
  const severityCounts = { critical: 0, warning: 0, info: 0 };
  insightFindings.forEach(f => {
    const key = SEVERITY_META[f.severity] ? f.severity : 'info';
    severityCounts[key] += 1;
  });
  const insightTotal = insightFindings.length;
  const visibleInsightCategories = insightCategories
    .map(c => ({
      ...c,
      findings: (c.findings || []).filter(f => (
        insightSeverity === 'all' ? true : (SEVERITY_META[f.severity] ? f.severity : 'info') === insightSeverity
      ))
    }))
    .filter(c => c.findings.length > 0)
    .sort((a, b) => {
      // The whole-school line stays first, then the riskiest category leads.
      if (a.category === 'summary') return -1;
      if (b.category === 'summary') return 1;
      return categoryWeight(b.findings) - categoryWeight(a.findings);
    });
  const visibleInsightTotal = visibleInsightCategories.reduce((sum, c) => sum + c.findings.length, 0);
  const narrative = insights?.narrative;
  const narrativeHasSide = Boolean(narrative?.strengths || narrative?.concerns);
  const recommendationLines = narrativeLines(narrative?.recommendations);

  // ---------- improvement trends ----------
  const gradeMoves = (trends.gradesMoving || []).filter(g => g.trend != null);
  const movementRows = [...gradeMoves]
    .sort((a, b) => Number(a.grade) - Number(b.grade))
    .map(g => ({
      key: `g${g.grade}`,
      label: `Grade ${g.grade}`,
      value: g.trend,
      from: g.sem1Average,
      to: g.sem2Average
    }));
  const bestMove = gradeMoves.reduce((best, g) => (best == null || g.trend > best.trend ? g : best), null);
  const worstMove = gradeMoves.reduce((worst, g) => (worst == null || g.trend < worst.trend ? g : worst), null);
  const improvedGrades = gradeMoves.filter(g => g.trend > 0).length;
  const declinedGrades = gradeMoves.filter(g => g.trend < 0).length;
  const flatGrades = gradeMoves.length - improvedGrades - declinedGrades;
  const movementVerdict = semesterChange == null
    ? 'Both semesters need marks before a direction can be shown'
    : semesterChange > 0.05
      ? `The school gained ${n1(semesterChange)} points between semesters`
      : semesterChange < -0.05
        ? `The school slipped ${n1(Math.abs(semesterChange))} points between semesters`
        : 'The school average held steady between semesters';

  return (
    <div
      className="page fade-in ar-page"
      aria-busy={schoolLoading || insightsLoading || failLoading || classLoading}
    >
      <section className="ar-hero">
        <div className="ar-hero-glow" aria-hidden="true" />
        <div className="ar-hero-copy">
          <div className="ar-kicker"><Icon name="sparkles" size={15} /> Academic intelligence</div>
          <h2>Analytics Report</h2>
          <p>
            Whole-school performance, attendance and teaching signals for
            <strong> {year}</strong>.
          </p>
          <div className="ar-hero-meta">
            <span className="ar-chip"><Icon name="users" size={14} /> {activeStudents} active students</span>
            <span className="ar-chip"><Icon name="fileText" size={14} /> {evaluatedStudents} evaluated</span>
            <span className="ar-chip"><Icon name="clock" size={14} /> Updated {lastUpdated}</span>
            {schoolLoading && school && (
              <span className="ar-chip ar-chip-live"><span className="ar-live-dot" /> Refreshing figures</span>
            )}
          </div>
        </div>
        <div className="ar-hero-controls">
          <div className="ar-year-switch" role="group" aria-label="Academic year">
            {YEARS.map(y => (
              <button
                key={y}
                type="button"
                className={year === y ? 'is-active' : ''}
                aria-pressed={year === y}
                onClick={() => changeYear(y)}
              >
                {y}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ar-refresh"
            onClick={handleRefresh}
            disabled={schoolLoading}
          >
            <Icon name="refresh" size={16} className={schoolLoading ? 'ar-spin' : ''} />
            {schoolLoading ? 'Refreshing…' : 'Refresh report'}
          </button>
        </div>
      </section>

      {schoolErr && school && (
        <div className="ar-alert ar-alert-error" role="alert">
          <Icon name="alertTriangle" size={17} />
          <span>{schoolErr} Showing the last successful read.</span>
          <button type="button" className="ar-link-btn" onClick={handleRefresh}>Retry</button>
        </div>
      )}

      {schoolLoading && !school ? (
        <ReportSkeleton />
      ) : schoolErr && !school ? (
        <ErrorState message={schoolErr} onRetry={handleRefresh} />
      ) : (
        <>
          <section className="ar-kpi-grid" aria-label="Headline metrics">
            <MetricCard
              icon="checkCircle"
              label="School pass rate"
              value={n1(perf.passRate)}
              suffix={perf.passRate != null ? '%' : ''}
              hint={`${perf.passed?.count ?? 0} passed of ${evaluatedStudents} evaluated`}
              meter={perf.passRate}
              tone="green"
            />
            <MetricCard
              icon="activity"
              label="School average"
              value={n1(perf.schoolAverage)}
              hint="Mean of every evaluated student average"
              meter={perf.schoolAverage}
              tone="blue"
            />
            <MetricCard
              icon="users"
              label="Active students"
              value={activeStudents}
              hint={`${totals.students ?? activeStudents} total student records`}
              tone="violet"
            />
            <MetricCard
              icon="calendar"
              label="Attendance rate"
              value={n1(attendance.schoolRate)}
              suffix={attendance.schoolRate != null ? '%' : ''}
              hint={`${attendance.recordCount ?? 0} records · last ${attendance.windowDays || 90} days`}
              meter={attendance.schoolRate}
              tone="cyan"
            />
            <MetricCard
              icon="alertTriangle"
              label="Failing students"
              value={perf.failed?.count ?? 0}
              hint={perf.failed?.count ? `${pctText(perf.failRate)} of evaluated · open report` : 'No student is below their pass mark'}
              meter={perf.failRate}
              tone="red"
              onClick={perf.failed?.count > 0 ? () => openFailureReport({ grade: null }) : undefined}
            />
            <MetricCard
              icon="grad"
              label="Teaching staff"
              value={teacherCount}
              hint={`${subjects.length} subjects · ${school?.examsRun ?? 0} exam sessions`}
              tone="amber"
            />
          </section>

          {/* ============ 1. PERFORMANCE ============ */}
          <ReportSection
            id="overview"
            kicker="Section 01"
            title="Performance overview"
            note={`Pass, fail and average for ${year}. Every figure is read from recorded marks.`}
            action={<span className="ar-section-hint">Click a grade bar to open its failed-student list</span>}
          >
            {!evaluatedStudents ? (
              <div className="ar-card">
                <EmptyState
                  icon="clipboardList"
                  title="No evaluated students yet"
                  hint={`Marks entered for ${year} will populate the pass rate, average and every chart below.`}
                />
              </div>
            ) : (
              <div className="ar-two-col">
                <ChartCard
                  title="Passed vs failed"
                  note={`${evaluatedStudents} evaluated students`}
                >
                  {() => (
                    <Donut
                      slices={[
                        { key: 'pass', label: 'Passed', value: perf.passed?.count || 0, color: C.pass },
                        { key: 'fail', label: 'Failed', value: perf.failed?.count || 0, color: C.fail }
                      ]}
                      size={196}
                      centerValue={`${n1(perf.passRate)}%`}
                      centerLabel="pass rate"
                      caption="Passed versus failed students"
                    />
                  )}
                </ChartCard>
                <ChartCard
                  title="Pass rate by grade"
                  note="Percentage of evaluated students at or above their grade pass mark"
                >
                  {(big) => (
                    <GroupedBars
                      {...gradePassChart}
                      height={big ? 440 : 236}
                      onSelect={c => c.grade != null && openFailureReport({ grade: c.grade })}
                    />
                  )}
                </ChartCard>
              </div>
            )}
          </ReportSection>

          {/* ============ 2. GENDER ============ */}
          <ReportSection
            id="gender"
            kicker="Section 02"
            title="Gender breakdown"
            note="Enrolment, pass rate and the movement between grade-level cohorts."
          >
            {!evaluatedStudents && !activeStudents ? (
              <div className="ar-card">
                <EmptyState icon="users" title="No enrolment recorded" hint="The sex split appears when students are enrolled." />
              </div>
            ) : (
              <>
                <div className="ar-two-col">
                  <ChartCard title="Enrolment by sex" note={`${activeStudents} active students`}>
                    {() => (
                      <Donut
                        slices={[
                          { key: 'm', label: 'Male', value: gender.male?.total || 0, color: C.male },
                          { key: 'f', label: 'Female', value: gender.female?.total || 0, color: C.female }
                        ]}
                        size={196}
                        centerValue={activeStudents}
                        centerLabel="students"
                        caption="Male and female enrolment"
                      />
                    )}
                  </ChartCard>
                  <ChartCard
                    title="Pass rate by sex"
                    note="Evaluated students only"
                    footer={gender.gap != null && Math.abs(gender.gap) >= 5 ? (
                      <div className={`ar-insight-strip ${gender.gap > 0 ? 'ar-strip-blue' : 'ar-strip-pink'}`}>
                        <Icon name="activity" size={16} />
                        <span>
                          A <strong>{Math.abs(gender.gap)}-point</strong> gap in favour of
                          <strong> {gender.gap > 0 ? 'male' : 'female'}</strong> students.
                        </span>
                      </div>
                    ) : null}
                  >
                    {() => (
                      <HorizontalBars
                        rows={[
                          {
                            key: 'm',
                            label: 'Male',
                            value: gender.male?.passRate ?? null,
                            color: C.male,
                            sublabel: `${gender.male?.passed ?? 0} passed, ${gender.male?.failed ?? 0} failed of ${gender.male?.evaluated ?? 0} evaluated`
                          },
                          {
                            key: 'f',
                            label: 'Female',
                            value: gender.female?.passRate ?? null,
                            color: C.female,
                            sublabel: `${gender.female?.passed ?? 0} passed, ${gender.female?.failed ?? 0} failed of ${gender.female?.evaluated ?? 0} evaluated`
                          }
                        ]}
                        max={100}
                        valueSuffix="%"
                      />
                    )}
                  </ChartCard>
                </div>
                <ChartCard
                  title="Male vs female pass rate by grade"
                  note="Each pair compares the two cohorts inside one grade"
                  className="ar-mt-16"
                >
                  {(big) => <GroupedBars {...gradeGenderChart} height={big ? 440 : 236} />}
                </ChartCard>
              </>
            )}
          </ReportSection>

          {/* ============ 3. PER GRADE ============ */}
          <ReportSection
            id="grades"
            kicker="Section 03"
            title="Grade health"
            note="One card per grade, with enrolment, pass split and semester movement."
            action={<span className="ar-section-hint">Fail counts open the report</span>}
          >
            {!grades.length ? (
              <div className="ar-card">
                <EmptyState icon="layers" title="No grades have marks yet" hint={`No grade has an evaluated student for ${year}.`} />
              </div>
            ) : (
              <div className="ar-grade-grid">
                {grades.map(g => {
                  const tone = g.passRate == null ? 'muted' : g.passRate >= 70 ? 'green' : g.passRate >= 50 ? 'amber' : 'red';
                  return (
                    <article className={`ar-grade-card ar-tone-${tone}`} key={g.grade}>
                      <div className="ar-grade-top">
                        <div>
                          <div className="ar-grade-name">Grade {g.grade}</div>
                          <div className="ar-grade-meta">
                            Pass mark {g.passMark} · {g.evaluatedStudents} of {g.totalStudents} evaluated
                          </div>
                        </div>
                        <span className={`ar-badge ar-badge-${tone}`}>
                          {g.passRate != null ? `${n1(g.passRate)}%` : 'No data'}
                        </span>
                      </div>

                      <div className="ar-grade-outcome">
                        <StackedBar
                          slices={[
                            { key: 'p', label: 'Passed', value: g.passedStudents, color: C.pass },
                            { key: 'f', label: 'Failed', value: g.failedStudents, color: C.fail }
                          ]}
                          height={7}
                        />
                        <div className="ar-grade-outcome-labels">
                          <span>{g.passedStudents} passed</span>
                          <span>{g.failedStudents} failed</span>
                        </div>
                      </div>

                      <div className="ar-grade-stats">
                        <div>
                          <strong>{g.totalStudents}</strong>
                          <span>Students</span>
                        </div>
                        <div>
                          <strong>{n1(g.average)}</strong>
                          <span>Average</span>
                        </div>
                        <div>
                          <strong>{g.male}<small>M</small> / {g.female}<small>F</small></strong>
                          <span>Gender split</span>
                        </div>
                        <button
                          type="button"
                          className="ar-grade-fail"
                          onClick={() => g.failedStudents > 0 && openFailureReport({ grade: g.grade })}
                          disabled={!g.failedStudents}
                          title={g.failedStudents ? 'View failing students in this grade' : 'No failing students in this grade'}
                        >
                          <strong>{g.failedStudents}</strong>
                          <span>Failed</span>
                        </button>
                      </div>

                      <div className="ar-grade-foot">
                        <span>{g.passedMale}M / {g.passedFemale}F passed</span>
                        {g.trend != null && (
                          <span className={g.trend >= 0 ? 'ar-up' : 'ar-down'}>
                            {g.trend >= 0 ? '▲' : '▼'} {Math.abs(g.trend)} pts
                          </span>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </ReportSection>

          {/* ============ 4. SUBJECTS ============ */}
          <ReportSection
            id="subjects"
            kicker="Section 04"
            title="Subject performance"
            note={`Every subject carrying marks for ${year}, weakest first.`}
          >
            {!subjects.length ? (
              <div className="ar-card">
                <EmptyState icon="book" title="No subject marks yet" hint={`No subject has recorded marks for ${year}.`} />
              </div>
            ) : (
              <div className="ar-two-col">
                <ChartCard title="Subject averages" note="0–100 · the 12 weakest subjects">
                  {(big) => (
                    <HorizontalBars
                      rows={subjects.slice(0, 12).map(s => ({
                        key: s.subjectId,
                        label: s.name + (s.isEes ? ' (Decisive)' : ''),
                        value: s.average,
                        color: s.average < 55 ? C.fail : (s.average < 70 ? C.amber : C.subject),
                        sublabel: `${s.gradedCount} results · grades ${s.grades.join(', ')} · pass ${pctText(s.passRate)}${s.trend != null ? ` · ${s.trend >= 0 ? '▲' : '▼'} ${Math.abs(s.trend)}` : ''}`
                      }))}
                      max={100}
                      height={big ? 20 : undefined}
                    />
                  )}
                </ChartCard>
                <ChartCard title="Subject pass rate" note="Share of results at or above that student's pass mark">
                  {(big) => (
                    <HorizontalBars
                      rows={subjects.slice(0, 12).map(s => ({
                        key: s.subjectId,
                        label: s.name,
                        value: s.passRate,
                        color: s.passRate < 60 ? C.fail : (s.passRate < 85 ? C.amber : C.pass),
                        sublabel: `${s.passedCount} passed · ${s.failedCount} below the pass mark`
                      }))}
                      max={100}
                      valueSuffix="%"
                      height={big ? 20 : undefined}
                    />
                  )}
                </ChartCard>
              </div>
            )}
          </ReportSection>

          {/* ============ 5. STUDENTS ============ */}
          <ReportSection
            id="students"
            kicker="Section 05"
            title="Student outcomes"
            note="Highest averages and the students moving fastest between semesters."
          >
            {!topPerformers.length && !risers.length ? (
              <div className="ar-card">
                <EmptyState icon="award" title="No student results yet" hint={`Student rankings appear when marks are recorded for ${year}.`} />
              </div>
            ) : (
              <div className="ar-two-col">
                <ListCard
                  title="Top performers"
                  note="Highest evaluated averages this year"
                  count={topPerformers.length}
                >
                  <PersonList
                    people={topPerformers}
                    mode="average"
                    emptyHint="No students with recorded results yet."
                  />
                </ListCard>
                <ListCard
                  title="Biggest risers"
                  note="Semester 1 → 2 improvement"
                  count={risers.length}
                >
                  <PersonList
                    people={risers}
                    mode="risers"
                    emptyHint="No student has marks in both semesters."
                  />
                </ListCard>
              </div>
            )}
          </ReportSection>

          {/* ============ 6. IMPROVEMENT ============ */}
          <ReportSection
            id="improvement"
            kicker="Section 06"
            title="Improvement trends"
            note="Movement between semester 1 and semester 2. A direction is only shown when both terms have marks."
          >
            <article className="ar-journey">
              <div className="ar-journey-copy">
                <span className="ar-journey-kicker"><Icon name="trend" size={13} /> Semester bridge</span>
                <h4>{movementVerdict}</h4>
                <p>
                  Whole-school mean of evaluated subject scores. Grades and students below only move
                  when marks exist in both semesters.
                </p>
              </div>
              <div className="ar-journey-stats">
                <div className={`ar-journey-delta ${semesterChange == null ? 'is-flat' : semesterChange >= 0 ? 'is-up' : 'is-down'}`}>
                  <span>{semesterChange == null ? '—' : (semesterChange >= 0 ? '▲' : '▼')}</span>
                  <strong>{trendText(semesterChange)}</strong>
                  <small>points</small>
                </div>
                <div className="ar-journey-atrisk">
                  <span>At-risk students</span>
                  <strong>{atRisk}</strong>
                  <small>{riskTotal} carry a risk band</small>
                </div>
              </div>
              <div className="ar-journey-path">
                <div className="ar-journey-stop">
                  <span className="ar-journey-tag">Semester 1</span>
                  <strong>{n1(trends.sem1Average)}</strong>
                  <span className="ar-journey-unit">school average</span>
                </div>
                <div className="ar-journey-rail" aria-hidden="true">
                  <span className="ar-journey-line" />
                  <span className="ar-journey-spark"><Sparkline points={[trends.sem1Average, trends.sem2Average]} width={132} height={38} /></span>
                  <span className="ar-journey-arrow">→</span>
                </div>
                <div className="ar-journey-stop is-end">
                  <span className="ar-journey-tag">Semester 2</span>
                  <strong>{n1(trends.sem2Average)}</strong>
                  <span className="ar-journey-unit">school average</span>
                </div>
              </div>
              <div className="ar-journey-foot">
                <span className="ar-up"><b>{improvedGrades}</b> grade{improvedGrades === 1 ? '' : 's'} improved</span>
                <span className="ar-down"><b>{declinedGrades}</b> declined</span>
                <span className="ar-journey-flat"><b>{flatGrades}</b> unchanged</span>
                {bestMove && <span>Best: Grade {bestMove.grade} <b className="ar-up">{trendText(bestMove.trend)}</b></span>}
                {worstMove && worstMove.trend < 0 && <span>Steepest drop: Grade {worstMove.grade} <b className="ar-down">{trendText(worstMove.trend)}</b></span>}
              </div>
            </article>
            <div className="ar-two-col ar-trend-grid">
              <ChartCard title="Movement by grade" note="Average change between semester 1 and 2 · green improved, red declined">
                {() => <DivergingBars rows={movementRows} />}
              </ChartCard>
              <article className="ar-card ar-movers-card">
                <div className="ar-card-head">
                  <div>
                    <h4>Students on the move</h4>
                    <p>Largest semester-to-semester changes, both directions</p>
                  </div>
                  <span className="ar-count">{risers.length + decliners.length}</span>
                </div>
                <div className="ar-movers">
                  <div className="ar-mover-col">
                    <div className="ar-mover-head is-up">
                      <Icon name="trend" size={13} /> Climbers <b>{risers.length}</b>
                    </div>
                    {risers.length
                      ? risers.slice(0, 5).map(row => <MoverRow key={`up-${row.studentId}`} row={row} direction="up" />)
                      : <div className="ar-inline-empty">No student improved across both semesters.</div>}
                  </div>
                  <div className="ar-mover-col">
                    <div className="ar-mover-head is-down">
                      <Icon name="trend" size={13} /> Slipped <b>{decliners.length}</b>
                    </div>
                    {decliners.length
                      ? decliners.slice(0, 5).map(row => <MoverRow key={`down-${row.studentId}`} row={row} direction="down" />)
                      : <div className="ar-inline-empty">No student fell across both semesters.</div>}
                  </div>
                </div>
              </article>
            </div>
          </ReportSection>

          {/* ============ 7. ATTENDANCE ============ */}
          <ReportSection
            id="attendance"
            kicker="Section 07"
            title="Attendance & performance"
            note={`Attendance in the last ${attendance.windowDays || 90} days compared with recorded averages.`}
            action={<span className="ar-section-hint">Correlation uses students present in both datasets</span>}
          >
            {!attendance.recordCount ? (
              <div className="ar-card">
                <EmptyState
                  icon="calendar"
                  title="No recent attendance"
                  hint={`No attendance has been recorded in the last ${attendance.windowDays || 90} days.`}
                />
              </div>
            ) : (
              <>
                <div className="ar-mini-grid">
                  <MiniMetric
                    icon="calendar"
                    label="Attendance rate"
                    value={pctText(attendance.schoolRate)}
                    hint={`${attendance.recordCount} records`}
                    tone="green"
                  />
                  <MiniMetric
                    icon="users"
                    label="Students tracked"
                    value={attendance.studentsTracked ?? 0}
                    hint="Students with at least one attendance record"
                    tone="blue"
                  />
                  <MiniMetric
                    icon="activity"
                    label="Correlation"
                    value={attendance.correlation?.coefficient ?? '—'}
                    hint={`${attendance.correlation?.strength || 'Unknown'} · ${attendance.correlation?.studentCount ?? 0} paired students`}
                    tone="violet"
                  />
                  <MiniMetric
                    icon="clipboardList"
                    label="Bands with data"
                    value={attendanceBands.filter(b => b.studentCount > 0).length}
                    hint={`of ${attendanceBands.length} attendance bands`}
                    tone="amber"
                  />
                </div>
                <div className="ar-two-col">
                  <ChartCard
                    title="Average score by attendance band"
                    note="Each bubble is a band; size is the number of students in it"
                  >
                    {(big) => (
                      <Scatter
                        points={attendancePoints}
                        xLabel="attendance %"
                        yLabel="average score"
                        height={big ? 340 : 236}
                      />
                    )}
                  </ChartCard>
                  <ChartCard title="Attendance bands" note="Average score and pass rate for each band">
                    {(big) => (
                      <HorizontalBars
                        rows={attendanceBands.map(b => ({
                          key: b.key,
                          label: `${b.label} attendance`,
                          value: b.average,
                          color: b.average == null ? 'var(--track)' : (b.average < 55 ? C.fail : b.average < 70 ? C.amber : C.pass),
                          sublabel: `${b.studentCount} student(s) · pass ${pctText(b.passRate)}`
                        }))}
                        max={100}
                        height={big ? 20 : undefined}
                      />
                    )}
                  </ChartCard>
                </div>
                {attendanceGrades.length > 0 && (
                  <ChartCard
                    title="Attendance rate by grade"
                    note="Average attendance rate of evaluated students in each grade"
                    className="ar-mt-16"
                  >
                    {() => (
                      <HorizontalBars
                        rows={attendanceGrades.map(g => ({
                          key: `g${g.grade}`,
                          label: `Grade ${g.grade}`,
                          value: g.attendanceRate,
                          color: g.attendanceRate < 75 ? C.fail : g.attendanceRate < 90 ? C.amber : C.pass,
                          sublabel: `${g.studentCount} evaluated · average ${n1(g.average)}`
                        }))}
                        max={100}
                        valueSuffix="%"
                      />
                    )}
                  </ChartCard>
                )}
              </>
            )}
          </ReportSection>

          {/* ============ 8. TEACHERS ============ */}
          <ReportSection
            id="teachers"
            kicker="Section 08"
            title="Teaching effectiveness"
            note="Average of the marks recorded for each teacher's assigned subjects, with homeroom outcomes."
          >
            {!teachers.length ? (
              <div className="ar-card">
                <EmptyState icon="grad" title="No teacher assignments" hint="Assign subjects or homeroom classes to see teaching effectiveness." />
              </div>
            ) : (
              <>
                <ChartCard title="Average score by teacher" note="Subject marks recorded against each teacher's assignments" className="ar-mb-16">
                  {() => (
                    <HorizontalBars
                      rows={teachers.filter(t => t.average != null).map(t => ({
                        key: t.adminId,
                        label: t.fullName,
                        value: t.average,
                        color: t.average < 55 ? C.fail : t.average < 70 ? C.amber : C.subject,
                        sublabel: `${t.subjectCount} subject(s) · ${t.studentCount} student(s) · homeroom pass ${pctText(t.homeroomPassRate)}`
                      }))}
                      max={100}
                    />
                  )}
                </ChartCard>
                <div className="ar-teacher-grid">
                  {teachers.map(t => (
                    <article className="ar-teacher-card" key={t.adminId}>
                      <div className="ar-teacher-head">
                        <Avatar name={t.fullName} />
                        <div className="ar-teacher-identity">
                          <div className="ar-teacher-name" title={t.fullName}>{t.fullName}</div>
                          <div className="ar-teacher-role">{String(t.role || 'staff').replace(/_/g, ' ')}</div>
                        </div>
                        <div className="ar-teacher-score">
                          <strong>{n1(t.average)}</strong>
                          <span>average</span>
                        </div>
                      </div>
                      <div className="ar-teacher-stats">
                        <div><strong>{t.subjectCount}</strong><span>Subjects</span></div>
                        <div><strong>{t.studentCount}</strong><span>Students</span></div>
                        <div><strong>{n1(t.homeroomAverage)}</strong><span>Homeroom avg</span></div>
                        <div><strong>{pctText(t.homeroomPassRate)}</strong><span>Homeroom pass</span></div>
                      </div>
                      <div className="ar-teacher-subjects">
                        {(t.subjects || []).length
                          ? (t.subjects || []).map(s => <span className="ar-subject-chip" key={s.subjectId}>{s.name}</span>)
                          : <span className="ar-muted">No subject assignment</span>}
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}
          </ReportSection>

          {/* ============ 9. INSIGHTS ============ */}
          <ReportSection
            id="insights"
            kicker="Section 09"
            title="Insights & recommendations"
            note={insights?.aiUsed
              ? 'A written BnexusAI summary plus the rule-based findings behind it.'
              : 'Rule-based findings generated from the recorded data. No AI summary is shown when BnexusAI is offline.'}
          >
            {insightsLoading && !insights ? (
              <div className="ar-card ar-loading-row" role="status">
                <span className="spinner spinner-sm" /> Loading insights and recommendations…
              </div>
            ) : insightsErr ? (
              <div className="ar-card">
                <ErrorState message={insightsErr} onRetry={handleRefresh} />
              </div>
            ) : !hasInsights ? (
              <div className="ar-card">
                <EmptyState
                  icon="sparkles"
                  title="Not enough data for insights"
                  hint="Enter marks and attendance first; the rule engine needs recorded results to make a recommendation."
                />
              </div>
            ) : (
              <>
                <div className="ar-signal-board">
                  <div className="ar-signal-total">
                    <span className="ar-signal-value">{insightTotal}</span>
                    <div className="ar-signal-copy">
                      <strong>Signals found</strong>
                      <span>
                        Across {insightCategories.length} categor{insightCategories.length === 1 ? 'y' : 'ies'}
                        {insights.aiUsed ? ' · AI narrative included' : ' · rule-based only'}
                      </span>
                    </div>
                  </div>
                  <div className="ar-signal-filters" role="group" aria-label="Filter insights by severity">
                    <button
                      type="button"
                      className={insightSeverity === 'all' ? 'is-active' : ''}
                      aria-pressed={insightSeverity === 'all'}
                      onClick={() => setInsightSeverity('all')}
                    >
                      All <b>{insightTotal}</b>
                    </button>
                    {['critical', 'warning', 'info'].map(severity => (
                      <button
                        key={severity}
                        type="button"
                        className={`${insightSeverity === severity ? 'is-active' : ''} ar-signal-${severity}`}
                        aria-pressed={insightSeverity === severity}
                        disabled={!severityCounts[severity]}
                        onClick={() => setInsightSeverity(severity)}
                      >
                        <i aria-hidden="true" /> {SEVERITY_META[severity].label} <b>{severityCounts[severity]}</b>
                      </button>
                    ))}
                  </div>
                  <div className="ar-signal-stamp">
                    <Icon name={insights.aiUsed ? 'bot' : 'listChecks'} size={14} />
                    <span>{insights.aiUsed ? 'BnexusAI-assisted' : 'Rules only'}</span>
                    <span className="ar-signal-time">Generated {fmtStamp(insights.generatedAt)}</span>
                  </div>
                </div>

                {narrative && (narrative.summary || narrative.strengths || narrative.concerns || recommendationLines.length > 0) && (
                  <article className="ar-ai-card">
                    <div className="ar-ai-head">
                      <span className="ar-ai-icon"><Icon name="bot" size={20} /></span>
                      <div>
                        <span className="ar-ai-kicker">BnexusAI summary</span>
                        <h4>What the data is saying</h4>
                      </div>
                      <span className="ar-badge ar-badge-info">AI-assisted</span>
                    </div>
                    <div className={`ar-ai-layout${narrativeHasSide ? '' : ' is-single'}`}>
                      <div className="ar-ai-lead">
                        {narrative.summary && <p className="ar-ai-summary"><Markdown inline>{narrative.summary}</Markdown></p>}
                        {recommendationLines.length > 0 && (
                          <div className="ar-ai-recommendation">
                            <div className="ar-ai-block-title"><Icon name="sparkles" size={15} /> What to do next</div>
                            {recommendationLines.length > 1 ? (
                              <ol className="ar-ai-steps">
                                {recommendationLines.map((line, index) => <li key={`step-${index}`}><Markdown inline>{line}</Markdown></li>)}
                              </ol>
                            ) : (
                              <p><Markdown inline>{recommendationLines[0]}</Markdown></p>
                            )}
                          </div>
                        )}
                      </div>
                      {narrativeHasSide && (
                        <div className="ar-ai-side">
                          {narrative.strengths && (
                            <div className="ar-ai-block ar-ai-strengths">
                              <div className="ar-ai-block-title"><Icon name="checkCircle" size={15} /> Strengths</div>
                              <p><Markdown inline>{narrative.strengths}</Markdown></p>
                            </div>
                          )}
                          {narrative.concerns && (
                            <div className="ar-ai-block ar-ai-concerns">
                              <div className="ar-ai-block-title"><Icon name="alertTriangle" size={15} /> Concerns</div>
                              <p><Markdown inline>{narrative.concerns}</Markdown></p>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </article>
                )}

                {visibleInsightCategories.length === 0 ? (
                  <div className="ar-card">
                    <EmptyState
                      icon="filter"
                      title={`No ${(SEVERITY_META[insightSeverity]?.label || 'matching').toLowerCase()} signals`}
                      hint="Nothing in this report matches that severity. Choose All to see every finding."
                    />
                  </div>
                ) : (
                  <div className="ar-insight-grid">
                    {visibleInsightCategories.map(c => (
                      <InsightCategoryCard key={c.category} category={c.category} findings={c.findings} />
                    ))}
                  </div>
                )}
                <p className="ar-insight-note">
                  {visibleInsightTotal} of {insightTotal} signal{insightTotal === 1 ? '' : 's'} shown ·
                  categories are ordered by the risk they carry, not by size.
                </p>
              </>
            )}
          </ReportSection>

          {/* ============ 10. CLASS-LEVEL DETAIL ============ */}
          {isDirector && (
            <ReportSection
              id="class"
              kicker="Director view"
              title="Subject-level class analytics"
              note="Select one class to compare semester averages, failing counts and pass rates subject by subject."
            >
              <div className="ar-filter-card">
                <div className="ar-filter-field">
                  <label htmlFor="ar-class-grade">Grade</label>
                  <select
                    id="ar-class-grade"
                    value={grade}
                    onChange={e => { setGrade(e.target.value); setClassData(null); setClassMsg(''); }}
                  >
                    <option value="">Choose a grade</option>
                    {GRADES.map(g => <option key={g} value={g}>Grade {g}</option>)}
                  </select>
                </div>
                <div className="ar-filter-field">
                  <label htmlFor="ar-class-section">Section</label>
                  <select
                    id="ar-class-section"
                    value={section}
                    onChange={e => { setSection(e.target.value); setClassData(null); setClassMsg(''); }}
                  >
                    <option value="">All sections</option>
                    {SECTIONS.map(s => <option key={s} value={s}>Section {s}</option>)}
                  </select>
                </div>
                <button type="button" className="btn btn-primary" onClick={loadClass} disabled={classLoading}>
                  {classLoading ? <><span className="spinner spinner-sm" /> Loading…</> : <><Icon name="search" size={15} /> Load class analytics</>}
                </button>
                {classMsg && <span className="ar-filter-msg" role="alert">{classMsg}</span>}
              </div>

              {classLoading && !classData ? (
                <div className="ar-card ar-loading-row" role="status">
                  <span className="spinner spinner-sm" /> Building the subject breakdown…
                </div>
              ) : classData ? (
                <>
                  <div className="ar-mini-grid">
                    <MiniMetric icon="users" label="Students in class" value={classData.studentCount} hint={`Grade ${classData.grade}${classData.section ? `-${classData.section}` : ', all sections'}`} tone="blue" />
                    <MiniMetric icon="book" label="Evaluated subjects" value={evaluatedClassSubjects} hint={`of ${classData.subjects.length} subjects`} tone="violet" />
                    <MiniMetric icon="alertTriangle" label="Subjects with failures" value={failingClassSubjects} hint="At least one student below the pass mark" tone={failingClassSubjects ? 'red' : 'green'} />
                    <MiniMetric icon="checkCircle" label="Pass mark" value={classData.passMark} hint={`Academic year ${classData.year}`} tone="amber" />
                  </div>
                  <ChartCard title="Evaluated average by subject" note="Semester average, with the failing count for this class" className="ar-mb-16">
                    {(big) => (
                      <HorizontalBars
                        rows={classData.subjects.filter(s => s.evaluatedAverage != null).map(s => ({
                          key: s.subjectId,
                          label: s.name + (s.isEes ? ' (Decisive)' : ''),
                          value: s.evaluatedAverage,
                          color: s.evaluatedAverage < 55 ? C.fail : s.evaluatedAverage < 70 ? C.amber : C.subject,
                          sublabel: `sem1 ${n1(s.sem1Average)} · sem2 ${n1(s.sem2Average)} · ${s.failingCount} failing`
                        }))}
                        max={100}
                        height={big ? 20 : undefined}
                      />
                    )}
                  </ChartCard>
                  <div className="ar-card ar-table-card">
                    <div className="ar-card-head">
                      <div>
                        <h4>Class subject table</h4>
                        <p>{classData.studentCount} students · pass mark {classData.passMark}</p>
                      </div>
                    </div>
                    <div className="ar-table-scroll">
                      <table className="data-table">
                        <thead>
                          <tr><th>Subject</th><th>Sem 1 avg</th><th>Sem 2 avg</th><th>Evaluated avg</th><th>Failing</th><th>Pass rate</th></tr>
                        </thead>
                        <tbody>
                          {classData.subjects.map(sub => (
                            <tr key={sub.subjectId}>
                              <td>
                                <span className="ar-table-primary">{sub.name}</span>
                                {sub.isEes && <span className="tag tag-blue">Decisive</span>}
                              </td>
                              <td>{n1(sub.sem1Average)}</td>
                              <td>{n1(sub.sem2Average)}</td>
                              <td className="ar-table-strong">{n1(sub.evaluatedAverage)}</td>
                              <td className={sub.failingCount > 0 ? 'ar-table-danger' : ''}>{sub.failingCount ?? 0}</td>
                              <td>{pctText(sub.passingRate)}</td>
                            </tr>
                          ))}
                          {!classData.subjects.length && (
                            <tr><td colSpan={6}><EmptyState icon="book" title="No subject data for this class" /></td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              ) : (
                <div className="ar-card">
                  <EmptyState icon="layers" title="Choose a class to inspect" hint="Pick a grade — and optionally a section — then load the subject-level breakdown." />
                </div>
              )}
            </ReportSection>
          )}

          {/* ============ 11. FAILED STUDENTS ============ */}
          <ReportSection
            id="failed-students"
            kicker="Section 10"
            title="Failed students report"
            note={`Every student below their grade pass mark for ${year}. Sorted by lowest average first.`}
            action={(
              <label className="ar-inline-filter">
                <span>Grade</span>
                <select
                  value={failGrade}
                  onChange={e => { setFailLoading(true); setFailMsg(''); setFailData(null); setFailGrade(e.target.value); setFailPage(1); }}
                  aria-label="Filter failed students by grade"
                >
                  <option value="">All grades</option>
                  {GRADES.map(g => <option key={g} value={g}>Grade {g}</option>)}
                </select>
              </label>
            )}
          >
            {failMsg && (
              <div className="ar-alert ar-alert-error" role="alert">
                <Icon name="alertTriangle" size={17} />
                <span>{failMsg}</span>
                <button type="button" className="ar-link-btn" onClick={handleRefresh}>Retry</button>
              </div>
            )}
            <div className="ar-card ar-table-card" aria-busy={failLoading}>
              <div className="ar-card-head">
                <div>
                  <h4>
                    {failLoading && !failData
                      ? 'Loading failed students…'
                      : `${failData?.total ?? 0} failing student${failData?.total === 1 ? '' : 's'}`}
                  </h4>
                  <p>{failGrade ? `Grade ${failGrade}` : 'All grades'} · page {failPage} of {failTotal}</p>
                </div>
                {failLoading && <span className="spinner spinner-sm" role="status" aria-label="Loading failed students" />}
              </div>
              {failLoading && !failData ? (
                <div className="ar-table-skeleton" aria-hidden="true">
                  {Array.from({ length: 5 }).map((_, i) => <span key={i} />)}
                </div>
              ) : !failData && failMsg ? (
                <EmptyState
                  icon="alertTriangle"
                  title="The failed-student list could not be loaded"
                  hint="Use Retry above to read the current filter again."
                />
              ) : failData && failData.students.length === 0 ? (
                <EmptyState icon="checkCircle" title="No failing students found" hint="Every evaluated student in this filter is at or above their pass mark." />
              ) : (
                <div className="ar-table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr><th>Student</th><th>Grade</th><th>Section</th><th>Sex</th><th>Average</th><th>Pass mark</th><th>Failed subjects</th><th>Risk</th></tr>
                    </thead>
                    <tbody>
                      {(failData?.students || []).map(s => (
                        <tr key={s.studentId}>
                          <td>
                            <div className="ar-table-person">
                              {s.profileImage
                                ? <img className="ar-avatar ar-avatar-sm" src={s.profileImage} alt="" />
                                : <span className="ar-avatar ar-avatar-sm">{initials(s.fullName)}</span>}
                              <span>
                                <strong>{s.fullName}</strong>
                                <small>{s.studentId}</small>
                              </span>
                            </div>
                          </td>
                          <td>{s.grade}</td>
                          <td>{s.section || '—'}</td>
                          <td><span className={s.sex === 'F' ? 'ar-sex-f' : 'ar-sex-m'}>{s.sex === 'F' ? 'F' : 'M'}</span></td>
                          <td className="ar-table-danger">{n1(s.average)}</td>
                          <td>{s.passMark}</td>
                          <td className="ar-table-subjects">{(s.failedSubjectNames || []).join(', ') || '—'}</td>
                          <td>
                            <span className={`tag ${s.riskLevel === 'Safe' ? 'tag-green' : s.riskLevel === 'Watch' ? 'tag-amber' : 'tag-red'}`}>
                              {s.riskLevel || 'Safe'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {failData && failData.total > FAIL_PER_PAGE && (
                <div className="ar-pagination">
                  <span>Page {failPage} of {failTotal}</span>
                  <div>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={failLoading || failPage <= 1} onClick={() => goToFailPage(failPage - 1)}>Previous</button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={failLoading || failPage >= failTotal} onClick={() => goToFailPage(failPage + 1)}>Next</button>
                  </div>
                </div>
              )}
            </div>
          </ReportSection>

          {/* ============ 12. RISK & EVENTS ============ */}
          <ReportSection
            id="risk"
            kicker="Section 11"
            title="Risk & school activity"
            note="Behaviour risk bands and the most recent school events."
          >
            <div className="ar-two-col">
              <ChartCard
                title="Behaviour risk distribution"
                note={`${riskTotal} evaluated students with a risk band`}
                footer={(
                  <div className="ar-risk-list">
                    {riskRows.map(r => (
                      <div className="ar-risk-row" key={r.level}>
                        <span className="ar-risk-name"><i style={{ background: RISK_COLORS[r.level] || 'var(--primary)' }} />{r.level}</span>
                        <span>
                          <strong>{r.count}</strong>
                          {r.count > 0 && <small> · {r.failedCount} failing · avg {n1(r.average)}</small>}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              >
                {() => (
                  <Donut
                    slices={riskRows.filter(r => r.count > 0).map(r => ({
                      key: r.level,
                      label: r.level,
                      value: r.count,
                      color: RISK_COLORS[r.level] || 'var(--primary)'
                    }))}
                    size={196}
                    centerValue={riskTotal}
                    centerLabel="students"
                    caption="Behaviour risk distribution"
                  />
                )}
              </ChartCard>

              <article className="ar-card">
                <div className="ar-card-head">
                  <div>
                    <h4>Recent events</h4>
                    <p>The latest school events on record</p>
                  </div>
                  <span className="ar-count">{(school?.recentEvents || []).length}</span>
                </div>
                {(school?.recentEvents || []).length ? (
                  <div className="ar-event-list">
                    {school.recentEvents.map(ev => (
                      <div className="ar-event" key={ev._id}>
                        <span className="ar-event-icon"><Icon name="calendar" size={15} /></span>
                        <div>
                          <div className="ar-event-title">{ev.title}</div>
                          <div className="ar-event-meta">{fmtDate(ev.date)} · {ev.category}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyState icon="calendar" title="No events recorded" hint="School events will appear here once they are added." />
                )}
                <div className="ar-fact-grid">
                  <span className="ar-fact"><span>Teachers</span><strong>{teacherCount}</strong></span>
                  <span className="ar-fact"><span>Decisive subjects</span><strong>{school?.eesSubjectCount ?? 0}</strong></span>
                  <span className="ar-fact"><span>Exams run</span><strong>{school?.examsRun ?? 0}</strong></span>
                  <span className="ar-fact"><span>Attendance</span><strong>{pctText(attendance.schoolRate)}</strong></span>
                </div>
              </article>
            </div>
          </ReportSection>
        </>
      )}

      {report && (
        <FailureModal
          report={report}
          loading={reportLoading}
          error={reportErr}
          onClose={() => { setReport(null); setReportErr(''); }}
          onPage={loadReportPage}
        />
      )}
    </div>
  );
}

function FailureModal({ report, loading, error, onClose, onPage }) {
  const total = report.data?.total || 0;
  const pages = Math.max(1, Math.ceil(total / FAIL_PER_PAGE));
  return (
    <Modal
      open
      onClose={onClose}
      title={`Failed students — ${report.title || 'All grades'}`}
      maxWidth={880}
      label="Failed students report"
    >
      <div className="ar-modal-summary">
        <span className="ar-badge ar-badge-red">{total} student{total === 1 ? '' : 's'}</span>
        <span>{report.data?.year ? `Academic year ${report.data.year} · ` : ''}Below the pass mark</span>
      </div>

      {error && (
        <div className="ar-alert ar-alert-error" role="alert">
          <Icon name="alertTriangle" size={17} />
          <span>{error}</span>
        </div>
      )}
      {loading && (
        <div className="ar-loading-row" role="status">
          <span className="spinner spinner-sm" /> Loading failed students…
        </div>
      )}
      {!loading && !(report.data?.students || []).length && !error && (
        <EmptyState icon="checkCircle" title="No failing students in this grade" />
      )}

      {!loading && (report.data?.students || []).map(s => (
        <div className="ar-failure-row" key={s.studentId}>
          {s.profileImage
            ? <img className="ar-failure-avatar" src={s.profileImage} alt="" />
            : <span className="ar-failure-avatar">{initials(s.fullName)}</span>}
          <div className="ar-failure-main">
            <div className="ar-failure-title">
              <strong>{s.fullName}</strong>
              <span>{s.studentId}</span>
              <span className="tag tag-blue">{s.sex === 'F' ? 'Female' : 'Male'}</span>
              <span className={`tag ${s.riskLevel === 'Safe' ? 'tag-green' : s.riskLevel === 'Watch' ? 'tag-amber' : 'tag-red'}`}>{s.riskLevel || 'Safe'}</span>
            </div>
            <div className="ar-failure-meta">
              <span>Grade {s.grade}</span>
              <span>Section {s.section || '—'}</span>
              {s.stream && <span>Stream {s.stream}</span>}
              <span>Average <strong>{n1(s.average)}</strong></span>
              <span>Pass mark {s.passMark}</span>
            </div>
            <div className="ar-failure-subjects">
              <span>Failed subjects ({s.failedSubjectCount || 0}): </span>
              {(s.failedSubjects || []).length
                ? (s.failedSubjects || []).map(f => (
                  <span key={f.subjectId || f.name} className="tag tag-red">{f.name} {n1(f.evaluated)}</span>
                ))
                : <span className="ar-muted">None individually — overall average below pass mark.</span>}
            </div>
          </div>
        </div>
      ))}

      {total > FAIL_PER_PAGE && (
        <div className="ar-pagination ar-modal-pagination">
          <span>Page {report.page} of {pages}</span>
          <div>
            <button type="button" className="btn btn-ghost btn-sm" disabled={loading || report.page <= 1} onClick={() => onPage(report.page - 1)}>Previous</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={loading || report.page >= pages} onClick={() => onPage(report.page + 1)}>Next</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
