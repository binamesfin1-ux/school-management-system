import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api';
import Icon from './Icon';

// Live unread-count bell. Clicking navigates to the fullscreen notification
// center page. Polls lightly so the badge stays fresh without hammering the API
// (a single interval, cleared on unmount — no duplicate fetchers).
export default function NotificationBell({ isAdmin, isParent, to, className = '', style }) {
  const navigate = useNavigate();
  const [count, setCount] = useState(0);
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    const endpoint = isAdmin ? '/notifications/admin' : isParent ? '/notifications/parent' : '/notifications';
    const fetchCount = async () => {
      try {
        const res = await api.get(`${endpoint}?limit=50`, { silent: true });
        setCount(res.data.unreadCount ?? 0);
      } catch { /* ignore */ }
    };
    fetchCount();
    const iv = setInterval(fetchCount, 30000);
    return () => clearInterval(iv);
  }, [isAdmin, isParent]);

  return (
    <button
      className={className || 'sn-bell'}
      style={style}
      onClick={() => navigate(to)}
      title="Notifications"
      aria-label="Notifications"
    >
      <Icon name="bell" size={19} />
      {count > 0 && <span className="sn-badge">{count > 99 ? '99+' : count}</span>}
    </button>
  );
}
