// Turns the raw school analytics bundle into a short, ranked list of
// recommendations for the admin Analytics Report.
//
// Two paths, and the second is the one that matters for reliability:
//   - rules() always runs and always produces findings, because the thresholds
//     are ordinary school policy (a 70% pass rate, a subject under 55, a grade
//     losing ground between semesters).
//   - enrichWithAi() layers a written narrative on top when Ollama is up.
//     When it is down, the caller still gets the rules, just without prose.
//
// Nothing here throws: an AI failure must never take the report down with it.

const { queryOllama, aiHealthCheck } = require('./ai');

// Policy thresholds. Exported so the tests can assert against the same numbers
// the report explains to the user.
const THRESHOLDS = {
  weakPassRate: 70,        // grade below this is flagged
  weakSubjectAverage: 55,  // subject average below this is flagged
  weakSubjectPassRate: 60,
  strongSubjectPassRate: 90,
  decliningTrend: -3,      // grade lost this many points or more
  improvingTrend: 3,
  weakAttendance: 80,
  strongCorrelation: 0.4,
  riskFailureShare: 40     // % of a risk band failing that is a red flag
};

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

function finding({ category, severity, title, detail, recommendation, metric }) {
  return {
    category,
    severity,
    title,
    detail,
    recommendation: recommendation || null,
    metric: metric == null ? null : metric
  };
}

/**
 * Rule-based findings over the analytics bundle. Pure function of its input.
 */
function rules(bundle) {
  const out = [];
  const { grades = [], subjects = [], attendance = {}, risk = [], trends = {}, teachers = [], performance = {} } = bundle;

  // ---- At-risk grades ----
  grades.forEach((g) => {
    if (g.passRate != null && g.passRate < THRESHOLDS.weakPassRate) {
      const gap = g.passRate < 50 ? 'critical' : 'warning';
      out.push(finding({
        category: 'at-risk-grades',
        severity: gap,
        title: `Grade ${g.grade} pass rate is ${g.passRate}%`,
        detail: `${g.failedStudents} of ${g.evaluatedStudents} evaluated students are below the grade ${g.passMark} pass mark (${g.failedMale} male, ${g.failedFemale} female).`,
        recommendation: `Schedule a remedial review for grade ${g.grade} this term and check whether the ${g.weakestSubjects[0] ? g.weakestSubjects[0].name : 'weakest subject'} syllabus is being covered on schedule.`,
        metric: g.passRate
      }));
    }
    if (g.trend != null && g.trend <= THRESHOLDS.decliningTrend) {
      out.push(finding({
        category: 'improvement-trends',
        severity: g.trend <= -6 ? 'warning' : 'info',
        title: `Grade ${g.grade} declined ${Math.abs(g.trend)} points`,
        detail: `The grade average moved from ${g.sem1Average} in semester 1 to ${g.sem2Average} in semester 2.`,
        recommendation: `Compare assessment difficulty across the two semesters before treating this as a teaching regression — a harder paper moves the average without any change in teaching.`,
        metric: g.trend
      }));
    }
    if (g.trend != null && g.trend >= THRESHOLDS.improvingTrend) {
      out.push(finding({
        category: 'improvement-trends',
        severity: 'info',
        title: `Grade ${g.grade} improved ${g.trend} points`,
        detail: `Average rose from ${g.sem1Average} to ${g.sem2Average} between semesters.`,
        recommendation: 'Note the teaching practices and study habits behind this result so they can be repeated in other grades.',
        metric: g.trend
      }));
    }
    // A gender gap of 10+ points is large enough to be worth naming.
    if (g.malePassRate != null && g.femalePassRate != null && Math.abs(g.malePassRate - g.femalePassRate) >= 10) {
      const higher = g.malePassRate > g.femalePassRate ? 'male' : 'female';
      const lower = higher === 'male' ? 'female' : 'male';
      out.push(finding({
        category: 'gender-gap',
        severity: 'warning',
        title: `Grade ${g.grade}: ${higher} students pass at ${g.malePassRate > g.femalePassRate ? g.malePassRate : g.femalePassRate}% vs ${g.malePassRate > g.femalePassRate ? g.femalePassRate : g.malePassRate}% for ${lower}`,
        detail: `The gap in this grade is ${Math.abs(g.malePassRate - g.femalePassRate)} points.`,
        recommendation: `Break the grade down further by class and check whether ${lower} students in one particular section are carrying the gap.`,
        metric: Math.abs(g.malePassRate - g.femalePassRate)
      }));
    }
  });

  // ---- Subject weakness ----
  subjects
    .filter(s => s.average != null && (s.average < THRESHOLDS.weakSubjectAverage || (s.passRate != null && s.passRate < THRESHOLDS.weakSubjectPassRate)))
    .slice(0, 5)
    .forEach(s => {
      out.push(finding({
        category: 'subject-weakness',
        severity: s.passRate != null && s.passRate < 50 ? 'critical' : 'warning',
        title: `${s.name} is the weakest subject (average ${s.average})`,
        detail: `${s.failedCount} of ${s.gradedCount} recorded results fall below the pass mark${s.trend != null ? `, and the subject average moved ${s.trend > 0 ? 'up' : 'down'} ${Math.abs(s.trend)} points between semesters` : ''}.`,
        recommendation: `Have the subject teacher review the grade ${s.grades.join(', ')} scheme of work and identify which topic the class has not covered.`,
        metric: s.average
      }));
    });

  // ---- Attendance impact ----
  const corr = attendance.correlation || {};
  if (corr.coefficient != null) {
    if (corr.coefficient >= THRESHOLDS.strongCorrelation) {
      out.push(finding({
        category: 'attendance-impact',
        severity: 'info',
        title: `Attendance and results move together (r = ${corr.coefficient})`,
        detail: `Across ${corr.studentCount} students with both attendance and marks recorded, higher attendance is associated with higher averages.`,
        recommendation: 'Attendance follow-up is a defensible lever for raising results here. Prioritise students below 80% for attendance.',
        metric: corr.coefficient
      }));
    } else if (corr.coefficient < 0) {
      out.push(finding({
        category: 'attendance-impact',
        severity: 'warning',
        title: `Attendance does not predict results in this school (r = ${corr.coefficient})`,
        detail: `Across ${corr.studentCount} students, students with lower attendance are scoring as well or better.`,
        recommendation: 'Attendance intervention alone will not move results. Look at study habits and assessment design instead.',
        metric: corr.coefficient
      }));
    } else {
      out.push(finding({
        category: 'attendance-impact',
        severity: 'info',
        title: 'Attendance has little measurable effect on results',
        detail: `The correlation is ${corr.coefficient} across ${corr.studentCount} students — too weak to act on.`,
        recommendation: 'Attendance is worth maintaining, but do not expect it to be the lever on academic performance this year.',
        metric: corr.coefficient
      }));
    }
  }
  if (attendance.schoolRate != null && attendance.schoolRate < THRESHOLDS.weakAttendance) {
    out.push(finding({
      category: 'attendance-impact',
      severity: 'warning',
      title: `School attendance is ${attendance.schoolRate}% over the last ${attendance.windowDays} days`,
      detail: `${attendance.recordCount} attendance records across ${attendance.studentsTracked} students.`,
      recommendation: 'Follow up on repeated absences. Chronic absence is one of the strongest predictors of a student later dropping out.',
      metric: attendance.schoolRate
    }));
  }

  // ---- Behaviour / risk ----
  risk.forEach((r) => {
    if (r.count === 0) return;
    const share = r.count ? Math.round((r.failedCount / r.count) * 100) : 0;
    if ((r.level === 'High Risk' || r.level === 'Critical') && share >= THRESHOLDS.riskFailureShare) {
      out.push(finding({
        category: 'at-risk-grades',
        severity: r.level === 'Critical' ? 'critical' : 'warning',
        title: `${share}% of ${r.level.toLowerCase()} students are failing`,
        detail: `${r.failedCount} of ${r.count} students flagged ${r.level} are below their pass mark (grade average ${r.average ?? '—'}).`,
        recommendation: `Review these students individually. Behaviour flags and failing results in the same group usually mean support is needed in both areas.`,
        metric: share
      }));
    }
  });

  // ---- Teacher effectiveness ----
  const teaching = teachers.filter(t => t.average != null && t.subjectCount > 0);
  if (teaching.length >= 3) {
    const sorted = [...teaching].sort((a, b) => b.average - a.average);
    const top = sorted[0];
    const bottom = sorted[sorted.length - 1];
    out.push(finding({
      category: 'teacher-effectiveness',
      severity: 'info',
      title: 'Teacher results range from ' + bottom.average + ' to ' + top.average,
      detail: `${top.fullName} has the highest subject average (${top.average} across ${top.subjectCount} subject(s)); ${bottom.fullName} the lowest (${bottom.average}).`,
      recommendation: 'These figures track the results of a class, not the quality of a teacher. Use them to find classes that need observation or support, not to rank staff.',
      metric: top.average
    }));
    const struggling = sorted.filter(t => t.average != null && t.average < THRESHOLDS.weakSubjectAverage);
    if (struggling.length) {
      out.push(finding({
        category: 'teacher-effectiveness',
        severity: 'warning',
        title: `${struggling.length} teacher(s) averaging below ${THRESHOLDS.weakSubjectAverage}`,
        detail: struggling.map(t => `${t.fullName} (${t.average})`).join(', '),
        recommendation: 'Offer a mentoring or materials review session before term assessment.',
        metric: struggling.length
      }));
    }
  }

  // ---- School-level summary ----
  if (performance.passRate != null) {
    const tone = performance.passRate >= 85 ? 'info' : (performance.passRate >= THRESHOLDS.weakPassRate ? 'info' : 'warning');
    out.push(finding({
      category: 'summary',
      severity: tone,
      title: `School pass rate is ${performance.passRate}%`,
      detail: `${performance.passed.count} passed and ${performance.failed.count} failed of ${bundle.totals.evaluatedStudents} evaluated students, averaging ${performance.schoolAverage}.`,
      recommendation: performance.passRate < THRESHOLDS.weakPassRate
        ? 'Set a whole-school pass rate target for the coming term and track it against this baseline.'
        : 'Maintain current practices and monitor the grades and subjects flagged above.',
      metric: performance.passRate
    }));
  }
  if (trends.sem1Average != null && trends.sem2Average != null) {
    const delta = Math.round((trends.sem2Average - trends.sem1Average) * 100) / 100;
    out.push(finding({
      category: 'improvement-trends',
      severity: 'info',
      title: `School average ${delta >= 0 ? 'rose' : 'fell'} ${Math.abs(delta)} points semester on semester`,
      detail: `${trends.sem1Average} → ${trends.sem2Average} across all evaluated students.`,
      recommendation: delta >= 0
        ? 'Identify what changed in semester 2 and keep it.'
        : 'Check whether the semester 2 assessments were harder before adjusting teaching.',
      metric: delta
    }));
  }

  return out.sort((a, b) => (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]));
}

// Compact numeric digest handed to the model. Deliberately aggregate — no student
// names go to the AI, only counts and averages.
function digest(bundle) {
  const { grades = [], subjects = [], attendance = {}, performance = {}, totals = {} } = bundle;
  return [
    `Academic year: ${bundle.year}`,
    `Students: ${totals.activeStudents} active, ${totals.evaluatedStudents} with recorded results`,
    `School pass rate: ${performance.passRate ?? 'n/a'}%, average ${performance.schoolAverage ?? 'n/a'}`,
    `Passing: ${performance.passed?.male ?? 0} male, ${performance.passed?.female ?? 0} female`,
    `Failing: ${performance.failed?.male ?? 0} male, ${performance.failed?.female ?? 0} female`,
    `Attendance (last ${attendance.windowDays} days): ${attendance.schoolRate ?? 'n/a'}%, correlation with results r=${attendance.correlation?.coefficient ?? 'n/a'}`,
    `Semester movement: sem1 ${bundle.trends?.sem1Average ?? 'n/a'} → sem2 ${bundle.trends?.sem2Average ?? 'n/a'}`,
    'Per grade:',
    ...grades.map(g => `  Grade ${g.grade}: ${g.totalStudents} students (${g.male} male, ${g.female} female), pass ${g.passRate ?? 'n/a'}%, avg ${g.average ?? 'n/a'}, trend ${g.trend ?? 'n/a'}, weakest ${g.weakestSubjects?.[0]?.name ?? 'n/a'}`),
    'Per subject:',
    ...subjects.slice(0, 12).map(s => `  ${s.name} (grades ${s.grades.join('/')}): avg ${s.average}, pass ${s.passRate ?? 'n/a'}%, trend ${s.trend ?? 'n/a'}`)
  ].join('\n');
}

const NARRATIVE_PROMPT = `You are advising a school director on academic performance. Here are the school's figures:

%s

Write a brief analytical summary in plain English, following this structure exactly:
SUMMARY: one or two sentences on the overall state of the school.
STRENGTHS: the strongest areas, based only on the figures above.
CONCERNS: the areas needing attention.
RECOMMENDATIONS: three to five concrete, specific actions. Name the grade or subject in each.

Rules:
- Cite figures. Do not invent any number that is not above.
- No jargon, no preamble, no markdown headings.
- Maximum 250 words.`;

/**
 * Ask BnexusAI for a written summary. Resolves to null when the AI is
 * unavailable or returns nothing usable — never throws.
 */
async function narrate(bundle) {
  try {
    const health = await aiHealthCheck();
    if (!health.online || !health.hasModel) return null;
    const raw = await queryOllama(NARRATIVE_PROMPT.replace('%s', digest(bundle)), undefined, {
      timeout: 60000,
      numPredict: 500
    });
    if (!raw || !raw.trim()) return null;

    // The model is asked for labelled lines; parse them into sections and fall
    // back to the whole reply as a single paragraph if the labels are missing.
    const text = raw.trim();
    const sections = {};
    // The global flag is required: a non-global regexp never advances lastIndex,
    // so `while (re.exec(...))` would loop forever on the first match and hang
    // the whole event loop. matchAll rejects a non-global pattern for this reason.
    const re = /^(SUMMARY|STRENGTHS|CONCERNS|RECOMMENDATIONS):\s*([\s\S]*?)(?=^(?:SUMMARY|STRENGTHS|CONCERNS|RECOMMENDATIONS):|$)/gim;
    for (const m of text.matchAll(re)) {
      sections[m[1].toLowerCase()] = m[2].trim();
    }
    const keys = Object.keys(sections);
    if (keys.length === 0) return { summary: text, strengths: null, concerns: null, recommendations: null };
    return {
      summary: sections.summary || null,
      strengths: sections.strengths || null,
      concerns: sections.concerns || null,
      recommendations: sections.recommendations || null
    };
  } catch {
    // An AI failure is expected when Ollama is not running. The caller falls
    // back to the rule-based findings, so there is nothing to report.
    return null;
  }
}

/**
 * Full insight bundle: rule findings always, AI narrative when available.
 *
 * @param {Object} bundle output of buildSchoolAnalytics
 * @param {Object} opts   { ai: boolean } — set ai:false to skip the model call
 */
async function buildInsights(bundle, opts = {}) {
  const findings = rules(bundle);
  let narrative = null;
  let aiUsed = false;
  if (opts.ai !== false) {
    narrative = await narrate(bundle);
    aiUsed = !!narrative;
  }
  return {
    year: bundle.year,
    generatedAt: new Date().toISOString(),
    aiUsed,
    narrative,
    thresholds: THRESHOLDS,
    // Grouped so the UI can render one block per category without re-sorting.
    categories: ['summary', 'at-risk-grades', 'subject-weakness', 'attendance-impact', 'improvement-trends', 'gender-gap', 'teacher-effectiveness']
      .map(category => ({
        category,
        findings: findings.filter(f => f.category === category)
      }))
      .filter(c => c.findings.length > 0),
    total: findings.length
  };
}

module.exports = {
  buildInsights,
  rules,
  narrate,
  digest,
  THRESHOLDS
};