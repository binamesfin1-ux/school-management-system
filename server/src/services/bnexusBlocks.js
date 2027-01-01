// ---------------------------------------------------------------------------
// BnexusAI block sanitizer.
//
// Tool results occasionally carry structured analytics fields (for example a
// performance breakdown `{ count, male, female }`). The React client can only
// render strings, numbers and booleans as children, so every block field the
// UI prints is coerced here before it leaves the server. Object values are
// formatted into readable text instead of `[object Object]`, and unknown block
// shapes are dropped rather than forwarded blindly.
// ---------------------------------------------------------------------------

function formatObject(value, seen, depth) {
  if (!value || typeof value !== 'object') return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (seen.has(value) || depth > 4) return '';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => displayValue(item, seen, depth + 1)).filter(Boolean).join(', ');
    }

    const { count, male, female } = value;
    if (count !== null && count !== undefined && typeof count !== 'object') {
      const parts = [];
      if (male !== null && male !== undefined && typeof male !== 'object') parts.push(`male ${male}`);
      if (female !== null && female !== undefined && typeof female !== 'object') parts.push(`female ${female}`);
      return parts.length ? `${count} (${parts.join(', ')})` : displayValue(count, seen, depth + 1);
    }

    return Object.entries(value)
      .filter(([, val]) => val !== undefined)
      .map(([key, val]) => {
        const content = displayValue(val, seen, depth + 1);
        return content ? `${key}: ${content}` : '';
      })
      .filter(Boolean)
      .join(', ');
  } finally {
    seen.delete(value);
  }
}

function displayValue(value, seen, depth) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'object') return formatObject(value, seen, depth);
  return '';
}

function displayText(value) {
  return displayValue(value, new WeakSet(), 0);
}

// Primitives stay as they are (so existing numeric table cells/tests keep
// working); anything React cannot render as a child is converted to text.
function scalar(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  return displayText(value);
}

function text(value) {
  return displayText(value);
}

function sanitizeBlock(block) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return null;
  switch (block.type) {
    case 'stats':
      return {
        ...block,
        type: 'stats',
        items: (Array.isArray(block.items) ? block.items : [])
          .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
          .map((item) => ({ ...item, label: scalar(item.label), value: scalar(item.value) }))
      };
    case 'table':
      return {
        ...block,
        type: 'table',
        title: text(block.title),
        columns: (Array.isArray(block.columns) ? block.columns : []).map(scalar),
        rows: (Array.isArray(block.rows) ? block.rows : [])
          .map((row) => (Array.isArray(row) ? row.map(scalar) : []))
      };
    case 'insight':
      return {
        ...block,
        type: 'insight',
        title: text(block.title),
        tone: scalar(block.tone),
        lines: (Array.isArray(block.lines) ? block.lines : []).map(text)
      };
    case 'denied':
      return {
        ...block,
        type: 'denied',
        title: text(block.title),
        body: text(block.body)
      };
    case 'guide':
      return {
        ...block,
        type: 'guide',
        title: text(block.title),
        body: text(block.body),
        items: (Array.isArray(block.items) ? block.items : [])
          .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
          .map((item) => ({ ...item, title: text(item.title), body: text(item.body) }))
      };
    case 'report':
      return {
        ...block,
        type: 'report',
        title: text(block.title),
        role: text(block.role),
        generatedAt: scalar(block.generatedAt),
        sections: (Array.isArray(block.sections) ? block.sections : [])
          .filter((section) => section && typeof section === 'object' && !Array.isArray(section))
          .map((section) => ({
            ...section,
            tool: scalar(section.tool),
            title: text(section.title),
            summary: text(section.summary),
            blocks: sanitizeBlocks(section.blocks)
          }))
      };
    case 'action':
      return {
        ...block,
        type: 'action',
        title: text(block.title),
        body: text(block.body),
        actions: (Array.isArray(block.actions) ? block.actions : [])
          .filter((action) => action && typeof action === 'object' && !Array.isArray(action))
          .map((action) => ({
            ...action,
            kind: text(action.kind),
            label: text(action.label),
            href: text(action.href),
            filename: text(action.filename)
          }))
      };
    default:
      return null;
  }
}

function sanitizeBlocks(blocks) {
  if (!Array.isArray(blocks)) return [];
  return blocks.map(sanitizeBlock).filter(Boolean);
}

module.exports = { sanitizeBlocks, sanitizeBlock, displayText, scalar };
