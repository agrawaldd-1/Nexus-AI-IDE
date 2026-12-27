import React, { useEffect } from 'react';
import { AppShell } from './layouts/AppShell.jsx';
import { useAppStore } from './stores/app-store.js';
import { desktopApi } from './services/desktop-api.js';
import { HomePage } from './pages/HomePage.jsx';
import { WorkspacePage } from './features/workspace/WorkspacePage.jsx';
import { AgentControlPage } from './pages/AgentControlPage.jsx';
import { ProjectPlanPage } from './pages/ProjectPlanPage.jsx';
import { SettingsPage } from './pages/SettingsPage.jsx';
import { ApprovalsPage } from './pages/ApprovalsPage.jsx';
import { PreviewPage } from './pages/PreviewPage.jsx';
import { DiscussionPage } from './features/chat/DiscussionPage.jsx';
import { useChatStore } from './stores/chat-store.js';
import { useOrchestrationStore } from './stores/orchestration-store.js';
import { useWorkspaceStore } from './stores/workspace-store.js';

export function App() {
  const { activeNav, loading, error, bootstrap, pushEvent } = useAppStore();
  const { loadWorkspaceState, handleWatcherChanges } = useWorkspaceStore();

  useEffect(() => {
    bootstrap().then(() => loadWorkspaceState());
    if (!desktopApi.isAvailable()) return undefined;
    const unsubscribe = desktopApi.subscribeEvents((evt) => {
      pushEvent(evt);
      if (evt?.type === 'WORKSPACE_FILES_CHANGED' && evt?.payload?.changes) {
        handleWatcherChanges(evt.payload.changes);
      }
      if (evt?.type?.startsWith('CHAT_')) {
        useChatStore.getState().handleSseEvent(evt);
      }
      if (evt?.type === 'PROVIDER_STATUS_CHANGED') {
        useAppStore.getState().refreshProviders(false);
      }
      useOrchestrationStore.getState().handleSseEvent(evt);
    });
    return () => unsubscribe();
  }, [bootstrap, pushEvent, loadWorkspaceState, handleWatcherChanges]);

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
      case 'preview':
        return <PreviewPage />;
      case 'settings':
        return <SettingsPage />;
      case 'approvals':
        return <ApprovalsPage />;
      case 'workspace':
        return <WorkspacePage />;
      case 'discussion':
        return <DiscussionPage />;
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
