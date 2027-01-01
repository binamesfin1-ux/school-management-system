// Coerce values coming from AI responses or saved browser history into plain
// text before they reach a React child. A structured field such as
// { count, male, female } used to be rendered directly and crashed the page with
// "Objects are not valid as a React child". Formatting it here keeps the real
// data visible without ever handing an object to React.
function formatObject(value) {
  if (!value || typeof value !== 'object') return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map(toDisplayText).filter(Boolean).join(', ');
  }

  const { count, male, female } = value;
  const scalarCount = count !== null && count !== undefined && typeof count !== 'object';
  if (scalarCount) {
    const parts = [];
    if (male !== null && male !== undefined && typeof male !== 'object') parts.push(`male ${male}`);
    if (female !== null && female !== undefined && typeof female !== 'object') parts.push(`female ${female}`);
    return parts.length ? `${count} (${parts.join(', ')})` : toDisplayText(count);
  }

  return Object.entries(value)
    .filter(([, val]) => val !== undefined)
    .map(([key, val]) => {
      const text = toDisplayText(val);
      return text ? `${key}: ${text}` : '';
    })
    .filter(Boolean)
    .join(', ');
}

export function toDisplayText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'object') return formatObject(value);
  return '';
}

export default toDisplayText;
