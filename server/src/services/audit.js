const { AuditLog } = require('../models');

async function logAudit({ schoolId, actorType = 'system', actorId = '', action, targetType = '', targetId = '', details = {} }) {
  const entry = { schoolId, actorType, actorId, action, targetType, targetId, details };
  try {
    await AuditLog.create(entry);
  } catch (err) {
    // An unrecognised actorType must never silently drop the audit row. Fall
    // back to a known-safe actor and keep the original in details.
    if (err && err.name === 'ValidationError' && err.errors && err.errors.actorType) {
      try {
        await AuditLog.create({ ...entry, actorType: 'system', details: { ...details, unrecognisedActorType: actorType } });
        return;
      } catch (retryErr) {
        console.error('AuditLog retry error:', retryErr.message);
      }
    }
    console.error('AuditLog error:', err.message);
  }
}

module.exports = { logAudit };
