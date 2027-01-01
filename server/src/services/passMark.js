const { PassRule } = require('../models');

// One authoritative fallback for schools that have not saved a pass rule for a
// grade yet. Before this module existed the number was copied into five files
// and two of them disagreed for Grades 11 and 12 (80 vs 75), so the same student
// could be "failing" on one screen and "passing" on another. The seed data and
// the report-card engine both use 75 for the exit grades; that is the rule this
// module now applies everywhere.
function defaultPassMark(grade) {
  const g = Number(grade);
  if (!Number.isFinite(g)) return 50;
  if (g >= 1 && g <= 8) return 50;
  if (g >= 9 && g <= 10) return 80;
  return 75;
}

// The twelve defaults the Settings page offers before a school saves its own
// rules. Kept as an object so the API can return it to the client and the client
// never has to hardcode a second copy.
const DEFAULT_PASS_RULES = Object.freeze(
  Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => {
      const grade = index + 1;
      return [grade, defaultPassMark(grade)];
    })
  )
);

async function passMarkFor(schoolId, grade) {
  const rule = await PassRule.findOne({ schoolId, grade }).select('passMark').lean();
  return rule && rule.passMark != null ? rule.passMark : defaultPassMark(grade);
}

// Batch form for report cards and transcripts. A student's archive can span
// several grades, and the threshold belongs to the grade, not to the student.
async function passMarkMap(schoolId, grades) {
  const wanted = [...new Set((grades || []).map(Number).filter((g) => Number.isInteger(g)))];
  if (!wanted.length) return new Map();
  const rules = await PassRule.find({ schoolId, grade: { $in: wanted } })
    .select('grade passMark')
    .lean();
  const byGrade = new Map(rules.map((rule) => [rule.grade, rule.passMark]));
  return new Map(wanted.map((grade) => [
    grade,
    byGrade.has(grade) ? byGrade.get(grade) : defaultPassMark(grade)
  ]));
}

module.exports = {
  DEFAULT_PASS_RULES,
  defaultPassMark,
  passMarkFor,
  passMarkMap
};
