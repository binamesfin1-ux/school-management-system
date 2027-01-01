import { useEffect, useRef } from 'react';
import renderMathInElement from 'katex/dist/contrib/auto-render.mjs';
import 'katex/dist/katex.min.css';

// Renders trusted, already-sanitised HTML (e.g. an AI-generated lesson-plan
// table) and typesets any $...$/\(...\)/\[...\]/$$...$$ formulas inside it.
// Used only after sanitizeHtml(), never on raw model output.
const DELIMITERS = [
  { left: '$$', right: '$$', display: true },
  { left: '\\[', right: '\\]', display: true },
  { left: '$', right: '$', display: false },
  { left: '\\(', right: '\\)', display: false }
];

export default function HtmlMath({ html, className = '' }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!ref.current) return;
    renderMathInElement(ref.current, {
      delimiters: DELIMITERS,
      throwOnError: false,
      strict: false,
      errorCallback: () => {}
    });
  }, [html]);
  return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
