// Official Academic Report — presentation layer.
//
// Two layers are covered:
//   - the pure decoration functions, so the derived observations can be reasoned
//     about without a database and so it is provable that they never alter an
//     official value
//   - the HTTP surface, to prove that the presentation is student-scoped, that
//     school isolation holds, and that the public verification endpoint reveals
//     only authenticity and never the record.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startServer, closeServer, request, login } = require('./helpers');
const {
  decorateSubject,
  decorateSubjects,
  summaryCounts,
  buildInsights,
  normalizeTemplate,
  reportReference,
  referenceToId,
  DEFAULT_TEMPLATE
} = require('../src/services/reportPresentation');

let ctx;
let cookie;

before(async () => {
  ctx = await startServer();
  const s = await login('student', { schoolId: ctx.seeded.schoolId });
  assert.equal(s.status, 200);
  cookie = s.cookie;
});

after(async () => {
  await closeServer();
});

const SID = () => new mongoose.Types.ObjectId(ctx.seeded.schoolId);

async function clearCards() {
  const { ReportCard } = require('../src/models');
  await ReportCard.deleteMany({});
}

beforeEach(clearCards);

// ---------- pure decoration ----------

test('semester change is a presentation metric and never moves the pass/fail flag', () => {
  const up = decorateSubject({ name: 'Maths', sem1: 50, sem2: 80, average: 65, passMark: 75, passed: false }, 70);
  assert.equal(up.change, 30);
  assert.equal(up.changeDirection, 'up');
  assert.equal(up.passed, false, 'the official pass/fail flag is untouched');
  assert.equal(up.needsAttention, true);

  const down = decorateSubject({ name: 'Art', sem1: 80, sem2: 50, average: 65, passMark: 60, passed: true }, 70);
  assert.equal(down.change, -30);
  assert.equal(down.changeDirection, 'down');
  assert.equal(down.passed, true, 'a decline does not fail a subject that officially passed');

  const flat = decorateSubject({ name: 'Bio', sem1: 60, sem2: 60, average: 60, passMark: 75, passed: false }, 70);
  assert.equal(flat.changeDirection, 'same');

  const oneTerm = decorateSubject({ name: 'Chem', sem1: 55, sem2: null, average: 55, passMark: 75, passed: false }, 70);
  assert.equal(oneTerm.change, null, 'change needs both semesters');
});

test('insights are deterministic and never label the student', () => {
  const subjects = decorateSubjects([
    { name: 'Physics', sem1: 60, sem2: 80, average: 70, passMark: 75, passed: false },
    { name: 'Maths', sem1: 90, sem2: 85, average: 87.5, passMark: 75, passed: true },
    { name: 'Art', sem1: 70, sem2: 70, average: 70, passMark: 75, passed: false }
  ], 75.83);

  const insights = buildInsights(subjects, 75.83);
  const ids = insights.map(i => i.id);
  assert.ok(ids.includes('highest'));
  assert.ok(ids.includes('lowest'));
  assert.ok(ids.includes('improved'));
  assert.ok(ids.includes('failed'));
  assert.ok(insights.every(i => i.source === 'calculated'));
  // No shaming language anywhere.
  assert.ok(!insights.some(i => /weak|incapable|unlikely|fail(ing)? student/i.test(i.text)));
  const highest = insights.find(i => i.id === 'highest');
  assert.match(highest.text, /Maths/);
});

test('with no results the insights say so instead of inventing a subject', () => {
  const insights = buildInsights([], null);
  assert.equal(insights.length, 1);
  assert.equal(insights[0].id, 'no-results');
});

test('subject counts separate passed, failed and still-pending rows', () => {
  const counts = summaryCounts([
    { passed: true }, { passed: false }, { passed: null }, { passed: true }
  ]);
  assert.deepEqual(counts, { passed: 2, failed: 1, pending: 1, total: 4 });
});

test('template normalisation keeps defaults and rejects an unknown paper size', () => {
  const t = normalizeTemplate({ showRank: false, paperSize: 'A5', title: 'My Report' });
  assert.equal(t.showRank, false);
  assert.equal(t.showInsights, true, 'a new section defaults to visible');
  assert.equal(t.paperSize, 'a4', 'an unsupported size falls back to a4');
  assert.equal(t.title, 'My Report');
  assert.equal(DEFAULT_TEMPLATE.showVerification, true);
});

test('a report reference round-trips through its card id and rejects anything else', () => {
  const id = new mongoose.Types.ObjectId();
  const ref = reportReference({ _id: id });
  assert.equal(ref, `RC-${String(id).toUpperCase()}`);
  assert.equal(referenceToId(ref), String(id).toUpperCase());
  assert.equal(referenceToId('RC-nothex'), null);
  assert.equal(referenceToId('random'), null);
});

// ---------- HTTP surface ----------

async function makeCard(overrides = {}) {
  const { ReportCard } = require('../src/models');
  return ReportCard.create({
    schoolId: SID(),
    studentId: ctx.seeded.studentId,
    studentName: 'Test Student',
    grade: 11,
    section: 'A',
    academicYear: '2025/26',
    subjects: [
      { name: 'Physics', sem1: 60, sem2: 80, average: 70, passMark: 75, passed: false },
      { name: 'Maths', sem1: 90, sem2: 85, average: 87.5, passMark: 75, passed: true }
    ],
    overallAverage: 78.75,
    eesAverage: 70,
    evaluationAverage: 70,
    rank: 2,
    result: 'Failed',
    attendance: { present: 20, absent: 2, late: 1, excused: 1, grantedLeave: 0, approvedAbsence: 0, total: 24, rate: 92 },
    status: 'published',
    publishedAt: new Date(),
    publishedByName: 'Coordinator',
    ...overrides
  });
}

test('a staff view of a card carries a presentation with reference, summary and insights', async () => {
  const card = await makeCard();
  const d = await login('director', { schoolId: ctx.seeded.schoolId });
  const res = await request('GET', `/api/report-cards/${card._id}`, { cookie: d.cookie });
  assert.equal(res.status, 200);
  const p = res.data.presentation;
  assert.equal(p.meta.reference, `RC-${String(card._id).toUpperCase()}`);
  assert.equal(p.meta.status, 'published');
  assert.equal(p.summary.subjectsFailed, 1);
  assert.equal(p.summary.subjectsPassed, 1);
  assert.equal(p.summary.totalAverage.value, 78.75, 'the stored official average is shown verbatim');
  assert.ok(p.insights.some(i => i.id === 'failed'));
  assert.ok(p.verification.qr, 'a published card gets a verification QR');
  assert.equal(res.data.card.overallAverage, 78.75, 'the raw card is preserved alongside');
});

test('a student only ever sees their own report, and gets a presentation for it', async () => {
  const mine = await makeCard();
  await makeCard({ studentId: 'STU9999', studentName: 'Someone Else' });

  const list = await request('GET', '/api/student/report-cards', { cookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.cards.length, 1, 'only the student\'s own published card is listed');
  assert.ok(list.data.cards[0].presentation, 'the list carries presentations');
  assert.equal(String(list.data.cards[0]._id), String(mine._id));

  const single = await request('GET', `/api/student/report-cards/${mine._id}`, { cookie });
  assert.equal(single.status, 200);
  assert.ok(single.data.presentation);
});

test('a student cannot open another student\'s report by id', async () => {
  const other = await makeCard({ studentId: 'STU9999', studentName: 'Someone Else' });
  const res = await request('GET', `/api/student/report-cards/${other._id}`, { cookie });
  assert.equal(res.status, 404);
});

test('a card from another school is not visible, even by its own id', async () => {
  const { School, ReportCard } = require('../src/models');
  const other = await School.create({ name: 'Other School' });
  const foreign = await ReportCard.create({
    schoolId: other._id, studentId: ctx.seeded.studentId, studentName: 'Foreign',
    grade: 11, section: 'A', subjects: [], status: 'published', publishedAt: new Date()
  });

  const d = await login('director', { schoolId: ctx.seeded.schoolId });
  const res = await request('GET', `/api/report-cards/${foreign._id}`, { cookie: d.cookie });
  assert.equal(res.status, 404, 'school isolation holds');
});

test('public verification confirms a published report and reveals no record', async () => {
  const card = await makeCard();
  const ref = `RC-${String(card._id).toUpperCase()}`;
  const res = await request('GET', `/api/report-cards/verify/${ref}`, {});
  assert.equal(res.status, 200);
  assert.equal(res.data.valid, true);
  assert.equal(res.data.official, true);
  assert.equal(res.data.schoolName, 'Test High School');
  assert.equal(res.data.studentName, 'Test Student');
  assert.equal(res.data.subjects, undefined, 'no subject marks are exposed');
  assert.equal(res.data.overallAverage, undefined, 'no averages are exposed');
  assert.equal(res.data.attendance, undefined);
});

test('an unpublished report does not verify as official', async () => {
  const card = await makeCard({ status: 'draft', publishedAt: null });
  const ref = `RC-${String(card._id).toUpperCase()}`;
  const res = await request('GET', `/api/report-cards/verify/${ref}`, {});
  assert.equal(res.status, 200);
  assert.equal(res.data.valid, false);
  assert.equal(res.data.studentName, undefined, 'a draft reveals nothing');
});

test('an unknown or forged reference is rejected', async () => {
  const res = await request('GET', '/api/report-cards/verify/RC-DEADBEEF0000000000000000', {});
  assert.equal(res.status, 404);
  assert.equal(res.data.valid, false);
});

test('print settings persist the new sections and paper size', async () => {
  const d = await login('director', { schoolId: ctx.seeded.schoolId });
  const put = await request('PUT', '/api/report-cards/template', {
    cookie: d.cookie,
    body: { showLogo: true, showInsights: false, showComments: true, paperSize: 'letter', title: 'Term Report' }
  });
  assert.equal(put.status, 200);
  assert.equal(put.data.template.showInsights, false);
  assert.equal(put.data.template.paperSize, 'letter');

  const get = await request('GET', '/api/report-cards/template', { cookie: d.cookie });
  assert.equal(get.data.template.showInsights, false);
  assert.equal(get.data.template.showComments, true);
  assert.equal(get.data.template.title, 'Term Report');
});

test('subject teacher comments can be recorded and appear in the presentation', async () => {
  const card = await makeCard();
  const d = await login('director', { schoolId: ctx.seeded.schoolId });
  const patch = await request('PATCH', `/api/report-cards/${card._id}`, {
    cookie: d.cookie,
    body: { subjectTeacherComments: [{ subjectName: 'Physics', comment: 'Steady improvement.' }] }
  });
  assert.equal(patch.status, 200);
  assert.equal(patch.data.card.subjectTeacherComments.length, 1);
  assert.equal(patch.data.card.subjectTeacherComments[0].authorName, 'Test Director');

  const res = await request('GET', `/api/report-cards/${card._id}`, { cookie: d.cookie });
  assert.equal(res.data.presentation.comments.subjectTeacher[0].comment, 'Steady improvement.');
});

test('only the coordinator or director may publish', async () => {
  const card = await makeCard({ status: 'draft', publishedAt: null });
  const t = await login('teacher', { schoolId: ctx.seeded.schoolId });
  const res = await request('POST', `/api/report-cards/${card._id}/publish`, { cookie: t.cookie });
  assert.equal(res.status, 403);

  const d = await login('director', { schoolId: ctx.seeded.schoolId });
  const ok = await request('POST', `/api/report-cards/${card._id}/publish`, { cookie: d.cookie });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.card.status, 'published');
});
