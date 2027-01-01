# BACKEND API + AUTH/PERMISSION LAYER INVENTORY

Date: Mon Oct 05 2026
Working Dir: C:\Users\user\OneDrive\Desktop\EduProject
Server Root: server/src


## 1. ROUTE FILES AND ENDPOINTS


### 1.1 AUTH ROUTES (module: auth) - file: server/src/routes/auth.js


- **POST** /admin/login - Auth: loginLimiter (rate limit, shared scope). Auth guard: none (public). Roles: none required. Desc: School admin/staff login (unified flow also exists); sets cookie token, returns admin info, redirect by role/suspension.

- **POST** /superadmin/login - Auth: loginLimiter. Guard: none. Roles: none. Desc: Platform owner login; sets token; forces password change if mustChangePassword true.

- **POST** /superadmin/change-password - Auth: passwordChangeLimiter. Guard: equireSuperAdmin (session must be portal=superadmin). Roles: superadmin. Desc: Change platform owner password; requires current password if not first-login.

- **POST** /login - Auth: loginLimiter, resets after success. Guard: none. Roles: auto-detects superadmin/admin/student/parent. Desc: Unified login; issues token (cookie), handles suspension checks, resumes exam if in progress.

- **POST** /logout - Auth: none. Guard: extracts token from cookie/Bearer (reads via getToken/erifyToken), clears cookie. Roles: any authenticated. Desc: Logs out, marks online=false for student/admin/parent.

- **GET** /me - Auth: none (public session check). Guard: verifies token if present. Roles: any. Desc: Returns {loggedIn, session}; for student reflects current suspension state from DB.

- **GET** /schools - Auth: none. Guard: none. Roles: none. Desc: Lists schools (id, name, premium).
- **POST** /school-request - Auth: none. Guard: none. Roles: none. Desc: Creates SchoolRequest (hashes admin password).


- **POST** /forgot-password - Auth: esetLimiter. Guard: none. Roles: none. Desc: Finds user by email (admin/student/superadmin/parent) and sends reset token (logs link if no SMTP). Always returns ok to avoid leaking emails.

- **POST** /reset-password - Auth: esetLimiter. Guard: none. Roles: none. Desc: Resets password using valid reset token (15 min expiry).
- **POST** /student/change-password - Auth: passwordChangeLimiter. Guard: equireStudentActive. Roles: student. Desc: Student self-service password change; skips current password if mustChangePassword (first login).
- **POST** /parent/change-password - Auth: passwordChangeLimiter. Guard: equireParent. Roles: parent. Desc: Parent password change; similar logic.


### 1.2 AUTH MIDDLEWARE LAYER (middleware/auth.js)


**JWT:**
- signToken(payload) - Uses JWT_SECRET (default dev key; env var JWT_SECRET), expiresIn from process.env.JWT_EXPIRES_IN || '7d'. (middleware/auth.js:6-8)
- erifyToken(token) - Returns payload or null on error. (10-16)
- getToken(req) - Reads from eq.cookies.token (cookie name: 	oken) OR Authorization: Bearer <token>. (18-23)


**Auth Guards (middleware functions):**
- equireStudent(req, res, next) - Verifies portal=='student'; on every request re-checks DB: student exists, not suspended; school not suspended. Sets eq.session and eq.student. Returns 401/403 on failure. (25-50)
- equireStudentActive - Delegates to equireStudent (backward compat). (52-56)
- equireAdmin - Verifies portal=='admin'; sets eq.session. (58-66)
- equireParent - Verifies portal=='parent'; loads Parent from DB (by schoolId+username), checks school suspended; sets eq.session, eq.parent. (69-89)
- equireDirector - equireAdmin then checks isDirector(session) (role 'admin' or 'director'). (122-129)
- equireAcademic - equireAdmin then allows isAcademic(session) or isDirector(session). (134-140)
- equireAcademicEdit - equireAdmin then requires isAcademic(session) only (director read-only). (155-162)
- equireRegistrarRole - equireAdmin then allows isRegistrar(session) or isDirector(session). (143-150)
- equireRegistrarEdit - equireAdmin then requires isRegistrar(session) only. (165-172)
- equireSuperAdmin - Verifies portal=='superadmin'; sets eq.session. (174-182)
- equireSchoolActive - Checks school.suspended; 403 if suspended. (186-195)


**Role Check Helpers (reusable):**
- isDirector(session) -> session.role === 'admin' || session.role === 'director' (91-93)
- isAcademic(session) -> session.role === 'academics' (97-99)
- isHomeroomTeacher(session) -> session.role === 'homeroom_teacher' (101-103)
- isSubjectTeacher(session) -> session.role === 'subject_teacher' (105-107)
- isRegistrar(session) -> session.role === 'registrar' (109-111)
- isAcademicStaff(session) -> ['academics','homeroom_teacher','subject_teacher'].includes(session.role) (114-116)
- isTeacher(session) -> includes academics, homeroom_teacher, subject_teacher, admin, director (118-120)


**Role Constants/Definitions:**
- Admin roles (from schema/AdminSchema enum): ['admin', 'academics', 'homeroom_teacher', 'subject_teacher', 'registrar'] (see server/src/models/index.js AdminSchema.role enum).
- Portals: dmin, student, parent, superadmin (stored in JWT payload.portal).
- Other roles used in logic: director is treated as equivalent to dmin in isDirector (role value may be 'admin' for directors in practice per middleware).


**Permission Enforcement Pattern:**
- Coarse role-based guards applied per route (middleware like equireAdmin, equireDirector, equireAcademicEdit, equireRegistrarEdit, equireSuperAdmin, equireStudent, equireParent).
- Reusable helpers (isDirector, isAcademic, etc.) used inline in routes for conditional checks.
- No generic equireRole(...roles) helper exported; instead specific middleware functions per permission case.
- No centralized per-action permission matrix file found. Enforcement is by applying appropriate middleware to each route/endpoint.


### 1.3 RATE LIMITING (middleware/rateLimit.js)


- In-memory fixed-window limiter. Window 15 min, default max 12 attempts. Keyed by IP + scope/path (scope drops path for shared budgets). Sets X-RateLimit-* and Retry-After headers. Sweeper drops stale buckets. (lines 1-102)
- Exported limiters:
  - loginLimiter - scope 'auth.login', max 12, shared across credential-checking endpoints (prevents spreading guesses). Used by: POST /admin/login, POST /superadmin/login, POST /login.
  - esetLimiter - scope 'auth.reset', max 5. Used by: POST /forgot-password, POST /reset-password.
  - passwordChangeLimiter - scope 'auth.password', max 8. Used by: POST /superadmin/change-password, POST /student/change-password, POST /parent/change-password.
- esetLoginLimiter(req) - Clears shared login budget after successful sign-in.


### 1.4 OTHER ROUTES (summarized)


**Key route files found (mounted in index.js):** admin.js, academics.js, academic.js, absence.js, analytics.js, auth.js, billing.js, bnexus.js, chat.js, discussion.js, exams.js, family.js, feeStructure.js, fees.js, features.js, learning.js, meals.js, misc.js, notifications.js, paymentCallbacks.js, polls.js, quiz.js, ratings.js, registrar.js, student.js, studentLifecycle.js, superadmin.js, superadminPayments.js


- **Admin routes** (server/src/routes/admin.js): Extensive admin endpoints - dashboard, students CRUD/suspend/restore, marks entry (batch/single), class list, subjects, teachers CRUD/assignments, exams management, pass rules, reports, analytics, settings, etc. Protected with equireAdmin plus role-specific middlewares (ensureDirectorsOnly, cademicLeadershipOnly, dmissionsOnly, marksEditorOnly, questionAuthorOnly, cademicDataOnly) depending on endpoint. Also exports cascadeStudentId used elsewhere.


- **Student routes** (server/src/routes/student.js): Dashboard, report card, exam history, exam-taking (available exams, start session, calculator unlock/lock with attempt limits, sync, submit, results with release gate), profile management. Uses equireStudent.
- **Exams routes** (server/src/routes/exams.js): AI question generation, generation status (polling). Protected by equireAdmin.
- **Chat routes** (server/src/routes/chat.js): Room management, messages, file uploads (magic-byte verification), voice notes; WebSocket integration.


- **Other route modules:** academic/academics, absence (requests workflow), analytics, billing (subscriptions/payments), bnexus (AI features), discussion, family (parent portal), fees/feeStructure, learning (resources), meals (kitchen/QR), notifications, polls, quiz (practice quizzes), ratings, registrar (admissions), studentLifecycle, superadmin, superadminPayments, paymentCallbacks, misc, features.


*Note:* This is a large codebase - the above summarizes. A full per-endpoint table with exact paths/methods/guards for every route would require enumerating each route definition. The key structural elements (auth, permissions, mounts, error handling, uploads, etc.) are captured in detail below.


## 2. SERVICES AND UTILS (complete inventory)


### 2.1 SERVICES (server/src/services/):


- **ai.js** - Purpose: AI integrations (BnexusAI). Exports: generateMCQQuestions, ollamaHealthCheck, moderateMessage, generateFeedback, generateStudyPlan, generatePracticeQuiz.
- **analyticsInsights.js** - Purpose: Analytics/insights generation. Exports: likely analytics helpers.
- **audit.js** (lines 1-11) - Purpose: Audit logging helper. Exports: logAudit({ schoolId, actorType, actorId, action, targetType, targetId, details }) - creates AuditLog entries (fire-and-forget with error logging).
- **behavior.js** - Purpose: Behavior tracking/scoring and warnings. Exports: updateBehaviorScore, issueProgressiveWarning, etc.
- **billingScheduler.js** - Purpose: Subscription billing evaluation/scheduler. Exports: startBillingScheduler (called in index.js on startup).
- **cbeBirr.js** - Purpose: CBE Birr payment integration.
- **communication.js** - Purpose: Chat/communication helpers; provides ctorFromSession (used by chat).
- **examGrading.js** - Purpose: Exam grading logic. Exports: gradeExam.
- **examLive.js** - Purpose: Exam live monitoring/proctoring helpers.
- **examSchedule.js** - Purpose: Exam scheduling (apply schedule transitions). Exports: pplySchedule, pplyScheduleBulk, computeItemAnalytics, MIN_SUBMISSIONS_FOR_ANALYTICS (used in admin).
- **markNotifications.js** - Purpose: Mark change notifications to teachers. Exports: loadPreviousMarks, publishMarkChanges (used in admin marks entry).
- **markScore.js** - Purpose: Mark computation/sync. Exports: syncExamMark, esyncForExam, utoMarkStatus, setManualMark, esolveScore.
- **payments.js** (lines 1-228) - Purpose: Payment/subscription lifecycle. Exports: startOfDay, ddDays, ddMonths, clampDate, daysUntilDue, eminderFor, evaluateSubscription, ecomputeStatus, erifyPayment, plus more helpers for payment verification/management.
- **receiptExtractor.js** - Purpose: Extract payment receipt data (text extraction). Exports: extractFromText (used in admin enrollment when parsing payment raw text).
- **schoolAnalytics.js** - Purpose: School-level analytics.
- **teleBirr.js** - Purpose: TeleBirr payment integration. Contains QR code references (qr/qrcode fields).


### 2.2 UTILS (server/src/utils/):


- **accountIds.js** (1-82) - Purpose: Account ID/username generation shared by wizard and registrar enrollment. Exports: schoolPrefix, generateStudentId (atomic  on School.idSeq to avoid collisions), generateUsername, generateUniqueUsername, splitName.
- **learningUpload.js** (1-42) - Purpose: Multer config for learning resources. Exports: upload, uploadFields, LEARN_UPLOAD_DIR, THUMB_UPLOAD_DIR. Allowed: includes images, pdf/doc/ppt/xls/txt/zip/media. Max 80MB. Separate thumbs dir.
- **mailer.js** (1-75) - Purpose: Email sending with SMTP fallback to console. Exports: sendResetEmail, sendEmail, APP_URL. Falls back to logging reset link if SMTP not configured.
- **tokens.js** (1-19) - Purpose: Crypto token generation. Exports: generateWsToken, generateSecureToken, generateVerificationToken.
- **upload.js** (1-37) - Purpose: Generic disk uploader helper. Exports: makeUploader(subdir, allowedExts, maxMb) returning { upload, UPLOAD_DIR, urlPrefix }. Creates subdir under server/uploads. Default allowed exts include common types.
- **uploadLimits.js** (1-70) - Purpose: Centralized upload size limits and error description. Exports: MB_TO_BYTES, constants (PHOTO_MB=5, DOC_MB=10, VOICE_MB=8, CHAT_FILE_MB=20, LEARNING_MB=80), describeUploadError(err, maxMb) - maps multer error codes to user-friendly messages.


## 3. server/src/index.js (app setup, middleware order, mounts, WebSocket, cron/scheduler, error handling)


**App setup:**
- Express app + http server (lines 64-65).
- equire('dotenv').config() (1).
- DB: mongoose_models imported (11); connects in if (require.main === module) (234-250), runs migrateMarkProvenance() on connect (238), starts billing scheduler via startBillingScheduler() from services/billingScheduler (239), initializes WebSocket via WebSocketServer(server) (241).
- Exports: { app, server, mongoose } (252).


**Middleware order (early to late):**
1. helmet({ crossOriginResourcePolicy: false }) (67)
2. cors({ origin: 'http://localhost:5173', credentials: true }) (68)
3. express.json({ limit: '10mb' }) (69)
4. express.urlencoded({ extended: true, limit: '10mb' }) (70)
5. cookieParser() (71)
6. /uploads route with custom auth middleware (83-116) - checks private dirs (bsence, receipts, registrations, family), requires valid session token (payload.school_id) or applicantToken for egistrations with status 'incomplete' (database check); otherwise 401/403. Falls through to express.static for non-private dirs. Static config: dotfiles deny, index false, sets security headers (X-Content-Type-Options, CSP sandbox, Cache-Control private no-store).
7. pp.use('/api', schoolSuspensionGate) (147) - applied to all /api routes.


**School suspension gate (schoolSuspensionGate, lines 28-62):**
- Exempt prefixes: /api/auth, /api/health, /api/superadmin, /api/admin/billing, /api/payments, /api/registrar/settings. (15-22)
- Extracts token from cookie or Bearer; if payload has school_id and portal in {admin, student, parent}, checks school.suspended from DB. If suspended: returns 403 { error: 'school_suspended', schoolSuspended: true, reason }. (30-60)
- Special case for admin directors: allows access to specific directorPaths (/api/admin/billing, /api/admin/fees, /api/admin/export, /api/admin/settings, /api/admin/dashboard, /api/admin/me, /api/admin/notifications) even if suspended. (42-50)


**Route mounts (/api/*):**
- /api/auth -> authRoutes (149)
- /api/chat -> chatRoutes (150)
- /api/exams -> examRoutes (151), then also /api/exams -> studentRoutes (155) - *note:* student exam-session endpoints mounted under same path as examRoutes (load-bearing per comment)
- /api/admin -> adminRoutes (156)
- /api/admin/billing -> billingRoutes (157)
- /api/payments -> paymentCallbackRoutes (158)
- /api/student -> studentRoutes (159)
- /api/learning -> learningRoutes (160)
- /api/bnexus -> bnexusRoutes (161)
- /api/notifications -> notificationRoutes (162)
- /api/superadmin -> superAdminRoutes (163), then also /api/superadmin -> superAdminPaymentsRoutes (164)
- /api -> miscRoutes (165)
- /api/features -> featuresRoutes (166)
- /api/ratings -> ratingsRoutes (167)
- /api/discussion -> discussionRoutes (168)
- /api/registrar -> registrarRoutes (169)
- /api/academics -> academicsRoutes (170)
- /api/family -> familyRoutes (171)
- /api/polls -> pollRoutes (172)
- /api/analytics -> analyticsRoutes (173)
- /api/absence -> absenceRoutes (174)
- /api/academic -> academicRoutes (175)
- /api/fee-structure -> feeStructureRoutes (176)
- /api/admin/lifecycle -> studentLifecycleRoutes (177)
- /api/fees -> feesRoutes (178)
- /api/meals -> mealsRoutes (179)
- /api/quiz -> quizRoutes (180)


**Health check:**
- GET /api/health - returns { status: 'ok', timestamp } (182-184)


**Error handling:**
- 404 for /api - pp.use('/api', ...) returns 404 json { error: 'Not found' } (186-188)
- Global error handler: pp.use((err, req, res, _next) => { console.error('[Error]', req.method, req.originalUrl, '-', err.message); if (err.stack) console.error(err.stack); res.status(err.status || 500).json({ error: err.message || 'Server error' }); }) (190-194) - **Shared centralized error handler**.
- Validation errors: **express-validator** is a dependency (v7.3.2 in package.json). Usage not fully enumerated here; validation middleware likely used in routes (e.g. check/validationResult). Convention appears to be returning { error: '...' } on validation failures.


**WebSocket hub:**
- Imported from ./ws (9); initialized via WebSocketServer(server) after DB connect (241). Implementation in server/src/ws.js (627 lines) - handles chat rooms, notifications, exam live updates, timers, broadcast helpers. Exports WebSocketServer and helpers like 
otifyAdmins, roadcastToRoom, etc.


**Scheduled/cron jobs:**
- Billing scheduler started via startBillingScheduler() from services/billingScheduler in startup path (239). (See services/billingScheduler.js for implementation details.)
- Migrations: migrateMarkProvenance() runs at startup (204-229) - backfills Mark.provenance fields.
- In-memory rate limiter has a sweeper interval (setInterval) to drop stale buckets (middleware/rateLimit.js lines 15-22).


## 4. ERROR HANDLING CONVENTIONS


- **Shared error handler:** server/src/index.js lines 190-194 - catches unhandled errors, logs method/url/message and stack, returns 500 or err.status with { error: err.message || 'Server error' } (JSON).
- **Validation:** express-validator ^7.3.2 installed. Routes commonly use validation chains; when validation fails, routes typically return 400 with { error: '...' } (pattern seen in auth routes). Exact validation usage varies per route module.
- **Auth errors:** Return 401 for unauthorized (missing/invalid token), 403 for forbidden (wrong role, suspended). Examples in auth middleware.
- **Not found:** 404 JSON for unmatched /api routes (186-188).


## 5. FILE UPLOADS


- **Multer configuration:** Used in utils/upload.js (generic makeUploader), utils/learningUpload.js (specific for learning), outes/chat.js (chat and voice), and route-level uploaders (e.g. admin enrollment uses makeUploader for registrations).
- **Storage paths:**
  - Generic: server/uploads/<subdir>/ via makeUploader(subdir, ...) (upload.js creates dir recursively).
  - Learning: server/uploads/learning/ and server/uploads/learning/thumbs/ (learningUpload.js).
  - Chat: server/uploads/chat/ (chat.js).
  - Filenames: Crypto-random names with original extension (e.g. ${Date.now()}_) - prevents guessing/overwrites.
- **Size limits (centralized in utils/uploadLimits.js):** PHOTO_MB=5, DOC_MB=10, VOICE_MB=8, CHAT_FILE_MB=20, LEARNING_MB=80. Chat voice has separate 8MB cap (chat.js line 22); chat files 20MB (line 21). Learning resources 80MB (learningUpload.js line 8). Enrollment/docs often use DOC_MB via makeUploader.
- **Allowed types:** Vary by uploader - images/PDFs/docs/media allowed; learning allows broad set (includes video/audio/ebooks/archives). Chat does magic-byte verification for certain types to prevent content spoofing (chat.js lines 61-76).
- **Routes accepting uploads (examples):**
  - Chat: POST /api/chat/file (chat.js line 101), POST /api/chat/voice (119)
  - Admin enrollment: POST /api/students (admin.js) uses enrollment uploader with fields for studentPhoto, reportCard, parentPhoto, studentFayda, parentFayda, receipt
  - Learning: uploadFields for file + thumbnail
  - Other modules (registrar, features, etc.) use upload helpers as appropriate.
- **Private upload serving:** /uploads middleware (index.js 83-116) restricts access to private dirs bsence, receipts, registrations, family to authenticated sessions (payload.school_id). For egistrations, allows pplicantToken query param if corresponding Registration exists with status 'incomplete' (DB lookup). Sets security headers on static responses.


## 6. PDF/Excel/CSV/QR GENERATION


**CSV export:** Found in server/src/routes/admin.js:
- Line ~1958-1964: Students CSV export - generates CSV with headers and rows, sets Content-Type: text/csv, Content-Disposition: attachment; filename='students.csv' (returns raw CSV string).
- Line ~1972-1980: Marks CSV export - similar for marks.


**QR Code generation:**
- qrcode package installed (v1.5.4 in package.json).
- server/src/routes/meals.js:
  - Line 3: const QRCode = require('qrcode'); (meals.js)
  - Lines ~544, 574: QRCode.toString(s.cardCode, { type: 'svg', margin: 1, width: 240 }) - generates SVG QR codes for student meal cards.
- Also referenced in 	eleBirr.js (line 146): reads qrCode/qrcode fields from response.


**PDF/Excel:**
- Search patterns: pdfkit, PDFDocument, exceljs, xlsx - **not found** in server/src codebase (grep results show xlsx only in allowed file extensions lists in upload configs, not as imports/usages). So no PDF generation or Excel (xlsx/exceljs) implementation found in backend source. CSV exports exist as manual string generation. QR code generation implemented via qrcode package.


## 7. AUDIT LOGGING


- **Helper:** server/src/services/audit.js exports logAudit({ schoolId, actorType, actorId, action, targetType, targetId, details }) creating AuditLog entries (errors swallowed).
- **Model:** AuditLogSchema (models/index.js ~517-529): schoolId nullable, actorType in ['admin','superadmin','system','ai'], action required, targetType, targetId, details object, createdAt.
- **Usage:** logAudit called from admin/exams routes for audit trail.


## 8. RATE LIMITING / SECURITY CONFIGURATION


**Rate limiting (see section 1.3 for details):**
- In-memory fixed-window via middleware/rateLimit.js. Window 15 min (900000ms), default max 12.
- Login: shared scope 'auth.login' (max 12) across login endpoints; resetLoginLimiter after success.
- Password reset: 'auth.reset' (max 5).
- Password changes: 'auth.password' (max 8).
- Headers: X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After on 429.


**Helmet:**
- pp.use(helmet({ crossOriginResourcePolicy: false })) in index.js line 67.


**CORS:**
- pp.use(cors({ origin: 'http://localhost:5173', credentials: true })) in index.js line 68.


- Static uploads for private dirs set: X-Content-Type-Options nosniff, CSP default-src 'none'; sandbox, Cache-Control private no-store. (index.js 111-115)
- Private upload dirs require auth token or applicantToken for registrations (index.js 83-116).
- Chat uploads do magic-byte verification (chat.js 61-76).

