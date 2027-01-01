// Make school-wide configuration safe to save repeatedly.
//
// Pass rules previously had no constraint at all: a retried request could leave
// two rows for the same (school, grade), and the academic services then picked
// whichever row Mongo returned first. This migration collapses any historical
// duplicates (keeping the newest) and installs the unique index the schema now
// declares.
//
// Rating criteria gained timestamps so two administrators editing the same
// criterion can be detected instead of silently overwriting one another. Old
// rows have no timestamps, so they are backfilled from the ObjectId's creation
// time; this is metadata only and never changes a criterion's name, order or
// active state.

const id = '010-settings-integrity';
const name = 'Unique pass rules and rating-criteria timestamps';

const PASS_RULE_INDEX = 'schoolId_1_grade_1';
const CRITERIA_NAME_INDEX = 'schoolId_1_targetType_1_name_1';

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
  const passRules = conn.collection('passrules');

  const duplicateGroups = await passRules.aggregate([
    {
      $group: {
        _id: { schoolId: '$schoolId', grade: '$grade' },
        count: { $sum: 1 },
        ids: { $push: '$_id' }
      }
    },
    { $match: { count: { $gt: 1 } } }
  ]).toArray();

  let removed = 0;
  for (const group of duplicateGroups) {
    const rows = await passRules
      .find({ _id: { $in: group.ids } })
      .sort({ updatedAt: -1, createdAt: -1, _id: -1 })
      .project({ _id: 1 })
      .toArray();
    const stale = rows.slice(1).map((row) => row._id);
    if (stale.length) {
      const result = await passRules.deleteMany({ _id: { $in: stale } });
      removed += result.deletedCount;
    }
  }

  // Drop first so a non-unique index with the same name does not make
  // createIndex a silent no-op.
  await dropIndexIfPresent(passRules, PASS_RULE_INDEX);
  await passRules.createIndex(
    { schoolId: 1, grade: 1 },
    { unique: true, name: PASS_RULE_INDEX }
  );

  const criteria = conn.collection('ratingcriterias');
  await criteria.updateMany(
    { $or: [{ createdAt: { $exists: false } }, { updatedAt: { $exists: false } }] },
    [{
      $set: {
        createdAt: { $ifNull: ['$createdAt', { $toDate: '$_id' }] },
        updatedAt: { $ifNull: ['$updatedAt', { $toDate: '$_id' }] }
      }
    }]
  );
  await criteria.createIndex(
    { schoolId: 1, targetType: 1, name: 1 },
    { name: CRITERIA_NAME_INDEX }
  );

  logger.log(`[migrate] ${id}: pass-rule duplicates removed=${removed}, indexes ensured`);
}

async function down({ mongoose, logger = console }) {
  const conn = mongoose.connection;
  const passRules = conn.collection('passrules');
  await dropIndexIfPresent(passRules, PASS_RULE_INDEX);
  await passRules.createIndex({ schoolId: 1, grade: 1 }, { name: PASS_RULE_INDEX });
  logger.log(`[migrate] ${id}: unique pass-rule index removed`);
}

module.exports = { id, name, up, down };
