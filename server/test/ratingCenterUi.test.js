const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// Source-contract checks for the Student Feedback & Ratings Center. There is no
// browser automation harness in this project, so these tests guard the parts of
// the UI that are easy to regress without looking: accessible tabs and stars,
// real loading/error/empty states, the history endpoint, keyboard handling,
// privacy copy, theme tokens and reduced-motion support.

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const page = read('client/src/pages/student/Ratings.jsx');
const utils = read('client/src/pages/student/ratingsUtils.js');
const card = read('client/src/components/ratings/RatingCard.jsx');
const workspace = read('client/src/components/ratings/RatingWorkspace.jsx');
const stars = read('client/src/components/ratings/StarRating.jsx');
const staff = read('client/src/pages/admin/MyRatings.jsx');
const css = read('client/src/pages/student/ratings.css');
const routes = read('server/src/routes/ratings.js');

test('the centre uses the real rating API for all four categories and history', () => {
  assert.match(page, /\/ratings\/teacher-targets/);
  assert.match(page, /\/ratings\/subject-targets/);
  assert.match(page, /\/ratings\/exam-targets/);
  assert.match(page, /\/ratings\/service-targets/);
  assert.match(page, /\/ratings\/my-history/);
  assert.match(page, /api\.post\('\/ratings'/);
  assert.match(utils, /targetType: 'teacher'/);
  assert.match(utils, /targetType: 'subject'/);
  assert.match(utils, /targetType: 'exam'/);
  assert.match(utils, /targetType: 'service'/);
});

test('the page has search, status filters, sorting, empty and error states', () => {
  assert.match(page, /type="search"/);
  assert.match(page, /aria-label="Search/);
  assert.match(page, /Filter by rating status/);
  assert.match(page, /Sort feedback items/);
  assert.match(page, /Not rated/);
  assert.match(page, /Closed \/ unavailable/);
  assert.match(page, /EmptyState/);
  assert.match(page, /ErrorState/);
  assert.match(page, /SkeletonGrid/);
  assert.match(page, /Retry/);
  assert.match(page, /No matching items/);
  assert.match(page, /No feedback submitted yet/);
  assert.match(page, /Category completed|Categories completed/);
});

test('category tabs implement the tab keyboard contract', () => {
  assert.match(page, /role="tablist"/);
  assert.match(page, /role="tab"/);
  assert.match(page, /aria-selected=\{active\}/);
  assert.match(page, /aria-controls=\{`rating-panel-/);
  assert.match(page, /ArrowRight/);
  assert.match(page, /ArrowLeft/);
  assert.match(page, /event\.key === 'Home'/);
  assert.match(page, /event\.key === 'End'/);
  assert.match(page, /tabIndex=\{active \? 0 : -1\}/);
});

test('the interactive stars are a keyboard-accessible radio group', () => {
  assert.match(stars, /role="radiogroup"/);
  assert.match(stars, /role="radio"/);
  assert.match(stars, /aria-checked=\{numeric === i\}/);
  assert.match(stars, /aria-label=\{`\$\{i\} of 5/);
  assert.match(stars, /ArrowRight/);
  assert.match(stars, /ArrowLeft/);
  assert.match(stars, /Home/);
  assert.match(stars, /End/);
  assert.match(stars, /tabIndex=\{i === tabStop \? 0 : -1\}/);
  assert.match(stars, /prefers-reduced-motion|rstar/);
});

test('the rating workspace validates locally, keeps failed input, and never claims identity exposure', () => {
  assert.match(workspace, /REVIEW_LIMIT = 1000/);
  assert.match(workspace, /Choose a star rating for at least one criterion/);
  assert.match(workspace, /review\.length > REVIEW_LIMIT/);
  assert.match(workspace, /submitting/);
  assert.match(workspace, /serverError/);
  assert.match(workspace, /role="alert"/);
  assert.match(workspace, /Your name is not shown/);
  assert.match(workspace, /prevents? duplicate ratings/i);
  assert.match(workspace, /avoid including identifying/);
  assert.match(workspace, /Not selected/);
  assert.match(workspace, /Optional/);
  assert.doesNotMatch(workspace, /completely anonymous|100% anonymous|fully anonymous/i);
});

test('cards expose only the student\'s own score and mask teacher averages', () => {
  assert.match(card, /Your rating/);
  assert.match(card, /Teacher averages are private to students/);
  assert.match(card, /Teacher averages are private/);
  assert.match(card, /Student average/);
  assert.match(card, /Not rated by you yet/);
  assert.match(card, /Feedback is closed for your class/);
  assert.match(card, /Feedback is not open yet/);
  assert.doesNotMatch(card, /voterId|studentId|studentName/);
});

test('history is explicitly the signed-in student\'s own feedback', () => {
  assert.match(page, /Only your own feedback appears here/);
  assert.match(page, /Other students' ratings are never shown/);
  assert.match(staff, /Anonymous/);
  assert.doesNotMatch(staff, /voterId|studentId|studentName/);
});

test('the server only returns history for the session student and omits voter ids from reviews', () => {
  assert.match(routes, /router\.get\('\/my-history', requireStudent/);
  assert.match(routes, /voterId: student_id/);
  assert.match(routes, /function reviews\(/);
  const reviewFn = routes.slice(routes.indexOf('async function reviews('), routes.indexOf('// Can the current session see the aggregate'));
  assert.doesNotMatch(reviewFn, /voterId/);
  assert.doesNotMatch(reviewFn, /voterType/);
  assert.match(routes, /await canSeeAggregate/);
  assert.match(routes, /assertTarget/);
  assert.match(routes, /subjectInScope/);
});

test('no fabricated closing-soon countdown is shown without deadline data', () => {
  assert.doesNotMatch(page, /closing soon|days? left|hours? left|countdown|deadline/i);
  assert.doesNotMatch(card, /closing soon|days? left|hours? left|countdown/i);
});

test('the stylesheet is responsive, theme-token based and respects reduced motion', () => {
  assert.match(css, /@media \(max-width: 720px\)/);
  assert.match(css, /@media \(max-width: 520px\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /var\(--card-bg\)/);
  assert.match(css, /var\(--text-main\)/);
  assert.match(css, /grid-template-columns: repeat\(auto-fill, minmax\(min\(320px, 100%\), 1fr\)\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*transition: none/);
  assert.doesNotMatch(css, /width:\s*1200px/);
  assert.doesNotMatch(css, /overflow-x:\s*scroll/);
});
