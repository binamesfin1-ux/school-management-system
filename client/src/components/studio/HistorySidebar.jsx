import { useMemo, useState } from 'react';
import Icon from '../Icon';
import { conversationTitle, relativeTime } from './studioUtils';

// Conversation sidebar. Conversations live in the browser (same as the existing
// AI Chat), so this is purely a local list: open, rename, delete, search.
export default function HistorySidebar({ open, conversations, current, onOpen, onNew, onDelete, onRename, onClose }) {
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);

  const sorted = useMemo(() => {
    const list = conversations.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(c => conversationTitle(c).toLowerCase().includes(q)
      || c.messages.some(m => m.text.toLowerCase().includes(q)));
  }, [conversations, search]);

  return (
    <aside className={`studio-history${open ? ' is-open' : ''}`} aria-label="Conversations">
      <div className="studio-history-head">
        <strong>Conversations</strong>
        <button type="button" className="studio-icon-btn" onClick={onClose} aria-label="Hide conversations"><Icon name="chevronLeft" size={16} /></button>
      </div>
      <button type="button" className="btn btn-primary btn-sm studio-history-new" onClick={onNew}>
        <Icon name="plus" size={14} /> New conversation
      </button>
      <div className="studio-history-search">
        <Icon name="search" size={15} />
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search conversations" aria-label="Search conversations" />
      </div>

      <div className="studio-history-list">
        {sorted.length === 0 && <p className="text-muted studio-history-empty">No conversations yet. Ask something to start one.</p>}
        {sorted.map(c => (
          <div key={c.id} className={`studio-history-item${c.id === current ? ' is-active' : ''}`}>
            {editing === c.id ? (
              <input
                className="studio-history-rename"
                autoFocus
                defaultValue={conversationTitle(c)}
                onBlur={(e) => { onRename(c.id, e.target.value.trim()); setEditing(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { onRename(c.id, e.target.value.trim()); setEditing(null); } if (e.key === 'Escape') setEditing(null); }}
              />
            ) : (
              <>
                <button type="button" className="studio-history-open" onClick={() => onOpen(c.id)}>
                  <span className="studio-history-title">{conversationTitle(c)}</span>
                  <span className="studio-history-meta">{c.messages.length} message{c.messages.length === 1 ? '' : 's'} · {relativeTime(c.updatedAt)}</span>
                </button>
                <div className="studio-history-actions">
                  <button type="button" className="studio-icon-btn" onClick={() => setEditing(c.id)} aria-label="Rename"><Icon name="edit" size={14} /></button>
                  <button type="button" className="studio-icon-btn studio-danger" onClick={() => onDelete(c.id)} aria-label="Delete"><Icon name="trash" size={14} /></button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}
