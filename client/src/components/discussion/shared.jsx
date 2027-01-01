import React from 'react';
import { assetUrl } from '../../api';
import './discussion.css';

// Reaction palette. The keys mirror the server allowlist in routes/discussion.js
// (REACTION_KINDS); adding an emoji here without adding the key server-side would
// render a button the API rejects, so keep the two lists in step.
export const REACTIONS = [
  { kind: 'like', emoji: '👍', label: 'Like' },
  { kind: 'love', emoji: '❤️', label: 'Love' },
  { kind: 'clap', emoji: '👏', label: 'Clap' },
  { kind: 'idea', emoji: '💡', label: 'Idea' },
  { kind: 'haha', emoji: '😂', label: 'Haha' },
];

export function reactionEmoji(kind) {
  const hit = REACTIONS.find(r => r.kind === kind);
  return hit ? hit.emoji : '👍';
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0];
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
}

export function relTime(input) {
  if (!input) return '';
  const t = new Date(input).getTime();
  if (Number.isNaN(t)) return '';
  const diff = Date.now() - t;
  const min = 60000, hr = 3600000, day = 86400000;
  if (diff < min) return 'just now';
  if (diff < hr) return `${Math.floor(diff / min)}m ago`;
  if (diff < day) return `${Math.floor(diff / hr)}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  return new Date(input).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function fmtDateTime(input) {
  if (!input) return '';
  const t = new Date(input);
  return Number.isNaN(t.getTime()) ? '' : t.toLocaleString();
}

export function Avatar({ name, image, size = 38, staff = false, online = false }) {
  const src = assetUrl(image);
  return (
    <span className={`dc-avatar${staff ? ' is-staff' : ''}`} style={{ width: size, height: size, flex: `0 0 ${size}px` }}>
      {src ? <img src={src} alt="" /> : <span className="dc-avatar-initials">{initials(name)}</span>}
      {online ? <span className="dc-avatar-dot" aria-hidden="true" /> : null}
    </span>
  );
}

export function StaffBadge() {
  return <span className="dc-staff">Staff</span>;
}

// Renders the fixed reaction palette. `reactions` is the summary the API returns
// ({ counts, mine, total }); `onToggle(kind)` performs the real toggle. When
// `readOnly` is set the buttons are inert (used where a viewer may see counts but
// not react).
export function ReactionBar({ reactions, onToggle, readOnly = false, pendingKind = null }) {
  const counts = (reactions && reactions.counts) || {};
  const mine = (reactions && reactions.mine) || null;
  return (
    <div className="dc-reactions" role="group" aria-label="Reactions">
      {REACTIONS.map(r => {
        const count = counts[r.kind] || 0;
        const active = mine === r.kind;
        return (
          <button
            key={r.kind}
            type="button"
            className={`dc-reaction${active ? ' is-active' : ''}${pendingKind === r.kind ? ' is-pending' : ''}`}
            disabled={readOnly}
            aria-pressed={active}
            title={`${r.label}${count ? ` · ${count}` : ''}`}
            onClick={() => onToggle && onToggle(r.kind)}
          >
            <span className="dc-reaction-emoji">{r.emoji}</span>
            {count > 0 && <span className="dc-reaction-count">{count}</span>}
          </button>
        );
      })}
    </div>
  );
}

// Compact summary of what reactions an item has, for dense moderation rows.
export function ReactionSummary({ reactions }) {
  const counts = (reactions && reactions.counts) || {};
  const kinds = Object.keys(counts).filter(k => counts[k] > 0);
  if (!kinds.length) return null;
  return (
    <span className="dc-reaction-summary" title="Reactions">
      {kinds.map(k => (
        <span key={k} className="dc-reaction-summary-item">
          {reactionEmoji(k)} {counts[k]}
        </span>
      ))}
    </span>
  );
}
