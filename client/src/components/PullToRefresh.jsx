import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  PULL_THRESHOLD,
  isEditableTarget,
  isPullToRefreshAllowed,
  pullDistance
} from '../utils/pullToRefresh';
import { getActiveExamPath } from '../utils/examShell';
import './PullToRefresh.css';

function hasScrolledAncestor(target) {
  let el = target && target.nodeType === 1 ? target : null;
  while (el && el !== document.body && el !== document.documentElement) {
    if (typeof window.getComputedStyle === 'function') {
      const overflowY = window.getComputedStyle(el).overflowY;
      if ((overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay')
        && el.scrollHeight > el.clientHeight + 1 && el.scrollTop > 0) {
        return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

function canStart(target) {
  if (isEditableTarget(target)) return false;
  if (target && typeof target.closest === 'function'
    && target.closest('.shell-sidebar, .shell-topbar')) return false;
  if (window.scrollY > 0 || document.documentElement.scrollTop > 0 || document.body.scrollTop > 0) {
    return false;
  }
  return !hasScrolledAncestor(target);
}

// Pull-to-refresh for touch devices, including the future Android APK WebView.
// Every page can be refreshed by pulling down from the top, except an open exam
// sheet (and whenever the active-exam lock is held).
export default function PullToRefresh({ onRefresh }) {
  const location = useLocation();
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const startYRef = useRef(0);
  const distanceRef = useRef(0);
  const activeRef = useRef(false);
  const refreshingRef = useRef(false);
  const timerRef = useRef(null);
  const allowed = isPullToRefreshAllowed(location.pathname) && !getActiveExamPath();

  useEffect(() => {
    if (!allowed) {
      activeRef.current = false;
      distanceRef.current = 0;
      if (typeof setPull === 'function') setPull(0);
      return undefined;
    }

    const reset = () => {
      activeRef.current = false;
      distanceRef.current = 0;
      setPull(0);
    };

    const onStart = (event) => {
      if (refreshingRef.current || event.touches.length !== 1) return;
      if (!canStart(event.target)) return;
      activeRef.current = true;
      startYRef.current = event.touches[0].clientY;
      distanceRef.current = 0;
    };

    const onMove = (event) => {
      if (!activeRef.current || refreshingRef.current || event.touches.length !== 1) return;
      const dy = event.touches[0].clientY - startYRef.current;
      if (dy <= 0) {
        if (distanceRef.current) {
          distanceRef.current = 0;
          setPull(0);
        }
        return;
      }
      if (window.scrollY > 0) {
        reset();
        return;
      }
      const distance = pullDistance(dy);
      if (distance <= 0) return;
      distanceRef.current = distance;
      setPull(distance);
      if (event.cancelable) event.preventDefault();
    };

    const onEnd = () => {
      if (!activeRef.current) return;
      const shouldRefresh = distanceRef.current >= PULL_THRESHOLD;
      activeRef.current = false;
      distanceRef.current = 0;
      setPull(0);
      if (!shouldRefresh || refreshingRef.current) return;
      refreshingRef.current = true;
      setRefreshing(true);
      timerRef.current = setTimeout(() => {
        if (typeof onRefresh === 'function') onRefresh();
        else window.location.reload();
      }, 180);
    };

    document.addEventListener('touchstart', onStart, { passive: true });
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd, { passive: true });
    document.addEventListener('touchcancel', reset, { passive: true });
    return () => {
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      document.removeEventListener('touchcancel', reset);
    };
  }, [allowed, onRefresh]);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  if (!allowed) return null;

  const ready = pull >= PULL_THRESHOLD;
  const visible = pull > 0 || refreshing;
  const progress = Math.min(pull / PULL_THRESHOLD, 1);

  return (
    <div
      className={`pull-refresh${visible ? ' is-visible' : ''}${refreshing ? ' is-refreshing' : ''}${ready ? ' is-ready' : ''}`}
      style={{ '--pull-offset': `${refreshing ? 0 : Math.min(pull, 80)}px`, '--pull-progress': progress }}
      role="status"
      aria-live="polite"
      aria-hidden={!visible}
    >
      <span className="pull-refresh-icon" aria-hidden={refreshing}>
        {refreshing ? <span className="spinner" /> : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 5v14" />
            <path d="M19 12l-7 7-7-7" />
          </svg>
        )}
      </span>
      <span className="pull-refresh-label">
        {refreshing ? 'Refreshing…' : ready ? 'Release to refresh' : 'Pull to refresh'}
      </span>
    </div>
  );
}
