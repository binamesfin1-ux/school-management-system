// Give every pre-existing report card the snapshot-identity fields the new
// management workspace reads.
//
// The schema additions are additive (Mongoose defaults fill them on read), so
// the application boots without this backfill. It still matters for two things:
//
//   * `revision` must mean something for old cards. A card written before this
//     change has no revision, and the first regeneration would otherwise label
//     its archived snapshot "revision 0".
//   * `validation` is how the workspace decides "needs attention". Without a
//     stored value every old card would fall back to the schema default
//     (`complete: true`) — which is also what we want, but only by accident.
//     Writing it explicitly makes the meaning auditable.
//
// No academic value, mark, comment or publication state is touched. Cards that
// never stored `isEes` on their subjects are deliberately NOT backfilled from
// the live subject list: that would rewrite a published historical record from
// data it was not generated from. A published card gains the EES column only
// through the explicit correction workflow.

const id = '007-report-card-revisions';
const name = 'Stamp report-card snapshot identity';

async function up({ mongoose, logger = console }) {
  const cards = mongoose.connection.collection('reportcards');

  const revision = await cards.updateMany(
    { $or: [{ revision: { $exists: false } }, { revision: null }] },
    { $set: { revision: 1 } }
  );

  const history = await cards.updateMany(
    { $or: [{ revisions: { $exists: false } }, { revisions: null }] },
    { $set: { revisions: [] } }
  );

  // Best available approximation of "when was this snapshot taken": the last
  // write is what the old schema had, so use it rather than inventing a date.
  const generated = await cards.updateMany(
    { $or: [{ lastGeneratedAt: { $exists: false } }, { lastGeneratedAt: null }] },
    [{ $set: { lastGeneratedAt: { $ifNull: ['$updatedAt', '$createdAt'] } } }]
  );

  const validation = await cards.updateMany(
    { $or: [{ validation: { $exists: false } }, { validation: null }] },
    { $set: { validation: { complete: true, blocking: [], issues: [], checkedAt: null } } }
  );

  logger.log(
    `[migrate] ${id}: revision=${revision.modifiedCount} history=${history.modifiedCount} `
    + `generatedAt=${generated.modifiedCount} validation=${validation.modifiedCount}`
  );
}

module.exports = { id, name, up };
