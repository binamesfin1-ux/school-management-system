import { useRef, useState } from 'react';
import './ratings.css';

const LABELS = ['No rating', 'Needs improvement', 'Fair', 'Good', 'Very good', 'Excellent'];

/**
 * Five-star control used by the student feedback centre and the existing
 * criteria summary. It is a real radio group when interactive: every star is a
 * button with an accessible label, Arrow/Home/End keys move the selection, and
 * the selected star is the one in the tab order. Read-only stars stay decorative
 * to assistive tech and expose one concise label instead of five repeated ones.
 */
export default function StarRating({
  value = 0,
  onChange,
  readOnly = false,
  size = 'md',
  label = 'Rating',
  describedBy,
  disabled = false
}) {
  const [hover, setHover] = useState(0);
  const refs = useRef([]);
  const interactive = !readOnly && !disabled && typeof onChange === 'function';
  const numeric = Math.max(0, Math.min(5, Number(value) || 0));
  const shown = hover || numeric;

  if (!interactive) {
    return (
      <span
        className={`rstar rstar--${size} rstar--readonly`}
        role="img"
        aria-label={numeric ? `${numeric.toFixed(1)} out of 5 stars` : 'No rating'}
      >
        {[1, 2, 3, 4, 5].map(i => (
          <span key={i} className={`rstar__glyph${i <= Math.round(numeric) ? ' is-filled' : ''}`} aria-hidden="true">★</span>
        ))}
      </span>
    );
  }

  const choose = (next) => {
    const clamped = Math.max(1, Math.min(5, next));
    onChange(clamped);
  };

  const onKeyDown = (event, index) => {
    if (['ArrowRight', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      const next = Math.min(5, index + 1);
      choose(next);
      refs.current[next - 1]?.focus();
    } else if (['ArrowLeft', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const next = Math.max(1, index - 1);
      choose(next);
      refs.current[next - 1]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      choose(1);
      refs.current[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      choose(5);
      refs.current[4]?.focus();
    }
  };

  const tabStop = numeric ? Math.max(1, Math.round(numeric)) : 1;

  return (
    <span
      className={`rstar rstar--${size} rstar--interactive`}
      role="radiogroup"
      aria-label={label}
      aria-describedby={describedBy}
      onMouseLeave={() => setHover(0)}
    >
      {[1, 2, 3, 4, 5].map(i => (
        <button
          key={i}
          ref={(el) => { refs.current[i - 1] = el; }}
          type="button"
          role="radio"
          aria-checked={numeric === i}
          aria-label={`${i} of 5 — ${LABELS[i]}`}
          tabIndex={i === tabStop ? 0 : -1}
          className={`rstar__button${i <= shown ? ' is-filled' : ''}`}
          onMouseEnter={() => setHover(i)}
          onFocus={() => setHover(i)}
          onBlur={() => setHover(0)}
          onClick={() => choose(i)}
          onKeyDown={(event) => onKeyDown(event, i)}
        >
          <span aria-hidden="true">★</span>
        </button>
      ))}
    </span>
  );
}
