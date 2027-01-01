// ---------------------------------------------------------------------------
// AI study-plan generation.
//
// The Academic Planner asks for richer details (goal, weak topics, exam date,
// available time, study days, preferred start time, notes) and this service
// turns them into a structured plan: real StudyPlan.items the student can tick
// off, plus a small printable HTML table. It uses the same selected BnexusAI
// model as the chat and every other AI feature.
//
// Parsing is deliberately forgiving about the model's wrapping prose/fences but
// strict about the result: unknown subjects, invalid dates/times and unusable
// rows are dropped rather than shown as real plan sessions.
// ---------------------------------------------------------------------------

const { queryOllamaDetailed, extractJson, MATH_FORMAT_RULE } = require('./ai');

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MAX_ITEMS = 90;

function clean(value, max = 200) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function clampInt(value, min, max, fallback) {
  if (value === '' || value === null || value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// "HH:MM" 24-hour clock. Accepts a 12-hour suffix too, because local models
// sometimes answer "4:30 pm" even when asked for 24-hour time.
function timeStr(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return '';
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(s);
  if (!m) return '';
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || min < 0 || min > 59) return '';
  const suffix = m[3] ? m[3].toLowerCase() : '';
  if (suffix) {
    if (h < 1 || h > 12) return '';
    if (suffix === 'am') h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
  }
  if (h < 0 || h > 23) return '';
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function addMinutesToClock(hhmm, mins) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ''));
  if (!m) return '';
  const total = (parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + (Number(mins) || 0) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function clockDiff(start, end) {
  const a = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(start || ''));
  const b = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(end || ''));
  if (!a || !b) return 0;
  const diff = (parseInt(b[1], 10) * 60 + parseInt(b[2], 10)) - (parseInt(a[1], 10) * 60 + parseInt(a[2], 10));
  return diff > 0 ? diff : 0;
}

function parseDateOnly(value) {
  if (value === '' || value === null || value === undefined) return null;
  const raw = String(value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const dt = new Date(y, mo - 1, d, 12, 0, 0, 0);
    if (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) return dt;
    return null;
  }
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return null;
  return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 12, 0, 0, 0);
}

function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDays(date, days) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d;
}

function normalizeStudyDays(value) {
  const parseOne = (raw) => {
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 6) return raw;
    const s = String(raw == null ? '' : raw).trim().toLowerCase();
    if (/^[0-6]$/.test(s)) return Number(s);
    const idx = DAY_NAMES.findIndex(n => n.toLowerCase() === s)
      || DAY_SHORT.findIndex(n => n.toLowerCase() === s);
    if (idx >= 0) return idx;
    // Common variants: "Monday", "mon", "monday(s)".
    const shortIdx = DAY_SHORT.findIndex((n) => s.startsWith(n.toLowerCase()));
    if (shortIdx >= 0) return shortIdx;
    const longIdx = DAY_NAMES.findIndex((n) => s.startsWith(n.toLowerCase()));
    return longIdx;
  };
  const list = Array.isArray(value) ? value : String(value == null ? '' : value).split(',');
  const out = [];
  for (const item of list) {
    const n = parseOne(item);
    if (n >= 0 && !out.includes(n)) out.push(n);
  }
  return out.length ? out.sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6];
}

function normalizeSubjects(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Map();
  for (const raw of input) {
    const name = clean(typeof raw === 'string' ? raw : raw?.name, 80);
    if (!name) continue;
    const key = name.toLowerCase();
    const isEes = !!(typeof raw === 'object' && raw && (raw.isEes || raw.ees));
    if (!seen.has(key)) seen.set(key, { name, isEes });
    else if (isEes) seen.get(key).isEes = true;
    if (seen.size >= 20) break;
  }
  return [...seen.values()];
}

// Validate and normalise every detail the client can send. The result doubles
// as the prompt input, so no raw client text reaches the model unfiltered.
function normalizeStudyPlanDetails(input = {}) {
  const body = input && typeof input === 'object' ? input : {};
  const subjects = normalizeSubjects(body.subjects);
  if (!subjects.length) return { error: 'Add at least one subject before generating a plan.' };

  const days = clampInt(body.days, 1, 90, 14);
  const difficulty = ['easy', 'medium', 'hard'].includes(String(body.difficulty || '').toLowerCase())
    ? String(body.difficulty).toLowerCase()
    : 'medium';

  let dailyRaw = body.dailyMinutes;
  if ((dailyRaw === undefined || dailyRaw === null || dailyRaw === '') && body.hoursPerDay !== undefined) {
    const h = Number(body.hoursPerDay);
    if (Number.isFinite(h)) dailyRaw = h * 60;
  }
  const dailyMinutes = clampInt(dailyRaw, 15, 600, 120);
  const requestedSession = clampInt(body.sessionLength ?? body.sessionMinutes, 15, 180, 45);
  const sessionLength = Math.max(15, Math.min(requestedSession, dailyMinutes));
  const studyDays = normalizeStudyDays(body.studyDays);
  const studyDaySet = new Set(studyDays);

  const startDate = parseDateOnly(body.startDate) || parseDateOnly(dateKey(new Date())) || addDays(new Date(), 0);
  const endDate = addDays(startDate, days - 1);
  const availableDates = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(startDate, i);
    if (studyDaySet.has(d.getDay())) availableDates.push(d);
  }
  if (!availableDates.length) {
    return { error: 'The selected study days do not fall within this plan window. Choose more days or widen the window.' };
  }

  const preferredStartTime = timeStr(body.preferredStartTime ?? body.startTime) || '16:00';
  const examDate = parseDateOnly(body.examDate);
  const focusRaw = Array.isArray(body.focusAreas)
    ? body.focusAreas.map(v => clean(v, 120)).filter(Boolean).join(', ')
    : body.focusAreas ?? body.weakTopics ?? body.focus;
  const title = clean(body.title, 120);
  const goal = clean(body.goal ?? body.objective ?? body.purpose, 300);
  const focusAreas = clean(focusRaw, 500);
  const notes = clean(body.notes ?? body.extraNotes ?? body.instructions, 1000);
  const grade = clean(body.grade, 20);
  const stream = clean(body.stream, 60);

  const sessionsPerDay = Math.max(1, Math.min(6, Math.floor(dailyMinutes / sessionLength)));
  const maxSessions = Math.min(MAX_ITEMS, Math.max(1, availableDates.length * sessionsPerDay));

  return {
    subjects,
    days,
    difficulty,
    startDate,
    endDate,
    availableDates,
    dailyMinutes,
    sessionLength,
    sessionsPerDay,
    maxSessions,
    studyDays,
    preferredStartTime,
    examDate,
    goal,
    focusAreas,
    notes,
    grade,
    stream,
    title
  };
}

function buildStudyPlanPrompt(details) {
  const decisive = details.subjects.filter(s => s.isEes).map(s => s.name);
  const regular = details.subjects.filter(s => !s.isEes).map(s => s.name);
  const dateLines = details.availableDates.map((d, i) => `${i + 1}. ${dateKey(d)} (${DAY_NAMES[d.getDay()]})`);
  let examLine = 'No specific exam date given.';
  if (details.examDate) {
    const examKey = dateKey(details.examDate);
    if (details.examDate >= details.startDate && details.examDate <= details.endDate) {
      examLine = `${examKey} (inside this plan window — prioritise revision before it, then lighter review after it)`;
    } else if (details.examDate < details.startDate) {
      examLine = `${examKey} (very soon, at or before the start date — focus on urgent revision basics first)`;
    } else {
      examLine = `${examKey} (after this plan window — build strong foundations and keep steady revision)`;
    }
  }

  return `You are BnexusAI, the study planner inside EduOS. Build a realistic, personal study schedule for one student.
Use the details below. They are the student's real choices; never replace them with generic assumptions.

Student and plan details:
${details.grade ? `- Grade level: ${details.grade}${details.stream ? ` (${details.stream} stream)` : ''}` : ''}
- Subjects${decisive.length ? ` — Decisive (give about 60% more time): ${decisive.join(', ')}` : ''}
${regular.length ? `- Regular subjects: ${regular.join(', ')}` : ''}
- Plan window: ${details.days} day(s), from ${dateKey(details.startDate)} to ${dateKey(details.endDate)}
- Study days: ${details.studyDays.map(d => DAY_NAMES[d]).join(', ')}
- Available study dates (use ONLY these dates, in this order):\n${dateLines.join('\n')}
- Daily study budget: ${details.dailyMinutes} minutes per study day
- Session length: about ${details.sessionLength} minutes; preferred start time: ${details.preferredStartTime}
- Difficulty/intensity: ${details.difficulty}
- Main goal: ${details.goal || 'Not specified — use a balanced revision plan.'}
- Exam deadline: ${examLine}
- Weak topics / focus areas: ${details.focusAreas || 'Not specified — cover the subjects broadly.'}
- Extra notes from the student: ${details.notes || 'None.'}

Rules:
- Create at most ${details.maxSessions} sessions in total. Aim for realistic coverage, not an endless list.
- Only use the subjects listed above; spell each subject exactly as written.
- Decisive subjects get about 60% more time than regular subjects. Give extra attention to the focus areas and weak topics.
- Keep each day's total duration within the daily study budget. Spread subjects across the plan and include short breaks between sessions.
- Give every session a specific, actionable title (topic + activity such as "Algebra: solve quadratic equations" or "Biology: revise cell division with past questions"). Do not just write "Study Maths".
- If an exam deadline is inside the window, schedule revision before it and lighter review/practice after it.
- Do not promise grades or exam results. Do not invent school-specific exam papers or marks.
- Use 24-hour "HH:MM" times for startTime and endTime. The "day" value is the 1-based index into the available study dates list.
- ${MATH_FORMAT_RULE}
- Return ONLY valid JSON, no prose and no markdown fence, in exactly this shape:
${JSON.stringify({
  title: 'A short plan title',
  summary: 'One or two sentences describing the plan',
  tips: ['short practical tip'],
  items: [{
    day: 1,
    date: dateKey(details.availableDates[0]),
    startTime: details.preferredStartTime,
    endTime: addMinutesToClock(details.preferredStartTime, details.sessionLength) || details.preferredStartTime,
    durationMinutes: details.sessionLength,
    subject: details.subjects[0].name,
    title: 'Specific task'
  }]
})}`;
}

function buildPlanNotes(details, summary, tips) {
  const lines = [];
  if (summary) lines.push(summary);
  if (details.goal) lines.push(`Goal: ${details.goal}`);
  if (details.focusAreas) lines.push(`Focus areas: ${details.focusAreas}`);
  if (details.examDate) lines.push(`Exam date: ${dateKey(details.examDate)}`);
  lines.push(`Study rhythm: ${details.dailyMinutes} min/day · about ${details.sessionLength} min sessions · preferred start ${details.preferredStartTime}`);
  lines.push(`Study days: ${details.studyDays.map(d => DAY_NAMES[d]).join(', ')}`);
  if (details.notes) lines.push(`Notes: ${details.notes}`);
  if (Array.isArray(tips) && tips.length) {
    lines.push(`Tips:\n${tips.map(t => `- ${t}`).join('\n')}`);
  }
  return lines.join('\n').slice(0, 2000);
}

function buildPlanHtml(title, items) {
  const rows = (items || []).map(it => {
    const due = it.dueDate ? new Date(it.dueDate).toLocaleDateString() : '—';
    const time = [it.startTime, it.endTime].filter(Boolean).join('–');
    return `<tr><td>${escapeHtml(due)}</td><td>${escapeHtml(time || '—')}</td><td>${escapeHtml(it.subject || '—')}</td><td>${escapeHtml(it.title)}</td><td>${escapeHtml(it.durationMinutes)} min</td></tr>`;
  }).join('');
  return `<h3>${escapeHtml(title)}</h3><table border="1" cellpadding="6" style="border-collapse:collapse"><thead><tr><th>Date</th><th>Time</th><th>Subject</th><th>Session</th><th>Duration</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function resolveSubject(name, subjects) {
  const raw = clean(name, 80);
  if (raw) {
    const lower = raw.toLowerCase();
    const exact = subjects.find(s => s.name.toLowerCase() === lower);
    if (exact) return exact.name;
    const partial = subjects.find((s) => {
      const n = s.name.toLowerCase();
      return lower.includes(n) || n.includes(lower);
    });
    if (partial) return partial.name;
  }
  return subjects.length === 1 ? subjects[0].name : '';
}

function resolveItemDate(rawDate, rawDay, index, details) {
  const dates = details.availableDates;
  const keys = dates.map(dateKey);
  const parsed = parseDateOnly(rawDate);
  if (parsed) {
    const key = dateKey(parsed);
    if (keys.includes(key)) return dates[keys.indexOf(key)];
    // A valid date outside the chosen study days: snap forward to the next
    // allowed study date in the window, or the last one.
    const next = dates.find(d => d.getTime() >= parsed.getTime());
    if (next) return next;
    return dates[dates.length - 1];
  }
  const dayNum = Number(rawDay);
  if (Number.isInteger(dayNum) && dayNum >= 1 && dayNum <= dates.length) {
    return dates[dayNum - 1];
  }
  return dates[Math.min(index, dates.length - 1)];
}

function collectRawItems(data) {
  if (!data || typeof data !== 'object') return [];
  if (Array.isArray(data.items)) return data.items;
  if (Array.isArray(data.sessions)) return data.sessions;
  if (Array.isArray(data.schedule)) return data.schedule;
  if (Array.isArray(data.entries)) return data.entries;
  if (Array.isArray(data.days)) {
    const out = [];
    data.days.forEach((day, di) => {
      if (!day || typeof day !== 'object') return;
      const tasks = Array.isArray(day.tasks) ? day.tasks
        : Array.isArray(day.items) ? day.items
          : Array.isArray(day.sessions) ? day.sessions : [];
      for (const task of tasks) {
        const base = typeof task === 'string' ? { title: task } : (task && typeof task === 'object' ? task : {});
        out.push({
          ...base,
          date: base.date || base.dueDate || day.date,
          day: base.day || day.day || di + 1,
          startTime: base.startTime || day.startTime,
          subject: base.subject || day.subject
        });
      }
    });
    return out;
  }
  return [];
}

// Parse whatever the model returned into safe StudyPlan items. Returns null
// when there is nothing usable, so the caller can report an honest failure.
function normalizeStudyPlanOutput(raw, details) {
  let parsed = extractJson(raw);
  if (!parsed) return null;
  if (Array.isArray(parsed)) parsed = { items: parsed };
  if (parsed && typeof parsed === 'object' && !collectRawItems(parsed).length && parsed.plan && typeof parsed.plan === 'object') {
    parsed = parsed.plan;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const rawItems = collectRawItems(parsed);
  if (!rawItems.length) return null;

  const out = [];
  const seen = new Set();
  const dateCounts = new Map();
  const dateMinutes = new Map();
  const limit = Math.min(MAX_ITEMS, details.maxSessions || MAX_ITEMS);

  for (let i = 0; i < rawItems.length && out.length < limit; i++) {
    const item = rawItems[i];
    if (!item || typeof item !== 'object') continue;
    const subject = resolveSubject(item.subject, details.subjects);
    if (!subject) continue;

    const title = clean(item.title || item.task || item.topic || item.focus || item.description || item.activity, 160)
      || `${subject}: study session`;
    const dueDate = resolveItemDate(item.date || item.dueDate, item.day, out.length, details);
    const key = dateKey(dueDate);

    let duration = clampInt(item.durationMinutes ?? item.duration ?? item.minutes, 5, 600, 0);
    let startTime = timeStr(item.startTime || item.start || item.time);
    let endTime = timeStr(item.endTime || item.end);
    if (!duration) duration = endTime && startTime ? clockDiff(startTime, endTime) : details.sessionLength;
    if (!duration) duration = details.sessionLength;
    duration = clampInt(duration, 5, 600, details.sessionLength);

    // The model is told the student's real daily budget and session limit. If it
    // still overfills a day, drop the overflow rather than handing the student an
    // impossible schedule.
    const usedToday = dateMinutes.get(key) || 0;
    if ((dateCounts.get(key) || 0) >= (details.sessionsPerDay || 6)) continue;
    if (usedToday > 0 && usedToday + duration > details.dailyMinutes) continue;

    if (!startTime) {
      const slot = dateCounts.get(key) || 0;
      startTime = addMinutesToClock(details.preferredStartTime, slot * (details.sessionLength + 10)) || details.preferredStartTime;
    }
    if (!endTime) endTime = addMinutesToClock(startTime, duration);

    const dedupeKey = `${key}|${startTime}|${subject.toLowerCase()}|${title.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    dateCounts.set(key, (dateCounts.get(key) || 0) + 1);
    dateMinutes.set(key, usedToday + duration);
    out.push({
      title,
      subject,
      dueDate,
      startTime,
      endTime,
      durationMinutes: duration,
      done: false
    });
  }

  if (!out.length) return null;
  out.sort((a, b) => {
    const byDate = a.dueDate - b.dueDate;
    return byDate !== 0 ? byDate : String(a.startTime).localeCompare(String(b.startTime));
  });

  const tips = (Array.isArray(parsed.tips) ? parsed.tips : [])
    .map(t => clean(t, 220))
    .filter(Boolean)
    .slice(0, 8);
  const summary = clean(parsed.summary || parsed.description, 500);
  const title = clean(parsed.title || parsed.planTitle, 120) || details.title || `Study plan (${details.days} days)`;
  return {
    title,
    summary,
    notes: buildPlanNotes(details, summary, tips),
    items: out,
    html: buildPlanHtml(title, out)
  };
}

async function generateStructuredStudyPlan(details, model) {
  if (!details || details.error) return { ok: false, error: details?.error || 'Invalid study plan details.' };
  const prompt = buildStudyPlanPrompt(details);
  const numPredict = Math.max(1800, Math.min(8192, details.maxSessions * 95 + 500));
  const result = await queryOllamaDetailed(prompt, model, {
    timeout: 180000,
    numPredict,
    numCtx: 8192,
    format: 'json',
    think: false
  });
  if (!result.ok) {
    return { ok: false, error: result.error || 'The AI model could not generate the study plan.' };
  }
  const plan = normalizeStudyPlanOutput(result.text, details);
  if (!plan) {
    return { ok: false, error: 'The AI model replied in an unexpected format. Please try again.' };
  }
  return { ok: true, plan };
}

module.exports = {
  DAY_NAMES,
  MAX_ITEMS,
  normalizeStudyPlanDetails,
  buildStudyPlanPrompt,
  buildPlanNotes,
  buildPlanHtml,
  normalizeStudyPlanOutput,
  generateStructuredStudyPlan
};
