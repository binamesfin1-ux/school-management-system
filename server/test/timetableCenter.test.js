const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const {
  startServer, closeServer, request, login, baseUrl
} = require('./helpers');
const {
  School, AcademicYear, Student, Subject, TeacherAssignment, Classroom,
  Admin, TimetableEntry, AuditLog
} = require('../src/models');

let ctx;
let director;
let academic;
let teacherLogin;
let studentLogin;
let year;
let subjects = {};
let teacherOne;
let teacherTwo;
let roomOne;
let roomTwo;

const schoolId = () => ctx.seeded.schoolId;
const yearId = () => String(year._id);

function as(who) {
  return { cookie: who.cookie };
}

function entryBody(overrides = {}) {
  return {
    academicYearId: yearId(),
    gradeLevel: 11,
    section: 'A',
    stream: '',
    day: 1,
    period: 1,
    subjectId: subjects.math11._id,
    teacherId: String(teacherOne._id),
    roomId: String(roomOne._id),
    notes: '',
    ...overrides
  };
}

function classQuery(overrides = {}) {
  return {
    academicYearId: yearId(),
    gradeLevel: 11,
    section: 'A',
    ...overrides
  };
}

before(async () => {
  ctx = await startServer();
  director = await login('director', { schoolId: schoolId() });
  academic = await login('academics', { schoolId: schoolId() });
  teacherLogin = await login('teacher', { schoolId: schoolId() });
  studentLogin = await login('student', { schoolId: schoolId() });
  year = await AcademicYear.findById(ctx.seeded.currentYearId);
  assert.ok(year, 'the seeded current academic year exists');

  // The seeded school already has Grade 11 / A. Add two more classes so teacher,
  // room, copy and bulk checks can run against genuinely different classes.
  await Student.create({
    schoolId: schoolId(), studentId: 'STU2001', firstName: 'Ten', lastName: 'A',
    grade: 10, section: 'A', stream: null, status: 'active'
  });
  await Student.create({
    schoolId: schoolId(), studentId: 'STU2002', firstName: 'Nine', lastName: 'A',
    grade: 9, section: 'A', stream: null, status: 'active'
  });

  subjects.math11 = await Subject.create({ schoolId: schoolId(), name: 'Mathematics', gradeLevel: 11 });
  subjects.math10 = await Subject.create({ schoolId: schoolId(), name: 'Mathematics', gradeLevel: 10 });
  subjects.math9 = await Subject.create({ schoolId: schoolId(), name: 'Mathematics', gradeLevel: 9 });
  subjects.english10 = await Subject.create({ schoolId: schoolId(), name: 'English', gradeLevel: 10 });

  teacherOne = await Admin.findById(ctx.seeded.teacherId);
  teacherTwo = await Admin.create({
    schoolId: schoolId(),
    username: 'coverteacher',
    fullName: 'Cover Teacher',
    passwordHash: await bcrypt.hash('cover123', 10),
    role: 'subject_teacher'
  });
  roomOne = await Classroom.create({ schoolId: schoolId(), name: 'Room 101', code: 'R101', capacity: 40 });
  roomTwo = await Classroom.create({ schoolId: schoolId(), name: 'Room 102', code: 'R102', capacity: 36 });

  await TeacherAssignment.create({
    adminId: teacherOne._id, schoolId: schoolId(), assignmentType: 'subject',
    subjectId: subjects.math11._id, gradeLevel: 11, section: 'A'
  });
  await TeacherAssignment.create({
    adminId: teacherTwo._id, schoolId: schoolId(), assignmentType: 'subject',
    subjectId: subjects.math10._id, gradeLevel: 10, section: 'A'
  });
});

after(async () => {
  await closeServer();
});

test('the workspace exposes the real school, classes, staff, rooms and current setup', async () => {
  const res = await request('GET', `/api/admin/timetable/options?academicYearId=${yearId()}`, as(academic));
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.school.name, 'Test High School');
  assert.equal(res.data.currentAcademicYearId, yearId());
  assert.ok(res.data.classes.some((row) => row.gradeLevel === 9 && row.section === 'A'));
  assert.ok(res.data.classes.some((row) => row.gradeLevel === 10 && row.section === 'A'));
  assert.ok(res.data.classes.some((row) => row.gradeLevel === 11 && row.section === 'A'));
  assert.ok(res.data.subjects.some((row) => row.name === 'Mathematics' && row.gradeLevel === 11));
  assert.ok(res.data.teachers.some((row) => row.name === 'Test Teacher'));
  assert.ok(res.data.rooms.some((row) => row.name === 'Room 101'));
  assert.deepEqual(res.data.config.days, ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']);
  assert.ok(res.data.config.periods.some((row) => row.kind === 'lunch'));
  assert.equal(res.data.permissions.canEdit, true);
  assert.equal(res.data.permissions.canManagePeriods, true);
});

test('timetable setup is validated and persisted for the academic year', async () => {
  const current = await request('GET', `/api/admin/timetable/config?academicYearId=${yearId()}`, as(academic));
  assert.equal(current.status, 200, JSON.stringify(current.data));
  const periods = current.data.config.periods.map((row) => ({
    number: row.number, label: row.label, startTime: row.startTime, endTime: row.endTime, kind: row.kind
  }));

  const saved = await request('PUT', '/api/admin/timetable/config', {
    ...as(academic),
    body: {
      academicYearId: yearId(),
      name: 'Test Week',
      days: current.data.config.days,
      periods,
      roomRequired: false
    }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.config.name, 'Test Week');
  assert.equal(saved.data.config.periods.length, periods.length);

  const invalid = await request('PUT', '/api/admin/timetable/config', {
    ...as(academic),
    body: {
      academicYearId: yearId(),
      name: 'Broken Week',
      days: ['Monday'],
      periods: [{ number: 1, label: 'Impossible', startTime: '09:00', endTime: '08:00', kind: 'lesson' }]
    }
  });
  assert.equal(invalid.status, 400);
  assert.match(invalid.data.error, /end after it starts/i);
});

test('lessons are real rows, conflicts are rejected, and availability explains why', async () => {
  const first = await request('POST', '/api/admin/timetable/entries', {
    ...as(academic),
    body: entryBody()
  });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.entry.startTime, '08:00');
  assert.equal(first.data.entry.endTime, '08:45');
  assert.equal(first.data.entry.teacherName, 'Test Teacher');

  const audit = await AuditLog.findOne({
    schoolId: schoolId(), action: 'timetable_lesson_create', targetId: first.data.entry._id
  }).lean();
  assert.ok(audit, 'creating a lesson must write an audit row');

  const teacherConflict = await request('POST', '/api/admin/timetable/entries', {
    ...as(academic),
    body: entryBody({
      gradeLevel: 10, subjectId: subjects.math10._id,
      teacherId: String(teacherOne._id), roomId: String(roomOne._id)
    })
  });
  assert.equal(teacherConflict.status, 409, JSON.stringify(teacherConflict.data));
  assert.equal(teacherConflict.data.code, 'schedule_conflict');
  assert.ok(teacherConflict.data.conflicts.some((row) => row.type === 'teacher_conflict'));
  assert.ok(teacherConflict.data.conflicts.some((row) => row.type === 'room_conflict'));

  const classConflict = await request('POST', '/api/admin/timetable/entries', {
    ...as(academic),
    body: entryBody({
      gradeLevel: 11, subjectId: subjects.math11._id,
      teacherId: String(teacherTwo._id), roomId: String(roomTwo._id)
    })
  });
  assert.equal(classConflict.status, 409, JSON.stringify(classConflict.data));
  assert.ok(classConflict.data.conflicts.some((row) => row.type === 'class_conflict'));

  const second = await request('POST', '/api/admin/timetable/entries', {
    ...as(academic),
    body: entryBody({
      gradeLevel: 10, period: 2, subjectId: subjects.math10._id,
      teacherId: String(teacherOne._id), roomId: String(roomOne._id)
    })
  });
  assert.equal(second.status, 200, JSON.stringify(second.data));

  const availability = await request(
    'GET',
    `/api/admin/timetable/availability?academicYearId=${yearId()}&gradeLevel=10&section=A&day=1&period=1&teacherId=${teacherOne._id}&roomId=${roomOne._id}`,
    as(academic)
  );
  assert.equal(availability.status, 200, JSON.stringify(availability.data));
  assert.ok(availability.data.teacherConflicts.some((row) => row.gradeLevel === 11));
  assert.ok(availability.data.roomConflicts.some((row) => row.gradeLevel === 11));

  const loaded = await request(
    'GET',
    `/api/admin/timetable/class?academicYearId=${yearId()}&gradeLevel=11&section=A`,
    as(academic)
  );
  assert.equal(loaded.status, 200, JSON.stringify(loaded.data));
  assert.equal(loaded.data.entries.length, 1);
  assert.equal(loaded.data.stats.scheduledPeriods, 1);
  assert.equal(loaded.data.context.classLabel, 'Grade 11 / A');
});

test('student and teacher readers prefer the current-year row over a legacy duplicate', async () => {
  const legacy = await TimetableEntry.create({
    schoolId: schoolId(),
    academicYearId: null,
    gradeLevel: 11,
    section: 'A',
    stream: '',
    day: 1,
    period: 1,
    subjectId: subjects.math11._id,
    subjectName: 'Legacy Mathematics',
    teacherId: teacherOne._id,
    teacherName: 'Test Teacher',
    room: 'Legacy Room'
  });
  try {
    const student = await request('GET', '/api/features/timetable', as(studentLogin));
    assert.equal(student.status, 200, JSON.stringify(student.data));
    const studentMonday = student.data.grid['0'].filter((row) => row.period === 1);
    assert.equal(studentMonday.length, 1);
    assert.equal(studentMonday[0].subjectName, 'Mathematics');

    const teacher = await request('GET', '/api/features/timetable/mine', as(teacherLogin));
    assert.equal(teacher.status, 200, JSON.stringify(teacher.data));
    const teacherMonday = teacher.data.grid['0'].filter((row) => row.period === 1);
    assert.equal(teacherMonday.length, 1);
    assert.equal(teacherMonday[0].subjectName, 'Mathematics');
  } finally {
    await TimetableEntry.deleteOne({ _id: legacy._id });
  }
});

test('bulk scheduling validates every slot before writing and leaves no partial batch', async () => {
  const body = {
    academicYearId: yearId(),
    gradeLevel: 10,
    section: 'A',
    stream: '',
    subjectId: subjects.math10._id,
    teacherId: String(teacherTwo._id),
    roomId: String(roomTwo._id),
    notes: 'Double period',
    slots: [{ day: 2, period: 1 }, { day: 2, period: 2 }]
  };
  const created = await request('POST', '/api/admin/timetable/entries/bulk', { ...as(academic), body });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.entries.length, 2);

  const before = await TimetableEntry.countDocuments({
    schoolId: schoolId(), academicYearId: year._id, gradeLevel: 10, section: 'A', day: 2
  });
  const repeated = await request('POST', '/api/admin/timetable/entries/bulk', { ...as(academic), body });
  assert.equal(repeated.status, 409, JSON.stringify(repeated.data));
  assert.ok(repeated.data.conflicts.some((row) => row.type === 'class_conflict'));
  const after = await TimetableEntry.countDocuments({
    schoolId: schoolId(), academicYearId: year._id, gradeLevel: 10, section: 'A', day: 2
  });
  assert.equal(after, before, 'a rejected bulk request must not leave extra rows');
});

test('copy previews conflicts and incompatibilities before applying', async () => {
  const source = await request('POST', '/api/admin/timetable/entries', {
    ...as(academic),
    body: entryBody({
      gradeLevel: 9, day: 2, period: 3, subjectId: subjects.math9._id,
      teacherId: '', roomId: '', notes: 'Copied lesson'
    })
  });
  assert.equal(source.status, 200, JSON.stringify(source.data));

  const legacySource = await TimetableEntry.create({
    schoolId: schoolId(),
    academicYearId: null,
    gradeLevel: 9,
    section: 'A',
    stream: '',
    day: 2,
    period: 3,
    subjectId: subjects.math9._id,
    subjectName: 'Legacy Mathematics',
    teacherName: '',
    room: ''
  });

  const preview = await request('POST', '/api/admin/timetable/copy/preview', {
    ...as(academic),
    body: {
      sourceAcademicYearId: yearId(), sourceGradeLevel: 9, sourceSection: 'A',
      destinationAcademicYearId: yearId(), destinationGradeLevel: 10, destinationSection: 'A',
      destinationStream: '', mode: 'merge'
    }
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.equal(preview.data.sourceCount, 1);
  assert.equal(preview.data.destinationCount, 3);
  assert.equal(preview.data.copyable, 1);
  assert.equal(preview.data.conflicts.length, 0);

  const needsConfirm = await request('POST', '/api/admin/timetable/copy', {
    ...as(academic),
    body: {
      sourceAcademicYearId: yearId(), sourceGradeLevel: 9, sourceSection: 'A',
      destinationAcademicYearId: yearId(), destinationGradeLevel: 10, destinationSection: 'A',
      destinationStream: '', mode: 'merge'
    }
  });
  assert.equal(needsConfirm.status, 409);
  assert.equal(needsConfirm.data.code, 'copy_confirmation_required');

  const copied = await request('POST', '/api/admin/timetable/copy', {
    ...as(academic),
    body: {
      sourceAcademicYearId: yearId(), sourceGradeLevel: 9, sourceSection: 'A',
      destinationAcademicYearId: yearId(), destinationGradeLevel: 10, destinationSection: 'A',
      destinationStream: '', mode: 'merge', confirm: true
    }
  });
  assert.equal(copied.status, 200, JSON.stringify(copied.data));
  assert.equal(copied.data.copied, 1);
  await TimetableEntry.deleteOne({ _id: legacySource._id });

  const destination = await request(
    'GET',
    `/api/admin/timetable/class?academicYearId=${yearId()}&gradeLevel=10&section=A`,
    as(academic)
  );
  assert.equal(destination.status, 200, JSON.stringify(destination.data));
  assert.equal(destination.data.entries.length, 4);
  const copiedRow = destination.data.entries.find((row) => row.day === 2 && row.period === 3);
  assert.ok(copiedRow);
  assert.equal(copiedRow.subjectName, 'Mathematics');
  assert.equal(copiedRow.notes, 'Copied lesson');
});

test('publishing locks the version and later edits need an explicit working revision', async () => {
  const publish = await request('POST', '/api/admin/timetable/publish', {
    ...as(academic),
    body: classQuery()
  });
  assert.equal(publish.status, 200, JSON.stringify(publish.data));
  assert.equal(publish.data.plan.status, 'published');
  assert.equal(publish.data.plan.version, 1);
  assert.equal(publish.data.plan.publishedByName, 'Test Academics');

  const blocked = await request('POST', '/api/admin/timetable/entries', {
    ...as(academic),
    body: entryBody({ day: 1, period: 3 })
  });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
  assert.equal(blocked.data.code, 'published_timetable');

  const revision = await request('POST', '/api/admin/timetable/entries', {
    ...as(academic),
    body: entryBody({ day: 1, period: 3, confirmPublishedChange: true })
  });
  assert.equal(revision.status, 200, JSON.stringify(revision.data));
  assert.equal(revision.data.plan.status, 'changes_pending');

  const loaded = await request(
    'GET',
    `/api/admin/timetable/class?academicYearId=${yearId()}&gradeLevel=11&section=A`,
    as(academic)
  );
  assert.equal(loaded.data.context.status, 'changes_pending');
  assert.equal(loaded.data.context.version, 1);

  const withdrawn = await request('POST', '/api/admin/timetable/unpublish', {
    ...as(academic),
    body: { ...classQuery(), confirm: true }
  });
  assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.data));
  assert.equal(withdrawn.data.plan.status, 'draft');
});

test('teacher and room schedules read the same rows and render configured times', async () => {
  const legacy = await TimetableEntry.create({
    schoolId: schoolId(),
    academicYearId: null,
    gradeLevel: 11,
    section: 'A',
    stream: '',
    day: 1,
    period: 1,
    subjectId: subjects.math11._id,
    subjectName: 'Legacy Mathematics',
    teacherId: teacherOne._id,
    teacherName: 'Test Teacher',
    roomId: roomOne._id,
    room: 'Room 101'
  });
  try {
    const teacher = await request(
      'GET',
      `/api/admin/timetable/teacher/${teacherOne._id}?academicYearId=${yearId()}`,
      as(academic)
    );
    assert.equal(teacher.status, 200, JSON.stringify(teacher.data));
    assert.equal(teacher.data.teacher.name, 'Test Teacher');
    assert.equal(teacher.data.summary.scheduledPeriods, 3);
    assert.equal(teacher.data.entries.filter((row) => row.day === 1 && row.period === 1).length, 1);
    assert.ok(teacher.data.entries.some((row) => row.gradeLevel === 11 && row.startTime === '08:00'));
    assert.ok(teacher.data.entries.some((row) => row.gradeLevel === 10));

    const room = await request(
      'GET',
      `/api/admin/timetable/room/${roomOne._id}?academicYearId=${yearId()}`,
      as(academic)
    );
    assert.equal(room.status, 200, JSON.stringify(room.data));
    assert.equal(room.data.room.name, 'Room 101');
    assert.equal(room.data.summary.scheduledPeriods, 3);
    assert.equal(room.data.entries.filter((row) => row.day === 1 && row.period === 1).length, 1);
    assert.ok(room.data.entries.every((row) => row.startTime));
  } finally {
    await TimetableEntry.deleteOne({ _id: legacy._id });
  }
});

test('CSV export is scoped to the selected class and carries the real schedule', async () => {
  const res = await fetch(
    `${baseUrl()}/api/admin/timetable/export?academicYearId=${yearId()}&gradeLevel=10&section=A`,
    { headers: { Cookie: director.cookie } }
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/csv/i);
  const csv = await res.text();
  assert.match(csv, /Day,Period,Start,End,Subject,Teacher,Room,Notes/);
  assert.match(csv, /Mathematics/);
  assert.match(csv, /Grade 10 \/ A/);
});

test('lessons can be updated and deleted, and setup changes warn about affected lessons', async () => {
  const loaded = await request(
    'GET',
    `/api/admin/timetable/class?academicYearId=${yearId()}&gradeLevel=11&section=A`,
    as(academic)
  );
  const first = loaded.data.entries.find((row) => row.day === 1 && row.period === 1);
  assert.ok(first);

  const updated = await request('PUT', `/api/admin/timetable/entries/${first._id}`, {
    ...as(academic),
    body: { academicYearId: yearId(), notes: 'Updated by the timetable test' }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.entry.notes, 'Updated by the timetable test');

  const sourceClass = await request(
    'GET',
    `/api/admin/timetable/class?academicYearId=${yearId()}&gradeLevel=9&section=A`,
    as(academic)
  );
  assert.equal(sourceClass.data.entries.length, 1);
  const removed = await request(
    'DELETE',
    `/api/admin/timetable/entries/${sourceClass.data.entries[0]._id}`,
    as(academic)
  );
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  assert.equal(removed.data.ok, true);

  const configRes = await request('GET', `/api/admin/timetable/config?academicYearId=${yearId()}`, as(academic));
  const originalPeriods = configRes.data.config.periods.map((row) => ({
    number: row.number, label: row.label, startTime: row.startTime, endTime: row.endTime, kind: row.kind
  }));
  const shortened = originalPeriods.filter((row) => row.kind !== 'lesson' || Number(row.number) <= 2);
  const blocked = await request('PUT', '/api/admin/timetable/config', {
    ...as(academic),
    body: { academicYearId: yearId(), days: configRes.data.config.days, periods: shortened }
  });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
  assert.equal(blocked.data.code, 'config_affects_entries');
  assert.ok(blocked.data.affectedEntries >= 1);

  const confirmed = await request('PUT', '/api/admin/timetable/config', {
    ...as(academic),
    body: { academicYearId: yearId(), days: configRes.data.config.days, periods: shortened, confirm: true }
  });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
  assert.ok(confirmed.data.affectedEntries >= 1);

  const restored = await request('PUT', '/api/admin/timetable/config', {
    ...as(academic),
    body: { academicYearId: yearId(), days: configRes.data.config.days, periods: originalPeriods }
  });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
});

test('publishing refuses a class timetable that still has a critical conflict', async () => {
  const [left, right] = await TimetableEntry.create([
    {
      schoolId: schoolId(), academicYearId: year._id, gradeLevel: 9, section: 'A', stream: '',
      day: 4, period: 1, subjectId: subjects.math9._id, subjectName: 'Mathematics',
      teacherId: teacherOne._id, teacherName: 'Test Teacher'
    },
    {
      schoolId: schoolId(), academicYearId: year._id, gradeLevel: 10, section: 'A', stream: '',
      day: 4, period: 1, subjectId: subjects.math10._id, subjectName: 'Mathematics',
      teacherId: teacherOne._id, teacherName: 'Test Teacher'
    }
  ]);
  try {
    const blocked = await request('POST', '/api/admin/timetable/publish', {
      ...as(academic),
      body: { academicYearId: yearId(), gradeLevel: 9, section: 'A', stream: '' }
    });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
    assert.equal(blocked.data.code, 'timetable_conflicts');
    assert.ok(blocked.data.issues.some((issue) => issue.type === 'teacher_conflict'));
  } finally {
    await TimetableEntry.deleteMany({ _id: { $in: [left._id, right._id] } });
  }
});

test('read-only timetable roles can view but cannot edit, configure or export', async () => {
  const options = await request(
    'GET',
    `/api/admin/timetable/options?academicYearId=${yearId()}`,
    as(teacherLogin)
  );
  assert.equal(options.status, 200, JSON.stringify(options.data));
  assert.equal(options.data.permissions.canEdit, false);

  const directorOptions = await request(
    'GET',
    `/api/admin/timetable/options?academicYearId=${yearId()}`,
    as(director)
  );
  assert.equal(directorOptions.status, 200, JSON.stringify(directorOptions.data));
  assert.equal(directorOptions.data.permissions.canEdit, false);
  assert.equal(directorOptions.data.permissions.canManagePeriods, false);

  for (const [method, route, body] of [
    ['POST', '/api/admin/timetable/entries', entryBody({ day: 3, period: 1 })],
    ['PUT', '/api/admin/timetable/config', { academicYearId: yearId(), name: 'Nope' }],
    ['POST', '/api/admin/timetable/publish', classQuery()]
  ]) {
    const res = await request(method, route, { ...as(teacherLogin), body });
    assert.equal(res.status, 403, `${method} ${route} must be refused for teachers`);
    const directorRes = await request(method, route, { ...as(director), body });
    assert.equal(directorRes.status, 403, `${method} ${route} must be refused for the director`);
  }

  const exportRes = await request(
    'GET',
    `/api/admin/timetable/export?academicYearId=${yearId()}&gradeLevel=11&section=A`,
    as(teacherLogin)
  );
  assert.equal(exportRes.status, 403);
});

test('class options never leak another school’s students or timetable', async () => {
  const other = await School.create({ name: 'Another School' });
  await Student.create({
    schoolId: other._id, studentId: 'OTHER-1', firstName: 'Other', lastName: 'Student',
    grade: 12, section: 'B', status: 'active'
  });
  const res = await request('GET', `/api/admin/timetable/options?academicYearId=${yearId()}`, as(academic));
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(res.data.classes.every((row) => !(row.gradeLevel === 12 && row.section === 'B')));
  assert.equal(res.data.school.name, 'Test High School');
});
