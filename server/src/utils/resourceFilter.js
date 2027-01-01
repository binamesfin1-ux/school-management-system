// One query builder shared by the student library (learning.js) and the staff
// library (admin.js), so "Grade 7 physics" means exactly the same thing on both
// screens. Kept deliberately tiny and dependency-free.
//
// query: { subjectId, gradeLevel, category, q }
//   q is a keyword matched (case-insensitive) against title/description/source/
//   subject name. The user's text is regex-escaped so a stray "(" cannot make
//   the request throw or turn into a wildcard.
function resourceQuery(schoolId, query = {}, status) {
  const filter = { schoolId };
  if (status) filter.status = status;
  if (query.subjectId) filter.subjectId = query.subjectId;
  if (query.gradeLevel) filter.gradeLevel = Number(query.gradeLevel);
  if (query.category && query.category !== 'all') filter.category = query.category;
  const q = String(query.q || '').trim();
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ title: rx }, { description: rx }, { source: rx }, { subjectName: rx }];
  }
  return filter;
}

module.exports = { resourceQuery };
