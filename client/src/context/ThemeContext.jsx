import { createContext, useContext, useEffect, useMemo, useState, useCallback } from 'react';

const STORAGE_KEY = 'eduos.theme';
const ThemeContext = createContext(null);

function readStoredSetting() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  } catch { /* private mode / storage disabled */ }
  return 'system';
}

function systemTheme() {
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

// 'system' is a real setting, not just an initial guess: the app keeps tracking
// the OS while it is selected, and stops the moment the user picks explicitly.
function resolve(setting) {
  return setting === 'system' ? systemTheme() : setting;
}

export function ThemeProvider({ children }) {
  const [setting, setSetting] = useState(readStoredSetting);
  const [theme, setTheme] = useState(() => resolve(readStoredSetting()));

  // The attribute drives every CSS variable, so this single write is what flips
  // the entire app between light and dark. No state is set here.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, setting); } catch { /* ignore */ }
  }, [setting]);

  // Follow the OS only while the user has not chosen explicitly. The state
  // update lives in the event handler, not in the effect body.
  useEffect(() => {
    if (setting !== 'system' || typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => setTheme(mq.matches ? 'light' : 'dark');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [setting]);

  const toggleTheme = useCallback(() => {
    setSetting((prev) => (resolve(prev) === 'dark' ? 'light' : 'dark'));
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const value = useMemo(
    () => ({ theme, setting, setTheme: setSetting, toggleTheme }),
    [theme, setting, toggleTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside a ThemeProvider');
  return ctx;
}