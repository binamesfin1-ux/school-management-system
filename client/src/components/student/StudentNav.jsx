import { useState, useEffect, useRef } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import api from '../../api';
import { useAuth } from '../../context/AuthContext';
import Icon from '../Icon';
import ThemeToggle from '../ThemeToggle';
import LogoutButton from '../LogoutButton';
import './studentNav.css';

// EduOS ships every feature free, so the paid-plan badge stays hidden unless a
// future deployment opts in with VITE_PREMIUM_UI=true. The markup is kept so
// re-enabling plans needs no rewrite.
const PREMIUM_UI_ENABLED = String(import.meta.env?.VITE_PREMIUM_UI || '').toLowerCase() === 'true';

const NAV_ICONS = {
  dashboard: 'dashboard',
  chat: 'chat',
  exams: 'fileText',
  examHistory: 'award',
  learning: 'bookOpen',
  study: 'zap',
  quiz: 'helpCircle',
  attendance: 'checkCircle',
  timetable: 'clock',
  assignments: 'clipboardList',
  calendar: 'calendar',
  analytics: 'trend',
  subjectAnalytics: 'trend',
  leave: 'checkCircle',
  polls: 'star',
  behavior: 'shield',
  profile: 'users',
  bnexus: 'bot',
  discussion: 'comment',
  ratings: 'star',
};

const NAV_ITEMS = [
  { to: '/student/dashboard', label: 'Dashboard', key: 'dashboard' },
  { to: '/student/chat', label: 'Communication Center', key: 'chat' },
{ to: '/student/exams', label: 'Exams', key: 'exams' },
  { to: '/student/learning', label: 'Learning', key: 'learning' },
  { to: '/student/practice-quiz', label: 'Practice Quiz', key: 'quiz' },
  { to: '/student/discussion', label: 'Discussion', key: 'discussion' },
  { to: '/student/ratings', label: 'Vote & Rate', key: 'ratings' },
  { to: '/student/attendance', label: 'Attendance', key: 'attendance' },
  { to: '/student/timetable', label: 'Timetable', key: 'timetable' },
  { to: '/student/assignments', label: 'Assignments', key: 'assignments' },
  { to: '/student/calendar', label: 'Events', key: 'calendar' },
  { to: '/student/analytics', label: 'Analytics', key: 'analytics' },
  { to: '/student/subject-analytics', label: 'Subject Analytics', key: 'subjectAnalytics' },
  { to: '/student/leave', label: 'Request Leave', key: 'leave' },
  { to: '/student/polls', label: 'Polls', key: 'polls' },
  { to: '/student/behavior', label: 'Behavior', key: 'behavior' },
  { to: '/student/profile', label: 'Profile', key: 'profile' },
  { to: '/student/bnexus', label: 'BnexusAI', key: 'bnexus' },
];

const TYPE_ICONS = {
  announcement: 'megaphone',
  exam: 'fileText',
  assignment: 'bookOpen',
  grade: 'award',
  behavior: 'shield',
  system: 'settings',
  chat: 'chat',
  default: 'bell',
};

function getIcon(type) {
  return TYPE_ICONS[(type || '').toLowerCase()] || TYPE_ICONS.default;
}

function hasMediaUrl(text) {
  return /\.(jpg|jpeg|png|gif|webp|mp4|webm|mov|pdf)(\?|$)/i.test(text || '');
}

function extractUrl(text) {
  const match = (text || '').match(/(https?:\/\/[^\s]+\.(jpg|jpeg|png|gif|webp|mp4|webm|mov|pdf)(\?[^\s]*)?)/i);
  return match ? match[0] : null;
}

function isImage(url) { return /\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(url); }

export default function StudentNav({ children }) {
  const { session } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [showNotif, setShowNotif] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [notifCount, setNotifCount] = useState(0);
  const [warnings, setWarnings] = useState([]);
  const [detailNotif, setDetailNotif] = useState(null);
  const [collapsed, setCollapsed] = useState(false);
  const panelRef = useRef(null);
  const linksRef = useRef(null);
  const [navScroll, setNavScroll] = useState({ left: false, right: false });

  const updateNavScroll = () => {
    const el = linksRef.current;
    if (!el) return;
    const hasOverflow = el.scrollWidth > el.clientWidth + 1;
    el.classList.toggle('is-overflow', hasOverflow);
    setNavScroll({ left: el.scrollLeft > 2, right: el.scrollLeft < el.scrollWidth - el.clientWidth - 2 });
  };

  const scrollNav = (dir) => {
    const el = linksRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * 220, behavior: 'smooth' });
  };

  useEffect(() => {
    fetchNotifications();
  }, []);

  useEffect(() => {
    const handler = (e) => {
      if (panelRef.current && !panelRef.current.contains(e.target)) setShowNotif(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  useEffect(() => {
    setCollapsed(false);
  }, [location]);

  useEffect(() => {
    updateNavScroll();
    window.addEventListener('resize', updateNavScroll);
    return () => window.removeEventListener('resize', updateNavScroll);
  }, [collapsed, location]);

  const fetchNotifications = async () => {
    try {
      const res = await api.get('/notifications');
      const list = res.data.notifications || res.data || [];
      setNotifications(Array.isArray(list) ? list : []);
      setWarnings(res.data.unreadWarnings || []);
      setNotifCount((Array.isArray(list) ? list.filter(n => !n.isRead).length : 0) + (res.data.unreadWarnings || []).length);
    } catch  {}
  };

  const markAllRead = async () => {
    try {
      await api.post('/notifications/mark_read');
      setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
      setNotifCount(0);
    } catch  {}
  };

  const openDetail = (notif) => {
    setDetailNotif(notif);
    setShowNotif(false);
    if (!notif.isRead) {
      setNotifications(prev => prev.map(n => n._id === notif._id ? { ...n, isRead: true } : n));
      setNotifCount(prev => Math.max(0, prev - 1));
    }
  };

  const fullName = session ? `${session.first_name} ${session.last_name}` : '';
  const isPremium = session?.is_premium || session?.school_premium;

  return (
    <>
      <nav className="sn-bar">
        <div className="sn-left">
          <div className="sn-brand">
            {session?.school_logo
              ? <img src={session.school_logo} alt="" className="sn-brand-logo" />
              : null}
            EduOS One
            {PREMIUM_UI_ENABLED && isPremium && <span className="sn-premium">👑 PREMIUM</span>}
          </div>
          <button className="sn-hamburger" onClick={() => setCollapsed(c => !c)} title={collapsed ? 'Expand menu' : 'Collapse menu'}>
            <Icon name={collapsed ? 'menu' : 'x'} size={18} />
          </button>
        </div>

        <div className="sn-scroll">
          {navScroll.left && (
            <button className="sn-scroll-btn" onClick={() => scrollNav(-1)} title="Scroll left" aria-label="Scroll left">
              <Icon name="chevronLeft" size={16} />
            </button>
          )}
          <div
            className={`sn-links${collapsed ? ' collapsed' : ''}`}
            ref={linksRef}
            onScroll={updateNavScroll}
          >
            {NAV_ITEMS.map(item => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `sn-link${isActive ? ' active' : ''}`}
                title={item.label}
              >
                <Icon name={NAV_ICONS[item.key]} size={17} />
                {!collapsed && <span>{item.label}</span>}
              </NavLink>
            ))}
          </div>
          {navScroll.right && (
            <button className="sn-scroll-btn" onClick={() => scrollNav(1)} title="Scroll right" aria-label="Scroll right">
              <Icon name="chevronRight" size={16} />
            </button>
          )}
        </div>

        <div className="sn-right">
          <ThemeToggle className="sn-theme-toggle" />
          <div ref={panelRef} style={{ position: 'relative' }}>
            <button className="sn-bell" onClick={() => { setShowNotif(p => !p); if (!showNotif) fetchNotifications(); }} title="Notifications">
              <Icon name="bell" size={19} />
              {notifCount > 0 && <span className="sn-badge">{notifCount > 99 ? '99+' : notifCount}</span>}
            </button>

            {showNotif && (
              <div className="sn-notif-panel">
                <div className="sn-notif-head">
                  <h4>Notifications</h4>
                  {notifCount > 0 && (
                    <button className="btn btn-ghost btn-sm" onClick={markAllRead}>
                      Mark all read
                    </button>
                  )}
                </div>
                <div className="sn-notif-list">
                  {warnings.length > 0 && (
                    <div className="sn-notif-section">
                      {warnings.slice(0, 10).map((w, i) => (
                        <div key={w._id || `w${i}`} className="sn-notif-item warning" onClick={() => openDetail({ ...w, isRead: true })}>
                          <div className="sn-notif-icon"><Icon name="megaphone" size={16} /></div>
                          <div className="sn-notif-body">
                            <p style={{ whiteSpace: 'pre-wrap' }}>{w.message || w.content || 'Warning issued'}</p>
                            <small>{w.createdAt ? new Date(w.createdAt).toLocaleString() : ''}</small>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {notifications.length === 0 && warnings.length === 0 && (
                    <div className="sn-notif-empty">No notifications yet</div>
                  )}
                  {notifications.slice(0, 20).map((n, i) => (
                    <div
                      key={n._id || i}
                      className={`sn-notif-item${n.isRead ? '' : ' unread'}`}
                      onClick={() => openDetail(n)}
                    >
                      <div className="sn-notif-icon"><Icon name={getIcon(n.type)} size={16} /></div>
                      <div className="sn-notif-body">
                        <p style={{ fontWeight: n.isRead ? 400 : 600, whiteSpace: 'pre-wrap' }}>{n.title || n.content || n.message || n.text || 'Notification'}</p>
                        {n.content && n.title ? <small>{n.content}</small> : null}
                        <small style={{ display: 'block' }}>{n.createdAt ? new Date(n.createdAt).toLocaleString() : ''}</small>
                      </div>
                    </div>
                  ))}
                </div>
                <button className="btn btn-ghost btn-sm sn-notif-more" onClick={() => { setShowNotif(false); navigate('/student/notifications'); }}>
                  View all notifications <Icon name="chevronRight" size={14} />
                </button>
              </div>
            )}
          </div>

          <div className="sn-user">
            <span className="sn-online" />
            <span>{fullName}</span>
          </div>

<LogoutButton className="sn-signout" size={17} />
        </div>
      </nav>

      {detailNotif && (
        <div className="sn-fullscreen" onClick={() => setDetailNotif(null)}>
          <div className="sn-fs-card glass" onClick={e => e.stopPropagation()}>
            <button className="sn-fs-close" onClick={() => setDetailNotif(null)}>✕</button>
            <h3 style={{ marginBottom: 8, fontFamily: 'IBM Plex Sans' }}>{detailNotif.title || 'Notification'}</h3>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 16 }}>
              {detailNotif.createdAt ? new Date(detailNotif.createdAt).toLocaleString() : ''}
            </p>
            {hasMediaUrl(detailNotif.content || detailNotif.message) ? (() => {
              const url = extractUrl(detailNotif.content || detailNotif.message);
              if (url && isImage(url)) {
                return <img src={url} alt="" style={{ width: '100%', borderRadius: 10, marginBottom: 12 }} />;
              }
              if (url) {
                return <video src={url} controls style={{ width: '100%', borderRadius: 10, marginBottom: 12 }} />;
              }
              return null;
            })() : null}
            <p style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
              {detailNotif.content || detailNotif.message || detailNotif.text || 'No content available.'}
            </p>
            {extractUrl(detailNotif.content || detailNotif.message) && !hasMediaUrl(detailNotif.content || detailNotif.message) ? (
              <a className="sn-dl-card" href={extractUrl(detailNotif.content || detailNotif.message)} target="_blank" rel="noopener noreferrer">
                <Icon name="export" size={16} /> Download Attachment
              </a>
            ) : null}
          </div>
        </div>
      )}

      <div className="sn-wrap">
        <div className="container">
          {children}
        </div>
      </div>
    </>
  );
}
