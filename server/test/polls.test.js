const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');
const {
  Poll, PollVote, Student, Admin, School, Notification
} = require('../src/models');

// Student Polls & Voice Center API coverage.
//
// Everything runs through the real HTTP routes the browser uses. The tests focus
// on the rules that matter for a school poll: audience eligibility is decided
// from the signed-in student, drafts are invisible, votes cannot be cast outside
// the opening window, a vote belongs to the session that cast it, anonymous polls
// never echo the member's own choice, and results only appear once the configured
// rule allows them.

let ctx;
let director;
let student;
let sectionB;
let grade10;
const schoolId = () => ctx.seeded.schoolId;

const FUTURE = () => new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
const LATER = () => new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
const PAST = () => new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

function loginAs(username, password) {
  return request('POST', '/api/auth/login', {
    body: { schoolId: schoolId(), username, password }
  });
}

async function makeStudent({ studentId, grade, section, stream = '' }) {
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

async function createPoll(overrides = {}) {
  const res = await request('POST', '/api/polls', {
    cookie: director.cookie,
    body: {
      title: 'Library improvements',
      description: 'Tell us what to prioritise next term.',
      category: 'Facilities',
      options: ['More books', 'More seating', 'Longer hours'],
      multiple: false,
      openingDate: null,
      closingDate: FUTURE(),
      gradeLevel: 11,
      section: 'A',
      stream: '',
      anonymous: false,
      allowVoteChange: true,
      resultsPolicy: 'always',
      status: 'open',
      ...overrides
    }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.poll;
}

async function list(cookie) {
  const res = await request('GET', '/api/polls', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}

function vote(pollId, choices, cookie) {
  return request('POST', `/api/polls/${pollId}/vote`, { cookie, body: { choices } });
}

function detail(pollId, cookie) {
  return request('GET', `/api/polls/${pollId}`, { cookie });
}

before(async () => {
  ctx = await startServer();
  director = await login('director', { schoolId: schoolId() });
  student = await login('student', { schoolId: schoolId() });
  sectionB = await makeStudent({ studentId: 'STU2002', grade: 11, section: 'B' });
  grade10 = await makeStudent({ studentId: 'STU3003', grade: 10, section: 'A' });
});

beforeEach(async () => {
  await Poll.deleteMany({});
  await PollVote.deleteMany({});
  await Notification.deleteMany({});
});

after(async () => { await closeServer(); });

test('the member list starts empty and reports the signed-in student context', async () => {
  const data = await list(student.cookie);
  assert.deepEqual(data.polls, []);
  assert.equal(data.context.grade, 11);
  assert.equal(data.context.section, 'A');
  assert.equal(data.context.studentId, 'STU1001');
});

test('students only receive published polls that match their grade and section', async () => {
  await createPoll({ title: 'Section A only', gradeLevel: 11, section: 'A' });
  await createPoll({ title: 'Section B only', gradeLevel: 11, section: 'B' });
  await createPoll({ title: 'Grade 10 only', gradeLevel: 10, section: 'A' });
  await createPoll({ title: 'Everyone', gradeLevel: null, section: '' });

  const mine = (await list(student.cookie)).polls.map(p => p.title);
  assert.ok(mine.includes('Section A only'));
  assert.ok(mine.includes('Everyone'));
  assert.ok(!mine.includes('Section B only'));
  assert.ok(!mine.includes('Grade 10 only'));

  const theirs = (await list(sectionB.cookie)).polls.map(p => p.title);
  assert.ok(theirs.includes('Section B only'));
  assert.ok(!theirs.includes('Section A only'));

  const ten = (await list(grade10.cookie)).polls.map(p => p.title);
  assert.ok(ten.includes('Grade 10 only'));
  assert.ok(!ten.includes('Section A only'));
});

test('drafts stay hidden from students but remain visible and publishable for staff', async () => {
  const draft = await createPoll({ title: 'Not ready yet', status: 'draft' });
  assert.equal(draft.state, 'draft');

  const mine = await list(student.cookie);
  assert.equal(mine.polls.some(p => p._id === draft._id), false);
  assert.equal((await detail(draft._id, student.cookie)).status, 404);

  const staff = await list(director.cookie);
  const found = staff.polls.find(p => p._id === draft._id);
  assert.ok(found);
  assert.equal(found.state, 'draft');

  const published = await request('POST', `/api/polls/${draft._id}/publish`, { cookie: director.cookie });
  assert.equal(published.status, 200, JSON.stringify(published.data));
  assert.equal(published.data.poll.state, 'open');
  assert.ok((await list(student.cookie)).polls.some(p => p._id === draft._id));
});

test('a poll with a future opening time is visible but cannot be voted on yet', async () => {
  const poll = await createPoll({
    openingDate: FUTURE(),
    closingDate: LATER(),
    resultsPolicy: 'after_close'
  });

  let view = (await list(student.cookie)).polls.find(p => p._id === poll._id);
  assert.equal(view.state, 'upcoming');
  assert.equal(view.canVote, false);
  assert.equal(view.resultsAvailable, false);

  const blocked = await vote(poll._id, 0, student.cookie);
  assert.equal(blocked.status, 400);

  // Opening the poll is a real server-side change, not a client flag.
  await Poll.updateOne({ _id: poll._id }, { $set: { openingDate: PAST() } });
  view = (await list(student.cookie)).polls.find(p => p._id === poll._id);
  assert.equal(view.state, 'open');
  assert.equal(view.canVote, true);

  const accepted = await vote(poll._id, 0, student.cookie);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.equal(accepted.data.poll.hasVoted, true);
});

test('a closed poll rejects votes and withholds results that are not yet released', async () => {
  const poll = await createPoll({
    resultsPolicy: 'scheduled',
    resultsReleaseAt: FUTURE()
  });
  // The API refuses to create a poll whose closing time already passed, so
  // simulate a poll that closed while the school was using it.
  await Poll.updateOne({ _id: poll._id }, { $set: { closingDate: new Date(PAST()) } });

  const view = (await list(student.cookie)).polls.find(p => p._id === poll._id);
  assert.equal(view.state, 'closed');
  assert.equal(view.resultsAvailable, false);
  assert.equal(view.voteCounts, null);
  assert.equal(view.totalVotes, null);

  const blocked = await vote(poll._id, 0, student.cookie);
  assert.equal(blocked.status, 400);
});

test('a single-choice vote is recorded once and can be changed when allowed', async () => {
  const poll = await createPoll();

  const first = await vote(poll._id, 0, student.cookie);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.deepEqual(first.data.poll.myVote, [0]);
  assert.equal(first.data.poll.totalVotes, 1);
  assert.deepEqual(first.data.poll.voteCounts, [1, 0, 0]);

  const second = await vote(poll._id, 2, student.cookie);
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.deepEqual(second.data.poll.myVote, [2]);
  assert.equal(second.data.poll.totalVotes, 1, 'changing an answer must not add a voter');
  assert.deepEqual(second.data.poll.voteCounts, [0, 0, 1]);
  assert.equal(await PollVote.countDocuments({ pollId: poll._id }), 1);
});

test('a poll that disallows changes refuses a second vote and keeps the first', async () => {
  const poll = await createPoll({ allowVoteChange: false });

  assert.equal((await vote(poll._id, 0, student.cookie)).status, 200);
  const second = await vote(poll._id, 1, student.cookie);
  assert.equal(second.status, 409);

  const row = await PollVote.findOne({
    pollId: poll._id, voterType: 'student', voterId: 'STU1001'
  });
  assert.deepEqual(row.choices, [0]);
});

test('multiple-choice polls accept several options and reject malformed selections', async () => {
  const poll = await createPoll({ multiple: true });

  assert.equal((await vote(poll._id, [9], student.cookie)).status, 400);
  assert.equal((await vote(poll._id, [null], student.cookie)).status, 400);
  assert.equal((await vote(poll._id, [''], student.cookie)).status, 400);
  assert.equal((await vote(poll._id, [0, 0], student.cookie)).status, 400);
  assert.equal((await vote(poll._id, [], student.cookie)).status, 400);

  const single = await createPoll({ title: 'Single choice', multiple: false });
  assert.equal((await vote(single._id, [0, 1], student.cookie)).status, 400);

  const accepted = await vote(poll._id, [0, 2], student.cookie);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.equal(accepted.data.poll.totalSelections, 2);
  assert.deepEqual(accepted.data.poll.voteCounts, [1, 0, 1]);
});

test('anonymous polls hide the member\'s own choice while still recording participation', async () => {
  const poll = await createPoll({ anonymous: true });

  const res = await vote(poll._id, 1, student.cookie);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.poll.anonymous, true);
  assert.equal(res.data.poll.hasVoted, true);
  assert.equal(res.data.poll.myVote, null);
  assert.equal(res.data.poll.totalVotes, 1);
  assert.deepEqual(res.data.poll.voteCounts, [0, 1, 0]);

  const mine = (await list(student.cookie)).polls.find(p => p._id === poll._id);
  assert.equal(mine.hasVoted, true);
  assert.equal(mine.myVote, null);

  const own = await request('GET', `/api/polls/my-vote/${poll._id}`, { cookie: student.cookie });
  assert.equal(own.status, 200);
  assert.equal(own.data.voted, true);
  assert.equal(own.data.vote, null);

  // A second anonymous vote is refused even though the poll allows changes, so
  // a member can never overwrite their private answer by guessing.
  const again = await vote(poll._id, 2, student.cookie);
  assert.equal(again.status, 409);
  assert.equal(await PollVote.countDocuments({ pollId: poll._id }), 1);
});

test('results release rules are enforced on the server', async () => {
  const afterVote = await createPoll({ title: 'After vote', resultsPolicy: 'after_vote' });
  let view = (await list(student.cookie)).polls.find(p => p._id === afterVote._id);
  assert.equal(view.resultsAvailable, false);
  assert.equal(view.voteCounts, null);

  await vote(afterVote._id, 0, student.cookie);
  view = (await list(student.cookie)).polls.find(p => p._id === afterVote._id);
  assert.equal(view.resultsAvailable, true);
  assert.deepEqual(view.voteCounts, [1, 0, 0]);

  const afterClose = await createPoll({ title: 'After close', resultsPolicy: 'after_close' });
  view = (await list(student.cookie)).polls.find(p => p._id === afterClose._id);
  assert.equal(view.resultsAvailable, false);

  const closed = await request('POST', `/api/polls/${afterClose._id}/close`, { cookie: director.cookie });
  assert.equal(closed.status, 200);
  view = (await list(student.cookie)).polls.find(p => p._id === afterClose._id);
  assert.equal(view.resultsAvailable, true);

  const scheduled = await createPoll({
    title: 'Scheduled', resultsPolicy: 'scheduled', resultsReleaseAt: FUTURE()
  });
  view = (await list(student.cookie)).polls.find(p => p._id === scheduled._id);
  assert.equal(view.resultsAvailable, false);

  await Poll.updateOne({ _id: scheduled._id }, { $set: { resultsReleaseAt: PAST() } });
  view = (await list(student.cookie)).polls.find(p => p._id === scheduled._id);
  assert.equal(view.resultsAvailable, true);
});

test('vote ownership is taken from the session, not from request body values', async () => {
  const poll = await createPoll({ gradeLevel: 11, section: '' });

  const first = await vote(poll._id, 0, student.cookie);
  assert.equal(first.status, 200);
  const other = await vote(poll._id, 2, sectionB.cookie);
  assert.equal(other.status, 200);

  const mine = (await list(student.cookie)).polls.find(p => p._id === poll._id);
  const theirs = (await list(sectionB.cookie)).polls.find(p => p._id === poll._id);
  assert.deepEqual(mine.myVote, [0]);
  assert.deepEqual(theirs.myVote, [2]);
  assert.equal(mine.totalVotes, 2);
  assert.deepEqual(mine.voteCounts, [1, 0, 1]);

  // A grade 10 student is not in the audience and cannot reach the poll, even
  // while trying to name another student in the body.
  const spoof = await request('POST', `/api/polls/${poll._id}/vote`, {
    cookie: grade10.cookie,
    body: { choices: 1, voterId: 'STU1001' }
  });
  assert.equal(spoof.status, 404);

  const unauth = await request('GET', '/api/polls');
  assert.equal(unauth.status, 401);
});

test('publishing a draft notifies the eligible audience', async () => {
  const draft = await createPoll({
    title: 'Notify me', status: 'draft', gradeLevel: 11, section: 'A'
  });
  assert.equal(await Notification.countDocuments({
    recipientId: 'STU1001', title: 'New school poll'
  }), 0);

  const published = await request('POST', `/api/polls/${draft._id}/publish`, { cookie: director.cookie });
  assert.equal(published.status, 200);
  assert.ok(await Notification.countDocuments({
    recipientId: 'STU1001', title: 'New school poll'
  }) > 0);
});

test('staff can close and delete a poll and deletion removes its votes', async () => {
  const poll = await createPoll();
  assert.equal((await vote(poll._id, 0, student.cookie)).status, 200);

  const closed = await request('POST', `/api/polls/${poll._id}/close`, { cookie: director.cookie });
  assert.equal(closed.status, 200);
  assert.equal(closed.data.poll.state, 'closed');
  assert.ok(closed.data.poll.closedAt);

  const removed = await request('DELETE', `/api/polls/${poll._id}`, { cookie: director.cookie });
  assert.equal(removed.status, 200);
  assert.equal(await Poll.countDocuments({ _id: poll._id }), 0);
  assert.equal(await PollVote.countDocuments({ pollId: poll._id }), 0);
});

test('poll creation validates titles, options, dates, audience and result rules', async () => {
  const cases = [
    { title: '', options: ['A', 'B'] },
    { title: 'One option', options: ['Only'] },
    { title: 'Duplicates', options: ['Same', 'same'] },
    { title: 'Bad grade', options: ['A', 'B'], gradeLevel: 13 },
    { title: 'Bad dates', options: ['A', 'B'], openingDate: LATER(), closingDate: FUTURE() },
    { title: 'Past closing', options: ['A', 'B'], closingDate: PAST() },
    { title: 'Bad policy', options: ['A', 'B'], resultsPolicy: 'whenever' },
    { title: 'Missing release', options: ['A', 'B'], resultsPolicy: 'scheduled' },
    { title: 'Past release', options: ['A', 'B'], resultsPolicy: 'scheduled', resultsReleaseAt: PAST() }
  ];
  for (const body of cases) {
    const res = await request('POST', '/api/polls', { cookie: director.cookie, body });
    assert.equal(res.status, 400, `${body.title} returned ${res.status}`);
  }
});

test('schools cannot see or affect each other\'s polls', async () => {
  const otherSchool = await School.create({ name: 'Other School' });
  await Admin.create({
    schoolId: otherSchool._id,
    username: 'director',
    fullName: 'Other Director',
    passwordHash: await bcrypt.hash('other123', 10),
    role: 'admin'
  });
  await Student.create({
    schoolId: otherSchool._id,
    studentId: 'OTH2001',
    firstName: 'Other',
    lastName: 'Student',
    grade: 11,
    section: 'A',
    passwordHash: await bcrypt.hash('other123', 10),
    mustChangePassword: false
  });

  const adminLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: String(otherSchool._id), username: 'director', password: 'other123' }
  });
  assert.equal(adminLogin.status, 200, JSON.stringify(adminLogin.data));
  const studentLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: String(otherSchool._id), username: 'OTH2001', password: 'other123' }
  });
  assert.equal(studentLogin.status, 200, JSON.stringify(studentLogin.data));

  const created = await request('POST', '/api/polls', {
    cookie: adminLogin.cookie,
    body: {
      title: 'Other school poll',
      options: ['A', 'B'],
      gradeLevel: 11,
      section: 'A',
      closingDate: FUTURE(),
      status: 'open'
    }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));

  assert.ok(!(await list(student.cookie)).polls.some(p => p.title === 'Other school poll'));
  assert.ok(!(await list(director.cookie)).polls.some(p => p.title === 'Other school poll'));
  assert.ok((await list(studentLogin.cookie)).polls.some(p => p.title === 'Other school poll'));
});
