const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchCorrectAnswer, checkIdentityOverride } = require('../src/services/ai');
const { BNEXUS_SELF } = require('../src/services/bnexusIdentity');
const { isStaleGeneration, STALE_GENERATION_MS } = require('../src/services/staleJobs');

// These are the guardrails behind two review findings: an exam MCQ answer key must
// never silently fall back to the first option, and a background generation left
// "generating" by a restart must be recognised as dead.

test('matchCorrectAnswer returns the exact option text', () => {
  const options = ['Mercury', 'Venus', 'Earth', 'Mars'];
  assert.equal(matchCorrectAnswer('Venus', options), 'Venus');
  assert.equal(matchCorrectAnswer('  venus ', options), 'Venus');
});

test('matchCorrectAnswer maps letters, in several shapes', () => {
  const options = ['Mercury', 'Venus', 'Earth', 'Mars'];
  assert.equal(matchCorrectAnswer('B', options), 'Venus');
  assert.equal(matchCorrectAnswer('b', options), 'Venus');
  assert.equal(matchCorrectAnswer('B)', options), 'Venus');
  assert.equal(matchCorrectAnswer('(C)', options), 'Earth');
  assert.equal(matchCorrectAnswer('Option D', options), 'Mars');
});

test('matchCorrectAnswer matches on case/space-insensitive substring', () => {
  const options = ['the Sun', 'the Moon', 'the Earth', 'the Stars'];
  // Collapsed whitespace still matches exactly.
  assert.equal(matchCorrectAnswer('the   moon', options), 'the Moon');
  // A partial answer matches the one option that contains it.
  assert.equal(matchCorrectAnswer('Stars', options), 'the Stars');
});

test('matchCorrectAnswer never guesses a key it cannot match', () => {
  const options = ['Mercury', 'Venus', 'Earth', 'Mars'];
  assert.equal(matchCorrectAnswer('Pluto', options), null);
  assert.equal(matchCorrectAnswer('', options), null);
  assert.equal(matchCorrectAnswer(null, options), null);
  assert.equal(matchCorrectAnswer('Earth', []), null);
  // A short answer must not fuzzy-match a longer option by coincidence.
  assert.equal(matchCorrectAnswer('on', ['on', 'of']), 'on');
});

test('identity answers never credit a third-party company', () => {
  const questions = [
    'Who created you?',
    'who developed you?',
    'What company made you?',
    'Who owns you?',
    'Are you ChatGPT?',
    'were you developed by OpenAI?',
    'what model are you?'
  ];
  for (const q of questions) {
    const a = checkIdentityOverride(q);
    assert.ok(a, `expected an identity answer for: ${q}`);
    assert.match(a, /Biniam Mesfin|BnexusAI/);
    assert.doesNotMatch(a, /openai|microsoft|google/i, `identity must not credit a company for: ${q}`);
  }
});

test('the BnexusAI self-concept names its maker and forbids corporate attribution', () => {
  assert.match(BNEXUS_SELF, /Biniam Mesfin/);
  assert.match(BNEXUS_SELF, /resident intelligence/i);
  assert.match(BNEXUS_SELF, /Microsoft/);
  assert.match(BNEXUS_SELF, /not ChatGPT/i);
});

test('isStaleGeneration only flags jobs older than the window', () => {
  const now = Date.now();
  assert.equal(isStaleGeneration(new Date(now - 1000), now), false);
  assert.equal(isStaleGeneration(new Date(now - STALE_GENERATION_MS - 1), now), true);
  assert.equal(isStaleGeneration(new Date(now - (STALE_GENERATION_MS - 1000)), now), false);
});

test('isStaleGeneration treats a missing timestamp as stale', () => {
  assert.equal(isStaleGeneration(null), true);
  assert.equal(isStaleGeneration(undefined), true);
  assert.equal(isStaleGeneration('not-a-date'), true);
});
