// Director oversight enforcement, server side.
//
// Each specialist workspace lets its own role decide which of its pages the
// director may open (School.directorOversight.academics / .registrar). That map
// used to be enforced only by the React layouts: the nav item was hidden and the
// page rendered a "not shared with the director" panel, but every underlying API
// call still answered — so a director who typed the endpoint into a console read
// exactly the data the coordinator had switched off.
//
// The client tags requests made from inside a workspace with X-Workspace, and
// this gate re-checks the stored map for director sessions only:
//   - the specialists themselves never match (role check below), so their own
//     access is unchanged;
//   - the director's own /admin tree sends no header, so their home workspace is
//     untouched — the map governs their view of OTHERS' workspaces;
//   - unlisted paths stay open: this is a backstop for the pages a workspace
//     renders, not a second authorisation system.

const { verifyToken } = require('../middleware/auth');
const { Admin, School } = require('../models');

// Mirrors OVERSIGHT_DEFAULTS in routes/academics.js and routes/registrar.js and
// in client/src/utils/oversight.js. A key that has never been saved is not the
// same as a key that was switched off — only these start closed.
const OVERSIGHT_DEFAULTS = {
  academics: { chat: false },
  registrar: { chat: false }
};

// API path (after /api) -> oversight key, per workspace. First match wins, so
// more specific prefixes come first. Keys must exist in OVERSIGHT_PAGES of the
// matching workspace route file; anything else is never blocked.
const OVERSIGHT_PATHS = {
  academics: [
    ['/academics/subject-coverage', 'coverage'],
    ['/academics/exam-schedule', 'exam-schedule'],
    ['/academic/', 'structure'],
    ['/admin/question-bank', 'exams'],
    ['/admin/questions', 'exams'],
    ['/admin/practice-quizzes', 'practice-quizzes'],
    ['/admin/staff-categories', 'staff-categories'],
    ['/admin/class-list', 'class-list'],
    ['/admin/marks-entry', 'marks-entry'],
    ['/admin/subjects', 'subjects'],
    ['/admin/teachers', 'teachers'],
    ['/admin/students', 'students'],
    ['/admin/lifecycle', 'students'],
    ['/admin/exams', 'exams'],
    ['/exam-oversight', 'exams'],
    ['/admin/learning', 'learning-resources'],
    ['/analytics/', 'analytics'],
    ['/absence', 'absence'],
    ['/learning', 'learning-resources'],
    ['/study-planner', 'bnexus'],
    ['/bnexus', 'bnexus'],
    ['/family', 'family-portal'],
    ['/chat', 'chat']
  ],
  registrar: [
    ['/registrar/registrations', 'admissions'],
    ['/registrar/payment-settings', 'payment-settings'],
    ['/admin/staff-categories', 'staff-categories'],
    ['/admin/students', 'students'],
    ['/admin/lifecycle', 'students'],
    ['/ratings/my-summary', 'my-ratings'],
    ['/transfer', 'transfers'],
    ['/study-planner', 'bnexus'],
    ['/bnexus', 'bnexus'],
    ['/family', 'family-portal'],
    ['/absence', 'absence'],
    ['/polls', 'polls'],
    ['/chat', 'chat'],
    // ID Cards is a hard stop in RegistrarLayout as well: the server never
    // grants the director card permissions, so deny it regardless of the map.
    ['/cards', 'id-cards']
  ]
};

function oversightKeyFor(scope, apiPath) {
  const rules = OVERSIGHT_PATHS[scope] || [];
  for (const [prefix, key] of rules) {
    if (apiPath === prefix || apiPath.startsWith(prefix)) return key;
  }
  return null;
}

function oversightAllowed(scope, key, pages) {
  if (key === 'id-cards') return false;
  const stored = pages ? pages[key] : undefined;
  if (typeof stored === 'boolean') return stored;
  return OVERSIGHT_DEFAULTS[scope][key] !== false;
}

async function oversightGate(req, res, next) {
  const scope = req.headers['x-workspace'];
  if (scope !== 'academics' && scope !== 'registrar') return next();

  const token = (req.cookies && req.cookies.token) ||
    (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.substring(7) : null);
  const payload = token ? verifyToken(token) : null;
  if (!payload || payload.portal !== 'admin' || !payload.school_id || !payload.admin_id) return next();

  const apiPath = (req.baseUrl || '') + (req.path || '');
  const key = oversightKeyFor(scope, apiPath);
  if (!key) return next();

  try {
    // Live role, not the token claim: a demoted director must lose this access
    // as fast as every other staff check re-reads the account.
    const admin = await Admin.findById(payload.admin_id).select('role').lean();
    if (!admin || (admin.role !== 'admin' && admin.role !== 'director')) return next();

    const school = await School.findById(payload.school_id).select('directorOversight').lean();
    const stored = school && school.directorOversight ? school.directorOversight[scope] : null;
    if (oversightAllowed(scope, key, stored || {})) return next();

    return res.status(403).json({
      error: scope === 'academics'
        ? 'Not shared with the director. The academic coordinator decides which pages of this workspace are open — ask them to enable it from the Overview page under Director access.'
        : 'Not shared with the director. The registrar decides which pages of this workspace are open — ask them to enable it from the Overview page under Director access.',
      oversight: true,
      key,
      workspace: scope
    });
  } catch {
    // Same posture as schoolSuspensionGate: a database hiccup must not turn a
    // working screen into a wall for a legitimate director.
    return next();
  }
}

module.exports = { oversightGate, oversightKeyFor, oversightAllowed };
