import { themes, useTheme } from '../state/theme';

export function ThemeSelector() {
  const { theme, setTheme } = useTheme();

  return (
    <label className="weather-theme-selector flex items-center gap-2 text-xs font-medium text-ink/70">
      <span>Theme</span>
      <select
        value={theme}
        onChange={(event) => {
          const selected = themes.find((item) => item.id === event.target.value);
          if (selected) setTheme(selected.id);
        }}
        className="rounded-lg border border-line/15 bg-white/[0.08] px-3 py-2 text-sm text-ink hover:bg-white/[0.14]"
      >
        {themes.map((item) => (
          <option key={item.id} value={item.id} className="bg-slate-700 text-ink">
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );
}
