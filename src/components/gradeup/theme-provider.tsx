'use client';

import { createContext, useCallback, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';

export type GradeUpTheme = 'light' | 'dark' | 'system';
type ResolvedTheme = 'light' | 'dark';

type ThemeContextValue = {
  theme: GradeUpTheme;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: string) => void;
};

const STORAGE_KEY = 'theme';
const THEME_CHANGE_EVENT = 'gradeup-theme-change';
const ThemeContext = createContext<ThemeContextValue>({
  theme: 'light',
  resolvedTheme: 'light',
  setTheme: () => undefined,
});

function isTheme(value: string | null): value is GradeUpTheme {
  return value === 'light' || value === 'dark' || value === 'system';
}

function readTheme(): GradeUpTheme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isTheme(stored) ? stored : 'light';
  } catch {
    return 'light';
  }
}

function readSystemTheme(): ResolvedTheme {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function subscribeTheme(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
  };
}

function subscribeSystemTheme(onChange: () => void): () => void {
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener('change', onChange);
  return () => media?.removeEventListener('change', onChange);
}

function applyTheme(theme: ResolvedTheme): void {
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  root.classList.add(theme);
  root.style.colorScheme = theme;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  // useSyncExternalStore gives the server and first client render the same
  // fallback, then safely restores the saved preference after hydration.
  const theme = useSyncExternalStore<GradeUpTheme>(subscribeTheme, readTheme, () => 'light');
  const systemTheme = useSyncExternalStore<ResolvedTheme>(subscribeSystemTheme, readSystemTheme, () => 'light');
  const resolvedTheme = theme === 'system' ? systemTheme : theme;

  const setTheme = useCallback((requestedTheme: string) => {
    const nextTheme: GradeUpTheme = isTheme(requestedTheme) ? requestedTheme : 'light';
    try {
      localStorage.setItem(STORAGE_KEY, nextTheme);
    } catch {
      // Le thème reste appliqué pour cette session si le stockage est indisponible.
    }
    applyTheme(nextTheme === 'system' ? readSystemTheme() : nextTheme);
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  }, []);

  useEffect(() => {
    applyTheme(resolvedTheme);
  }, [resolvedTheme]);

  return (
    <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
