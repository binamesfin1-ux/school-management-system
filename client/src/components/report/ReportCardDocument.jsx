import { useMemo } from 'react';
import './reportCard.css';

// One printable Official Academic Report, shared by the student, staff and
// parent pages. It renders exactly what the server presented: every academic
// number arrives already computed (services/reportPresentation.js), so this
// component never averages, ranks or decides a pass/fail itself.
//
// If a presentation object is not supplied (an older payload, for instance) the
// document degrades to the raw frozen card without inventing anything.

function fmt(n, digits = 2) {
  return n === null || n === undefined ? '—' : Number(n).toFixed(digits);
}

function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
}

function present(value) {
  // A summary metric arrives as { available, value }.
  if (value && typeof value === 'object' && 'available' in value) return value;
  return { available: value !== null && value !== undefined, value: value ?? null };
}

const CHANGE_META = {
  up: { label: 'Improved', arrow: '▲' },
  down: { label: 'Declined', arrow: '▼' },
  same: { label: 'Unchanged', arrow: '=' }
};

export default function ReportCardDocument({ report, rawCard, className = '' }) {
  // Build a minimal, honest model when no presentation was provided.
  const model = useMemo(() => {
    if (report) return report;
    if (!rawCard) return null;
    const subjects = (rawCard.subjects || []).map(s => ({
      subjectId: s.subjectId ? String(s.subjectId) : null,
      name: s.name || '',
      sem1: s.sem1 ?? null,
      sem2: s.sem2 ?? null,
      average: s.average ?? null,
      passMark: s.passMark ?? null,
      passed: s.passed ?? null,
      isEes: !!s.isEes,
      change: null,
      changeDirection: null
    }));
    const passed = subjects.filter(s => s.passed === true).length;
    const failed = subjects.filter(s => s.passed === false).length;
    return {
      title: 'Official Academic Report',
      meta: {
        academicYear: rawCard.academicYear || '',
        reference: rawCard._id ? `RC-${String(rawCard._id).toUpperCase()}` : null,
        issueDate: rawCard.publishedAt || null,
        status: rawCard.status || 'draft',
        statusLabel: rawCard.status === 'published' ? 'Published' : 'Draft',
        isOfficial: rawCard.status === 'published'
      },
      school: {},
      student: {
        name: rawCard.studentName || '',
        studentId: rawCard.studentId || '',
        grade: rawCard.grade ?? null,
        section: rawCard.section || '',
        stream: rawCard.stream || '',
        academicYear: rawCard.academicYear || ''
      },
      subjects,
      summary: {
        totalAverage: present(rawCard.overallAverage),
        eesAverage: present(rawCard.eesAverage),
        evaluationAverage: present(rawCard.evaluationAverage),
        subjectsPassed: passed,
        subjectsFailed: failed,
        subjectsPending: subjects.length - passed - failed,
        subjectCount: subjects.length,
        rank: present(rawCard.rank),
        overallStatus: rawCard.result || null,
        hasEES: subjects.some(s => s.isEes)
      },
      insights: [],
      attendance: { available: false, present: 0, absent: 0, late: 0, excused: 0, grantedLeave: 0, approvedAbsence: 0, unexcused: 0, total: 0, rate: null },
      comments: {
        classTeacher: rawCard.classTeacherComment || '',
        principal: rawCard.principalComment || '',
        extracurricular: rawCard.extracurricular || '',
        awards: rawCard.awards || '',
        subjectTeacher: []
      },
      progression: null,
      signatures: [],
      approval: { status: rawCard.status, statusLabel: rawCard.status === 'published' ? 'Published' : 'Draft', byName: rawCard.publishedByName || '', at: rawCard.publishedAt || null },
      verification: { reference: rawCard._id ? `RC-${String(rawCard._id).toUpperCase()}` : null, qr: null, url: null },
      template: {
        showLogo: true, showRank: true, showAttendance: true, showSubjects: true,
        showEes: true, showInsights: true, showComments: true, showSignatures: true,
        showProgression: true, showVerification: true, paperSize: 'a4',
        headerNote: '', footerNote: ''
      }
    };
  }, [report, rawCard]);

  if (!model) return null;

  const { school, student, meta, subjects, summary, attendance, comments } = model;
  const t = model.template || {};
  const paper = t.paperSize === 'letter' ? 'letter' : 'a4';
  const orientation = t.orientation === 'landscape' ? 'landscape' : 'portrait';
  // Values mirror the options offered in Print Settings; the stylesheet below is
  // the single consumer, so a setting the renderer cannot honour is never shown.
  const marginMm = t.margin === 'narrow' ? 8 : t.margin === 'wide' ? 22 : 14;
  const showEesCol = t.showEes !== false && summary.hasEES;

  const printCss = `@media print {
    @page { size: ${paper} ${orientation}; margin: ${marginMm}mm; }
    body * { visibility: hidden !important; }
    .rc-doc, .rc-doc * { visibility: visible !important; }
    .rc-doc { position: absolute; left: 0; top: 0; width: 100%; max-width: none; margin: 0; box-shadow: none; border: none; }
    .rc-no-print { display: none !important; }
    .rc-table thead { display: table-header-group; }
    .rc-table tr { break-inside: avoid; }
    .rc-section { break-inside: avoid; }
  }`;

  const metricCards = [
    { key: 'total', label: 'Total average', metric: summary.totalAverage, kind: 'score' },
    ...(summary.hasEES ? [{ key: 'ees', label: 'Decisive average', metric: summary.eesAverage, kind: 'score' }] : []),
    { key: 'eval', label: 'Evaluation average', metric: summary.evaluationAverage, kind: 'score' },
    { key: 'passed', label: 'Subjects passed', value: summary.subjectsPassed, kind: 'count', tone: 'good' },
    { key: 'failed', label: 'Subjects failed', value: summary.subjectsFailed, kind: 'count', tone: summary.subjectsFailed ? 'bad' : 'neutral' },
    ...(t.showRank !== false ? [{ key: 'rank', label: 'Class rank', metric: summary.rank, kind: 'rank' }] : [])
  ];

  return (
    <div className={`rc-doc rc-paper-${paper} ${orientation === 'landscape' ? 'rc-doc-landscape' : ''} ${className}`}>
      <style>{printCss}</style>

      <header className="rc-head">
        <div className="rc-head-left">
          {t.showLogo !== false && school.logo && <img className="rc-logo" src={school.logo} alt="" />}
          <div>
            <div className="rc-school">{school.name || 'School'}</div>
            {school.address && <div className="rc-school-sub">{school.address}</div>}
            {(school.contactPhone || school.contactEmail) && (
              <div className="rc-school-sub">
                {[school.contactPhone, school.contactEmail].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>
        </div>
        <div className="rc-head-right">
          <span className={`rc-status rc-status-${meta.status}`}>{meta.statusLabel}</span>
        </div>
      </header>

      <div className="rc-title-block">
        <h1 className="rc-title">{model.title || 'Official Academic Report'}</h1>
        <div className="rc-title-meta">
          <span>{meta.period || (meta.academicYear ? `Academic year ${meta.academicYear}` : '')}</span>
          {meta.reference && <span>Ref: {meta.reference}</span>}
          <span>Issued: {fmtDate(meta.issueDate)}</span>
        </div>
        {t.headerNote && <div className="rc-note">{t.headerNote}</div>}
      </div>

      <section className="rc-section rc-student">
        <div className="rc-field"><span className="rc-field-k">Student</span><span className="rc-field-v">{student.name || '—'}</span></div>
        <div className="rc-field"><span className="rc-field-k">Student ID</span><span className="rc-field-v">{student.studentId || '—'}</span></div>
        <div className="rc-field"><span className="rc-field-k">Grade / Section</span><span className="rc-field-v">{student.grade ?? '—'}{student.section ? ` · ${student.section}` : ''}</span></div>
        {student.stream && <div className="rc-field"><span className="rc-field-k">Stream</span><span className="rc-field-v">{student.stream}</span></div>}
        <div className="rc-field"><span className="rc-field-k">Academic year</span><span className="rc-field-v">{student.academicYear || meta.academicYear || '—'}</span></div>
      </section>

      <section className="rc-section rc-metrics">
        {metricCards.map(card => {
          const m = card.kind === 'count' ? { available: true, value: card.value } : present(card.metric);
          return (
            <div key={card.key} className={`rc-metric rc-metric-${card.tone || 'plain'}`}>
              <div className="rc-metric-label">{card.label}</div>
              <div className="rc-metric-value">{m.available && m.value !== null ? (card.kind === 'count' ? m.value : fmt(m.value)) : '—'}</div>
            </div>
          );
        })}
        <div className={`rc-metric rc-metric-status rc-status-${meta.status}`}>
          <div className="rc-metric-label">Overall status</div>
          <div className="rc-metric-value">{summary.overallStatus || 'Pending'}</div>
        </div>
      </section>

      {t.showSubjects !== false && (
        <section className="rc-section">
          <h2 className="rc-h2">Subject results</h2>
          <table className="rc-table">
            <thead>
              <tr>
                <th className="rc-th-subject">Subject</th>
                {showEesCol && <th>Decisive</th>}
                <th>Sem 1</th>
                <th>Sem 2</th>
                <th>Overall</th>
                <th>Change</th>
                <th>Pass mark</th>
                <th>Remarks</th>
              </tr>
            </thead>
            <tbody>
              {subjects.map((s, i) => {
                const ch = s.changeDirection ? CHANGE_META[s.changeDirection] : null;
                const passed = s.passed;
                return (
                  <tr key={s.subjectId || s.name || i}>
                    <td className="rc-td-subject">{s.name || '—'} {s.needsAttention && passed === false ? <span className="rc-flag">attention</span> : null}</td>
                    {showEesCol && <td>{s.isEes ? 'Yes' : 'No'}</td>}
                    <td className="rc-num">{fmt(s.sem1, 2)}</td>
                    <td className="rc-num">{fmt(s.sem2, 2)}</td>
                    <td className="rc-num rc-strong">{fmt(s.average, 2)}</td>
                    <td className="rc-num">
                      {s.change === null ? '—' : (
                        <span className={`rc-change rc-change-${s.changeDirection}`}>
                          {ch.arrow} {s.change > 0 ? '+' : ''}{fmt(s.change, 1)}
                        </span>
                      )}
                    </td>
                    <td className="rc-num">{fmt(s.passMark, 0)}</td>
                    <td>
                      {passed === null ? <span className="rc-badge rc-badge-pending">Pending</span>
                        : passed ? <span className="rc-badge rc-badge-pass">Passed</span>
                        : <span className="rc-badge rc-badge-fail">Failed</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      {t.showInsights !== false && model.insights && model.insights.length > 0 && (
        <section className="rc-section">
          <h2 className="rc-h2">Academic performance insights</h2>
          <ul className="rc-insights">
            {model.insights.map(item => (
              <li key={item.id} className={`rc-insight rc-insight-${item.tone}`}>
                <span className="rc-insight-dot" aria-hidden="true" />
                <span>{item.text}</span>
                <span className="rc-insight-src">calculated</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {t.showAttendance !== false && attendance.available && (
        <section className="rc-section">
          <h2 className="rc-h2">Attendance</h2>
          <div className="rc-att-grid">
            <div className="rc-att"><span>Scheduled days</span><b>{attendance.total}</b></div>
            <div className="rc-att"><span>Present</span><b>{attendance.present}</b></div>
            <div className="rc-att"><span>Absent</span><b>{attendance.absent}</b></div>
            <div className="rc-att"><span>Explained absences</span><b>{attendance.approvedExplanations || 0}</b></div>
            <div className="rc-att"><span>Excused</span><b>{attendance.excused}</b></div>
            <div className="rc-att"><span>Late</span><b>{attendance.late}</b></div>
            <div className="rc-att"><span>Leave / approved</span><b>{(attendance.grantedLeave || 0) + (attendance.approvedAbsence || 0)}</b></div>
            <div className="rc-att rc-att-rate"><span>Attendance</span><b>{attendance.rate !== null ? `${attendance.rate}%` : '—'}</b></div>
          </div>
        </section>
      )}

      {t.showProgression !== false && model.progression && (
        <section className="rc-section">
          <h2 className="rc-h2">Academic progression</h2>
          <div className="rc-prog">
            <div className="rc-field"><span className="rc-field-k">Current grade</span><span className="rc-field-v">{model.progression.currentGrade ?? '—'}</span></div>
            <div className="rc-field"><span className="rc-field-k">Standing on results</span><span className="rc-field-v">{model.progression.eligibility}</span></div>
            <div className="rc-field"><span className="rc-field-k">Promotion decision</span><span className="rc-field-v">{model.progression.finalDecision}</span></div>
          </div>
          {model.progression.note && <div className="rc-note">{model.progression.note}</div>}
        </section>
      )}

      {t.showComments !== false && (
        <section className="rc-section">
          <h2 className="rc-h2">Comments</h2>
          <div className="rc-comments">
            <div className="rc-comment"><span className="rc-comment-k">Class adviser</span><p>{comments.classTeacher || '—'}</p></div>
            <div className="rc-comment"><span className="rc-comment-k">Principal</span><p>{comments.principal || '—'}</p></div>
            {(comments.subjectTeacher || []).map((c, i) => (
              <div className="rc-comment" key={`${c.subjectName}-${i}`}>
                <span className="rc-comment-k">{c.subjectName || 'Subject'} teacher{c.authorName ? ` · ${c.authorName}` : ''}</span>
                <p>{c.comment || '—'}</p>
              </div>
            ))}
            {comments.extracurricular && <div className="rc-comment"><span className="rc-comment-k">Extracurricular</span><p>{comments.extracurricular}</p></div>}
            {comments.awards && <div className="rc-comment"><span className="rc-comment-k">Awards</span><p>{comments.awards}</p></div>}
          </div>
        </section>
      )}

      {t.showSignatures !== false && model.signatures && model.signatures.length > 0 && (
        <section className="rc-section rc-signs">
          {model.signatures.map((sig, i) => (
            <div className="rc-sign" key={i}>
              <div className="rc-sign-line">{sig.name || ''}</div>
              <div className="rc-sign-role">{sig.role}</div>
              {sig.status && <div className="rc-sign-status">{sig.status}{sig.date ? ` · ${fmtDate(sig.date)}` : ''}</div>}
            </div>
          ))}
        </section>
      )}

      {t.showVerification !== false && model.verification && model.verification.reference && (
        <section className="rc-section rc-verify">
          {model.verification.qr && (
            <img className="rc-qr" src={model.verification.qr} alt="Report verification code" />
          )}
          <div>
            <div className="rc-verify-title">Report authenticity</div>
            <div className="rc-verify-ref">Reference: {model.verification.reference}</div>
            {model.verification.url && <div className="rc-verify-url">{model.verification.url}</div>}
            <div className="rc-verify-note">Scan to confirm this report was issued by the school.</div>
          </div>
        </section>
      )}

      {model.approval && (
        <div className="rc-approval">
          {model.approval.statusLabel}{model.approval.byName ? ` · ${model.approval.byName}` : ''}{model.approval.at ? ` · ${fmtDate(model.approval.at)}` : ''}
        </div>
      )}

      {t.footerNote && <footer className="rc-foot">{t.footerNote}</footer>}
    </div>
  );
}
