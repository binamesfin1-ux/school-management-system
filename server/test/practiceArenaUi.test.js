const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The repository has no browser harness, so these lock the design contract at
// the source level: every required state and control must stay present in the
// Practice Arena page/player instead of silently regressing when someone edits
// the JSX or the stylesheet.
function read(relativePath) {
  return fs.readFileSync(path.join(__dirname, '..', '..', relativePath), 'utf8');
}

test('Practice Arena exposes every real AI connection state', () => {
  const page = read('client/src/pages/student/PracticeQuiz.jsx');
  for (const state of [
    'Connecting…',
    'Connected',
    'Model unavailable',
    'Temporarily unavailable',
    'Request failed'
  ]) {
    assert.ok(page.includes(state), `missing AI state: ${state}`);
  }
  assert.match(page, /refreshStatus/, 'the status card must offer a real recheck');
  assert.ok(page.includes('Assigned to me'));
  assert.ok(page.includes('Self-test with AI'));
});

test('Practice Arena has useful empty, generating and failure states', () => {
  const page = read('client/src/pages/student/PracticeQuiz.jsx');
  assert.ok(page.includes('Your practice journey starts here'));
  assert.ok(page.includes('BnexusAI is writing your questions'));
  assert.ok(page.includes('Generation failed'));
  assert.ok(page.includes('No quizzes match those filters'));
  assert.ok(page.includes('No weak topic stands out yet'));
  assert.ok(page.includes('No assigned practice yet') || read('client/src/components/student/AssignedQuizzes.jsx').includes('No assigned practice yet'));
});

test('the player has timer, autosave, navigator and confirmation controls', () => {
  const player = read('client/src/components/practice/QuizPlayer.jsx');
  assert.ok(player.includes('timeLimitSeconds'));
  assert.ok(player.includes('Saving…'));
  assert.ok(player.includes('Save failed'));
  assert.ok(player.includes('Question navigator'));
  assert.ok(player.includes('Review & submit'));
  assert.ok(player.includes('Submit this practice quiz?'));
  assert.ok(player.includes('role="progressbar"'));
  assert.ok(player.includes('aria-pressed'));
});

test('Practice Arena stays responsive, themed and reduced-motion aware', () => {
  const css = read('client/src/pages/student/practiceQuiz.css');
  assert.ok(css.includes('@media (max-width: 720px)'));
  assert.ok(css.includes('prefers-reduced-motion'));
  assert.ok(css.includes('--card-bg'));
  assert.ok(css.includes('overflow-wrap: anywhere'));
  assert.ok(css.includes('.pa-insights'));
  assert.ok(css.includes('.pa-history-toolbar'));
});
