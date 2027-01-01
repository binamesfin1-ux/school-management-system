// Derivations for the exam-day timetable. The scheduling model stores `date` as
// a calendar date (the coordinator's <input type="date"> is parsed to UTC
// midnight) and `startTime`/`endTime` as 'HH:MM' text that is deliberately
// timezone-independent. So the calendar date is read from the UTC parts and the
// clock from the text, then both are recombined into a local Date for interval
// maths. That keeps "26 October 08:30" the same on every machine instead of
// sliding a day for anyone west of UTC.

const pad = (n) => String(n).padStart(2, '0');

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = MONTHS.map(m => m.slice(0, 3));

export function scheduleDayParts(row) {
  if (!row?.date) return null;
  const d = new Date(row.date);
  if (Number.isNaN(d.getTime())) return null;
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

export function dayKeyFromParts(parts) {
  return parts ? `${parts.y}-${pad(parts.m)}-${pad(parts.d)}` : '';
}

export function scheduleDayKey(row) {
  return dayKeyFromParts(scheduleDayParts(row));
}

export function dayKeyFromDate(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseClock(str) {
  if (typeof str !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(str.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return { h, m };
}

// A local Date at the stored wall-clock time on the stored calendar date.
export function scheduleStart(row) {
  const parts = scheduleDayParts(row);
  const clock = parseClock(row?.startTime);
  if (!parts || !clock) return null;
  return new Date(parts.y, parts.m - 1, parts.d, clock.h, clock.m, 0, 0);
}

export function scheduleEnd(row) {
  const parts = scheduleDayParts(row);
  const clock = parseClock(row?.endTime);
  if (!parts || !clock) return null;
  return new Date(parts.y, parts.m - 1, parts.d, clock.h, clock.m, 0, 0);
}

// Slot length in minutes. An end earlier than the start is read as crossing
// midnight (e.g. 23:30–00:30), matching the stored wall-clock text.
export function scheduleDurationMinutes(row) {
  const start = scheduleStart(row);
  const end = scheduleEnd(row);
  if (!start || !end) return null;
  let mins = Math.round((end.getTime() - start.getTime()) / 60000);
  if (mins < 0) mins += 24 * 60;
  return mins > 0 ? mins : null;
}

export function formatDuration(minutes) {
  if (!minutes) return null;
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
}

export function formatClock(str) {
  const clock = parseClock(str);
  if (!clock) return null;
  return `${pad(clock.h)}:${pad(clock.m)}`;
}

export function timeRangeLabel(row) {
  const start = formatClock(row?.startTime);
  const end = formatClock(row?.endTime);
  if (!start) return 'Time not set';
  return end ? `${start} – ${end}` : start;
}

function partsToNoonDate(parts) {
  return parts ? new Date(parts.y, parts.m - 1, parts.d, 12, 0, 0, 0) : null;
}

export function formatScheduleDate(row) {
  const d = partsToNoonDate(scheduleDayParts(row));
  if (!d) return 'Date not set';
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

export function scheduleDateLabels(row) {
  const parts = scheduleDayParts(row);
  if (!parts) {
    return { day: '—', monthShort: '', weekday: '', monthDayYear: '', full: 'Date not set' };
  }
  const d = new Date(parts.y, parts.m - 1, parts.d, 12, 0, 0, 0);
  return {
    day: String(parts.d),
    monthShort: MONTHS_SHORT[parts.m - 1],
    weekday: WEEKDAYS[d.getDay()],
    monthDayYear: `${MONTHS_SHORT[parts.m - 1]} ${parts.d}, ${parts.y}`,
    full: `${WEEKDAYS[d.getDay()]}, ${MONTHS[parts.m - 1]} ${parts.d}, ${parts.y}`
  };
}

// Scheduling state, which is all the timetable itself can know. Whether a paper
// is startable is a separate, backend-controlled fact handled by the exam list.
export function scheduleState(row, now = Date.now()) {
  const start = scheduleStart(row);
  const end = scheduleEnd(row);
  if (start && end && now >= start.getTime() && now < end.getTime()) return 'live';
  const key = scheduleDayKey(row);
  const today = dayKeyFromDate(new Date(now));
  if (key === today) return 'today';
  if ((start || end) && (start || end).getTime() > now) return 'upcoming';
  if (!start && !end) return key > today ? 'upcoming' : key === today ? 'today' : 'past';
  return 'past';
}

// End of the row's interval, falling back to the end of its calendar day, so a
// paper with no clock is still classed correctly.
function rowEndInstant(row) {
  const end = scheduleEnd(row);
  if (end) return end.getTime();
  const parts = scheduleDayParts(row);
  if (!parts) return null;
  return new Date(parts.y, parts.m - 1, parts.d, 23, 59, 59, 999).getTime();
}

export function isUpcoming(row, now = Date.now()) {
  const end = rowEndInstant(row);
  if (end == null) return false;
  return end >= now;
}

export function scheduleStatus(row, now = Date.now()) {
  switch (scheduleState(row, now)) {
    case 'live': return { key: 'live', label: 'In progress', tone: 'exam-tone-amber' };
    case 'today': return { key: 'today', label: 'Today', tone: 'exam-tone-green' };
    case 'upcoming': return { key: 'upcoming', label: 'Upcoming', tone: 'exam-tone-blue' };
    default: return { key: 'past', label: 'Completed', tone: 'exam-tone-gray' };
  }
}

// A short countdown to a row's start, from the real configured time only. Null
// when the schedule is missing or already passed.
export function startCountdown(row, now = Date.now()) {
  const start = scheduleStart(row);
  if (!start) return null;
  const ms = start.getTime() - now;
  if (ms <= 0) return null;
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return `Starts in ${days} day${days === 1 ? '' : 's'}`;
  if (hours > 0) return `Starts in ${hours}h ${minutes}m`;
  if (minutes > 0) return `Starts in ${minutes} min`;
  return 'Starting now';
}

// Overlapping intervals among the student's own papers. Only rows with a start
// and an end can overlap; a paper with no time is never invented into a clash.
export function detectConflicts(rows) {
  const timed = rows
    .map((row) => ({ row, start: scheduleStart(row), end: scheduleEnd(row) }))
    .filter(({ start, end }) => start && end && end.getTime() > start.getTime());

  const conflicts = new Map();
  for (let i = 0; i < timed.length; i += 1) {
    for (let j = i + 1; j < timed.length; j += 1) {
      const a = timed[i];
      const b = timed[j];
      const overlaps = a.start.getTime() < b.end.getTime() && b.start.getTime() < a.end.getTime();
      if (!overlaps) continue;
      if (!conflicts.has(String(a.row._id))) conflicts.set(String(a.row._id), []);
      if (!conflicts.has(String(b.row._id))) conflicts.set(String(b.row._id), []);
      conflicts.get(String(a.row._id)).push(b.row.title);
      conflicts.get(String(b.row._id)).push(a.row.title);
    }
  }
  return conflicts;
}

const STATUS_ORDER = { live: 0, today: 1, upcoming: 2, past: 3 };

// Default order: the nearest upcoming paper first, most recent past last. Past
// papers never jump ahead of what is still to come.
export function sortRows(rows, sortKey = 'date', now = Date.now()) {
  const list = [...rows];
  const startOf = (row) => {
    const s = scheduleStart(row);
    if (s) return s.getTime();
    const parts = scheduleDayParts(row);
    return parts ? new Date(parts.y, parts.m - 1, parts.d).getTime() : Infinity;
  };
  const clockOf = (row) => {
    const c = parseClock(row.startTime);
    return c ? c.h * 60 + c.m : Infinity;
  };

  if (sortKey === 'startTime') {
    list.sort((a, b) => (clockOf(a) - clockOf(b)) || (startOf(a) - startOf(b)));
    return list;
  }
  if (sortKey === 'subject') {
    list.sort((a, b) => String(a.subject || 'General').localeCompare(String(b.subject || 'General'), undefined, { sensitivity: 'base' }));
    return list;
  }
  if (sortKey === 'status') {
    list.sort((a, b) => (STATUS_ORDER[scheduleState(a, now)] - STATUS_ORDER[scheduleState(b, now)]) || (startOf(a) - startOf(b)));
    return list;
  }

  // 'date' (default): upcoming ascending, then past descending.
  list.sort((a, b) => {
    const aPast = !isUpcoming(a, now);
    const bPast = !isUpcoming(b, now);
    if (aPast !== bPast) return aPast ? 1 : -1;
    return aPast ? startOf(b) - startOf(a) : startOf(a) - startOf(b);
  });
  return list;
}

// Group the upcoming papers by how soon they are, skipping empty groups.
export function groupUpcoming(rows, now = Date.now()) {
  const today = dayKeyFromDate(new Date(now));
  const tomorrowDate = new Date(now);
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrow = dayKeyFromDate(tomorrowDate);

  const dayOfWeek = new Date(now).getDay();
  const daysToEndOfWeek = dayOfWeek === 0 ? 0 : 7 - dayOfWeek;
  const endWeek = new Date(now);
  endWeek.setDate(endWeek.getDate() + daysToEndOfWeek);
  const endWeekKey = dayKeyFromDate(endWeek);
  const endNextWeek = new Date(endWeek);
  endNextWeek.setDate(endNextWeek.getDate() + 7);
  const endNextWeekKey = dayKeyFromDate(endNextWeek);

  const buckets = [
    { key: 'today', label: 'Today', rows: [] },
    { key: 'tomorrow', label: 'Tomorrow', rows: [] },
    { key: 'week', label: 'This week', rows: [] },
    { key: 'next', label: 'Next week', rows: [] },
    { key: 'later', label: 'Later', rows: [] }
  ];
  const byKey = new Map(buckets.map(b => [b.key, b]));

  for (const row of sortRows(rows, 'date', now)) {
    if (!isUpcoming(row, now)) continue;
    const key = scheduleDayKey(row);
    if (key === today) byKey.get('today').rows.push(row);
    else if (key === tomorrow) byKey.get('tomorrow').rows.push(row);
    else if (key <= endWeekKey) byKey.get('week').rows.push(row);
    else if (key <= endNextWeekKey) byKey.get('next').rows.push(row);
    else byKey.get('later').rows.push(row);
  }
  return buckets.filter(b => b.rows.length > 0);
}

// A 6x7 grid for a month, weeks starting Monday, with leading/trailing days
// greyed out by the calendar component.
export function monthGrid(year, month) {
  const first = new Date(year, month, 1);
  const startOffset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - startOffset);
  const weeks = [];
  for (let w = 0; w < 6; w += 1) {
    const week = [];
    for (let d = 0; d < 7; d += 1) {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + d);
      week.push({ date, key: dayKeyFromDate(date), inMonth: date.getMonth() === month });
    }
    weeks.push(week);
  }
  return weeks;
}

function clockMinutes(row) {
  const c = parseClock(row?.startTime);
  return c ? c.h * 60 + c.m : Number.MAX_SAFE_INTEGER;
}

export function groupByDayKey(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = scheduleDayKey(row);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  for (const list of map.values()) list.sort((a, b) => clockMinutes(a) - clockMinutes(b));
  return map;
}

export const SUBJECT_FALLBACK = 'General';

export function subjectOf(row) {
  return row?.subject || SUBJECT_FALLBACK;
}
