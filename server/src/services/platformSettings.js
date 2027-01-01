// Single accessor for the platform-wide settings document.
//
// The settings live in one document keyed 'main'. Centralising read/write here
// means a fresh install never has to seed the row by hand, defaults are applied
// in exactly one place, and every write records who did it.

const { PlatformSettings } = require('../models');

const KEY = 'main';

async function getSettings() {
  let settings = await PlatformSettings.findOne({ key: KEY });
  if (!settings) {
    settings = await PlatformSettings.create({ key: KEY });
  }
  return settings;
}

// Shallow-merge only the fields the caller is allowed to change, so a stray key
// in the request body cannot shadow the document internals.
const EDITABLE = ['siteName', 'supportEmail', 'supportPhone', 'maintenance', 'registrationOpen', 'trial', 'revenueSharePct', 'deductionPct'];

async function updateSettings(patch, actorId = '') {
  const settings = await getSettings();
  for (const field of EDITABLE) {
    if (patch[field] === undefined) continue;
    if (field === 'maintenance' || field === 'registrationOpen' || field === 'trial') {
      settings[field] = { ...(settings[field]?.toObject?.() || settings[field] || {}), ...patch[field] };
    } else {
      settings[field] = patch[field];
    }
  }
  settings.updatedBy = actorId;
  settings.updatedAt = new Date();
  await settings.save();
  return settings;
}

module.exports = { getSettings, updateSettings, KEY, EDITABLE };
