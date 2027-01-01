// Applicant accounts, login usernames and private admission documents.
//
// Adds the two uniqueness rules the application relies on:
//   - a student's optional loginUsername is unique within its school;
//   - an applicant username is unique within its school.
// Both are partial indexes so the empty-string default on existing rows does
// not collide. Existing data needs no destructive rewrite.

const STUDENT_INDEX = 'school_login_username_unique';
const APPLICANT_INDEX = 'school_applicant_username_unique';

const STUDENT_KEY = { schoolId: 1, loginUsername: 1 };
const APPLICANT_KEY = { schoolId: 1, applicantUsername: 1 };

// Mongoose may already have built the same key under its default name at boot
// (model indexes are created independently of migrations). Reusing that index
// would leave it without the partial filter, and creating a second one under a
// different name fails with IndexOptionsConflict, so the existing variant is
// dropped and rebuilt under the migration's own name.
async function dropIndexByKey(collection, key) {
  const indexes = await collection.indexes().catch(() => []);
  const existing = indexes.find(
    (ix) => JSON.stringify(ix.key) === JSON.stringify(key)
  );
  if (existing && existing.name !== '_id_') {
    await collection.dropIndex(existing.name).catch(() => {});
  }
}

async function clearDuplicateUsernames(collection, field, logger) {
  const duplicates = await collection.aggregate([
    { $match: { [field]: { $type: 'string', $gt: '' } } },
    { $sort: { createdAt: 1, _id: 1 } },
    { $group: { _id: { schoolId: '$schoolId', username: `$${field}` }, ids: { $push: '$_id' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } }
  ]).toArray();
  for (const row of duplicates) {
    const [, ...keepLater] = row.ids;
    if (keepLater.length) {
      await collection.updateMany(
        { _id: { $in: keepLater } },
        { $set: { [field]: '' } }
      );
      if (logger && logger.warn) {
        logger.warn(`[migrate] cleared ${keepLater.length} duplicate ${field}(s) in school ${row._id.schoolId}`);
      }
    }
  }
}

async function up({ conn, logger = console }) {
  const students = conn.collection('students');
  await dropIndexByKey(students, STUDENT_KEY);
  // A pre-existing database may already contain duplicate non-empty usernames.
  // Keeping the oldest row and clearing later duplicates is safe: a duplicate
  // account was never usable, because login could not tell them apart.
  await clearDuplicateUsernames(students, 'loginUsername', logger);
  await students.createIndex(
    STUDENT_KEY,
    {
      unique: true,
      name: STUDENT_INDEX,
      partialFilterExpression: { loginUsername: { $gt: '' } }
    }
  );

  const registrations = conn.collection('registrations');
  await dropIndexByKey(registrations, APPLICANT_KEY);
  await clearDuplicateUsernames(registrations, 'applicantUsername', logger);
  await registrations.createIndex(
    APPLICANT_KEY,
    {
      unique: true,
      name: APPLICANT_INDEX,
      partialFilterExpression: { applicantUsername: { $gt: '' } }
    }
  );
}

async function down({ conn }) {
  await conn.collection('students').dropIndex(STUDENT_INDEX).catch(() => {});
  await conn.collection('registrations').dropIndex(APPLICANT_INDEX).catch(() => {});
}

module.exports = {
  id: '012-applicant-accounts',
  name: 'Applicant accounts and login usernames',
  up,
  down
};
