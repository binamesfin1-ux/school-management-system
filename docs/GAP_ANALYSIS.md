# EduOS — Feature & Architecture Gap Analysis (Stage 1)

Status: inspection only. No application behaviour was changed to produce this document.
Method: full read of the data layer (`server/src/models/index.js`, 57 models), the API surface
(261 route declarations across 29 routers), the auth/permission layer, and the React client
(145 JSX files, 19 CSS files, 134 routes).

---

## 1. Architecture baseline (what EduOS actually is)

| Layer | Reality |
|---|---|
| Frontend | React 19 + Vite 8 + react-router-dom 7, plain CSS with design tokens. **No UI kit.** |
| Backend | Express 5 + Mongoose 9, JWT (httpOnly cookie **and** `localStorage`), `ws` WebSocket hub |
| Database | MongoDB, single database, **57 models all defined in one file**, no migration framework |
| Auth | `server/src/middleware/auth.js`; roles `admin`(director) / `academics` / `registrar` / `homeroom_teacher` / `subject_teacher` |
| Uploads | `multer` to `server/uploads/<dir>`, centrally capped in `utils/uploadLimits.js` |
| QR | `qrcode` already installed — but currently used **only** for meal cards |
| Tests | `node --test` on the server (178 passing). **No client test runner.** |

---

## 2. Correction to the brief: much of this already exists

The request assumed a largely empty system. It is not. The following requested areas
**already exist and must be extended, not rebuilt**:

| Requested area | Existing implementation | Reality |
|---|---|---|
| Academic years / terms / semesters | `AcademicYear`, `Term`, `Semester` models + `/api/academic` | Solid, already reusable |
| Grading system | `GradeScale`, `PassRule` models, per school & grade | Configurable already |
| Subjects | `Subject` model + `/api/admin/subjects` (academics-managed) | Exists |
| Teacher→subject/class assignment | **`TeacherAssignment` model already exists** | Exists, but has no academic-year/term scoping and **no conflict detection** |
| Attendance (daily) | `Attendance` model + `/api/features/attendance/*` | Exists with 6 statuses incl. `excused`, `approved_absence` |
| Timetable | **`TimetableEntry` model + admin CRUD + student view already exist** | Exists; **no `Period` model, no conflict detection** |
| Homework/assignments | `Assignment` + `AssignmentSubmission` models, teacher & student pages exist | Exists; **no status workflow (draft/published/closed/graded)** |
| Exams & question bank | `Exam`, `ExamQuestion`, `QuestionBank`, `ExamSession`, `ExamAnswer` + full UI | Mature |
| Marks entry | `Mark` model + marks-entry, student-marks, print-class-results | Exists |
| Report card | `GET /api/student/report-card` + `student/ReportCard.jsx` (print only) | Partial — **no PDF, no transcript, no template** |
| Fees & payments | `StudentFeeAccount` ledger, `SchoolPaymentSettings`, `Payment`, billing/subscription | Exists |
| Notifications | `Notification` model + `/api/notifications/*` + bell/centre UI | In-app only |
| Parent portal | `ParentLayout` + 6 pages, `FamilyMessage`, `FamilyReport`, multi-child via `studentIds` | Exists |
| Student lifecycle | `studentLifecycle.js`: promote / transfer / withdraw / reactivate | **Thin stubs — see §5** |
| Emergency contacts | `Student.emergencyContacts[]` `{name, relation, phone, email}` | Basic only |
| Previous school | `Student.previousSchool` | Basic only |
| Student documents | `Student.documents[]` `{filePath, fileName, uploadedAt, uploadedBy}` | No type/description/preview/versioning |
| Student status | `Student.status` enum incl. graduated/transferred/withdrawn/suspended/inactive | **No status *history*** |
| Chat / realtime | Full WS chat + family threads + WebRTC calls | Exists |
| Audit log | `AuditLog` model + `services/audit.js` + `/api/admin/audit` | Exists, coarse |
| Card + QR | `Student.cardCode` + `/api/meals/cards` + `admin/IdCards.jsx` | **This is a MEAL card, not a student ID card** |

**Genuinely absent entirely:** Transportation (bus/driver/route/assignment) — no model, route,
page or component. Also absent: `Result` model & approval workflow, `Transcript`, `Curriculum`,
`Period`, `Classroom`, `Grade`/`Section`/`Class`/`Department` entities, admission history,
promotion/transfer/graduation record models, student ID cards, backup subsystem, 2FA.

---

## 3. The blocking architectural gap: there is no Class/Section/Department entity

This is the most consequential finding, because it blocks Stages 3, 7 and 9.

- `Student.grade` is a raw `Number`. `Student.section` is a raw `String`.
- `Subject.gradeLevel` is a `Number`. `TimetableEntry.gradeLevel`/`section` are raw values.
- There is **no `Grade`, `Section`, `Class` or `Department` model anywhere.**

Consequence: grades/sections cannot carry their own metadata, cannot be renamed without a
mass data migration, cannot be ordered for promotion, cannot hold a homeroom teacher, and cannot
be validated. Every requested feature that says "select class/section/grade" has to be built on
raw scalars.

**Recommendation:** introduce `Grade`, `Section` (or a single `Classroom` = grade+section) and
`Department` models **before** Stage 3, with a backfill migration from the existing scalar values,
and keep `Student.grade`/`Student.section` in sync as a denormalised cache so nothing breaks.

Naming caution: the name `Room` is **already taken** by the chat room model. A physical classroom
model must use a different name (e.g. `Classroom`).

---

## 4. Missing capabilities, by requested area

### Student management
- Address: **absent** on `Student` (no country/region/city/sub-city/woreda/kebele/postal).
- Emergency contacts: need altPhone, address, `isPrimary`, and validation.
- Admission history: no record. `Registration` covers the wizard only.
- Status history: absent (only current `status`).
- Promotion/transfer/graduation records: no dedicated models.
- Documents: no `type`, `description`, preview, version, or permission model.
- Bulk import: **absent** (single create only, via `/api/admin/students`).
- Profile audit timeline: `AuditLog` is generic but no student-scoped timeline endpoint.

### Student ID cards
Does not exist. `Student.cardCode` is currently a meal-card QR token generated by `meals.js`.
Reusing that field for ID cards would entangle two unrelated lifecycles and break meal scanning.
A separate `StudentCard` model (issue/renew/replace, expiry, status, history) is required, and the
card code must be a signed, non-guessable token carrying **no** sensitive data.

### Academic management
- `TeacherAssignment` exists but lacks academicYear/term/period scoping and **conflict checks**.
- Homeroom teacher lives as `Admin.homeroomGrade`/`homeroomSection` scalars with **no start/end
  date and no history**, so assignment history is impossible today.
- `Curriculum`: absent.
- `Period`: absent (period is a bare `Number` in `TimetableEntry`).
- `Classroom` allocation: absent; the timetable has a free-text `room` string, so double-booking
  is undetectable.

### Attendance
Core exists. Missing: monthly/term/annual aggregation endpoints, percentage calculation driven by
configurable rules, class and individual reports, parent absence notification on `absent`
(no automatic trigger exists today — `AbsenceRequest` is a *separate*, manual workflow), and
QR scan attendance. Note `/api/meals/scan` already does a QR-style scan for meals, so there is a
precedent to generalise.

### Examination & results
- **No `Result` model and no approval workflow.** `Exam.status` is only `pending|active|closed`.
- `Mark` has no state; nothing distinguishes draft from approved from published.
- Audit trail for mark changes exists only via the generic `AuditLog`.
- Report card is print-only; no transcript; no configurable template; no PDF.

### Transportation
Entirely absent. Must be feature-flagged per school.

### Teacher management
`Admin` is the staff record and is reused everywhere (no duplicate teacher table — correct).
Missing: subjects array, qualifications, department, photo, employee fields, documents, leave,
workload computation. Payroll: correctly absent — only integration points are needed.

### Notifications
In-app only. No channel model, no per-type enable/disable configuration, no templates, no
delivery history/status. SMS/email would need providers.

### Dashboard & Reports
`charts.jsx` already provides 7 hand-rolled SVG chart types — reusable, no chart library needed.
`/api/analytics` has several role-guarded endpoints. No Reports Center, no Excel export, no saved
report filters.

### School settings
`School` has almost no configuration: no logo, address, phone, email, branding, current
academic year pointer, attendance rules, fee-type catalogue, notification settings, or
report-card template. `AcademicYear.isCurrent` exists as a flag but `School` has no
`currentAcademicYear` reference.

---

## 5. Corrections and defects to fix in existing code

These are live issues found during inspection, not new features:

1. **`/api/features/*` has no role scoping at all.** Attendance, timetable, assignments and events
   are guarded only by `requireAdmin`/`requireStudent`. Any teacher and the registrar can edit any
   timetable entry and mark attendance for any class. This must be fixed *before* those modules
   grow more features.
2. **`/api/admin/lifecycle/*` has no role guard** on the route (the handler checks director inline).
   Promote/transfer/withdraw are single-student, auto-increment `grade += 1`, ignore academic year
   and section entirely, have **no bulk support and no duplicate/idempotency guard**, and transfer
   sets `withdrawnDate` (a bug — a transferred student should not get a withdrawal date).
3. **`requireAdmin` never re-checks the database**, unlike `requireStudent`/`requireParent`. A
   suspended or deleted staff account keeps full access for the remaining token lifetime (7 days).
4. **`GET /api/analytics/subjects` has no auth middleware** and dereferences `req.session`.
5. **`SchoolPaymentSettings.feeStructure` refs a `FeeStructure` model that does not exist.**
6. **Private uploads are authenticated but not school-scoped** — any authenticated user of any
   school who knows a URL can read another school's file (acknowledged in a comment at
   `server/src/index.js:76-80`).
7. **WebSocket `admin_broadcast` / `admin_exam_control` / call signalling have no role or ownership
   check** — any authenticated socket can invoke them.
8. **`express-validator` is installed but never used.** Validation is hand-rolled and inconsistent.
9. **No migration framework.** Schema changes need a reversible, versioned runner before Stage 2.
10. **Data-integrity inconsistency:** `studentId` is a `String` in ~14 models, but
    `StudentFeeAccount.studentId` is an `ObjectId` ref. `Mark.studentId` declares `ref: 'Student'`
    against a String field, so the ref never populates.
11. **`.lb` label class is defined only in `login.css`** but used in 20 files, so most labels render
    unstyled.
12. **13 CSS tokens are used but never defined** (e.g. `--border`, `--surface`, `--text-soft`).
    `var(--border, var(--border-subtle))` is a double-undefined fallback and resolves to nothing.
13. **`admin.css` — the shared shell for all four staff/family portals — has zero media queries.**
    A fixed 240px sidebar with `margin-left: 240px` and no mobile override means the admin,
    academics, registrar and parent portals are unusable on a phone. This directly blocks the
    responsiveness requirement.
14. **No shared UI primitives.** No `Modal`, `Table`, `Pagination`, `Toast`, `ConfirmDialog`,
    `FileUpload` or form wrapper — every page reimplements them, and 55 click handlers sit on
    non-interactive elements.
15. **`RoleRoute` is used on exactly one route.** Portal-level guarding is the only client check;
    the client is not a security boundary.
16. **Stale-token bug:** student and parent `ChangePassword` do not persist the re-issued token
    (superadmin does), so after a forced password change those portals' WebSockets keep a revoked
    token — likely related to the chat symptom being investigated.
17. Dead code: `SuperAdminLayout.jsx` (never imported), `admin/QuestionBank.jsx` (no route).
18. Three source files contain double-encoded UTF-8 (mojibake) in emoji.

---

## 6. Missing libraries (must be decided before Stages 2–13)

| Need | Current state | Recommendation |
|---|---|---|
| PDF generation | **none** (print CSS only) | `pdfkit` server-side for report cards, transcripts, ID cards |
| Excel/CSV read+write | none (hand-rolled CSV blob) | `exceljs` or `papaparse` for bulk import/export |
| QR | `qrcode` ✅ present | reuse; do not add another |
| Charts | 7 hand-rolled SVG types ✅ | extend `charts.jsx`; do not add a library |
| Validation | installed, unused | adopt `express-validator`, or add `zod` and standardise |
| Migrations | none | add a small versioned runner |
| Client tests | none | add a runner before the UI multiplies |
| SMS / Email | none | provider adapters behind the notification layer; stub if unavailable |

---

## 7. Proposed staging (revised)

The brief's 15 stages are workable, with three reorderings:

- **New Stage 1.5 — Foundations** (must precede everything else):
  versioned migrations; shared client primitives (`Modal`/`Table`/`Pagination`/`Toast`/`Form`/
  `FileUpload`); define the missing CSS tokens; add responsive breakpoints to `admin.css`;
  adopt `express-validator`; introduce `Grade`/`Section`/`Department`/`Classroom` with backfill.
  Rationale: Stages 2–13 each need these. Without them the project accumulates ~10 duplicate
  modal implementations and a dozen raw grade/section literals.
- **Stage 14 (security) moves earlier, partially.** Fixing items §5.1–§5.7 is not cosmetic: the
  unscoped `/api/features/*` and lifecycle routes are permission holes that new features would
  inherit. Do the RBAC tightening alongside Stage 2 rather than at the end.
- **Stage 2** then covers student records (address, emergency contacts, admission/status history,
  real promotion/transfer/graduation with bulk + idempotency) and a genuine `StudentCard` model
  kept separate from meal cards.

---

## 8. Decisions needed before Stage 2

1. **Grade/section model shape** — `Grade` + `Section` separately, or one `Classroom`
   (grade+section) entity? This choice propagates into every later stage.
2. **PDF strategy** — server-side `pdfkit` (consistent, scriptable, no browser dependency) or
   client-side print-to-PDF? Server-side is recommended for official documents.
3. **Promotion semantics** — does promoting a student into a new academic year copy their `Mark`
   rows forward, or does history stay keyed by academic year (recommended) and new marks simply
   accumulate per year?
4. **Emergency contact shape** — embedded subdocuments on `Student` (recommended, matches the
   existing `documents`/`previousSchool` convention) or a separate collection?
5. **Grading scale** — reuse the existing `GradeScale` per grade, and add a school-level default?
6. **SMS/email providers** — are real credentials available, or should Stage 11 ship with the
   channel model plus a logging adapter?