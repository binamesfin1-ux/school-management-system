// Academic-year lifecycle and year-specific student enrollments.
//
// This migration is deliberately conservative about historical data:
//  * Academic years gain a lifecycle status derived from what is already known
//    (`isCurrent`, then end date). Nothing is renamed or deleted.
//  * A duplicate current year, if one somehow exists, is demoted to draft/ended
//    so the partial unique index can be installed.
//  * Active students without a year, or already labelled with the current year,
//    get an enrollment row for that year. A student labelled with some other
//    year is left alone and logged rather than being moved by guesswork.
//
// The enrollment rows are new, append-only data. No existing student grade,
// section, stream, mark, exam, attendance or report card is modified.

const id = '011-academic-year-lifecycle';
const name = 'Academic-year lifecycle, current-year guard and student enrollments';

const CURRENT_INDEX = 'schoolId_1_isCurrent_1';

async function dropIndexIfPresent(collection, indexName) {
  try {
    await collection.dropIndex(indexName);
  } catch (err) {
    // 26 = namespace not found (fresh database), 27 = index not found.
    if (err.code !== 26 && err.code !== 27 && !/index not found/i.test(err.message || '')) throw err;
  }
}

async function up({ mongoose, logger = console }) {
  const conn = mongoose.connection;
  const years = conn.collection('academicyears');
  const students = conn.collection('students');
  const enrollments = conn.collection('studentenrollments');
  const batches = conn.collection('promotionbatches');

  // Backfill lifecycle fields without touching names or dates.
  await years.updateMany(
    { $or: [{ status: { $exists: false } }, { updatedAt: { $exists: false } }, { createdBy: { $exists: false } }] },
    [{
      $set: {
        status: {
          $cond: [
            '$isCurrent',
            'current',
            { $cond: [{ $lt: ['$endDate', '$$NOW'] }, 'ended', 'draft'] }
          ]
        },
        updatedAt: { $ifNull: ['$updatedAt', { $toDate: '$_id' }] },
        createdBy: { $ifNull: ['$createdBy', ''] },
        finalizedAt: { $ifNull: ['$finalizedAt', null] },
        endedAt: { $ifNull: ['$endedAt', null] },
        nextAcademicYearId: { $ifNull: ['$nextAcademicYearId', null] },
        promotionSummary: {
          $ifNull: ['$promotionSummary', {
            promoted: 0, retained: 0, graduated: 0, skipped: 0, completedAt: null
          }]
        }
      }
    }]
  );

  // If multiple rows are still flagged current, keep the most recent and demote
  // the rest. This is a repair, not a policy decision about a real year-end.
  const duplicateCurrent = await years.aggregate([
    { $match: { isCurrent: true } },
    {
      $group: {
        _id: '$schoolId',
        count: { $sum: 1 },
        rows: { $push: { id: '$_id', startDate: '$startDate', updatedAt: '$updatedAt', endDate: '$endDate' } }
      }
    },
    { $match: { count: { $gt: 1 } } }
  ]).toArray();

  let demoted = 0;
  for (const group of duplicateCurrent) {
    const sorted = group.rows.sort((a, b) => {
      const aTime = new Date(a.updatedAt || a.startDate || 0).getTime();
      const bTime = new Date(b.updatedAt || b.startDate || 0).getTime();
      return bTime - aTime;
    });
    const stale = sorted.slice(1);
    for (const row of stale) {
      await years.updateOne(
        { _id: row.id },
        {
          $set: {
            isCurrent: false,
            status: new Date(row.endDate || 0).getTime() < Date.now() ? 'ended' : 'draft',
            updatedAt: new Date()
          }
        }
      );
      demoted += 1;
    }
  }

  // Keep the remaining flags consistent with the lifecycle state.
  await years.updateMany(
    { isCurrent: true, status: { $nin: ['current', 'ending'] } },
    { $set: { status: 'current', updatedAt: new Date() } }
  );
  await years.updateMany(
    { isCurrent: { $ne: true }, status: { $in: ['current', 'ending'] } },
    { $set: { status: 'draft', updatedAt: new Date() } }
  );

  // Drop the old non-unique index before creating the partial unique one with
  // the same name; createIndex would otherwise mistake it for an existing index.
  await dropIndexIfPresent(years, CURRENT_INDEX);
  await years.createIndex(
    { schoolId: 1, isCurrent: 1 },
    { unique: true, partialFilterExpression: { isCurrent: true }, name: CURRENT_INDEX }
  );
  await years.createIndex({ schoolId: 1, status: 1 }, { name: 'schoolId_1_status_1' });

  await enrollments.createIndex(
    { schoolId: 1, studentId: 1, academicYearId: 1 },
    { unique: true, name: 'schoolId_1_studentId_1_academicYearId_1' }
  );
  await enrollments.createIndex(
    { schoolId: 1, academicYearId: 1, status: 1 },
    { name: 'schoolId_1_academicYearId_1_status_1' }
  );
  await enrollments.createIndex(
    { schoolId: 1, studentObjectId: 1, academicYearId: 1 },
    { name: 'schoolId_1_studentObjectId_1_academicYearId_1' }
  );
  await batches.createIndex({ operationId: 1 }, { unique: true, name: 'operationId_1' });
  await batches.createIndex(
    { schoolId: 1, sourceAcademicYearId: 1 },
    { unique: true, name: 'schoolId_1_sourceAcademicYearId_1' }
  );

  // Backfill current-year enrollments. Only active students are eligible; no
  // historical placement is invented for past years.
  const currentYears = await years.find({ isCurrent: true }).toArray();
  let created = 0;
  let linked = 0;
  let skipped = 0;
  for (const year of currentYears) {
    const cohort = await students.find({
      schoolId: year.schoolId,
      status: 'active',
      $or: [
        { academicYear: year.name },
        { academicYear: '' },
        { academicYear: { $exists: false } }
      ]
    }).project({
      studentId: 1, grade: 1, section: 1, stream: 1, academicYear: 1, currentEnrollmentId: 1
    }).toArray();

    for (const student of cohort) {
      const existing = await enrollments.findOne({
        schoolId: year.schoolId,
        studentId: student.studentId,
        academicYearId: year._id
      });
      let enrollmentId = existing && existing._id;
      if (!existing) {
        const row = {
          schoolId: year.schoolId,
          studentObjectId: student._id,
          studentId: student.studentId,
          academicYearId: year._id,
          academicYear: year.name,
          grade: student.grade,
          section: student.section || '',
          stream: student.stream || null,
          status: 'active',
          outcome: 'pending',
          source: 'migration',
          promotionBatchId: null,
          notes: student.academicYear
            ? 'Enrollment backfilled from the active academic year.'
            : 'Academic year inferred from the one active year; the student record had no year string.',
          createdAt: new Date(),
          updatedAt: new Date()
        };
        const inserted = await enrollments.insertOne(row);
        enrollmentId = inserted.insertedId;
        created += 1;
      }
      const patch = {};
      if (!student.currentEnrollmentId) patch.currentEnrollmentId = enrollmentId;
      if (!student.academicYear) patch.academicYear = year.name;
      if (Object.keys(patch).length) {
        await students.updateOne({ _id: student._id }, { $set: patch });
        linked += 1;
      }
    }

    skipped += await students.countDocuments({
      schoolId: year.schoolId,
      status: 'active',
      academicYear: { $nin: [year.name, '', null] }
    });
  }

  logger.log(
    `[migrate] ${id}: current years=${currentYears.length}, duplicate-current demoted=${demoted}, ` +
    `enrollments created=${created}, students linked=${linked}, ambiguous active students skipped=${skipped}`
  );
}

async function down({ mongoose, logger = console }) {
  const conn = mongoose.connection;
  const years = conn.collection('academicyears');
  // Data backfills are intentionally not deleted: removing a student's only
  // placement record during a rollback would be worse than leaving additive data.
  await dropIndexIfPresent(years, CURRENT_INDEX);
  await years.createIndex({ schoolId: 1, isCurrent: 1 }, { name: CURRENT_INDEX });
  logger.log(`[migrate] ${id}: current-year unique index removed; enrollment rows retained`);
}

module.exports = { id, name, up, down };
