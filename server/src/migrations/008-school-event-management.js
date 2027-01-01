// Bring pre-existing school events into the audience-aware event model.
//
// The schema additions are additive and Mongoose fills defaults on read, but
// three backfills are required for behaviour, not just presentation:
//
//   * `status` -- the old model had no drafts. Every existing event is already
//     visible to students, so it must become `published`; leaving it absent
//     would make the new student query (status: 'published') hide the whole
//     historical calendar.
//   * `endDate` -- every reader now asks whether an event overlaps a date range.
//     Legacy docs only have `date`; endDate must be a real string equal to it.
//   * `audience` -- the old model post-dated the audience feature and was shown
//     to everyone. The backfill records that fact explicitly (all groups, no
//     class filter) instead of relying on a default at read time.
//
// No event is deleted, renamed or re-dated. `down` is omitted deliberately: the
// backfill cannot distinguish an event that originally had no status from one
// that was published through the new workflow, so a rollback would either be a
// no-op or corrupt published state.

const id = '008-school-event-management';
const name = 'Backfill school events for audience and lifecycle management';

const SCHOOL_WIDE = {
  roles: ['students', 'parents', 'staff'],
  grades: [],
  sections: [],
  streams: [],
  staffRoles: []
};

async function up({ mongoose, logger = console }) {
  const events = mongoose.connection.collection('schoolevents');

  const lifecycle = await events.updateMany(
    { status: { $exists: false } },
    [{
      $set: {
        status: 'published',
        summary: { $ifNull: ['$summary', ''] },
        allDay: { $eq: [{ $ifNull: ['$time', ''] }, ''] },
        locationType: { $ifNull: ['$locationType', 'campus'] },
        registrationEnabled: { $ifNull: ['$registrationEnabled', false] },
        capacity: { $ifNull: ['$capacity', 0] },
        registrationCount: { $ifNull: ['$registrationCount', 0] },
        announcedAt: { $ifNull: ['$announcedAt', null] },
        lastNotifiedAt: { $ifNull: ['$lastNotifiedAt', null] },
        lastNotificationKind: { $ifNull: ['$lastNotificationKind', ''] },
        lastNotificationCount: { $ifNull: ['$lastNotificationCount', 0] },
        updatedAt: { $ifNull: ['$updatedAt', '$createdAt'] }
      }
    }]
  );

  const dates = await events.updateMany(
    {
      $or: [
        { endDate: { $exists: false } },
        { endDate: null },
        { endDate: '' }
      ]
    },
    [{ $set: { endDate: { $ifNull: ['$date', ''] } } }]
  );

  const audiences = await events.updateMany(
    { $or: [{ audience: { $exists: false } }, { audience: null }] },
    { $set: { audience: SCHOOL_WIDE } }
  );

  const counts = await events.updateMany(
    { registrationCount: { $exists: false } },
    { $set: { registrationCount: 0, capacity: 0, registrationEnabled: false } }
  );

  logger.log(
    `[migrate] ${id}: lifecycle=${lifecycle.modifiedCount} dates=${dates.modifiedCount} `
    + `audiences=${audiences.modifiedCount} registration=${counts.modifiedCount}`
  );
}

module.exports = { id, name, up };
