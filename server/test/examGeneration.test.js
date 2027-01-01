const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  buildExamQuestionPrompt,
  examTopics,
  normalizeGeneratedExamQuestions
} = require('../src/services/ai');

// ---------------------------------------------------------------------------
// Prompt building
// ---------------------------------------------------------------------------

test('examTopics splits, trims and de-duplicates comma-separated topics', () => {
  assert.deepEqual(
    examTopics(' photosynthesis,  Respiration ,, photosynthesis ,Stomata '),
    ['photosynthesis', 'Respiration', 'Stomata']
  );
  assert.deepEqual(examTopics(['Cell division', ' cell division ', 'Osmosis']), ['Cell division', 'Osmosis']);
  assert.deepEqual(examTopics(''), []);
  assert.deepEqual(examTopics(null), []);
});

test('examTopics caps the list so a runaway paste cannot fill the prompt', () => {
  const many = Array.from({ length: 20 }, (_, i) => `Topic ${i + 1}`).join(',');
  assert.equal(examTopics(many).length, 12);
});

test('the exam prompt keeps subject, topics, passage and constants separate', () => {
  const prompt = buildExamQuestionPrompt({
    subject: 'Biology',
    grade: 10,
    difficulty: 'hard',
    count: 6,
    topics: 'photosynthesis, respiration',
    focusArea: 'diagram interpretation and numerical problems',
    passage: 'Plants make glucose using light energy.',
    constants: 'g = 9.8 m/s²',
    referenceTitle: 'How plants feed'
  });

  assert.match(prompt, /Subject: Biology/);
  assert.match(prompt, /Grade: 10/);
  assert.match(prompt, /Difficulty: hard/);
  assert.match(prompt, /Write 6 multiple-choice questions/);
  assert.match(prompt, /Topics: photosynthesis, respiration/);
  assert.match(prompt, /Focus area: diagram interpretation and numerical problems/);
  assert.match(prompt, /READING PASSAGE/);
  assert.match(prompt, /Plants make glucose using light energy\./);
  assert.match(prompt, /How plants feed/);
  assert.match(prompt, /CONSTANTS AND FORMULAS/);
  assert.match(prompt, /g = 9\.8 m\/s²/);
  assert.match(prompt, /answerable from the reading passage alone/);
  assert.match(prompt, /exactly 1 correct option/);
  assert.match(prompt, /"correct_index"/);
  assert.match(prompt, /"correct_answer"/);
});

test('the exam prompt clamps the question count and copes with no reference material', () => {
  const tooMany = buildExamQuestionPrompt({ subject: 'Maths', count: 500 });
  assert.match(tooMany, /Write 20 multiple-choice questions/);
  assert.doesNotMatch(tooMany, /READING PASSAGE/);
  assert.doesNotMatch(tooMany, /CONSTANTS AND FORMULAS/);
  assert.doesNotMatch(tooMany, /Topics:/);
  assert.doesNotMatch(tooMany, /Focus area:/);

  const tooFew = buildExamQuestionPrompt({ subject: 'Maths', count: 0 });
  assert.match(tooFew, /Write 5 multiple-choice questions/);
});

test('the exam prompt clips enormous reference material instead of sending it all', () => {
  const prompt = buildExamQuestionPrompt({
    subject: 'History',
    count: 2,
    passage: 'word '.repeat(6000)
  });
  assert.match(prompt, /\[The rest was cut off\.\]/);
  assert.ok(prompt.length < 14000, 'the clipped passage keeps the prompt bounded');
});

// ---------------------------------------------------------------------------
// Response normalizing
// ---------------------------------------------------------------------------

const FOUR_OPTIONS = ['A', 'B', 'C', 'D'];

test('normalizes a plain array of questions and resolves the answer key', () => {
  const rows = normalizeGeneratedExamQuestions([
    { question_text: 'First?', options: FOUR_OPTIONS, correct_answer: 'C', points: 2 },
    { question: 'Second?', options: ['one', 'two', 'three', 'four'], correct_index: '3', points: 99 },
    { questionText: 'Third?', choices: FOUR_OPTIONS, correct: 'B', points: 0 }
  ], 5);

  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], {
    questionText: 'First?',
    options: FOUR_OPTIONS,
    correctAnswer: 'C',
    points: 2
  });
  assert.equal(rows[1].correctAnswer, 'four');
  assert.equal(rows[1].points, 5, 'points are clamped to 5');
  assert.equal(rows[2].correctAnswer, 'B');
  assert.equal(rows[2].points, 1, 'a missing/zero point value becomes 1');
});

test('accepts {questions, answers} and falls back to the parallel answer array', () => {
  const rows = normalizeGeneratedExamQuestions({
    questions: [
      { question_text: 'Q1', options: FOUR_OPTIONS },
      { question_text: 'Q2', options: FOUR_OPTIONS }
    ],
    answers: ['D', 'A']
  }, 5);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].correctAnswer, 'D');
  assert.equal(rows[1].correctAnswer, 'A');
});

test('accepts a differently named wrapper object', () => {
  const rows = normalizeGeneratedExamQuestions({
    items: [{ question_text: 'Wrapped?', options: FOUR_OPTIONS, correct_answer: 'A' }]
  }, 5);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].questionText, 'Wrapped?');
});

test('drops unsafe rows: bad option count, duplicate options, ambiguous answers and repeats', () => {
  const rows = normalizeGeneratedExamQuestions([
    { question_text: 'Three options', options: ['a', 'b', 'c'], correct_answer: 'a' },
    { question_text: 'Duplicate options', options: ['same', 'same', 'x', 'y'], correct_answer: 'same' },
    { question_text: 'Unmatchable', options: FOUR_OPTIONS, correct_answer: 'Quantum chromodynamics' },
    { question_text: 'Out of range index', options: FOUR_OPTIONS, correct_index: 7 },
    { question_text: 'Keep me', options: FOUR_OPTIONS, correct_answer: 'A' },
    { question_text: ' keep   ME ', options: FOUR_OPTIONS, correct_answer: 'B' },
    { question_text: '', options: FOUR_OPTIONS, correct_answer: 'A' }
  ], 5);

  assert.deepEqual(rows.map((r) => r.questionText), ['Keep me']);
});

test('an explicit correct_index wins over a contradicting answer text', () => {
  const rows = normalizeGeneratedExamQuestions([
    { question_text: 'Pick two', options: ['one', 'two', 'three', 'four'], correct_index: 1, correct_answer: 'four' }
  ], 5);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].correctAnswer, 'two');
});

test('caps the result at the requested count and handles junk input', () => {
  const rows = normalizeGeneratedExamQuestions([
    { question_text: 'One', options: FOUR_OPTIONS, correct_answer: 'A' },
    { question_text: 'Two', options: FOUR_OPTIONS, correct_answer: 'A' },
    { question_text: 'Three', options: FOUR_OPTIONS, correct_answer: 'A' }
  ], 2);
  assert.equal(rows.length, 2);

  assert.deepEqual(normalizeGeneratedExamQuestions(null, 5), []);
  assert.deepEqual(normalizeGeneratedExamQuestions('not json', 5), []);
  assert.deepEqual(normalizeGeneratedExamQuestions({ questions: 'nope' }, 5), []);
});

// ---------------------------------------------------------------------------
// generateMCQQuestions against a stubbed HTTP layer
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
      require.cache[axiosPath] = realAxios
        ? { id: axiosPath, filename: axiosPath, loaded: true, exports: realAxios, paths: [] }
        : undefined;
      delete require.cache[aiPath];
      if (realAi) require.cache[aiPath] = realAi;
    }
  };
}

test('generateMCQQuestions sends the prompt and stores a verified answer key', async () => {
  const payload = JSON.stringify({
    questions: [
      {
        question_text: 'According to the passage, what do plants absorb?',
        options: ['Oxygen', 'Carbon dioxide', 'Nitrogen', 'Hydrogen'],
        correct_index: 1,
        points: 2
      },
      {
        question_text: 'Which value is given in the constants sheet?',
        options: ['g = 8.9', 'g = 9.8', 'g = 10.8', 'g = 11.8'],
        correct_answer: 'g = 9.8',
        points: 1
      }
    ],
    answers: ['Carbon dioxide', 'g = 9.8']
  });

  let sentBody = null;
  const { ai, restore } = loadAiWithStubbedAxios({
    post: async (url, body) => {
      sentBody = body;
      return { data: { response: payload } };
    }
  });

  try {
    const questions = await ai.generateMCQQuestions({
      subject: 'Biology',
      grade: 10,
      difficulty: 'medium',
      count: 2,
      topics: 'photosynthesis, respiration',
      passage: 'Plants absorb carbon dioxide.',
      constants: 'g = 9.8'
    });

    assert.equal(questions.length, 2);
    assert.equal(questions[0].correctAnswer, 'Carbon dioxide');
    assert.equal(questions[1].correctAnswer, 'g = 9.8');

    assert.ok(sentBody, 'the model was called');
    assert.equal(sentBody.stream, false);
    assert.equal(sentBody.think, false, 'thinking is disabled so the token budget goes to JSON');
    assert.equal(sentBody.format, 'json');
    assert.match(sentBody.prompt, /Topics: photosynthesis, respiration/);
    assert.match(sentBody.prompt, /READING PASSAGE/);
    assert.ok(sentBody.options.num_predict > 0);
    assert.equal(sentBody.options.num_ctx, 4096, 'short reference material uses the smaller window');
  } finally {
    restore();
  }
});

test('generateMCQQuestions forwards the stop signal to the model request', async () => {
  let sentConfig = null;
  const { ai, restore } = loadAiWithStubbedAxios({
    post: async (url, body, config) => {
      sentConfig = config;
      return {
        data: {
          response: JSON.stringify([
            { question_text: 'Q?', options: ['a', 'b', 'c', 'd'], correct_answer: 'a' }
          ])
        }
      };
    }
  });

  const controller = new AbortController();
  try {
    await ai.generateMCQQuestions({ subject: 'Biology', count: 1, signal: controller.signal });
    assert.ok(sentConfig, 'the model was called');
    assert.equal(sentConfig.signal, controller.signal, 'Stop can abort the live request');
  } finally {
    restore();
  }
});

test('generateMCQQuestions widens the context window for long reference material', async () => {
  let sentBody = null;
  const { ai, restore } = loadAiWithStubbedAxios({
    post: async (url, body) => {
      sentBody = body;
      return {
        data: {
          response: JSON.stringify([
            { question_text: 'Q?', options: ['a', 'b', 'c', 'd'], correct_answer: 'a' }
          ])
        }
      };
    }
  });

  try {
    await ai.generateMCQQuestions({
      subject: 'Biology', count: 1, passage: 'p'.repeat(5000)
    });
    assert.equal(sentBody.options.num_ctx, 16384);
  } finally {
    restore();
  }
});

test('generateMCQQuestions throws instead of returning an empty paper', async () => {
  const { ai, restore } = loadAiWithStubbedAxios({
    post: async () => ({ data: { response: 'I cannot help with that.' } })
  });

  try {
    await assert.rejects(
      () => ai.generateMCQQuestions({ subject: 'Biology', count: 3 }),
      /no usable questions/i
    );
  } finally {
    restore();
  }
});

test('generateMCQQuestions surfaces provider failures', async () => {
  const { ai, restore } = loadAiWithStubbedAxios({
    post: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:11434'); }
  });

  try {
    await assert.rejects(
      () => ai.generateMCQQuestions({ subject: 'Biology', count: 3 }),
      /ECONNREFUSED|AI model|could not/i
    );
  } finally {
    restore();
  }
});
