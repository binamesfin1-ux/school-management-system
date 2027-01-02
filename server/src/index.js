require('dotenv').config();
const { applyPublicUrl, allowedOrigins, localNetworkUrls } = require('./config/publicUrl');
// Resolve the pasted public URL (PUBLIC_URL.txt) before routes load, so links
// and emails pick it up. No-op when nothing is configured.
applyPublicUrl();
const express = require('express');
const mongoose = require('mongoose');
const http = require('http');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const { WebSocketServer } = require('./ws');
const { verifyToken } = require('./middleware/auth');
const { oversightGate } = require('./middleware/oversight');
const mongoose_models = require('./models');
const { generateForSchool } = require('./services/familyAttention');

// Paths that must keep working while a school is suspended, otherwise nobody
// can sign in or resolve the suspension.
const SUSPENSION_EXEMPT_PREFIXES = [
  '/api/auth',            // login, logout, /me, password reset
  '/api/health',
  '/api/superadmin',      // the platform owner resolves the suspension
  '/api/registrar/settings' // public registration wizard needs school info
];

// Gate every school-scoped API request, not just /api/admin and /api/student.
// Previously a suspended school could still reach analytics, ratings, polls,
// family, discussion, registrar, absence, learning, chat, fees and academic
// routes — which defeated the entire non-payment enforcement feature.
async function schoolSuspensionGate(req, res, next) {
  const fullPath = req.originalUrl || (req.baseUrl + (req.path || ''));
  if (SUSPENSION_EXEMPT_PREFIXES.some(p => fullPath.startsWith(p))) return next();

  const token = (req.cookies && req.cookies.token) ||
    (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.substring(7) : null);
  const payload = token ? verifyToken(token) : null;
  if (!payload || !payload.school_id) return next();
  if (payload.portal !== 'admin' && payload.portal !== 'student' && payload.portal !== 'parent') return next();

  // A suspended director may still reach the account-level pages (settings,
  // notifications, their own profile) but nothing that exposes school data.
  // Letting a suspended director through every route meant suspension was
  // cosmetic for exactly the account that owns the account.
  if (payload.portal === 'admin' && payload.role === 'admin') {
    const directorPaths = [
      '/api/admin/export',
      '/api/admin/settings', '/api/admin/dashboard', '/api/admin/me',
      '/api/admin/notifications', '/api/admin/billing'
    ];
    const path = (req.baseUrl || '') + (req.path || '');
    if (directorPaths.some(p => path === p || path.startsWith(p + '/'))) return next();
  }

  try {
    const school = await mongoose_models.School.findById(payload.school_id).select('suspended suspensionReason');
    if (school && school.suspended) {
      return res.status(403).json({
        error: 'school_suspended', schoolSuspended: true,
        reason: school.suspensionReason || 'This school is currently suspended.'
      });
    }
  } catch  { /* allow request on DB hiccup */ }
  next();
}

const app = express();
const server = http.createServer(app);
const blockedOriginsLogged = new Set();

// Behind a local reverse proxy/tunnel (Caddy, nginx, Cloudflare Tunnel, ngrok)
// req.ip must come from X-Forwarded-For so login rate limiting is per client
// and audit logs do not show 127.0.0.1 for everyone. Defaulting to loopback
// only trusts a proxy on this machine, never an arbitrary LAN client that
// supplies its own header. Set TRUST_PROXY (e.g. 1) for a proxy on another host.
if (process.env.TRUST_PROXY) {
  const raw = String(process.env.TRUST_PROXY).trim();
  app.set('trust proxy', /^\d+$/.test(raw) ? Number(raw) : raw === 'true' ? 1 : raw);
} else if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 'loopback');
}

app.use(helmet({
  crossOriginResourcePolicy: false,
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      // Camera evidence thumbnails are fetched by axios as a private blob and
      // rendered from URL.createObjectURL(); 'self' alone does not allow blob:.
      'img-src': ["'self'", 'data:', 'blob:'],
      // Chat, exam sync and the call system use WebSockets on the same host.
      'connect-src': ["'self'", 'ws:', 'wss:'],
    },
  }
}));
// Allow the local dev origin plus whatever public URL is pasted in
// PUBLIC_URL.txt, so an exposed build can call the API cross-origin. Requests
// with no Origin (same-origin, curl, server-to-server) are always allowed.
app.use(cors({
  origin(origin, cb) {
    if (!origin || allowedOrigins().includes(origin)) return cb(null, true);
    // A rejected origin gets no CORS headers, so browsers report the request as
    // blocked. Log it once per origin so a split deployment can be diagnosed
    // from the server log instead of guessing at the browser console.
    const key = String(origin);
    if (!blockedOriginsLogged.has(key)) {
      blockedOriginsLogged.add(key);
      console.warn(`[cors] blocked origin ${key}. Add it to CORS_ORIGINS or FRONTEND_URL.`);
    }
    return cb(null, false);
  },
  credentials: true
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());
// Personal documents — sick cards, payment receipts, Fayda ID scans, student and
// parent photos. These used to be served to anyone who could guess a filename,
// so a leaked URL exposed a student's medical records. They now require a valid
// signed-in session.
// Known limit for the remaining private folders: the check proves the caller is
// a real user, not that the file belongs to their school. Uploaded filenames are
// random (not the student's own name or ID), so they cannot be guessed, but a URL
// shared across schools is still readable by the other school's staff.
// Assignment handouts, student submissions and absence sick cards have dedicated
// owner-aware download routes; those folders are never served statically. A
// copied raw URL therefore cannot bypass the class/student or parent check.
const PRIVATE_UPLOAD_DIRS = new Set(['absence', 'receipts', 'registrations', 'family', 'assignments', 'transfers', 'applications', 'exam-evidence']);
// Application documents have no static URL at all: the only way to read one is
// the school-scoped applicant / registrar endpoint. Raw access is denied here
// even for a signed-in staff member, so a forwarded URL cannot leak a child's
// previous report card.
const OWNER_CHECKED_UPLOAD_DIRS = new Set(['absence', 'assignments', 'transfers', 'applications', 'exam-evidence']);

app.use('/uploads', (req, res, next) => {
  const seg = (req.path || '').split('/').filter(Boolean)[0];
  if (!seg || !PRIVATE_UPLOAD_DIRS.has(seg)) return next();

  if (OWNER_CHECKED_UPLOAD_DIRS.has(seg)) {
    return res.status(404).json({ error: 'Use the authenticated attachment endpoint.' });
  }

  const token = (req.cookies && req.cookies.token) ||
    (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.substring(7) : null);
  const payload = token ? verifyToken(token) : null;
  if (payload && payload.school_id) return next();

  // Applicants are not signed in, but the wizard still has to preview the
  // photo / Fayda scan it just uploaded. A plain <img src> cannot send a header,
  // so the same applicantToken that guards the wizard steps is accepted as a
  // query parameter, and only while that registration is still a draft.
  const applicantToken = req.query && req.query.applicantToken;
  if (seg === 'registrations' && applicantToken) {
    return mongoose_models.Registration
      .exists({ applicantToken: String(applicantToken), status: 'incomplete' })
      .then(ok => (ok ? next() : res.status(403).json({ error: 'Invalid registration session.' })))
      // A database failure must not fall through to "allow": that would let a
      // guessed token read another applicant's documents whenever the DB hiccups.
      .catch(() => res.status(503).json({ error: 'Could not verify this document. Please try again.' }));
  }

  return res.status(401).json({ error: 'Sign in to view this document.' });
}, express.static(path.join(__dirname, '..', 'uploads'), {
  dotfiles: 'deny',
  index: false,
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
  }
}));

const authRoutes = require('./routes/auth');
const chatRoutes = require('./routes/chat');
const chatModerationRoutes = require('./routes/chatModeration');
const examRoutes = require('./routes/exams');
const adminRoutes = require('./routes/admin');
const billingRoutes = require('./routes/billing');
const timetableRoutes = require('./routes/timetable');
const studentRoutes = require('./routes/student');
const proctorRoutes = require('./routes/proctor');
const learningRoutes = require('./routes/learning');
const bnexusRoutes = require('./routes/bnexus');
const notificationRoutes = require('./routes/notifications');
const superAdminRoutes = require('./routes/superadmin');
const superAdminPaymentsRoutes = require('./routes/superadminPayments');
const paymentCallbackRoutes = require('./routes/paymentCallbacks');
const miscRoutes = require('./routes/misc');
const featuresRoutes = require('./routes/features');
const eventRoutes = require('./routes/events');
const attendanceRoutes = require('./routes/attendance');
const examOversightRoutes = require('./routes/examOversight');
const ratingsRoutes = require('./routes/ratings');
const discussionRoutes = require('./routes/discussion');
const registrarRoutes = require('./routes/registrar');
const academicsRoutes = require('./routes/academics');
const familyRoutes = require('./routes/family');
const pollRoutes = require('./routes/polls');
const analyticsRoutes = require('./routes/analytics');
const plannerRoutes = require('./routes/planner');
const performanceRoutes = require('./routes/performance');
const absenceRoutes = require('./routes/absence');
const academicRoutes = require('./routes/academic');
const studentLifecycleRoutes = require('./routes/studentLifecycle');
const mealsRoutes = require('./routes/meals');
const cardsRoutes = require('./routes/cards');
const quizRoutes = require('./routes/quiz');
const practiceQuizRoutes = require('./routes/practiceQuizzes');
const profileRoutes = require('./routes/profile');
const transferRoutes = require('./routes/transfer');
const reportCardRoutes = require('./routes/reportCards');
const examGatewayRoutes = require('./routes/examGateway');
const aiToolsRoutes = require('./routes/aiTools');
const learningStudioRoutes = require('./routes/learningStudio');
const applicantRoutes = require('./routes/applicant');
const accountRoutes = require('./routes/account');
const recoveryRoutes = require('./routes/recovery');
const { blockStudyAiDuringExam } = require('./middleware/studyAiGuard');
const { runWithAIContext } = require('./services/aiProviders');

app.use('/api', schoolSuspensionGate);
// Tagged requests only: see middleware/oversight.js. Mounts alongside the
// suspension gate so a director cannot reach a switched-off workspace page by
// calling its API directly.
app.use('/api', oversightGate);

// Carry the signed-in school through the async AI call chain. Provider
// resolution (school key, platform key or Ollama) reads it instead of every AI
// helper growing a schoolId parameter. Scheduled jobs have no request, so they
// resolve to the platform provider exactly as before.
app.use('/api', (req, res, next) => {
  const token = (req.cookies && req.cookies.token) ||
    (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.substring(7) : null);
  const payload = token ? verifyToken(token) : null;
  if (!payload || !payload.school_id) return next();
  runWithAIContext({ schoolId: payload.school_id }, next);
});

app.use('/api/auth/recovery', recoveryRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/applicant', applicantRoutes);
app.use('/api/account', accountRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/exams', examRoutes);
// Student exam-session endpoints (/available, /:examId/session, /sync, /submit,
// /exam-result/:sessionId) live in student.js but the client calls them under
// /api/exams/*, so this mount is load-bearing, not a duplicate of the line above.
app.use('/api/exams', studentRoutes);
// Proctoring ingest (/proctor/events, /proctor/extension-ping, /proctor/consent).
// Its own file so the report-only ingest rules live in one place.
app.use('/api/exams', proctorRoutes);
// The timetable workspace has its own router so the schedule, configuration,
// conflict and publication rules stay in one place. It is mounted before the
// generic admin router; the generic router has no timetable paths.
app.use('/api/admin/timetable', timetableRoutes);
// Student-to-student chat safety. Mounted before the generic admin router so
// /api/admin/chat-monitor is owned by one narrow, auditable router.
app.use('/api/admin/chat-monitor', chatModerationRoutes);
// Director billing. Its own router so a suspended school can still reach
// /api/admin/billing/status while every other admin route stays blocked.
app.use('/api/admin/billing', billingRoutes);
app.use('/api/admin', adminRoutes);
  app.use('/api/admin/practice-quizzes', practiceQuizRoutes);
  // Cross-school exam generation (item 18). Its own mount because the whole
  // router sits behind a second, short-lived credential.
  app.use('/api/admin/exam-gateway', examGatewayRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/learning', learningRoutes);
app.use('/api/bnexus', blockStudyAiDuringExam, bnexusRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/superadmin', superAdminRoutes);
// Owner billing console. Mounted after the registry router so existing school
// suspend/reactivate endpoints keep their behaviour; plans, receipts, revenue
// and the billing pass come from here.
app.use('/api/superadmin', superAdminPaymentsRoutes);
// Provider webhooks. Public by design, and only accepted with a valid signature.
app.use('/api/payments', paymentCallbackRoutes);
// Mounted before the generic /api router below so its paths cannot be shadowed.
  app.use('/api/profile', profileRoutes);
  app.use('/api/transfer', transferRoutes);
  app.use('/api', miscRoutes);
app.use('/api/features', featuresRoutes);
// School events. Mounted under both prefixes: /api/events is the current
// client path, /api/features/events is the historical one. Both resolve to one
// router so there is exactly one set of write handlers and one authorisation
// model. It is mounted before the generic features router, which no longer owns
// any /events paths.
app.use('/api/features/events', eventRoutes);
app.use('/api/events', eventRoutes);
// School-wide attendance reporting, class history and CSV export. The register
// write/read remains under /api/features/attendance so existing clients keep one
// source of truth; this router only reads the same collections.
app.use('/api/attendance', attendanceRoutes);
app.use('/api/exam-oversight', examOversightRoutes);
app.use('/api/ratings', ratingsRoutes);
app.use('/api/discussion', discussionRoutes);
app.use('/api/registrar', registrarRoutes);
app.use('/api/academics', academicsRoutes);
app.use('/api/family', familyRoutes);
app.use('/api/polls', pollRoutes);
app.use('/api/analytics', analyticsRoutes);
// Personalized academic goals, tasks and study-plan recommendations.
app.use('/api/planner', plannerRoutes);
// Assessment performance and preliminary pass/fail prediction (student-scoped).
app.use('/api/performance', performanceRoutes);
app.use('/api/absence', absenceRoutes);
app.use('/api/academic', academicRoutes);
app.use('/api/admin/lifecycle', studentLifecycleRoutes);
app.use('/api/meals', mealsRoutes);
app.use('/api/cards', cardsRoutes);
app.use('/api/quiz', quizRoutes);
app.use('/api/ai', blockStudyAiDuringExam, aiToolsRoutes);
// BnexusAI Learning Studio: student-only context, learning tools and the saved
// learning library. Owner-scoped by the signed-in student's session.
app.use('/api/studio', learningStudioRoutes);
// Report cards: staff generation/publishing, plus the read-only views each
// portal asks for. Mounted here rather than inside student.js/family.js so the
// card logic lives in one file with its own access rules.
app.use('/api/report-cards/verify', reportCardRoutes.verifyRouter);
app.use('/api/report-cards', reportCardRoutes.staffRouter);
app.use('/api/student/report-cards', reportCardRoutes.studentRouter);
app.use('/api/family/report-cards', reportCardRoutes.parentRouter);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Single-port production mode: when the client build exists, serve the SPA from
// this server so one public URL (e.g. a Cloudflare tunnel to this port) serves
// both the built app and the API. Dev mode (Vite on :5173 against this API on
// :8080) is untouched — the block simply does nothing until `client/dist` is
// built. It sits after the /api 404 so unknown API paths still get JSON, never
// the SPA fallback.
const CLIENT_DIST = path.join(__dirname, '..', '..', 'client', 'dist');
if (require('fs').existsSync(path.join(CLIENT_DIST, 'index.html'))) {
  app.use(express.static(CLIENT_DIST, { index: false }));
  app.get(/.*/, (req, res) => res.sendFile(path.join(CLIENT_DIST, 'index.html')));
}

app.use((err, req, res, _next) => {
  console.error('[Error]', req.method, req.originalUrl, '-', err.message);
  if (err.stack) console.error(err.stack);
  // Only client errors (4xx) may echo their message back. Server errors can
  // carry Mongoose/driver internals, so they return a generic string and the
  // detail stays in the server log.
  const status = err.status || err.statusCode || 500;
  const message = status >= 400 && status < 500 ? (err.message || 'Request failed') : 'Server error';
  res.status(status).json({ error: message });
});

const PORT = process.env.PORT || 8080;
// Bind every interface so phones on the same Wi-Fi/hotspot can reach the app.
// 0.0.0.0 follows the machine's current DHCP address automatically while still
// accepting localhost, so the ngrok/cloudflared tunnel target keeps working.
const HOST = process.env.HOST || '0.0.0.0';
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/srms';

// The former `migrateMarkProvenance()` boot hook now lives in
// migrations/001-mark-provenance.js and is run by the migration runner, which
// records that it was applied so it does not re-run on every boot.

// Only bind the database and start listening when this file is executed
// directly (i.e. `npm start`). When imported by the test suite we just want the
// exported `app`, and the tests bring up their own connection + ephemeral port.
if (require.main === module) {
  mongoose.connect(MONGODB_URI)
    .then(async () => {
      console.log('Connected to MongoDB');
      // Pending schema/data migrations run before anything serves traffic, so the
      // app never starts against a half-applied schema. This replaces the old
      // unconditional `migrateMarkProvenance()` call.
      const { runMigrations } = require('./migrations');
      await runMigrations({ mongoose });
      const { startEventReminders } = require('./services/eventReminders');
      startEventReminders();
      // Strict exam sittings are closed by the server when their heartbeat goes
      // silent, so force-quitting the tab cannot leave a paper open forever.
      const { startExamLockdownWatchdog } = require('./services/examLockdown');
      startExamLockdownWatchdog();
      // Critical platform alerts (an unavailable service, an open incident, or
      // a school with no accountable director) only reach the owner if this
      // monitor is running.
      const { startPlatformAlertMonitor } = require('./services/platformAlerts');
      startPlatformAlertMonitor();

      // Auto-generate family attention reports once a day at 02:00 local time so
      // families see students who need attention (frequent absence, low marks,
      // grade decline, unacknowledged alerts) without staff having to run it.
      // Runs once at boot so the first login already has current flags.
      const { School } = require('./models');
      async function scheduleFamilyAttention() {
        const runForAllSchools = async () => {
          try {
            const schools = await School.find({}).select('_id').lean();
            const { getCurrentAcademicYear } = require('./services/academicYear');
            for (const s of schools) {
              try {
                const year = await getCurrentAcademicYear(String(s._id));
                if (!year) continue;
                await generateForSchool(String(s._id), year.name, 1);
                await generateForSchool(String(s._id), year.name, 2);
              } catch (e) {
                console.error(`[familyAttention] school ${s._id} failed:`, e.message);
              }
            }
            console.log('[familyAttention] daily generation complete for', schools.length, 'schools');
          } catch (e) {
            console.error('[familyAttention] daily generation failed:', e.message);
          }
        };
        await runForAllSchools();

        const nextRunDelay = () => {
          const now = new Date();
          const target = new Date(now);
          target.setHours(2, 0, 0, 0);
          if (target <= now) target.setDate(target.getDate() + 1);
          return Math.max(1000, target.getTime() - now.getTime());
        };

        const arm = () => {
          setTimeout(async () => {
            await runForAllSchools();
            arm();
          }, nextRunDelay());
        };
        arm();
      }
      scheduleFamilyAttention();

      WebSocketServer(server);
      server.listen(PORT, HOST, () => {
        console.log(`EduOS server running on ${HOST}:${PORT}`);
        if (HOST === '0.0.0.0' || HOST === '::') {
          for (const url of localNetworkUrls(PORT)) {
            console.log(`  LAN: ${url}`);
          }
        }
      });
    })
    .catch(err => {
      console.error('MongoDB connection error:', err.message || err);
      process.exit(1);
    });
}

module.exports = { app, server, mongoose };
