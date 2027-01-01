// Give every pre-existing absence row an explicit workflow type.
//
// Before this migration the model only had `type` ('reason', 'sick_card',
// 'leave'). The student workflow now distinguishes a past absence explanation
// from a future leave permission, and staff requests have their own type. The
// new `requestType` field is additive, so no row has to be rewritten for the
// application to boot; this backfill makes the old rows filterable in the same
// way as new ones.

const id = '006-absence-workflow-types';
const name = 'Classify legacy absence requests';

async function up({ mongoose, logger = console }) {
  const collection = mongoose.connection.collection('absencerequests');

  const reasonRows = await collection.updateMany(
    {
      $or: [
        { requestType: { $exists: false } },
        { requestType: null }
      ],
      studentId: { $nin: ['', null] },
      type: { $in: ['reason', 'sick_card'] }
    },
    { $set: { requestType: 'absence_explanation' } }
  );

  const leaveRows = await collection.updateMany(
    {
      $or: [
        { requestType: { $exists: false } },
        { requestType: null }
      ],
      studentId: { $nin: ['', null] },
      type: 'leave'
    },
    { $set: { requestType: 'leave_permission' } }
  );

  const staffRows = await collection.updateMany(
    {
      $and: [
        {
          $or: [
            { requestType: { $exists: false } },
            { requestType: null }
          ]
        },
        {
          $or: [
            { studentId: '' },
            { studentId: null },
            { studentId: { $exists: false } }
          ]
        }
      ]
    },
    { $set: { requestType: 'staff_leave' } }
  );

  // A few pre-workflow rows only stored the day array. Overlap protection and
  // the reviewer range filter read fromDate/toDate, so derive the inclusive
  // bounds once instead of making those rows permanently invisible to both.
  const missingBounds = await collection.find({
    dates: { $exists: true, $ne: [] },
    $or: [
      { fromDate: { $exists: false } },
      { fromDate: null },
      { fromDate: '' },
      { toDate: { $exists: false } },
      { toDate: null },
      { toDate: '' }
    ]
  }).project({ dates: 1 }).toArray();
  let bounds = 0;
  for (const row of missingBounds) {
    const days = (row.dates || []).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(String(date))).sort();
    if (!days.length) continue;
    await collection.updateOne(
      { _id: row._id },
      { $set: { fromDate: days[0], toDate: days[days.length - 1] } }
    );
    bounds += 1;
  }

  // The structured category is required by the new UI. Legacy rows predate it;
  // infer the one fact they do carry (a sick card means Sick / Medical) and use
  // Other otherwise. Existing categories are never overwritten.
  const sickCategories = await collection.updateMany(
    {
      requestType: 'absence_explanation',
      type: 'sick_card',
      $or: [{ reasonCategory: { $exists: false } }, { reasonCategory: null }, { reasonCategory: '' }]
    },
    { $set: { reasonCategory: 'sick_medical' } }
  );
  const otherCategories = await collection.updateMany(
    {
      requestType: { $in: ['absence_explanation', 'leave_permission', 'staff_leave'] },
      $or: [{ reasonCategory: { $exists: false } }, { reasonCategory: null }, { reasonCategory: '' }]
    },
    { $set: { reasonCategory: 'other' } }
  );

  logger.log(
    `[migrate] ${id}: explanations=${reasonRows.modifiedCount}, leave=${leaveRows.modifiedCount}, staff=${staffRows.modifiedCount}, bounds=${bounds}, sickCategories=${sickCategories.modifiedCount}, otherCategories=${otherCategories.modifiedCount}`
  );
}

module.exports = { id, name, up };
