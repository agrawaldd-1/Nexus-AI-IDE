import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  File,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { desktopApi } from '../../services/desktop-api.js';
import { useAppStore } from '../../stores/app-store.js';
import { useWorkspaceStore } from '../../stores/workspace-store.js';
import { MonacoEditorView } from '../editor/MonacoEditorView.jsx';

function TreeNode({
  entry,
  depth,
  activePath,
  refreshTick,
  onSelectFile,
  onRename,
  onDelete,
  onNewFileIn,
  onNewDirIn,
}) {
  const [expanded, setExpanded] = useState(false);
  const [children, setChildren] = useState([]);
  const [loading, setLoading] = useState(false);

  const loadChildren = async () => {
    setLoading(true);
    try {
      const res = await desktopApi.fsListDirectory(entry.path);
      setChildren(res.entries ?? []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (expanded && entry.isDirectory) {
      loadChildren();
    }
  }, [refreshTick]);

  const toggle = async () => {
    if (!entry.isDirectory) {
      onSelectFile(entry.path);
      return;
    }
    const next = !expanded;
    setExpanded(next);
    if (next) await loadChildren();
  };

  return (
    <div>
      <div
        className={`group flex items-center justify-between rounded px-1.5 py-1 text-xs cursor-pointer ${
          activePath === entry.path
            ? 'bg-[var(--nexus-elevated)] text-[var(--nexus-accent)]'
            : 'hover:bg-[var(--nexus-elevated)]/60'
        } ${entry.isIgnored ? 'opacity-55' : ''}`}
        style={{ paddingLeft: `${depth * 12 + 6}px` }}
        onClick={toggle}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {entry.isDirectory ? (
            expanded ? (
              <ChevronDown size={13} className="shrink-0 text-[var(--nexus-muted)]" />
            ) : (
              <ChevronRight size={13} className="shrink-0 text-[var(--nexus-muted)]" />
            )
          ) : (
            <File size={13} className="shrink-0 text-[var(--nexus-muted)]" />
          )}
          <span className="truncate">{entry.name}</span>
          {entry.isSecret && (
            <span className="rounded bg-[#EF4444]/20 px-1 text-[9px] text-[#EF4444]">
              restricted
            </span>
          )}
        </span>

        <span
          className="hidden shrink-0 items-center gap-1 group-hover:flex"
          onClick={(e) => e.stopPropagation()}
        >
          {entry.isDirectory && (
            <>
              <button
                type="button"
                title="New file here"
                onClick={() => onNewFileIn(entry.path)}
                className="rounded p-0.5 hover:bg-[var(--nexus-bg)]"
              >
                <FilePlus2 size={12} />
              </button>
              <button
                type="button"
                title="New folder here"
                onClick={() => onNewDirIn(entry.path)}
                className="rounded p-0.5 hover:bg-[var(--nexus-bg)]"
              >
                <FolderPlus size={12} />
              </button>
            </>
          )}
          <button
            type="button"
            title="Rename"
            onClick={() => onRename(entry)}
            className="rounded p-0.5 hover:bg-[var(--nexus-bg)]"
          >
            <Pencil size={12} />
          </button>
          <button
            type="button"
            title="Delete"
            onClick={() => onDelete(entry)}
            className="rounded p-0.5 hover:bg-[#EF4444]/20 hover:text-[#EF4444]"
          >
            <Trash2 size={12} />
          </button>
        </span>
      </div>
      {expanded && entry.isDirectory && (
        <div>
          {loading ? (
            <div className="py-1 text-[11px] text-[var(--nexus-muted)]" style={{ paddingLeft: `${(depth + 1) * 12 + 12}px` }}>
              Loading...
            </div>
          ) : children.length === 0 ? (
            <div className="py-1 text-[11px] text-[var(--nexus-muted)]" style={{ paddingLeft: `${(depth + 1) * 12 + 12}px` }}>
              (empty)
            </div>
          ) : (
            children.map((child) => (
              <TreeNode
                key={child.path}
                entry={child}
                depth={depth + 1}
                activePath={activePath}
                refreshTick={refreshTick}
                onSelectFile={onSelectFile}
                onRename={onRename}
                onDelete={onDelete}
                onNewFileIn={onNewFileIn}
                onNewDirIn={onNewDirIn}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function WorkspacePage() {
  const { settings } = useAppStore();
  const {
    activeWorkspace,
    openTabs,
    activeTabPath,
    diffView,
    sidebarMode,
    gitStatus,
    cursorPos,
    pendingClosePrompt,
    workspaceError,
    treeRefreshTick,
    setSidebarMode,
    setCursorPos,
    clearError,
    openWorkspaceDialog,
    createEmptyProject,
    openFile,
    setActiveTab,
    updateTabContent,
    saveTab,
    saveAllTabs,
    reloadTabFromDisk,
    requestCloseTab,
    requestCloseOtherTabs,
    requestCloseAllTabs,
    resolvePendingClose,
    openDiff,
    closeDiff,
    refreshGitStatus,
  } = useWorkspaceStore();

  const [rootEntries, setRootEntries] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMode, setSearchMode] = useState('content');
  const [searchResults, setSearchResults] = useState([]);
  const [modalAction, setModalAction] = useState(null);
  const [modalInput, setModalInput] = useState('');
  const [newProjectName, setNewProjectName] = useState('');

  const loadRoot = async () => {
    if (!activeWorkspace) return;
    const res = await desktopApi.fsListDirectory('.');
    setRootEntries(res.entries ?? []);
  };

  useEffect(() => {
    loadRoot();
  }, [activeWorkspace?.id, treeRefreshTick]);

  const activeTab = openTabs.find((t) => t.path === activeTabPath) ?? null;

  const runSearch = async (e) => {
    e?.preventDefault();
    if (!searchQuery.trim()) {
      setSearchResults([]);
      return;
    }
    const res = await desktopApi.fsSearchWorkspace(searchQuery, searchMode);
    setSearchResults(res.results ?? []);
  };

  const submitModal = async (e) => {
    e?.preventDefault();
    if (!modalAction) return;
    try {
      if (modalAction.type === 'new-file') {
        const rel = modalAction.parentDir ? `${modalAction.parentDir}/${modalInput}` : modalInput;
        const created = await desktopApi.fsCreateTextFile(rel, '');
        await loadRoot();
        await openFile(created.path);
      } else if (modalAction.type === 'new-dir') {
        const rel = modalAction.parentDir ? `${modalAction.parentDir}/${modalInput}` : modalInput;
        await desktopApi.fsCreateDirectory(rel);
        await loadRoot();
      } else if (modalAction.type === 'rename') {
        const parts = modalAction.entry.path.split('/');
        parts[parts.length - 1] = modalInput;
        await desktopApi.fsRenameEntry(modalAction.entry.path, parts.join('/'));
        await loadRoot();
      } else if (modalAction.type === 'delete') {
        await desktopApi.fsDeleteEntry(modalAction.entry.path, true);
        await loadRoot();
      }
      await refreshGitStatus();
      setModalAction(null);
      setModalInput('');
    } catch (err) {
      alert(err?.message ?? 'Operation failed');
    }
  };

  if (!activeWorkspace) {
    return (
      <div className="mx-auto max-w-xl rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <FolderOpen size={20} className="text-[var(--nexus-accent)]" />
          <h1 className="text-base font-semibold">Open or Create a Local Workspace</h1>
        </div>
        <p className="text-xs text-[var(--nexus-muted)]">
          Select an existing project folder or create a new empty directory. Nexus never runs
          project scripts automatically when opening a folder.
        </p>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => openWorkspaceDialog()}
            className="rounded bg-[var(--nexus-accent)] px-3.5 py-2 text-xs font-semibold text-[#10151E] hover:opacity-90"
          >
            Open Existing Folder
          </button>
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder="New folder name..."
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              className="rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2.5 py-1.5 text-xs"
            />
            <button
              type="button"
              disabled={!newProjectName.trim()}
              onClick={() => createEmptyProject(newProjectName)}
              className="rounded border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] px-3 py-1.5 text-xs font-medium hover:border-[var(--nexus-accent)] disabled:opacity-50"
            >
              Create Empty Project
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="-m-5 flex h-[calc(100%+2.5rem)] min-h-0">
      {/* Left Workspace Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--nexus-border)] bg-[var(--nexus-panel)]">
        <div className="flex border-b border-[var(--nexus-border)] text-[11px] font-medium">
          {[
            { id: 'explorer', label: 'Explorer', icon: Folder },
            { id: 'search', label: 'Search', icon: Search },
            { id: 'changes', label: 'Changes', icon: GitBranch },
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setSidebarMode(tab.id);
                  if (tab.id === 'changes') refreshGitStatus();
                }}
                className={`flex flex-1 items-center justify-center gap-1 py-2 border-b-2 ${
                  sidebarMode === tab.id
                    ? 'border-[var(--nexus-accent)] text-[var(--nexus-accent)]'
                    : 'border-transparent text-[var(--nexus-muted)] hover:text-[var(--nexus-text)]'
                }`}
              >
                <Icon size={12} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {sidebarMode === 'explorer' && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between border-b border-[var(--nexus-border)] px-2.5 py-1.5 text-[11px]">
              <span className="truncate font-semibold uppercase tracking-wide text-[var(--nexus-muted)]">
                {activeWorkspace.name}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title="New File"
                  onClick={() => {
                    setModalInput('');
                    setModalAction({ type: 'new-file', parentDir: '' });
                  }}
                  className="rounded p-1 hover:bg-[var(--nexus-elevated)]"
                >
                  <FilePlus2 size={13} />
                </button>
                <button
                  type="button"
                  title="New Folder"
                  onClick={() => {
                    setModalInput('');
                    setModalAction({ type: 'new-dir', parentDir: '' });
                  }}
                  className="rounded p-1 hover:bg-[var(--nexus-elevated)]"
                >
                  <FolderPlus size={13} />
                </button>
                <button
                  type="button"
                  title="Refresh"
                  onClick={loadRoot}
                  className="rounded p-1 hover:bg-[var(--nexus-elevated)]"
                >
                  <RefreshCw size={13} />
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {rootEntries.map((entry) => (
                <TreeNode
                  key={entry.path}
                  entry={entry}
                  depth={0}
                  activePath={activeTabPath}
                  refreshTick={treeRefreshTick}
                  onSelectFile={(p) => openFile(p)}
                  onNewFileIn={(dir) => {
                    setModalInput('');
                    setModalAction({ type: 'new-file', parentDir: dir });
                  }}
                  onNewDirIn={(dir) => {
                    setModalInput('');
                    setModalAction({ type: 'new-dir', parentDir: dir });
                  }}
                  onRename={(e) => {
                    setModalInput(e.name);
                    setModalAction({ type: 'rename', entry: e });
                  }}
                  onDelete={(e) => {
                    setModalAction({ type: 'delete', entry: e });
                  }}
                />
              ))}
            </div>
          </div>
        )}

        {sidebarMode === 'search' && (
          <div className="flex min-h-0 flex-1 flex-col p-2 space-y-2">
            <form onSubmit={runSearch} className="space-y-1.5">
              <div className="flex gap-1">
                <input
                  type="text"
                  placeholder={searchMode === 'files' ? 'Search file names...' : 'Search file contents...'}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="min-w-0 flex-1 rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2 py-1 text-xs"
                />
                <button
                  type="submit"
                  className="rounded bg-[var(--nexus-accent)] px-2 py-1 text-xs font-semibold text-[#10151E]"
                >
                  Go
                </button>
              </div>
              <div className="flex gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSearchMode('content')}
                  className={searchMode === 'content' ? 'text-[var(--nexus-accent)] font-semibold' : 'text-[var(--nexus-muted)]'}
                >
                  Content
                </button>
                <button
                  type="button"
                  onClick={() => setSearchMode('files')}
                  className={searchMode === 'files' ? 'text-[var(--nexus-accent)] font-semibold' : 'text-[var(--nexus-muted)]'}
                >
                  Files
                </button>
              </div>
            </form>
            <div className="min-h-0 flex-1 overflow-y-auto space-y-1">
              {searchResults.map((r, i) => (
                <button
                  key={`${r.path}-${r.line ?? 0}-${i}`}
                  type="button"
                  onClick={() => openFile(r.path)}
                  className="block w-full rounded px-2 py-1 text-left text-[11px] hover:bg-[var(--nexus-elevated)]"
                >
                  <div className="truncate font-mono text-[var(--nexus-accent)]">
                    {r.path}{r.line ? `:${r.line}` : ''}
                  </div>
                  {r.preview && <div className="truncate text-[var(--nexus-muted)]">{r.preview}</div>}
                </button>
              ))}
            </div>
          </div>
        )}

        {sidebarMode === 'changes' && (
          <div className="flex min-h-0 flex-1 flex-col p-2 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-mono text-[var(--nexus-muted)]">
                {gitStatus.isGitRepo ? `Branch: ${gitStatus.branch}` : 'Not a Git repository'}
              </span>
              <button
                type="button"
                onClick={refreshGitStatus}
                className="rounded p-1 hover:bg-[var(--nexus-elevated)]"
                title="Refresh Git status"
              >
                <RefreshCw size={12} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto space-y-1">
              {(gitStatus.changes ?? []).length === 0 ? (
                <p className="text-[11px] text-[var(--nexus-muted)]">No local changes detected.</p>
              ) : (
                gitStatus.changes.map((c) => (
                  <button
                    key={c.path}
                    type="button"
                    onClick={() => openDiff(c.path)}
                    className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-[11px] hover:bg-[var(--nexus-elevated)]"
                  >
                    <span className="truncate font-mono">{c.path}</span>
                    <span className="ml-2 shrink-0 rounded bg-[var(--nexus-elevated)] px-1 text-[10px] text-[var(--nexus-accent)]">
                      {c.status}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </aside>

      {/* Center Editor Area */}
      <div className="flex min-w-0 flex-1 flex-col bg-[var(--nexus-bg)]">
        {workspaceError && (
          <div className="flex items-center justify-between border-b border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-1.5 text-xs text-[#EF4444]">
            <span>{workspaceError}</span>
            <button type="button" onClick={clearError}>
              <X size={13} />
            </button>
          </div>
        )}

        {/* Tab Bar */}
        <div className="flex items-center justify-between border-b border-[var(--nexus-border)] bg-[var(--nexus-panel)]">
          <div className="flex min-w-0 flex-1 overflow-x-auto">
            {openTabs.map((t) => (
              <div
                key={t.path}
                onClick={() => setActiveTab(t.path)}
                className={`flex shrink-0 cursor-pointer items-center gap-2 border-r border-[var(--nexus-border)] px-3 py-1.5 text-xs ${
                  activeTabPath === t.path && !diffView
                    ? 'bg-[var(--nexus-bg)] text-[var(--nexus-accent)] border-t-2 border-t-[var(--nexus-accent)]'
                    : 'text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)]/40'
                }`}
              >
                <FileCode2 size={13} />
                <span>{t.name}</span>
                {t.dirty && <span className="h-2 w-2 rounded-full bg-[#F59E0B]" title="Unsaved changes" />}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    requestCloseTab(t.path);
                  }}
                  className="rounded p-0.5 hover:bg-[var(--nexus-elevated)]"
                  aria-label={`Close ${t.name}`}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
            {diffView && (
              <div className="flex shrink-0 items-center gap-2 border-r border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-3 py-1.5 text-xs text-[var(--nexus-supervisor)]">
                <span>Diff: {diffView.path}</span>
                <button type="button" onClick={closeDiff}>
                  <X size={11} />
                </button>
              </div>
            )}
          </div>

          {openTabs.length > 0 && (
            <div className="flex shrink-0 items-center gap-1 px-2 text-[11px]">
              {activeTab?.dirty && (
                <button
                  type="button"
                  onClick={() => saveTab(activeTab.path)}
                  className="flex items-center gap-1 rounded bg-[var(--nexus-accent)] px-2 py-0.5 font-semibold text-[#10151E]"
                >
                  <Save size={11} /> Save
                </button>
              )}
              <button
                type="button"
                onClick={saveAllTabs}
                className="rounded px-2 py-0.5 text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)]"
              >
                Save All
              </button>
              {activeTab && openTabs.length > 1 && (
                <button
                  type="button"
                  onClick={() => requestCloseOtherTabs(activeTab.path)}
                  className="rounded px-2 py-0.5 text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)]"
                >
                  Close Others
                </button>
              )}
              <button
                type="button"
                onClick={requestCloseAllTabs}
                className="rounded px-2 py-0.5 text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)]"
              >
                Close All
              </button>
            </div>
          )}
        </div>

        {/* External Conflict Banner */}
        {activeTab?.conflict && !diffView && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-2 text-xs">
            <span>
              External modification detected for <strong>{activeTab.path}</strong>. Choose how to proceed:
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => reloadTabFromDisk(activeTab.path)}
                className="rounded border border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-2 py-1 hover:border-[var(--nexus-accent)]"
              >
                Reload Disk Content
              </button>
              <button
                type="button"
                onClick={() => saveTab(activeTab.path, { force: true })}
                className="rounded bg-[#F59E0B] px-2 py-1 font-semibold text-[#10151E]"
              >
                Overwrite With Editor
              </button>
            </div>
          </div>
        )}

        {/* Monaco Surface */}
        <div className="min-h-0 flex-1">
          {activeTab || diffView ? (
            <MonacoEditorView
              tab={activeTab}
              diffView={diffView}
              theme={settings.theme}
              fontSize={settings.fontSize}
              tabSize={settings.tabSize ?? 2}
              wordWrap={settings.wordWrap ?? 'off'}
              onChange={(p, val) => updateTabContent(p, val)}
              onSave={(p) => saveTab(p)}
              onCursorChange={setCursorPos}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-[var(--nexus-muted)]">
              Select a file from the Explorer to begin editing.
            </div>
          )}
        </div>

        {activeTab && !diffView && (
          <div className="flex items-center justify-between border-t border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-3 py-1 text-[11px] text-[var(--nexus-muted)]">
            <span className="font-mono">{activeTab.path}</span>
            <span className="font-mono">
              Ln {cursorPos.lineNumber}, Col {cursorPos.column} | {activeTab.language}
            </span>
          </div>
        )}
      </div>

      {/* Unsaved Changes Modal */}
      {pendingClosePrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div className="w-96 rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-4">
            <h2 className="text-sm font-semibold">Unsaved Changes</h2>
            <p className="text-xs text-[var(--nexus-muted)]">
              One or more modified tabs have unsaved changes. Save before closing?
            </p>
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => resolvePendingClose('cancel')}
                className="rounded border border-[var(--nexus-border)] px-3 py-1.5"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => resolvePendingClose('discard')}
                className="rounded border border-[#EF4444]/40 px-3 py-1.5 text-[#EF4444]"
              >
                Discard
              </button>
              <button
                type="button"
                onClick={() => resolvePendingClose('save')}
                className="rounded bg-[var(--nexus-accent)] px-3 py-1.5 font-semibold text-[#10151E]"
              >
                Save &amp; Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create / Rename / Delete Modal */}
      {modalAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <form
            onSubmit={submitModal}
            className="w-96 rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-3"
          >
            <h2 className="text-sm font-semibold capitalize">
              {modalAction.type.replace('-', ' ')}
            </h2>
            {modalAction.type === 'delete' ? (
              <p className="text-xs text-[var(--nexus-muted)]">
                Confirm deletion of <code className="font-mono">{modalAction.entry.path}</code>?
                (Sent to OS Recycle Bin where supported.)
              </p>
            ) : (
              <input
                type="text"
                autoFocus
                required
                value={modalInput}
                onChange={(e) => setModalInput(e.target.value)}
                placeholder="Enter name..."
                className="w-full rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2.5 py-1.5 text-xs"
              />
            )}
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setModalAction(null)}
                className="rounded border border-[var(--nexus-border)] px-3 py-1.5"
              >
                Cancel
              </button>
              <button
                type="submit"
                className={`rounded px-3 py-1.5 font-semibold ${
                  modalAction.type === 'delete'
                    ? 'bg-[#EF4444] text-white'
                    : 'bg-[var(--nexus-accent)] text-[#10151E]'
                }`}
              >
                Confirm
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
