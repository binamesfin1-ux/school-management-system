import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAuth } from '../context/AuthContext';
import { getAppLoadingCount, subscribeAppLoading } from '../utils/appLoading';
import './AppLoadingIndicator.css';

const SHOW_DELAY_MS = 140;
const HIDE_DELAY_MS = 220;

// Small, unobtrusive loading indicator pinned to the corner of the app. It is
// driven by foreground API work, lazy route loading and initial auth restore;
// background polling opts out so it never flickers on a timer.
export default function AppLoadingIndicator() {
  const count = useSyncExternalStore(subscribeAppLoading, getAppLoadingCount, () => 0);
  const { loading: authLoading } = useAuth();
  const active = count > 0 || authLoading === true;
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = setTimeout(
      () => setVisible(active),
      active ? SHOW_DELAY_MS : HIDE_DELAY_MS
    );
    return () => clearTimeout(timer);
  }, [active]);

  return (
    <div
      className={`app-loading-dock${visible ? ' is-visible' : ''}`}
      role="status"
      aria-live="polite"
      aria-hidden={!visible}
      aria-label="Loading"
    >
      <span className="app-loading-orbit" aria-hidden="true">
        <span className="app-loading-core" />
      </span>
      <span className="app-loading-label" aria-hidden="true">
        Loading
        <span className="app-loading-dots">
          <i /><i /><i />
        </span>
      </span>
    </div>
  );
}
