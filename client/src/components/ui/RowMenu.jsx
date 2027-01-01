import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import Icon from '../Icon';
import './ui.css';

/**
 * Compact row-action menu for dense tables.
 *
 * A row that used to stack several inline buttons wrapped onto multiple lines
 * and buried the one action a teacher actually wanted. A single ⋮ trigger keeps
 * the row calm and reveals the rest on demand.
 *
 * The menu is rendered in a portal attached to <body> and positioned with
 * `position: fixed` from the trigger's own bounding box. That is what lets it
 * float over anything — a scored `overflow: hidden` table wrapper would clip a
 * menu positioned inside the row no matter how large its z-index grew, so the
 * fix is to leave the scroll container entirely rather than out-rank it. The
 * menu flips up or left when it would otherwise run off the viewport.
 *
 * Items are plain objects:
 *   { label, onClick, to?, danger?, disabled?, key? }
 * A `to` renders a react-router <Link> (navigation); otherwise a <button>.
 * A `{ divider: true }` entry draws a separator.
 *
 * Closes on outside click, Escape, scroll, resize, or after any item is chosen.
 */
export default function RowMenu({
  items = [], title = 'More actions', align = 'right', label, triggerClassName = ''
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();
  // Only mark the menu as a popover where the API exists. Older browsers and
  // jsdom style `[popover]` as display:none until showPopover() is called, and
  // a hidden menu would be unreachable if promotion silently failed.
  const supportsPopover = typeof HTMLElement !== 'undefined'
    && typeof HTMLElement.prototype.showPopover === 'function';

  const focusFirst = useCallback(() => {
    const first = menuRef.current?.querySelector('[role="menuitem"]:not([disabled])');
    if (first) first.focus();
  }, []);

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const r = trigger.getBoundingClientRect();
    const menu = menuRef.current;
    const menuW = menu ? menu.offsetWidth : 180;
    const menuH = menu ? menu.offsetHeight : 0;
    const gap = 4;
    const margin = 8;

    // Horizontal: right-align under the trigger by default (align="right"),
    // flipping to the other edge when the preferred edge has no room.
    let left = align === 'left' ? r.left : r.right - menuW;
    if (left + menuW > window.innerWidth - margin) left = Math.max(margin, r.right - menuW);
    if (left < margin) left = margin;

    // Vertical: below the trigger unless it would overflow the viewport, then
    // above. Both edges are clamped after the flip, so a short viewport or a
    // very tall menu can never push the panel off-screen; CSS caps the height
    // and lets it scroll instead.
    const roomBelow = window.innerHeight - r.bottom;
    const openUp = menuH > 0 && roomBelow < menuH + gap && r.top > menuH + gap;
    const rawTop = openUp ? r.top - menuH - gap : r.bottom + gap;
    const top = Math.max(margin, Math.min(rawTop, window.innerHeight - menuH - margin));

    setPos({ top, left, openUp });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) return;
    // Put the menu in the browser's top layer when supported. Top-layer
    // elements paint above every z-index and escape any backdrop-filter /
    // transform / overflow ancestor, so a menu opened from a lower card can
    // never end up underneath the next card or a sticky bar.
    const menu = menuRef.current;
    if (menu && typeof menu.showPopover === 'function') {
      try { menu.showPopover(); } catch { /* already open */ }
    }
    place();
  }, [open, place]);

  // Move focus into the menu so keyboard users land on the first action rather
  // than tabbing backwards through the rest of the table.
  useEffect(() => {
    if (!open) return undefined;
    const frame = window.requestAnimationFrame(focusFirst);
    return () => window.cancelAnimationFrame(frame);
  }, [open, focusFirst]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (triggerRef.current?.contains(e.target)) return;
      if (menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    // Close when the page or a table scrolls under the menu so a fixed panel
    // never drifts away from its row. Scrolling inside the menu itself is
    // scrolling its own long action list, so leave it open in that case.
    const onScroll = (e) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open]);

  const close = () => setOpen(false);

  // Roving keyboard model: Up/Down move between enabled actions, Home/End jump
  // to the ends, Escape closes and restores the trigger. Tab closes the menu and
  // lets the browser move on, which is the expected behaviour for a popup menu.
  const onMenuKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      triggerRef.current?.focus();
      return;
    }
    if (e.key === 'Tab') {
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const options = Array.from(
      menuRef.current?.querySelectorAll('[role="menuitem"]:not([disabled])') || []
    );
    if (!options.length) return;
    e.preventDefault();
    const current = options.indexOf(document.activeElement);
    let next = current;
    if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = options.length - 1;
    else if (e.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % options.length;
    else if (e.key === 'ArrowUp') next = current <= 0 ? options.length - 1 : current - 1;
    options[next].focus();
  };

  const actionable = items.filter(Boolean);
  // A trigger that opens an empty panel is worse than no trigger at all: on
  // shared lists (for example exams another teacher owns) every action can be
  // permission-filtered out, leaving a blank ⋮ box.
  if (!actionable.some((item) => !item.divider)) return null;

  const menu = (
    <div
      ref={menuRef}
      id={menuId}
      className={`row-menu-list row-menu-fixed row-menu-${align}`}
      popover={supportsPopover ? 'manual' : undefined}
      role="menu"
      aria-label={title}
      onKeyDown={onMenuKeyDown}
      style={pos
        ? { top: pos.top, left: pos.left, maxHeight: 'calc(100vh - 16px)' }
        : { top: -9999, left: -9999 }}
    >
      {actionable.map((item, i) => {
        if (item.divider) return <div key={`divider-${i}`} className="row-menu-divider" role="separator" />;
        const cls = `row-menu-item${item.danger ? ' danger' : ''}`;
        const content = (
          <>
            {item.icon && <Icon name={item.icon} size={14} />}
            <span>{item.label}</span>
          </>
        );
        if (item.to) {
          return (
            <Link
              key={item.key || item.label}
              to={item.to}
              role="menuitem"
              className={cls}
              onClick={close}
            >
              {content}
            </Link>
          );
        }
        return (
          <button
            key={item.key || item.label}
            type="button"
            role="menuitem"
            className={cls}
            disabled={item.disabled}
            onClick={() => { close(); if (item.onClick) item.onClick(); }}
          >
            {content}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="row-menu">
      <button
        ref={triggerRef}
        type="button"
        className={`btn btn-sm btn-outline row-menu-trigger${label ? ' row-menu-trigger-labeled' : ''} ${triggerClassName}`.trim()}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label ? undefined : title}
        title={title}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
            if (!open) {
              e.preventDefault();
              setOpen(true);
            }
          }
        }}
      >
        {label ? (
          <>
            <span>{label}</span>
            <span className="row-menu-caret" aria-hidden="true">⌄</span>
          </>
        ) : '⋮'}
      </button>
      {open && createPortal(menu, document.body)}
    </div>
  );
}
