import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import './ui.css';

/**
 * The one modal the whole app shares.
 *
 * Before this existed the "dialog" was a hand-rolled fixed overlay inlined into
 * over a dozen pages:
 *
 *   <div style={{ position:'fixed', inset:0, zIndex:1000, display:'flex',
 *                 alignItems:'center', justifyContent:'center',
 *                 background:'rgba(0,0,0,.6)' }} onClick={...}>...
 *
 * identical except for the z-index, the background opacity and the inner panel.
 * Those copies had three shared defects this component fixes for the pages that
 * adopt it:
 *
 *   1. Clicking INSIDE the dialog bubbled up to the overlay and closed it, so a
 *      person dragging a slider inside the dialog dismissed it. The panel here
 *      always stops propagation; the backdrop (and only the backdrop) closes.
 *   2. No ESC handling and the background kept scrolling behind it.
 *   3. Each page re-typed the same overlay, so a layout or contrast fix had to
 *      be repeated everywhere or most dialogs kept the old broken look.
 *
 * Rendered through a portal onto <body> so no ancestor z-index or overflow rule
 * can clip it, with an animatable role for assistive tech.
 */

export default function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  maxWidth = 520,
  zIndex = 1000,
  closeOnEsc = true,
  bodyScrollLock = true,
  label,
  placement = 'center'
}) {
  const panelRef = useRef(null);
  const restoreRef = useRef(null);

  // Focus enters the dialog, cannot escape it with Tab, and returns to the
  // trigger when the dialog closes. This is the same contract every screen
  // reader expects from a modal, and it keeps the rating form usable by keyboard.
  useEffect(() => {
    if (!open) return undefined;
    restoreRef.current = document.activeElement;
    const panel = panelRef.current;
    if (!panel) return undefined;
    const focusables = () => Array.from(panel.querySelectorAll(
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter((el) => el.offsetParent !== null || el === document.activeElement);
    const first = focusables()[0];
    (first || panel).focus();
    const onKey = (event) => {
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (!items.length) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === firstItem || document.activeElement === panel)) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    };
    panel.addEventListener('keydown', onKey);
    return () => {
      panel.removeEventListener('keydown', onKey);
      const restore = restoreRef.current;
      if (restore && typeof restore.focus === 'function') restore.focus();
    };
  }, [open]);

  useEffect(
    () => {
      if (!open || !closeOnEsc) return undefined;
      const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    },
    [open, closeOnEsc, onClose]
  );

  useEffect(
    () => {
      if (!open || !bodyScrollLock) return undefined;
      const prev = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => { document.body.style.overflow = prev; };
    },
    [open, bodyScrollLock]
  );

  if (!open) return null;

  // The width belongs to the panel, not the overlay. Applying maxWidth here
  // shrank the backdrop to a strip and pulled the drawer to the left edge.
  const style = { '--ui-modal-z': zIndex, '--ui-modal-max': `${maxWidth}px` };
  const drawer = placement === 'right';

  return createPortal(
    <div
      className={`ui-modal-overlay${drawer ? ' ui-modal-overlay-drawer' : ''}`}
      style={style}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        className={`ui-modal${drawer ? ' ui-modal-drawer' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={label || (typeof title === 'string' ? title : undefined)}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        {title != null && (
          <div className="ui-modal-header">
            <div className="ui-modal-title">{title}</div>
            {onClose && (
              <button type="button" className="ui-modal-close" onClick={onClose} aria-label="Close">
                &times;
              </button>
            )}
          </div>
        )}
        <div className="ui-modal-body">{children}</div>
        {footer != null && <div className="ui-modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}