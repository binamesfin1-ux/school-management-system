// Counts how many required fields are filled so the enrollment heroes can show a
// completion meter. A plain function (not a hook) so a page may call it after an
// early return; lives outside enroll.jsx to keep that module components-only.
export function progressOf(required) {
  const keys = Object.keys(required);
  const done = keys.filter((k) => required[k]).length;
  const pct = keys.length ? Math.round((done / keys.length) * 100) : 0;
  return { done, total: keys.length, pct };
}
