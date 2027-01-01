// 004 - School registration & Director ownership.
//
// The Owner Portal makes two things explicit that were previously implicit:
//
//   1. Every school gets a stable, human-quotable CODE (shown in the registry
//      and used when handing a school to support). Backfilled from the ObjectId
//      so it is deterministic and collision-checked, not random.
//
//   2. A school's DIRECTOR is an explicit pointer (directorAdminId), not just
//      "whichever admin-role account exists". Before this ran, a school was
//      "managed" only by convention; the registry could not tell an unmanaged
//      school from a managed one. We infer the current Director from the oldest
//      active admin-role staff account, which is the account every existing
//      deployment treats as the director today.
//
// Idempotent: only schools missing a code / directorAdminId are touched, so a
// re-run (or a school created after this migration) is a no-op.

const id = '004-school-registry';

async function up({ mongoose, logger = console }) {
  const { School, Admin } = mongoose.models;
  if (!School) return { codes: 0, directors: 0 };

  const schools = await School.find({}, { _id: 1, name: 1, code: 1, directorAdminId: 1 }).lean();

  // Reserve codes already in use so a backfilled code can never clash with one
  // set by hand through the registry.
  const used = new Set(schools.map((s) => (s.code || '').toUpperCase()).filter(Boolean));

  let codes = 0;
  let directors = 0;

  for (const school of schools) {
    const patch = {};

    if (!school.code) {
      patch.code = uniqueCode(String(school._id), used);
      used.add(patch.code);
      codes += 1;
    }

    if (!school.directorAdminId && Admin) {
      // Oldest active admin-role account is the de-facto director.
      const director = await Admin.findOne({ schoolId: school._id, role: 'admin', isActive: { $ne: false } })
        .sort({ createdAt: 1, _id: 1 })
        .select({ _id: 1, fullName: 1 })
        .lean();
      if (director) {
        patch.directorAdminId = director._id;
        patch.directorAssignedAt = new Date();
        patch.directorAssignedBy = 'migration:004';
        patch.directorHistory = [{
          adminId: director._id,
          fullName: director.fullName || '',
          assignedAt: new Date(),
          assignedBy: 'migration:004'
        }];
        directors += 1;
      }
    }

    if (Object.keys(patch).length) {
      await School.updateOne({ _id: school._id }, { $set: patch });
    }
  }

  logger.log(`[migrate] 004: coded ${codes} school(s), assigned ${directors} director(s)`);
  return { codes, directors };
}

// Derives a short code from the tail of the ObjectId, extending it until it is
// free. Deterministic: the same school always yields the same starting point.
function uniqueCode(idHex, used) {
  const clean = idHex.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  let len = 6;
  let candidate = `SCH-${clean.slice(-len)}`;
  while (used.has(candidate) && len < clean.length) {
    len += 2;
    candidate = `SCH-${clean.slice(-len)}`;
  }
  return candidate;
}

// Only unwinds the rows this migration created, recognised by the sentinel
// assignedBy it stamped. Anything the owner has changed since is left alone.
async function down({ mongoose }) {
  const { School } = mongoose.models;
  if (!School) return;
  await School.updateMany(
    { directorAssignedBy: 'migration:004' },
    { $set: { directorAdminId: null, directorAssignedAt: null, directorAssignedBy: '', directorHistory: [] } }
  );
}

module.exports = { id, name: 'School registration codes & Director ownership', up, down };
