const { School } = require('../models');

// EduOS ships every education feature free. The paid-plan plumbing below (the
// isPremium flags, billing routes and payment verification) is kept intact so a
// future deployment can switch it on without re-implementing anything. Until
// then the gate is dormant: a school's plan is still reported, but it never
// blocks a feature.
function premiumGatingEnabled() {
  const raw = String(process.env.PREMIUM_GATING || '').trim().toLowerCase();
  return ['1', 'on', 'true', 'yes', 'enabled'].includes(raw);
}

// A school is on the paid plan when either flag says so. The two are written
// together today (admin premium activate / payment verification), but reading
// both keeps a half-written record from silently downgrading a paying school.
async function schoolIsPremium(schoolId) {
  if (!schoolId) return false;
  const school = await School.findById(schoolId).select('isPremium premium').lean();
  if (!school) return false;
  return !!(school.isPremium || (school.premium && school.premium.active));
}

// True only when the deployment has opted into paid plans *and* this school is
// not on one. Callers use this instead of reading the flag directly, so turning
// gating off frees every feature in one place.
async function premiumAccessRequired(schoolId) {
  if (!premiumGatingEnabled()) return false;
  return !(await schoolIsPremium(schoolId));
}

// Gate for AI-backed features. Answers 402 Payment Required so the client can
// tell "you need the Pro plan" apart from "you are not allowed at all".
// Dormant while PREMIUM_GATING is unset (the default), as all features are free.
function requirePremium(req, res, next) {
  premiumAccessRequired(req.session.school_id)
    .then((needsUpgrade) => {
      if (!needsUpgrade) return next();
      return res.status(402).json({
        error: 'This is a Pro plan feature. Ask your director to upgrade the school to Pro.',
        premiumRequired: true
      });
    })
    .catch((err) => {
      console.error('[premium]', err);
      res.status(500).json({ error: 'Server error' });
    });
}

module.exports = { schoolIsPremium, premiumGatingEnabled, premiumAccessRequired, requirePremium };
