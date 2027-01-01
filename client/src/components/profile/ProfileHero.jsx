import { useState } from 'react';
import Icon from '../Icon';
import './profilePremium.css';

export default function ProfileHero({
  kicker = 'Account profile',
  name,
  handle,
  image,
  initials,
  bio,
  chips = [],
  actions
}) {
  const [copied, setCopied] = useState(false);

  const copyHandle = async () => {
    if (!handle) return;
    try {
      await navigator.clipboard.writeText(handle);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="pf-hero">
      <div className="pf-hero-bg" aria-hidden="true">
        <span className="pf-hero-grid" />
        <span className="pf-orb pf-orb-a" />
        <span className="pf-orb pf-orb-b" />
      </div>

      <div className="pf-hero-inner">
        <div className="pf-avatar" aria-hidden="true">
          <div className="pf-avatar-inner">
            {image ? <img src={image} alt="" /> : <span>{initials || '?'}</span>}
          </div>
          <span className="pf-avatar-dot" />
        </div>

        <div className="pf-identity">
          <span className="pf-kicker"><span className="pf-kicker-dot" />{kicker}</span>
          <h1 className="pf-name">{name || 'Account'}</h1>
          <div className="pf-handle-row">
            <span className="pf-handle">@{handle || 'account'}</span>
            {handle && (
              <button
                type="button"
                className="pf-copy-btn"
                onClick={copyHandle}
                aria-label="Copy username"
              >
                <Icon name={copied ? 'check' : 'copy'} size={12} />
                {copied ? 'Copied' : 'Copy'}
              </button>
            )}
          </div>
          {bio && <p className="pf-bio">{bio}</p>}
          {chips.length > 0 && (
            <div className="pf-chips">
              {chips.filter(Boolean).map((chip, index) => (
                <span
                  key={`${chip.label}-${index}`}
                  className={`pf-chip${chip.tone ? ` is-${chip.tone}` : ''}`}
                >
                  {chip.icon && <Icon name={chip.icon} size={13} />}
                  {chip.label}
                </span>
              ))}
            </div>
          )}
        </div>

        {actions && <div className="pf-hero-actions">{actions}</div>}
      </div>
    </section>
  );
}
