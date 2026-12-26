import React, { useEffect } from 'react';
import { AppShell } from './layouts/AppShell.jsx';
import { useAppStore } from './stores/app-store.js';
import { desktopApi } from './services/desktop-api.js';
import { HomePage } from './pages/HomePage.jsx';
import { AgentControlPage } from './pages/AgentControlPage.jsx';
import { ProjectPlanPage } from './pages/ProjectPlanPage.jsx';
import { SettingsPage } from './pages/SettingsPage.jsx';
import { ApprovalsPage } from './pages/ApprovalsPage.jsx';
import { PreviewPage } from './pages/PreviewPage.jsx';

export function App() {
  const { activeNav, loading, error, bootstrap, pushEvent } = useAppStore();

  useEffect(() => {
    bootstrap();
    if (!desktopApi.isAvailable()) return undefined;
    const unsubscribe = desktopApi.subscribeEvents((evt) => {
      pushEvent(evt);
    });
    return () => unsubscribe();
  }, [bootstrap, pushEvent]);

  const renderPage = () => {
    if (loading) {
      return <div className="text-xs text-[var(--nexus-muted)]">Loading Nexus AI IDE...</div>;
    }
    if (error) {
      return (
        <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-4 text-xs text-[#EF4444]">
          {error}
        </div>
      );
    }

    switch (activeNav) {
      case 'home':
        return <HomePage />;
      case 'agent-control':
        return <AgentControlPage />;
      case 'project-plan':
        return <ProjectPlanPage />;
      case 'settings':
        return <SettingsPage />;
      case 'approvals':
        return <ApprovalsPage />;
      case 'workspace':
        return (
          <PreviewPage
            title="Workspace & Code Editor"
            phase="Phase 4"
            description="Local folder explorer, Monaco multi-tab editing, search, and read-only Git diff will be enabled in Phase 4."
          />
        );
      case 'discussion':
        return (
          <PreviewPage
            title="Supervisor AI Discussion"
            phase="Phase 5"
            description="Streaming multi-provider Supervisor discussion and workspace context attachments will be enabled in Phase 5."
          />
        );
      case 'automation':
        return (
          <PreviewPage
            title="Autonomous Orchestration"
            phase="Phase 8"
            description="Full desktop autonomous orchestration controls are scheduled for Phase 8."
          />
        );
      default:
        return <HomePage />;
    }
  };

  return <AppShell>{renderPage()}</AppShell>;
}
