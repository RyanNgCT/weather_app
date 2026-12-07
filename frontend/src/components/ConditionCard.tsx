import { BoltIcon, CloudIcon, DropletIcon, MoonIcon, SunIcon, WindIcon } from './icons';
import { classifyCondition, type ConditionKind } from './condition';
import { formatTime } from './format';
import type { WeatherSnapshot } from '../types';

interface ConditionCardProps {
  weather: WeatherSnapshot | null | undefined;
}

function ConditionIcon({ kind }: { kind: ConditionKind }) {
  switch (kind) {
    case 'clear-day':
      return <SunIcon className="h-12 w-12 text-amber-300" />;
    case 'clear-night':
      return <MoonIcon className="h-11 w-11 text-slate-200" />;
    case 'partly-cloudy':
      return (
        <div className="relative h-12 w-12">
          <SunIcon className="absolute left-0 top-0 h-8 w-8 text-amber-300" />
          <CloudIcon className="absolute bottom-0 right-0 h-9 w-9 text-ink/90" />
        </div>
      );
    case 'rain':
      return <DropletIcon className="h-12 w-12 text-sky-300" />;
    case 'thunder':
      return <BoltIcon className="h-12 w-12 text-yellow-300" />;
    case 'windy':
      return <WindIcon className="h-12 w-12 text-ink/85" />;
    case 'haze':
    case 'cloudy':
    case 'unknown':
      return <CloudIcon className="h-12 w-12 text-ink/80" />;
  }
}

export function ConditionCard({ weather }: ConditionCardProps) {
  const condition = weather?.condition?.trim() || null;
  const kind = classifyCondition(condition);
  const area = weather?.area;
  const validPeriod = weather?.valid_period_text;
  const observed = formatTime(weather?.observed_at);

  return (
    <section
      aria-label="Current condition"
      className="weather-panel weather-condition flex items-center gap-5 rounded-2xl border border-line/15 bg-white/[0.08] p-4 backdrop-blur-xl"
    >
      <div className="flex h-14 w-14 shrink-0 items-center justify-center" aria-hidden="true">
        <ConditionIcon kind={kind} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink/60">
          2-Hour Forecast
        </div>
        <div className="mt-1 text-2xl font-light leading-tight text-ink/95">
          {condition ?? 'Conditions unavailable'}
        </div>
        <p className="mt-1 text-xs leading-snug text-ink/70">
          {[area, validPeriod].filter(Boolean).join(' · ') || 'Refresh to load the forecast.'}
        </p>
      </div>
      {observed && (
        <div className="shrink-0 self-start text-right text-[11px] text-ink/55">
          Updated
          <br />
          {observed}
        </div>
      )}
    </section>
  );
}
