const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startServer();
});

after(async () => {
  await closeServer();
});

// A prefix containing a dot (e.g. "St.Mary") used to be stored as an idSeq map
// key, which Mongo treats as a nested path: the counter always read back
// undefined and every enrollment after the first reused the same ID.
test('a dotted account prefix still mints unique student ids', async () => {
  const { SchoolPaymentSettings } = require('../src/models');
  const { generateStudentId } = require('../src/utils/accountIds');

  await SchoolPaymentSettings.findOneAndUpdate(
    { schoolId: ctx.seeded.schoolId },
    { $set: { accountPrefix: 'St.Mary' } },
    { upsert: true }
  );

  const first = await generateStudentId(ctx.seeded.schoolId);
  const second = await generateStudentId(ctx.seeded.schoolId);
  const third = await generateStudentId(ctx.seeded.schoolId);

  assert.notEqual(first, second, 'two enrollments must not share an id');
  assert.notEqual(second, third, 'three enrollments must all differ');
  assert.ok(!first.includes('.'), `the id must not contain a path separator: ${first}`);
});
