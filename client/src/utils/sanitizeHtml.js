// BnexusAI sometimes returns HTML (lesson plans, study plans, family reports) that
// we render with dangerouslySetInnerHTML. The content is model-generated, so it is
// treated as untrusted: strip anything that can execute or navigate.
//
// Uses the browser parser so the structure is understood rather than pattern-matched.
// Scripts do not execute inside a parsed document, so this is a safe scrub pass;
// the remaining risk is inline event handlers and `javascript:`/`data:` URLs, which
// are removed below. Everything is best-effort by design — the goal is to make a
// model that emits hostile markup harmless, not to preserve exotic HTML.
// `svg` is deliberately allowed: ID-card QR codes are rendered as inline SVG, and
// scripts inside them are still removed and their attributes scrubbed below.
const BLOCKED_TAGS = [
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed',
  'link', 'meta', 'base', 'form', 'input', 'button', 'textarea', 'select',
  'noscript', 'template', 'applet',
  // SVG animation elements can drive an attribute (e.g. href) to a javascript:
  // value after parsing, bypassing the URL scheme check on the attribute itself.
  'animate', 'animateTransform', 'animateMotion', 'set', 'discard'
];

// Attributes whose value is a URL and must therefore be scheme-checked.
const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background', 'srcset', 'dynsrc', 'lowsrc']);

// Attributes that are removed outright regardless of value.
const BLOCKED_ATTRS = new Set(['style', 'srcdoc']);

function stripUnsafeText(html) {
  // No DOM available (SSR/build): drop all markup and event handlers rather than
  // risk passing it through. These views are client-only, so this path is rare.
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/<[^>]*>/g, '');
}

export function sanitizeHtml(html) {
  if (html == null) return '';
  const source = String(html);
  if (typeof window === 'undefined' || typeof window.DOMParser === 'undefined') {
    return stripUnsafeText(source);
  }

  const doc = new window.DOMParser().parseFromString(source, 'text/html');
  const body = doc.body;
  if (!body) return '';

  body.querySelectorAll(BLOCKED_TAGS.join(',')).forEach((node) => node.remove());

  body.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (BLOCKED_ATTRS.has(name)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (URL_ATTRS.has(name)) {
        // Drop whitespace/control characters that could disguise a scheme
        // (`java\tscript:`), without embedding raw control chars in a regex.
        const value = Array.from(String(attr.value))
          .filter((ch) => ch.charCodeAt(0) > 0x20)
          .join('')
          .toLowerCase();
        if (value.startsWith('javascript:') || value.startsWith('vbscript:') || value.startsWith('file:')) {
          el.removeAttribute(attr.name);
        } else if (value.startsWith('data:') && !value.startsWith('data:image/')) {
          el.removeAttribute(attr.name);
        }
      }
    }
  });

  return body.innerHTML;
}

export default sanitizeHtml;
