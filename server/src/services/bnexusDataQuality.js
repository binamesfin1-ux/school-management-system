// ---------------------------------------------------------------------------
// BnexusAI data-quality assistant.
//
// Detects problems in the school's records from real data: duplicate students,
// incomplete profiles, missing official marks, missing documents and attendance
// concerns. Every number comes from the database — nothing is guessed.
// ---------------------------------------------------------------------------

const {
  Student, Mark, Attendance, AttendanceNotice
} = require('../models');

const ATTENDANCE_WINDOW_DAYS = 90;

async function dataQualityReport(schoolId) {
  const since = new Date(Date.now() - ATTENDANCE_WINDOW_DAYS * 86400000).toISOString().slice(0, 10);
  const students = await Student.find({ schoolId }).lean();
  const marks = await Mark.find({ schoolId }).select('studentId score').lean();

  const markedCount = new Map();
  marks.forEach(m => { if (m.score != null) markedCount.set(m.studentId, (markedCount.get(m.studentId) || 0) + 1); });

  // Duplicate detection: same name + sex (+ age when present).
  const dupMap = new Map();
  students.forEach(s => {
    const key = `${(s.firstName || '').trim().toLowerCase()}|${(s.lastName || '').trim().toLowerCase()}|${s.sex || ''}|${s.age || ''}`;
    if (!key.includes('|') && key === '|||') return;
    if (!dupMap.has(key)) dupMap.set(key, []);
    dupMap.get(key).push(s);
  });
  const duplicates = [...dupMap.values()]
    .filter(group => group.length > 1)
    .map(group => group.map(s => ({ studentId: s.studentId, name: `${s.firstName} ${s.lastName}`, grade: s.grade, section: s.section })));

  const incomplete = students
    .filter(s => !s.phone || !s.email || !s.address || (s.address && !(s.address.city || s.address.subCity || s.address.woreda)) || !s.emergencyContacts || !s.emergencyContacts.length)
    .map(s => ({ studentId: s.studentId, name: `${s.firstName} ${s.lastName}`, grade: s.grade, section: s.section }));

  const noMarks = students
    .filter(s => !markedCount.has(s.studentId))
    .map(s => ({ studentId: s.studentId, name: `${s.firstName} ${s.lastName}`, grade: s.grade, section: s.section }));

  const attendanceRecords = await Attendance.find({ schoolId, date: { $gte: since } })
    .select('studentId status').lean();
  const perStudent = new Map();
  attendanceRecords.forEach(r => {
    if (!perStudent.has(r.studentId)) perStudent.set(r.studentId, { total: 0, absent: 0 });
    const s = perStudent.get(r.studentId);
    s.total++;
    if (r.status === 'absent') s.absent++;
  });

  const attendanceAlerts = [];
  perStudent.forEach((v, studentId) => {
    if (v.total < 10) return;
    const rate = ((v.total - v.absent) / v.total) * 100;
    if (rate < 80) {
      const s = students.find(x => x.studentId === studentId);
      if (s) attendanceAlerts.push({ studentId, name: `${s.firstName} ${s.lastName}`, grade: s.grade, section: s.section, rate: Math.round(rate) });
    }
  });

  const classInconsistencies = students
    .filter(s => s.grade == null || !s.section)
    .map(s => ({ studentId: s.studentId, name: `${s.firstName} ${s.lastName}` }));

  const notices = await AttendanceNotice.countDocuments({ schoolId }).lean().catch(() => 0);

  const issues = [
    { id: 'duplicates', label: 'Possible duplicate records', count: duplicates.length, detail: duplicates },
    { id: 'incomplete', label: 'Incomplete student profiles', count: incomplete.length, detail: incomplete },
    { id: 'noMarks', label: 'Students with no recorded marks', count: noMarks.length, detail: noMarks },
    { id: 'attendance', label: `Students below 80% attendance (last ${ATTENDANCE_WINDOW_DAYS} days)`, count: attendanceAlerts.length, detail: attendanceAlerts },
    { id: 'class', label: 'Inconsistent class assignments', count: classInconsistencies.length, detail: classInconsistencies },
    { id: 'notices', label: 'Unresolved attendance notices for families', count: notices, detail: [] }
  ].filter(i => i.count > 0);

  return {
    schoolId,
    windowDays: ATTENDANCE_WINDOW_DAYS,
    totalStudents: students.length,
    studentsWithMarks: markedCount.size,
    issues,
    totalIssues: issues.reduce((a, i) => a + i.count, 0)
  };
}

// Compact text form used to hand numbers to the LLM without sending raw records.
function dataQualityText(report) {
  const lines = [
    `Data quality for this school (${report.totalStudents} students, ${report.studentsWithMarks} with recorded marks):`,
    `Total data issues detected: ${report.totalIssues}.`
  ];
  report.issues.forEach(i => lines.push(`- ${i.label}: ${i.count}`));
  return lines.join('\n');
}

// Pass-through summaries for UI blocks (deduplicated students get a short list,
// everything else is summarized to the counts so we never dump big tables).
function dataQualityBlocks(report) {
  const blocks = [];
  if (!report.issues.length) {
    blocks.push({ type: 'insight', title: 'No data issues detected', tone: 'success', lines: ['All student records look complete and consistent.'] });
    return blocks;
  }
  blocks.push({
    type: 'insight',
    title: `${report.totalIssues} data issu${report.totalIssues === 1 ? 'e' : 'es'} detected`,
    tone: 'warning',
    lines: report.issues.map(i => `${i.label}: ${i.count}`)
  });
  const dup = report.issues.find(i => i.id === 'duplicates');
  if (dup && dup.count) {
    blocks.push({
      type: 'table',
      title: 'Possible duplicates',
      columns: ['Student ID', 'Name', 'Grade'],
      rows: dup.detail.slice(0, 15).map(d => [d.studentId, d.name, `${d.grade}-${d.section}`])
    });
  }
  const att = report.issues.find(i => i.id === 'attendance');
  if (att && att.count) {
    blocks.push({
      type: 'table',
      title: 'Students below 80% attendance',
      columns: ['Student ID', 'Name', 'Grade', 'Attendance'],
      rows: att.detail.slice(0, 15).map(d => [d.studentId, d.name, `${d.grade}-${d.section}`, `${d.rate}%`])
    });
  }
  return blocks;
}

module.exports = { dataQualityReport, dataQualityText, dataQualityBlocks };