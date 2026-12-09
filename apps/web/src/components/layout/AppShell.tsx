import { useState } from 'react';
import { Outlet } from 'react-router';
import { RealtimeProvider } from '../../realtime/RealtimeProvider';
import { UploadQueuePanel } from '../library/UploadQueuePanel';
import { Header } from './Header';
import { Sidebar } from './Sidebar';

export function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  return (
    <RealtimeProvider>
      <div className="flex h-dvh overflow-hidden">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:shadow"
        >
          Skip to content
        </a>
        <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
        <div className="flex min-w-0 flex-1 flex-col">
          <Header onOpenSidebar={() => setSidebarOpen(true)} />
          <main id="main-content" tabIndex={-1} className="bg-dots flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
            <Outlet />
          </main>
        </div>
        <UploadQueuePanel />
      </div>
    </RealtimeProvider>
  );
}
