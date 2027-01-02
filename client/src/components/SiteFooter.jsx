import { Link } from 'react-router-dom';
import BrandMark from './BrandMark';
import './site-footer.css';

const YEAR = new Date().getFullYear();

const PUBLIC_LINKS = [
  { to: '/welcome', label: 'Overview' },
  { to: '/login', label: 'Sign in' },
  { to: '/register', label: 'Register' },
  { to: '/developer', label: 'Developer' }
];

const APP_LINKS = [
  { to: '/welcome', label: 'Overview' },
  { to: '/developer', label: 'Developer' }
];

/**
 * Product footer shared by every screen outside the five public landing
 * sections. It stays deliberately small: identity, ownership, a direct support
 * address and the handful of routes that are useful from any page.
 */
export default function SiteFooter({ variant = 'app', workspace = '', className = '' }) {
  const links = variant === 'app' ? APP_LINKS : PUBLIC_LINKS;
  const classes = ['site-footer', `site-footer-${variant}`, className].filter(Boolean).join(' ');

  return (
    <footer className={classes} role="contentinfo">
      <div className="site-footer-inner">
        <div className="site-footer-brand">
          <Link to="/welcome" className="site-footer-logo" aria-label="EduOS One home">
            <BrandMark size={18} />
            <span>EduOS One</span>
          </Link>
          <span className="site-footer-copy">
            © {YEAR} EduOS One{workspace ? ` · ${workspace}` : ''}
          </span>
        </div>

        <nav className="site-footer-links" aria-label="Footer">
          {links.map((link) => (
            <Link key={link.to} to={link.to}>{link.label}</Link>
          ))}
          <a href="mailto:binamesfin1@gmail.com">Support</a>
        </nav>
      </div>
      <div className="site-footer-fineprint">
        <span>Created by Biniam Mesfin · Nejo, Oromia, Ethiopia</span>
        <span>Built with React, Node.js and MongoDB</span>
      </div>
    </footer>
  );
}
