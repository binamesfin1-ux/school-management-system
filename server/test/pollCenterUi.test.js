const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Source-contract tests for the Student Polls & Voice Center.
//
// There is no browser automation harness in this repository, so these assertions
// protect the parts of the interface that are easy to lose in a refactor:
// distinct loading/error/empty/filter states, real navigation and card actions,
// a confirmation step before a vote is submitted, private-result copy that
// matches the server rules, keyboard-visible state, and responsive/reduced-motion
// CSS. The voting and visibility rules themselves are exercised over HTTP in
// polls.test.js.

const root = path.resolve(__dirname, '..', '..');
const page = fs.readFileSync(path.join(root, 'client/src/pages/student/Polls.jsx'), 'utf8');
const utils = fs.readFileSync(path.join(root, 'client/src/pages/student/pollUtils.js'), 'utf8');
const workspace = fs.readFileSync(path.join(root, 'client/src/components/polls/PollWorkspace.jsx'), 'utf8');
const card = fs.readFileSync(path.join(root, 'client/src/components/polls/PollCard.jsx'), 'utf8');
const css = fs.readFileSync(path.join(root, 'client/src/pages/student/polls.css'), 'utf8');
const admin = fs.readFileSync(path.join(root, 'client/src/pages/admin/Polls.jsx'), 'utf8');
const routes = fs.readFileSync(path.join(root, 'server/src/routes/polls.js'), 'utf8');

test('the poll center exposes the complete navigation, search, filters and participation overview', () => {
  for (const label of ['All polls', 'Open', 'Upcoming', 'Voted', 'Results', 'Closed']) {
    assert.ok(utils.includes(`label: '${label}'`), `missing poll view ${label}`);
  }
  for (const label of ['Open polls', 'Awaiting your vote', 'Your participation', 'Results available']) {
    assert.ok(page.includes(label), `missing overview metric ${label}`);
  }
  assert.match(page, /School Polls/);
  assert.match(page, /Your school\. Your voice\./);
  assert.match(page, /One vote per poll/);
  assert.match(page, /Student voice/);
  assert.match(page, /Search polls/);
  assert.match(page, /All categories/);
  assert.match(utils, /Closing in 24 hours/);
  assert.match(utils, /Closing soonest/);
  assert.match(page, /context\?\.grade/);
  assert.match(page, /context\.section/);
  assert.match(page, /context\.stream/);
});

test('loading, error, empty, filtered-empty and no-open-poll states are distinct', () => {
  assert.match(page, /Your voice belongs here\./);
  assert.match(page, /No polls match those filters/);
  assert.match(page, /No polls are open right now/);
  assert.match(page, /Nothing in this view/);
  assert.match(page, /We could not load the polls/);
  assert.match(page, /You have voted in every open poll/);
  assert.match(page, /LoadingSkeleton/);
  assert.match(page, /pv-skeleton-grid/);
  assert.match(page, /pv-error/);
  assert.match(page, /pv-empty/);
  assert.match(page, /Try again/);
  assert.match(page, /Refresh polls/);
  assert.match(page, /School events/);
});

test('cards show a real next action and keep status separate from the deadline', () => {
  assert.match(card, /actionLabel/);
  assert.match(card, /stateLabel/);
  assert.match(card, /timingInfo/);
  assert.match(card, /audienceLabel/);
  assert.match(card, /You voted/);
  assert.match(card, /Results not released/);
  assert.match(card, /Private choice/);
  assert.match(card, /aria-labelledby/);
  assert.match(utils, /export function timingInfo/);
  assert.match(utils, /No closing date/);
  assert.match(utils, /Results unlock when the poll closes/);
  assert.match(utils, /export function filterPolls/);
  assert.match(utils, /export function summarize/);
  assert.match(utils, /export function participationHistory/);
  assert.match(utils, /export function resultRows/);
});

test('the workspace confirms a vote, offers a real change path, and explains privacy honestly', () => {
  assert.match(workspace, /Review vote/);
  assert.match(workspace, /Submit vote/);
  assert.match(workspace, /Confirm your vote/);
  assert.match(workspace, /Your vote is on record/);
  assert.match(workspace, /Change vote/);
  assert.match(workspace, /This vote is final and cannot be changed after submission/);
  assert.match(workspace, /Individual choices are not shown/);
  assert.match(workspace, /A private vote record prevents duplicate voting/);
  assert.match(workspace, /Results have not been released/);
  assert.match(workspace, /Results are not available yet/);
  assert.match(workspace, /role="progressbar"/);
  assert.match(workspace, /role="alert"/);
  assert.match(workspace, /role="status"/);
  assert.match(workspace, /aria-valuenow/);
});

test('the interface includes responsive, theme, keyboard and reduced-motion rules', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /@media \(max-width: 1160px\)/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /@media \(max-width: 420px\)/);
  assert.match(css, /min-width: 0/);
  assert.match(css, /var\(--card-bg\)/);
  assert.match(css, /var\(--text-main\)/);
  assert.match(css, /pv-visually-hidden/);
  assert.match(css, /\.pv-card-grid/);
  assert.match(css, /\.pv-work-meta/);
  assert.match(page, /aria-pressed/);
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /aria-busy/);
  assert.match(workspace, /aria-labelledby="pv-vote-heading"/);
});

test('the staff workflow can save drafts, target an audience and choose privacy and result rules', () => {
  assert.match(admin, /Create a poll/);
  assert.match(admin, /Publish poll/);
  assert.match(admin, /Save as draft/);
  assert.match(admin, /Publish poll/);
  assert.match(admin, /Close poll/);
  assert.match(admin, /Private choice/);
  assert.match(admin, /Allow vote changes while open/);
  assert.match(admin, /Audience grade/);
  assert.match(admin, /Audience section/);
  assert.match(admin, /Student results release/);
  assert.match(admin, /Results release time/);
  assert.match(admin, /The closing time must be in the future/);
  assert.match(admin, /The results release time must be in the future/);
  assert.match(admin, /window\.confirm/);
  assert.match(routes, /router\.post\('\/:id\/publish'/);
  assert.match(routes, /router\.post\('\/:id\/close'/);
  assert.match(routes, /router\.delete\('\/:id'/);
});

test('visibility, vote ownership and privacy are enforced by the server, not the browser', () => {
  assert.match(routes, /function matchesAudience/);
  assert.match(routes, /function pollPhase/);
  assert.match(routes, /function resultsAvailable/);
  assert.match(routes, /query\.status = \{ \$ne: 'draft' \}/);
  assert.match(routes, /requestedStatus === 'draft' \? 'draft' : 'open'/);
  assert.match(routes, /myVote: poll\.anonymous \|\| !vote \? null : vote\.choices/);
  assert.match(routes, /poll\.allowVoteChange === false \|\| poll\.anonymous === true/);
  assert.match(routes, /voterType/);
  assert.match(routes, /voterId/);
  assert.match(routes, /await notifyStudentAccounts/);
  assert.match(routes, /action: 'poll_vote'/);
  assert.match(routes, /Never record the selected option/);

  // No fake/second source of polls or statistics on the student side.
  assert.ok(!page.includes('Math.random'));
  assert.ok(!workspace.includes('Math.random'));
  assert.ok(!page.includes('No polls yet.'));
  assert.ok(!workspace.includes('alert('));
  assert.match(page, /api\.get\('\/polls'\)/);
  assert.match(workspace, /\/polls\/\$\{localPoll\._id\}\/vote/);
});
