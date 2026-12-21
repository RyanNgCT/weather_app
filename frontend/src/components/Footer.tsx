import type { ReactNode } from 'react';
import { logInteraction } from '../api';
import { GitHubIcon } from './icons';

export function Footer({ children }: { children?: ReactNode }) {
  return (
    <footer className="mt-2 flex flex-col items-center gap-3 pb-8 text-xs text-ink/55">
      {children}
      <a
        href="https://github.com/RyanNgCT/weather_app"
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => logInteraction('repository_link_clicked')}
        className="inline-flex items-center gap-1.5 rounded text-ink/85 underline decoration-ink/40 underline-offset-4 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink/85"
      >
        <GitHubIcon />
        View source on GitHub
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </footer>
  );
}
