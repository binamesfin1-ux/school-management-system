// ---------------------------------------------------------------------------
// BnexusAI agent — the model chooses which tools to run.
//
// The deterministic router (bnexusRouter.js) is a fast, zero-cost keyword pass
// and stays the first stop. When it finds no match, this agent takes over: the
// LLM is shown the catalog of tools the *current role* may use and asked to pick
// one, or to answer directly. It never expands that set: a requested tool must be
// one `availableTools(ctx)` already allows for the role, or the request is denied.
//
// Safety is unchanged from the rest of BnexusAI:
// - The LLM never touches the database and never runs queries.
// - Tool names are validated against the role's allowed set before execution.
// - Arguments are whitelisted and coerced (sanitizeArgs) before a tool sees them.
// - The tool layer keeps its own authorization and data-scope checks, and the
//   engine still gates Level-2 actions behind explicit user confirmation.
// - Every tool the agent runs is audited by the engine.
// ---------------------------------------------------------------------------

const { availableTools, tools } = require('./bnexusTools');
const { memoryForPrompt } = require('./bnexusMemory');
const { queryOllamaChatDetailed, extractJson, DEFAULT_MODEL } = require('./ai');
const { BNEXUS_SELF } = require('./bnexusIdentity');

const MAX_AGENT_STEPS = 5;
const AGENT_TIMEOUT = 60000;
const AGENT_NUM_PREDICT = 300;
const MAX_OBSERVATION_SUMMARY = 1200;
const MAX_COMBINED_SUMMARY = 12000;
const MAX_PLAN_HISTORY_CHARS = 1400;

// One-line hints so the model can match loose phrasing to the right tool. Keyed by
// the tool names returned by availableTools().
const TOOL_HINTS = {
  self_profile: "the student's own profile, student id and personal details",
  self_marks: "the student's own marks, grades, averages and report card",
  self_attendance: "the student's own attendance and absences",
  self_performance: "the student's own performance trend between semesters",
  self_subjects: 'the subjects the student is taking',
  self_history: "the student's academic and promotion history",
  self_practice: "the student's own practice-quiz scores",
  self_timetable: "the student's own weekly class timetable",
  self_assignments: "the student's own assignments, due dates and submission status",
  self_report_card: "the student's published report cards and official results",
  my_timetable: "a teacher's own weekly teaching timetable and today's lessons",
  my_assignments: "a teacher's own assignments and submissions still needing grading",
  exams_awaiting_marks: 'exams still missing marks or unable to count toward a final mark',
  academic_year_status: 'the current academic year status, dates and readiness checklist',
  promotion_readiness: 'year-end promotion counts, blockers and Grade 10 stream choices',
  pending_applications: 'admission applications awaiting review and their missing documents',
  staff_directory: 'the staff directory, roles, departments and teaching assignments',
  upcoming_events: 'published school events in the next 60 days',
  leave_requests: "leave/absence requests: the user's own or the approval queue",
  school_report: 'a complete director school performance and operations report',
  my_class: "a teacher's own class roster and overview",
  my_subject_marks: "a teacher's own subject marks and performance",
  at_risk: "a teacher's own students who are struggling or below the pass mark",
  search_students: 'find or list students by grade, section, name or status (school-wide)',
  get_student: "one specific student's record summary",
  get_student_history: "one student's academic history/timeline",
  admissions: 'admission and registration requests',
  transfers: 'school transfer records',
  data_quality: 'incomplete student records, duplicates and data problems',
  school_performance: 'school-wide performance, averages, pass rate and weakest subjects',
  attendance_analysis: 'school-wide attendance trends and problems',
  enrollment_analysis: 'enrollment numbers, active counts and comparisons',
  school_overview: 'an overall status summary of the school',
  export_preview: 'prepare a data export (requires confirmation)',
  feature_help: 'how to use an EduOS feature or where a menu lives'
};

// Every advertised capability must also have a planning hint. The registry's
// description is the canonical one-line hint; the hand-written hints above stay
// where they are more specific to the model's phrasing.
const { CAPABILITIES } = require('./bnexusCapabilities');
for (const capability of CAPABILITIES) {
  if (!TOOL_HINTS[capability.tool]) TOOL_HINTS[capability.tool] = capability.description;
}

const ALLOWED_ARG_KEYS = new Set([
  'grade', 'gradeLevel', 'section', 'status', 'q', 'studentId', 'term',
  'dataset', 'page', 'score', 'semester', 'subjectName', 'subjectId',
  'date', 'fromDate', 'toDate', 'reason', 'reasonCategory', 'requestType',
  'assignmentId', 'submissionId', 'registrationId', 'decision',
  'email', 'phone', 'firstName', 'lastName', 'title', 'description',
  // Notifications, student record/placement edits and other advertised action inputs.
  'notificationId', 'warningId', 'limit', 'offset', 'unreadOnly', 'unread', 'all',
  'stream', 'sex', 'age', 'faydaId', 'allergies', 'diet', 'dietNote',
  'address', 'emergencyContacts', 'medicalInfo',
  'academicYear', 'isEes', 'feedback', 'content', 'remarks', 'applicationNumber',
  'fullName', 'name', 'studentName', 'subject',
  'action', 'publish', 'time', 'location', 'category',
  'day', 'period', 'teacherId', 'room', 'maxScore'
]);
const STATUSES = new Set(['active', 'transferred', 'graduated', 'withdrawn', 'suspended', 'inactive', 'draft', 'published']);
const DATASETS = new Set(['students', 'marks']);
const BOOLEAN_ARG_KEYS = new Set(['unreadOnly', 'unread', 'all', 'publish', 'isEes']);
const INT_BOUNDS = {
  grade: [0, 12],
  gradeLevel: [0, 12],
  score: [0, 100],
  semester: [1, 2],
  limit: [1, 20],
  offset: [0, 10000],
  age: [0, 120],
  day: [1, 7],
  period: [1, 20],
  maxScore: [1, 1000]
};
const ADDRESS_KEYS = new Set(['country', 'region', 'city', 'subCity', 'woreda', 'kebele', 'houseNumber', 'street', 'postal']);
const MEDICAL_KEYS = new Set(['allergies', 'medications', 'conditions', 'bloodType']);
const CONTACT_KEYS = new Set(['name', 'relation', 'phone', 'altPhone', 'email', 'address', 'isPrimary']);

function sanitizeNestedStrings(value, allowedKeys, maxLength) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (!allowedKeys.has(key)) continue;
    if (key === 'isPrimary') { out.isPrimary = !!item; continue; }
    if (typeof item !== 'string' && typeof item !== 'number') continue;
    const s = String(item).trim().slice(0, maxLength);
    if (s) out[key] = s;
  }
  return Object.keys(out).length ? out : null;
}

// Keep only the arguments a tool actually understands, coerced to safe shapes, so
// model output can never smuggle unexpected fields into a query.
function sanitizeArgs(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [key, value] of Object.entries(input)) {
    if (!ALLOWED_ARG_KEYS.has(key) || value == null) continue;
    if (key in INT_BOUNDS) {
      const s = String(value).trim();
      if (!/^\d+$/.test(s)) continue;
      const n = Number(s);
      const [min, max] = INT_BOUNDS[key];
      if (Number.isInteger(n) && n >= min && n <= max) out[key] = n;
    } else if (BOOLEAN_ARG_KEYS.has(key)) {
      const on = value === true || value === 1 || value === '1' || String(value).trim().toLowerCase() === 'true';
      out[key] = on;
    } else if (key === 'section') {
      const s = String(value).trim().toUpperCase();
      if (/^[A-Z]$/.test(s)) out.section = s;
    } else if (key === 'status') {
      const s = String(value).trim().toLowerCase();
      if (STATUSES.has(s)) out.status = s;
    } else if (key === 'dataset') {
      const s = String(value).trim().toLowerCase();
      if (DATASETS.has(s)) out.dataset = s;
    } else if (key === 'sex') {
      const s = String(value).trim().toLowerCase();
      if (s === 'm' || s === 'male') out.sex = 'M';
      else if (s === 'f' || s === 'female') out.sex = 'F';
    } else if (key === 'stream') {
      const s = String(value).trim().toLowerCase();
      if (s === 'natural science') out.stream = 'Natural Science';
      else if (s === 'social science') out.stream = 'Social Science';
    } else if (key === 'allergies') {
      if (typeof value !== 'string' && typeof value !== 'number' && !Array.isArray(value)) continue;
      const list = Array.isArray(value) ? value : String(value).split(',');
      const cleaned = list
        .filter((item) => typeof item === 'string' || typeof item === 'number')
        .map((item) => String(item).trim().slice(0, 80))
        .filter(Boolean)
        .slice(0, 20);
      // An explicit empty value/list is how a caller clears allergies; keep it.
      out.allergies = cleaned;
    } else if (key === 'address' || key === 'medicalInfo') {
      const keys = key === 'address' ? ADDRESS_KEYS : MEDICAL_KEYS;
      const parsed = typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return null; } })() : value;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const nested = sanitizeNestedStrings(parsed, keys, key === 'address' ? 120 : 300);
      out[key] = nested || {};
    } else if (key === 'emergencyContacts') {
      const parsed = typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return null; } })() : value;
      if (!Array.isArray(parsed)) continue;
      const contacts = parsed
        .slice(0, 10)
        .map((entry) => sanitizeNestedStrings(entry, CONTACT_KEYS, 200))
        .filter((entry) => entry && entry.name);
      out.emergencyContacts = contacts;
    } else if (['date', 'fromDate', 'toDate'].includes(key)) {
      const s = String(value).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) out[key] = s;
    } else {
      // A search query and an id are identifiers, not prose: keep them short so
      // a model cannot smuggle a paragraph into a query/notification.
      const longText = ['reason', 'description', 'content', 'feedback', 'remarks', 'dietNote'];
      const limit = longText.includes(key) ? 2000 : (key === 'q' || key === 'studentId' ? 80 : 200);
      if (typeof value === 'object') continue;
      const s = String(value).trim().slice(0, limit);
      if (s) out[key] = s;
    }
  }
  return out;
}

function buildCatalog(ctx) {
  return availableTools(ctx)
    .map(t => `- ${t.tool}: ${TOOL_HINTS[t.tool] || t.label}`)
    .join('\n');
}

function recentConversation(history) {
  if (!Array.isArray(history) || !history.length) return '(no earlier turns)';
  const turns = [];
  let budget = MAX_PLAN_HISTORY_CHARS;
  for (let i = history.length - 1; i >= 0 && budget > 0; i--) {
    const content = String(history[i].content || '').trim();
    if (!content) continue;
    const role = history[i].role === 'assistant' ? 'Assistant' : 'User';
    const line = `${role}: ${content.slice(0, 700)}`;
    turns.unshift(line);
    budget -= line.length;
  }
  return turns.join('\n');
}

function buildPlanMessages({ ctx, message, catalog, observations, history, memory }) {
  const seen = observations.length
    ? observations.map(o => `- ${o.tool}: ${String(o.result.summary || '').slice(0, MAX_OBSERVATION_SUMMARY)}`).join('\n')
    : '(nothing yet)';
  const conversation = recentConversation(history);
  const memoryBlock = memoryForPrompt(memory, ctx);
  const system = `${BNEXUS_SELF}

As an agent you can call tools, and you are serving a ${ctx.roleLabel}. These are the ONLY tools your role may use:
${catalog}${memoryBlock ? `\n\n${memoryBlock}` : ''}

Decide the next action for the user's request.
Respond with ONLY one JSON object, no prose, no markdown:
- To run a tool: {"tool":"tool_name","args":{}}
- To answer directly when no tool is needed (greetings, study advice, explanations): {"answer":"your reply"}

Rules:
- Call a tool ONLY when the request needs real school data. For greetings, definitions, encouragement or general study advice, use {"answer":...}.
- Allowed arg keys: ${[...ALLOWED_ARG_KEYS].join(', ')}.
- Never invent a tool name or an argument that is not listed.
- If a tool already succeeded below, do not call it again.
- Use the recent conversation to resolve follow-ups ("what about next week", "and the Grade 10s").
- Never say you lack access; if data is needed, request the tool that provides it.`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: `Recent conversation:\n${conversation}\n\nAlready retrieved this turn:\n${seen}\n\nUser request: ${message}` }
  ];
}

/**
 * Run the bounded tool-selection loop.
 * @returns {Promise<{ok:boolean, error?:string, steps:string[], observations:Array,
 *            pending:object|null, denied:object|null, answer:string|null}>}
 */
async function runAgent({ ctx, message, model, history, memory }) {
  const catalog = buildCatalog(ctx);
  const allowed = new Set(availableTools(ctx).map(t => t.tool));
  const observations = [];
  const steps = [];

  for (let i = 0; i < MAX_AGENT_STEPS; i++) {
    const messages = buildPlanMessages({ ctx, message, catalog, observations, history, memory });
    const reply = await queryOllamaChatDetailed(messages, model || DEFAULT_MODEL, {
      numPredict: AGENT_NUM_PREDICT,
      timeout: AGENT_TIMEOUT
    });
    if (!reply.ok) {
      return { ok: false, error: reply.error, steps, observations, pending: null, denied: null, answer: null };
    }

    const parsed = extractJson(reply.text);
    if (!parsed || typeof parsed !== 'object') {
      return { ok: true, steps, observations, pending: null, denied: null, answer: null };
    }

    const requested = typeof parsed.tool === 'string' ? parsed.tool.trim() : '';
    if (!requested) {
      const answer = typeof parsed.answer === 'string' ? parsed.answer.trim() : '';
      return { ok: true, steps, observations, pending: null, denied: null, answer: answer || null };
    }

    // The authorization gate: only a tool this role is allowed may run.
    if (!allowed.has(requested) || typeof tools[requested] !== 'function') {
      return { ok: true, steps, observations, pending: null, denied: { tool: requested, result: null }, answer: null };
    }

    const args = sanitizeArgs(parsed.args);
    const result = await tools[requested](ctx, args);
    steps.push(requested);

    if (result.requiresConfirmation) {
      return { ok: true, steps, observations, pending: { tool: requested, args, result }, denied: null, answer: null };
    }
    if (!result.ok && result.reason === 'denied') {
      return { ok: true, steps, observations, pending: null, denied: { tool: requested, result }, answer: null };
    }

    observations.push({ tool: requested, args, result });
    // Help is a definitive answer; do not keep looping.
    if (requested === 'feature_help') break;
  }

  return { ok: true, steps, observations, pending: null, denied: null, answer: null };
}

// Fold several tool results into one dataset for the engine to narrate.
function combineObservations(observations) {
  const toolsRun = observations.map(o => o.tool);
  const summary = observations
    .map(o => `[${o.tool}]\n${o.result.summary || ''}`.trim())
    .join('\n\n')
    .slice(0, MAX_COMBINED_SUMMARY);
  const blocks = observations.flatMap(o => o.result.blocks || []);
  const affected = observations.reduce((a, o) => a + (o.result.affected || 0), 0);
  return { toolsRun, summary, blocks, affected };
}

module.exports = { runAgent, combineObservations, sanitizeArgs, buildCatalog, TOOL_HINTS };
