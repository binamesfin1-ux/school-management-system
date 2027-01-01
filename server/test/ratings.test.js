const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');
const {
  Rating, RatingCriteria, RatingRestriction, Subject, Exam, TeacherAssignment,
  Admin, Student, School
} = require('../src/models');

// End-to-end coverage for the Student Feedback & Ratings Center. Every test uses
// the real HTTP routes and the real signed-in session, so eligibility, privacy
// and duplicate rules are verified where the browser actually meets them.

let ctx;
let director;
let teacher;
let student;
let socialScienceStudent;
let grade9Student;
let subjects;
let exams;
let subjectTeacher;
let otherSchool;
let otherTeacher;
let otherSubject;
let otherExam;
const schoolId = () => ctx.seeded.schoolId;

function loginAs(username, password) {
  return request('POST', '/api/auth/login', {
    body: { schoolId: schoolId(), username, password }
  });
}

async function makeStudent({ studentId, grade, section = 'A', stream = '' }) {
  await Student.create({
    schoolId: ctx.seeded.schoolId,
    studentId,
    firstName: 'Extra',
    lastName: 'Student',
    grade,
    section,
    stream,
    passwordHash: await bcrypt.hash('student123', 10),
    mustChangePassword: false
  });
  const res = await loginAs(studentId, 'student123');
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res;
}

async function getTargets(kind, cookie = student.cookie) {
  const res = await request('GET', `/api/ratings/${kind}-targets`, { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}

function postRating(body, cookie = student.cookie) {
  return request('POST', '/api/ratings', { cookie, body });
}

function ratingBody(overrides = {}) {
  return {
    targetType: 'teacher',
    targetId: ctx.seeded.teacherId,
    criteria: [{ name: 'Clarity', score: 5 }],
    review: 'Clear explanations.',
    ...overrides
  };
}

before(async () => {
  ctx = await startServer();
  director = await login('director', { schoolId: schoolId() });
  teacher = await login('teacher', { schoolId: schoolId() });
  student = await login('student', { schoolId: schoolId() });
  socialScienceStudent = await makeStudent({ studentId: 'STU2002', grade: 11, stream: 'Social Science' });
  grade9Student = await makeStudent({ studentId: 'STU9009', grade: 9 });

  subjectTeacher = await Admin.create({
    schoolId: schoolId(),
    username: 'subjectteacher',
    fullName: 'Subject Teacher',
    passwordHash: await bcrypt.hash('teacher123', 10),
    role: 'subject_teacher'
  });

  subjects = {
    math11: await Subject.create({ schoolId: schoolId(), name: 'Mathematics', gradeLevel: 11, stream: null, isEes: true }),
    physics11: await Subject.create({ schoolId: schoolId(), name: 'Physics', gradeLevel: 11, stream: 'Natural Science' }),
    biology11: await Subject.create({ schoolId: schoolId(), name: 'Biology', gradeLevel: 11, stream: 'Social Science' }),
    english10: await Subject.create({ schoolId: schoolId(), name: 'English', gradeLevel: 10, stream: null }),
    chemistry12: await Subject.create({ schoolId: schoolId(), name: 'Chemistry', gradeLevel: 12, stream: 'Natural Science' })
  };

  await TeacherAssignment.create({
    schoolId: schoolId(),
    adminId: ctx.seeded.teacherId,
    assignmentType: 'subject',
    subjectId: subjects.math11._id,
    gradeLevel: 11,
    section: 'A'
  });

  exams = {
    math11: await Exam.create({
      schoolId: schoolId(), title: 'Grade 11 Mathematics Midterm', gradeLevel: 11,
      status: 'closed', createdBy: ctx.seeded.directorId, subjectId: subjects.math11._id,
      semester: 1, academicYear: '2026'
    }),
    english10: await Exam.create({
      schoolId: schoolId(), title: 'Grade 10 English Final', gradeLevel: 10,
      status: 'closed', createdBy: ctx.seeded.directorId, subjectId: subjects.english10._id,
      semester: 2, academicYear: '2026'
    }),
    physics11: await Exam.create({
      schoolId: schoolId(), title: 'Grade 11 Physics Quiz', gradeLevel: 11,
      status: 'pending', createdBy: ctx.seeded.teacherId, subjectId: subjects.physics11._id,
      semester: 1, academicYear: '2026'
    })
  };

  await RatingCriteria.create([
    { schoolId: schoolId(), targetType: 'teacher', name: 'Clarity', active: true, order: 1 },
    { schoolId: schoolId(), targetType: 'teacher', name: 'Support', active: true, order: 2 },
    { schoolId: schoolId(), targetType: 'teacher', name: 'Archived', active: false, order: 3 },
    { schoolId: schoolId(), targetType: 'subject', name: 'Content', active: true, order: 1 },
    { schoolId: schoolId(), targetType: 'exam', name: 'Organization', active: true, order: 1 },
    { schoolId: schoolId(), targetType: 'service', name: 'Cleanliness', active: true, order: 1 }
  ]);

  otherSchool = await School.create({ name: 'Another School' });
  otherTeacher = await Admin.create({
    schoolId: otherSchool._id, username: 'outsider', fullName: 'Outside Teacher',
    passwordHash: await bcrypt.hash('teacher123', 10), role: 'subject_teacher'
  });
  otherSubject = await Subject.create({ schoolId: otherSchool._id, name: 'Outside Subject', gradeLevel: 11 });
  otherExam = await Exam.create({
    schoolId: otherSchool._id, title: 'Outside Exam', gradeLevel: 11, status: 'closed',
    createdBy: otherTeacher._id, subjectId: otherSubject._id
  });
});

beforeEach(async () => {
  await Rating.deleteMany({ schoolId: schoolId() });
  await RatingRestriction.deleteMany({ schoolId: schoolId() });
});

after(async () => { await closeServer(); });

test('teacher targets include assigned teaching staff and never expose averages', async () => {
  const data = await getTargets('teacher');
  const own = data.teachers.find((entry) => entry.targetId === ctx.seeded.teacherId);
  assert.ok(own, 'assigned teacher should be listed');
  assert.deepEqual(own.subjects, ['Mathematics']);
  assert.equal(own.overall, undefined, 'teacher aggregate must not be returned to students');
  assert.equal(own.ratingCount, undefined);
  assert.deepEqual(own.myCriteria, []);
  assert.equal(own.blocked, false);
  assert.ok(!data.teachers.some((entry) => entry.targetId === ctx.seeded.cafeteriaId),
    'non-teaching staff must not be a student rating target');
  assert.ok(data.teachers.some((entry) => entry.targetId === String(subjectTeacher._id)),
    'subject teachers are teaching staff and must be listed');
  assert.ok(!data.teachers.some((entry) => entry.targetId === ctx.seeded.directorId),
    'an unassigned director must not appear as a classroom teacher target');
});

test('students cannot rate a non-teaching staff account by guessing its id', async () => {
  const res = await postRating(ratingBody({ targetId: ctx.seeded.cafeteriaId }));
  assert.equal(res.status, 400);
  assert.match(res.data.error, /Teacher not found/i);

  const director = await postRating(ratingBody({ targetId: ctx.seeded.directorId }));
  assert.equal(director.status, 400, 'an unassigned director is not a teacher target');
});

test('subject targets are grade and stream scoped with no school-wide fallback', async () => {
  const natural = await getTargets('subject');
  assert.deepEqual(natural.subjects.map((s) => s.name).sort(), ['Biology', 'Mathematics', 'Physics']);
  assert.ok(!natural.subjects.some((s) => s.targetId === String(subjects.english10._id)));
  assert.ok(!natural.subjects.some((s) => s.targetId === String(subjects.chemistry12._id)));

  const social = await getTargets('subject', socialScienceStudent.cookie);
  assert.deepEqual(social.subjects.map((s) => s.name).sort(), ['Biology', 'Mathematics']);
  assert.ok(!social.subjects.some((s) => s.name === 'Physics'),
    'a Social Science student must not receive a Natural Science subject');

  const grade9 = await getTargets('subject', grade9Student.cookie);
  assert.deepEqual(grade9.subjects, [], 'a grade with no subjects must receive no subjects, not the whole school');
});

test('subject submission enforces the same grade and stream scope as the list', async () => {
  const wrongStream = await postRating(ratingBody({
    targetType: 'subject',
    targetId: String(subjects.physics11._id),
    criteria: [{ name: 'Content', score: 4 }]
  }), socialScienceStudent.cookie);
  assert.equal(wrongStream.status, 400);
  assert.match(wrongStream.data.error, /available to your class/i);

  const wrongGrade = await postRating(ratingBody({
    targetType: 'subject',
    targetId: String(subjects.math11._id),
    criteria: [{ name: 'Content', score: 4 }]
  }), grade9Student.cookie);
  assert.equal(wrongGrade.status, 400);

  const valid = await postRating(ratingBody({
    targetType: 'subject',
    targetId: String(subjects.math11._id),
    criteria: [{ name: 'Content', score: 4 }]
  }));
  assert.equal(valid.status, 200, JSON.stringify(valid.data));
});

test('exam targets are grade scoped and contain no marks or answer keys', async () => {
  const data = await getTargets('exam');
  assert.deepEqual(data.exams.map((exam) => exam.name).sort(), ['Grade 11 Mathematics Midterm', 'Grade 11 Physics Quiz']);
  for (const exam of data.exams) {
    assert.equal(exam.maxMarks, undefined);
    assert.equal(exam.questions, undefined);
    assert.equal(exam.answerKey, undefined);
    assert.equal(exam.createdBy, undefined);
  }

  const empty = await getTargets('exam', grade9Student.cookie);
  assert.deepEqual(empty.exams, [], 'no grade-9 exams means no exams, never the whole school');

  const wrongGrade = await postRating(ratingBody({
    targetType: 'exam',
    targetId: String(exams.english10._id),
    criteria: [{ name: 'Organization', score: 3 }]
  }));
  assert.equal(wrongGrade.status, 400);
  assert.match(wrongGrade.data.error, /own grade/i);
});

test('school services come from the configured service list, not invented client data', async () => {
  const data = await getTargets('service');
  assert.deepEqual(data.services.map((service) => service.serviceId), [
    'library', 'cafeteria', 'transport', 'internet', 'guidance', 'clinic'
  ]);
  assert.deepEqual(data.services[0].criteria, ['Cleanliness']);
  assert.equal(data.services[0].blocked, false);
});

test('a submitted rating is personal, editable, and never duplicated', async () => {
  const first = await postRating(ratingBody());
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.ok, true);
  assert.deepEqual(first.data.myCriteria, [{ name: 'Clarity', score: 5 }]);
  assert.equal(first.data.review, 'Clear explanations.');
  assert.equal(first.data.summary.restricted, true, 'teacher aggregate stays private');

  const second = await postRating(ratingBody({
    criteria: [{ name: 'Clarity', score: 4 }, { name: 'Support', score: 5 }],
    review: 'Updated feedback.'
  }));
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(await Rating.countDocuments({
    schoolId: schoolId(), targetType: 'teacher', targetId: ctx.seeded.teacherId, voterId: 'STU1001'
  }), 1);

  const data = await getTargets('teacher');
  const own = data.teachers.find((entry) => entry.targetId === ctx.seeded.teacherId);
  assert.deepEqual(own.myCriteria, [{ name: 'Clarity', score: 4 }, { name: 'Support', score: 5 }]);
  assert.equal(own.review, 'Updated feedback.');
  assert.ok(own.submittedAt);
});

test('concurrent clicks cannot create duplicate ratings or return a server error', async () => {
  const bodies = Array.from({ length: 6 }, (_, index) => ratingBody({
    criteria: [{ name: 'Clarity', score: (index % 5) + 1 }],
    review: `Attempt ${index}`
  }));
  const results = await Promise.all(bodies.map((body) => postRating(body)));
  for (const res of results) assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(await Rating.countDocuments({
    schoolId: schoolId(), targetType: 'teacher', targetId: ctx.seeded.teacherId, voterId: 'STU1001'
  }), 1);
});

test('invalid scores, unknown criteria, malformed input and oversized reviews are rejected', async () => {
  const noCriteria = await postRating(ratingBody({ criteria: [] }));
  assert.equal(noCriteria.status, 400);

  const zero = await postRating(ratingBody({ criteria: [{ name: 'Clarity', score: 0 }] }));
  assert.equal(zero.status, 400);

  const tooHigh = await postRating(ratingBody({ criteria: [{ name: 'Clarity', score: 6 }] }));
  assert.equal(tooHigh.status, 400);

  const fractional = await postRating(ratingBody({ criteria: [{ name: 'Clarity', score: 4.5 }] }));
  assert.equal(fractional.status, 400, 'scores must be whole stars, not silently rounded');

  const unknown = await postRating(ratingBody({ criteria: [{ name: 'Not a real criterion', score: 5 }] }));
  assert.equal(unknown.status, 400);

  const inactive = await postRating(ratingBody({ criteria: [{ name: 'Archived', score: 5 }] }));
  assert.equal(inactive.status, 400);

  const malformed = await postRating(ratingBody({ criteria: [null, { name: 'Clarity', score: 4 }] }));
  assert.equal(malformed.status, 200, 'a null entry is ignored while a valid criterion is accepted');

  const oversized = await postRating(ratingBody({ review: 'x'.repeat(1001) }));
  assert.equal(oversized.status, 400);
  assert.match(oversized.data.error, /too long/i);

  const objectReview = await postRating(ratingBody({ review: { text: 'not text' } }));
  assert.equal(objectReview.status, 400);
});

test('duplicate criterion entries are collapsed before storage', async () => {
  const res = await postRating(ratingBody({
    criteria: [
      { name: 'Clarity', score: 5 },
      { name: 'Clarity', score: 3 },
      { name: 'Support', score: 4 }
    ]
  }));
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.deepEqual(res.data.myCriteria, [{ name: 'Clarity', score: 5 }, { name: 'Support', score: 4 }]);
  const stored = await Rating.findOne({
    schoolId: schoolId(), targetType: 'teacher', targetId: ctx.seeded.teacherId, voterId: 'STU1001'
  }).lean();
  assert.equal(stored.criteria.length, 2);
  assert.equal(stored.criteria[0].score, 5);
});

test('a class restriction blocks both listing actions and submission', async () => {
  await RatingRestriction.create({
    schoolId: schoolId(), targetType: 'teacher', excludedGrades: [11]
  });
  const data = await getTargets('teacher');
  assert.equal(data.teachers[0].blocked, true);
  const res = await postRating(ratingBody());
  assert.equal(res.status, 403);
  assert.match(res.data.error, /not allowed/i);

  const services = await getTargets('service');
  assert.equal(services.services[0].blocked, false, 'a teacher restriction must not block services');
});

test('the client cannot choose another student, school or role', async () => {
  const res = await postRating(ratingBody({
    voterId: 'STU2002',
    studentId: 'STU2002',
    schoolId: String(otherSchool._id),
    role: 'admin'
  }));
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const stored = await Rating.findOne({
    schoolId: schoolId(), targetType: 'teacher', targetId: ctx.seeded.teacherId
  }).lean();
  assert.equal(stored.voterId, 'STU1001');
  assert.equal(String(stored.schoolId), schoolId());

  assert.equal(await Rating.countDocuments({ schoolId: String(otherSchool._id) }), 0);
});

test('targets from another school are rejected', async () => {
  const teacherRes = await postRating(ratingBody({ targetId: String(otherTeacher._id) }));
  assert.equal(teacherRes.status, 400);

  const subjectRes = await postRating(ratingBody({
    targetType: 'subject',
    targetId: String(otherSubject._id),
    criteria: [{ name: 'Content', score: 4 }]
  }));
  assert.equal(subjectRes.status, 400);

  const examRes = await postRating(ratingBody({
    targetType: 'exam',
    targetId: String(otherExam._id),
    criteria: [{ name: 'Organization', score: 4 }]
  }));
  assert.equal(examRes.status, 400);
});

test('student history contains only the signed-in student and no voter identity', async () => {
  await Rating.create({
    schoolId: schoolId(), targetType: 'teacher', targetId: ctx.seeded.teacherId,
    voterType: 'student', voterId: 'STU2002',
    criteria: [{ name: 'Clarity', score: 5 }], review: 'Other student review.'
  });
  const own = await postRating(ratingBody({ targetType: 'service', targetId: 'library', criteria: [{ name: 'Cleanliness', score: 4 }], review: 'Quiet and clean.' }));
  assert.equal(own.status, 200, JSON.stringify(own.data));

  const historyRes = await request('GET', '/api/ratings/my-history', { cookie: student.cookie });
  assert.equal(historyRes.status, 200, JSON.stringify(historyRes.data));
  assert.equal(historyRes.data.ratings.length, 1);
  const entry = historyRes.data.ratings[0];
  assert.equal(entry.name, 'Library');
  assert.equal(entry.targetType, 'service');
  assert.equal(entry.voterId, undefined);
  assert.equal(entry.review, 'Quiet and clean.');
  assert.equal(entry.editable, true);
  assert.ok(entry.submittedAt);

  const otherHistory = await request('GET', '/api/ratings/my-history', { cookie: grade9Student.cookie });
  assert.equal(otherHistory.status, 200);
  assert.equal(otherHistory.data.ratings.length, 0);
});

test('history reports a restriction as closed and no longer editable', async () => {
  await postRating(ratingBody({ targetType: 'service', targetId: 'library', criteria: [{ name: 'Cleanliness', score: 5 }] }));
  await RatingRestriction.create({ schoolId: schoolId(), targetType: 'service', excludedGrades: [11] });
  const res = await request('GET', '/api/ratings/my-history', { cookie: student.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.data.ratings.length, 1);
  assert.equal(res.data.ratings[0].closed, true);
  assert.equal(res.data.ratings[0].editable, false);
});

test('student aggregate summary respects the teacher privacy rule and stays school scoped', async () => {
  await postRating(ratingBody());
  const teacherSummary = await request('GET', `/api/ratings/summary?targetType=teacher&targetId=${ctx.seeded.teacherId}`, { cookie: student.cookie });
  assert.equal(teacherSummary.status, 200, JSON.stringify(teacherSummary.data));
  assert.equal(teacherSummary.data.restricted, true);
  assert.equal(teacherSummary.data.count, undefined);
  assert.equal(teacherSummary.data.reviews, undefined);
  assert.deepEqual(teacherSummary.data.myCriteria, [{ name: 'Clarity', score: 5 }]);
  assert.equal(teacherSummary.data.voterId, undefined);

  await postRating(ratingBody({ targetType: 'service', targetId: 'library', criteria: [{ name: 'Cleanliness', score: 4 }] }));
  const serviceSummary = await request('GET', '/api/ratings/summary?targetType=service&targetId=library', { cookie: student.cookie });
  assert.equal(serviceSummary.status, 200);
  assert.equal(serviceSummary.data.ratingCount, 1);
  assert.equal(serviceSummary.data.restricted, undefined);
  assert.equal(serviceSummary.data.reviews, undefined);
});

test('staff summaries never expose a voter id or student identity with anonymous reviews', async () => {
  await postRating(ratingBody({ review: 'Anonymous but useful comment.' }));
  const adminRes = await request('GET', '/api/ratings/admin-summary', { cookie: director.cookie });
  assert.equal(adminRes.status, 200, JSON.stringify(adminRes.data));
  const teacherRow = adminRes.data.teachers.find((row) => row.targetId === ctx.seeded.teacherId);
  assert.ok(teacherRow);
  assert.equal(teacherRow.reviews.length, 1);
  assert.equal(teacherRow.reviews[0].review, 'Anonymous but useful comment.');
  assert.equal(teacherRow.reviews[0].voterId, undefined);
  assert.equal(teacherRow.reviews[0].studentId, undefined);
  assert.equal(teacherRow.reviews[0].email, undefined);

  const teacherRes = await request('GET', '/api/ratings/my-summary', { cookie: teacher.cookie });
  assert.equal(teacherRes.status, 200, JSON.stringify(teacherRes.data));
  assert.equal(teacherRes.data.teacherRating.reviews.length, 1);
  assert.equal(teacherRes.data.teacherRating.reviews[0].voterId, undefined);
  assert.equal(teacherRes.data.teacherRating.voterId, undefined);
});

test('unauthenticated and non-student sessions cannot read student targets or vote', async () => {
  const noAuth = await request('GET', '/api/ratings/teacher-targets');
  assert.equal(noAuth.status, 401);

  const teacherList = await request('GET', '/api/ratings/teacher-targets', { cookie: teacher.cookie });
  assert.equal(teacherList.status, 401);

  const teacherVote = await postRating(ratingBody(), teacher.cookie);
  assert.equal(teacherVote.status, 401);
});
