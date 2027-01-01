// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import Markdown from './Markdown';
import HtmlMath from '../HtmlMath';

afterEach(cleanup);

describe('Markdown maths rendering', () => {
  it('typesets raw LaTeX like the AI quiz unit example', () => {
    const { container } = render(<Markdown>{'Flow rate: $8\\text{ m}^3\\text{min}$'}</Markdown>);

    expect(container.querySelector('.katex')).toBeTruthy();
    expect(container.textContent).not.toContain('$');
    expect(container.textContent).not.toContain('\\text');
    expect(container.textContent).toContain('Flow rate:');
  });

  it('normalises \\( \\) and \\[ \\] delimiters into inline and display maths', () => {
    const { container } = render(
      <Markdown>{'Solve \\(x^2 + 1\\) and \\[\\frac{a}{b} = 2\\]'}</Markdown>
    );

    expect(container.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector('.katex-display')).toBeTruthy();
    expect(container.textContent).not.toContain('\\(');
    expect(container.textContent).not.toContain('\\[');
  });

  it('renders inline mode as a span without block paragraphs', () => {
    const { container } = render(
      <Markdown inline>{'Option $2\\pi r$'}</Markdown>
    );

    const root = container.firstElementChild;
    expect(root.tagName).toBe('SPAN');
    expect(root.classList.contains('studio-md-inline')).toBe(true);
    expect(root.querySelector('p')).toBeNull();
    expect(root.querySelector('.katex')).toBeTruthy();
  });

  it('escapes raw HTML instead of injecting it', () => {
    const { container } = render(
      <Markdown>{'<img src=x onerror="alert(1)"> **safe**'}</Markdown>
    );

    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img');
    expect(container.querySelector('strong')?.textContent).toBe('safe');
  });

  it('keeps going when the model emits malformed maths', () => {
    const { container } = render(<Markdown>{'Broken $\\frac{1}{$ still readable'}</Markdown>);

    expect(container.textContent).toContain('Broken');
    expect(container.textContent).toContain('still readable');
  });
});

describe('HtmlMath lesson-plan maths', () => {
  it('typesets formulas inside sanitised HTML', () => {
    const html = '<table><tr><td>Density: $\\frac{m}{V}$</td></tr></table>';
    const { container } = render(<HtmlMath html={html} />);

    expect(container.querySelector('.katex')).toBeTruthy();
    expect(container.textContent).not.toContain('$');
  });
});
