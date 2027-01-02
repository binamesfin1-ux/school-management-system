import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api, { assetUrl } from '../../api';
import Icon from '../Icon';

const TYPE_ICONS = {
  announcement: 'megaphone',
  ad: 'megaphone',
  exam: 'fileText',
  exam_schedule: 'fileText',
  event: 'calendar',
  assignment: 'bookOpen',
  grade: 'award',
  behavior: 'shield',
  system: 'settings',
  chat: 'chat',
  family: 'chat',
  friend_request: 'users',
  media: 'camera',
  default: 'bell'
};

const iconFor = (type) => TYPE_ICONS[String(type || '').toLowerCase()] || TYPE_ICONS.default;

/**
 * The bell every portal puts in its top bar: unread badge, a dropdown with the
 * newest notifications, mark-all-read and a link to the full notification
 * center. One component instead of a different implementation per workspace —
 * the only differences between portals are which endpoint they read and where
 * "view all" goes, so those are props.
 */
export default function NotificationTray({ endpoint = '/notifications', markEndpoint, to, linkBase = '' }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [warnings, setWarnings] = useState([]);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef(null);
  const startedRef = useRef(false);

  const loadCount = useCallback(async () => {
    try {
      const res = await api.get(`${endpoint}?limit=50`, { silent: true });
      setCount(res.data.unreadCount ?? 0);
    } catch { /* the badge simply stays where it was */ }
  }, [endpoint]);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    loadCount();
    const iv = setInterval(loadCount, 30000);
    return () => clearInterval(iv);
  }, [loadCount]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const loadList = useCallback(async () => {
    setBusy(true);
    try {
      const res = await api.get(`${endpoint}?limit=20`);
      const list = Array.isArray(res.data.notifications) ? res.data.notifications : [];
      setItems(list);
      setWarnings(Array.isArray(res.data.unreadWarnings) ? res.data.unreadWarnings : []);
      setCount(res.data.unreadCount ?? list.filter((n) => !n.isRead).length);
    } catch { /* keep whatever is already shown */ } finally {
      setBusy(false);
    }
  }, [endpoint]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) loadList();
  };

  const resolveLink = (n) => {
    if (!n.link) return to;
    if (n.link.startsWith('/')) return n.link;
    if (n.link.startsWith('student/')) return `/${n.link}`;
    return linkBase ? `${linkBase}/${n.link}` : `/${n.link}`;
  };

  const openItem = async (n) => {
    setOpen(false);
    if (markEndpoint && !n.isRead) {
      try {
        await api.post(markEndpoint, { notificationId: n._id });
        setCount((c) => Math.max(0, c - 1));
      } catch { /* opened anyway */ }
    }
    navigate(resolveLink(n));
  };

  const markAllRead = async () => {
    if (!markEndpoint) return;
    try {
      await api.post(markEndpoint);
      setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setWarnings([]);
      setCount(0);
    } catch { /* nothing to do */ }
  };

  const total = items.length + warnings.length;

  return (
    <div className="shell-notif" ref={wrapRef}>
      <button
        type="button"
        className="shell-icon-btn shell-bell"
        onClick={toggle}
        title="Notifications"
        aria-label="Notifications"
        aria-expanded={open}
      >
        <Icon name="bell" size={19} />
        {count > 0 && <span className="shell-badge">{count > 99 ? '99+' : count}</span>}
      </button>

      {open && (
        <div className="tray" role="menu" aria-label="Notifications">
          <div className="tray-head">
            <h4>Notifications</h4>
            {markEndpoint && count > 0 && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={markAllRead}>
                Mark all read
              </button>
            )}
          </div>

          <div className="tray-list">
            {busy && total === 0 && <div className="tray-empty"><span className="spinner" style={{ width: 22, height: 22, borderWidth: 2 }} /></div>}
            {!busy && total === 0 && <div className="tray-empty">No notifications yet.</div>}

            {warnings.map((w, i) => (
              <button
                type="button"
                key={w._id || `w${i}`}
                className="tray-item is-unread is-warning"
                onClick={() => openItem({ ...w, link: 'behavior' })}
              >
                <span className="tray-icon"><Icon name="megaphone" size={15} /></span>
                <span className="tray-body">
                  <p>{w.message || w.content || 'Warning issued'}</p>
                  <small>{w.sentAt || w.createdAt ? new Date(w.sentAt || w.createdAt).toLocaleString() : ''}</small>
                </span>
              </button>
            ))}

            {items.map((n) => (
              <div key={n._id} className="tray-item-wrap">
                <button
                  type="button"
                  className={`tray-item${n.isRead ? '' : ' is-unread'}`}
                  onClick={() => openItem(n)}
                >
                  <span className="tray-icon"><Icon name={iconFor(n.type)} size={15} /></span>
                  <span className="tray-body">
                    <p>{n.title || n.content || n.message || 'Notification'}</p>
                    <small>{n.createdAt ? new Date(n.createdAt).toLocaleString() : ''}</small>
                  </span>
                </button>
                {n.fileName && n.filePath && (
                  <a
                    className="tray-attachment"
                    href={assetUrl(n.filePath)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Icon name="file" size={12} />{n.fileName}
                  </a>
                )}
              </div>
            ))}
          </div>

          <button type="button" className="tray-more" onClick={() => { setOpen(false); navigate(to); }}>
            View all notifications <Icon name="chevronRight" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
