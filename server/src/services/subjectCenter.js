const mongoose = require('mongoose');
const {
  School, AcademicYear, Subject, Student, TeacherAssignment, Exam, Mark,
  TimetableEntry, QuestionBank, LearningResource, Assignment
} = require('../models');
const { logAudit } = require('./audit');
const { getCurrentAcademicYear } = require('./academicYear');

// The subject catalogue is one school-wide collection. A "subject" in EduOS is
// a configuration: the same name may legitimately appear in Grade 10, Grade 11
// Natural Science and Grade 11 Social Science. Everything below keeps that
// distinction explicit instead of collapsing the rows into a fake master list.
const MIN_GRADE = 0;
const MAX_GRADE = 13;
const MAX_NAME = 120;
const MAX_QUERY = 100;
const MAX_PAGE_SIZE = 200;
const MAX_BULK = 200;
const MAX_DIAGNOSTICS = 200;

const VALID_STREAMS = Object.freeze(['Social Science', 'Natural Science']);
const GENERAL_STREAM_LABEL = 'General / No stream';

class SubjectError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'SubjectError';
    this.status = status;
    this.extra = extra;
  }
}

function normalizeName(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeStream(value) {
  const raw = String(value || '').trim();
  return raw || null;
}

function canonicalStream(value) {
  const raw = normalizeStream(value);
  if (!raw) return null;
  const match = VALID_STREAMS.find((stream) => stream.toLowerCase() === raw.toLowerCase());
  return match || raw;
}

function streamKey(value) {
  return normalizeName(value);
}

function streamLabel(value) {
  return normalizeStream(value) || GENERAL_STREAM_LABEL;
}

function gradeLabel(value) {
  return Number.isInteger(Number(value)) ? `Grade ${Number(value)}` : 'Unknown grade';
}

function toObjectId(value) {
  return new mongoose.Types.ObjectId(String(value));
}

function subjectIdOf(value) {
  return String(value?._id || value || '');
}

function parseGrade(raw) {
  if (raw === '' || raw === null || raw === undefined) {
    return { error: 'Grade level is required.' };
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < MIN_GRADE || value > MAX_GRADE) {
    return { error: `Grade level must be a whole number between ${MIN_GRADE} and ${MAX_GRADE}.` };
  }
  return { value };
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

function emptyUsage() {
  return {
    teacherAssignments: 0,
    exams: 0,
    marks: 0,
    timetableEntries: 0,
    questionBank: 0,
    learningResources: 0,
    assignments: 0,
    total: 0
  };
}

function dependencySummary(usage) {
  const u = usage || emptyUsage();
  const parts = [];
  if (u.teacherAssignments) parts.push(`${u.teacherAssignments} teacher assignment${u.teacherAssignments === 1 ? '' : 's'}`);
  if (u.exams) parts.push(`${u.exams} exam${u.exams === 1 ? '' : 's'}`);
  if (u.marks) parts.push(`${u.marks} mark${u.marks === 1 ? '' : 's'}`);
  if (u.timetableEntries) parts.push(`${u.timetableEntries} timetable entr${u.timetableEntries === 1 ? 'y' : 'ies'}`);
  if (u.questionBank) parts.push(`${u.questionBank} question-bank item${u.questionBank === 1 ? '' : 's'}`);
  if (u.learningResources) parts.push(`${u.learningResources} learning resource${u.learningResources === 1 ? '' : 's'}`);
  if (u.assignments) parts.push(`${u.assignments} assignment${u.assignments === 1 ? '' : 's'}`);
  return parts.length ? parts.join(', ') : 'no linked records';
}

function validateCreate(body = {}) {
  const errors = [];
  const name = String(body.name || '').trim();
  if (!name) errors.push({ field: 'name', message: 'Subject name is required.' });
  else if (name.length > MAX_NAME) errors.push({ field: 'name', message: `Subject name must be ${MAX_NAME} characters or fewer.` });

  const grade = parseGrade(body.gradeLevel);
  if (grade.error) errors.push({ field: 'gradeLevel', message: grade.error });

  const stream = canonicalStream(body.stream);
  if (stream && !VALID_STREAMS.some((value) => value.toLowerCase() === stream.toLowerCase())) {
    errors.push({
      field: 'stream',
      message: `Stream must be ${VALID_STREAMS.join(' or ')}, or left as ${GENERAL_STREAM_LABEL}.`
    });
  }
  if (!grade.error && grade.value <= 10 && stream) {
    errors.push({
      field: 'stream',
      message: 'Streams apply to Grade 11 and above. Leave the stream as General / No stream for this grade.'
    });
  }
  if (body.isEes !== undefined && !isBooleanValue(body.isEes)) {
    errors.push({ field: 'isEes', message: 'Decisive must be true or false.' });
  }

  if (errors.length) {
    throw new SubjectError(400, errors[0].message, { field: errors[0].field, fields: errors });
  }

  return {
    name,
    gradeLevel: grade.value,
    stream,
    isEes: parseBoolean(body.isEes)
  };
}

function mergeUpdate(current, body = {}) {
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
  if (!has('name') && !has('gradeLevel') && !has('stream') && !has('isEes')) {
    throw new SubjectError(400, 'Nothing to update.');
  }

  const name = has('name') ? String(body.name || '').trim() : current.name;
  const gradeResult = has('gradeLevel') ? parseGrade(body.gradeLevel) : { value: current.gradeLevel };
  const stream = has('stream') ? canonicalStream(body.stream) : normalizeStream(current.stream);
  const errors = [];

  if (!name) errors.push({ field: 'name', message: 'Subject name is required.' });
  else if (name.length > MAX_NAME) errors.push({ field: 'name', message: `Subject name must be ${MAX_NAME} characters or fewer.` });
  if (gradeResult.error) errors.push({ field: 'gradeLevel', message: gradeResult.error });

  const streamChanged = streamKey(stream) !== streamKey(current.stream);
  if (streamChanged && stream && !VALID_STREAMS.some((value) => value.toLowerCase() === stream.toLowerCase())) {
    errors.push({
      field: 'stream',
      message: `Stream must be ${VALID_STREAMS.join(' or ')}, or left as ${GENERAL_STREAM_LABEL}.`
    });
  }

  const placementChanged = !gradeResult.error
    && (Number(gradeResult.value) !== Number(current.gradeLevel) || streamChanged);
  if (placementChanged && !gradeResult.error && gradeResult.value <= 10 && stream) {
    errors.push({
      field: 'stream',
      message: 'Streams apply to Grade 11 and above. Leave the stream as General / No stream for this grade.'
    });
  }
  if (has('isEes') && !isBooleanValue(body.isEes)) {
    errors.push({ field: 'isEes', message: 'Decisive must be true or false.' });
  }

  if (errors.length) {
    throw new SubjectError(400, errors[0].message, { field: errors[0].field, fields: errors });
  }

  return {
    name,
    gradeLevel: gradeResult.value,
    stream,
    isEes: has('isEes') ? parseBoolean(body.isEes, !!current.isEes) : !!current.isEes,
    placementChanged,
    nameChanged: name !== current.name,
    eesChanged: has('isEes') ? parseBoolean(body.isEes, !!current.isEes) !== !!current.isEes : false
  };
}

function duplicateKey(subject) {
  return `${normalizeName(subject.name)}|${Number(subject.gradeLevel)}|${streamKey(subject.stream)}`;
}

function findDuplicate(subjects, candidate, excludeId = null) {
  const key = duplicateKey(candidate);
  return subjects.find((subject) => (
    subjectIdOf(subject) !== subjectIdOf(excludeId)
    && duplicateKey(subject) === key
  )) || null;
}

function minimalSubject(subject) {
  return {
    _id: subjectIdOf(subject),
    name: subject.name,
    gradeLevel: subject.gradeLevel,
    gradeLabel: gradeLabel(subject.gradeLevel),
    stream: normalizeStream(subject.stream),
    streamLabel: streamLabel(subject.stream),
    isEes: !!subject.isEes
  };
}

function serializeSubject(subject, usage = emptyUsage(), extras = {}) {
  const plain = subject?.toObject ? subject.toObject() : { ...subject };
  const u = usage || emptyUsage();
  return {
    _id: subjectIdOf(plain),
    name: plain.name,
    gradeLevel: plain.gradeLevel,
    gradeLabel: gradeLabel(plain.gradeLevel),
    stream: normalizeStream(plain.stream),
    streamLabel: streamLabel(plain.stream),
    isEes: !!plain.isEes,
    usage: u,
    used: u.total > 0,
    createdAt: plain.createdAt || null,
    updatedAt: plain.updatedAt || null,
    ...extras
  };
}

async function loadSubjects(schoolId) {
  return Subject.find({ schoolId }).sort({ gradeLevel: 1, name: 1 }).lean();
}

async function loadUsage(schoolId) {
  const sid = toObjectId(schoolId);
  const jobs = [
    ['teacherAssignments', TeacherAssignment, { assignmentType: 'subject', subjectId: { $ne: null } }],
    ['exams', Exam, { subjectId: { $ne: null } }],
    ['marks', Mark, {}],
    ['timetableEntries', TimetableEntry, { subjectId: { $ne: null } }],
    ['questionBank', QuestionBank, { subjectId: { $ne: null } }],
    ['learningResources', LearningResource, { subjectId: { $ne: null } }],
    ['assignments', Assignment, { subjectId: { $ne: null } }]
  ];

  const results = await Promise.all(jobs.map(([, model, extra]) => model.aggregate([
    { $match: { schoolId: sid, ...extra } },
    { $group: { _id: '$subjectId', count: { $sum: 1 } } }
  ])));

  const bySubject = new Map();
  jobs.forEach(([key], index) => {
    for (const row of results[index] || []) {
      if (!row || !row._id) continue;
      const id = String(row._id);
      const current = bySubject.get(id) || emptyUsage();
      current[key] = row.count || 0;
      bySubject.set(id, current);
    }
  });

  for (const usage of bySubject.values()) {
    usage.total = usage.teacherAssignments + usage.exams + usage.marks
      + usage.timetableEntries + usage.questionBank + usage.learningResources + usage.assignments;
  }
  return bySubject;
}

async function loadStudentSummary(schoolId) {
  const rows = await Student.aggregate([
    { $match: { schoolId: toObjectId(schoolId), status: 'active' } },
    {
      $group: {
        _id: { grade: '$grade', stream: '$stream' },
        count: { $sum: 1 }
      }
    }
  ]);

  const byGrade = new Map();
  const byStream = new Map();
  for (const row of rows) {
    const grade = Number(row._id?.grade);
    if (!Number.isInteger(grade)) continue;
    const stream = normalizeStream(row._id?.stream);
    const count = Number(row.count) || 0;
    byGrade.set(grade, (byGrade.get(grade) || 0) + count);
    if (stream) {
      const key = `${grade}|${streamKey(stream)}`;
      byStream.set(key, {
        grade,
        stream,
        count: (byStream.get(key)?.count || 0) + count
      });
    }
  }
  return { byGrade, byStream };
}

function buildDiagnostics(subjects, usage, students) {
  const issues = [];
  const add = (issue) => {
    const id = issue.id || [
      issue.code,
      issue.gradeLevel ?? '',
      streamKey(issue.stream),
      issue.subjectId || '',
      (issue.relatedSubjectIds || []).join('-')
    ].join(':');
    issues.push({ severity: 'warning', ...issue, id });
  };

  for (const subject of subjects) {
    const id = subjectIdOf(subject);
    const stream = normalizeStream(subject.stream);
    const grade = Number(subject.gradeLevel);

    if (!Number.isInteger(grade) || grade < MIN_GRADE || grade > MAX_GRADE) {
      add({
        code: 'invalid_grade',
        severity: 'error',
        title: `Invalid grade on ${subject.name || 'a subject'}`,
        detail: `The stored grade "${subject.gradeLevel}" is outside the supported range (${MIN_GRADE}-${MAX_GRADE}).`,
        subjectId: id,
        subjectName: subject.name,
        gradeLevel: subject.gradeLevel,
        action: 'Correct the grade level for this subject configuration.'
      });
    }

    if (stream && !VALID_STREAMS.some((value) => value.toLowerCase() === stream.toLowerCase())) {
      add({
        code: 'unrecognised_stream',
        severity: 'warning',
        title: `Unrecognised stream on ${subject.name}`,
        detail: `"${stream}" is not one of the school's configured streams (${VALID_STREAMS.join(', ')}).`,
        subjectId: id,
        subjectName: subject.name,
        gradeLevel: grade,
        stream,
        action: 'Change the stream to a supported value or leave it as General / No stream.'
      });
    }

    if (stream && Number.isInteger(grade) && grade <= 10) {
      add({
        code: 'stream_on_lower_grade',
        severity: 'warning',
        title: `Stream on a lower-grade subject: ${subject.name}`,
        detail: `${gradeLabel(grade)} does not use streams, but this configuration is stored under ${stream}.`,
        subjectId: id,
        subjectName: subject.name,
        gradeLevel: grade,
        stream,
        action: 'Clear the stream for this configuration.'
      });
    }
  }

  const duplicateGroups = new Map();
  for (const subject of subjects) {
    const key = duplicateKey(subject);
    if (!duplicateGroups.has(key)) duplicateGroups.set(key, []);
    duplicateGroups.get(key).push(subject);
  }
  for (const group of duplicateGroups.values()) {
    if (group.length < 2) continue;
    const first = group[0];
    const ids = group.map(subjectIdOf);
    add({
      code: 'duplicate_configuration',
      severity: 'error',
      title: `Duplicate subject configuration: ${first.name}`,
      detail: `${first.name} is configured ${group.length} times for ${gradeLabel(first.gradeLevel)} · ${streamLabel(first.stream)}.`,
      subjectId: ids[0],
      subjectName: first.name,
      gradeLevel: Number(first.gradeLevel),
      stream: normalizeStream(first.stream),
      relatedSubjectIds: ids,
      action: 'Keep one configuration and remove or merge the duplicate records.'
    });
  }

  for (const [grade, count] of students.byGrade.entries()) {
    if (subjects.some((subject) => Number(subject.gradeLevel) === grade)) continue;
    add({
      code: 'grade_without_subjects',
      severity: 'warning',
      title: `${gradeLabel(grade)} has no subjects`,
      detail: `${count} active student${count === 1 ? '' : 's'} are in ${gradeLabel(grade)}, but no subject configuration exists for that grade.`,
      gradeLevel: grade,
      stream: null,
      action: 'Add at least one subject configuration for this grade.'
    });
  }

  for (const row of students.byStream.values()) {
    if (row.grade <= 10) continue;
    const gradeSubjects = subjects.filter((subject) => Number(subject.gradeLevel) === row.grade);
    if (!gradeSubjects.length) continue;
    const applicable = gradeSubjects.some((subject) => (
      !streamKey(subject.stream) || streamKey(subject.stream) === streamKey(row.stream)
    ));
    if (applicable) continue;
    add({
      code: 'stream_without_subjects',
      severity: 'warning',
      title: `${gradeLabel(row.grade)} ${row.stream} has no applicable subjects`,
      detail: `${row.count} active student${row.count === 1 ? '' : 's'} are in ${gradeLabel(row.grade)} ${row.stream}, but no subject configuration matches that stream and no general subjects are available.`,
      gradeLevel: row.grade,
      stream: row.stream,
      action: 'Add a stream-specific subject or a general subject for this grade.'
    });
  }

  for (const subject of subjects) {
    const u = usage.get(subjectIdOf(subject)) || emptyUsage();
    if (u.total > 0 && u.teacherAssignments === 0) {
      add({
        code: 'used_without_teacher',
        severity: 'warning',
        title: `No teacher assigned to ${subject.name}`,
        detail: `This configuration is referenced by ${dependencySummary(u)}, but no teacher assignment points at it.`,
        subjectId: subjectIdOf(subject),
        subjectName: subject.name,
        gradeLevel: Number(subject.gradeLevel),
        stream: normalizeStream(subject.stream),
        action: 'Assign an authorized teacher from the curriculum coverage or school workers screen.'
      });
    }
  }

  const rank = { error: 0, warning: 1, info: 2 };
  return issues.sort((a, b) => (
    (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9)
    || Number(a.gradeLevel ?? 999) - Number(b.gradeLevel ?? 999)
    || String(a.subjectName || a.title).localeCompare(String(b.subjectName || b.title), undefined, { sensitivity: 'base' })
    || String(a.id).localeCompare(String(b.id))
  ));
}

function issueAppliesToSubject(issue, subject) {
  const id = subjectIdOf(subject);
  if (issue.subjectId === id) return true;
  if ((issue.relatedSubjectIds || []).includes(id)) return true;
  if (issue.gradeLevel !== undefined && Number(issue.gradeLevel) === Number(subject.gradeLevel)) {
    if (!issue.stream) return true;
    if (streamKey(issue.stream) === streamKey(subject.stream)) return true;
  }
  return false;
}

function buildSummary(subjects, usage, diagnostics) {
  const names = new Set(subjects.map((subject) => normalizeName(subject.name)).filter(Boolean));
  const grades = new Set(subjects.map((subject) => Number(subject.gradeLevel)).filter(Number.isInteger));
  const streams = new Set(subjects.map((subject) => normalizeStream(subject.stream)).filter(Boolean));
  const eesConfigurations = subjects.filter((subject) => !!subject.isEes).length;
  const usedConfigurations = subjects.filter((subject) => (usage.get(subjectIdOf(subject)) || emptyUsage()).total > 0).length;
  const unassignedTeacherConfigurations = subjects.filter((subject) => {
    const u = usage.get(subjectIdOf(subject)) || emptyUsage();
    return u.total > 0 && u.teacherAssignments === 0;
  }).length;

  return {
    totalConfigurations: subjects.length,
    uniqueSubjects: names.size,
    gradesCovered: grades.size,
    streamsCovered: streams.size,
    eesConfigurations,
    configurationIssues: diagnostics.length,
    usedConfigurations,
    unassignedTeacherConfigurations
  };
}

function buildFacets(subjects) {
  const grades = [...new Set(subjects.map((subject) => Number(subject.gradeLevel)).filter(Number.isInteger))]
    .sort((a, b) => a - b);
  const streams = new Map();
  for (const subject of subjects) {
    const stream = normalizeStream(subject.stream);
    if (!stream) continue;
    const key = streamKey(stream);
    if (!streams.has(key)) streams.set(key, stream);
  }
  const streamOptions = [...streams.values()]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map((stream) => ({ value: stream, label: stream }));
  if (subjects.some((subject) => !normalizeStream(subject.stream))) {
    streamOptions.unshift({ value: 'general', label: GENERAL_STREAM_LABEL });
  }
  return { grades, streams: streamOptions };
}

function parseListQuery(query = {}) {
  const q = String(query.q ?? '').trim();
  if (q.length > MAX_QUERY) {
    throw new SubjectError(400, `Search text must be ${MAX_QUERY} characters or fewer.`, { field: 'q' });
  }

  let grade = null;
  if (query.grade !== undefined && query.grade !== '' && query.grade !== 'all') {
    const parsed = parseGrade(query.grade);
    if (parsed.error) throw new SubjectError(400, parsed.error, { field: 'grade' });
    grade = parsed.value;
  }

  let stream = 'all';
  if (query.stream !== undefined && query.stream !== '' && query.stream !== 'all') {
    const raw = String(query.stream).trim();
    if (!raw) throw new SubjectError(400, 'Stream filter is invalid.', { field: 'stream' });
    if (['general', 'none', 'no-stream', 'no stream'].includes(raw.toLowerCase())) stream = 'general';
    else if (raw.length > 80) throw new SubjectError(400, 'Stream filter is too long.', { field: 'stream' });
    else stream = raw.toLowerCase();
  }

  const ees = query.ees === undefined || query.ees === '' ? 'all' : String(query.ees).toLowerCase();
  if (!['all', 'yes', 'no'].includes(ees)) {
    throw new SubjectError(400, 'Decisive filter must be all, yes or no.', { field: 'ees' });
  }

  const usage = query.usage === undefined || query.usage === '' ? 'all' : String(query.usage).toLowerCase();
  if (!['all', 'used', 'unused'].includes(usage)) {
    throw new SubjectError(400, 'Usage filter must be all, used or unused.', { field: 'usage' });
  }

  const shared = query.shared === undefined || query.shared === '' ? 'all' : String(query.shared).toLowerCase();
  if (!['all', 'yes', 'no'].includes(shared)) {
    throw new SubjectError(400, 'Shared filter must be all, yes or no.', { field: 'shared' });
  }

  const sort = query.sort === undefined || query.sort === '' ? 'grade' : String(query.sort).toLowerCase();
  if (!['name', 'grade', 'stream', 'ees', 'updated'].includes(sort)) {
    throw new SubjectError(400, 'Sort must be name, grade, stream, ees or updated.', { field: 'sort' });
  }

  const dir = query.dir === undefined || query.dir === '' ? 'asc' : String(query.dir).toLowerCase();
  if (!['asc', 'desc'].includes(dir)) {
    throw new SubjectError(400, 'Sort direction must be asc or desc.', { field: 'dir' });
  }

  let page = 1;
  if (query.page !== undefined && query.page !== '') {
    const value = Number(query.page);
    if (!Number.isInteger(value) || value < 1) {
      throw new SubjectError(400, 'Page must be a positive whole number.', { field: 'page' });
    }
    page = value;
  }

  let limit = null;
  if (query.limit !== undefined && query.limit !== '') {
    const value = Number(query.limit);
    if (!Number.isInteger(value) || value < 1 || value > MAX_PAGE_SIZE) {
      throw new SubjectError(400, `Limit must be a whole number between 1 and ${MAX_PAGE_SIZE}.`, { field: 'limit' });
    }
    limit = value;
  }

  // Subject records are intentionally school-wide. Silently accepting an
  // academic-year filter would make the page look year-scoped when it is not.
  if (query.academicYear !== undefined && String(query.academicYear).trim() !== '') {
    throw new SubjectError(400, 'Subjects are school-wide and are not scoped to an academic year.', { field: 'academicYear' });
  }

  return { q, grade, stream, ees, usage, shared, sort, dir, page, limit };
}

function compareSubjects(a, b, sort, dir, _usage) {
  const direction = dir === 'desc' ? -1 : 1;
  let result = 0;
  switch (sort) {
    case 'name':
      result = String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' });
      break;
    case 'stream':
      result = streamLabel(a.stream).localeCompare(streamLabel(b.stream), undefined, { sensitivity: 'base' });
      break;
    case 'ees':
      result = Number(!!a.isEes) - Number(!!b.isEes);
      break;
    case 'updated': {
      const at = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const bt = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      // Legacy rows without a timestamp sort last in both directions; treating
      // them as 1970 would bury genuinely old records behind missing metadata.
      if (!at && !bt) result = 0;
      else if (!at) result = 1;
      else if (!bt) result = -1;
      else result = at - bt;
      break;
    }
    case 'grade':
    default:
      result = Number(a.gradeLevel) - Number(b.gradeLevel);
      break;
  }
  if (result !== 0) return result * direction;
  const nameCompare = String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' });
  if (nameCompare !== 0) return nameCompare;
  const gradeCompare = Number(a.gradeLevel) - Number(b.gradeLevel);
  if (gradeCompare !== 0) return gradeCompare;
  return streamLabel(a.stream).localeCompare(streamLabel(b.stream), undefined, { sensitivity: 'base' });
}

function subjectMatches(subject, filters, sharedNames, usage) {
  if (filters.q) {
    const q = filters.q.toLowerCase();
    const gradeText = `grade ${subject.gradeLevel}`;
    const streamText = streamLabel(subject.stream).toLowerCase();
    const matches = String(subject.name).toLowerCase().includes(q)
      || gradeText.includes(q)
      || streamText.includes(q)
      || String(subject.gradeLevel) === q
      || (q === 'general' && !normalizeStream(subject.stream));
    if (!matches) return false;
  }
  if (filters.grade !== null && Number(subject.gradeLevel) !== filters.grade) return false;
  if (filters.stream !== 'all') {
    if (filters.stream === 'general') {
      if (normalizeStream(subject.stream)) return false;
    } else if (streamKey(subject.stream) !== filters.stream) {
      return false;
    }
  }
  if (filters.ees === 'yes' && !subject.isEes) return false;
  if (filters.ees === 'no' && subject.isEes) return false;
  if (filters.usage !== 'all') {
    const used = (usage.get(subjectIdOf(subject)) || emptyUsage()).total > 0;
    if (filters.usage === 'used' && !used) return false;
    if (filters.usage === 'unused' && used) return false;
  }
  if (filters.shared !== 'all') {
    const isShared = (sharedNames.get(normalizeName(subject.name)) || 0) > 1;
    if (filters.shared === 'yes' && !isShared) return false;
    if (filters.shared === 'no' && isShared) return false;
  }
  return true;
}

async function loadContext(schoolId, subjects, canEdit) {
  const [school, currentYear, latestYear] = await Promise.all([
    School.findById(schoolId).select('name').lean(),
    getCurrentAcademicYear(schoolId),
    AcademicYear.findOne({ schoolId }).sort({ startDate: -1 }).select('name').lean()
  ]);
  const lastUpdated = subjects.reduce((latest, subject) => {
    if (!subject.updatedAt) return latest;
    const time = new Date(subject.updatedAt).getTime();
    return Number.isFinite(time) && time > latest ? time : latest;
  }, 0);
  return {
    schoolName: school?.name || '',
    currentAcademicYear: currentYear?.name || latestYear?.name || '',
    academicYearIsCurrent: !!currentYear,
    subjectYearScoped: false,
    canEdit: !!canEdit,
    lastUpdated: lastUpdated ? new Date(lastUpdated).toISOString() : null
  };
}

async function listSubjects({ schoolId, query = {}, canEdit = false, paginate = true }) {
  const filters = parseListQuery(query);
  const [subjects, usage, students] = await Promise.all([
    loadSubjects(schoolId),
    loadUsage(schoolId),
    loadStudentSummary(schoolId)
  ]);
  const diagnostics = buildDiagnostics(subjects, usage, students);
  const context = await loadContext(schoolId, subjects, canEdit);

  const sharedNames = new Map();
  for (const subject of subjects) {
    const key = normalizeName(subject.name);
    sharedNames.set(key, (sharedNames.get(key) || 0) + 1);
  }

  const filtered = subjects.filter((subject) => subjectMatches(subject, filters, sharedNames, usage));
  filtered.sort((a, b) => compareSubjects(a, b, filters.sort, filters.dir, usage));

  const total = filtered.length;
  let page = 1;
  let limit = null;
  let pages = 1;
  let rows = filtered;

  if (paginate && filters.limit) {
    limit = filters.limit;
    pages = Math.max(1, Math.ceil(total / limit));
    page = Math.min(filters.page, pages);
    const start = (page - 1) * limit;
    rows = filtered.slice(start, start + limit);
  }

  return {
    subjects: rows.map((subject) => serializeSubject(subject, usage.get(subjectIdOf(subject)) || emptyUsage(), {
      shared: (sharedNames.get(normalizeName(subject.name)) || 0) > 1,
      configurationCount: sharedNames.get(normalizeName(subject.name)) || 1
    })),
    summary: buildSummary(subjects, usage, diagnostics),
    facets: buildFacets(subjects),
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    diagnosticsTruncated: diagnostics.length > MAX_DIAGNOSTICS,
    context,
    filters,
    pagination: {
      page,
      limit: limit || total,
      total,
      pages: limit ? pages : 1
    }
  };
}

async function getSubjectDetails({ schoolId, subjectId, canEdit = false }) {
  if (!mongoose.isValidObjectId(subjectId)) throw new SubjectError(404, 'Subject not found.');
  const [subjects, usage, students] = await Promise.all([
    loadSubjects(schoolId),
    loadUsage(schoolId),
    loadStudentSummary(schoolId)
  ]);
  const subject = subjects.find((row) => subjectIdOf(row) === String(subjectId));
  if (!subject) throw new SubjectError(404, 'Subject not found.');

  const diagnostics = buildDiagnostics(subjects, usage, students)
    .filter((issue) => issueAppliesToSubject(issue, subject));
  const context = await loadContext(schoolId, subjects, canEdit);
  const siblings = subjects
    .filter((row) => subjectIdOf(row) !== subjectIdOf(subject) && normalizeName(row.name) === normalizeName(subject.name))
    .sort((a, b) => compareSubjects(a, b, 'grade', 'asc', usage));

  const sameName = subjects.filter((row) => normalizeName(row.name) === normalizeName(subject.name)).length;
  const serialized = serializeSubject(subject, usage.get(subjectIdOf(subject)) || emptyUsage(), {
    shared: sameName > 1,
    configurationCount: sameName
  });

  return {
    subject: serialized,
    siblings: siblings.map((row) => serializeSubject(row, usage.get(subjectIdOf(row)) || emptyUsage())),
    dependencies: serialized.usage,
    diagnostics,
    context
  };
}

async function getSubjectMatrix({ schoolId, canEdit = false }) {
  const [subjects, students] = await Promise.all([
    loadSubjects(schoolId),
    loadStudentSummary(schoolId)
  ]);
  const fullContext = await loadContext(schoolId, subjects, canEdit);

  const grades = new Set();
  for (const subject of subjects) {
    if (Number.isInteger(Number(subject.gradeLevel))) grades.add(Number(subject.gradeLevel));
  }
  for (const grade of students.byGrade.keys()) grades.add(Number(grade));

  const gradeRows = [...grades].sort((a, b) => a - b).map((grade) => {
    const gradeSubjects = subjects
      .filter((subject) => Number(subject.gradeLevel) === grade)
      .sort((a, b) => compareSubjects(a, b, 'name', 'asc', new Map()));
    const generalSubjects = gradeSubjects.filter((subject) => !normalizeStream(subject.stream));
    const streamNames = new Map();
    for (const subject of gradeSubjects) {
      const stream = normalizeStream(subject.stream);
      if (stream) streamNames.set(streamKey(stream), stream);
    }
    for (const row of students.byStream.values()) {
      if (row.grade === grade && grade > 10) streamNames.set(streamKey(row.stream), row.stream);
    }

    // Streams only apply above Grade 10. A legacy stream value on a lower-grade
    // subject is reported by curriculum health; it must not also duplicate the
    // subject into a stream card in the matrix.
    const streams = (grade <= 10 ? [] : [...streamNames.values()])
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
      .map((stream) => {
        const specific = gradeSubjects.filter((subject) => streamKey(subject.stream) === streamKey(stream));
        return {
          stream,
          streamLabel: stream,
          activeStudents: students.byStream.get(`${grade}|${streamKey(stream)}`)?.count || 0,
          subjects: specific.map(minimalSubject),
          eesSubjects: specific.filter((subject) => !!subject.isEes).map(minimalSubject)
        };
      });

    return {
      gradeLevel: grade,
      gradeLabel: gradeLabel(grade),
      activeStudents: students.byGrade.get(grade) || 0,
      generalLabel: GENERAL_STREAM_LABEL,
      generalSubjects: grade <= 10 ? gradeSubjects.map(minimalSubject) : generalSubjects.map(minimalSubject),
      generalEesSubjects: (grade <= 10 ? gradeSubjects : generalSubjects)
        .filter((subject) => !!subject.isEes)
        .map(minimalSubject),
      streams
    };
  });

  return {
    grades: gradeRows,
    context: fullContext,
    summary: {
      grades: gradeRows.length,
      streams: new Set(gradeRows.flatMap((row) => row.streams.map((stream) => stream.stream))).size,
      configurations: subjects.length
    }
  };
}

async function createSubject({ schoolId, body, actor }) {
  const value = validateCreate(body);
  const subjects = await loadSubjects(schoolId);
  const duplicate = findDuplicate(subjects, value);
  if (duplicate) {
    throw new SubjectError(
      409,
      `A ${value.name} configuration already exists for ${gradeLabel(value.gradeLevel)} · ${streamLabel(value.stream)}.`,
      { field: 'name', duplicate: minimalSubject(duplicate) }
    );
  }

  const subject = await Subject.create({ schoolId, ...value });
  await logAudit({
    schoolId,
    actorType: 'admin',
    actorId: actor?.adminId || '',
    action: 'subject_create',
    targetType: 'subject',
    targetId: subjectIdOf(subject),
    details: {
      name: subject.name,
      gradeLevel: subject.gradeLevel,
      stream: normalizeStream(subject.stream),
      isEes: !!subject.isEes
    }
  });
  return { subject: serializeSubject(subject, emptyUsage()) };
}

async function updateSubject({ schoolId, subjectId, body, actor }) {
  if (!mongoose.isValidObjectId(subjectId)) throw new SubjectError(404, 'Subject not found.');
  const current = await Subject.findOne({ _id: subjectId, schoolId });
  if (!current) throw new SubjectError(404, 'Subject not found.');

  const value = mergeUpdate(current, body);
  const [subjects, usage] = await Promise.all([loadSubjects(schoolId), loadUsage(schoolId)]);
  // A pre-existing duplicate is reported by curriculum health. Do not let it
  // block an EES-only change, because that would make the duplicate impossible
  // to correct from the screen that reports it. Creating or moving a
  // configuration to the same identity is still rejected.
  const identityChanged = value.nameChanged || value.placementChanged;
  const duplicate = identityChanged ? findDuplicate(subjects, value, current._id) : null;
  if (duplicate) {
    throw new SubjectError(
      409,
      `A ${value.name} configuration already exists for ${gradeLabel(value.gradeLevel)} · ${streamLabel(value.stream)}.`,
      { field: 'name', duplicate: minimalSubject(duplicate) }
    );
  }

  const currentUsage = usage.get(subjectIdOf(current)) || emptyUsage();
  if (value.placementChanged && currentUsage.total > 0) {
    throw new SubjectError(
      409,
      'This subject configuration is already used by curriculum records. Create a new configuration for the new grade or stream instead of changing this one.',
      { field: 'gradeLevel', usage: currentUsage, dependencies: currentUsage }
    );
  }

  const before = {
    name: current.name,
    gradeLevel: current.gradeLevel,
    stream: normalizeStream(current.stream),
    isEes: !!current.isEes
  };
  const update = {
    name: value.name,
    gradeLevel: value.gradeLevel,
    stream: value.stream,
    isEes: value.isEes
  };
  const subject = await Subject.findOneAndUpdate(
    { _id: current._id, schoolId },
    { $set: update },
    { returnDocument: 'after', runValidators: true }
  );
  if (!subject) throw new SubjectError(404, 'Subject not found.');

  // Timetable rows and assignments carry a denormalised subjectName for display.
  // Their subjectId link is the source of truth, but keeping the label current
  // avoids a renamed subject looking stale in the day-to-day screens. Historical
  // report cards, library resources and exam schedules intentionally keep the
  // label they were created with.
  if (value.nameChanged) {
    await Promise.all([
      TimetableEntry.updateMany({ schoolId, subjectId: current._id }, { $set: { subjectName: subject.name } }),
      Assignment.updateMany({ schoolId, subjectId: current._id }, { $set: { subjectName: subject.name } })
    ]);
  }

  await logAudit({
    schoolId,
    actorType: 'admin',
    actorId: actor?.adminId || '',
    action: 'subject_update',
    targetType: 'subject',
    targetId: subjectIdOf(subject),
    details: {
      before,
      after: {
        name: subject.name,
        gradeLevel: subject.gradeLevel,
        stream: normalizeStream(subject.stream),
        isEes: !!subject.isEes
      },
      usage: currentUsage
    }
  });

  return { subject: serializeSubject(subject, currentUsage) };
}

async function deleteSubject({ schoolId, subjectId, actor }) {
  if (!mongoose.isValidObjectId(subjectId)) throw new SubjectError(404, 'Subject not found.');
  const subject = await Subject.findOne({ _id: subjectId, schoolId });
  if (!subject) throw new SubjectError(404, 'Subject not found.');

  const usage = await loadUsage(schoolId);
  const currentUsage = usage.get(subjectIdOf(subject)) || emptyUsage();
  if (currentUsage.total > 0) {
    throw new SubjectError(
      409,
      `This subject is in use (${dependencySummary(currentUsage)}). Remove or reassign those links before deleting it.`,
      { usage: currentUsage, dependencies: currentUsage }
    );
  }

  await subject.deleteOne();
  await logAudit({
    schoolId,
    actorType: 'admin',
    actorId: actor?.adminId || '',
    action: 'subject_delete',
    targetType: 'subject',
    targetId: subjectIdOf(subject),
    details: {
      name: subject.name,
      gradeLevel: subject.gradeLevel,
      stream: normalizeStream(subject.stream),
      isEes: !!subject.isEes
    }
  });
  return { ok: true };
}

async function bulkSetEes({ schoolId, ids, isEes, actor }) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new SubjectError(400, 'Select at least one subject configuration.', { field: 'ids' });
  }
  if (ids.length > MAX_BULK) {
    throw new SubjectError(400, `At most ${MAX_BULK} subject configurations can be changed at once.`, { field: 'ids' });
  }
  const uniqueIds = [...new Set(ids.map((id) => String(id || '').trim()).filter(Boolean))];
  if (!uniqueIds.length || uniqueIds.some((id) => !mongoose.isValidObjectId(id))) {
    throw new SubjectError(400, 'One or more selected subject identifiers are invalid.', { field: 'ids' });
  }
  if (isEes === undefined) {
    throw new SubjectError(400, 'Choose whether the selected subjects should be decisive.', { field: 'isEes' });
  }
  if (!isBooleanValue(isEes)) {
    throw new SubjectError(400, 'Decisive must be true or false.', { field: 'isEes' });
  }
  const target = parseBoolean(isEes, false);

  const subjects = await Subject.find({ _id: { $in: uniqueIds }, schoolId }).lean();
  if (subjects.length !== uniqueIds.length) {
    throw new SubjectError(404, 'One or more selected subject configurations no longer exist in this school.');
  }

  const changes = subjects.filter((subject) => !!subject.isEes !== target);
  if (changes.length) {
    await Subject.updateMany(
      { _id: { $in: changes.map((subject) => subject._id) }, schoolId },
      { $set: { isEes: target } }
    );
    await logAudit({
      schoolId,
      actorType: 'admin',
      actorId: actor?.adminId || '',
      action: 'subject_bulk_ees',
      targetType: 'subject',
      targetId: changes.map((subject) => subjectIdOf(subject)).join(','),
      details: {
        isEes: target,
        subjectIds: changes.map((subject) => subjectIdOf(subject)),
        names: changes.map((subject) => subject.name)
      }
    });
  }

  return {
    updated: changes.length,
    unchanged: subjects.length - changes.length,
    isEes: target
  };
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  // Neutralise spreadsheet formulas in free-text cells. Subject names are the
  // only user-authored CSV value, but guarding here keeps a future column from
  // silently reintroducing the same risk.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function subjectsCsv({ schoolId, query = {} }) {
  const result = await listSubjects({ schoolId, query, canEdit: false, paginate: false });
  const header = [
    'Subject', 'Grade', 'Stream', 'Decisive', 'Usage',
    'Teacher assignments', 'Exams', 'Marks', 'Timetable entries',
    'Question bank items', 'Learning resources', 'Assignments', 'Updated'
  ];
  const rows = result.subjects.map((subject) => [
    subject.name,
    subject.gradeLevel,
    subject.streamLabel,
    subject.isEes ? 'Yes' : 'No',
    subject.used ? 'In use' : 'Not used',
    subject.usage.teacherAssignments,
    subject.usage.exams,
    subject.usage.marks,
    subject.usage.timetableEntries,
    subject.usage.questionBank,
    subject.usage.learningResources,
    subject.usage.assignments,
    subject.updatedAt || ''
  ]);
  return '\uFEFF' + [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}

module.exports = {
  SubjectError,
  VALID_STREAMS,
  GENERAL_STREAM_LABEL,
  listSubjects,
  getSubjectDetails,
  getSubjectMatrix,
  createSubject,
  updateSubject,
  deleteSubject,
  bulkSetEes,
  subjectsCsv,
  dependencySummary
};
