// ---------------------------------------------------------------------------
// BnexusAI school health / self-diagnostics.
//
// One scan that reads the same authoritative collections and services the rest
// of EduProject uses, then classifies what it finds. It never writes, never
// "fixes" anything and never invents a finding: every number below comes from a
// live query, and every finding carries its module, evidence and next step.
//
// Role scope is deliberate:
//   Director  -> whole school
//   Academics -> academic configuration, exams, marks, report cards, promotion
//   Registrar -> registration, admissions, transfers, data quality
// This preserves the existing Registrar/Academics separation instead of letting
// one role's AI see the other's protected configuration.
// ---------------------------------------------------------------------------

const {
  Student, Subject, Mark, Exam, ReportCard, Registration, TransferRequest,
  TeacherAssignment, PassRule, Admin, Attendance, GradeScale, Term
} = require('../models');
const { getCurrentAcademicYear, configuredGrades } = require('./academicYear');
const { readinessFor } = require('./promotion');
const { dataQualityReport } = require('./bnexusDataQuality');

const ATTENDANCE_WINDOW_DAYS = 90;
const SEVERITY_ORDER = { critical: 0, warning: 1, recommendation: 2, info: 3 };

function actorFlags(role) {
  const director = role === 'admin' || role === 'director';
  return {
    director,
    academics: director || role === 'academics',
    registrar: director || role === 'registrar'
  };
}

function allowedRoles(role) {
  return role === 'admin' || role === 'director' || role === 'academics' || role === 'registrar';
}

function finding({ severity = 'warning', title, description, module, evidence = '', affected = 0, nextStep = '', requiresReview = true }) {
  return {
    severity,
    title,
    description,
    module,
    evidence,
    affected,
    nextStep,
    requiresReview,
    source: 'live-eduproject-data'
  };
}

function check(label, status, evidence, module) {
  return { label, status, evidence, module };
}

function pct(part, total) {
  if (!total) return null;
  return Math.round((part / total) * 1000) / 10;
}

async function buildSchoolHealthReport({ schoolId, role }) {
  if (!allowedRoles(role)) return null;
  const flags = actorFlags(role);
  const year = await getCurrentAcademicYear(schoolId);
  const grades = await configuredGrades(schoolId);

  const [
    activeStudents,
    totalStudents,
    subjects,
    teachers,
    staff,
    passRules,
    scaleGrades,
    terms,
    marksWithScores,
    studentsWithMarks,
    publishedCards,
    examDocs,
    registrationCounts,
    registrationDocs,
    transferPending,
    attendanceTotal,
    attendanceAbsent,
    subjectAssignments,
    dataQuality
  ] = await Promise.all([
    Student.find({ schoolId, status: 'active' }).select('studentId grade section stream').lean(),
    Student.countDocuments({ schoolId }),
    Subject.find({ schoolId }).select('_id name gradeLevel').lean(),
    Admin.countDocuments({ schoolId, isActive: { $ne: false }, role: { $in: ['homeroom_teacher', 'subject_teacher'] } }),
    Admin.countDocuments({ schoolId, isActive: { $ne: false } }),
    PassRule.find({ schoolId }).select('grade passMark').lean(),
    GradeScale.distinct('gradeLevel', { schoolId }),
    Term.countDocuments({ schoolId }),
    Mark.countDocuments({ schoolId, score: { $ne: null } }),
    Mark.distinct('studentId', { schoolId, score: { $ne: null } }),
    flags.academics
      ? ReportCard.distinct('studentId', {
        schoolId,
        status: 'published',
        ...(year && year.name ? { academicYear: year.name } : {})
      })
      : Promise.resolve([]),
    flags.academics
      ? Exam.find({ schoolId, status: { $in: ['active', 'closed'] }, includeInFinalMark: { $ne: false } })
        .sort({ createdAt: -1 }).limit(40)
        .select('title gradeLevel subjectId semester academicYear').lean()
      : Promise.resolve([]),
    flags.registrar
      ? Promise.all(
        ['pending', 'under_review', 'additional_info_required', 'incomplete', 'approved', 'rejected']
          .map((status) => Registration.countDocuments({ schoolId, status }).then((count) => ({ status, count })))
      )
      : Promise.resolve([]),
    flags.registrar
      ? Registration.find({ schoolId, status: { $in: ['pending', 'under_review', 'additional_info_required'] } })
        .select('studentInfo outstandingRequirements')
        .limit(500).lean()
      : Promise.resolve([]),
    flags.registrar
      ? TransferRequest.countDocuments({ schoolId, status: { $in: ['pending', 'released'] } })
      : Promise.resolve(0),
    Attendance.countDocuments({
      schoolId,
      date: { $gte: new Date(Date.now() - ATTENDANCE_WINDOW_DAYS * 86400000).toISOString().slice(0, 10) }
    }),
    Attendance.countDocuments({
      schoolId,
      status: 'absent',
      date: { $gte: new Date(Date.now() - ATTENDANCE_WINDOW_DAYS * 86400000).toISOString().slice(0, 10) }
    }),
    TeacherAssignment.find({ schoolId, assignmentType: 'subject', subjectId: { $ne: null } })
      .select('subjectId teacherId').lean(),
    dataQualityReport(schoolId)
  ]);

  const activeByGrade = new Map();
  activeStudents.forEach((student) => {
    activeByGrade.set(Number(student.grade), (activeByGrade.get(Number(student.grade)) || 0) + 1);
  });

  const findings = [];
  const checks = [];
  const modules = new Set();

  // ---- Academic year and structure ----------------------------------------
  if (flags.academics) {
    modules.add('academic_config');
    if (!year) {
      findings.push(finding({
        severity: 'critical',
        title: 'No current academic year',
        description: 'Registration, promotion and year-end workflows are paused until an academic year is current.',
        module: 'Academic structure',
        evidence: 'No AcademicYear row is both isCurrent and status current/ending.',
        nextStep: 'Open Academic Structure and activate the current year.'
      }));
      checks.push(check('Current academic year', 'Not configured', 'No current year', 'Academic structure'));
    } else {
      checks.push(check('Current academic year', year.status === 'current' || year.status === 'ending' ? 'Ready' : 'Needs attention', `${year.name} (${year.status})`, 'Academic structure'));
    }

    checks.push(check('Grade structure', grades.length ? 'Ready' : 'Not configured', `${grades.length} grade(s) configured`, 'Academic structure'));
    if (!grades.length) {
      findings.push(finding({
        severity: 'critical',
        title: 'Grade structure is empty',
        description: 'Without configured grades, subjects, pass rules and promotion cannot be evaluated correctly.',
        module: 'Academic structure',
        evidence: 'No Class, GradeScale or Subject grade levels were found.',
        nextStep: 'Configure the school grade structure before the next academic period.'
      }));
    }

    const scaleSet = new Set(scaleGrades.map(Number));
    const missingScales = grades.filter((grade) => !scaleSet.has(Number(grade)));
    checks.push(check('Grade scales', missingScales.length ? 'Needs attention' : 'Ready', missingScales.length ? `${missingScales.length} grade(s) without a scale` : 'Every configured grade has a scale', 'Academic structure'));
    if (missingScales.length) {
      findings.push(finding({
        severity: 'warning',
        title: 'Grade scales missing',
        description: 'Report cards and official results need a grade scale for each configured grade.',
        module: 'Academic structure',
        evidence: `Missing for grade(s): ${missingScales.join(', ')}.`,
        affected: missingScales.length,
        nextStep: 'Add the missing grade scales in Academic Structure.'
      }));
    }

    checks.push(check('Terms & semesters', terms ? 'Ready' : 'Needs attention', terms ? `${terms} term(s) configured` : 'No terms configured', 'Academic structure'));
    if (!terms) {
      findings.push(finding({
        severity: 'recommendation',
        title: 'No terms configured',
        description: 'Term dates make reporting and exam scheduling easier to audit; nothing is blocked, but the academic calendar is less explicit.',
        module: 'Academic structure',
        evidence: 'No Term rows exist for this school.',
        nextStep: 'Add the term or semester calendar if the school uses one.'
      }));
    }

    checks.push(check('Subjects configured', subjects.length ? 'Ready' : 'Not configured', `${subjects.length} subject(s)`, 'Academic structure'));
    if (!subjects.length) {
      findings.push(finding({
        severity: 'critical',
        title: 'No subjects configured',
        description: 'Marks, report cards, promotion and exam results cannot be calculated without subjects.',
        module: 'Academic structure',
        evidence: 'No Subject rows exist for this school.',
        nextStep: 'Configure subjects for the current grades.'
      }));
    }

    const ruleGrades = new Set(passRules.map((rule) => Number(rule.grade)));
    const missingRules = grades.filter((grade) => !ruleGrades.has(Number(grade)));
    checks.push(check('Pass rules', missingRules.length ? 'Needs attention' : 'Ready', missingRules.length ? `${missingRules.length} grade(s) use the default pass mark` : 'Every configured grade has a pass rule', 'Academic structure'));
    if (missingRules.length) {
      findings.push(finding({
        severity: 'recommendation',
        title: 'Default pass marks in use',
        description: 'These grades fall back to EduProject\'s default pass mark rather than a school-specific rule.',
        module: 'Academic structure',
        evidence: `Grade(s): ${missingRules.join(', ')}.`,
        affected: missingRules.length,
        nextStep: 'Review Settings → Academic rules and save school pass marks.'
      }));
    }

    if (subjects.length) {
      const assigned = new Set(subjectAssignments.map((row) => String(row.subjectId)));
      const unassigned = subjects.filter((subject) => !assigned.has(String(subject._id)));
      checks.push(check('Teacher assignment coverage', unassigned.length ? 'Needs attention' : 'Ready', unassigned.length ? `${unassigned.length} subject(s) without a teacher assignment` : 'Every subject has a teacher assignment', 'Academics'));
      if (unassigned.length) {
        findings.push(finding({
          severity: unassigned.length === subjects.length ? 'warning' : 'recommendation',
          title: 'Subjects without a teacher assignment',
          description: 'Unassigned subjects cannot be managed by a subject teacher in the teaching workspace.',
          module: 'Academics',
          evidence: `Unassigned: ${unassigned.slice(0, 10).map((s) => s.name).join(', ')}${unassigned.length > 10 ? '…' : ''}.`,
          affected: unassigned.length,
          nextStep: 'Assign the subjects to teachers in the Academics workspace.'
        }));
      }
    }

    // ---- Exams and marks --------------------------------------------------
    modules.add('exams');
    const noSubjectExams = examDocs.filter((exam) => !exam.subjectId);
    let examGapRows = 0;
    let missingExamMarks = 0;
    for (const exam of examDocs) {
      if (!exam.subjectId) continue;
      const expected = activeByGrade.get(Number(exam.gradeLevel)) || 0;
      const marked = await Mark.countDocuments({
        schoolId,
        subjectId: exam.subjectId,
        semester: exam.semester || 1,
        academicYear: exam.academicYear || '',
        score: { $ne: null }
      });
      const gap = Math.max(0, expected - marked);
      if (gap > 0) {
        examGapRows += 1;
        missingExamMarks += gap;
      }
    }
    checks.push(check('Exam configuration', noSubjectExams.length ? 'Needs attention' : 'Ready', noSubjectExams.length ? `${noSubjectExams.length} exam(s) without a subject` : `${examDocs.length} recent exam(s) fully configured`, 'Exams'));
    if (noSubjectExams.length) {
      findings.push(finding({
        severity: 'warning',
        title: 'Exams without a subject',
        description: 'An exam without a subject cannot count toward a final mark or be auto-matched to marks.',
        module: 'Exams',
        evidence: `${noSubjectExams.length} of ${examDocs.length} recent exam(s) have no subject.`,
        affected: noSubjectExams.length,
        nextStep: 'Open the exam workspace and set the missing subject.'
      }));
    }
    checks.push(check('Marks completeness', missingExamMarks ? 'Needs attention' : 'Ready', missingExamMarks ? `${missingExamMarks} student mark(s) missing across ${examGapRows} exam(s)` : 'No mark gaps in recent exams', 'Marks'));
    if (missingExamMarks) {
      findings.push(finding({
        severity: 'warning',
        title: 'Exam marks are incomplete',
        description: 'Report-card and promotion calculations will be incomplete until these marks are entered.',
        module: 'Marks',
        evidence: `${missingExamMarks} missing mark(s) across ${examGapRows} exam(s).`,
        affected: missingExamMarks,
        nextStep: 'Open Marks Entry or the exam workspace and complete the missing results.'
      }));
    }

    // ---- Report cards -----------------------------------------------------
    modules.add('report_cards');
    const publishedSet = new Set(publishedCards.map(String));
    const studentsWithMarksSet = new Set(studentsWithMarks.map(String));
    const missingCards = [...studentsWithMarksSet].filter((studentId) => !publishedSet.has(String(studentId))).length;
    checks.push(check('Report-card readiness', missingCards ? 'Needs attention' : 'Ready', missingCards ? `${missingCards} evaluated student(s) have no published card${year ? ` for ${year.name}` : ''}` : 'Every evaluated student has a published card', 'Report cards'));
    if (missingCards) {
      findings.push(finding({
        severity: 'warning',
        title: 'Report cards not ready',
        description: 'Students with marks but no published report card may be missing official results.',
        module: 'Report cards',
        evidence: `${missingCards} student(s) with marks have no published card${year ? ` for ${year.name}` : ''}.`,
        affected: missingCards,
        nextStep: 'Review Report Cards for the current year and generate or publish the missing cards.'
      }));
    }

    // ---- Promotion --------------------------------------------------------
    modules.add('promotion');
    if (year) {
      try {
        const preview = await readinessFor({ schoolId, sourceYear: year });
        const counts = preview.counts || {};
        const blockers = (preview.blocking || []).length;
        checks.push(check('Promotion readiness', preview.ready ? 'Ready' : 'Needs attention', preview.ready ? `${counts.total || 0} student(s) have a valid outcome` : `${blockers} student(s) block promotion`, 'Promotion'));
        if (!preview.ready) {
          findings.push(finding({
            severity: 'warning',
            title: 'Promotion review has blockers',
            description: 'The year cannot be finalized while students have unresolved outcomes or missing stream choices.',
            module: 'Promotion',
            evidence: `${blockers} blocking student(s); ${counts.grade10MissingStream || 0} Grade 10 stream choice(s) missing.`,
            affected: blockers || counts.grade10MissingStream || 0,
            nextStep: 'Open the year-end review, resolve the blockers and re-run the preview.'
          }));
        }
      } catch (err) {
        checks.push(check('Promotion readiness', 'Needs attention', 'The promotion preview could not be calculated', 'Promotion'));
        findings.push(finding({
          severity: 'warning',
          title: 'Promotion preview unavailable',
          description: 'The authoritative promotion service could not build a plan with the current data.',
          module: 'Promotion',
          evidence: String(err && err.message ? err.message : 'Unknown calculation error').slice(0, 240),
          nextStep: 'Check academic configuration, marks and enrollments, then run the preview again.'
        }));
      }
    }
  }

  // ---- Registration / admissions -----------------------------------------
  if (flags.registrar) {
    modules.add('registration');
    const statusCounts = new Map(registrationCounts.map((row) => [row.status, row.count]));
    const pendingReview = ['pending', 'under_review', 'additional_info_required']
      .reduce((sum, status) => sum + (statusCounts.get(status) || 0), 0);
    const drafts = statusCounts.get('incomplete') || 0;
    const missingDocs = registrationDocs.filter((doc) => (
      !doc.studentInfo
      || !doc.studentInfo.faydaIdPath
      || !doc.studentInfo.photoPath
      || !doc.studentInfo.previousReportCardPath
      || (doc.outstandingRequirements || []).length > 0
    )).length;

    checks.push(check('Registration queue', pendingReview ? 'Needs attention' : 'Ready', pendingReview ? `${pendingReview} application(s) awaiting review` : 'No applications awaiting review', 'Admissions'));
    checks.push(check('Application documents', missingDocs ? 'Needs attention' : 'Ready', missingDocs ? `${missingDocs} application(s) missing documents` : 'No missing documents in the review queue', 'Admissions'));
    checks.push(check('Transfer queue', transferPending ? 'Needs attention' : 'Ready', transferPending ? `${transferPending} transfer(s) pending` : 'No pending transfers', 'Transfers'));

    if (missingDocs) {
      findings.push(finding({
        severity: 'warning',
        title: 'Applications missing required documents',
        description: 'These applications cannot be approved until the checklist is complete and verified.',
        module: 'Admissions',
        evidence: `${missingDocs} of ${registrationDocs.length} application(s) in the review queue are missing at least one document or requirement.`,
        affected: missingDocs,
        nextStep: 'Open Admissions, request the missing items and verify the uploaded files.'
      }));
    }
    if (pendingReview) {
      findings.push(finding({
        severity: 'info',
        title: 'Applications awaiting review',
        description: 'The registrar review queue is not empty; this is informational, not necessarily a problem.',
        module: 'Admissions',
        evidence: `${pendingReview} application(s) in pending, under review or additional-information states.`,
        affected: pendingReview,
        nextStep: 'Review the queue when convenient.',
        requiresReview: false
      }));
    }
    if (drafts) {
      findings.push(finding({
        severity: 'info',
        title: 'Unsubmitted application drafts',
        description: 'Draft applications are not in the review queue and should not be counted as submitted.',
        module: 'Admissions',
        evidence: `${drafts} draft application(s) exist.`,
        affected: drafts,
        nextStep: 'Follow up with the applicants if the school expects them to submit.',
        requiresReview: false
      }));
    }
    if (transferPending) {
      findings.push(finding({
        severity: 'recommendation',
        title: 'Transfers awaiting action',
        description: 'Pending or released transfers need a decision to keep student records accurate.',
        module: 'Transfers',
        evidence: `${transferPending} transfer request(s) pending release or acceptance.`,
        affected: transferPending,
        nextStep: 'Open Transfers and process the queue.'
      }));
    }
  }

  // ---- Attendance and data integrity -------------------------------------
  modules.add('attendance');
  modules.add('data_quality');
  const schoolRate = pct(attendanceTotal - attendanceAbsent, attendanceTotal);
  checks.push(check('Attendance data', schoolRate == null ? 'Needs attention' : schoolRate >= 85 ? 'Ready' : 'Needs attention', schoolRate == null ? 'No attendance records in the last 90 days' : `${schoolRate}% over the last ${ATTENDANCE_WINDOW_DAYS} days`, 'Attendance'));
  if (schoolRate != null && schoolRate < 85) {
    findings.push(finding({
      severity: schoolRate < 75 ? 'warning' : 'recommendation',
      title: 'School attendance below target',
      description: 'Attendance has fallen below the 85% review threshold and may be affecting learning.',
      module: 'Attendance',
      evidence: `${schoolRate}% across ${attendanceTotal} record(s) in the last ${ATTENDANCE_WINDOW_DAYS} days.`,
      affected: attendanceAbsent,
      nextStep: 'Review the attendance analysis and follow up with the affected classes.'
    }));
  }

  const dataQualityIssues = dataQuality.totalIssues || 0;
  checks.push(check('Data integrity', dataQualityIssues ? 'Needs attention' : 'Ready', dataQualityIssues ? `${dataQualityIssues} issue(s) detected` : 'No data-quality issues detected', 'Data quality'));
  if (dataQualityIssues) {
    const duplicates = (dataQuality.issues.find((issue) => issue.id === 'duplicates') || {}).count || 0;
    findings.push(finding({
      severity: duplicates ? 'warning' : 'recommendation',
      title: 'Data-quality issues found',
      description: 'Duplicates, incomplete profiles or missing records can distort reporting and promotion decisions.',
      module: 'Data quality',
      evidence: dataQuality.issues.map((issue) => `${issue.label}: ${issue.count}`).join('; ').slice(0, 300),
      affected: dataQualityIssues,
      nextStep: 'Open the student records and correct the flagged items.'
    }));
  }

  if (flags.academics) {
    modules.add('staffing');
    checks.push(check('Teaching staff', teachers ? 'Ready' : 'Needs attention', `${teachers} teacher(s), ${staff} active staff`, 'Staff'));
    if (!teachers) {
      findings.push(finding({
        severity: 'warning',
        title: 'No active teachers',
        description: 'Teaching assignments, marks entry and class workflows cannot operate without active teacher accounts.',
        module: 'Staff',
        evidence: 'No active homeroom_teacher or subject_teacher accounts exist.',
        nextStep: 'Create or reactivate teacher accounts and assign their classes.'
      }));
    }
  }

  if (!findings.length) {
    findings.push(finding({
      severity: 'info',
      title: 'No issues detected in this scan',
      description: 'Every check in the scanned scope passed with the current data.',
      module: 'Diagnostics',
      evidence: `${checks.length} checks completed.`,
      nextStep: 'No action required.',
      requiresReview: false
    }));
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  const counts = findings.reduce((acc, item) => {
    acc[item.severity] = (acc[item.severity] || 0) + 1;
    return acc;
  }, {});
  const highest = findings[0] ? findings[0].severity : 'info';
  const tone = highest === 'critical' ? 'warning' : highest === 'warning' ? 'warning' : highest === 'recommendation' ? 'info' : 'success';

  const scopeLabel = flags.director ? 'whole school' : flags.academics ? 'academic operations' : 'registration and records';
  const summary = [
    `School health check (${scopeLabel})${year ? ` for ${year.name}` : ''}: ${checks.length} checks, ${counts.critical || 0} critical, ${counts.warning || 0} warning(s), ${counts.recommendation || 0} recommendation(s).`,
    `${activeStudents.length} active student(s) (${totalStudents} total), ${subjects.length} subject(s), ${teachers} teacher(s), ${marksWithScores} recorded mark(s).`,
    schoolRate == null ? 'Attendance: not enough records.' : `Attendance: ${schoolRate}% over ${ATTENDANCE_WINDOW_DAYS} days.`,
    findings[0] ? `Top finding: ${findings[0].title}.` : ''
  ].filter(Boolean).join('\n');

  const nextStepByRole = flags.director
    ? { label: 'Open analytics report', href: '/admin/analytics-report' }
    : flags.academics
      ? { label: 'Open academic structure', href: '/academics/structure' }
      : { label: 'Open admissions', href: '/registrar/admissions' };

  const blocks = [
    {
      type: 'stats',
      items: [
        { label: 'Academic year', value: year ? year.name : 'Not configured' },
        { label: 'Active students', value: activeStudents.length },
        { label: 'Subjects', value: subjects.length },
        { label: 'Teachers', value: teachers },
        { label: 'Recorded marks', value: marksWithScores },
        { label: 'Attendance (90d)', value: schoolRate == null ? '—' : `${schoolRate}%` },
        { label: 'Critical', value: counts.critical || 0 },
        { label: 'Warnings', value: counts.warning || 0 }
      ]
    },
    {
      type: 'table',
      title: 'Readiness checks',
      columns: ['Check', 'Status', 'Evidence'],
      rows: checks.map((item) => [item.label, item.status, item.evidence])
    },
    {
      type: 'table',
      title: 'Findings',
      columns: ['Severity', 'Finding', 'Module', 'Evidence', 'Recommended next step'],
      rows: findings.slice(0, 15).map((item) => [
        item.severity,
        item.title,
        item.module,
        item.evidence || item.description,
        item.nextStep || 'Review'
      ])
    },
    {
      type: 'insight',
      tone,
      title: highest === 'critical' ? 'Critical issues need attention' : highest === 'warning' ? 'Some areas need attention' : 'School data is broadly healthy',
      lines: findings.slice(0, 4).map((item) => `${item.severity}: ${item.title} — ${item.evidence || item.description}`)
    },
    {
      type: 'action',
      title: 'Where to act',
      body: 'Diagnostics never change records automatically. Open the workspace and confirm any fix there.',
      actions: [{ kind: 'link', label: nextStepByRole.label, href: nextStepByRole.href }]
    }
  ];

  return {
    summary,
    blocks,
    findings,
    checks,
    affected: activeStudents.length,
    scope: { role, modules: [...modules], label: scopeLabel },
    counts: {
      critical: counts.critical || 0,
      warnings: counts.warning || 0,
      recommendations: counts.recommendation || 0,
      info: counts.info || 0
    }
  };
}

module.exports = { buildSchoolHealthReport, allowedRoles, ATTENDANCE_WINDOW_DAYS };
