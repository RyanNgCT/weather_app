import { createContext, useContext, useEffect, useState } from 'react';
import type { ProviderProps } from '../types';

export const themes = [
  { id: 'apple', name: 'Apple' },
  { id: 'cloud-nine', name: 'Cloud Nine' },
  { id: 'midnight-observatory', name: 'Midnight Observatory' },
  { id: 'tropical-modern', name: 'Tropical Modern' },
  { id: 'aurora-glass', name: 'Aurora Glass' },
  { id: 'coastal-calm', name: 'Coastal Calm' },
  { id: 'radar-room', name: 'Radar Room' },
  { id: 'soft-clay', name: 'Soft Clay' },
  { id: 'metro-weather', name: 'Metro Weather' },
] as const;
export type ThemeId = (typeof themes)[number]['id'];

const DEFAULT_THEME: ThemeId = 'apple';
const STORAGE_KEY = 'weather-starter.theme';

function readTheme(): ThemeId {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return themes.find((theme) => theme.id === saved)?.id ?? DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

const ThemeContext = createContext<{
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
} | null>(null);

export function ThemeProvider({ children }: ProviderProps) {
  const [theme, setTheme] = useState<ThemeId>(readTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // The theme remains usable when browser storage is unavailable.
    }
  }, [theme]);

  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used inside ThemeProvider');
  return context;
}
