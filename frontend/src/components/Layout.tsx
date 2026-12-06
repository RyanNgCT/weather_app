import { Sidebar } from './Sidebar';
import { Hero } from './Hero';

export function Layout() {
  return (
    <div className="flex min-h-screen w-full flex-col md:h-full md:flex-row">
      <Sidebar />
      <Hero />
    </div>
  );
}
