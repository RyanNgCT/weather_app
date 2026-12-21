import { Sidebar } from './Sidebar';
import { Hero } from './Hero';
import { ThemeSelector } from './ThemeSelector';

export function Layout() {
  return (
    <div className="relative flex min-h-screen w-full flex-col md:h-full">
      <header className="flex shrink-0 justify-end px-4 py-3 md:absolute md:right-0 md:top-0 md:z-10 md:px-6">
        <div className="weather-header-actions flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
          <a href="/docs/" className="weather-docs-link">
            Docs
          </a>
          <ThemeSelector />
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <Sidebar />
        <Hero />
      </div>
    </div>
  );
}
