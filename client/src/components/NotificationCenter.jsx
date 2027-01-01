import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import api, { assetUrl } from '../api';
import Icon from './Icon';
import { usePortalBase } from '../utils/portal';
import './NotificationCenter.css';

const TYPE_ICONS = {
  announcement: 'megaphone',
  ad: 'megaphone',
  exam: 'fileText',
  assignment: 'bookOpen',
  grade: 'award',
  behavior: 'shield',
  system: 'settings',
  chat: 'chat',
  friend_request: 'users',
  media: 'camera',
  default: 'bell',
};

function getIcon(type) {
  return TYPE_ICONS[(type || '').toLowerCase()] || TYPE_ICONS.default;
}

function isImageUrl(url) {
  return /\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(url || '');
}
function isVideoUrl(url) {
  return /\.(mp4|webm|mov|ogg)(\?|$)/i.test(url || '');
}
function extractUrl(text) {
  const m = (text || '').match(/(https?:\/\/[^\s]+\.(jpg|jpeg|png|gif|webp|mp4|webm|mov|pdf)(\?[^\s]*)?)/i);
  return m ? m[0] : null;
}


export default function NotificationCenter({ isAdmin }) {
  const [items, setItems] = useState([]);
  const [unreadWarnings, setUnreadWarnings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const offsetRef = useRef(0);
  // A ref, not the `busy` state, guards against overlapping requests. Reading
  // state inside `load` would make every completed fetch change `load`'s
  // identity, which retriggers the load effect and loops forever.
  const busyRef = useRef(false);
  const step = 30;
  const navigate = useNavigate();
  const portalBase = usePortalBase();

  const endpoint = isAdmin ? '/notifications/admin' : '/notifications';

  const load = useCallback(async (reset) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const off = reset ? 0 : offsetRef.current;
      const res = await api.get(`${endpoint}?limit=${step}&offset=${off}`);
      const list = res.data.notifications || [];
      const warn = res.data.unreadWarnings || [];
      setTotal(res.data.total ?? list.length);
      setItems(prev => reset ? list : [...prev, ...list]);
      if (reset) setUnreadWarnings(warn);
      offsetRef.current = off + list.length;
    } catch {
      // ignore
    } finally {
      busyRef.current = false;
      setBusy(false);
      setLoading(false);
      setLoadingMore(false);
    }
  }, [endpoint]);

  useEffect(() => { load(true); }, [load]);

  const markItemRead = async (n) => {
    if (n.isRead) return;
    try {
      await api.post(isAdmin ? '/notifications/admin/mark_read' : '/notifications/mark_read', { notificationId: n._id });
      setItems(prev => prev.map(x => x._id === n._id ? { ...x, isRead: true } : x));
    } catch {}
  };

  const markAllRead = async () => {
    try {
      await api.post(isAdmin ? '/notifications/admin/mark_read' : '/notifications/mark_read');
      setItems(prev => prev.map(x => ({ ...x, isRead: true })));
      setUnreadWarnings([]);
    } catch {}
  };

  // Staff notifications carry a portal-relative link (e.g. "marks-entry") so the
  // reader lands in the workspace their own role actually uses.
  const openItem = async (n) => {
    await markItemRead(n);
    if (!n.link) return;
    if (n.link.startsWith('/')) navigate(n.link);
    else if (isAdmin) navigate(`${portalBase}/${n.link}`);
    else navigate(n.link.startsWith('student/') ? `/${n.link}` : `/${n.link}`);
  };

  const allItems = unreadWarnings.length ? [...items] : items;

  const renderAttachment = (n) => {
    const url = n.filePath ? assetUrl(n.filePath) : extractUrl(n.content || '');
    if (!url) return null;
    if (isImageUrl(url)) {
      return <img src={url} alt={n.fileName || 'attachment'} style={{ width: '100%', maxHeight: 320, objectFit: 'contain', borderRadius: 10, marginBottom: 12, border: '1px solid var(--card-border)' }} />;
    }
    if (isVideoUrl(url)) {
      return <video src={url} controls style={{ width: '100%', maxHeight: 320, borderRadius: 10, marginBottom: 12 }} />;
    }
    return (
      <a
        className="nc-dl-card"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginBottom: 12 }}
      >
        <Icon name="export" size={16} />
        {n.fileName ? `Download: ${n.fileName}` : 'Download Attachment'}
      </a>
    );
  };

  const unreadCount = items.filter(n => !n.isRead).length + unreadWarnings.length;

  return (
    <div className="page fade-in">
      <div className="flex justify-between items-center mb-4" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 className="page-title" style={{ marginBottom: 0 }}>Notification Center</h2>
          <div className="text-muted" style={{ fontSize: 13, marginTop: 4 }}>
            {total} {total === 1 ? 'notification' : 'notifications'} · {unreadCount} unread
          </div>
        </div>
        {unreadCount > 0 && (
          <button className="btn btn-outline btn-sm" onClick={markAllRead}>Mark all read</button>
        )}
      </div>

      {loading ? (
        <div className="spinner" />
      ) : allItems.length === 0 ? (
        <div className="glass panel">
          <div className="empty">No notifications yet.</div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {unreadWarnings.map((w, i) => (
            <div key={w._id || `w${i}`} className="glass panel" style={{ borderLeft: '4px solid var(--danger)' }}>
              <div className="flex items-center gap-2" style={{ marginBottom: 6 }}>
                <Icon name="megaphone" size={16} style={{ color: 'var(--danger)' }} />
                <b>Warning</b>
                <span className="text-muted" style={{ fontSize: 12 }}>{w.sentAt ? new Date(w.sentAt).toLocaleString() : ''}</span>
              </div>
              <div style={{ fontSize: 14, whiteSpace: 'pre-wrap' }}>{w.message || w.content}</div>
            </div>
          ))}

          {items.map(n => (
            <div
              key={n._id}
              className="glass panel"
              style={{ borderLeft: n.isRead ? '4px solid var(--card-border)' : '4px solid var(--primary)', cursor: 'pointer' }}
              onClick={() => openItem(n)}
            >
              <div className="flex items-center gap-2" style={{ marginBottom: 6 }}>
                <Icon name={getIcon(n.type)} size={16} style={{ color: 'var(--primary)' }} />
                <b>{n.title || (n.type ? String(n.type).replace(/_/g, ' ') : 'Notification')}</b>
                {!n.isRead && <span className="tag tag-amber" style={{ marginLeft: 'auto' }}>New</span>}
              </div>
              <div className="text-muted" style={{ fontSize: 12, marginBottom: 8 }}>
                {n.createdAt ? new Date(n.createdAt).toLocaleString() : ''}
              </div>
              {n.content && (
                <div style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap', marginBottom: n.filePath ? 10 : 0 }}>
                  {n.content}
                </div>
              )}
              {n.link && (
                <div className="flex items-center gap-1" style={{ fontSize: 13, fontWeight: 600, color: 'var(--primary)' }}>
                  <Icon name="chevronRight" size={14} /> Open
                </div>
              )}
              {renderAttachment(n)}
            </div>
          ))}
        </div>
      )}

      {!loading && items.length < total && (
        <div style={{ textAlign: 'center', marginTop: 20 }}>
          <button className="btn btn-outline" onClick={() => { setLoadingMore(true); load(false); }} disabled={loadingMore || busy}>
            {loadingMore ? 'Loading...' : `View more (${total - items.length} remaining)`}
          </button>
        </div>
      )}
    </div>
  );
}
