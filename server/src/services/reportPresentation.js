// Official Academic Report — presentation layer.
//
// This module NEVER recalculates an official academic value. The numbers it
// decorates (semester scores, subject averages, pass marks, passed/failed
// flags, EES average, evaluation average, total average, rank and result)
// arrive already computed from the authoritative services:
//
//   * services/reportCard.js   — the frozen, publishable snapshot
//   * routes/student.js        — the live dashboard computation
//
// Everything added here is a presentation metric derived transparently from
// those stored values: the semester-to-semester change, whether a subject sits
// above or below the student's own overall average, counts of passed/failed
// subjects, and deterministic observations. None of it can change a pass/fail
// result, an average or a rank.
//
// The module is also the single place that knows how a report is described for
// authenticity: a stable reference derived from the card's own id and a QR
// payload pointing at the public verification endpoint.

const QRCode = require('qrcode');

const REPORT_TITLE = 'Official Academic Report';

// Defaults for a school's print configuration. Existing schools keep their four
// original toggles; the newer sections default to visible so a report gains the
// richer layout without an administrator having to opt in.
const DEFAULT_TEMPLATE = {
  title: REPORT_TITLE,
  showLogo: true,
  showRank: true,
  showAttendance: true,
  showSubjects: true,
  showEes: true,
  showInsights: true,
  showComments: true,
  showSignatures: true,
  showProgression: true,
  showVerification: true,
  paperSize: 'a4',
  // Both are read by the print stylesheet in ReportCardDocument. Nothing is
  // offered in the settings panel that the renderer cannot honour.
  orientation: 'portrait',
  margin: 'normal',
  headerNote: '',
  footerNote: ''
};

const PAPER_SIZES = ['a4', 'letter'];
const ORIENTATIONS = ['portrait', 'landscape'];
const MARGINS = ['narrow', 'normal', 'wide'];

function round2(n) {
  return n === null || n === undefined ? null : Math.round(n * 100) / 100;
}

function presentValue(value) {
  return { available: value !== null && value !== undefined, value: value ?? null };
}

// Booleans in the stored template are read defensively: a missing key falls back
// to the default rather than to `undefined` (which would hide a section).
function normalizeTemplate(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = { ...DEFAULT_TEMPLATE };
  for (const key of Object.keys(DEFAULT_TEMPLATE)) {
    if (key === 'headerNote' || key === 'footerNote') {
      out[key] = String(src[key] ?? '').slice(0, 240);
    } else if (key === 'title') {
      out[key] = String(src[key] ?? DEFAULT_TEMPLATE.title).slice(0, 120) || DEFAULT_TEMPLATE.title;
    } else if (key === 'paperSize') {
      const size = String(src[key] ?? DEFAULT_TEMPLATE.paperSize).toLowerCase();
      out[key] = PAPER_SIZES.includes(size) ? size : DEFAULT_TEMPLATE.paperSize;
    } else if (key === 'orientation') {
      const value = String(src[key] ?? DEFAULT_TEMPLATE.orientation).toLowerCase();
      out[key] = ORIENTATIONS.includes(value) ? value : DEFAULT_TEMPLATE.orientation;
    } else if (key === 'margin') {
      const value = String(src[key] ?? DEFAULT_TEMPLATE.margin).toLowerCase();
      out[key] = MARGINS.includes(value) ? value : DEFAULT_TEMPLATE.margin;
    } else {
      out[key] = src[key] === undefined ? DEFAULT_TEMPLATE[key] : src[key] !== false;
    }
  }
  return out;
}

// A stable, opaque handle for a card. Derived from the card's own id so the same
// report always yields the same reference without storing an extra field, and
// so a forged reference simply will not resolve.
function reportReference(card) {
  const id = card && (card._id || card.id);
  if (!id) return null;
  return `RC-${String(id).toUpperCase()}`;
}

function referenceToId(reference) {
  const raw = String(reference || '').trim().toUpperCase();
  const hex = raw.startsWith('RC-') ? raw.slice(3) : raw;
  return /^[A-F0-9]{24}$/.test(hex) ? hex : null;
}

// ---------- subject decoration ----------

function decorateSubject(subject, overallAverage) {
  const sem1 = subject.sem1 ?? null;
  const sem2 = subject.sem2 ?? null;
  const average = subject.average ?? null;
  const passMark = subject.passMark ?? null;

  // Semester-to-semester change is a presentation metric only. It is shown
  // only when both semesters exist, and it never touches the pass/fail flag.
  const change = sem1 !== null && sem2 !== null ? round2(sem2 - sem1) : null;

  return {
    subjectId: subject.subjectId ? String(subject.subjectId) : null,
    name: subject.name || '',
    sem1,
    sem2,
    average,
    passMark,
    passed: subject.passed ?? null,
    isEes: !!subject.isEes,
    change,
    changeDirection: change === null ? null : change > 0 ? 'up' : change < 0 ? 'down' : 'same',
    aboveAverage: average !== null && overallAverage !== null ? average > overallAverage : null,
    belowAverage: average !== null && overallAverage !== null ? average < overallAverage : null,
    needsAttention:
      subject.passed === false ||
      (average !== null && passMark !== null && average < passMark)
  };
}

function decorateSubjects(subjects, overallAverage) {
  return (subjects || []).map(s => decorateSubject(s, overallAverage));
}

function summaryCounts(subjects) {
  let passed = 0;
  let failed = 0;
  let pending = 0;
  for (const s of subjects || []) {
    if (s.passed === true) passed++;
    else if (s.passed === false) failed++;
    else pending++;
  }
  return { passed, failed, pending, total: (subjects || []).length };
}

const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''));

// Deterministic, transparent observations. The wording is deliberately factual:
// it never labels a student, never predicts, and never infers a learning
// difficulty. Every entry is tagged with its source so a teacher's comment or an
// AI suggestion can be told apart from a calculation.
function buildInsights(subjects, overallAverage) {
  const rows = (subjects || []).filter(s => s.average !== null && s.average !== undefined);
  if (rows.length === 0) {
    return [{
      id: 'no-results',
      tone: 'neutral',
      source: 'calculated',
      text: 'No subject results have been recorded for this period yet.'
    }];
  }

  const out = [];
  const sorted = [...rows].sort((a, b) => (b.average - a.average) || byName(a, b));
  const highest = sorted[0];
  const lowest = sorted[sorted.length - 1];

  out.push({
    id: 'highest', tone: 'positive', source: 'calculated',
    text: `Highest result: ${highest.name} — ${round2(highest.average)}.`
  });
  if (lowest && lowest !== highest) {
    out.push({
      id: 'lowest', tone: 'neutral', source: 'calculated',
      text: `Lowest result: ${lowest.name} — ${round2(lowest.average)}.`
    });
  }

  if (overallAverage !== null && overallAverage !== undefined) {
    const above = rows.filter(s => s.average > overallAverage).map(s => s.name);
    const below = rows.filter(s => s.average < overallAverage).map(s => s.name);
    if (above.length) {
      out.push({
        id: 'above-average', tone: 'positive', source: 'calculated',
        text: `Above the overall average (${round2(overallAverage)}): ${above.join(', ')}.`
      });
    }
    if (below.length) {
      out.push({
        id: 'below-average', tone: 'neutral', source: 'calculated',
        text: `Below the overall average (${round2(overallAverage)}): ${below.join(', ')}.`
      });
    }
  }

  const improved = rows
    .filter(s => s.sem1 !== null && s.sem2 !== null && s.sem2 > s.sem1)
    .map(s => s.name);
  const declined = rows
    .filter(s => s.sem1 !== null && s.sem2 !== null && s.sem2 < s.sem1)
    .map(s => s.name);
  if (improved.length) {
    out.push({
      id: 'improved', tone: 'positive', source: 'calculated',
      text: `Improved from semester 1 to semester 2: ${improved.join(', ')}.`
    });
  }
  if (declined.length) {
    out.push({
      id: 'declined', tone: 'warning', source: 'calculated',
      text: `Declined from semester 1 to semester 2: ${declined.join(', ')}.`
    });
  }

  const failed = rows.filter(s => s.passed === false).map(s => s.name);
  if (failed.length) {
    out.push({
      id: 'failed', tone: 'warning', source: 'calculated',
      text: `Below the subject pass mark in: ${failed.join(', ')}.`
    });
  }

  return out;
}

// ---------- section views ----------

function attendanceView(attendance) {
  const a = attendance || {};
  const total = a.total || 0;
  return {
    available: total > 0,
    present: a.present || 0,
    absent: a.absent || 0,
    late: a.late || 0,
    excused: a.excused || 0,
    grantedLeave: a.grantedLeave || 0,
    approvedAbsence: a.approvedAbsence || 0,
    // The existing model records an unexcused absence simply as `absent`, with
    // excused absences tracked separately. Surfaced under its honest name.
    unexcused: a.absent || 0,
    total,
    rate: a.rate ?? null
  };
}

// The report states the current grade and the standing on recorded results; the
// promotion decision itself belongs to the school's own workflow and is shown as
// Pending until a decision exists. It is deliberately never inferred here.
function progressionView(card) {
  const grade = card.grade ?? null;
  let eligibility;
  if (card.result === 'Passed') eligibility = 'Meets the pass requirement on recorded results';
  else if (card.result === 'Failed') eligibility = 'Below the pass requirement on recorded results';
  else eligibility = 'Not enough recorded results to judge';

  return {
    currentGrade: grade,
    academicYear: card.academicYear || '',
    eligibility,
    finalDecision: 'Pending',
    nextGrade: null,
    remedial: null,
    note: 'The promotion decision is recorded by the school through its own process; this report does not determine it.'
  };
}

function signaturesView(card, adviserName) {
  return [
    { role: 'Class Adviser', name: adviserName || '' },
    { role: 'Principal', name: '' },
    { role: 'School Head', name: '' }
  ].map(sig => ({
    ...sig,
    status: card.status === 'published' ? 'Published' : 'Pending',
    date: card.status === 'published' ? card.publishedAt || null : null
  }));
}

function commentsView(card) {
  return {
    classTeacher: card.classTeacherComment || '',
    principal: card.principalComment || '',
    extracurricular: card.extracurricular || '',
    awards: card.awards || '',
    subjectTeacher: (card.subjectTeacherComments || []).map(c => ({
      subjectId: c.subjectId ? String(c.subjectId) : null,
      subjectName: c.subjectName || '',
      comment: c.comment || '',
      authorName: c.authorName || '',
      updatedAt: c.updatedAt || null
    }))
  };
}

function paperSizeFor(paperSize) {
  return PAPER_SIZES.includes(paperSize) ? paperSize : 'a4';
}

// Build the complete presentation object from an already-computed card and the
// school it belongs to. `verifyBaseUrl` (scheme + host) turns the reference into
// an absolute verification link; when it is absent, or the card is not
// published, no QR is generated — a draft has nothing to authenticate.
async function buildPresentation({
  card,
  school = {},
  adviserName = '',
  template = {},
  verifyBaseUrl = '',
  includeQr = false
}) {
  const settings = normalizeTemplate(template);
  const overallAverage = card.overallAverage ?? null;
  const subjects = decorateSubjects(card.subjects || [], overallAverage);
  const counts = summaryCounts(subjects);
  const reference = reportReference(card);
  const status = card.status === 'published' ? 'published' : 'draft';

  const verifyUrl =
    includeQr && verifyBaseUrl && reference ? `${verifyBaseUrl}/verify/report/${reference}` : null;

  let qr = null;
  if (verifyUrl && status === 'published') {
    try {
      qr = await QRCode.toDataURL(verifyUrl, { margin: 1, width: 220 });
    } catch {
      qr = null;
    }
  }

  return {
    title: settings.title,
    meta: {
      academicYear: card.academicYear || '',
      period: card.academicYear ? `Academic year ${card.academicYear}` : 'Current academic year',
      reference,
      issueDate: card.publishedAt || null,
      status,
      statusLabel: status === 'published' ? 'Published' : 'Draft',
      isOfficial: status === 'published',
      generatedByName: card.generatedByName || '',
      publishedByName: card.publishedByName || ''
    },
    school: {
      name: school.name || '',
      address: school.address || '',
      region: school.region || '',
      contactEmail: school.contactEmail || '',
      contactPhone: school.contactPhone || '',
      logo: settings.showLogo ? school.logo || '' : ''
    },
    student: {
      name: card.studentName || '',
      studentId: card.studentId || '',
      grade: card.grade ?? null,
      section: card.section || '',
      stream: card.stream || '',
      academicYear: card.academicYear || ''
    },
    subjects,
    summary: {
      totalAverage: presentValue(card.overallAverage),
      eesAverage: presentValue(card.eesAverage),
      evaluationAverage: presentValue(card.evaluationAverage),
      subjectsPassed: counts.passed,
      subjectsFailed: counts.failed,
      subjectsPending: counts.pending,
      subjectCount: counts.total,
      rank: presentValue(card.rank),
      overallStatus: card.result || null,
      hasEES: (card.subjects || []).some(s => s.isEes)
    },
    insights: buildInsights(subjects, overallAverage),
    attendance: attendanceView(card.attendance),
    comments: commentsView(card),
    progression: progressionView(card),
    signatures: signaturesView(card, adviserName),
    approval: {
      status,
      statusLabel: status === 'published' ? 'Published' : 'Draft',
      byName: card.publishedByName || card.generatedByName || '',
      at: card.publishedAt || null
    },
    verification: { reference, qr, url: verifyUrl },
    template: { ...settings, paperSize: paperSizeFor(settings.paperSize) }
  };
}

// Minimal, non-sensitive payload for the public verification page. It proves a
// report is genuine without exposing marks, comments or any part of the record.
function verificationPayload(card, school = {}) {
  const official = card.status === 'published';
  return {
    valid: official,
    official,
    reference: reportReference(card),
    reportTitle: REPORT_TITLE,
    schoolName: school.name || '',
    studentName: card.studentName || '',
    academicYear: card.academicYear || '',
    grade: card.grade ?? null,
    section: card.section || '',
    result: card.result || '',
    status: card.status || 'draft',
    issueDate: card.publishedAt || null
  };
}

// Shape the live dashboard computation (routes/student.js getDashboardData) into
// the same card-like object the frozen snapshots use, so both render through one
// presentation path. Every value here is copied straight from the server-side
// computation; nothing is recalculated.
function cardFromDashboard({ student, subjectRows, overallAvg, eesAvg, evaluationAvg, status, classRank, passMark }) {
  return {
    studentName: [student.firstName, student.lastName].filter(Boolean).join(' '),
    studentId: student.studentId,
    grade: student.grade,
    section: student.section || '',
    stream: student.stream || '',
    academicYear: student.academicYear || '',
    subjects: (subjectRows || []).map(r => ({
      subjectId: r.subject && r.subject._id ? r.subject._id : null,
      name: (r.subject && r.subject.name) || '',
      sem1: r.sem1,
      sem2: r.sem2,
      average: r.evaluated,
      passMark,
      passed: r.evaluated === null || r.evaluated === undefined ? null : r.evaluated >= passMark,
      isEes: !!r.isEes
    })),
    overallAverage: overallAvg,
    eesAverage: eesAvg,
    evaluationAverage: evaluationAvg,
    rank: classRank,
    result: status === 'N/A' ? '' : status,
    attendance: null,
    status: 'draft'
  };
}

module.exports = {
  REPORT_TITLE,
  DEFAULT_TEMPLATE,
  PAPER_SIZES,
  normalizeTemplate,
  round2,
  reportReference,
  referenceToId,
  decorateSubject,
  decorateSubjects,
  summaryCounts,
  buildInsights,
  attendanceView,
  progressionView,
  cardFromDashboard,
  buildPresentation,
  verificationPayload
};
