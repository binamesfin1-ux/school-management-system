const mongoose = require('mongoose');
const {
  School, AcademicYear, Class: ClassModel, Student, Subject, TeacherAssignment,
  Admin, Classroom, TimetableEntry, TimetableConfig, TimetablePlan
} = require('../models');
const { logAudit } = require('./audit');
const { getCurrentAcademicYear } = require('./academicYear');

// The timetable module keeps the existing TimetableEntry collection as the
// single source of truth. Everything here is additive: a school with only the
// original grade/section/day/period rows can still read and edit its week, and
// a school that configures periods, rooms and publication gets those features
// without a second schedule table.

const DAY_NAMES = Object.freeze([
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'
]);
const DEFAULT_DAYS = Object.freeze(DAY_NAMES.slice(0, 5));
const MAX_DAYS = 7;
const MAX_PERIODS = 30;
const MAX_GRADE = 13;
const MIN_GRADE = 0;
const MAX_SECTION = 20;
const MAX_STREAM = 60;
const MAX_ROOM = 80;
const MAX_NOTES = 500;
const MAX_BULK_SLOTS = 200;
const MAX_COPY_ENTRIES = 500;

const DEFAULT_PERIODS = Object.freeze([
  { number: 1, label: 'Period 1', startTime: '08:00', endTime: '08:45', kind: 'lesson' },
  { number: 2, label: 'Period 2', startTime: '08:45', endTime: '09:30', kind: 'lesson' },
  { number: null, label: 'Morning break', startTime: '09:30', endTime: '09:50', kind: 'break' },
  { number: 3, label: 'Period 3', startTime: '09:50', endTime: '10:35', kind: 'lesson' },
  { number: 4, label: 'Period 4', startTime: '10:35', endTime: '11:20', kind: 'lesson' },
  { number: null, label: 'Lunch', startTime: '11:20', endTime: '12:00', kind: 'lunch' },
  { number: 5, label: 'Period 5', startTime: '12:00', endTime: '12:45', kind: 'lesson' },
  { number: 6, label: 'Period 6', startTime: '12:45', endTime: '13:30', kind: 'lesson' },
  { number: 7, label: 'Period 7', startTime: '13:30', endTime: '14:15', kind: 'lesson' },
  { number: 8, label: 'Period 8', startTime: '14:15', endTime: '15:00', kind: 'lesson' }
]);

const TEACHING_ROLES = Object.freeze([
  'teacher', 'homeroom_teacher', 'subject_teacher', 'staff', 'admin', 'director', 'academics'
]);

class TimetableError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'TimetableError';
    this.status = status;
    this.extra = extra;
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function defaultConfigValues() {
  return {
    name: 'Standard week',
    days: [...DEFAULT_DAYS],
    periods: clone(DEFAULT_PERIODS),
    roomRequired: false
  };
}

function objectId(value) {
  return new mongoose.Types.ObjectId(String(value));
}

function idString(value) {
  return value ? String(value._id || value) : '';
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function lower(value) {
  return normalizeText(value).toLowerCase();
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseGrade(raw) {
  if (raw === '' || raw === null || raw === undefined) {
    throw new TimetableError(400, 'Grade level is required.', { field: 'gradeLevel' });
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < MIN_GRADE || value > MAX_GRADE) {
    throw new TimetableError(
      400,
      `Grade level must be a whole number between ${MIN_GRADE} and ${MAX_GRADE}.`,
      { field: 'gradeLevel' }
    );
  }
  return value;
}

function parseSection(raw) {
  const value = normalizeText(raw);
  if (value.length > MAX_SECTION) {
    throw new TimetableError(400, `Section must be ${MAX_SECTION} characters or fewer.`, { field: 'section' });
  }
  return value;
}

function parseStream(raw) {
  const value = normalizeText(raw);
  if (value.length > MAX_STREAM) {
    throw new TimetableError(400, `Stream must be ${MAX_STREAM} characters or fewer.`, { field: 'stream' });
  }
  return value;
}

function parseDay(raw, days = DAY_NAMES) {
  if (raw === '' || raw === null || raw === undefined) {
    throw new TimetableError(400, 'Day is required.', { field: 'day' });
  }
  let value = null;
  if (typeof raw === 'number' || /^\d+$/.test(String(raw).trim())) {
    value = Number(raw);
  } else {
    const index = days.findIndex((day) => day.toLowerCase() === String(raw).trim().toLowerCase());
    value = index >= 0 ? index + 1 : null;
  }
  if (!Number.isInteger(value) || value < 1 || value > 7) {
    throw new TimetableError(400, 'Day must be a weekday name or a number between 1 and 7.', { field: 'day' });
  }
  if (!days.includes(DAY_NAMES[value - 1])) {
    throw new TimetableError(400, `${DAY_NAMES[value - 1]} is not a configured school day.`, { field: 'day' });
  }
  return value;
}

function parsePeriodNumber(raw) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_PERIODS) {
    throw new TimetableError(400, `Period must be a whole number between 1 and ${MAX_PERIODS}.`, { field: 'period' });
  }
  return value;
}

function parseTime(value, field) {
  const text = normalizeText(value);
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (!match) {
    throw new TimetableError(400, `${field} must be a 24-hour time such as 08:00.`, { field });
  }
  return text;
}

function timeToMinutes(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(normalizeText(value));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function isBooleanValue(value) {
  return value === true || value === false
    || value === 'true' || value === 'false'
    || value === 1 || value === 0
    || value === '1' || value === '0';
}

function parseBoolean(value, fallback = false) {
  if (value === undefined) return fallback;
  if (value === true || value === 'true' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

function gradeLabel(value) {
  return Number.isInteger(Number(value)) ? `Grade ${Number(value)}` : 'Unknown grade';
}

function classLabel(entry) {
  const section = normalizeText(entry.section);
  return `${gradeLabel(entry.gradeLevel)}${section ? ` / ${section}` : ''}`;
}

function classKey(entry) {
  return `${Number(entry.gradeLevel)}|${normalizeText(entry.section)}`;
}

function teacherKey(entry) {
  if (entry.teacherId) return `id:${idString(entry.teacherId)}`;
  const name = lower(entry.teacherName);
  return name ? `name:${name}` : '';
}

function roomKey(entry) {
  if (entry.roomId) return `id:${idString(entry.roomId)}`;
  const name = lower(entry.room);
  return name ? `name:${name}` : '';
}

function subjectKey(entry) {
  if (entry.subjectId) return `id:${idString(entry.subjectId)}`;
  const name = lower(entry.subjectName);
  return name ? `name:${name}` : '';
}

function configObject(config) {
  if (!config) return null;
  const plain = config.toObject ? config.toObject() : config;
  return {
    _id: idString(plain._id),
    academicYearId: idString(plain.academicYearId),
    name: plain.name || 'Standard week',
    days: Array.isArray(plain.days) && plain.days.length ? [...plain.days] : [...DEFAULT_DAYS],
    periods: Array.isArray(plain.periods) && plain.periods.length
      ? plain.periods.map((period) => ({
        number: period.kind === 'lesson' ? Number(period.number) : null,
        label: period.label || '',
        startTime: period.startTime || '',
        endTime: period.endTime || '',
        kind: period.kind || 'lesson'
      }))
      : clone(DEFAULT_PERIODS),
    roomRequired: !!plain.roomRequired,
    updatedBy: plain.updatedBy || '',
    createdAt: plain.createdAt || null,
    updatedAt: plain.updatedAt || null
  };
}

function lessonPeriods(config) {
  return (config.periods || []).filter((period) => period.kind === 'lesson' && Number.isInteger(Number(period.number)));
}

function periodMap(config) {
  return new Map(lessonPeriods(config).map((period) => [Number(period.number), period]));
}

function periodTimes(entry, config) {
  const map = periodMap(config);
  const period = map.get(Number(entry.period));
  if (period) return { startTime: period.startTime, endTime: period.endTime };
  return { startTime: entry.startTime || '', endTime: entry.endTime || '' };
}

// Legacy rows predate configured period times. They should still render a
// useful start/end in the grid and export rather than showing a blank time.
function withConfiguredTimes(entries, config) {
  const map = periodMap(config);
  return entries.map((entry) => {
    if (entry.startTime && entry.endTime) return entry;
    const period = map.get(Number(entry.period));
    if (!period) return entry;
    return { ...entry, startTime: period.startTime, endTime: period.endTime };
  });
}

function minutesOverlap(aStart, aEnd, bStart, bEnd) {
  if (aStart == null || aEnd == null || bStart == null || bEnd == null) return false;
  return aStart < bEnd && bStart < aEnd;
}

function entriesOverlap(a, b, config) {
  if (Number(a.day) !== Number(b.day)) return false;
  const aTimes = periodTimes(a, config);
  const bTimes = periodTimes(b, config);
  const aStart = timeToMinutes(aTimes.startTime);
  const aEnd = timeToMinutes(aTimes.endTime);
  const bStart = timeToMinutes(bTimes.startTime);
  const bEnd = timeToMinutes(bTimes.endTime);
  if (minutesOverlap(aStart, aEnd, bStart, bEnd)) return true;
  return Number(a.period) === Number(b.period);
}

function yearClause(yearId, includeLegacy) {
  if (!yearId) return { academicYearId: null };
  const clauses = [{ academicYearId: objectId(yearId) }];
  if (includeLegacy) clauses.push({ academicYearId: null });
  return clauses.length === 1 ? clauses[0] : { $or: clauses };
}

function withYear(query, yearId, includeLegacy) {
  const clause = yearClause(yearId, includeLegacy);
  const base = { ...query };
  const existingAnd = Array.isArray(base.$and) ? base.$and : [];
  delete base.$and;
  base.$and = [...existingAnd, clause];
  return base;
}

function resolveYear(schoolId, rawYearId) {
  return (async () => {
    if (rawYearId !== undefined && rawYearId !== null && rawYearId !== '') {
      if (!mongoose.isValidObjectId(rawYearId)) {
        throw new TimetableError(400, 'Academic year is invalid.', { field: 'academicYearId' });
      }
      const year = await AcademicYear.findOne({ _id: rawYearId, schoolId }).lean();
      if (!year) throw new TimetableError(404, 'Academic year not found.');
      return { year, yearId: idString(year._id), yearName: year.name, isCurrent: !!year.isCurrent };
    }
    const current = await getCurrentAcademicYear(schoolId);
    return {
      year: current || null,
      yearId: current ? idString(current._id) : '',
      yearName: current ? current.name : '',
      isCurrent: !!current
    };
  })();
}

function includeLegacyFor(year) {
  return !year.yearId || year.isCurrent;
}

async function ensureConfig(schoolId, yearId) {
  const filter = { schoolId, academicYearId: yearId ? objectId(yearId) : null };
  let config = await TimetableConfig.findOne(filter);
  if (!config) {
    try {
      config = await TimetableConfig.create({
        ...filter,
        ...defaultConfigValues(),
        updatedBy: ''
      });
    } catch (err) {
      // Two first-load requests can race the unique school/year index. The
      // winner's row is the authoritative one.
      if (err && err.code === 11000) config = await TimetableConfig.findOne(filter);
      else throw err;
    }
  }
  if (!config) throw new TimetableError(500, 'Could not load the timetable configuration.');
  // A legacy or partially created configuration should still render a usable
  // week rather than an empty grid.
  if (!Array.isArray(config.days) || !config.days.length) config.days = [...DEFAULT_DAYS];
  if (!Array.isArray(config.periods) || !config.periods.length) config.periods = clone(DEFAULT_PERIODS);
  return config;
}

function validateConfigInput(body = {}, current = {}) {
  const days = body.days === undefined ? (current.days || [...DEFAULT_DAYS]) : body.days;
  if (!Array.isArray(days) || !days.length) {
    throw new TimetableError(400, 'Choose at least one school day.', { field: 'days' });
  }
  if (days.length > MAX_DAYS) {
    throw new TimetableError(400, `A week can have at most ${MAX_DAYS} school days.`, { field: 'days' });
  }
  const normalizedDays = [];
  for (const raw of days) {
    const day = DAY_NAMES.find((name) => name.toLowerCase() === String(raw).trim().toLowerCase());
    if (!day) throw new TimetableError(400, `Unknown school day: ${raw}.`, { field: 'days' });
    if (normalizedDays.includes(day)) throw new TimetableError(400, `Duplicate school day: ${day}.`, { field: 'days' });
    normalizedDays.push(day);
  }

  const rawPeriods = body.periods === undefined ? (current.periods || clone(DEFAULT_PERIODS)) : body.periods;
  if (!Array.isArray(rawPeriods) || !rawPeriods.length) {
    throw new TimetableError(400, 'Add at least one period.', { field: 'periods' });
  }
  if (rawPeriods.length > MAX_PERIODS + 10) {
    throw new TimetableError(400, 'The period list is too long.', { field: 'periods' });
  }

  const normalized = [];
  const lessonNumbers = new Set();
  let previousEnd = null;
  for (let index = 0; index < rawPeriods.length; index += 1) {
    const raw = rawPeriods[index] || {};
    const kind = ['lesson', 'break', 'lunch'].includes(raw.kind) ? raw.kind : 'lesson';
    const label = normalizeText(raw.label) || (kind === 'lesson' ? `Period ${index + 1}` : (kind === 'lunch' ? 'Lunch' : 'Break'));
    if (label.length > 60) {
      throw new TimetableError(400, 'Period labels must be 60 characters or fewer.', { field: 'periods' });
    }
    const startTime = parseTime(raw.startTime, 'periods');
    const endTime = parseTime(raw.endTime, 'periods');
    const startMinutes = timeToMinutes(startTime);
    const endMinutes = timeToMinutes(endTime);
    if (endMinutes <= startMinutes) {
      throw new TimetableError(400, `${label} must end after it starts.`, { field: 'periods' });
    }
    if (previousEnd != null && startMinutes < previousEnd) {
      throw new TimetableError(400, `${label} overlaps the previous period.`, { field: 'periods' });
    }
    previousEnd = endMinutes;

    let number = null;
    if (kind === 'lesson') {
      number = Number(raw.number);
      if (!Number.isInteger(number) || number < 1 || number > MAX_PERIODS) {
        throw new TimetableError(400, 'Every lesson period needs a unique period number.', { field: 'periods' });
      }
      if (lessonNumbers.has(number)) {
        throw new TimetableError(400, `Period ${number} appears more than once.`, { field: 'periods' });
      }
      lessonNumbers.add(number);
    }
    normalized.push({ number, label, startTime, endTime, kind });
  }
  if (!lessonNumbers.size) {
    throw new TimetableError(400, 'Add at least one teaching period.', { field: 'periods' });
  }

  if (body.roomRequired !== undefined && !isBooleanValue(body.roomRequired)) {
    throw new TimetableError(400, 'Room requirement must be true or false.', { field: 'roomRequired' });
  }
  const name = body.name === undefined ? (current.name || 'Standard week') : normalizeText(body.name);
  if (!name) throw new TimetableError(400, 'Configuration name is required.', { field: 'name' });
  if (name.length > 80) throw new TimetableError(400, 'Configuration name must be 80 characters or fewer.', { field: 'name' });

  return {
    name,
    days: normalizedDays,
    periods: normalized,
    roomRequired: body.roomRequired === undefined ? !!current.roomRequired : parseBoolean(body.roomRequired)
  };
}

async function hydrateEntries(entries, schoolId) {
  if (!entries.length) return [];
  const subjectIds = [...new Set(entries.map((entry) => idString(entry.subjectId)).filter(Boolean))];
  const teacherIds = [...new Set(entries.map((entry) => idString(entry.teacherId)).filter(Boolean))];
  const roomIds = [...new Set(entries.map((entry) => idString(entry.roomId)).filter(Boolean))];
  const [subjects, teachers, rooms] = await Promise.all([
    subjectIds.length ? Subject.find({ _id: { $in: subjectIds }, schoolId }).select('name gradeLevel stream isEes').lean() : [],
    teacherIds.length ? Admin.find({ _id: { $in: teacherIds }, schoolId }).select('fullName username role').lean() : [],
    roomIds.length ? Classroom.find({ _id: { $in: roomIds }, schoolId }).select('name code kind capacity').lean() : []
  ]);
  const subjectMap = new Map(subjects.map((subject) => [idString(subject._id), subject]));
  const teacherMap = new Map(teachers.map((teacher) => [idString(teacher._id), teacher]));
  const roomMap = new Map(rooms.map((room) => [idString(room._id), room]));

  return entries.map((entry) => {
    const subject = subjectMap.get(idString(entry.subjectId));
    const teacher = teacherMap.get(idString(entry.teacherId));
    const room = roomMap.get(idString(entry.roomId));
    return {
      ...entry,
      _id: idString(entry._id),
      academicYearId: idString(entry.academicYearId),
      subjectId: idString(entry.subjectId),
      teacherId: idString(entry.teacherId),
      roomId: idString(entry.roomId),
      subjectName: normalizeText(entry.subjectName) || (subject ? subject.name : ''),
      teacherName: normalizeText(entry.teacherName) || (teacher ? (teacher.fullName || teacher.username) : ''),
      room: normalizeText(entry.room) || (room ? room.name : ''),
      subject: subject || null,
      teacher: teacher || null,
      roomDoc: room || null,
      classLabel: classLabel(entry),
      dayLabel: DAY_NAMES[Number(entry.day) - 1] || '',
      startTime: normalizeText(entry.startTime),
      endTime: normalizeText(entry.endTime)
    };
  });
}

function dedupeClassEntries(entries, yearId) {
  const map = new Map();
  for (const entry of entries) {
    const key = `${classKey(entry)}|${Number(entry.day)}|${Number(entry.period)}`;
    const current = map.get(key);
    if (!current) {
      map.set(key, entry);
      continue;
    }
    const score = (candidate) => {
      let value = 0;
      if (yearId && idString(candidate.academicYearId) === String(yearId)) value += 10;
      const updated = candidate.updatedAt ? new Date(candidate.updatedAt).getTime() : 0;
      return value + updated / 1e15;
    };
    if (score(entry) > score(current)) map.set(key, entry);
  }
  return [...map.values()].sort((a, b) => (
    Number(a.day) - Number(b.day) || Number(a.period) - Number(b.period)
  ));
}

function issueSeverityRank(severity) {
  return severity === 'error' ? 0 : severity === 'warning' ? 1 : 2;
}

function issueId(type, key) {
  return `${type}:${key}`;
}

function makeIssue({ type, severity, title, detail, action, classKey: key, entryIds = [], classKeys = [], classLabels = [], day = null, period = null, startTime = '', endTime = '', subjectName = '', teacherName = '', room = '', teacherKey: tKey = '', roomKey: rKey = '' }) {
  return {
    id: issueId(type, `${key || classKeys.join('+')}|${day || ''}|${period || ''}|${entryIds.join(',')}`),
    type,
    severity,
    title,
    detail,
    action,
    classKey: key || '',
    entryId: entryIds[0] || '',
    entryIds,
    classKeys,
    classLabels,
    day,
    dayLabel: day ? DAY_NAMES[day - 1] : '',
    period,
    startTime,
    endTime,
    subjectName,
    teacherName,
    room,
    teacherKey: tKey,
    roomKey: rKey
  };
}

function buildIssues({
  classEntries, rawClassEntries, allEntries, config, subjects, assignments, classStream, plan
}) {
  const issues = [];
  const map = periodMap(config);
  const currentClassKey = classEntries.length
    ? classKey(classEntries[0])
    : (rawClassEntries.length ? classKey(rawClassEntries[0]) : '');
  const currentClassLabel = classEntries.length
    ? classLabel(classEntries[0])
    : (rawClassEntries.length ? classLabel(rawClassEntries[0]) : '');

  // Duplicate rows in the class itself. The API prevents new duplicates, but
  // older databases can still contain them.
  const slotCounts = new Map();
  for (const entry of rawClassEntries) {
    const key = `${Number(entry.day)}|${Number(entry.period)}`;
    if (!slotCounts.has(key)) slotCounts.set(key, []);
    slotCounts.get(key).push(entry);
  }
  for (const [slot, rows] of slotCounts.entries()) {
    if (rows.length < 2) continue;
    const [day, period] = slot.split('|').map(Number);
    const times = periodTimes(rows[0], config);
    issues.push(makeIssue({
      type: 'duplicate_slot',
      severity: 'error',
      title: 'Duplicate lesson in one period',
      detail: `${currentClassLabel} has ${rows.length} lessons in the same ${DAY_NAMES[day - 1]} period.`,
      action: 'Keep one lesson and remove the duplicate row.',
      classKey: currentClassKey,
      classKeys: [currentClassKey],
      classLabels: [currentClassLabel],
      entryIds: rows.map((row) => idString(row._id)),
      day,
      period,
      startTime: times.startTime,
      endTime: times.endTime
    }));
  }

  for (const entry of classEntries) {
    const times = periodTimes(entry, config);
    if (!(config.days || DEFAULT_DAYS).includes(DAY_NAMES[Number(entry.day) - 1])) {
      issues.push(makeIssue({
        type: 'invalid_day',
        severity: 'error',
        title: 'Lesson is on a non-school day',
        detail: `${DAY_NAMES[Number(entry.day) - 1] || 'This day'} is not part of the configured school week.`,
        action: 'Move the lesson to a school day or restore that day in Timetable setup.',
        classKey: currentClassKey,
        classKeys: [currentClassKey],
        classLabels: [currentClassLabel],
        entryIds: [idString(entry._id)],
        day: Number(entry.day),
        period: Number(entry.period),
        startTime: times.startTime,
        endTime: times.endTime,
        subjectName: entry.subjectName
      }));
    }
    if (!map.has(Number(entry.period))) {
      issues.push(makeIssue({
        type: 'invalid_period',
        severity: 'error',
        title: 'Lesson is outside the configured periods',
        detail: `${DAY_NAMES[Number(entry.day) - 1] || 'This day'} period ${entry.period} is not a teaching period in the current timetable configuration.`,
        action: 'Move the lesson to a configured period or restore that period in Timetable setup.',
        classKey: currentClassKey,
        classKeys: [currentClassKey],
        classLabels: [currentClassLabel],
        entryIds: [idString(entry._id)],
        day: Number(entry.day),
        period: Number(entry.period),
        startTime: times.startTime,
        endTime: times.endTime,
        subjectName: entry.subjectName
      }));
    }
    if (!entry.subjectId && !entry.subjectName) {
      issues.push(makeIssue({
        type: 'missing_subject',
        severity: 'error',
        title: 'Lesson has no subject',
        detail: `${DAY_NAMES[Number(entry.day) - 1]} period ${entry.period} has no subject recorded.`,
        action: 'Open the lesson and choose a subject.',
        classKey: currentClassKey,
        classKeys: [currentClassKey],
        classLabels: [currentClassLabel],
        entryIds: [idString(entry._id)],
        day: Number(entry.day),
        period: Number(entry.period),
        startTime: times.startTime,
        endTime: times.endTime
      }));
    }
    if (!entry.teacherId && !entry.teacherName) {
      issues.push(makeIssue({
        type: 'missing_teacher',
        severity: 'warning',
        title: 'Lesson has no teacher',
        detail: `${entry.subjectName || 'This lesson'} on ${DAY_NAMES[Number(entry.day) - 1]} has no teacher assigned.`,
        action: 'Assign an eligible teacher, or leave it as coverage to resolve before publishing.',
        classKey: currentClassKey,
        classKeys: [currentClassKey],
        classLabels: [currentClassLabel],
        entryIds: [idString(entry._id)],
        day: Number(entry.day),
        period: Number(entry.period),
        startTime: times.startTime,
        endTime: times.endTime,
        subjectName: entry.subjectName
      }));
    }
    if (config.roomRequired && !entry.roomId && !entry.room) {
      issues.push(makeIssue({
        type: 'missing_room',
        severity: 'error',
        title: 'Lesson has no room',
        detail: `${entry.subjectName || 'This lesson'} on ${DAY_NAMES[Number(entry.day) - 1]} needs a room because this timetable requires rooms.`,
        action: 'Assign a classroom or turn off the room requirement in Timetable setup.',
        classKey: currentClassKey,
        classKeys: [currentClassKey],
        classLabels: [currentClassLabel],
        entryIds: [idString(entry._id)],
        day: Number(entry.day),
        period: Number(entry.period),
        startTime: times.startTime,
        endTime: times.endTime,
        subjectName: entry.subjectName
      }));
    }

    const subject = entry.subjectId
      ? subjects.find((row) => idString(row._id) === idString(entry.subjectId))
      : subjects.find((row) => lower(row.name) === lower(entry.subjectName));
    if (subject) {
      if (Number(subject.gradeLevel) !== Number(entry.gradeLevel)) {
        issues.push(makeIssue({
          type: 'subject_placement',
          severity: 'warning',
          title: 'Subject belongs to another grade',
          detail: `${subject.name} is configured for ${gradeLabel(subject.gradeLevel)}, but this lesson is in ${gradeLabel(entry.gradeLevel)}.`,
          action: 'Choose a subject configured for this grade, or correct the subject placement.',
          classKey: currentClassKey,
          classKeys: [currentClassKey],
          classLabels: [currentClassLabel],
          entryIds: [idString(entry._id)],
          day: Number(entry.day),
          period: Number(entry.period),
          startTime: times.startTime,
          endTime: times.endTime,
          subjectName: entry.subjectName
        }));
      }
      if (subject.stream && classStream && lower(subject.stream) !== lower(classStream)) {
        issues.push(makeIssue({
          type: 'subject_stream',
          severity: 'warning',
          title: 'Subject stream does not match the class',
          detail: `${subject.name} is configured for ${subject.stream}, but this class is ${classStream}.`,
          action: 'Choose a subject for this stream, or correct the class stream.',
          classKey: currentClassKey,
          classKeys: [currentClassKey],
          classLabels: [currentClassLabel],
          entryIds: [idString(entry._id)],
          day: Number(entry.day),
          period: Number(entry.period),
          startTime: times.startTime,
          endTime: times.endTime,
          subjectName: entry.subjectName
        }));
      }
    }

    if (entry.teacherId && entry.subjectId) {
      const teacherAssignments = assignments.filter((row) => (
        idString(row.adminId) === idString(entry.teacherId)
        && idString(row.subjectId) === idString(entry.subjectId)
      ));
      const matching = teacherAssignments.some((row) => (
        (row.gradeLevel == null || Number(row.gradeLevel) === Number(entry.gradeLevel))
        && (!row.section || lower(row.section) === lower(entry.section))
      ));
      if (!teacherAssignments.length) {
        issues.push(makeIssue({
          type: 'teacher_assignment',
          severity: 'warning',
          title: 'Teacher is not assigned to this subject',
          detail: `${entry.teacherName || 'This teacher'} has no subject assignment for ${entry.subjectName || 'this subject'}.`,
          action: 'Confirm this is intentional coverage, or assign the teacher to the subject in Staff assignments.',
          classKey: currentClassKey,
          classKeys: [currentClassKey],
          classLabels: [currentClassLabel],
          entryIds: [idString(entry._id)],
          day: Number(entry.day),
          period: Number(entry.period),
          startTime: times.startTime,
          endTime: times.endTime,
          subjectName: entry.subjectName,
          teacherName: entry.teacherName,
          teacherKey: teacherKey(entry)
        }));
      } else if (!matching) {
        issues.push(makeIssue({
          type: 'teacher_assignment',
          severity: 'info',
          title: 'Teacher is assigned to another class for this subject',
          detail: `${entry.teacherName || 'This teacher'} teaches ${entry.subjectName || 'this subject'}, but not this grade and section.`,
          action: 'Check the assignment if this is not deliberate cover.',
          classKey: currentClassKey,
          classKeys: [currentClassKey],
          classLabels: [currentClassLabel],
          entryIds: [idString(entry._id)],
          day: Number(entry.day),
          period: Number(entry.period),
          startTime: times.startTime,
          endTime: times.endTime,
          subjectName: entry.subjectName,
          teacherName: entry.teacherName,
          teacherKey: teacherKey(entry)
        }));
      }
    }
  }

  // Teacher and room conflicts are detected across every class in the year,
  // not just the class currently on screen.
  const teacherGroups = new Map();
  const roomGroups = new Map();
  for (const entry of allEntries) {
    const tKey = teacherKey(entry);
    if (tKey) {
      const key = `${tKey}|${entry.day}`;
      if (!teacherGroups.has(key)) teacherGroups.set(key, []);
      teacherGroups.get(key).push(entry);
    }
    const rKey = roomKey(entry);
    if (rKey) {
      const key = `${rKey}|${entry.day}`;
      if (!roomGroups.has(key)) roomGroups.set(key, []);
      roomGroups.get(key).push(entry);
    }
  }

  const addPairIssues = (groups, type, label, keyName) => {
    for (const rows of groups.values()) {
      for (let i = 0; i < rows.length; i += 1) {
        for (let j = i + 1; j < rows.length; j += 1) {
          const a = rows[i];
          const b = rows[j];
          if (idString(a._id) === idString(b._id)) continue;
          if (classKey(a) === classKey(b) && Number(a.period) === Number(b.period)) continue;
          if (!entriesOverlap(a, b, config)) continue;
          const aTimes = periodTimes(a, config);
          const bTimes = periodTimes(b, config);
          const firstTimes = Number(a.period) <= Number(b.period) ? aTimes : bTimes;
          const classes = [classKey(a), classKey(b)];
          const labels = [classLabel(a), classLabel(b)];
          const entryIds = [idString(a._id), idString(b._id)];
          const names = keyName === 'teacher'
            ? [a.teacherName || b.teacherName]
            : [a.room || b.room];
          issues.push(makeIssue({
            type,
            severity: 'error',
            title: `${label} conflict`,
            detail: `${names[0] || label} is booked for ${classLabel(a)} and ${classLabel(b)} at the same time on ${DAY_NAMES[Number(a.day) - 1]}.`,
            action: `Move one lesson, or assign a different ${keyName}.`,
            classKeys: classes,
            classLabels: labels,
            entryIds,
            day: Number(a.day),
            period: Number(a.period) <= Number(b.period) ? Number(a.period) : Number(b.period),
            startTime: firstTimes.startTime,
            endTime: firstTimes.endTime,
            subjectName: a.subjectName || b.subjectName,
            teacherName: a.teacherName || b.teacherName,
            room: a.room || b.room,
            teacherKey: keyName === 'teacher' ? teacherKey(a) : '',
            roomKey: keyName === 'room' ? roomKey(a) : ''
          }));
        }
      }
    }
  };
  addPairIssues(teacherGroups, 'teacher_conflict', 'Teacher', 'teacher');
  addPairIssues(roomGroups, 'room_conflict', 'Room', 'room');

  const totalSlots = (config.days || []).length * lessonPeriods(config).length;
  const empty = Math.max(0, totalSlots - classEntries.length);
  if (currentClassKey && empty > 0 && totalSlots > 0) {
    issues.push(makeIssue({
      type: 'empty_periods',
      severity: 'info',
      title: `${empty} empty teaching period${empty === 1 ? '' : 's'}`,
      detail: `${currentClassLabel || 'This class'} has ${empty} of ${totalSlots} teaching periods without a lesson.`,
      action: 'Click an empty cell in the weekly grid to schedule a lesson.',
      classKey: currentClassKey,
      classKeys: [currentClassKey],
      classLabels: [currentClassLabel],
      day: null,
      period: null
    }));
  }

  // Curriculum coverage: a subject configured for the class but never scheduled
  // is useful information, not an error -- schools may deliberately rotate it.
  if (classStream !== undefined && currentClassKey) {
    const scheduled = new Set(classEntries.map((entry) => subjectKey(entry)).filter(Boolean));
    const candidates = subjects
      .filter((subject) => Number(subject.gradeLevel) === Number(classEntries[0]?.gradeLevel ?? rawClassEntries[0]?.gradeLevel))
      .filter((subject) => !subject.stream || !classStream || lower(subject.stream) === lower(classStream))
      .filter((subject) => !scheduled.has(`id:${idString(subject._id)}`) && !scheduled.has(`name:${lower(subject.name)}`));
    for (const subject of candidates.slice(0, 30)) {
      issues.push(makeIssue({
        type: 'unscheduled_subject',
        severity: 'info',
        title: 'Subject not scheduled',
        detail: `${subject.name} is configured for ${currentClassLabel}${classStream ? ` (${classStream})` : ''} but has no lesson this week.`,
        action: 'Schedule a lesson for this subject if it is required this term.',
        classKey: currentClassKey,
        classKeys: [currentClassKey],
        classLabels: [currentClassLabel],
        subjectName: subject.name
      }));
    }
  }

  if (plan && plan.status === 'changes_pending') {
    issues.push(makeIssue({
      type: 'unpublished_changes',
      severity: 'info',
      title: 'Published timetable has unpublished changes',
      detail: 'The class is using the last published schedule, but the working timetable has been edited since publication.',
      action: 'Review the changes and publish a new version when ready.',
      classKey: currentClassKey,
      classKeys: [currentClassKey],
      classLabels: [currentClassLabel]
    }));
  }

  return issues.sort((a, b) => (
    issueSeverityRank(a.severity) - issueSeverityRank(b.severity)
    || (Number(a.day) || 99) - (Number(b.day) || 99)
    || (Number(a.period) || 99) - (Number(b.period) || 99)
  ));
}

function statsFor(classEntries, config, issues) {
  const totalSlots = (config.days || []).length * lessonPeriods(config).length;
  const scheduled = classEntries.length;
  const minutes = classEntries.reduce((sum, entry) => {
    const times = periodTimes(entry, config);
    const start = timeToMinutes(times.startTime);
    const end = timeToMinutes(times.endTime);
    return sum + (start != null && end != null && end > start ? end - start : 0);
  }, 0);
  const issueCounts = { error: 0, warning: 0, info: 0 };
  for (const issue of issues) issueCounts[issue.severity] = (issueCounts[issue.severity] || 0) + 1;
  return {
    totalPeriods: totalSlots,
    scheduledPeriods: scheduled,
    emptyPeriods: Math.max(0, totalSlots - scheduled),
    teachingMinutes: minutes,
    teachingHours: Math.round((minutes / 60) * 10) / 10,
    lessonsWithoutTeacher: classEntries.filter((entry) => !entry.teacherId && !entry.teacherName).length,
    lessonsWithoutRoom: classEntries.filter((entry) => !entry.roomId && !entry.room).length,
    completionPercent: totalSlots ? Math.round((scheduled / totalSlots) * 100) : 0,
    teacherConflicts: issues.filter((issue) => issue.type === 'teacher_conflict').length,
    roomConflicts: issues.filter((issue) => issue.type === 'room_conflict').length,
    issueCounts
  };
}

function issuesForClass(issues, key) {
  return issues.filter((issue) => (
    issue.classKey === key
    || (Array.isArray(issue.classKeys) && issue.classKeys.includes(key))
  ));
}

async function loadClassTimetable(schoolId, query = {}) {
  const gradeLevel = parseGrade(query.gradeLevel ?? query.grade);
  const section = parseSection(query.section);
  const stream = parseStream(query.stream);
  const year = await resolveYear(schoolId, query.academicYearId);
  const config = await ensureConfig(schoolId, year.yearId);
  const includeLegacy = includeLegacyFor(year);

  const classQuery = withYear({ schoolId, gradeLevel, section }, year.yearId, includeLegacy);
  const [rawClassEntries, rawAllEntries, plan, subjects, assignments, school] = await Promise.all([
    TimetableEntry.find(classQuery).sort({ day: 1, period: 1 }).lean(),
    TimetableEntry.find(withYear({ schoolId }, year.yearId, includeLegacy)).sort({ day: 1, period: 1 }).lean(),
    TimetablePlan.findOne({
      schoolId,
      academicYearId: year.yearId ? objectId(year.yearId) : null,
      gradeLevel,
      section
    }).lean(),
    Subject.find({ schoolId, gradeLevel }).sort({ name: 1 }).lean(),
    TeacherAssignment.find({ schoolId, assignmentType: 'subject' }).select('adminId subjectId gradeLevel section').lean(),
    School.findById(schoolId).select('name logo').lean()
  ]);

  const classEntries = dedupeClassEntries(rawClassEntries, year.yearId);
  const configPlain = configObject(config);
  const [hydratedClass, hydratedAll] = await Promise.all([
    hydrateEntries(classEntries, schoolId),
    hydrateEntries(rawAllEntries, schoolId)
  ]);
  const classWithTimes = withConfiguredTimes(hydratedClass, configPlain);
  const allWithTimes = withConfiguredTimes(hydratedAll, configPlain);
  const allIssues = buildIssues({
    classEntries: classWithTimes,
    rawClassEntries: await hydrateEntries(rawClassEntries, schoolId),
    allEntries: allWithTimes,
    config: configPlain,
    subjects,
    assignments,
    classStream: stream,
    plan
  });
  const key = classEntries.length ? classKey(classEntries[0]) : classKey({ gradeLevel, section });
  const issues = issuesForClass(allIssues, key);
  const stats = statsFor(classWithTimes, configPlain, issues);
  const planPlain = plan ? {
    ...plan,
    _id: idString(plan._id),
    academicYearId: idString(plan.academicYearId),
    status: plan.status || 'draft'
  } : {
    status: classEntries.length ? 'draft' : 'none',
    version: 0,
    publishedAt: null,
    publishedBy: '',
    publishedByName: ''
  };

  return {
    context: {
      schoolId,
      schoolName: school?.name || '',
      schoolLogo: school?.logo || '',
      academicYearId: year.yearId,
      academicYearName: year.yearName,
      isCurrentYear: year.isCurrent,
      gradeLevel,
      section,
      stream,
      classLabel: `${gradeLabel(gradeLevel)}${section ? ` / ${section}` : ''}${stream ? ` / ${stream}` : ''}`,
      status: planPlain.status,
      version: planPlain.version || 0,
      publishedAt: planPlain.publishedAt || null,
      publishedBy: planPlain.publishedBy || '',
      publishedByName: planPlain.publishedByName || ''
    },
    config: configPlain,
    entries: classWithTimes,
    plan: planPlain,
    stats,
    issues,
    issueCounts: stats.issueCounts,
    duplicates: Math.max(0, rawClassEntries.length - classEntries.length)
  };
}

async function getOptions(schoolId, query = {}) {
  const year = await resolveYear(schoolId, query.academicYearId);
  const config = await ensureConfig(schoolId, year.yearId);
  const [school, years, classes, students, entries, subjects, teachers, assignments, rooms] = await Promise.all([
    School.findById(schoolId).select('name logo').lean(),
    AcademicYear.find({ schoolId }).sort({ isCurrent: -1, startDate: -1 }).lean(),
    ClassModel.find({ schoolId, isActive: true }).sort({ gradeLevel: 1, section: 1 }).lean(),
    Student.aggregate([
      { $match: { schoolId: objectId(schoolId), status: 'active' } },
      { $group: { _id: { grade: '$grade', section: '$section', stream: '$stream' }, count: { $sum: 1 } } }
    ]),
    TimetableEntry.aggregate([
      { $match: { schoolId: objectId(schoolId) } },
      { $group: { _id: { grade: '$gradeLevel', section: '$section', stream: '$stream' }, count: { $sum: 1 } } }
    ]),
    Subject.find({ schoolId }).sort({ gradeLevel: 1, name: 1 }).lean(),
    Admin.find({ schoolId, isActive: { $ne: false }, role: { $in: TEACHING_ROLES } })
      .select('fullName username role').sort({ fullName: 1, username: 1 }).lean(),
    TeacherAssignment.find({ schoolId, assignmentType: 'subject' })
      .select('adminId subjectId gradeLevel section').lean(),
    Classroom.find({ schoolId, isActive: { $ne: false } }).sort({ name: 1 }).lean()
  ]);

  const classMap = new Map();
  const addClass = (gradeLevel, section, stream, source, count = 0) => {
    if (gradeLevel === null || gradeLevel === undefined || gradeLevel === '') return;
    const grade = Number(gradeLevel);
    if (!Number.isInteger(grade)) return;
    const sectionText = normalizeText(section);
    const streamText = normalizeText(stream);
    const key = `${grade}|${sectionText}`;
    const existing = classMap.get(key);
    if (existing) {
      if (!existing.stream && streamText) existing.stream = streamText;
      existing.sources.add(source);
      if (source === 'students') existing.studentCount = (existing.studentCount || 0) + Number(count || 0);
      return;
    }
    classMap.set(key, {
      gradeLevel: grade,
      section: sectionText,
      stream: streamText,
      label: `${gradeLabel(grade)}${sectionText ? ` / ${sectionText}` : ''}${streamText ? ` / ${streamText}` : ''}`,
      sources: new Set([source]),
      studentCount: source === 'students' ? Number(count || 0) : 0
    });
  };
  for (const row of classes) addClass(row.gradeLevel, row.section, row.stream, 'classes');
  for (const row of students) addClass(row._id.grade, row._id.section, row._id.stream, 'students', row.count);
  for (const row of entries) addClass(row._id.grade, row._id.section, row._id.stream, 'timetable');

  const classList = [...classMap.values()]
    .map((row) => ({ ...row, sources: [...row.sources] }))
    .sort((a, b) => a.gradeLevel - b.gradeLevel || a.section.localeCompare(b.section) || a.stream.localeCompare(b.stream));

  return {
    school: { name: school?.name || '', logo: school?.logo || '' },
    academicYears: years.map((row) => ({
      _id: idString(row._id),
      name: row.name,
      isCurrent: !!row.isCurrent,
      startDate: row.startDate,
      endDate: row.endDate
    })),
    currentAcademicYearId: year.yearId,
    academicYearName: year.yearName,
    classes: classList,
    subjects: subjects.map((row) => ({
      _id: idString(row._id),
      name: row.name,
      gradeLevel: row.gradeLevel,
      stream: row.stream || '',
      isEes: !!row.isEes
    })),
    teachers: teachers.map((row) => ({
      _id: idString(row._id),
      name: row.fullName || row.username,
      role: row.role
    })),
    teacherAssignments: assignments.map((row) => ({
      adminId: idString(row.adminId),
      subjectId: idString(row.subjectId),
      gradeLevel: row.gradeLevel == null ? null : Number(row.gradeLevel),
      section: row.section || ''
    })),
    rooms: rooms.map((row) => ({
      _id: idString(row._id),
      name: row.name,
      code: row.code || '',
      kind: row.kind || 'classroom',
      capacity: row.capacity || 0
    })),
    config: configObject(config),
    canManage: true
  };
}

function parseTeacherId(raw) {
  const value = normalizeText(raw);
  if (!value) return '';
  if (!mongoose.isValidObjectId(value)) throw new TimetableError(400, 'Teacher is invalid.', { field: 'teacherId' });
  return value;
}

function parseRoomId(raw) {
  const value = normalizeText(raw);
  if (!value) return '';
  if (!mongoose.isValidObjectId(value)) throw new TimetableError(400, 'Room is invalid.', { field: 'roomId' });
  return value;
}

async function resolveSubject(schoolId, body, gradeLevel, stream) {
  const rawId = normalizeText(body.subjectId);
  let subject = null;
  if (rawId) {
    if (!mongoose.isValidObjectId(rawId)) throw new TimetableError(400, 'Subject is invalid.', { field: 'subjectId' });
    subject = await Subject.findOne({ _id: rawId, schoolId }).lean();
    if (!subject) throw new TimetableError(404, 'Subject not found.');
  }
  const name = normalizeText(body.subjectName) || (subject ? subject.name : '');
  if (!subject && !name) {
    throw new TimetableError(400, 'Choose a subject for this lesson.', { field: 'subjectId' });
  }
  if (subject) {
    if (Number(subject.gradeLevel) !== Number(gradeLevel)) {
      throw new TimetableError(400, `${subject.name} is configured for ${gradeLabel(subject.gradeLevel)}, not ${gradeLabel(gradeLevel)}.`, { field: 'subjectId' });
    }
    if (subject.stream && lower(subject.stream) !== lower(stream)) {
      throw new TimetableError(400, `${subject.name} belongs to ${subject.stream}. Choose a subject for ${stream || 'this class'}.`, { field: 'subjectId' });
    }
  }
  return { subject, subjectId: subject ? idString(subject._id) : '', subjectName: name };
}

async function resolveTeacher(schoolId, body) {
  const rawId = parseTeacherId(body.teacherId);
  let teacher = null;
  if (rawId) {
    teacher = await Admin.findOne({ _id: rawId, schoolId, isActive: { $ne: false } })
      .select('fullName username role').lean();
    if (!teacher) throw new TimetableError(404, 'Teacher not found.');
  }
  return {
    teacher,
    teacherId: teacher ? idString(teacher._id) : '',
    teacherName: teacher ? (teacher.fullName || teacher.username) : normalizeText(body.teacherName)
  };
}

async function resolveRoom(schoolId, body) {
  const rawId = parseRoomId(body.roomId);
  let room = null;
  if (rawId) {
    room = await Classroom.findOne({ _id: rawId, schoolId, isActive: { $ne: false } }).lean();
    if (!room) throw new TimetableError(404, 'Room not found.');
  }
  const roomName = room ? room.name : normalizeText(body.room);
  if (roomName.length > MAX_ROOM) {
    throw new TimetableError(400, `Room must be ${MAX_ROOM} characters or fewer.`, { field: 'room' });
  }
  return { roomId: room ? idString(room._id) : '', room: roomName };
}

function assignmentWarnings(assignments, { teacherId, subjectId, gradeLevel, section, teacherName, subjectName }) {
  if (!teacherId || !subjectId) return [];
  const rows = assignments.filter((row) => (
    idString(row.adminId) === String(teacherId) && idString(row.subjectId) === String(subjectId)
  ));
  if (!rows.length) {
    return [{
      type: 'teacher_assignment',
      severity: 'warning',
      message: `${teacherName || 'This teacher'} is not assigned to ${subjectName || 'this subject'}. Saving is allowed as deliberate cover.`
    }];
  }
  const matching = rows.some((row) => (
    (row.gradeLevel == null || Number(row.gradeLevel) === Number(gradeLevel))
    && (!row.section || lower(row.section) === lower(section))
  ));
  if (!matching) {
    return [{
      type: 'teacher_assignment',
      severity: 'info',
      message: `${teacherName || 'This teacher'} teaches this subject in another class. Confirm this cover is intentional.`
    }];
  }
  return [];
}

async function validateEntryInput(schoolId, body, { existing = null, year, config, proposed = [] } = {}) {
  const gradeLevel = parseGrade(body.gradeLevel ?? existing?.gradeLevel);
  const section = parseSection(body.section ?? existing?.section);
  const stream = parseStream(body.stream ?? existing?.stream);
  const day = parseDay(body.day ?? existing?.day, config.days || DEFAULT_DAYS);
  const period = parsePeriodNumber(body.period ?? existing?.period);
  const periodRow = periodMap(config).get(period);
  if (!periodRow) {
    throw new TimetableError(400, `Period ${period} is not a teaching period in the current timetable setup.`, { field: 'period' });
  }
  const { subject, subjectId, subjectName } = await resolveSubject(schoolId, {
    subjectId: body.subjectId !== undefined ? body.subjectId : existing?.subjectId,
    subjectName: body.subjectName !== undefined ? body.subjectName : existing?.subjectName
  }, gradeLevel, stream);
  const { teacher, teacherId, teacherName } = await resolveTeacher(schoolId, {
    teacherId: body.teacherId !== undefined ? body.teacherId : existing?.teacherId,
    teacherName: body.teacherName !== undefined ? body.teacherName : existing?.teacherName
  });
  const { roomId, room: roomName } = await resolveRoom(schoolId, {
    roomId: body.roomId !== undefined ? body.roomId : existing?.roomId,
    room: body.room !== undefined ? body.room : existing?.room
  });
  if (config.roomRequired && !roomId && !roomName) {
    throw new TimetableError(400, 'This timetable requires a room for every lesson.', { field: 'roomId' });
  }
  const notes = normalizeText(body.notes !== undefined ? body.notes : existing?.notes);
  if (notes.length > MAX_NOTES) {
    throw new TimetableError(400, `Lesson notes must be ${MAX_NOTES} characters or fewer.`, { field: 'notes' });
  }

  const doc = {
    schoolId,
    academicYearId: year.yearId ? objectId(year.yearId) : null,
    gradeLevel,
    section,
    stream,
    day,
    period,
    startTime: periodRow.startTime,
    endTime: periodRow.endTime,
    subjectId: subjectId ? objectId(subjectId) : null,
    subjectName,
    teacherId: teacherId ? objectId(teacherId) : null,
    teacherName,
    roomId: roomId ? objectId(roomId) : null,
    room: roomName,
    notes,
    updatedBy: '',
    updatedAt: new Date()
  };

  const includeLegacy = includeLegacyFor(year);
  const yearQuery = withYear({ schoolId }, year.yearId, includeLegacy);
  const excludeId = existing?._id ? String(existing._id) : null;

  const [classRows, teacherRows, roomRows] = await Promise.all([
    TimetableEntry.find({
      ...yearQuery,
      gradeLevel,
      section,
      day,
      period,
      ...(excludeId && mongoose.isValidObjectId(excludeId) ? { _id: { $ne: excludeId } } : {})
    }).lean(),
    teacherId
      ? TimetableEntry.find({
        ...yearQuery,
        day,
        ...(excludeId && mongoose.isValidObjectId(excludeId) ? { _id: { $ne: excludeId } } : {}),
        $or: [
          { teacherId: objectId(teacherId) },
          { teacherName: new RegExp(`^${escapeRegex(teacherName)}$`, 'i') }
        ]
      }).lean()
      : [],
    roomId
      ? TimetableEntry.find({
        ...yearQuery,
        day,
        ...(excludeId && mongoose.isValidObjectId(excludeId) ? { _id: { $ne: excludeId } } : {}),
        $or: [
          { roomId: objectId(roomId) },
          { room: new RegExp(`^${escapeRegex(roomName)}$`, 'i') }
        ]
      }).lean()
      : []
  ]);

  const conflicts = [];
  for (const row of classRows) {
    conflicts.push({ type: 'class_conflict', entry: row });
  }
  const checkAgainst = (rows, type) => {
    for (const row of rows) {
      if (entriesOverlap(row, doc, config)) conflicts.push({ type, entry: row });
    }
    for (const row of proposed) {
      if (entriesOverlap(row, doc, config)) conflicts.push({ type, entry: row, proposed: true });
    }
  };
  checkAgainst(teacherRows, 'teacher_conflict');
  checkAgainst(roomRows, 'room_conflict');

  if (conflicts.length) {
    const first = conflicts[0];
    const label = first.type === 'teacher_conflict' ? 'teacher' : first.type === 'room_conflict' ? 'room' : 'class';
    throw new TimetableError(409, `This slot creates a ${label} conflict.`, {
      code: 'schedule_conflict',
      conflicts,
      field: first.type === 'teacher_conflict' ? 'teacherId' : first.type === 'room_conflict' ? 'roomId' : 'period'
    });
  }

  const assignments = await TeacherAssignment.find({ schoolId, assignmentType: 'subject' })
    .select('adminId subjectId gradeLevel section').lean();
  const warnings = assignmentWarnings(assignments, {
    teacherId, subjectId, gradeLevel, section, teacherName, subjectName
  });
  return { doc, warnings, subject, teacher, room: roomName };
}

async function ensurePlan(schoolId, yearId, gradeLevel, section, stream, actorId = '') {
  const filter = {
    schoolId,
    academicYearId: yearId ? objectId(yearId) : null,
    gradeLevel,
    section
  };
  let plan = await TimetablePlan.findOne(filter);
  if (!plan) {
    try {
      plan = await TimetablePlan.create({
        ...filter,
        stream,
        status: 'draft',
        version: 0,
        updatedBy: actorId
      });
    } catch (err) {
      if (err && err.code === 11000) plan = await TimetablePlan.findOne(filter);
      else throw err;
    }
  }
  if (!plan) throw new TimetableError(500, 'Could not load the timetable publication state.');
  return plan;
}

function markPlanChanged(plan, actorId) {
  if (!plan) return null;
  plan.status = plan.status === 'published' ? 'changes_pending' : 'draft';
  plan.updatedBy = actorId || '';
  plan.updatedAt = new Date();
  return plan.save();
}

function assertPublishedChangeAllowed(plan, confirmPublishedChange) {
  if (plan && plan.status === 'published' && !confirmPublishedChange) {
    throw new TimetableError(409, 'This timetable is published. Confirm that you want to create a working revision.', {
      code: 'published_timetable',
      status: plan.status,
      version: plan.version || 0
    });
  }
}

async function saveEntry(schoolId, body, actorId) {
  const existing = body.id
    ? await TimetableEntry.findOne({ _id: body.id, schoolId })
    : null;
  if (body.id && !existing) throw new TimetableError(404, 'Lesson not found.');
  const year = await resolveYear(schoolId, body.academicYearId ?? existing?.academicYearId ?? undefined);
  const config = await ensureConfig(schoolId, year.yearId);
  const gradeLevel = parseGrade(body.gradeLevel ?? existing?.gradeLevel);
  const section = parseSection(body.section ?? existing?.section);
  const stream = parseStream(body.stream ?? existing?.stream);
  const plan = await ensurePlan(schoolId, year.yearId, gradeLevel, section, stream, actorId);
  assertPublishedChangeAllowed(plan, body.confirmPublishedChange === true || body.confirmPublishedChange === 'true');

  const { doc, warnings } = await validateEntryInput(schoolId, body, { existing, year, config });
  if (existing) {
    Object.assign(existing, doc);
    existing.updatedBy = actorId || '';
    await existing.save();
    await markPlanChanged(plan, actorId);
    await logAudit({
      schoolId,
      actorType: 'admin',
      actorId: actorId || '',
      action: 'timetable_lesson_update',
      targetType: 'timetableEntry',
      targetId: String(existing._id),
      details: { classLabel: classLabel(doc), day: doc.day, period: doc.period, subjectName: doc.subjectName }
    });
    return { entry: (await hydrateEntries([existing.toObject()], schoolId))[0], plan: plan.toObject(), warnings };
  }

  const created = await TimetableEntry.create({
    ...doc,
    createdBy: actorId || ''
  });
  await markPlanChanged(plan, actorId);
  await logAudit({
    schoolId,
    actorType: 'admin',
    actorId: actorId || '',
    action: 'timetable_lesson_create',
    targetType: 'timetableEntry',
    targetId: String(created._id),
    details: { classLabel: classLabel(doc), day: doc.day, period: doc.period, subjectName: doc.subjectName }
  });
  return { entry: (await hydrateEntries([created.toObject()], schoolId))[0], plan: plan.toObject(), warnings };
}

async function deleteEntry(schoolId, entryId, { actorId = '', confirmPublishedChange = false } = {}) {
  if (!mongoose.isValidObjectId(entryId)) throw new TimetableError(400, 'Lesson is invalid.');
  const entry = await TimetableEntry.findOne({ _id: entryId, schoolId });
  if (!entry) throw new TimetableError(404, 'Lesson not found.');
  const year = await resolveYear(schoolId, entry.academicYearId || undefined);
  const plan = await ensurePlan(schoolId, year.yearId, entry.gradeLevel, entry.section, entry.stream, actorId);
  assertPublishedChangeAllowed(plan, confirmPublishedChange);
  const details = { classLabel: classLabel(entry), day: entry.day, period: entry.period, subjectName: entry.subjectName };
  await entry.deleteOne();
  await markPlanChanged(plan, actorId);
  await logAudit({
    schoolId,
    actorType: 'admin',
    actorId,
    action: 'timetable_lesson_delete',
    targetType: 'timetableEntry',
    targetId: String(entryId),
    details
  });
  return { ok: true, plan: plan.toObject() };
}

async function bulkSchedule(schoolId, body, actorId) {
  const year = await resolveYear(schoolId, body.academicYearId);
  const config = await ensureConfig(schoolId, year.yearId);
  const gradeLevel = parseGrade(body.gradeLevel);
  const section = parseSection(body.section);
  const stream = parseStream(body.stream);
  const slots = Array.isArray(body.slots) ? body.slots : [];
  if (!slots.length) throw new TimetableError(400, 'Choose at least one day and period.', { field: 'slots' });
  if (slots.length > MAX_BULK_SLOTS) {
    throw new TimetableError(400, `Choose ${MAX_BULK_SLOTS} slots or fewer at a time.`, { field: 'slots' });
  }
  const plan = await ensurePlan(schoolId, year.yearId, gradeLevel, section, stream, actorId);
  assertPublishedChangeAllowed(plan, body.confirmPublishedChange === true || body.confirmPublishedChange === 'true');

  const seen = new Set();
  const normalizedSlots = [];
  for (const slot of slots) {
    const day = parseDay(slot.day, config.days || DEFAULT_DAYS);
    const period = parsePeriodNumber(slot.period);
    const key = `${day}|${period}`;
    if (seen.has(key)) throw new TimetableError(400, 'The same day and period was selected twice.', { field: 'slots' });
    seen.add(key);
    normalizedSlots.push({ day, period });
  }

  const proposed = [];
  const warnings = [];
  for (const slot of normalizedSlots) {
    const { doc, warnings: rowWarnings } = await validateEntryInput(schoolId, {
      ...body,
      gradeLevel,
      section,
      stream,
      day: slot.day,
      period: slot.period
    }, { year, config, proposed });
    proposed.push(doc);
    warnings.push(...rowWarnings);
  }

  let inserted = [];
  try {
    // Insert one at a time so a mid-batch failure can be rolled back. Mongo's
    // ordered insertMany does not expose the documents that were already
    // written, and leaving them behind would create half a copied timetable.
    for (const doc of proposed) {
      inserted.push(await TimetableEntry.create({
        ...doc,
        createdBy: actorId || ''
      }));
    }
  } catch (err) {
    if (inserted.length) {
      await TimetableEntry.deleteMany({ _id: { $in: inserted.map((row) => row._id) } }).catch(() => {});
    }
    throw err;
  }
  await markPlanChanged(plan, actorId);
  await logAudit({
    schoolId,
    actorType: 'admin',
    actorId,
    action: 'timetable_bulk_schedule',
    targetType: 'timetablePlan',
    targetId: String(plan._id),
    details: { classLabel: `${gradeLabel(gradeLevel)} / ${section}`, slots: normalizedSlots, subjectName: proposed[0]?.subjectName }
  });
  const configPlain = configObject(config);
  return {
    entries: withConfiguredTimes(await hydrateEntries(inserted.map((row) => row.toObject()), schoolId), configPlain),
    plan: plan.toObject(),
    warnings
  };
}

function buildConflictSummary(conflicts) {
  return conflicts.map((conflict) => ({
    type: conflict.type,
    entry: conflict.entry ? {
      _id: idString(conflict.entry._id),
      gradeLevel: conflict.entry.gradeLevel,
      section: conflict.entry.section,
      day: conflict.entry.day,
      period: conflict.entry.period,
      subjectName: conflict.entry.subjectName,
      teacherName: conflict.entry.teacherName,
      room: conflict.entry.room
    } : null,
    proposed: !!conflict.proposed
  }));
}

function analyzeProposed(proposed, allEntries, config, excludeIds = new Set()) {
  const conflicts = [];
  const relevant = allEntries.filter((entry) => !excludeIds.has(idString(entry._id)));
  const map = periodMap(config);
  for (let index = 0; index < proposed.length; index += 1) {
    const row = proposed[index];
    if (!map.has(Number(row.period))) {
      conflicts.push({ type: 'invalid_period', proposedIndex: index, entry: row });
      continue;
    }
    for (const other of relevant) {
      if (Number(other.gradeLevel) === Number(row.gradeLevel)
        && lower(other.section) === lower(row.section)
        && Number(other.day) === Number(row.day)
        && Number(other.period) === Number(row.period)) {
        conflicts.push({ type: 'class_conflict', proposedIndex: index, entry: other });
      }
      if (teacherKey(row) && teacherKey(row) === teacherKey(other) && entriesOverlap(row, other, config)) {
        conflicts.push({ type: 'teacher_conflict', proposedIndex: index, entry: other });
      }
      if (roomKey(row) && roomKey(row) === roomKey(other) && entriesOverlap(row, other, config)) {
        conflicts.push({ type: 'room_conflict', proposedIndex: index, entry: other });
      }
    }
    for (let j = 0; j < index; j += 1) {
      const prior = proposed[j];
      if (Number(prior.gradeLevel) === Number(row.gradeLevel)
        && lower(prior.section) === lower(row.section)
        && Number(prior.day) === Number(row.day)
        && Number(prior.period) === Number(row.period)) {
        conflicts.push({ type: 'class_conflict', proposedIndex: index, entry: prior, proposed: true });
      }
      if (teacherKey(prior) && teacherKey(prior) === teacherKey(row) && entriesOverlap(prior, row, config)) {
        conflicts.push({ type: 'teacher_conflict', proposedIndex: index, entry: prior, proposed: true });
      }
      if (roomKey(prior) && roomKey(prior) === roomKey(row) && entriesOverlap(prior, row, config)) {
        conflicts.push({ type: 'room_conflict', proposedIndex: index, entry: prior, proposed: true });
      }
    }
  }
  return conflicts;
}

async function copyPreview(schoolId, body) {
  const sourceYear = await resolveYear(schoolId, body.sourceAcademicYearId);
  const destYear = await resolveYear(schoolId, body.destinationAcademicYearId);
  const sourceGrade = parseGrade(body.sourceGradeLevel);
  const sourceSection = parseSection(body.sourceSection);
  const destGrade = parseGrade(body.destinationGradeLevel);
  const destSection = parseSection(body.destinationSection);
  const destStream = parseStream(body.destinationStream);
  const mode = body.mode === 'replace' ? 'replace' : 'merge';
  if (sourceYear.yearId === destYear.yearId && sourceGrade === destGrade && lower(sourceSection) === lower(destSection)) {
    throw new TimetableError(400, 'Choose a different destination class.');
  }
  const destConfig = await ensureConfig(schoolId, destYear.yearId);
  const sourceEntriesRaw = await TimetableEntry.find(withYear({
    schoolId, gradeLevel: sourceGrade, section: sourceSection
  }, sourceYear.yearId, includeLegacyFor(sourceYear))).sort({ day: 1, period: 1 }).lean();
  // A current-year row and a legacy duplicate can describe the same slot. The
  // class workspace already prefers the current row, so copying must use the
  // same view of the source or it would preview a conflict that the user cannot
  // see in the grid.
  const sourceEntries = dedupeClassEntries(sourceEntriesRaw, sourceYear.yearId);
  if (!sourceEntries.length) throw new TimetableError(400, 'The source class has no lessons to copy.');
  if (sourceEntries.length > MAX_COPY_ENTRIES) {
    throw new TimetableError(400, `Copy at most ${MAX_COPY_ENTRIES} lessons at a time.`);
  }
  const [destEntriesRaw, allDestEntriesRaw, subjects] = await Promise.all([
    TimetableEntry.find(withYear({
      schoolId, gradeLevel: destGrade, section: destSection
    }, destYear.yearId, includeLegacyFor(destYear))).lean(),
    TimetableEntry.find(withYear({ schoolId }, destYear.yearId, includeLegacyFor(destYear))).lean(),
    Subject.find({ schoolId, gradeLevel: destGrade }).lean()
  ]);
  const destEntries = dedupeClassEntries(destEntriesRaw, destYear.yearId);
  const allDestEntries = dedupeClassEntries(allDestEntriesRaw, destYear.yearId);

  const destMap = periodMap(configObject(destConfig));
  const sourceConfig = await ensureConfig(schoolId, sourceYear.yearId);
  const sourceMap = periodMap(configObject(sourceConfig));
  const existingSlots = new Set(destEntries.map((entry) => `${entry.day}|${entry.period}`));
  const proposed = [];
  const skipped = [];
  const incompatible = [];
  const destConfigPlain = configObject(destConfig);
  const destSubjectById = new Map(subjects.map((row) => [idString(row._id), row]));
  const destSubjectByName = new Map(subjects.map((row) => [lower(row.name), row]));

  for (const entry of sourceEntries) {
    const sourcePeriod = sourceMap.get(Number(entry.period));
    const destPeriod = destMap.get(Number(entry.period));
    if (!destPeriod) {
      incompatible.push({ entry, reason: `Destination has no period ${entry.period}.` });
      continue;
    }
    if (mode === 'merge' && existingSlots.has(`${entry.day}|${entry.period}`)) {
      skipped.push({ entry, reason: 'The destination already has a lesson in this slot.' });
      continue;
    }
    const subject = (entry.subjectId && destSubjectById.get(idString(entry.subjectId)))
      || destSubjectByName.get(lower(entry.subjectName));
    if (!subject) {
      incompatible.push({ entry, reason: `${entry.subjectName || 'Subject'} is not configured for ${gradeLabel(destGrade)}.` });
      continue;
    }
    if (subject.stream && lower(subject.stream) !== lower(destStream)) {
      incompatible.push({ entry, reason: `${subject.name} belongs to ${subject.stream}, not ${destStream || 'this class'}.` });
      continue;
    }
    proposed.push({
      schoolId,
      academicYearId: destYear.yearId ? objectId(destYear.yearId) : null,
      gradeLevel: destGrade,
      section: destSection,
      stream: destStream,
      day: Number(entry.day),
      period: Number(entry.period),
      startTime: destPeriod.startTime,
      endTime: destPeriod.endTime,
      subjectId: subject._id,
      subjectName: subject.name,
      teacherId: entry.teacherId || null,
      teacherName: entry.teacherName || '',
      roomId: entry.roomId || null,
      room: entry.room || '',
      notes: entry.notes || '',
      _sourceId: idString(entry._id),
      _sourcePeriod: sourcePeriod ? sourcePeriod.label : ''
    });
  }

  const excludeIds = new Set();
  if (mode === 'replace') {
    // Exclude every physical destination row, including a legacy duplicate that
    // is hidden from the deduplicated grid, or it would look like a conflict.
    for (const entry of destEntriesRaw) excludeIds.add(idString(entry._id));
  }
  const conflicts = analyzeProposed(proposed, allDestEntries, destConfigPlain, excludeIds);
  return {
    source: {
      academicYearId: sourceYear.yearId,
      academicYearName: sourceYear.yearName,
      gradeLevel: sourceGrade,
      section: sourceSection,
      label: `${gradeLabel(sourceGrade)} / ${sourceSection}`
    },
    destination: {
      academicYearId: destYear.yearId,
      academicYearName: destYear.yearName,
      gradeLevel: destGrade,
      section: destSection,
      stream: destStream,
      label: `${gradeLabel(destGrade)} / ${destSection}`
    },
    mode,
    sourceCount: sourceEntries.length,
    destinationCount: destEntries.length,
    copyable: proposed.length,
    skipped: skipped.map((row) => ({ ...row, entry: hydrateCopyEntry(row.entry) })),
    incompatible: incompatible.map((row) => ({ ...row, entry: hydrateCopyEntry(row.entry) })),
    conflicts: buildConflictSummary(conflicts),
    proposed: proposed.map((row) => ({
      day: row.day,
      period: row.period,
      subjectName: row.subjectName,
      teacherName: row.teacherName,
      room: row.room
    }))
  };
}

function hydrateCopyEntry(entry) {
  return {
    _id: idString(entry._id),
    gradeLevel: entry.gradeLevel,
    section: entry.section,
    day: entry.day,
    period: entry.period,
    subjectName: entry.subjectName,
    teacherName: entry.teacherName,
    room: entry.room
  };
}

async function copyTimetable(schoolId, body, actorId) {
  const preview = await copyPreview(schoolId, body);
  if (preview.conflicts.length) {
    throw new TimetableError(409, 'Copying would create scheduling conflicts.', {
      code: 'copy_conflicts',
      conflicts: preview.conflicts
    });
  }
  if (preview.incompatible.length && body.skipIncompatible === false) {
    throw new TimetableError(409, 'Some lessons are incompatible with the destination class.', {
      code: 'copy_incompatible',
      incompatible: preview.incompatible
    });
  }
  const mode = preview.mode;
  const destYear = await resolveYear(schoolId, body.destinationAcademicYearId);
  const destGrade = parseGrade(body.destinationGradeLevel);
  const destSection = parseSection(body.destinationSection);
  const destStream = parseStream(body.destinationStream);
  const plan = await ensurePlan(schoolId, destYear.yearId, destGrade, destSection, destStream, actorId);
  assertPublishedChangeAllowed(plan, body.confirmPublishedChange === true || body.confirmPublishedChange === 'true');
  if (preview.destinationCount > 0 && body.confirm !== true && body.confirm !== 'true') {
    throw new TimetableError(409, 'The destination already has lessons. Confirm the copy before replacing or merging.', {
      code: 'copy_confirmation_required'
    });
  }

  const destQuery = withYear({
    schoolId, gradeLevel: destGrade, section: destSection
  }, destYear.yearId, includeLegacyFor(destYear));
  // Keep the old rows until the new copy has been written. Replacing first and
  // inserting second loses the class timetable if the insert fails.
  const destBefore = await TimetableEntry.find(destQuery).select('_id day period').lean();
  const existing = destBefore;
  const existingSlots = new Set(existing.map((entry) => `${entry.day}|${entry.period}`));
  const config = await ensureConfig(schoolId, destYear.yearId);
  const destMap = periodMap(configObject(config));
  const sourceYear = await resolveYear(schoolId, body.sourceAcademicYearId);
  const sourceGrade = parseGrade(body.sourceGradeLevel);
  const sourceSection = parseSection(body.sourceSection);
  const sourceEntriesRaw = await TimetableEntry.find(withYear({
    schoolId, gradeLevel: sourceGrade, section: sourceSection
  }, sourceYear.yearId, includeLegacyFor(sourceYear))).lean();
  const sourceEntries = dedupeClassEntries(sourceEntriesRaw, sourceYear.yearId);
  const subjects = await Subject.find({ schoolId, gradeLevel: destGrade }).lean();
  const subjectById = new Map(subjects.map((row) => [idString(row._id), row]));
  const subjectByName = new Map(subjects.map((row) => [lower(row.name), row]));

  const docs = [];
  for (const entry of sourceEntries) {
    if (mode === 'merge' && existingSlots.has(`${entry.day}|${entry.period}`)) continue;
    const period = destMap.get(Number(entry.period));
    if (!period) continue;
    const subject = (entry.subjectId && subjectById.get(idString(entry.subjectId)))
      || subjectByName.get(lower(entry.subjectName));
    if (!subject) continue;
    if (subject.stream && lower(subject.stream) !== lower(destStream)) continue;
    docs.push({
      schoolId,
      academicYearId: destYear.yearId ? objectId(destYear.yearId) : null,
      gradeLevel: destGrade,
      section: destSection,
      stream: destStream,
      day: Number(entry.day),
      period: Number(entry.period),
      startTime: period.startTime,
      endTime: period.endTime,
      subjectId: subject._id,
      subjectName: subject.name,
      teacherId: entry.teacherId || null,
      teacherName: entry.teacherName || '',
      roomId: entry.roomId || null,
      room: entry.room || '',
      notes: entry.notes || '',
      createdBy: actorId || '',
      updatedBy: actorId || '',
      updatedAt: new Date()
    });
  }
  let inserted = [];
  try {
    for (const doc of docs) {
      inserted.push(await TimetableEntry.create(doc));
    }
  } catch (err) {
    if (inserted.length) {
      await TimetableEntry.deleteMany({ _id: { $in: inserted.map((row) => row._id) } }).catch(() => {});
    }
    throw err;
  }
  if (mode === 'replace' && destBefore.length) {
    try {
      await TimetableEntry.deleteMany({ _id: { $in: destBefore.map((row) => row._id) } });
    } catch (err) {
      if (inserted.length) {
        await TimetableEntry.deleteMany({ _id: { $in: inserted.map((row) => row._id) } }).catch(() => {});
      }
      throw err;
    }
  }
  await markPlanChanged(plan, actorId);
  await logAudit({
    schoolId,
    actorType: 'admin',
    actorId,
    action: 'timetable_copy',
    targetType: 'timetablePlan',
    targetId: String(plan._id),
    details: {
      source: preview.source,
      destination: preview.destination,
      mode,
      copied: inserted.length,
      skipped: preview.skipped.length,
      incompatible: preview.incompatible.length
    }
  });
  return {
    copied: inserted.length,
    skipped: preview.skipped,
    incompatible: preview.incompatible,
    plan: plan.toObject()
  };
}

async function publishTimetable(schoolId, body, actor) {
  const gradeLevel = parseGrade(body.gradeLevel);
  const section = parseSection(body.section);
  const year = await resolveYear(schoolId, body.academicYearId);
  const data = await loadClassTimetable(schoolId, {
    gradeLevel, section, stream: body.stream, academicYearId: year.yearId
  });
  if (!data.entries.length) throw new TimetableError(400, 'Add at least one lesson before publishing.');
  const errors = data.issues.filter((issue) => issue.severity === 'error');
  if (errors.length) {
    throw new TimetableError(409, 'Resolve the critical schedule issues before publishing.', {
      code: 'timetable_conflicts',
      issues: errors
    });
  }
  const plan = await ensurePlan(schoolId, year.yearId, gradeLevel, section, parseStream(body.stream), actor.id);
  plan.status = 'published';
  plan.version = Number(plan.version || 0) + 1;
  plan.publishedAt = new Date();
  plan.publishedBy = actor.id || '';
  plan.publishedByName = actor.name || '';
  plan.updatedBy = actor.id || '';
  plan.updatedAt = new Date();
  await plan.save();
  await logAudit({
    schoolId,
    actorType: 'admin',
    actorId: actor.id || '',
    action: 'timetable_publish',
    targetType: 'timetablePlan',
    targetId: String(plan._id),
    details: { classLabel: data.context.classLabel, version: plan.version, academicYear: data.context.academicYearName }
  });
  return { plan: plan.toObject(), issues: data.issues };
}

async function unpublishTimetable(schoolId, body, actor) {
  const gradeLevel = parseGrade(body.gradeLevel);
  const section = parseSection(body.section);
  const year = await resolveYear(schoolId, body.academicYearId);
  if (body.confirm !== true && body.confirm !== 'true') {
    throw new TimetableError(409, 'Confirm that you want to withdraw this published timetable.', {
      code: 'unpublish_confirmation_required'
    });
  }
  const plan = await ensurePlan(schoolId, year.yearId, gradeLevel, section, parseStream(body.stream), actor.id);
  plan.status = 'draft';
  plan.publishedAt = null;
  plan.publishedBy = '';
  plan.publishedByName = '';
  plan.updatedBy = actor.id || '';
  plan.updatedAt = new Date();
  await plan.save();
  await logAudit({
    schoolId,
    actorType: 'admin',
    actorId: actor.id || '',
    action: 'timetable_unpublish',
    targetType: 'timetablePlan',
    targetId: String(plan._id),
    details: { gradeLevel, section }
  });
  return { plan: plan.toObject() };
}

async function availability(schoolId, query) {
  const year = await resolveYear(schoolId, query.academicYearId);
  const config = await ensureConfig(schoolId, year.yearId);
  const day = parseDay(query.day, config.days || DEFAULT_DAYS);
  const period = parsePeriodNumber(query.period);
  const periodRow = periodMap(config).get(period);
  if (!periodRow) throw new TimetableError(400, 'That is not a teaching period.');
  const excludeId = normalizeText(query.excludeId);
  const teacherId = parseTeacherId(query.teacherId);
  const roomId = parseRoomId(query.roomId);
  const gradeLevel = query.gradeLevel !== undefined ? parseGrade(query.gradeLevel) : null;
  const section = parseSection(query.section);
  const yearQuery = withYear({ schoolId }, year.yearId, includeLegacyFor(year));
  const proposed = {
    day,
    period,
    startTime: periodRow.startTime,
    endTime: periodRow.endTime,
    teacherId,
    roomId,
    gradeLevel,
    section
  };
  const rows = await TimetableEntry.find({
    ...yearQuery,
    day,
    ...(excludeId && mongoose.isValidObjectId(excludeId) ? { _id: { $ne: excludeId } } : {})
  }).lean();
  const hydrated = await hydrateEntries(rows, schoolId);
  const teacherConflicts = teacherId
    ? hydrated.filter((entry) => idString(entry.teacherId) === teacherId && entriesOverlap(entry, proposed, configObject(config)))
    : [];
  const roomConflicts = roomId
    ? hydrated.filter((entry) => idString(entry.roomId) === roomId && entriesOverlap(entry, proposed, configObject(config)))
    : [];
  const classConflicts = gradeLevel !== null
    ? hydrated.filter((entry) => (
      Number(entry.gradeLevel) === Number(gradeLevel)
      && lower(entry.section) === lower(section)
      && Number(entry.day) === day
      && Number(entry.period) === period
    ))
    : [];
  return {
    period: periodRow,
    day,
    dayLabel: DAY_NAMES[day - 1],
    teacherConflicts,
    roomConflicts,
    classConflicts
  };
}

async function teacherSchedule(schoolId, teacherId, query = {}) {
  const id = parseTeacherId(teacherId);
  const teacher = await Admin.findOne({ _id: id, schoolId }).select('fullName username role').lean();
  if (!teacher) throw new TimetableError(404, 'Teacher not found.');
  const year = await resolveYear(schoolId, query.academicYearId);
  const config = await ensureConfig(schoolId, year.yearId);
  const yearQuery = withYear({ schoolId }, year.yearId, includeLegacyFor(year));
  const name = teacher.fullName || teacher.username;
  const assignments = await TeacherAssignment.find({
    schoolId, adminId: id, assignmentType: 'subject'
  }).select('subjectId').lean();
  const subjectIds = assignments.map((row) => row.subjectId).filter(Boolean);
  const or = [
    { teacherId: objectId(id) },
    { teacherName: new RegExp(`^${escapeRegex(name)}$`, 'i') }
  ];
  if (subjectIds.length) {
    or.push({ subjectId: { $in: subjectIds }, $or: [{ teacherId: null }, { teacherId: { $exists: false } }] });
  }
  const entries = await TimetableEntry.find({ ...yearQuery, $and: [...(yearQuery.$and || []), { $or: or }] })
    .sort({ day: 1, period: 1 }).lean();
  const allEntries = await TimetableEntry.find(yearQuery).lean();
  const dedupedEntries = dedupeClassEntries(entries, year.yearId);
  const [hydrated, hydratedAll] = await Promise.all([
    hydrateEntries(dedupedEntries, schoolId),
    hydrateEntries(allEntries, schoolId)
  ]);
  const configPlain = configObject(config);
  const hydratedWithTimes = withConfiguredTimes(hydrated, configPlain);
  const allIssues = buildIssues({
    classEntries: [],
    rawClassEntries: [],
    allEntries: hydratedAll,
    config: configPlain,
    subjects: await Subject.find({ schoolId }).lean(),
    assignments: await TeacherAssignment.find({ schoolId, assignmentType: 'subject' }).lean(),
    classStream: '',
    plan: null
  });
  const issues = allIssues.filter((issue) => issue.teacherKey === `id:${id}` || issue.teacherName === name);
  const totalMinutes = hydratedWithTimes.reduce((sum, entry) => {
    const times = periodTimes(entry, configPlain);
    const start = timeToMinutes(times.startTime);
    const end = timeToMinutes(times.endTime);
    return sum + (start != null && end != null && end > start ? end - start : 0);
  }, 0);
  return {
    teacher: { _id: id, name },
    context: { academicYearId: year.yearId, academicYearName: year.yearName },
    config: configPlain,
    entries: hydratedWithTimes,
    issues,
    summary: {
      scheduledPeriods: hydratedWithTimes.length,
      teachingHours: Math.round((totalMinutes / 60) * 10) / 10,
      classes: new Set(hydratedWithTimes.map((entry) => classLabel(entry))).size,
      conflicts: issues.filter((issue) => issue.type === 'teacher_conflict').length
    }
  };
}

async function roomSchedule(schoolId, roomId, query = {}) {
  const id = parseRoomId(roomId);
  const room = await Classroom.findOne({ _id: id, schoolId }).lean();
  if (!room) throw new TimetableError(404, 'Room not found.');
  const year = await resolveYear(schoolId, query.academicYearId);
  const config = await ensureConfig(schoolId, year.yearId);
  const yearQuery = withYear({ schoolId }, year.yearId, includeLegacyFor(year));
  const entries = await TimetableEntry.find({
    ...yearQuery,
    $and: [...(yearQuery.$and || []), {
      $or: [
        { roomId: objectId(id) },
        { room: new RegExp(`^${escapeRegex(room.name)}$`, 'i') }
      ]
    }]
  }).sort({ day: 1, period: 1 }).lean();
  const allEntries = await TimetableEntry.find(yearQuery).lean();
  const dedupedEntries = dedupeClassEntries(entries, year.yearId);
  const [hydrated, hydratedAll] = await Promise.all([
    hydrateEntries(dedupedEntries, schoolId),
    hydrateEntries(allEntries, schoolId)
  ]);
  const configPlain = configObject(config);
  const allIssues = buildIssues({
    classEntries: [],
    rawClassEntries: [],
    allEntries: hydratedAll,
    config: configPlain,
    subjects: await Subject.find({ schoolId }).lean(),
    assignments: await TeacherAssignment.find({ schoolId, assignmentType: 'subject' }).lean(),
    classStream: '',
    plan: null
  });
  const issues = allIssues.filter((issue) => issue.roomKey === `id:${id}` || lower(issue.room) === lower(room.name));
  const hydratedWithTimes = withConfiguredTimes(hydrated, configPlain);
  return {
    room: { _id: id, name: room.name, code: room.code || '', kind: room.kind || 'classroom', capacity: room.capacity || 0 },
    context: { academicYearId: year.yearId, academicYearName: year.yearName },
    config: configPlain,
    entries: hydratedWithTimes,
    issues,
    summary: {
      scheduledPeriods: hydratedWithTimes.length,
      classes: new Set(hydratedWithTimes.map((entry) => classLabel(entry))).size,
      conflicts: issues.filter((issue) => issue.type === 'room_conflict').length
    }
  };
}

async function getConfig(schoolId, query = {}) {
  const year = await resolveYear(schoolId, query.academicYearId);
  const config = await ensureConfig(schoolId, year.yearId);
  return {
    config: configObject(config),
    context: { academicYearId: year.yearId, academicYearName: year.yearName }
  };
}

async function updateConfig(schoolId, body, actorId) {
  const year = await resolveYear(schoolId, body.academicYearId);
  const current = await ensureConfig(schoolId, year.yearId);
  const normalized = validateConfigInput(body, configObject(current));
  const lessonNumbers = new Set(normalized.periods.filter((period) => period.kind === 'lesson').map((period) => Number(period.number)));
  const affected = await TimetableEntry.find(withYear({ schoolId }, year.yearId, includeLegacyFor(year)))
    .select('gradeLevel section day period subjectName').lean();
  const affectedEntries = affected.filter((entry) => !lessonNumbers.has(Number(entry.period)));
  if (affectedEntries.length && body.confirm !== true && body.confirm !== 'true') {
    throw new TimetableError(409, 'This configuration change affects existing lessons.', {
      code: 'config_affects_entries',
      affectedEntries: affectedEntries.length,
      examples: affectedEntries.slice(0, 10).map((entry) => ({
        _id: idString(entry._id),
        classLabel: classLabel(entry),
        day: entry.day,
        period: entry.period,
        subjectName: entry.subjectName
      }))
    });
  }

  current.name = normalized.name;
  current.days = normalized.days;
  current.periods = normalized.periods;
  current.roomRequired = normalized.roomRequired;
  current.updatedBy = actorId || '';
  current.updatedAt = new Date();
  await current.save();

  if (affectedEntries.length) {
    await TimetablePlan.updateMany(
      { schoolId, academicYearId: year.yearId ? objectId(year.yearId) : null, status: 'published' },
      { $set: { status: 'changes_pending', updatedBy: actorId || '', updatedAt: new Date() } }
    );
  }
  await logAudit({
    schoolId,
    actorType: 'admin',
    actorId,
    action: 'timetable_config_update',
    targetType: 'timetableConfig',
    targetId: String(current._id),
    details: { days: normalized.days, periods: normalized.periods.length, roomRequired: normalized.roomRequired, affectedEntries: affectedEntries.length }
  });
  return {
    config: configObject(current),
    affectedEntries: affectedEntries.length,
    warnings: affectedEntries.length
      ? [`${affectedEntries.length} existing lesson${affectedEntries.length === 1 ? '' : 's'} now sit outside the configured teaching periods. They were preserved and are reported as schedule issues.`]
      : []
  };
}

function csvCell(value) {
  const text = String(value == null ? '' : value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function exportCsv(schoolId, query = {}) {
  const data = await loadClassTimetable(schoolId, query);
  const status = data.plan.status === 'published'
    ? `Published (version ${data.plan.version})`
    : data.plan.status === 'changes_pending'
      ? 'Published with unpublished changes'
      : 'Draft';
  const rows = [
    ['School', data.context.schoolName || ''],
    ['Academic year', data.context.academicYearName || ''],
    ['Class', data.context.classLabel],
    ['Status', status],
    [],
    ['Day', 'Period', 'Start', 'End', 'Subject', 'Teacher', 'Room', 'Notes']
  ];
  for (const entry of data.entries) {
    const times = periodTimes(entry, data.config);
    rows.push([
      DAY_NAMES[Number(entry.day) - 1] || '',
      entry.period,
      times.startTime,
      times.endTime,
      entry.subjectName,
      entry.teacherName,
      entry.room,
      entry.notes
    ]);
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

module.exports = {
  DAY_NAMES,
  DEFAULT_DAYS,
  DEFAULT_PERIODS,
  TimetableError,
  getOptions,
  loadClassTimetable,
  getConfig,
  updateConfig,
  saveEntry,
  deleteEntry,
  bulkSchedule,
  copyPreview,
  copyTimetable,
  publishTimetable,
  unpublishTimetable,
  availability,
  teacherSchedule,
  roomSchedule,
  exportCsv
};
