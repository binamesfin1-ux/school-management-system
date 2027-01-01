const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request } = require('./helpers');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');

let School, Student, MealRecord, MealMenu, Admin;

before(async () => {
  await startServer();
  ({ School, Student, MealRecord, MealMenu, Admin } = require('../src/models'));
});

after(async () => {
  await closeServer();
});

beforeEach(async () => {
  __resetAllLimiters();
  await Promise.all([
    MealRecord.deleteMany({}),
    MealMenu.deleteMany({}),
    Student.deleteMany({}),
    Admin.deleteMany({}),
    School.deleteMany({})
  ]);
});

async function setupSchool({ name = 'Kitchen Primary', codes = true, tag = 'AA' } = {}) {
  const school = await School.create({ name });
  const admin = await Admin.create({
    schoolId: school._id, username: `kitchen_${tag}`, fullName: 'Kitchen Staff',
    passwordHash: await bcrypt.hash('kitchen123', 10), role: 'cafeteria_manager'
  });
  const login = await request('POST', '/api/auth/admin/login', {
    body: { schoolId: String(school._id), username: `kitchen_${tag}`, password: 'kitchen123' }
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));

  // ID cards belong to the registrar, so card tests below sign in as one.
  await Admin.create({
    schoolId: school._id, username: `registrar_${tag}`, fullName: 'Test Registrar',
    passwordHash: await bcrypt.hash('registrar123', 10), role: 'registrar'
  });
  const regLogin = await request('POST', '/api/auth/admin/login', {
    body: { schoolId: String(school._id), username: `registrar_${tag}`, password: 'registrar123' }
  });
  assert.equal(regLogin.status, 200, JSON.stringify(regLogin.data));

  // A director and a teacher in the same school, so the "who may NOT serve"
  // assertions can exercise live sessions against this school's own data.
  await Admin.create({
    schoolId: school._id, username: `director_${tag}`, fullName: 'Test Director',
    passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
  });
  await Admin.create({
    schoolId: school._id, username: `teacher_${tag}`, fullName: 'Test Teacher',
    passwordHash: await bcrypt.hash('teacher123', 10), role: 'homeroom_teacher'
  });

  // `tag` keeps card codes distinct per school so cross-school tests are
  // meaningful rather than accidentally matching a same-coded local student.
  const a = await Student.create({
    schoolId: school._id, studentId: 'STU001', firstName: 'Abe', lastName: 'Kebede',
    grade: 9, section: 'A', passwordHash: 'x', cardCode: codes ? `${tag}CD2345EF` : null
  });
  const b = await Student.create({
    schoolId: school._id, studentId: 'STU002', firstName: 'Bereket', lastName: 'Tadesse',
    grade: 10, section: 'B', passwordHash: 'x', cardCode: codes ? `${tag}IJ5678KL` : null
  });

return {
    school, tag, admin, cookie: login.cookie, registrarCookie: regLogin.cookie, a, b,
    codeA: `${tag}CD2345EF`,
    codeB: `${tag}IJ5678KL`
  };
}

test('a scan serves the meal and returns the running count', async () => {
  const { cookie } = await setupSchool();

  const res = await request('POST', '/api/meals/scan', {
    cookie, body: { code: 'AACD2345EF', mealType: 'breakfast' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.ok, true);
  assert.equal(res.data.overridden, false);
  assert.equal(res.data.mealType, 'breakfast');
  assert.equal(res.data.student.studentId, 'STU001');
  assert.equal(res.data.student.name, 'Abe Kebede');
  assert.equal(res.data.counts.served, 1);
  assert.equal(res.data.counts.students, 2);
  assert.ok(res.data.servedAt);
  assert.equal(res.data.meals.breakfast !== null, true);
  assert.equal(res.data.meals.lunch, null);
});

test('all three meals are recorded independently', async () => {
  const { cookie } = await setupSchool();
  for (const mealType of ['breakfast', 'lunch', 'dinner']) {
    const res = await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType } });
    assert.equal(res.status, 200, `${mealType}: ${JSON.stringify(res.data)}`);
    assert.equal(res.data.mealType, mealType);
  }
  assert.equal(await MealRecord.countDocuments({}), 3);

  const today = await request('GET', '/api/meals/today', { cookie });
  assert.equal(today.data.totals.breakfast, 1);
  assert.equal(today.data.totals.lunch, 1);
  assert.equal(today.data.totals.dinner, 1);
  assert.equal(today.data.grandTotal, 3);
});

test('a scan repeated within the grace window is allowed but not counted twice', async () => {
  const { cookie } = await setupSchool();
  const first = await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'lunch' } });
  assert.equal(first.status, 200);
  assert.equal(first.data.repeat, undefined, 'the first serving is a count');

  // A second read of the same card moments later — exactly what a continuous
  // camera does when the card lingers in frame — must not be refused.
  const again = await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'lunch' } });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.equal(again.data.repeat, true, 'an in-window repeat passes through');
  assert.equal(again.data.alreadyServed, undefined);
  assert.equal(again.data.counts.served, 1, 'the count is unchanged');
  assert.equal(await MealRecord.countDocuments({}), 1, 'no second row may be written');
});

test('a meal served long ago is refused as already served', async () => {
  const { cookie } = await setupSchool();
  await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'lunch' } });

  // Age the serving past the 2-minute repeat window so this is a genuine
  // second helping, not the camera re-reading the same card.
  await MealRecord.updateOne(
    { studentId: 'STU001', mealType: 'lunch' },
    { $set: { servedAt: new Date(Date.now() - 5 * 60 * 1000) } }
  );

  const dup = await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'lunch' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.alreadyServed, true);
  assert.ok(dup.data.servedAt, 'the original serving time is returned');
  assert.equal(dup.data.student.studentId, 'STU001');
  assert.equal(await MealRecord.countDocuments({}), 1, 'no second row may be written');
});

test('staff can override a duplicate without creating a second row', async () => {
  const { cookie } = await setupSchool();
  const first = await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'dinner' } });
  assert.equal(first.status, 200);

  const forced = await request('POST', '/api/meals/scan', {
    cookie, body: { code: 'AACD2345EF', mealType: 'dinner', override: true }
  });
  assert.equal(forced.status, 200, JSON.stringify(forced.data));
  assert.equal(forced.data.overridden, true);
  assert.equal(forced.data.counts.served, 1, 'still counted once');

  const rows = await MealRecord.find({});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].overrideCount, 1);
  assert.ok(rows[0].overriddenBy);
});

test('a duplicate in one meal does not block a different meal', async () => {
  const { cookie } = await setupSchool();
  await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'lunch' } });
  const dinner = await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'dinner' } });
  assert.equal(dinner.status, 200);
  assert.equal(await MealRecord.countDocuments({}), 2);
});

test('an unknown code is rejected', async () => {
  const { cookie } = await setupSchool();
  const res = await request('POST', '/api/meals/scan', {
    cookie, body: { code: 'NOSUCHCODE', mealType: 'lunch' }
  });
  assert.equal(res.status, 404);
  assert.match(res.data.error, /No student/);
});

test('an invalid meal type is rejected', async () => {
  const { cookie } = await setupSchool();
  const res = await request('POST', '/api/meals/scan', {
    cookie, body: { code: 'AACD2345EF', mealType: 'brunch' }
  });
  assert.equal(res.status, 400);
  assert.equal(await MealRecord.countDocuments({}), 0);
});

// A card is only meaningful inside its own school.
test('a card from another school does not work', async () => {
  const one = await setupSchool({ name: 'School One', tag: 'AA' });
  const two = await setupSchool({ name: 'School Two', tag: 'ZZ' });

  const cross = await request('POST', '/api/meals/scan', {
    cookie: two.cookie, body: { code: one.codeA, mealType: 'lunch' }
  });
  assert.equal(cross.status, 404, "School Two must not recognise School One's card");
  assert.equal(await MealRecord.countDocuments({ schoolId: one.school._id }), 0);

  // And the reverse direction, to be sure it is not a one-off.
  const crossBack = await request('POST', '/api/meals/scan', {
    cookie: one.cookie, body: { code: two.codeB, mealType: 'lunch' }
  });
  assert.equal(crossBack.status, 404);
});

test('the same card code can exist in two schools without crossing over', async () => {
  // Codes are scoped per school, not global. A kitchen at School One must not
  // be able to serve School Two's identically-numbered card.
  const one = await setupSchool({ name: 'Twin A', tag: 'BB' });
  const two = await setupSchool({ name: 'Twin B', tag: 'BB' });

  assert.equal(one.codeA, two.codeA, 'both schools deliberately share a code');

  const res = await request('POST', '/api/meals/scan', {
    cookie: one.cookie, body: { code: one.codeA, mealType: 'lunch' }
  });
  assert.equal(res.status, 200);
  assert.equal(await MealRecord.countDocuments({ schoolId: one.school._id }), 1);
  assert.equal(await MealRecord.countDocuments({ schoolId: two.school._id }), 0);
});

test('staff can fall back to typing the student ID', async () => {
  const { cookie } = await setupSchool();
  const res = await request('POST', '/api/meals/scan', {
    cookie, body: { code: 'STU002', mealType: 'breakfast' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.student.studentId, 'STU002');
  assert.equal(res.data.viaStudentId, true);
});

test('lookup shows which meals a student has already had', async () => {
  const { cookie } = await setupSchool();
  await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'breakfast' } });

  const res = await request('GET', '/api/meals/lookup?code=AACD2345EF', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.student.studentId, 'STU001');
  assert.ok(res.data.meals.breakfast);
  assert.equal(res.data.meals.lunch, null);
});

test('serving is closed to the director and to teachers', async () => {
  const { school, tag } = await setupSchool();
  const directorLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: String(school._id), username: `director_${tag}`, password: 'director123' }
  });
  const teacherLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: String(school._id), username: `teacher_${tag}`, password: 'teacher123' }
  });
  assert.equal(directorLogin.status, 200, JSON.stringify(directorLogin.data));
  assert.equal(teacherLogin.status, 200, JSON.stringify(teacherLogin.data));

  const refused = [directorLogin.cookie, teacherLogin.cookie];
  for (const cookie of refused) {
    assert.equal((await request('POST', '/api/meals/scan', {
      cookie, body: { code: 'AACD2345EF', mealType: 'lunch' }
    })).status, 403);
    assert.equal((await request('GET', '/api/meals/today', { cookie })).status, 403);
    assert.equal((await request('GET', '/api/meals/menu', { cookie })).status, 403);
    assert.equal((await request('GET', '/api/meals/roster', { cookie })).status, 403);
  }
  assert.equal(await MealRecord.countDocuments({ schoolId: school._id }), 0);
});

test('the station is closed to students and to the public', async () => {
  const { school } = await setupSchool();
  assert.equal((await request('POST', '/api/meals/scan', { body: { code: 'AACD2345EF', mealType: 'lunch' } })).status, 401);
  assert.equal((await request('GET', '/api/meals/today')).status, 401);
  assert.equal((await request('GET', '/api/meals/cards')).status, 401);

  const student = await Student.create({
    schoolId: school._id, studentId: 'STU003', firstName: 'Cal', lastName: 'Dera',
    grade: 9, section: 'A', passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
  });
  const login = await request('POST', '/api/auth/login', {
    body: { schoolId: String(school._id), username: 'STU003', password: 'student123' }
  });
assert.equal(login.status, 200, JSON.stringify(login.data));
  // A student is refused with 403, not 401. The session is valid; the station
  // simply is not theirs to operate. 401 would tell the client the login had
  // expired and should be retried, which is a dead end.
  assert.equal((await request('POST', '/api/meals/scan', {
    cookie: login.cookie, body: { code: 'AACD2345EF', mealType: 'lunch' }
  })).status, 403);
  assert.ok(student);
});

test('cards are issued on demand and carry a scannable QR', async () => {
  const { registrarCookie } = await setupSchool({ codes: false });

  const res = await request('GET', '/api/meals/cards', { cookie: registrarCookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.count, 2);
  assert.equal(res.data.schoolName, 'Kitchen Primary');

  for (const c of res.data.cards) {
    assert.match(c.cardCode, /^[2-9A-HJ-NP-Z]{10}$/, 'ambiguous glyphs must be excluded');
    assert.ok(c.qr.includes('<svg'), 'QR must be rendered SVG');
    assert.ok(c.name);
  }
  // Issuing must have been persisted, not just returned.
  assert.equal((await Student.countDocuments({ cardCode: { $ne: null } })), 2);
});

test('reissuing a card invalidates the old code', async () => {
  const { cookie, registrarCookie } = await setupSchool();
  const res = await request('POST', '/api/meals/cards/STU001/reissue', { cookie: registrarCookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.notEqual(res.data.student.cardCode, 'AACD2345EF');
  assert.ok(res.data.qr.includes('<svg'));

  assert.equal((await request('POST', '/api/meals/scan', {
    cookie, body: { code: 'AACD2345EF', mealType: 'lunch' }
  })).status, 404, 'the old card must stop working');

  const withNew = await request('POST', '/api/meals/scan', {
    cookie, body: { code: res.data.student.cardCode, mealType: 'lunch' }
  });
  assert.equal(withNew.status, 200);
});

test('cards can be filtered to one class', async () => {
  const { registrarCookie } = await setupSchool();
  const res = await request('GET', '/api/meals/cards?grade=9', { cookie: registrarCookie });
  assert.equal(res.data.count, 1);
  assert.equal(res.data.cards[0].studentId, 'STU001');
});

test('the kitchen report breaks meals down by grade', async () => {
  const { cookie } = await setupSchool();
  await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'breakfast' } });
  await request('POST', '/api/meals/scan', { cookie, body: { code: 'AAIJ5678KL', mealType: 'breakfast' } });
  await request('POST', '/api/meals/scan', { cookie, body: { code: 'AAIJ5678KL', mealType: 'lunch' } });

  const res = await request('GET', '/api/meals/report', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.byMeal.breakfast, 2);
  assert.equal(res.data.byMeal.lunch, 1);
  assert.equal(res.data.byMeal.dinner, 0);
  assert.equal(res.data.totals.students, 2);
  assert.equal(res.data.totals.servings, 3);

  const g9 = res.data.rows.find((r) => r.grade === 9);
  assert.equal(g9.meals, 1);
  assert.equal(g9.breakfast, true);
  assert.equal(g9.dinner, false);
  assert.ok(res.data.byGrade['Grade 9 A']);
});

test('the report can be narrowed to one grade', async () => {
  const { cookie } = await setupSchool();
  await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'lunch' } });
  const res = await request('GET', '/api/meals/report?grade=10', { cookie });
  assert.equal(res.data.totals.students, 1);
  assert.equal(res.data.totals.servings, 0);
});

test('records for one school never appear in another school report', async () => {
  const one = await setupSchool({ name: 'Report A' });
  const two = await setupSchool({ name: 'Report B' });

  await request('POST', '/api/meals/scan', { cookie: one.cookie, body: { code: 'AACD2345EF', mealType: 'lunch' } });

  const res = await request('GET', '/api/meals/report', { cookie: two.cookie });
  assert.equal(res.data.totals.students, 2, 'own students are listed');
  assert.equal(res.data.totals.servings, 0, "the other school's meal must not leak");
});
// ---------- Weekly menu schedule ----------

test('a meal slot can be planned and read back', async () => {
  const { cookie } = await setupSchool();

  const saved = await request('PUT', '/api/meals/menu', {
    cookie,
    body: {
      dayOfWeek: 1, mealType: 'breakfast',
      items: ['Porridge', 'Boiled egg', 'Tea'],
      servingsTarget: 150, servedFrom: '07:00', servedUntil: '08:30',
      note: 'No nuts'
    }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.cleared, false);
  assert.equal((await MealMenu.countDocuments({})), 1);

  const week = await request('GET', '/api/meals/menu', { cookie });
  assert.equal(week.status, 200);
  // The planner grid is always 7 days x 3 meals, planned or not.
  assert.equal(week.data.slots.length, 21);
  assert.equal(week.data.defaultTarget, 2, 'falls back to the roll');

  const monday = week.data.slots.find((s) => s.dayOfWeek === 1 && s.mealType === 'breakfast');
  assert.equal(monday.set, true);
  assert.deepEqual(monday.items, ['Porridge', 'Boiled egg', 'Tea']);
  assert.equal(monday.servingsTarget, 150);
  assert.equal(monday.servedFrom, '07:00');
  assert.equal(monday.note, 'No nuts');

  const tuesday = week.data.slots.find((s) => s.dayOfWeek === 2 && s.mealType === 'breakfast');
  assert.equal(tuesday.set, false);
  assert.deepEqual(tuesday.items, []);
});

test('re-saving a slot overwrites it instead of stacking duplicates', async () => {
  const { cookie } = await setupSchool();
  const body = { dayOfWeek: 3, mealType: 'lunch', items: ['Rice', 'Stew'] };
  await request('PUT', '/api/meals/menu', { cookie, body });
  await request('PUT', '/api/meals/menu', { cookie, body: { ...body, items: ['Rice', 'Shiro'] } });

  assert.equal(await MealMenu.countDocuments({}), 1, 'one document per day+meal');
  const doc = await MealMenu.findOne({});
  assert.deepEqual(doc.items, ['Rice', 'Shiro']);
});

test('an empty save clears the slot from the kitchen plan', async () => {
  const { cookie } = await setupSchool();
  await request('PUT', '/api/meals/menu', {
    cookie, body: { dayOfWeek: 5, mealType: 'dinner', items: ['Soup'] }
  });
  assert.equal(await MealMenu.countDocuments({}), 1);

  const cleared = await request('PUT', '/api/meals/menu', {
    cookie, body: { dayOfWeek: 5, mealType: 'dinner', items: [], servingsTarget: 0, servedFrom: '', servedUntil: '', note: '' }
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.cleared, true);
  assert.equal(await MealMenu.countDocuments({}), 0);
});

test('bad menu input is rejected rather than stored', async () => {
  const { cookie } = await setupSchool();
  const bad = [
    { dayOfWeek: 0, mealType: 'lunch', items: ['Rice'] },
    { dayOfWeek: 8, mealType: 'lunch', items: ['Rice'] },
    { dayOfWeek: 1, mealType: 'brunch', items: ['Rice'] },
    { dayOfWeek: 1, mealType: 'lunch', items: ['Rice'], servedFrom: '25:00' },
    { dayOfWeek: 1, mealType: 'lunch', items: ['Rice'], servingsTarget: -5 }
  ];
  for (const body of bad) {
    const res = await request('PUT', '/api/meals/menu', { cookie, body });
    assert.equal(res.status, 400, `${JSON.stringify(body)} -> ${JSON.stringify(res.data)}`);
  }
  assert.equal(await MealMenu.countDocuments({}), 0, 'nothing invalid may be written');
});

test('one school never sees another school menu', async () => {
  const one = await setupSchool({ name: 'Menu A', tag: 'MA' });
  const two = await setupSchool({ name: 'Menu B', tag: 'MB' });

  await request('PUT', '/api/meals/menu', {
    cookie: one.cookie, body: { dayOfWeek: 2, mealType: 'lunch', items: ['Secret Stew'] }
  });

  const res = await request('GET', '/api/meals/menu', { cookie: two.cookie });
  const slot = res.data.slots.find((s) => s.dayOfWeek === 2 && s.mealType === 'lunch');
  assert.equal(slot.set, false, 'the other school menu must not leak');
  assert.deepEqual(slot.items, []);
});

test('the menu is closed to students and the public', async () => {
  const { school } = await setupSchool();
  assert.equal((await request('GET', '/api/meals/menu')).status, 401);
  assert.equal((await request('PUT', '/api/meals/menu', { body: { dayOfWeek: 1, mealType: 'lunch', items: ['x'] } })).status, 401);

  await Student.create({
    schoolId: school._id, studentId: 'STU003', firstName: 'Cal', lastName: 'Dera',
    grade: 9, section: 'A', passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
  });
  const login = await request('POST', '/api/auth/login', {
    body: { schoolId: String(school._id), username: 'STU003', password: 'student123' }
  });
assert.equal((await request('GET', '/api/meals/menu', { cookie: login.cookie })).status, 403);
});

// ---------- Serving roster ----------

test('the roster lists everyone and marks who was not served', async () => {
  const { cookie } = await setupSchool();
  await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'breakfast' } });

  const res = await request('GET', '/api/meals/roster?mealType=breakfast', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.totals.students, 2, 'both students are on the list');
  assert.equal(res.data.totals.served, 1);
  assert.equal(res.data.totals.missed, 1, 'the unserved student is listed, not hidden');

  const served = res.data.rows.find((r) => r.studentId === 'STU001');
  assert.equal(served.name, 'Abe Kebede');
  assert.equal(served.served, true);
  assert.ok(served.servedAt, 'the detail behind View detail shows when');

  const missed = res.data.rows.find((r) => r.studentId === 'STU002');
  assert.equal(missed.name, 'Bereket Tadesse');
  assert.equal(missed.served, false);
  assert.equal(missed.servedAt, null);
});

test('roster rows carry the fields the detail view shows', async () => {
  const { cookie, a } = await setupSchool();
  await Student.updateOne(
    { _id: a._id },
    { $set: { allergies: ['Peanuts'], diet: 'vegetarian', dietNote: 'Separate tray' } }
  );

  const res = await request('GET', '/api/meals/roster?mealType=lunch', { cookie });
  const row = res.data.rows.find((r) => r.studentId === 'STU001');
  assert.deepEqual(row.allergies, ['Peanuts']);
  assert.equal(row.diet, 'vegetarian');
  assert.equal(row.dietNote, 'Separate tray');
  assert.equal(row.dietFlag, true);
  assert.equal(res.data.totals.dietFlags, 1);
});

test('serving in one meal does not mark the student in another', async () => {
  const { cookie } = await setupSchool();
  await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'breakfast' } });

  const lunch = await request('GET', '/api/meals/roster?mealType=lunch', { cookie });
  assert.equal(lunch.data.totals.served, 0, 'breakfast does not count for lunch');
  assert.equal(lunch.data.totals.missed, 2);
});

test('the roster can be narrowed to one grade', async () => {
  const { cookie } = await setupSchool();
  await request('POST', '/api/meals/scan', { cookie, body: { code: 'AACD2345EF', mealType: 'lunch' } });

  const res = await request('GET', '/api/meals/roster?mealType=lunch&grade=10', { cookie });
  assert.equal(res.data.totals.students, 1);
  assert.equal(res.data.rows[0].studentId, 'STU002');
  assert.equal(res.data.totals.served, 0, "the other grade's serving is not counted");
});

test('the roster shows the planned menu and expected portions for that weekday', async () => {
  const { cookie } = await setupSchool();
  const dow = new Date().getDay() === 0 ? 7 : new Date().getDay();

  await request('PUT', '/api/meals/menu', {
    cookie, body: { dayOfWeek: dow, mealType: 'dinner', items: ['Rice', 'Chicken'], servingsTarget: 42 }
  });

  const res = await request('GET', '/api/meals/roster?mealType=dinner', { cookie });
  assert.deepEqual(res.data.menu.items, ['Rice', 'Chicken']);
  assert.equal(res.data.totals.expected, 42, 'the kitchen plan overrides the roll');
  assert.equal(res.data.dayOfWeek, dow);
});

test('expected portions fall back to the roll when nothing is planned', async () => {
  const { cookie } = await setupSchool();
  const res = await request('GET', '/api/meals/roster?mealType=dinner', { cookie });
  assert.equal(res.data.totals.expected, 2);
  assert.equal(res.data.menu, null);
});

test('roster rows never cross school boundaries', async () => {
  const one = await setupSchool({ name: 'Roster A', tag: 'RA' });
  const two = await setupSchool({ name: 'Roster B', tag: 'RB' });

  await request('POST', '/api/meals/scan', { cookie: one.cookie, body: { code: 'RACD2345EF', mealType: 'lunch' } });

  const res = await request('GET', '/api/meals/roster?mealType=lunch', { cookie: two.cookie });
  assert.equal(res.data.totals.students, 2, 'only its own students are listed');
  assert.equal(res.data.totals.served, 0, "the other school's serving must not leak");
});

test('the roster is closed to students and the public', async () => {
  const { school } = await setupSchool();
  assert.equal((await request('GET', '/api/meals/roster')).status, 401);

  await Student.create({
    schoolId: school._id, studentId: 'STU003', firstName: 'Cal', lastName: 'Dera',
    grade: 9, section: 'A', passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
  });
  const login = await request('POST', '/api/auth/login', {
    body: { schoolId: String(school._id), username: 'STU003', password: 'student123' }
  });
assert.equal((await request('GET', '/api/meals/roster', { cookie: login.cookie })).status, 403);
});

test('the station reports which meal it is in right now', async () => {
  const { cookie } = await setupSchool();
  const res = await request('GET', '/api/meals/today', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(res.data.dayOfWeek >= 1 && res.data.dayOfWeek <= 7);
  // The seeded clock puts the run inside or outside a window; both are valid,
  // so only assert the shape rather than a particular meal.
  assert.ok(res.data.currentMeal === null || ['breakfast', 'lunch', 'dinner'].includes(res.data.currentMeal));
});
