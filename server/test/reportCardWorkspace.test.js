// Report Card Management Centre — snapshot integrity and workspace surface.
//
// These tests exercise the promises the workspace makes:
//   * generation is the authoritative service, and the snapshot stores the EES
//     classification it was built from;
//   * a regeneration preserves every narrative field;
//   * a published card is never silently rewritten — the new numbers are parked
//     as a proposed correction and only an explicit action applies them;
//   * publication is scoped, idempotent and reports blocked/skipped cards;
//   * unpublishing keeps the snapshot, comments and revision history;
//   * the workspace reads (classes, overview, roster, export) are scoped to the
//     school and the selected year;
//   * permissions and student visibility hold on the server.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startServer, closeServer, request, login, baseUrl } = require('./helpers');
const { Student, Subject, Mark, Attendance, ReportCard, AcademicYear } = require('../src/models');

let ctx;
let director;
const YEAR = '2030/31';

const schoolId = () => new mongoose.Types.ObjectId(ctx.seeded.schoolId);

async function makeStudent(studentId, { grade = 9, section = 'A', firstName = 'Case', lastName = '' } = {}) {
  return Student.create({
    schoolId: schoolId(),
    studentId,
    firstName,
    lastName: lastName || studentId,
    grade,
    section,
    academicYear: YEAR
  });
}

async function mark(studentId, subjectId, sem1, sem2) {
  await Mark.create({ schoolId: schoolId(), studentId, subjectId, semester: 1, score: sem1, academicYear: YEAR });
  await Mark.create({ schoolId: schoolId(), studentId, subjectId, semester: 2, score: sem2, academicYear: YEAR });
}

async function attend(studentId) {
  await Attendance.create({ schoolId: schoolId(), studentId, date: '2030-09-03', status: 'present' });
}

let physics;
let maths;

before(async () => {
  ctx = await startServer();
  director = await login('director', { schoolId: ctx.seeded.schoolId });
  assert.equal(director.status, 200);

  await AcademicYear.findOneAndUpdate(
    { schoolId: schoolId(), isCurrent: true },
    {
      $set: {
        name: YEAR,
        startDate: new Date('2030-09-01'),
        endDate: new Date('2031-06-30')
      }
    }
  );

  physics = await Subject.create({ schoolId: schoolId(), name: 'Physics', gradeLevel: 9, isEes: true });
  maths = await Subject.create({ schoolId: schoolId(), name: 'Maths', gradeLevel: 9, isEes: false });

  await makeStudent('RCWA1', { section: 'A' });
  await makeStudent('RCWA2', { section: 'A' });
  await makeStudent('RCWA3', { section: 'A' });
  await makeStudent('RCWB1', { section: 'B' });
  await makeStudent('RCWB2', { section: 'B' });
  await makeStudent('RCWB3', { section: 'B' });

  // Section A: RCWA1 is the strongest, RCWA3 has no marks at all.
  await mark('RCWA1', physics._id, 90, 90);
  await mark('RCWA1', maths._id, 90, 90);
  await mark('RCWA2', physics._id, 60, 60);
  await mark('RCWA2', maths._id, 60, 60);

  // Section B: RCWB1 80, RCWB2 50, RCWB3 unmarked.
  await mark('RCWB1', physics._id, 80, 80);
  await mark('RCWB1', maths._id, 80, 80);
  await mark('RCWB2', physics._id, 50, 50);
  await mark('RCWB2', maths._id, 50, 50);

  for (const id of ['RCWA1', 'RCWA2', 'RCWA3', 'RCWB1', 'RCWB2', 'RCWB3']) await attend(id);
});

after(async () => {
  await closeServer();
});

const generate = (section, extra = {}) => request('POST', '/api/report-cards/generate', {
  cookie: director.cookie,
  body: { grade: 9, section, academicYear: YEAR, ...extra }
});

// ---------------------------------------------------------------------------
// 1. Authoritative snapshot, EES classification, comment preservation
// ---------------------------------------------------------------------------

test('generation stores the authoritative numbers and the EES classification', async () => {
  const res = await generate('A');
  assert.equal(res.status, 200);
  assert.equal(res.data.created, 3);
  assert.equal(res.data.generated, 3);

  const card = await ReportCard.findOne({ studentId: 'RCWA1', academicYear: YEAR }).lean();
  assert.equal(card.overallAverage, 90, 'the service averaged the recorded marks');
  assert.equal(card.eesAverage, 90);
  assert.equal(card.evaluationAverage, 90);
  assert.equal(card.result, 'Passed');
  assert.equal(card.rank, 1, 'the cohort rank is computed across the grade');
  assert.equal(card.attendance.rate, 100);
  assert.equal(card.revision, 1);
  assert.ok(card.lastGeneratedAt);

  const subjects = card.subjects.map(s => ({ name: s.name, isEes: s.isEes, passed: s.passed }));
  const phys = subjects.find(s => s.name === 'Physics');
  const math = subjects.find(s => s.name === 'Maths');
  assert.equal(phys.isEes, true, 'the EES flag is captured on the snapshot, not read live later');
  assert.equal(math.isEes, false);
  assert.equal(phys.passed, true);

  const missing = await ReportCard.findOne({ studentId: 'RCWA3', academicYear: YEAR }).lean();
  assert.equal(missing.overallAverage, null, 'no marks means no invented average');
  assert.equal(missing.result, 'N/A');
  assert.equal(missing.validation.complete, true);
  assert.ok(missing.validation.issues.some(i => /No marks/i.test(i)));
});

test('a regeneration changes numbers but never erases comments', async () => {
  const card = await ReportCard.findOne({ studentId: 'RCWA1', academicYear: YEAR });

  const patch = await request('PATCH', `/api/report-cards/${card._id}`, {
    cookie: director.cookie,
    body: {
      classTeacherComment: 'Excellent term.',
      principalComment: 'Keep it up.',
      subjectTeacherComments: [{ subjectId: String(physics._id), subjectName: 'Physics', comment: 'Outstanding.' }]
    }
  });
  assert.equal(patch.status, 200);

  await Mark.updateOne(
    { schoolId: schoolId(), studentId: 'RCWA1', subjectId: maths._id, semester: 2 },
    { $set: { score: 100 } }
  );

  const res = await generate('A');
  assert.equal(res.status, 200);
  assert.ok(res.data.updated >= 1);
  assert.ok(res.data.commentsPreserved >= 1);

  const after = await ReportCard.findOne({ studentId: 'RCWA1', academicYear: YEAR }).lean();
  assert.equal(after.overallAverage, 92.5, 'the snapshot was recalculated from the new mark');
  assert.equal(after.classTeacherComment, 'Excellent term.');
  assert.equal(after.principalComment, 'Keep it up.');
  assert.equal(after.subjectTeacherComments[0].comment, 'Outstanding.');
  assert.equal(after.subjects.find(s => s.name === 'Maths').sem2, 100);
  assert.equal(after.revision, 2, 'the superseded snapshot is a new revision');
  assert.equal(after.revisions.length, 1);
  assert.equal(after.revisions[0].snapshot.overallAverage, 90, 'the previous numbers are archived');
  assert.match(after.revisions[0].changes.join(' '), /Maths/);
});

// ---------------------------------------------------------------------------
// 2. A published card is never silently overwritten
// ---------------------------------------------------------------------------

test('regenerating a published card parks a correction instead of rewriting it', async () => {
  const before = await ReportCard.findOne({ studentId: 'RCWA2', academicYear: YEAR });
  const publish = await request('POST', `/api/report-cards/${before._id}/publish`, { cookie: director.cookie });
  assert.equal(publish.status, 200);
  assert.equal(publish.data.card.status, 'published');

  await Mark.updateOne(
    { schoolId: schoolId(), studentId: 'RCWA2', subjectId: maths._id, semester: 1 },
    { $set: { score: 95 } }
  );

  const res = await generate('A');
  assert.equal(res.status, 200);
  assert.equal(res.data.publishedProtected, 1, 'the published card was protected');
  assert.equal(res.data.pendingCorrections, 1);

  const still = await ReportCard.findOne({ _id: before._id }).lean();
  assert.equal(still.status, 'published');
  assert.equal(still.evaluationAverage, 60, 'families still see the published snapshot');
  assert.equal(still.revision, 1, 'the published snapshot was not replaced');
  assert.ok(still.pendingSnapshotAt);
  assert.ok(still.pendingSummary.some(c => /Maths/.test(c)));

  const history = await request('GET', `/api/report-cards/${before._id}/revisions`, { cookie: director.cookie });
  assert.equal(history.status, 200);
  assert.ok(history.data.pending);
  assert.ok(history.data.pending.summary.length > 0);

  const applied = await request('POST', `/api/report-cards/${before._id}/apply-pending`, { cookie: director.cookie });
  assert.equal(applied.status, 200);
  const corrected = await ReportCard.findOne({ _id: before._id }).lean();
  assert.equal(corrected.status, 'published', 'applying a correction does not unpublish');
  assert.equal(corrected.revision, 2);
  assert.ok(corrected.evaluationAverage > 60);
  assert.equal(corrected.pendingSnapshot, null);
  assert.equal(corrected.revisions[0].snapshot.evaluationAverage, 60, 'the published version was archived first');
  assert.ok(corrected.revisions[0].changes.length > 0);

  // Publishing an already-published card is idempotent.
  const again = await request('POST', `/api/report-cards/${before._id}/publish`, { cookie: director.cookie });
  assert.equal(again.status, 200);
  assert.equal(again.data.alreadyInState, true);
});

// ---------------------------------------------------------------------------
// 3. Class publication: scope, partial failure, idempotency, unpublish
// ---------------------------------------------------------------------------

test('publish-class is scoped, idempotent and reports blocked cards', async () => {
  const gen = await generate('B');
  assert.equal(gen.status, 200);
  assert.equal(gen.data.created, 3);

  // Section A must not move when section B is published.
  const aPublishedBefore = await ReportCard.countDocuments({ grade: 9, section: 'A', status: 'published' });

  // Make one class card genuinely unpublishable.
  const blockedCard = await ReportCard.findOne({ studentId: 'RCWB3', academicYear: YEAR });
  await ReportCard.updateOne(
    { _id: blockedCard._id },
    { $set: { validation: { complete: false, blocking: ['No subjects are configured for this grade.'], issues: [] } } }
  );

  const first = await request('POST', '/api/report-cards/publish-class', {
    cookie: director.cookie,
    body: { grade: 9, section: 'B', academicYear: YEAR }
  });
  assert.equal(first.status, 200);
  assert.equal(first.data.published, 2);
  assert.equal(first.data.blocked, 1);
  assert.equal(first.data.withoutCards, 0);
  assert.equal(first.data.eligibleStudents, 3);

  const second = await request('POST', '/api/report-cards/publish-class', {
    cookie: director.cookie,
    body: { grade: 9, section: 'B', academicYear: YEAR }
  });
  assert.equal(second.status, 200);
  assert.equal(second.data.published, 0, 'a repeated publish does not report phantom changes');
  assert.equal(second.data.alreadyInState, 2);
  assert.equal(second.data.blocked, 1);

  const aPublishedAfter = await ReportCard.countDocuments({ grade: 9, section: 'A', status: 'published' });
  assert.equal(aPublishedAfter, aPublishedBefore, 'publication never crosses the selected section');
});

test('unpublishing keeps the snapshot, comments and publication history', async () => {
  const card = await ReportCard.findOne({ studentId: 'RCWB2', academicYear: YEAR });
  await request('PATCH', `/api/report-cards/${card._id}`, {
    cookie: director.cookie,
    body: { classTeacherComment: 'Preserve me.' }
  });

  const before = await ReportCard.findOne({ _id: card._id }).lean();
  assert.equal(before.status, 'published');
  assert.ok(before.publishedAt);

  const res = await request('POST', '/api/report-cards/publish-class', {
    cookie: director.cookie,
    body: { grade: 9, section: 'B', academicYear: YEAR, status: 'unpublish' }
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.unpublished, 2);
  assert.equal(res.data.alreadyInState, 1, 'the blocked draft was not counted as published');

  const after = await ReportCard.findOne({ _id: card._id }).lean();
  assert.equal(after.status, 'draft');
  assert.equal(after.evaluationAverage, before.evaluationAverage, 'the academic snapshot is untouched');
  assert.equal(after.classTeacherComment, 'Preserve me.');
  assert.equal(after.publishedAt.getTime(), before.publishedAt.getTime(), 'the original publication date is preserved');
  assert.equal(after.revision, before.revision);
});

test('discarding a pending correction leaves the published numbers intact', async () => {
  const card = await ReportCard.findOne({ studentId: 'RCWB1', academicYear: YEAR });
  await request('POST', `/api/report-cards/${card._id}/publish`, { cookie: director.cookie });

  await Mark.updateOne(
    { schoolId: schoolId(), studentId: 'RCWB1', subjectId: maths._id, semester: 1 },
    { $set: { score: 100 } }
  );
  await generate('B');

  const pending = await ReportCard.findOne({ _id: card._id }).lean();
  assert.ok(pending.pendingSnapshotAt, 'the regeneration parked a correction');
  assert.equal(pending.evaluationAverage, 80);

  const discarded = await request('POST', `/api/report-cards/${card._id}/discard-pending`, { cookie: director.cookie });
  assert.equal(discarded.status, 200);

  const after = await ReportCard.findOne({ _id: card._id }).lean();
  assert.equal(after.pendingSnapshot, null);
  assert.equal(after.evaluationAverage, 80, 'the published snapshot was never rewritten');
  assert.equal(after.status, 'published');
});

test('a stale proposed correction is cleared when the marks are restored', async () => {
  const card = await ReportCard.findOne({ studentId: 'RCWB1', academicYear: YEAR });

  await Mark.updateOne(
    { schoolId: schoolId(), studentId: 'RCWB1', subjectId: maths._id, semester: 1 },
    { $set: { score: 90 } }
  );
  await generate('B');
  const parked = await ReportCard.findOne({ _id: card._id }).lean();
  assert.ok(parked.pendingSnapshotAt, 'the difference is parked');

  await Mark.updateOne(
    { schoolId: schoolId(), studentId: 'RCWB1', subjectId: maths._id, semester: 1 },
    { $set: { score: 80 } }
  );
  await generate('B');
  const cleared = await ReportCard.findOne({ _id: card._id }).lean();
  assert.equal(cleared.pendingSnapshot, null, 'a proposal equal to the published card is not kept');
  assert.equal(cleared.pendingSnapshotAt, null);
  assert.equal(cleared.evaluationAverage, 80);
  assert.equal(cleared.status, 'published');
});

// ---------------------------------------------------------------------------
// 4. Workspace reads: classes, overview, roster, year isolation
// ---------------------------------------------------------------------------
test('classes and overview are derived from real records and scoped to the class', async () => {
  const classesRes = await request('GET', '/api/report-cards/classes', { cookie: director.cookie });
  assert.equal(classesRes.status, 200);
  assert.equal(classesRes.data.currentAcademicYear, YEAR);
  const grade9 = classesRes.data.grades.find(g => g.grade === 9);
  assert.ok(grade9, 'the school’s real grades are returned');
  assert.deepEqual(grade9.sections.map(s => s.section), ['A', 'B']);
  assert.ok(classesRes.data.academicYears.includes(YEAR));

  const overview = await request('GET', `/api/report-cards/overview?grade=9&section=A&academicYear=${encodeURIComponent(YEAR)}`, { cookie: director.cookie });
  assert.equal(overview.status, 200);
  assert.equal(overview.data.students, 3);
  assert.equal(overview.data.withCards, 3);
  assert.equal(overview.data.published, 1, 'only the card actually published in section A');
  assert.equal(overview.data.drafts, 2);
  assert.ok(overview.data.needsAttention >= 1, 'the unmarked card needs attention');
  assert.match(overview.data.progressText, /3 of 3/);
  assert.equal(overview.data.progressPct, 100);
});

test('the roster lists eligible students who have no card, without inventing records', async () => {
  await makeStudent('RCWA4', { section: 'A' });

  const res = await request(
    'GET',
    `/api/report-cards?grade=9&section=A&academicYear=${encodeURIComponent(YEAR)}&includeMissing=1`,
    { cookie: director.cookie }
  );
  assert.equal(res.status, 200);
  assert.equal(res.data.cards.length, 4);
  const missing = res.data.cards.find(c => c.studentId === 'RCWA4');
  assert.ok(missing, 'an eligible student without a card is included');
  assert.equal(missing.status, 'not_generated');
  assert.equal(missing.missing, true);

  // Cards from another year are never mixed in.
  const otherYear = await request(
    'GET',
    '/api/report-cards?grade=9&section=A&academicYear=1999/2000',
    { cookie: director.cookie }
  );
  assert.equal(otherYear.status, 200);
  assert.equal(otherYear.data.cards.length, 0);
});

test('preview validates without writing anything', async () => {
  const before = await ReportCard.countDocuments({ grade: 9, section: 'B' });
  const res = await request(
    'GET',
    `/api/report-cards/preview?grade=9&section=B&academicYear=${encodeURIComponent(YEAR)}`,
    { cookie: director.cookie }
  );
  assert.equal(res.status, 200);
  assert.equal(res.data.dryRun, true);
  assert.equal(res.data.students, 3);
  assert.ok(Array.isArray(res.data.details));
  const after = await ReportCard.countDocuments({ grade: 9, section: 'B' });
  assert.equal(after, before, 'a preview never creates a card');
});

test('the inventory export honours filters and stays inside the school', async () => {
  const res = await fetch(
    `${baseUrl()}/api/report-cards/export?grade=9&section=B&academicYear=${encodeURIComponent(YEAR)}`,
    { headers: { Cookie: director.cookie } }
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/csv/);
  assert.match(res.headers.get('content-disposition') || '', /attachment/);
  const csv = await res.text();
  assert.match(csv, /RCWB1/);
  assert.match(csv, /Unpublished|Published|Draft/);
  assert.doesNotMatch(csv, /RCWA1/, 'another section is not exported');
});

// ---------------------------------------------------------------------------
// 5. Permissions, school isolation and student visibility
// ---------------------------------------------------------------------------

test('only the coordinator or director may generate and publish', async () => {
  const teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  const gen = await request('POST', '/api/report-cards/generate', {
    cookie: teacher.cookie,
    body: { grade: 9, section: 'B', academicYear: YEAR }
  });
  assert.equal(gen.status, 403);

  const pub = await request('POST', '/api/report-cards/publish-class', {
    cookie: teacher.cookie,
    body: { grade: 9, section: 'B', academicYear: YEAR }
  });
  assert.equal(pub.status, 403);

  const academics = await login('academics', { schoolId: ctx.seeded.schoolId });
  const ok = await request('POST', '/api/report-cards/generate', {
    cookie: academics.cookie,
    body: { grade: 9, section: 'B', academicYear: YEAR, dryRun: true }
  });
  assert.equal(ok.status, 200, 'the academic coordinator may run the validation preview');
  assert.equal(ok.data.dryRun, true);

  const registrar = await login('registrar', { schoolId: ctx.seeded.schoolId });
  const denied = await request('GET', '/api/report-cards', { cookie: registrar.cookie });
  assert.equal(denied.status, 403, 'the registrar’s role does not include academic records');
});

test('another school’s card is invisible even by id, and the workspace reads are school-scoped', async () => {
  const { School } = require('../src/models');
  const other = await School.create({ name: 'Other School' });
  await Student.create({ schoolId: other._id, studentId: 'FOREIGN1', firstName: 'Foreign', lastName: 'Student', grade: 5, section: 'Z' });
  const foreign = await ReportCard.create({
    schoolId: other._id,
    studentId: 'FOREIGN1',
    studentName: 'Foreign Student',
    grade: 5,
    section: 'Z',
    academicYear: YEAR,
    status: 'published',
    publishedAt: new Date()
  });

  const read = await request('GET', `/api/report-cards/${foreign._id}`, { cookie: director.cookie });
  assert.equal(read.status, 404);

  const classesRes = await request('GET', '/api/report-cards/classes', { cookie: director.cookie });
  assert.ok(!classesRes.data.grades.some(g => g.grade === 5), 'foreign students never appear in the class list');
});

test('students only ever receive their own published cards', async () => {
  const studentLogin = await login('student', { schoolId: ctx.seeded.schoolId });
  await ReportCard.create({
    schoolId: schoolId(),
    studentId: ctx.seeded.studentId,
    studentName: 'Test Student',
    grade: 11,
    section: 'A',
    academicYear: '2020/21',
    status: 'published',
    publishedAt: new Date(),
    subjects: [{ name: 'Physics', sem1: 80, sem2: 80, average: 80, passMark: 75, passed: true, isEes: true }],
    overallAverage: 80,
    evaluationAverage: 80,
    result: 'Passed'
  });
  const draft = await ReportCard.create({
    schoolId: schoolId(),
    studentId: ctx.seeded.studentId,
    studentName: 'Test Student',
    grade: 11,
    section: 'A',
    academicYear: '2021/22',
    status: 'draft',
    subjects: [{ name: 'Physics', sem1: 30, sem2: 30, average: 30, passMark: 75, passed: false, isEes: true }]
  });

  const list = await request('GET', '/api/student/report-cards', { cookie: studentLogin.cookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.cards.length, 1);
  assert.equal(list.data.cards[0].academicYear, '2020/21');
  assert.equal(list.data.hasDrafts, true, 'the portal can say a draft exists without exposing it');

  const draftRead = await request('GET', `/api/student/report-cards/${draft._id}`, { cookie: studentLogin.cookie });
  assert.equal(draftRead.status, 404);
});

// ---------------------------------------------------------------------------
// 6. Print settings stay honest to the renderer
// ---------------------------------------------------------------------------

test('orientation and margin are persisted, normalised and reach the presentation', async () => {
  const put = await request('PUT', '/api/report-cards/template', {
    cookie: director.cookie,
    body: { orientation: 'landscape', margin: 'wide', paperSize: 'A5' }
  });
  assert.equal(put.status, 200);
  assert.equal(put.data.template.orientation, 'landscape');
  assert.equal(put.data.template.margin, 'wide');
  assert.equal(put.data.template.paperSize, 'a4', 'an unsupported paper size falls back');

  const card = await ReportCard.findOne({ studentId: 'RCWA1', academicYear: YEAR });
  const one = await request('GET', `/api/report-cards/${card._id}`, { cookie: director.cookie });
  assert.equal(one.status, 200);
  assert.equal(one.data.presentation.template.orientation, 'landscape');
  assert.equal(one.data.presentation.template.margin, 'wide');
});

// ---------------------------------------------------------------------------
// 7. Publication never spans academic years
// ---------------------------------------------------------------------------

test('publishing a class is pinned to the selected academic year', async () => {
  const otherYear = '2098/99';
  const decoy = await ReportCard.create({
    schoolId: schoolId(),
    studentId: 'YEARMIX1',
    studentName: 'Year Mix',
    grade: 9,
    section: 'A',
    academicYear: otherYear,
    status: 'draft',
    revision: 1,
    subjects: [{ name: 'Maths', sem1: 70, sem2: 70, average: 70, passMark: 60, passed: true, isEes: false }],
    overallAverage: 70,
    evaluationAverage: 70
  });

  const selectedYear = await request('POST', '/api/report-cards/publish-class', {
    cookie: director.cookie,
    body: { grade: 9, section: 'A', academicYear: YEAR }
  });
  assert.equal(selectedYear.status, 200);
  assert.equal((await ReportCard.findById(decoy._id).lean()).status, 'draft',
    'the same class in another year is never published by accident');

  // A blank year addresses legacy year-less snapshots only; it is not "all years".
  const legacy = await request('POST', '/api/report-cards/publish-class', {
    cookie: director.cookie,
    body: { grade: 9, section: 'A', academicYear: '' }
  });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.data.published, 0, 'no year-less cards exist in this class');
  assert.equal((await ReportCard.findById(decoy._id).lean()).status, 'draft');
});
