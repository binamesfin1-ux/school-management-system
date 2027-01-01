const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Source-contract tests for the Student Assignment Center.
//
// There is no browser automation harness in this repository, so these assertions
// protect the states that are easy to lose in a refactor: distinct loading,
// error, empty and filtered-empty screens; the deadline-first controls; a real
// draft/submit confirmation; keyboard-visible tab state; and the responsive /
// reduced-motion rules. The behaviour behind those controls is covered by the
// HTTP tests in assignments.test.js.

const root = path.resolve(__dirname, '..', '..');
const page = fs.readFileSync(path.join(root, 'client/src/pages/student/Assignments.jsx'), 'utf8');
const utils = fs.readFileSync(path.join(root, 'client/src/pages/student/assignmentUtils.js'), 'utf8');
const workspace = fs.readFileSync(path.join(root, 'client/src/components/assignments/AssignmentWorkspace.jsx'), 'utf8');
const card = fs.readFileSync(path.join(root, 'client/src/components/assignments/AssignmentCard.jsx'), 'utf8');
const css = fs.readFileSync(path.join(root, 'client/src/pages/student/assignments.css'), 'utf8');
const admin = fs.readFileSync(path.join(root, 'client/src/pages/admin/Assignments.jsx'), 'utf8');
const routes = fs.readFileSync(path.join(root, 'server/src/routes/features.js'), 'utf8');

test('the assignment page exposes the complete navigation and workload overview', () => {
  for (const label of ['All', 'To do', 'In progress', 'Submitted', 'Returned', 'Past due']) {
    assert.ok(page.includes(`label: '${label}'`), `missing view ${label}`);
  }
  for (const label of ['Total assignments', 'To do', 'Due soon', 'Submitted', 'Feedback ready', 'Past due']) {
    assert.ok(page.includes(label), `missing overview metric ${label}`);
  }
  assert.match(page, /Student Assignment Center/);
  assert.match(page, /Stay organized, meet your deadlines/);
  assert.match(page, /academicYear/);
  assert.match(page, /context\.term/);
  assert.match(page, /Priority order/);
  assert.match(page, /Due date: soonest/);
  assert.match(page, /Recently assigned/);
});

test('empty, filtered-empty, loading and error states are distinct', () => {
  assert.match(page, /You&apos;re all caught up!/);
  assert.match(page, /There are no assignments available to you right now/);
  assert.match(page, /No assignments match these filters/);
  assert.match(page, /This is not an empty assignment list/);
  assert.match(page, /SkeletonList/);
  assert.match(page, /Try again/);
  assert.match(page, /Refresh assignments/);
  assert.match(page, /View my timetable/);
  assert.match(page, /Open the BnexusAI Practice Arena/);
  assert.match(page, /ac-state-empty/);
  assert.match(page, /ac-state-error/);
  assert.match(page, /ac-state-filter/);
});

test('every card offers a real next action and shows status separately from the deadline', () => {
  assert.match(utils, /Start working/);
  assert.match(utils, /Continue work/);
  assert.match(utils, /View submission/);
  assert.match(utils, /View feedback/);
  assert.match(card, /deadlineInfo/);
  assert.match(card, /submissionState/);
  assert.match(card, /Submitted late/);
  assert.match(utils, /export function deadlineInfo/);
  assert.match(utils, /export function submissionState/);
  assert.match(utils, /export function summarize/);
  assert.match(utils, /export function filterAssignments/);
  assert.match(utils, /dueForSort/);
});

test('the workspace supports drafts, confirmation, uploads, feedback and a real submission receipt', () => {
  assert.match(workspace, /Save draft/);
  assert.match(workspace, /Confirm submission/);
  assert.match(workspace, /Keep editing/);
  assert.match(workspace, /role="progressbar"/);
  assert.match(workspace, /role="alert"/);
  assert.match(workspace, /role="status"/);
  assert.match(workspace, /Drafts are private to you/);
  assert.match(workspace, /Once the server accepts it, the submission cannot be replaced/);
  assert.match(workspace, /recorded as late/);
  assert.match(workspace, /Teacher feedback/);
  assert.match(workspace, /Reference /);
  assert.match(workspace, /Explain this task/);
  assert.match(workspace, /Build a study plan/);
  assert.match(workspace, /Download/);
});

test('the interface includes responsive, theme and reduced-motion rules', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /@media \(max-width: 760px\)/);
  assert.match(css, /@media \(max-width: 460px\)/);
  assert.match(css, /\.ac-layout/);
  assert.match(css, /min-width: 0/);
  assert.match(css, /var\(--card-bg\)/);
  assert.match(css, /var\(--text-main\)/);
  assert.match(css, /ac-visually-hidden/);
  assert.match(page, /aria-pressed/);
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /aria-busy/);
});

test('the teacher workflow can prepare drafts, publish, attach feedback and download securely', () => {
  assert.match(admin, /Publish assignment/);
  assert.match(admin, /Save draft/);
  assert.match(admin, /Publish now/);
  assert.match(admin, /Feedback/);
  assert.match(admin, /attachment-staff/);
  assert.match(routes, /status: \{ \$ne: 'draft' \}/);
  assert.match(routes, /router\.patch\('\/assignments\/:id\/publish'/);
  assert.match(routes, /router\.patch\('\/assignments\/:id\/draft'/);
  assert.match(routes, /already been submitted/);
  assert.match(routes, /res\.download/);
});

test('student-facing assignment code does not invent a second grading source', () => {
  assert.ok(!page.includes('Math.random'));
  assert.ok(!workspace.includes('Math.random'));
  assert.ok(!page.includes('No assignments yet.'));
  assert.ok(!page.includes('Create Assignment'));
  assert.match(page, /\/features\/assignments\/student/);
  assert.match(workspace, /\/features\/assignments\/\$\{assignment\._id\}\/draft/);
  assert.match(workspace, /\/features\/assignments\/\$\{assignment\._id\}\/submit/);
});
