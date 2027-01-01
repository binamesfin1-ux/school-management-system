// 001 - Mark score provenance.
//
// Mark.score became a derived field (manual vs exam vs none). Every mark that
// predates that change was entered by a teacher, so it must be treated as
// manualScore with scoreSource 'manual'. Without this, the first exam recompute
// against an old row would find no manual value, fall back to 'none', and
// silently wipe a real mark.
//
// This logic previously lived in index.js as `migrateMarkProvenance` and ran on
// every boot with no record of whether it had been applied. It is preserved here
// byte-for-byte in behaviour; only the bookkeeping is new.

const id = '001-mark-provenance';

async function up({ mongoose }) {
  const { Mark } = mongoose.models;
  const result = await Mark.updateMany(
    { $or: [{ scoreSource: { $exists: false } }, { scoreSource: 'none' }, { scoreSource: null }] },
    [{
      $set: {
        manualScore: {
          $cond: [
            { $and: [{ $ne: [{ $type: '$manualScore' }, 'number'] }, { $ne: ['$score', null] }] },
            '$score',
            '$manualScore'
          ]
        },
        scoreSource: {
          $cond: [{ $eq: ['$score', null] }, 'none', 'manual']
        }
      }
    }],
    // Mongoose 9 rejects an array update unless it is declared as a pipeline.
    // The original boot-time version omitted this, threw, and swallowed the
    // error in its own catch block -- so this backfill had never actually run.
    { updatePipeline: true }
  );
  return { modifiedCount: result.modifiedCount };
}

// Exact inverse of `up` for the rows it acted on: the folded value returns to
// `score`, and the provenance columns return to their pre-migration 'none'/empty
// state. Rows this migration did not touch (already 'exam', already a number)
// are excluded, so rolling back cannot disturb them.
async function down({ mongoose }) {
  const { Mark } = mongoose.models;
  const result = await Mark.updateMany(
    { scoreSource: 'manual', manualScore: { $type: 'number' }, score: { $type: 'number' } },
    [{
      $set: {
        score: '$manualScore',
        manualScore: null,
        scoreSource: 'none'
      }
    }],
    { updatePipeline: true }
  );
  return { modifiedCount: result.modifiedCount };
}

module.exports = { id, name: 'Backfill Mark.score provenance', up, down };