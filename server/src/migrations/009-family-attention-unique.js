// Make the family attention report key unique.
//
// The first version of the schema declared a plain index on
// (schoolId, studentId, semester, academicYear, type). The generator treats
// that tuple as one report per issue, so it now needs a unique index to make a
// second concurrent run harmless. MongoDB keeps an existing index when only its
// options change, so the old index is dropped first.
//
// Any duplicates created before the constraint existed are collapsed to the
// most recently updated row. There is normally nothing to delete: the
// collection is new, and the generator already updates in place.

const id = '009-family-attention-unique';
const name = 'Make family attention reports unique per student, term and issue';

const INDEX_NAME = 'schoolId_1_studentId_1_semester_1_academicYear_1_type_1';
const KEY = { schoolId: 1, studentId: 1, semester: 1, academicYear: 1, type: 1 };

async function up({ mongoose, logger = console }) {
  const reports = mongoose.connection.collection('familyattentionreports');

  const duplicateGroups = await reports.aggregate([
    {
      $group: {
        _id: {
          schoolId: '$schoolId',
          studentId: '$studentId',
          semester: '$semester',
          academicYear: '$academicYear',
          type: '$type'
        },
        count: { $sum: 1 },
        ids: { $push: '$_id' }
      }
    },
    { $match: { count: { $gt: 1 } } }
  ]).toArray();

  let removed = 0;
  for (const group of duplicateGroups) {
    const rows = await reports
      .find({ _id: { $in: group.ids } })
      .sort({ updatedAt: -1, createdAt: -1, _id: -1 })
      .project({ _id: 1 })
      .toArray();
    const stale = rows.slice(1).map((row) => row._id);
    if (stale.length) {
      const result = await reports.deleteMany({ _id: { $in: stale } });
      removed += result.deletedCount;
    }
  }

  // Drop only the index this migration owns. A missing index is fine: the
  // collection may not exist yet on a fresh install.
  try {
    await reports.dropIndex(INDEX_NAME);
  } catch (err) {
    if (err.code !== 26 && err.code !== 27 && !/index not found/i.test(err.message || '')) throw err;
  }

  await reports.createIndex(KEY, { unique: true, name: INDEX_NAME });

  logger.log(`[migrate] ${id}: duplicates removed=${removed}, unique index ensured`);
}

async function down({ mongoose, logger = console }) {
  const reports = mongoose.connection.collection('familyattentionreports');
  try {
    await reports.dropIndex(INDEX_NAME);
  } catch (err) {
    if (err.code !== 26 && err.code !== 27 && !/index not found/i.test(err.message || '')) throw err;
  }
  await reports.createIndex(KEY, { name: INDEX_NAME });
  logger.log(`[migrate] ${id}: unique index removed`);
}

module.exports = { id, name, up, down };
