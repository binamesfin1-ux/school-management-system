// 005 - Student transfer register.
//
// The transfer workflow gained human-readable references, denormalised school
// names, and an append-only event trail. Existing rows are backfilled so the
// new register can display and export them without inventing anything:
//
//   * reference: TRF-<year>-<sequence>, allocated from the highest reference
//     already present for that year (never re-using one).
//   * sourceSchoolName / destinationSchoolName: resolved from the School rows
//     that the transfer already points at.
//   * events: reconstructed only from timestamps the record actually has
//     (created / released-or-rejected / cancelled / accepted). Nothing that did
//     not happen is written.
//
// Idempotent: rows that already have each field are left untouched, so a
// re-run (or a transfer created after this migration) is a no-op.
const id = '005-transfer-register';

function yearOf(value) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date().getFullYear() : date.getFullYear();
}

async function up() {
  const { TransferRequest, School, Sequence } = require('../models');
  if (!TransferRequest) return { updated: 0 };

  const schools = await School.find({}).select('_id name').lean();
  const schoolName = new Map(schools.map((s) => [String(s._id), s.name || '']));

  // Reserve every reference already in use so a backfilled one cannot clash.
  const used = await TransferRequest.find({ reference: { $type: 'string', $ne: '' } })
    .select('reference')
    .lean();
  const maxByYear = new Map();
  for (const row of used) {
    const match = /^TRF-(\d{4})-(\d+)$/.exec(row.reference || '');
    if (!match) continue;
    const year = Number(match[1]);
    const seq = Number(match[2]);
    if (!Number.isFinite(seq)) continue;
    maxByYear.set(year, Math.max(maxByYear.get(year) || 0, seq));
  }

  const rows = await TransferRequest.find({
    $or: [
      { reference: { $exists: false } },
      { reference: '' },
      { sourceSchoolName: { $exists: false } },
      { sourceSchoolName: '' },
      { destinationSchoolName: { $exists: false } },
      { destinationSchoolName: '' },
      { events: { $exists: false } },
      { events: { $size: 0 } }
    ]
  }).sort({ createdAt: 1, _id: 1 });

  let updated = 0;
  for (const row of rows) {
    const patch = {};

    if (!row.reference) {
      const year = yearOf(row.createdAt);
      const next = (maxByYear.get(year) || 0) + 1;
      maxByYear.set(year, next);
      patch.reference = `TRF-${year}-${String(next).padStart(5, '0')}`;
    }

    if (!row.sourceSchoolName) {
      patch.sourceSchoolName = schoolName.get(String(row.sourceSchoolId)) || '';
    }
    if (!row.destinationSchoolName) {
      patch.destinationSchoolName = schoolName.get(String(row.destinationSchoolId)) || '';
    }

    if (!Array.isArray(row.events) || row.events.length === 0) {
      const events = [];
      if (row.createdAt) {
        events.push({
          type: 'created',
          at: row.createdAt,
          byId: row.requestedBy || '',
          byName: row.requestedByName || '',
          byRole: '',
          schoolId: row.sourceSchoolId,
          schoolName: patch.sourceSchoolName || row.sourceSchoolName || '',
          note: 'Backfilled from the transfer record’s creation timestamp.',
          fromStatus: '',
          toStatus: 'pending'
        });
      }
      if (row.decidedAt) {
        events.push({
          type: row.status === 'rejected' ? 'rejected' : 'released',
          at: row.decidedAt,
          byId: row.decidedBy || '',
          byName: row.decidedByName || '',
          byRole: '',
          schoolId: row.sourceSchoolId,
          schoolName: patch.sourceSchoolName || row.sourceSchoolName || '',
          note: row.decisionNotes || '',
          fromStatus: 'pending',
          toStatus: row.status === 'rejected' ? 'rejected' : 'released'
        });
      }
      if (row.cancelledAt) {
        events.push({
          type: 'cancelled',
          at: row.cancelledAt,
          byId: row.cancelledBy || '',
          byName: row.cancelledByName || '',
          byRole: '',
          schoolId: row.sourceSchoolId,
          schoolName: patch.sourceSchoolName || row.sourceSchoolName || '',
          note: row.cancelReason || '',
          fromStatus: '',
          toStatus: 'cancelled'
        });
      }
      if (row.acceptedAt && ['approved', 'declined'].includes(row.status)) {
        events.push({
          type: row.status === 'declined' ? 'declined' : 'completed',
          at: row.acceptedAt,
          byId: row.acceptedBy || '',
          byName: row.acceptedByName || '',
          byRole: '',
          schoolId: row.destinationSchoolId,
          schoolName: patch.destinationSchoolName || row.destinationSchoolName || '',
          note: row.acceptNotes || '',
          fromStatus: 'released',
          toStatus: row.status
        });
      }
      if (events.length) patch.events = events;
    }

    if (Object.keys(patch).length) {
      await TransferRequest.updateOne({ _id: row._id }, { $set: patch });
      updated += 1;
    }
  }

  // Keep the counters ahead of anything backfilled, so the next new request
  // cannot be handed a sequence that already exists.
  for (const [year, seq] of maxByYear) {
    if (!Sequence) continue;
    await Sequence.updateOne(
      { _id: `transfer-${year}` },
      { $max: { seq } },
      { upsert: true }
    );
  }

  return { updated, years: [...maxByYear.keys()].sort() };
}

module.exports = { id, name: 'Student transfer register', up };
