# BnexusAI 2.0 — School Operating Agent Architecture

## Purpose

BnexusAI 2.0 extends the existing EduProject assistant from a role-aware data
assistant into a bounded school operating agent. It answers from real backend
data, exposes only the tools the signed-in role already holds, asks for explicit
confirmation before consequential actions, runs role-scoped diagnostics, builds
report previews from authorized modules, and keeps every meaningful step
auditable.

The design deliberately reuses EduProject's existing services instead of
building a parallel AI system:

- `bnexusContext.js` derives identity and scope from the verified session.
- `bnexusTools.js` / `bnexusAcademicTools.js` remain the authorized tool layer.
- `exportCenter.js` remains the single definition of export datasets, fields,
  filters, school isolation and CSV escaping.
- `promotion.js`, `reportCard.js`, `academicYear.js`, `schoolAnalytics.js` and
  `bnexusDataQuality.js` remain authoritative for their domains.

The model never touches the database and never chooses a permission. It can only
select from the tools the current role may use.

## Request flow

```
browser
  │  POST /api/bnexus  { action: 'chat', message, history, confirmId? }
  ▼
routes/bnexus.js
  │  authenticate → buildUserContext(payload) → live role + school + permissions
  ▼
bnexusEngine.js
  │  1. identity / memory shortcuts
  │  2. deterministic router (bnexusRouter.js)
  │  3. conversation focus for read-only follow-ups (bnexusFocus.js)
  │  4. bounded model agent fallback (bnexusAgent.js), limited to availableTools(ctx)
  │  5. tool execution through bnexusTools.js
  │  6. confirmation gate for Level 2 actions
  │  7. audit + narration
  ▼
real EduProject services / Mongo models
```

Every tool re-checks authorization and data scope from the context. The
deterministic router is the first pass; the agent is a fallback for loose
phrasing and can only call tools that `availableTools(ctx)` already allows.

## Capability registry

`server/src/services/bnexusCapabilities.js` is the declarative catalogue of every
operation the assistant can discover. It is metadata only:

- tool name, module, label, example prompt
- allowed roles
- risk (`read` or `consequential`), level, confirmation flag
- reversibility, consequences, inputs, result shape, workspace link

`availableTools(ctx)` is derived from the registry, filtered by role and by
whether an implementation exists. The tool layer remains the authoritative
permission check.

## Action and navigation tools

`server/src/services/bnexusActions.js` is the write/action half of the tool
layer. Each action wraps the same domain service or rule the corresponding
screen uses; none of them performs a raw database write or invents a new
permission:

| Tool | Who can use it | What it really does |
| --- | --- | --- |
| `navigate` | Every BnexusAI role | Returns a whitelisted page key resolved to the role's real route |
| `request_leave` | Student and staff | Creates a student absence/leave request or a staff leave request |
| `decide_leave` | Homeroom teacher, academics, director | Decides a pending request only when the server-stamped approver roles include the actor |
| `record_attendance` | Homeroom teacher | Writes one register row for the teacher's own homeroom class |
| `enter_mark` | Homeroom teacher, subject teacher, academics | Saves a manual mark within the actor's class/subject scope |
| `create_assignment` | Teachers, director | Creates a draft or published assignment through the existing ownership rules |
| `grade_submission` | Assignment author, director | Grades a real submission within the assignment maximum |
| `submit_assignment` | Student | Hands in the student's own written response |
| `create_subject` | Academics | Creates a curriculum subject through `subjectCenter` |
| `generate_report_cards` | Academics, director | Runs the existing report-card service for a class |
| `save_timetable_slot` | Academics | Saves one lesson through the timetable service's conflict checks |
| `create_event` | Event-managing roles | Creates a draft or published event through the events service |
| `update_my_profile` | Every BnexusAI role | Updates only the signed-in user's own display/contact details |
| `update_student_contact` | Registrar | Updates a student's email or phone with shared validation |
| `reject_application` | Registrar | Rejects a pending application with a recorded reason |
| `set_student_status` | Director | Suspends or restores a student and records the status history |

The tool layer re-derives the actor, school, role and class/subject scope from
`ctx` on every call. A role that cannot do the operation on its normal screen is
refused here with the same reason.

### Confirmation and audit model

Consequential tools are Level 2 and confirmation-gated:

1. The first pass validates the request and returns a preview. Nothing is
   written.
2. The engine stores a pending action bound to `{tool, args, user, school}` and a
   hash of the args, with a 15-minute TTL.
3. The confirmed pass re-checks the pending record, re-runs the tool with
   `{ confirmed: true }`, and only then commits.
4. The tool re-validates authorization and business rules again before writing.
5. The engine writes an audit row whose action is the tool's real operation, for
   example `bnexusai.attendance_mark.confirmed`, with the actor, role, tool,
   request, target type/id and operation details.

A confirmation prepared by one user cannot be executed by another, and a changed
argument set invalidates the pending action. Navigation and failed reads are
audited without a confirmation step.

Action and navigation tools return `direct: true` results. The engine returns
their summary and blocks verbatim instead of asking the model to narrate them,
so a model cannot invent a side effect, hide a failure or claim a write that did
not happen.

### Navigation

`navigate` accepts a logical page key or a small alias set (`home`, `grades`,
`schedule`, `absence`, ...). The key is resolved through `NAV_PAGES`, which maps
each role to a real route in `App.jsx`. A page that is not in the role's
workspace is denied, and unknown keys are rejected rather than guessed.

Navigation is delivered as a structured client action. The assistant does not
force a redirect and never accepts an arbitrary URL from the model; the UI
renders a safe "Open page" button and the user chooses whether to go there.

## Authorization and isolation

- Superadmin is refused at the BnexusAI route.
- Student identity comes from the verified student session; tools use the
  student's own record only.
- Staff identity is re-read from `Admin` on every request, so demotion or
  deactivation takes effect immediately.
- Registrar and Academics remain separate; neither inherits the other's
  configuration or admission powers.
- Directors keep oversight of the whole school without gaining new powers.
- Cross-school access is denied because every query is scoped by the context
  `schoolId`; confirmation records are bound to `{tool, args, user, school}`.
- Prompt-injection phrases are handled by the router and are never allowed to
  steer tool selection.

## Diagnostics

`server/src/services/bnexusDiagnostics.js` performs a read-only scan and
classifies findings as `critical`, `warning`, `recommendation` or `info`. Every
finding carries a module, evidence, affected count and a recommended next step.

Role scope:

| Role | Scope |
| --- | --- |
| Director / admin | Whole school |
| Academics | Academic configuration, exams, marks, report cards, promotion, staffing |
| Registrar | Registration, admissions, transfers, data quality |
| Teacher / student | Not available (explicit denial) |

The scan never writes or fixes data. It reports what it observed and links the
user to the workspace where they can act.

## Confirmed exports

`export_preview` is a Level 2 action:

1. First pass uses `exportCenter.prepareExport` + `countRows` to show the exact
   dataset, scope, row count and field count. No file and no action block are
   produced.
2. The engine stores a pending action bound to the user, school, tool, args and
   a hash of the args, with a 15-minute TTL.
3. Confirmation executes `exportPreview(ctx, args, { confirmed: true })`, which
   calls `bnexusExports.createExport`.
4. `createExport` uses the Export Center's datasets, field allowlists, school
   scope and CSV builder, caps the export at 20,000 rows, and stores the CSV
   behind a one-time token bound to the user and school.
5. `GET /api/bnexus/export/:token` re-authenticates, re-checks that the user is
   still a director, consumes the token exactly once, audits the download and
   streams the CSV.

Tokens live in memory for 10 minutes and are not persisted in the database.
If a server restarts, outstanding links expire; the director can ask again.

## Report previews

`report_preview` composes a printable report from existing authorized tools for
the current role:

| Role | Sections |
| --- | --- |
| Student | Own marks, attendance, published report card |
| Teacher | Own class, subject performance, at-risk students |
| Registrar | Admissions, applications to review, transfers |
| Academics | Academic year, promotion readiness, school performance |
| Director | School overview, complete school operations report |

Each section is the real result of a tool that already enforces permissions. A
section that is denied, empty or fails is omitted rather than fabricated. The
report is a preview only: it does not publish or write anything.

## Conversation focus

`bnexusFocus.js` resolves short follow-ups such as "which of them also have
attendance problems?" or "show the details" to the previous read-only operation.

Safety rules:

- Only read operations are reused.
- Confirmation-gated/consequential tools are never replayed from history.
- The tool is re-checked against the current role.
- The tool re-queries fresh data; no stale records are carried forward.
- Explicit new actions ("export these students") are not treated as follow-ups.

## Language

`bnexusLanguage.js` detects the reply language deterministically:

1. The user's saved memory preference wins.
2. Script detection (Ethiopic, Arabic, CJK, Devanagari, Cyrillic).
3. Common-word detection for several Latin-script languages.
4. English default.

The engine injects a directive into the system prompt that asks the model to
reply in that language while keeping official EduProject terminology, numbers,
student IDs, dates and table values unchanged. If the model is unavailable, the
deterministic data summary is returned instead.

## API additions

| Endpoint | Purpose |
| --- | --- |
| `POST /api/bnexus` `{ action: 'capabilities' }` | Role-filtered capability catalogue |
| `POST /api/bnexus` `{ action: 'health_check' }` | Role-scoped diagnostics scan |
| `POST /api/bnexus` `{ action: 'chat', message }` | Chat, routing, tools, confirmation |
| `GET /api/bnexus/export/:token` | One-time confirmed CSV download |

Existing actions (`status`, `models`, `quick_actions`, `insights`,
`load_memory`, `save_memory`, `clear_memory`, `set_model`, `title`) are
unchanged.

## UI

`client/src/components/BnexusChat.jsx` renders the new structured results:

- richer confirmation cards with level, affected count, consequences and
  irreversibility warning;
- `report` blocks with nested real tables/stats/insights;
- download actions for confirmed exports;
- existing stats, tables, insights, guides, denials and process states.

No endpoint URLs, secrets, raw queries or chain-of-thought are rendered.

## Tests

`server/test/bnexusOperating.test.js` covers:

- every capability has an implementation and an agent hint;
- capability catalogue is role-scoped;
- diagnostics scope for director, academics and registrar, and denial for
  teacher/student;
- diagnostics and capability API actions;
- report preview composition;
- language detection and official-terminology directive;
- conversation focus safety (read-only, role revalidation, no consequential
  replay, explicit new actions);
- real confirmed export, CSV contents, one-time download, and denial for another
  director, a student and an anonymous caller.

The existing BnexusAI suites continue to pass: authorization, cross-student and
cross-role denial, prompt injection, confirmations, memory, agent hints and
narration flattening.

`server/test/bnexusActions.test.js` covers the action layer specifically:

- capability exposure and Level 2 metadata for every action tool;
- navigation allow/deny paths, aliases and deterministic router navigation;
- homeroom attendance preview → commit → attendance row → confirmed audit row;
- denial of attendance writes for director, registrar, academics and subject
  teachers;
- homeroom-class and cross-school attendance scope;
- mark entry ownership, invalid-score validation and denial for director and
  registrar;
- student leave preview/commit and the real approver route;
- leave decisions by stamped approver roles, self-decision refusal and
  cross-role denial;
- academic-only curriculum creation;
- director-only suspension/restoration;
- assignment creation, student submission and teacher grading ownership;
- registrar-only application rejection;
- profile/contact validation and role scope;
- read-tool regression checks.

## Honest limitations

- Narration quality depends on the configured model/provider. When no model is
  available the assistant returns the real data summary rather than inventing a
  narrative.
- Diagnostics thresholds (for example, 85% attendance) are review heuristics,
  not academic policy. Findings always require human review.
- Confirmed exports currently cover the existing `students` and `marks` Export
  Center datasets, capped at 20,000 rows. Other datasets remain available on the
  Export page but are not yet exposed through chat.
- Export tokens are in-memory, one-time and expire after 10 minutes; they do not
  survive a server restart.
- Conversation focus is heuristic and intentionally narrow. It does not carry
  previous filters forward; it re-runs the prior read-only tool.
- Language detection covers common scripts and keywords, not full language
  identification. Mixed-language replies depend on the model's ability.
- Report previews compose existing read tools; they are not a new report
  publisher and do not write, sign or distribute reports.
- Action tools cover the highest-value write workflows but not every screen. For
  example, multi-record admission approval that mints accounts and emails is not
  automated from chat; the assistant links to the existing admissions page
  instead of partially reimplementing it.
- Chat actions cannot upload files. Assignment submission accepts written text
  only, and document-based workflows still belong to their normal screens.
- Navigation is a safe in-chat button, not an automatic redirect. It uses a
  whitelisted page key, so a page outside the role's workspace cannot be opened
  through chat.
- Pending confirmations are in-memory and expire after 15 minutes. A server
  restart discards them and the user must ask again.
- Document retrieval/RAG over school policy documents is not implemented in this
  phase.
