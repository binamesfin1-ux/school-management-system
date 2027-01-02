import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { assetUrl } from '../../api';
import Icon from '../Icon';
import BrandMark from '../BrandMark';
import ThemeToggle from '../ThemeToggle';
import LogoutButton from '../LogoutButton';
import NotificationTray from './NotificationTray';
import SiteFooter from '../SiteFooter';
import './shell.css';

const ROLE_LABELS = {
  admin: 'Director',
  director: 'Director',
  academics: 'Academic coordinator',
  registrar: 'Registrar',
  cafeteria_manager: 'Cafeteria manager',
  homeroom_teacher: 'Homeroom teacher',
  subject_teacher: 'Subject teacher',
  student: 'Student',
  parent: 'Parent',
  superadmin: 'Platform owner'
};

const RAIL_KEY = 'eduos.shell.rail';

function initials(session) {
  const a = (session?.first_name || session?.username || '').trim();
  const b = (session?.last_name || '').trim();
  return ((a[0] || '') + (b[0] || (a[1] || ''))).toUpperCase() || '?';
}

function displayName(session) {
  const name = [session?.first_name, session?.last_name].filter(Boolean).join(' ').trim();
  return name || session?.full_name || session?.username || 'Account';
}

// The photo the account set on its Profile page, or the initials fallback.
function Avatar({ session, size }) {
  const style = size ? { width: size, height: size, flexBasis: size } : undefined;
  if (session?.profile_image) {
    return <img className="shell-avatar shell-avatar-img" src={session.profile_image} alt="" style={style} />;
  }
  return <span className="shell-avatar" style={style}>{session ? initials(session) : '?'}</span>;
}

/**
 * One navigation shell for every portal.
 *
 * The sidebar, the top bar, the account block and the responsive drawer are
 * shared; a workspace only passes in its link groups, its label and where its
 * notification center lives. That is what keeps a director, a teacher, a
 * parent, a student and the platform owner looking at the same product.
 *
 * `groups` items take absolute `to` paths so the active state and the context
 * label in the top bar resolve the same way in every workspace.
 */
export default function AppShell({
  workspace,
  groups = [],
  logo,
  accent,
  badge = null,
  notification = null,
  accountLinks = [],
  className = '',
  footer = true,
  children
}) {
  const { session } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [rail, setRail] = useState(() => {
    try { return localStorage.getItem(RAIL_KEY) === '1'; } catch { return false; }
  });
  const [drawer, setDrawer] = useState(false);
  // The account chip in the top bar is a menu (item 6): photo, name and the
  // few links every portal shares, so Profile is one click from anywhere.
  const [accountMenu, setAccountMenu] = useState(false);
  const accountRef = useRef(null);

  useEffect(() => {
    try { localStorage.setItem(RAIL_KEY, rail ? '1' : '0'); } catch { /* private mode */ }
  }, [rail]);

  // Route changes close the phone drawer, and Escape does too, so nobody is
  // ever left staring at a menu that covers the page they just opened.
  useEffect(() => { setDrawer(false); }, [location.pathname]);
  // The account menu closes on navigation, on Escape, and on a click outside —
  // the same contract as the phone drawer, so it can never be left stranded.
  useEffect(() => { setAccountMenu(false); }, [location.pathname]);
  useEffect(() => {
    if (!accountMenu) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setAccountMenu(false); };
    const onClick = (e) => {
      if (accountRef.current && !accountRef.current.contains(e.target) && !e.target.closest?.('.ui-modal')) setAccountMenu(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [accountMenu]);
  useEffect(() => {
    if (!drawer) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setDrawer(false); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [drawer]);

  const flat = useMemo(() => groups.flatMap((g) => g.items.map((item) => ({ ...item, group: g.label }))), [groups]);

  // Section label for the top bar: the group the active link belongs to.
  // Pages render their own page title, so repeating it here would only double
  // the heading; a deep route with no matching link simply shows the workspace.
  const section = useMemo(() => {
    const path = location.pathname;
    let hit = null;
    for (const item of flat) {
      if (item.to === path) { hit = item; break; }
      if (path.startsWith(`${item.to}/`) && (!hit || item.to.length > hit.to.length)) hit = item;
    }
    return hit ? hit.group : '';
  }, [flat, location.pathname]);

  // AI workspaces are a single focused screen: the page fills the viewport and
  // only the chat thread scrolls, so the marketing footer is left off.
  const isAiWorkspace = /\/(tutor|ai-tools|bnexus)\/?$/.test(location.pathname);
  const style = accent ? { '--shell-accent': accent } : undefined;
  const rootClass = ['shell', rail ? 'is-rail' : '', drawer ? 'drawer-open' : '', className].filter(Boolean).join(' ');
  const content = children !== undefined ? children : <Outlet />;

  const name = session ? displayName(session) : '';
  const roleLabel = ROLE_LABELS[session?.role] || session?.portal || '';

  // Settings belongs to the director and the academic coordinator. They own
  // different parts of it, and the server still enforces each part, but both
  // need a direct route to the workspace they can change.
  const canOpenSettings = ['admin', 'director', 'academics'].includes(session?.role);
  const settingsPath = session?.role === 'academics' ? '/academics/settings' : '/admin/settings';
  const logoSrc = logo ? assetUrl(logo) : '';

  return (
    <div className={rootClass} style={style}>
      <aside className="shell-sidebar" aria-label="Main navigation">
        <div className="shell-brand">
          <span className="shell-mark">
            {logoSrc ? <img src={logoSrc} alt="" /> : <BrandMark fill />}
          </span>
          <span className="shell-brand-text">
            <strong>EduOS One</strong>
            <small>{workspace}</small>
          </span>
          <button
            type="button"
            className="shell-rail-toggle"
            onClick={() => setRail((r) => !r)}
            title={rail ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <Icon name={rail ? 'chevronRight' : 'chevronLeft'} size={15} />
          </button>
        </div>

        <nav className="shell-nav">
          {groups.map((group) => (
            <div className="shell-group" key={group.label}>
              <span className="shell-group-label">{group.label}</span>
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => `shell-link${isActive ? ' active' : ''}`}
                  title={item.label}
                >
                  <span className="shell-link-icon">
                    {item.avatar ? <Avatar session={session} size={22} /> : <Icon name={item.icon} size={18} />}
                  </span>
                  <span>{item.label}</span>
                  {item.external && <span className="shell-link-external"><Icon name="export" size={13} /></span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      {drawer && <div className="shell-scrim" onClick={() => setDrawer(false)} aria-hidden="true" />}

      <div className="shell-main">
        <header className="shell-topbar">
          <button
            type="button"
            className="shell-burger"
            onClick={() => setDrawer(true)}
            aria-label="Open navigation"
          >
            <Icon name="menu" size={19} />
          </button>

          <div className="shell-context">
            <strong>{workspace}</strong>
            {section && <span>{section}</span>}
          </div>

          <div className="shell-actions">
            {badge}
            {notification && (
              <NotificationTray
                endpoint={notification.endpoint}
                markEndpoint={notification.markEndpoint}
                to={notification.to}
                linkBase={notification.linkBase}
              />
            )}
            <ThemeToggle className="shell-icon-btn" />
            <div className="shell-chip-wrap" ref={accountRef}>
              <button
                type="button"
                className="shell-chip"
                onClick={() => setAccountMenu((m) => !m)}
                aria-haspopup="menu"
                aria-expanded={accountMenu}
                aria-label="Account menu"
              >
                <Avatar session={session} />
                <span className="shell-chip-meta">
                  <strong>{name}</strong>
                  <small>{roleLabel}</small>
                </span>
                <span className="shell-chip-caret"><Icon name="chevronDown" size={14} /></span>
              </button>
              {accountMenu && (
                <div className="shell-account-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="shell-account-head"
                    onClick={() => { setAccountMenu(false); navigate(`/${location.pathname.split('/')[1]}/profile`); }}
                  >
                    <Avatar session={session} size={40} />
                    <div className="shell-account-id">
                      <strong>{name}</strong>
                      <small>{roleLabel}</small>
                    </div>
                  </button>
                  {canOpenSettings && (
                    <button
                      type="button"
                      role="menuitem"
                      className="shell-account-item"
                      onClick={() => { setAccountMenu(false); navigate(settingsPath); }}
                    >
                      <Icon name="settings" size={15} /> Settings
                    </button>
                  )}
                  {/* Workspace-specific shortcuts (e.g. the owner's Platform
                      settings and Security screens) sit in the same menu, so
                      they behave exactly like the shared items above. */}
                  {accountLinks.map((link) => (
                    <button
                      key={link.to}
                      type="button"
                      role="menuitem"
                      className="shell-account-item"
                      onClick={() => { setAccountMenu(false); navigate(link.to); }}
                    >
                      <Icon name={link.icon} size={15} /> {link.label}
                    </button>
                  ))}
                  <div className="shell-account-sep" />
                  <LogoutButton className="shell-account-item shell-account-signout" size={15} />
                </div>
              )}
            </div>
          </div>
        </header>

        <main className={`shell-content${isAiWorkspace ? ' shell-content-ai' : ''}`}>{content}</main>
        {footer && !isAiWorkspace && <SiteFooter variant="app" workspace={workspace} />}
      </div>
    </div>
  );
}
