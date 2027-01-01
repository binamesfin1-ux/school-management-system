const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');

// ---------------------------------------------------------------------------
// Pure generation logic
//
// generatePracticeQuiz() talks to the model over axios. Rather than requiring a
// running Ollama in the test suite, axios is replaced in the require cache and
// the AI module is re-required, so these tests drive the real parsing and
// normalizing code against exactly the malformed shapes real models produce.
// ---------------------------------------------------------------------------

function loadAiWithStubbedAxios(respond) {
  const axiosPath = require.resolve('axios');
  const aiPath = require.resolve('../src/services/ai');
  const realAxios = require(axiosPath);
  const realAi = require.cache[aiPath];

  require.cache[axiosPath] = {
    id: axiosPath, filename: axiosPath, loaded: true, exports: respond, paths: []
  };
  delete require.cache[aiPath];
  const ai = require(aiPath);

  return {
    ai,
    restore() {
      require.cache[axiosPath] = realAxios ? { id: axiosPath, filename: axiosPath, loaded: true, exports: realAxios, paths: [] } : undefined;
      delete require.cache[aiPath];
      if (realAi) require.cache[aiPath] = realAi;
    }
  };
}

function stubbedAxios(responseText) {
  return { post: async () => ({ data: { response: responseText } }) };
}

test('practice quiz normalizes option count, answer letters, duplicates and short option lists', async () => {
  // A deliberately messy response: a 5-option question, a letter answer, an
  // option-text answer, a duplicate, a question left with only 3 real options,
  // and a question whose answer matches nothing.
  const messy = JSON.stringify([
    {
      question: 'What is 2 + 2?',
      options: ['3', '4', '5', '6', '7'],
      correct_index: 1,
      explanation: 'Basic addition.'
    },
    {
      question: 'Which gas do plants absorb?',
      options: ['Oxygen', 'Carbon dioxide', 'Nitrogen', 'Hydrogen'],
      correct_answer: 'B'
    },
    {
      question: 'Which gas do plants absorb?',
      options: ['Oxygen', 'Carbon dioxide', 'Nitrogen', 'Hydrogen'],
      correct_answer: 'B'
    },
    {
      question: 'Water boils at sea level at...',
      options: ['50 C', '', '150 C', '100 C'],
      correct_answer: '100 C'
    },
    {
      question: 'A blank is filtered out of a 5-option list',
      options: ['', 'one', 'two', 'three', 'four'],
      correct_answer: 'four'
    },
    {
      question: 'Unanswerable one',
      options: ['a', 'b', 'c', 'd'],
      correct_answer: 'Quantum chromodynamics'
    }
  ]);

  const { ai, restore } = loadAiWithStubbedAxios(stubbedAxios(messy));
  try {
    const questions = await ai.generatePracticeQuiz({
      subject: 'Science', topic: 'Basic facts', difficulty: 'medium', count: 10
    });

    assert.equal(questions.length, 4, 'the duplicate, the 3-option question and the unmatchable answer are dropped');

    // A 5-option list is trimmed to the first four.
    assert.deepEqual(questions[0].options, ['3', '4', '5', '6']);
    assert.equal(questions[0].correctIndex, 1);
    assert.equal(questions[0].explanation, 'Basic addition.');

    // A letter answer resolves to an index.
    assert.equal(questions[1].correctIndex, 1);

    // A blank inside a 5-option list is filtered first, so four remain.
    assert.deepEqual(questions[2].options, ['one', 'two', 'three', 'four']);
    assert.equal(questions[2].correctIndex, 3, 'an option-text answer resolves to its index');

    assert.equal(
      questions.filter(q => q.questionText === 'Which gas do plants absorb?').length,
      1,
      'a duplicate question is only kept once'
    );
  } finally {
    restore();
  }
});

test('practice quiz strips markdown fences and returns [] when there is no JSON', async () => {
  const fenced = loadAiWithStubbedAxios(stubbedAxios(
    'Here you go!\n```json\n[{"question":"Q1","options":["a","b","c","d"],"correct_index":0}]\n```'
  ));
  try {
    const questions = await fenced.ai.generatePracticeQuiz({ subject: 'Math', topic: 'T', count: 3 });
    assert.equal(questions.length, 1);
  } finally {
    fenced.restore();
  }

  const prose = loadAiWithStubbedAxios(stubbedAxios('I am sorry, I cannot help with that.'));
  try {
    const questions = await prose.ai.generatePracticeQuiz({ subject: 'Math', topic: 'T', count: 3 });
    assert.deepEqual(questions, []);
  } finally {
    prose.restore();
  }
});

test('practice quiz asks for more than requested and never returns more than requested', async () => {
  let seenPrompt = '';
  const many = loadAiWithStubbedAxios({ post: async (_url, body) => {
    seenPrompt = body.prompt;
    const rows = Array.from({ length: 12 }, (_, i) => ({
      question: `Q${i}`, options: ['a', 'b', 'c', 'd'], correct_index: 0
    }));
    return { data: { response: JSON.stringify(rows) } };
  } });
  try {
    const questions = await many.ai.generatePracticeQuiz({
      subject: 'Math', topic: 'T', count: 5, gradeLevel: 'Grade 11'
    });
    assert.equal(questions.length, 5, 'never returns more than the student asked for');
    assert.match(seenPrompt, /exactly 8 multiple-choice questions/i, 'over-asks so dropped rows still fill the quiz');
    assert.match(seenPrompt, /Grade level: Grade 11/, 'passes the student grade through to the prompt');
  } finally {
    many.restore();
  }
});

test('practice quiz supports true/false and mixed question styles', async () => {
  let seenPrompt = '';
  const mixed = loadAiWithStubbedAxios({ post: async (_url, body) => {
    seenPrompt = body.prompt;
    return { data: { response: JSON.stringify([
      { type: 'mcq', question: 'Which is a prime?', options: ['4', '6', '7', '9'], correct_index: 2 },
      { type: 'true_false', question: 'Water boils at 100 C at sea level.', options: ['True', 'False'], correct_index: 0 },
      { type: 'true_false', question: 'The sun orbits the earth.', options: ['True', 'False'], correct_answer: 'False' }
    ]) } };
  } });
  try {
    const questions = await mixed.ai.generatePracticeQuiz({
      subject: 'Science', topic: 'Basic facts', count: 3, questionTypes: ['mixed'],
      instructions: 'Use everyday examples.'
    });
    assert.equal(questions.length, 3);
    assert.equal(questions[0].kind, 'mcq');
    assert.equal(questions[1].kind, 'true_false');
    assert.deepEqual(questions[1].options, ['True', 'False']);
    assert.equal(questions[2].correctIndex, 1, 'a word answer resolves inside the true/false pair');
    assert.match(seenPrompt, /alternating multiple-choice and true-or-false/i);
    assert.match(seenPrompt, /Use everyday examples\./);
  } finally {
    mixed.restore();
  }
});

test('a true/false-only request drops multiple-choice rows', async () => {
  const onlyTf = loadAiWithStubbedAxios(stubbedAxios(JSON.stringify([
    { question: 'MCQ row', options: ['a', 'b', 'c', 'd'], correct_index: 0 },
    { type: 'true_false', question: 'Sky is blue.', options: ['True', 'False'], correct_index: 0 }
  ])));
  try {
    const questions = await onlyTf.ai.generatePracticeQuiz({
      subject: 'Science', topic: 'Sky', count: 3, questionTypes: ['true_false']
    });
    assert.equal(questions.length, 1);
    assert.equal(questions[0].kind, 'true_false');
  } finally {
    onlyTf.restore();
  }
});

test('randomized options keep the correct answer attached to its text', async () => {
  const shuffled = loadAiWithStubbedAxios(stubbedAxios(JSON.stringify([
    { question: 'Pick the right one', options: ['wrong', 'right', 'also wrong', 'nope'], correct_index: 1 }
  ])));
  try {
    const questions = await shuffled.ai.generatePracticeQuiz({
      subject: 'Math', topic: 'T', count: 3, randomizeOptions: true
    });
    assert.equal(questions.length, 1);
    assert.equal(questions[0].options[questions[0].correctIndex], 'right');
  } finally {
    shuffled.restore();
  }
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

let ctx;
let student;

before(async () => {
  ctx = await startServer();
  student = await login('student', { schoolId: ctx.seeded.schoolId });
});

after(async () => {
  await closeServer();
});

const { PracticeQuiz } = require('../src/models');

function makeQuiz(overrides = {}) {
  return PracticeQuiz.create({
    schoolId: ctx.seeded.schoolId,
    studentId: ctx.seeded.studentId,
    subject: 'Physics',
    topic: 'Newton Laws',
    difficulty: 'medium',
    questionCount: 2,
    questions: [
      { questionText: 'Force equals mass times what?', options: ['time', 'acceleration', 'velocity', 'momentum'], correctIndex: 1, explanation: 'F = ma.', points: 1 },
      { questionText: 'Which is a vector?', options: ['speed', 'mass', 'velocity', 'weight'], correctIndex: 2, explanation: 'Velocity has direction.', points: 1 }
    ],
    totalPoints: 2,
    status: 'ready',
    ...overrides
  });
}

// A quiz is useless as a self-test if the answers can be read before submitting.
test('the correct answers are withheld until the quiz has been submitted', async () => {
  const quiz = await makeQuiz();
  const res = await request('GET', `/api/quiz/${quiz._id}`, { cookie: student.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  for (const q of res.data.quiz.questions) {
    assert.equal(q.correctIndex, undefined, 'correctIndex must not leak before submission');
    assert.equal(q.explanation, undefined, 'explanation must not leak before submission');
  }
  assert.deepEqual(res.data.quiz.questions[0].options, ['time', 'acceleration', 'velocity', 'momentum']);
});

test('submitting grades the attempt, stores the result, then reveals the answers', async () => {
  const quiz = await makeQuiz();
  const [first, second] = quiz.questions;

  const res = await request('POST', `/api/quiz/${quiz._id}/submit`, {
    cookie: student.cookie,
    body: {
      answers: [
        { questionId: String(first._id), selectedIndex: 1 },
        { questionId: String(second._id), selectedIndex: 0 }
      ]
    }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.quiz.status, 'completed');
  assert.equal(res.data.quiz.score, 1);
  assert.equal(res.data.quiz.totalPoints, 2);
  assert.equal(res.data.quiz.percentage, 50);
  assert.equal(res.data.correct, 1);
  assert.equal(res.data.quiz.questions[0].correctIndex, 1, 'answers are revealed after grading');

  const stored = await PracticeQuiz.findById(quiz._id);
  assert.equal(stored.status, 'completed');
  assert.ok(stored.completedAt, 'completion time is recorded');
  assert.equal(stored.answers.length, 2);
});

test('a skipped or out-of-range answer counts as wrong instead of erroring', async () => {
  const quiz = await makeQuiz();
  const [first, second] = quiz.questions;

  const res = await request('POST', `/api/quiz/${quiz._id}/submit`, {
    cookie: student.cookie,
    // One skipped entirely, one pointing past the end of the option list.
    body: { answers: [{ questionId: String(first._id), selectedIndex: 99 }] }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.quiz.score, 0);
  assert.equal(res.data.quiz.percentage, 0);
  assert.equal(res.data.quiz.answers.length, 2, 'both questions are still recorded as answered');
  assert.equal(res.data.quiz.answers[1].selectedIndex, null);
  assert.ok(second._id);
});

test('a quiz cannot be resubmitted to inflate or overwrite the stored score', async () => {
  const quiz = await makeQuiz();
  const [first] = quiz.questions;
  const good = await request('POST', `/api/quiz/${quiz._id}/submit`, {
    cookie: student.cookie,
    body: { answers: [{ questionId: String(first._id), selectedIndex: 1 }] }
  });
  assert.equal(good.status, 200);

  const again = await request('POST', `/api/quiz/${quiz._id}/submit`, {
    cookie: student.cookie,
    body: { answers: [{ questionId: String(first._id), selectedIndex: 1 }] }
  });
  assert.equal(again.status, 409);
  assert.match(again.data.error, /already been submitted/i);

  const stored = await PracticeQuiz.findById(quiz._id);
  assert.equal(stored.score, 1, 'the original score is untouched');
});

test('submitting is refused while the quiz is still generating or has failed', async () => {
  const generating = await makeQuiz({ status: 'generating', questions: [], totalPoints: 0 });
  const g = await request('POST', `/api/quiz/${generating._id}/submit`, {
    cookie: student.cookie, body: { answers: [] }
  });
  assert.equal(g.status, 409);
  assert.match(g.data.error, /still being generated/i);

  const failed = await makeQuiz({ status: 'failed', error: 'nope', questions: [], totalPoints: 0 });
  const f = await request('POST', `/api/quiz/${failed._id}/submit`, {
    cookie: student.cookie, body: { answers: [] }
  });
  assert.equal(f.status, 409);
  assert.match(f.data.error, /failed to generate/i);
});

test('one student cannot read, submit to, or delete another student quiz', async () => {
  const { Student } = require('../src/models');
  const { signToken } = require('../src/middleware/auth');
  const bcrypt = require('bcryptjs');

  const other = await Student.create({
    schoolId: ctx.seeded.schoolId, studentId: 'STU2001',
    firstName: 'Other', lastName: 'Student', grade: 11, section: 'A',
    passwordHash: await bcrypt.hash('other123', 10), mustChangePassword: false
  });
  const cookie = `token=${signToken({
    portal: 'student', school_id: String(ctx.seeded.schoolId), student_id: other.studentId
  })}`;

  const quiz = await makeQuiz();
  assert.equal((await request('GET', `/api/quiz/${quiz._id}`, { cookie })).status, 404);
  assert.equal((await request('POST', `/api/quiz/${quiz._id}/submit`, { cookie, body: { answers: [] } })).status, 404);
  assert.equal((await request('DELETE', `/api/quiz/${quiz._id}`, { cookie })).status, 404);

  const list = await request('GET', '/api/quiz', { cookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.quizzes.length, 0, 'another student sees none of these quizzes');

  const stillThere = await PracticeQuiz.findById(quiz._id);
  assert.ok(stillThere, 'the quiz was not deleted');
});

test('the quiz list is a summary and carries no answers', async () => {
  await makeQuiz();
  const res = await request('GET', '/api/quiz', { cookie: student.cookie });
  assert.equal(res.status, 200);
  assert.ok(res.data.quizzes.length > 0);
  for (const q of res.data.quizzes) {
    assert.equal(q.questions, undefined, 'the list must not carry question payloads');
    assert.equal(q.answers, undefined);
  }
});

test('the student can delete their own quiz', async () => {
  const quiz = await makeQuiz();
  const res = await request('DELETE', `/api/quiz/${quiz._id}`, { cookie: student.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(await PracticeQuiz.findById(quiz._id), null);
});

test('generating a quiz validates subject, topic, count and difficulty', async () => {
  const bad = [
    [{ subject: '', topic: 'x', count: 5 }, /subject/i],
    [{ subject: 'Math', topic: '   ', count: 5 }, /topic/i],
    [{ subject: 'Math', topic: 'x'.repeat(200), count: 5 }, /120 characters or fewer/i],
    [{ subject: 'Math', topic: 'x', count: 2 }, /between 3 and 20/i],
    [{ subject: 'Math', topic: 'x', count: 50 }, /between 3 and 20/i],
    [{ subject: 'Math', topic: 'x', count: 'many' }, /between 3 and 20/i]
  ];
  for (const [body, pattern] of bad) {
    const res = await request('POST', '/api/quiz/generate', { cookie: student.cookie, body });
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.match(res.data.error, pattern);
  }

  // A valid request with no AI provider reachable must be refused up front
  // rather than creating a quiz that can only fail. Force the health probe
  // offline so this assertion cannot depend on the live provider.
  const http = require('axios');
  const realGet = http.get;
  http.get = async () => { throw new Error('provider offline for test'); };
  try {
    const res = await request('POST', '/api/quiz/generate', {
      cookie: student.cookie,
      body: { subject: 'Math', topic: 'Fractions', count: 5, difficulty: 'easy' }
    });
    assert.equal(res.status, 503, JSON.stringify(res.data));
    assert.equal(res.data.aiOffline, true);
  } finally {
    http.get = realGet;
  }
});

test('an unrecognized difficulty falls back to the medium brief instead of sending an undefined brief', async () => {
  let seenPrompt = '';
  const stubbed = loadAiWithStubbedAxios({ post: async (_url, body) => {
    seenPrompt = body.prompt;
    return { data: { response: '[]' } };
  } });
  try {
    const questions = await generatePracticeQuizFixture(stubbed, 'impossible');
    assert.deepEqual(questions, []);
    assert.match(seenPrompt, /Difficulty: impossible — standard exam questions/, 'the medium brief is used');
    assert.doesNotMatch(seenPrompt, /undefined/, 'an unknown difficulty must not leak "undefined" into the prompt');
  } finally {
    stubbed.restore();
  }
});

async function generatePracticeQuizFixture(stubbed, difficulty) {
  const { generatePracticeQuiz } = require('../src/services/ai');
  return generatePracticeQuiz({ subject: 'Math', topic: 'T', difficulty, count: 3 });
}

test('autosaved answers resume on the next open and never reveal the answer key', async () => {
  const quiz = await makeQuiz();
  const [first] = quiz.questions;
  const save = await request('PATCH', `/api/quiz/${quiz._id}/draft`, {
    cookie: student.cookie,
    body: {
      answers: [{ questionId: String(first._id), selectedIndex: 2 }],
      markedQuestionIds: [String(first._id)]
    }
  });
  assert.equal(save.status, 200, JSON.stringify(save.data));
  assert.ok(save.data.startedAt, 'the first save starts the attempt clock');
  assert.equal(save.data.answeredCount, 1);

  const opened = await request('GET', `/api/quiz/${quiz._id}`, { cookie: student.cookie });
  assert.equal(opened.status, 200);
  assert.equal(opened.data.quiz.draftAnswers[0].selectedIndex, 2);
  assert.deepEqual(opened.data.quiz.markedQuestionIds, [String(first._id)]);
  assert.equal(opened.data.quiz.questions[0].correctIndex, undefined, 'a draft does not unlock answers');
  assert.equal(opened.data.quiz.questions[0].explanation, undefined);

  // An out-of-range index is ignored instead of being stored as a fake answer.
  const bad = await request('PATCH', `/api/quiz/${quiz._id}/draft`, {
    cookie: student.cookie,
    body: { answers: [{ questionId: String(first._id), selectedIndex: 99 }] }
  });
  assert.equal(bad.status, 200);
  assert.equal(bad.data.answeredCount, 0);
});

test('a timed quiz is finalized from the last autosave once the deadline passes', async () => {
  const quiz = await makeQuiz({
    timeLimitSeconds: 60,
    startedAt: new Date(Date.now() - 120000),
    draftAnswers: [{ questionId: 'placeholder', selectedIndex: 0 }]
  });
  const [first] = quiz.questions;
  await PracticeQuiz.updateOne(
    { _id: quiz._id },
    { draftAnswers: [{ questionId: String(first._id), selectedIndex: 1 }] }
  );

  const res = await request('GET', `/api/quiz/${quiz._id}`, { cookie: student.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.quiz.status, 'completed');
  assert.equal(res.data.quiz.score, 1);
  assert.equal(res.data.quiz.percentage, 50);
  assert.equal(res.data.quiz.answers[1].selectedIndex, null, 'unanswered questions are recorded as wrong');
  assert.ok(res.data.quiz.timeSpentSeconds >= 60);
  assert.equal(res.data.quiz.draftAnswers.length, 0, 'the draft is cleared on submission');
});

test('student-facing AI status never exposes server configuration', async () => {
  const quizStatus = await request('GET', '/api/quiz/status', { cookie: student.cookie });
  assert.equal(quizStatus.status, 200);
  assert.equal(typeof quizStatus.data.online, 'boolean');
  assert.equal(typeof quizStatus.data.hasModel, 'boolean');
  assert.doesNotMatch(quizStatus.data.message, /OPENAI_|OLLAMA_|ollama login|API key|pull the model/i);

  const publicStatus = await request('GET', '/api/ai/status', { cookie: student.cookie });
  assert.equal(publicStatus.status, 200);
  assert.equal(typeof publicStatus.data.hasModel, 'boolean');
  assert.doesNotMatch(publicStatus.data.message, /OPENAI_|OLLAMA_|ollama login|API key|pull the model/i);
});

test('quiz routes require a student session', async () => {
  const quiz = await makeQuiz();
  assert.equal((await request('GET', '/api/quiz')).status, 401);
  assert.equal((await request('GET', `/api/quiz/${quiz._id}`)).status, 401);
  assert.equal((await request('PATCH', `/api/quiz/${quiz._id}/draft`, { body: {} })).status, 401);
  assert.equal((await request('POST', '/api/quiz/generate', { body: {} })).status, 401);
  assert.equal((await request('POST', `/api/quiz/${quiz._id}/submit`, { body: {} })).status, 401);
  assert.equal((await request('DELETE', `/api/quiz/${quiz._id}`)).status, 401);
});
