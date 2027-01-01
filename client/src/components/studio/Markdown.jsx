import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import toDisplayText from '../../utils/displayText';
import './markdown.css';

// Local models often emit LaTeX with \( \) / \[ \] delimiters instead of the
// $ / $$ that remark-math understands. Normalise those to $ / $$ so the maths
// renders; everything else is left untouched. Display brackets become their
// own $$ block lines so remark-math typesets them as display equations even
// when the model wrote the whole expression mid-sentence. Replacements use
// callbacks so '$$' is literal dollars, not String.replace's special "$".
function normaliseMath(text) {
  if (text === null || text === undefined) return '';
  return toDisplayText(text)
    .replace(/\\\[/g, () => '\n$$\n')
    .replace(/\\\]/g, () => '\n$$\n')
    .replace(/\\\(/g, () => '$')
    .replace(/\\\)/g, () => '$');
}

// Safe markdown renderer for BnexusAI / quiz / exam text. Raw HTML is NOT
// enabled, so content can never inject markup into the page. Links open in a
// new tab. `inline` renders a span (no paragraph margins) for a single field.
function Markdown({ children, className = '', inline = false }) {
  const Wrapper = inline ? 'span' : 'div';
  return (
    <Wrapper className={`studio-md${inline ? ' studio-md-inline' : ''} ${className}`.trim()}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false, output: 'html' }]]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
          table: ({ node: _node2, ...props }) => (
            <div className="studio-md-tablewrap"><table {...props} /></div>
          ),
          ...(inline
            ? { p: ({ node: _node3, children: content }) => <span className="studio-md-p">{content}</span> }
            : {})
        }}
      >
        {normaliseMath(children)}
      </ReactMarkdown>
    </Wrapper>
  );
}

export default memo(Markdown);
