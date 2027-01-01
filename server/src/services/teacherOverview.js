const mongoose = require('mongoose');
const {
  Admin, Student, Subject, TeacherAssignment, Mark, Exam,
  Assignment, AssignmentSubmission, AbsenceRequest, TimetableEntry
} = require('../models');
const { getCurrentAcademicYear } = require('./academicYear');

// The teacher dashboard is deliberately built from the teacher's own teaching
// scope instead of the school-wide counters on /admin/dashboard. A teacher
// should see their classes, their marks, their queue and their exams -- not the
// whole school's top scorers or enrolment totals.

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const REQUEST_TYPE_LABELS = {
  leave_permission: 'Leave permission',
  absence_explanation: 'Absence explanation',
  staff_leave: 'Staff leave',
  leave: 'Leave',
  reason: 'Reason',
  sick_card: 'Sick card'
};

function idString(value) {
  return value ? String(value) : '';
}

function sectionOf(value) {
  return String(value || '').trim();
}

function classKey(grade, section) {
  return `${Number(grade)}|${sectionOf(section)}`;
}

function classLabel(grade, section) {
  return `Grade ${grade}${sectionOf(section) ? ` ${sectionOf(section)}` : ''}`;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function requestTypeOf(request) {
  if (request.requestType) return request.requestType;
  if (!request.studentId) return 'staff_leave';
  return request.type === 'leave' ? 'leave_permission' : 'absence_explanation';
}

function requestTypeLabel(type) {
  return REQUEST_TYPE_LABELS[type] || String(type || '').replace(/_/g, ' ');
}

async function loadTeacherOverview(session) {
  const schoolId = session.school_id;
  const adminId = idString(session.admin_id);
  const role = session.liveRole || session.role;
  const objectSchoolId = new mongoose.Types.ObjectId(String(schoolId));

  const [admin, assignments, currentYear] = await Promise.all([
    Admin.findOne({ _id: session.admin_id, schoolId }).select('fullName role homeroomGrade homeroomSection').lean(),
    TeacherAssignment.find({ schoolId, adminId: session.admin_id }).lean(),
    getCurrentAcademicYear(schoolId)
  ]);

  const academicYear = currentYear ? currentYear.name : '';
  const subjectAssignments = assignments.filter((row) => row.assignmentType === 'subject');
  const homeroomAssignments = assignments.filter((row) => row.assignmentType === 'homeroom');
  // Older accounts carry their homeroom on the staff row before a
  // TeacherAssignment record exists. Without this fallback those teachers get an
  // empty class card and an empty leave queue even though the school considers
  // them a homeroom teacher.
  if (!homeroomAssignments.length && admin && admin.homeroomGrade !== null && admin.homeroomGrade !== undefined) {
    homeroomAssignments.push({ gradeLevel: admin.homeroomGrade, section: admin.homeroomSection || '' });
  }
  const assignmentSubjectIds = [...new Set(
    subjectAssignments.map((row) => idString(row.subjectId)).filter(Boolean)
  )].map((id) => new mongoose.Types.ObjectId(id));

  const yearClause = currentYear
    ? { $or: [{ academicYearId: currentYear._id }, { academicYearId: null }] }
    : { academicYearId: null };

  // The timetable is what tells us which classes a subject teacher actually
  // stands in front of. TeacherAssignment only stores the subject, so matching
  // on the staff row alone would leave every subject teacher with zero classes.
  const teacherName = (admin && admin.fullName) || '';
  const timetableOr = [{ teacherId: session.admin_id }];
  if (teacherName) timetableOr.push({ teacherName: new RegExp(`^${escapeRegex(teacherName)}$`, 'i') });
  if (assignmentSubjectIds.length) {
    timetableOr.push({
      subjectId: { $in: assignmentSubjectIds },
      $or: [{ teacherId: null }, { teacherId: { $exists: false } }]
    });
  }
  const timetableEntries = await TimetableEntry.find({
    schoolId,
    $and: [yearClause, { $or: timetableOr }]
  }).sort({ day: 1, period: 1 }).lean();

  const classMap = new Map();
  const addClass = (grade, section, isHomeroom) => {
    if (grade === null || grade === undefined || grade === '') return;
    const key = classKey(grade, section);
    const existing = classMap.get(key);
    if (existing) {
      if (isHomeroom) existing.isHomeroom = true;
      return;
    }
    classMap.set(key, {
      key,
      grade: Number(grade),
      section: sectionOf(section),
      label: classLabel(grade, section),
      isHomeroom: !!isHomeroom
    });
  };
  homeroomAssignments.forEach((row) => addClass(row.gradeLevel, row.section, true));
  assignments.forEach((row) => {
    if (row.assignmentType === 'subject' && row.gradeLevel !== null && row.gradeLevel !== undefined) {
      addClass(row.gradeLevel, row.section, false);
    }
  });
  timetableEntries.forEach((entry) => addClass(entry.gradeLevel, entry.section, false));

  const timetableSubjectIds = timetableEntries.map((entry) => idString(entry.subjectId)).filter(Boolean);
  const subjectIds = [...new Set([...assignmentSubjectIds.map(idString), ...timetableSubjectIds])];
  const subjectObjectIds = subjectIds.map((id) => new mongoose.Types.ObjectId(id));

  const subjectDocs = subjectObjectIds.length
    ? await Subject.find({ _id: { $in: subjectObjectIds }, schoolId }).select('name gradeLevel stream').lean()
    : [];

  // No timetable and no class-level assignment? Fall back to the grades the
  // teacher's subjects belong to, so a newly assigned teacher still gets a
  // meaningful roster instead of an empty dashboard.
  if (!classMap.size && subjectDocs.some((subject) => subject.gradeLevel != null)) {
    const grades = [...new Set(subjectDocs.map((subject) => subject.gradeLevel).filter((grade) => grade != null))];
    const fallbackStudents = await Student.find({ schoolId, grade: { $in: grades } })
      .select('studentId firstName lastName grade section stream').lean();
    fallbackStudents.forEach((student) => addClass(student.grade, student.section, false));
  }

  const classRows = [...classMap.values()].sort((a, b) => a.grade - b.grade || a.section.localeCompare(b.section));

  const studentFilter = { schoolId };
  if (classRows.length) {
    studentFilter.$or = classRows.map((row) => ({
      grade: row.grade,
      section: row.section ? row.section : { $in: ['', null] }
    }));
  } else {
    studentFilter.studentId = { $in: [] };
  }

  const students = await Student.find(studentFilter)
    .select('studentId firstName lastName grade section stream').lean();
  const studentByStudentId = new Map(students.map((student) => [student.studentId, student]));
  const studentIds = students.map((student) => student.studentId);

  const countByClass = new Map();
  students.forEach((student) => {
    const key = classKey(student.grade, student.section);
    countByClass.set(key, (countByClass.get(key) || 0) + 1);
  });
  const classes = classRows.map((row) => ({
    ...row,
    studentCount: countByClass.get(row.key) || 0
  }));

  const subjectNameMap = new Map(subjectDocs.map((subject) => [idString(subject._id), subject.name]));

  const examScope = { schoolId };
  const examOr = [{ createdBy: session.admin_id }];
  if (subjectObjectIds.length) examOr.push({ subjectId: { $in: subjectObjectIds } });
  examScope.$or = examOr;

  const now = new Date();
  const [examTotal, liveExams, upcomingExamDocs] = await Promise.all([
    Exam.countDocuments(examScope),
    Exam.countDocuments({ ...examScope, status: 'active' }),
    Exam.find({ ...examScope, scheduledStart: { $gt: now } })
      .sort({ scheduledStart: 1 }).limit(5).lean()
  ]);

  const extraSubjectIds = upcomingExamDocs
    .map((exam) => idString(exam.subjectId))
    .filter((id) => id && !subjectNameMap.has(id));
  if (extraSubjectIds.length) {
    const extraSubjects = await Subject.find({
      _id: { $in: extraSubjectIds.map((id) => new mongoose.Types.ObjectId(id)) }, schoolId
    }).select('name').lean();
    extraSubjects.forEach((subject) => subjectNameMap.set(idString(subject._id), subject.name));
  }

  const markMatch = {
    schoolId: objectSchoolId,
    subjectId: { $in: subjectObjectIds },
    studentId: { $in: studentIds }
  };
  if (academicYear) markMatch.academicYear = academicYear;

  let markCount = 0;
  let subjectAverages = [];
  let classAverages = [];
  let topStudents = [];
  if (subjectObjectIds.length && studentIds.length) {
    const [performance] = await Mark.aggregate([
      { $match: markMatch },
      {
        $facet: {
          subjectAverages: [
            { $group: { _id: '$subjectId', average: { $avg: '$score' }, marks: { $sum: 1 } } },
            { $match: { average: { $ne: null } } },
            { $sort: { average: -1 } }
          ],
          perStudent: [
            { $group: { _id: '$studentId', average: { $avg: '$score' }, marks: { $sum: 1 } } },
            { $match: { average: { $ne: null } } }
          ]
        }
      }
    ]);

    const subjectRows = (performance && performance.subjectAverages) || [];
    subjectAverages = subjectRows.slice(0, 8).map((row) => ({
      name: subjectNameMap.get(idString(row._id)) || 'Subject',
      average: Math.round(row.average * 10) / 10,
      marks: row.marks
    }));

    const perStudent = (performance && performance.perStudent) || [];
    markCount = perStudent.reduce((sum, row) => sum + Number(row.marks || 0), 0);

    const classStats = new Map();
    perStudent.forEach((row) => {
      const student = studentByStudentId.get(row._id);
      if (!student) return;
      const key = classKey(student.grade, student.section);
      const stat = classStats.get(key) || { key, weighted: 0, marks: 0 };
      stat.weighted += row.average * row.marks;
      stat.marks += row.marks;
      classStats.set(key, stat);
    });
    classAverages = [...classStats.values()]
      .filter((stat) => stat.marks > 0)
      .map((stat) => {
        const row = classes.find((item) => item.key === stat.key);
        return {
          label: row ? row.label : stat.key.replace('|', ' '),
          average: Math.round((stat.weighted / stat.marks) * 10) / 10,
          marks: stat.marks
        };
      })
      .sort((a, b) => b.average - a.average)
      .slice(0, 6);

    topStudents = perStudent
      .slice()
      .sort((a, b) => b.average - a.average)
      .slice(0, 5)
      .map((row) => {
        const student = studentByStudentId.get(row._id);
        return {
          studentId: row._id,
          name: student ? `${student.firstName || ''} ${student.lastName || ''}`.trim() : row._id,
          classLabel: student ? classLabel(student.grade, student.section) : '',
          average: Math.round(row.average * 10) / 10
        };
      });
  }

  const homeroom = homeroomAssignments.length
    ? {
      grade: homeroomAssignments[0].gradeLevel,
      section: sectionOf(homeroomAssignments[0].section),
      label: classLabel(homeroomAssignments[0].gradeLevel, homeroomAssignments[0].section)
    }
    : null;

  const approvalFilter = {
    schoolId,
    status: 'pending_approval',
    approverRoles: role,
    staffRequesterId: { $ne: adminId }
  };
  const pendingRows = await AbsenceRequest.find(approvalFilter)
    .sort({ createdAt: -1 }).limit(200).lean();

  const pendingStudentIds = [...new Set(pendingRows.map((row) => row.studentId).filter(Boolean))];
  const pendingStudents = pendingStudentIds.length
    ? await Student.find({ schoolId, studentId: { $in: pendingStudentIds } })
      .select('studentId firstName lastName grade section').lean()
    : [];
  const pendingStudentMap = new Map(pendingStudents.map((student) => [student.studentId, student]));

  const homeroomScope = homeroom
    ? { grade: String(homeroom.grade), section: homeroom.section }
    : null;

  const pendingAbsence = pendingRows
    .filter((row) => {
      if (!row.studentId) return false;
      const student = pendingStudentMap.get(row.studentId);
      if (!student) return false;
      if (!homeroomScope) return false;
      if (String(student.grade) !== homeroomScope.grade) return false;
      if (homeroomScope.section && student.section && String(student.section) !== homeroomScope.section) return false;
      return true;
    })
    .map((row) => {
      const student = pendingStudentMap.get(row.studentId);
      const type = requestTypeOf(row);
      return {
        id: idString(row._id),
        studentId: row.studentId,
        studentName: student ? `${student.firstName || ''} ${student.lastName || ''}`.trim() : row.studentId,
        grade: student ? student.grade : null,
        section: student ? sectionOf(student.section) : '',
        requestType: type,
        requestTypeLabel: requestTypeLabel(type),
        fromDate: row.fromDate || '',
        toDate: row.toDate || '',
        reason: row.reason || '',
        reasonCategory: row.reasonCategory || '',
        createdAt: row.createdAt || null,
        fileUrl: row.filePath ? `/api/absence/${row._id}/file` : ''
      };
    });

  const myLeaveRows = await AbsenceRequest.find({ schoolId, staffRequesterId: adminId })
    .sort({ createdAt: -1 }).limit(5).lean();
  const myOpenLeave = await AbsenceRequest.countDocuments({
    schoolId,
    staffRequesterId: adminId,
    status: { $in: ['pending', 'pending_approval'] }
  });
  const myLeave = myLeaveRows.map((row) => {
    const type = requestTypeOf(row);
    return {
      id: idString(row._id),
      requestType: type,
      requestTypeLabel: requestTypeLabel(type),
      fromDate: row.fromDate || '',
      toDate: row.toDate || '',
      reason: row.reason || '',
      status: row.status,
      createdAt: row.createdAt || null
    };
  });

  const ownAssignments = await Assignment.find({ schoolId, assignedById: adminId })
    .sort({ createdAt: -1 }).limit(100).lean();
  const assignmentIds = ownAssignments.map((assignment) => assignment._id);
  const submissionStats = assignmentIds.length
    ? await AssignmentSubmission.aggregate([
      { $match: { schoolId: objectSchoolId, assignmentId: { $in: assignmentIds } } },
      {
        $group: {
          _id: '$assignmentId',
          total: { $sum: 1 },
          graded: { $sum: { $cond: [{ $eq: ['$status', 'graded'] }, 1, 0] } }
        }
      }
    ])
    : [];
  const submissionByAssignment = new Map(
    submissionStats.map((row) => [idString(row._id), { total: row.total, graded: row.graded }])
  );

  const gradingQueue = [];
  let gradingTotal = 0;
  let assignmentDrafts = 0;
  ownAssignments.forEach((assignment) => {
    if (assignment.status === 'draft') assignmentDrafts += 1;
    const stats = submissionByAssignment.get(idString(assignment._id)) || { total: 0, graded: 0 };
    const pending = Math.max(0, stats.total - stats.graded);
    if (!pending) return;
    gradingTotal += pending;
    gradingQueue.push({
      id: idString(assignment._id),
      title: assignment.title,
      subjectName: assignment.subjectName || '',
      gradeLevel: assignment.gradeLevel ?? null,
      section: sectionOf(assignment.section),
      dueDate: assignment.dueDate || null,
      maxScore: Number(assignment.maxScore || 100),
      submitted: stats.total,
      graded: stats.graded,
      pending
    });
  });
  gradingQueue.sort((a, b) => {
    const dueA = a.dueDate ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
    const dueB = b.dueDate ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
    return dueA - dueB || a.title.localeCompare(b.title);
  });

  const upcomingExams = upcomingExamDocs.map((exam) => ({
    id: idString(exam._id),
    title: exam.title,
    gradeLevel: exam.gradeLevel,
    subjectName: subjectNameMap.get(idString(exam.subjectId)) || '',
    scheduledStart: exam.scheduledStart || null,
    scheduledEnd: exam.scheduledEnd || null,
    status: exam.status
  }));

  return {
    profile: {
      name: (admin && admin.fullName) || '',
      role,
      homeroom
    },
    academicYear,
    stats: {
      students: students.length,
      subjects: subjectDocs.length,
      classes: classes.length,
      marks: markCount,
      exams: examTotal,
      liveExams,
      upcomingExams: upcomingExams.length,
      pendingApprovals: pendingAbsence.length,
      myOpenLeave,
      grading: gradingTotal,
      draftAssignments: assignmentDrafts
    },
    classes,
    subjects: subjectDocs.map((subject) => ({
      id: idString(subject._id),
      name: subject.name,
      gradeLevel: subject.gradeLevel ?? null,
      stream: subject.stream || ''
    })),
    today: {
      dayName: DAY_NAMES[(new Date().getDay() + 6) % 7],
      entries: timetableEntries
        .filter((entry) => Number(entry.day) === (new Date().getDay() === 0 ? 7 : new Date().getDay()))
        .map((entry) => ({
          id: idString(entry._id),
          day: entry.day,
          period: entry.period,
          startTime: entry.startTime || '',
          endTime: entry.endTime || '',
          subjectName: entry.subjectName || '',
          classLabel: classLabel(entry.gradeLevel, entry.section),
          room: entry.room || ''
        }))
    },
    pendingAbsence: pendingAbsence.slice(0, 5),
    myLeave,
    gradingQueue: gradingQueue.slice(0, 5),
    upcomingExams,
    performance: {
      markCount,
      subjectAverages,
      classAverages,
      topStudents
    }
  };
}

module.exports = { loadTeacherOverview };
