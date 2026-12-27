import React, { useEffect, useState } from 'react';
import { GitBranch, History, Minus, Plus, RefreshCw, RotateCcw, Save } from 'lucide-react';
import { desktopApi } from '../services/desktop-api.js';

export function SourceControlPanel({ activeWorkspace, openTabs = [], onOpenDiff, onRestored }) {
  const [status, setStatus] = useState({ isGitRepo: false, branch: null, staged: [], unstaged: [], untracked: [] });
  const [commits, setCommits] = useState([]);
  const [checkpoints, setCheckpoints] = useState([]);
  const [commitMsg, setCommitMsg] = useState('');
  const [restorePreview, setRestorePreview] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    if (!activeWorkspace) return;
    try {
      const [st, hist, chks] = await Promise.all([
        desktopApi.getGitDetailedStatus(),
        desktopApi.getGitHistory(10),
        desktopApi.listCheckpoints(activeWorkspace.id),
      ]);
      setStatus(st);
      setCommits(hist.commits ?? []);
      setCheckpoints(chks.checkpoints ?? []);
    } catch (err) {
      setError(err?.message || 'Failed to load Source Control state.');
    }
  };

  useEffect(() => {
    refresh();
  }, [activeWorkspace?.id]);

  const handleStage = async (relPath) => {
    setBusy(true);
    setError('');
    try {
      const st = await desktopApi.gitStage([relPath]);
      setStatus(st);
    } catch (err) {
      setError(err?.message || 'Stage failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnstage = async (relPath) => {
    setBusy(true);
    setError('');
    try {
      const st = await desktopApi.gitUnstage([relPath]);
      setStatus(st);
    } catch (err) {
      setError(err?.message || 'Unstage failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async (e) => {
    e.preventDefault();
    if (!commitMsg.trim()) return;
    setBusy(true);
    setError('');
    try {
      await desktopApi.gitCommit(commitMsg.trim());
      setCommitMsg('');
      await refresh();
    } catch (err) {
      setError(err?.message || 'Commit failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCheckpoint = async () => {
    setBusy(true);
    setError('');
    try {
      await desktopApi.checkpointCreate({ type: 'manual', label: `Manual checkpoint (${new Date().toLocaleTimeString()})` });
      await refresh();
    } catch (err) {
      setError(err?.message || 'Checkpoint creation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewRestore = async (checkpointId) => {
    setBusy(true);
    setError('');
    try {
      const unsavedPaths = openTabs.filter((t) => t.dirty).map((t) => t.path);
      const prev = await desktopApi.checkpointPreviewRestore(checkpointId, unsavedPaths);
      setRestorePreview(prev);
    } catch (err) {
      setError(err?.message || 'Preview failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyRestore = async () => {
    if (!restorePreview) return;
    setBusy(true);
    setError('');
    try {
      const unsavedPaths = openTabs.filter((t) => t.dirty).map((t) => t.path);
      await desktopApi.checkpointRestore({
        checkpointId: restorePreview.checkpointId,
        unsavedPaths,
      });
      setRestorePreview(null);
      await refresh();
      onRestored?.();
    } catch (err) {
      setError(err?.message || 'Restore failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="source-control-panel" className="flex min-h-0 flex-1 flex-col p-2 space-y-2.5 text-[11px] overflow-y-auto">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1 font-mono text-[var(--nexus-muted)]">
          <GitBranch size={12} className="text-[var(--nexus-accent)]" />
          {status.isGitRepo ? status.branch : 'No Git repo'}
        </span>
        <div className="flex items-center gap-1">
          {!status.isGitRepo && activeWorkspace && (
            <button
              type="button"
              onClick={() => desktopApi.gitInit().then(refresh)}
              className="rounded bg-[var(--nexus-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--nexus-accent)]"
            >
              Init Git
            </button>
          )}
          <button type="button" onClick={refresh} className="rounded p-1 hover:bg-[var(--nexus-elevated)]" title="Refresh">
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      {error && <div className="rounded bg-red-500/10 p-1.5 text-[10px] text-red-300">{error}</div>}

      {status.isGitRepo && (
        <form onSubmit={handleCommit} className="space-y-1.5">
          <input
            type="text"
            value={commitMsg}
            onChange={(e) => setCommitMsg(e.target.value)}
            placeholder="Local commit message..."
            className="w-full rounded border border-[var(--nexus-border)] bg-[#0E151E] px-2 py-1 text-[11px]"
          />
          <button
            type="submit"
            disabled={busy || !commitMsg.trim() || status.staged.length === 0}
            className="w-full rounded bg-[var(--nexus-accent)] py-1 text-[11px] font-semibold text-[#081217] disabled:opacity-50"
          >
            Commit Staged ({status.staged.length})
          </button>
        </form>
      )}

      {/* Staged */}
      {status.staged.length > 0 && (
        <div className="space-y-1">
          <div className="text-[10px] font-semibold uppercase text-[var(--nexus-muted)]">Staged Changes</div>
          {status.staged.map((c) => (
            <div key={`st-${c.path}`} className="flex items-center justify-between rounded px-1.5 py-0.5 hover:bg-[var(--nexus-elevated)]">
              <button type="button" onClick={() => onOpenDiff?.(c.path)} className="truncate font-mono text-left">
                {c.path}
              </button>
              <button type="button" onClick={() => handleUnstage(c.path)} title="Unstage" className="p-0.5 text-[var(--nexus-muted)] hover:text-amber-300">
                <Minus size={11} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Unstaged & Untracked */}
      {(status.unstaged.length > 0 || status.untracked.length > 0) && (
        <div className="space-y-1">
          <div className="text-[10px] font-semibold uppercase text-[var(--nexus-muted)]">Changes</div>
          {[...status.unstaged, ...status.untracked].map((c) => (
            <div key={`un-${c.path}`} className="flex items-center justify-between rounded px-1.5 py-0.5 hover:bg-[var(--nexus-elevated)]">
              <button type="button" onClick={() => onOpenDiff?.(c.path)} className="truncate font-mono text-left">
                {c.path}
              </button>
              <button type="button" onClick={() => handleStage(c.path)} title="Stage" className="p-0.5 text-[var(--nexus-muted)] hover:text-[var(--nexus-accent)]">
                <Plus size={11} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Local Checkpoints */}
      <div className="border-t border-[var(--nexus-border)] pt-2 space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase text-[var(--nexus-muted)]">
            <History size={11} />
            Local Checkpoints ({checkpoints.length})
          </span>
          <button
            type="button"
            data-testid="create-checkpoint-btn"
            disabled={busy || !activeWorkspace}
            onClick={handleCreateCheckpoint}
            className="inline-flex items-center gap-1 rounded bg-[var(--nexus-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--nexus-accent)] hover:opacity-90"
          >
            <Save size={10} />
            Save
          </button>
        </div>

        {checkpoints.slice(0, 8).map((chk) => (
          <div key={chk.checkpointId} className="flex items-center justify-between rounded border border-[var(--nexus-border)] bg-[#0E151E] px-2 py-1">
            <div className="min-w-0">
              <div className="truncate font-medium text-[#F1F5F9]">{chk.label}</div>
              <div className="font-mono text-[9px] text-[var(--nexus-muted)]">{chk.checkpointId}</div>
            </div>
            <button
              type="button"
              data-testid={`preview-restore-${chk.checkpointId}`}
              onClick={() => handlePreviewRestore(chk.checkpointId)}
              className="ml-2 shrink-0 rounded bg-[var(--nexus-elevated)] p-1 text-[var(--nexus-accent)] hover:opacity-90"
              title="Preview Restore"
            >
              <RotateCcw size={11} />
            </button>
          </div>
        ))}
      </div>

      {restorePreview && (
        <div data-testid="restore-preview-card" className="rounded border border-amber-500/40 bg-amber-500/10 p-2 space-y-1.5">
          <div className="font-semibold text-amber-200">Restore Preview: {restorePreview.label}</div>
          <div className="text-[10px] text-slate-200">
            Will restore: {restorePreview.filesToChange.length} file(s) · Preserved unrelated: {restorePreview.unrelatedUserChanges.length}
          </div>
          {restorePreview.unsavedEditorConflicts.length > 0 && (
            <div className="text-[10px] text-red-300">
              Unsaved conflicts: {restorePreview.unsavedEditorConflicts.join(', ')}
            </div>
          )}
          <div className="flex gap-1.5">
            <button
              type="button"
              data-testid="confirm-restore-btn"
              disabled={!restorePreview.canAutoRestore || busy}
              onClick={handleApplyRestore}
              className="rounded bg-amber-400 px-2 py-0.5 text-[10px] font-semibold text-[#081217] disabled:opacity-50"
            >
              Confirm Restore
            </button>
            <button
              type="button"
              onClick={() => setRestorePreview(null)}
              className="rounded border border-[var(--nexus-border)] px-2 py-0.5 text-[10px]"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Recent Commits */}
      {commits.length > 0 && (
        <div className="border-t border-[var(--nexus-border)] pt-2 space-y-1">
          <div className="text-[10px] font-semibold uppercase text-[var(--nexus-muted)]">Recent Commits</div>
          {commits.slice(0, 5).map((c) => (
            <div key={c.sha} className="truncate text-[10px] text-[var(--nexus-muted)]">
              <span className="font-mono text-[var(--nexus-accent)]">{c.shortSha}</span> {c.subject}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
