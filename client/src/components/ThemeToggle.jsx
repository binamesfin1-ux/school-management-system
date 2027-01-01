import { useTheme } from '../context/ThemeContext';
import Icon from './Icon';
import './ThemeToggle.css';

/**
 * Light/dark switch. Renders as a compact icon button by default; pass
 * `variant="segmented"` for the labelled three-way control (light / dark /
 * system) used on settings surfaces.
 */
export default function ThemeToggle({ variant = 'icon', className = '' }) {
  const { theme, setting, setTheme, toggleTheme } = useTheme();

  if (variant === 'segmented') {
    return (
      <div className={`theme-segmented ${className}`} role="group" aria-label="Colour theme">
        {[
          { key: 'light', label: 'Light', icon: 'sun' },
          { key: 'dark', label: 'Dark', icon: 'moon' },
          { key: 'system', label: 'System', icon: 'settings' }
        ].map((opt) => (
          <button
            key={opt.key}
            type="button"
            className={`theme-segment ${setting === opt.key ? 'active' : ''}`}
            aria-pressed={setting === opt.key}
            onClick={() => setTheme(opt.key)}
          >
            <Icon name={opt.icon} size={14} />
            <span>{opt.label}</span>
          </button>
        ))}
      </div>
    );
  }

  const isDark = theme === 'dark';
  return (
    <button
      type="button"
      className={`theme-toggle ${className}`}
      onClick={toggleTheme}
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
    >
      <Icon name={isDark ? 'sun' : 'moon'} size={17} />
    </button>
  );
}