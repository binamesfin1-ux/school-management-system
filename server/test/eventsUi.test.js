const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Source-contract tests for the School Events management centre and the student
// calendar. There is no browser harness in this repository, so these assertions
// protect the interface contract that is easy to lose in a refactor: the required
// states and copy, real API calls instead of placeholder buttons, the
// lifecycle/confirmation path, multi-day calendar rendering, registration, and
// the responsive/reduced-motion rules. The server behaviour itself is exercised
// over HTTP in events.test.js.

function read(relativePath) {
  return fs.readFileSync(path.join(__dirname, '..', '..', relativePath), 'utf8');
}

const admin = read('client/src/pages/admin/Events.jsx');
const adminCss = read('client/src/pages/admin/eventsPremium.css');
const student = read('client/src/pages/student/Calendar.jsx');
const studentCss = read('client/src/pages/student/calendar.css');
const routes = read('server/src/routes/events.js');
const service = read('server/src/services/events.js');
const models = read('server/src/models/index.js');

test('the management centre has the required header, real overview metrics and filters', () => {
  assert.match(admin, /School Events/);
  assert.match(admin, /Plan, organize, publish, and manage important school activities in one place\./);
  assert.match(admin, /Create Event/);
  assert.match(admin, /More actions/);
  assert.match(admin, /Search events/);
  assert.match(admin, /aria-pressed/);

  for (const label of [
    'Total events',
    'Upcoming',
    'Happening today',
    'Past events',
    'Drafts',
    'Needs attention'
  ]) {
    assert.ok(admin.includes(label), `missing overview metric: ${label}`);
  }
  assert.match(admin, /api\.get\('\/events\/overview'/);
  assert.match(admin, /Counts describe the selected filters/);
  assert.match(admin, /Drafts are visible only to their author and school leadership/);

  for (const label of [
    'Category',
    'Status',
    'Event state',
    'Audience',
    'Grade',
    'Section',
    'Stream',
    'Organizer',
    'Location',
    'From',
    'To'
  ]) {
    assert.ok(admin.includes(`>${label}<`) || admin.includes(`'${label}'`) || admin.includes(`"${label}"`), `missing filter: ${label}`);
  }
  assert.match(admin, /Clear filters/);
  assert.match(admin, /Clear Filters/i);
});

test('list, month, week and day browsing use real data and handle multi-day events', () => {
  for (const label of ['List', 'Month', 'Week', 'Day']) {
    assert.ok(admin.includes(label), `missing view: ${label}`);
  }
  assert.match(admin, /api\.get\('\/events'/);
  assert.match(admin, /Page \{page\} of \{pages\}/);
  assert.match(admin, /Previous/);
  assert.match(admin, /Next/);
  assert.match(admin, /Month view/);
  assert.match(admin, /Week view/);
  assert.match(admin, /Today/);
  assert.match(admin, /eventOnDay/);
  assert.match(admin, /events\.filter\(\(e\) => eventOnDay\(e, dayKey\)\)/);
  assert.match(admin, /event\.allDay/);
  assert.match(admin, /event\.endDate/);
  assert.match(admin, /multi-day/);
  assert.match(admin, /aria-label="Previous month"/);
  assert.match(admin, /aria-label="Next month"/);
});

test('the lifecycle exposes draft, publish, cancel, duplicate and delete with confirmation', () => {
  assert.match(admin, /Create event/);
  assert.match(admin, /Save draft/);
  assert.match(admin, /Save & publish/);
  assert.match(admin, /Publish event/);
  assert.match(admin, /Return to draft/);
  assert.match(admin, /Cancel event/);
  assert.match(admin, /Duplicate/);
  assert.match(admin, /Delete draft/);
  assert.match(admin, /Edit event/);
  assert.match(admin, /Event preview/);
  assert.match(admin, /previewOpen/);

  assert.match(admin, /kind: 'publish'/);
  assert.match(admin, /kind: 'unpublish'/);
  assert.match(admin, /kind: 'cancel'/);
  assert.match(admin, /kind: 'delete'/);
  assert.match(admin, /duplicateEvent/);
  assert.match(admin, /kind: 'discard'/);
  assert.match(admin, /confirmAction/);
  assert.match(admin, /beforeunload/);
  assert.match(admin, /unsaved/i);

  assert.match(admin, /Draft — only visible to authorized staff/);
  assert.match(admin, /This event was cancelled|Cancelled \{formatDateTime/);
  assert.match(admin, /registrationOpen/);
  assert.match(admin, /participant/i);
  assert.match(admin, /Activity/);
});

test('empty, filtered-empty, loading and retryable error states are distinct', () => {
  assert.match(admin, /Your school calendar starts here\./);
  assert.match(admin, /No events match your filters\./);
  assert.match(admin, /No events in this period\./);
  assert.match(admin, /Clear filters/);
  assert.match(admin, /ev-skeleton/);
  assert.match(admin, /Loading events/);
  assert.match(admin, /We couldn't load the event calendar/);
  assert.match(admin, /Try again/);
  assert.match(admin, /Could not load/);
  assert.match(adminCss, /ev-skeleton/);
  assert.match(adminCss, /ev-state-empty|ev-state/);
  assert.match(adminCss, /@media \(prefers-reduced-motion: reduce\)/);
});

test('the student calendar renders multi-day events and registers through the real API', () => {
  assert.match(student, /School calendar/);
  assert.match(student, /features\/events\/upcoming/);
  assert.match(student, /features\/events\/\$\{event\._id\}\/register/);
  assert.match(student, /api\.get\(`\/features\/events\/upcoming\/\$\{event\._id\}`\)/);
  assert.match(student, /isMultiDay/);
  assert.match(student, /durationDays/);
  assert.match(student, /All day/);
  assert.match(student, /Time to be announced/);
  assert.match(student, /Register/);
  assert.match(student, /Cancel registration/);
  assert.match(student, /You are registered/);
  assert.match(student, /Registration closed/);
  assert.match(student, /Event full/);
  assert.match(student, /No events on your calendar yet\./);
  assert.match(student, /Could not load your calendar/);
  assert.match(student, /Try again/);
  assert.match(student, /aria-busy/);
  assert.match(student, /role=\{toast\.kind === 'error' \? 'alert' : 'status'\}/);
  assert.match(studentCss, /\.sc-card/);
  assert.match(studentCss, /\.sc-facts/);
  assert.match(studentCss, /@media \(max-width: 760px\)/);
  assert.match(studentCss, /@media \(prefers-reduced-motion: reduce\)/);
});

test('the server keeps school isolation, audience checks and management permissions', () => {
  assert.match(routes, /router\.get\('\/overview'/);
  assert.match(routes, /router\.get\('\/export'/);
  assert.match(routes, /router\.get\('\/upcoming'/);
  assert.match(routes, /router\.get\('\/upcoming\/:id'/);
  assert.match(routes, /router\.post\('\/:id\/publish'/);
  assert.match(routes, /router\.post\('\/:id\/unpublish'/);
  assert.match(routes, /router\.post\('\/:id\/cancel'/);
  assert.match(routes, /router\.post\('\/:id\/duplicate'/);
  assert.match(routes, /router\.delete\('\/:id'/);
  assert.match(routes, /router\.get\('\/:id\/activity'/);
  assert.match(routes, /router\.get\('\/:id\/registrations'/);
  assert.match(routes, /router\.post\('\/:id\/register'/);
  assert.match(routes, /router\.delete\('\/:id\/register'/);
  assert.match(routes, /requirePermission\(PERMISSIONS\.EVENTS_MANAGE\)/);
  assert.match(routes, /requirePermission\(PERMISSIONS\.EVENTS_VIEW\)/);
  assert.match(routes, /requireStudentOrParent/);
  assert.match(routes, /studentAudienceQuery/);
  assert.match(routes, /parentAudienceQuery/);
  assert.match(routes, /\$expr: \{ \$lt: \['\$registrationCount', '\$capacity'\] \}/);
  assert.match(routes, /schoolId: req\.session\.school_id/);
  assert.match(routes, /canReadEvent/);
  assert.match(routes, /canManageEvent/);

  assert.match(service, /function studentAudienceQuery/);
  assert.match(service, /function parentAudienceQuery/);
  assert.match(service, /function registrationOpen/);
  assert.match(service, /function serializeEvent/);
  assert.match(service, /'published'/);
  assert.match(service, /'draft'/);
  assert.match(service, /'cancelled'/);

  assert.match(models, /EventRegistrationSchema/);
  assert.match(models, /EventRegistrationSchema\.index\([\s\S]*unique: true/);
  assert.match(models, /registrationCount/);
  assert.match(models, /publishedAt/);
  assert.match(models, /cancelledAt/);
});
