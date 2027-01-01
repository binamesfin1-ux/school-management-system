const { Parent } = require('../models');

// A rejected application stays readable long enough for the applicant and
// guardian to see why. Once either of them acknowledges the rejection, both
// sign-in accounts are removed. The Registration record itself is retained for
// the school's audit trail and because it holds the rejection reason.
async function deleteRejectedRegistrationAccounts(reg, deletedBy) {
  if (!reg || reg.status !== 'rejected') {
    const error = new Error('Only rejected registration accounts can be deleted.');
    error.status = 409;
    throw error;
  }
  if (reg.accountsDeletedAt) {
    return { alreadyDeleted: true, parentsDeleted: 0 };
  }

  const result = await Parent.deleteMany({
    schoolId: reg.schoolId,
    registrationId: reg._id
  });

  reg.applicantUsername = '';
  reg.passwordHash = '';
  reg.applicantToken = '';
  reg.parentUsername = '';
  reg.parentPasswordHash = '';
  reg.accountsDeletedAt = new Date();
  reg.accountsDeletedBy = deletedBy === 'parent' ? 'parent' : 'applicant';
  await reg.save();

  return { alreadyDeleted: false, parentsDeleted: result.deletedCount || 0 };
}

module.exports = { deleteRejectedRegistrationAccounts };
