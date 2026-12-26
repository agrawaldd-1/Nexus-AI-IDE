import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  ExternalLink,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { desktopApi } from '../../services/desktop-api.js';
import { useAppStore } from '../../stores/app-store.js';

function statusBadge(status) {
  if (status === 'connected' || status === 'ready') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
        <CheckCircle2 className="h-3 w-3" />
        Connected
      </span>
    );
  }
  if (status === 'disconnected' || status === 'auth_required') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
        <KeyRound className="h-3 w-3" />
        Disconnected
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-700/70 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
      <AlertCircle className="h-3 w-3" />
      Unavailable
    </span>
  );
}

export function ProvidersPage() {
  const { providers, settings, updateSettings, refreshProviders } = useAppStore();
  const [busyId, setBusyId] = useState(null);
  const [actionMsg, setActionMsg] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [chatgptModels, setChatgptModels] = useState([]);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const loadDetailed = async () => {
    setErrorMsg(null);
    try {
      const updated = await refreshProviders(true);
      const chatgpt = updated.find((p) => p.id === 'chatgpt');
      if (chatgpt?.connectionStatus === 'connected') {
        try {
          const res = await desktopApi.listProviderModels('chatgpt');
          setChatgptModels(res?.models ?? []);
        } catch {
          setChatgptModels([]);
        }
      }
    } catch (err) {
      setErrorMsg(err?.message ?? 'Failed to refresh provider status.');
    }
  };

  useEffect(() => {
    loadDetailed();
  }, []);

  const handleConnect = async (providerId) => {
    setBusyId(providerId);
    setActionMsg(null);
    setErrorMsg(null);
    try {
      await desktopApi.connectProvider(providerId);
      await loadDetailed();
      setActionMsg(`Connected ${providerId} using official subscription authentication.`);
    } catch (err) {
      setErrorMsg(err?.message ?? `Failed to connect ${providerId}.`);
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (providerId) => {
    setBusyId(providerId);
    setActionMsg(null);
    setErrorMsg(null);
    try {
      await desktopApi.disconnectProvider(providerId);
      setConfirmDisconnect(false);
      setChatgptModels([]);
      await loadDetailed();
      setActionMsg(`Disconnected ${providerId} session.`);
    } catch (err) {
      setErrorMsg(err?.message ?? `Failed to disconnect ${providerId}.`);
    } finally {
      setBusyId(null);
    }
  };

  const handleSelectSupervisor = async (supervisorId) => {
    setErrorMsg(null);
    setActionMsg(null);
    try {
      await updateSettings({ defaultSupervisor: supervisorId });
      setActionMsg(`Active Supervisor set to ${supervisorId.toUpperCase()}.`);
    } catch (err) {
      setErrorMsg(err?.message ?? 'Failed to update Supervisor.');
    }
  };

  const chatgpt = providers.find((p) => p.id === 'chatgpt');
  const antigravity = providers.find((p) => p.id === 'antigravity');
  const gemini = providers.find((p) => p.id === 'gemini');
  const claude = providers.find((p) => p.id === 'claude');

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4">
        <div>
          <h1 className="text-sm font-semibold text-[#F1F5F9]">AI Account Connections &amp; Supervisor</h1>
          <p className="mt-1 text-xs text-[var(--nexus-muted)]">
            Official subscription-backed providers only. Paid API billing fallback is disabled.
          </p>
        </div>
        <button
          type="button"
          onClick={loadDetailed}
          className="inline-flex items-center gap-1.5 rounded border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] px-3 py-1.5 text-xs text-[#F1F5F9] hover:border-[var(--nexus-accent)]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh Status &amp; Usage
        </button>
      </div>

      {actionMsg && (
        <div className="rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {actionMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Selectable Supervisor Section */}
      <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
              Primary Supervisor Selection
            </h2>
            <p className="mt-0.5 text-xs text-[var(--nexus-muted)]">
              Only genuinely validated and connected providers can serve as the active Supervisor.
            </p>
          </div>
          <span className="rounded bg-[#202A38] px-2.5 py-1 text-[11px] font-medium text-violet-300">
            Active: {String(settings.defaultSupervisor || 'chatgpt').toUpperCase()}
          </span>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          {[chatgpt, gemini, claude].filter(Boolean).map((p) => {
            const isSelected = settings.defaultSupervisor === p.id;
            const selectable = p.id === 'chatgpt' && p.connectionStatus === 'connected';
            return (
              <div
                key={p.id}
                className={`rounded-lg border p-3 transition ${
                  isSelected
                    ? 'border-[var(--nexus-accent)] bg-[#14232E]'
                    : 'border-[var(--nexus-border)] bg-[var(--nexus-bg)]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#F1F5F9]">{p.name}</span>
                  {statusBadge(p.connectionStatus)}
                </div>
                <p className="mt-1.5 text-[11px] text-[var(--nexus-muted)]">
                  {p.reason || 'Validated official Sign in with ChatGPT subscription adapter.'}
                </p>
                <div className="mt-3">
                  <button
                    type="button"
                    disabled={!selectable || isSelected}
                    onClick={() => handleSelectSupervisor(p.id)}
                    className={`w-full rounded px-2.5 py-1.5 text-xs font-medium ${
                      isSelected
                        ? 'bg-[var(--nexus-accent)]/20 text-[var(--nexus-accent)]'
                        : selectable
                          ? 'bg-[var(--nexus-accent)] text-[#0A1017] hover:opacity-90'
                          : 'cursor-not-allowed bg-slate-800 text-slate-500'
                    }`}
                  >
                    {isSelected
                      ? 'Active Supervisor'
                      : selectable
                        ? 'Set as Supervisor'
                        : 'Requires Official Validation'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* ChatGPT Details */}
      {chatgpt && (
        <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-violet-300" />
              <h2 className="text-sm font-semibold text-[#F1F5F9]">ChatGPT (Supervisor)</h2>
              {statusBadge(chatgpt.connectionStatus)}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busyId === 'chatgpt'}
                onClick={() => handleConnect('chatgpt')}
                className="inline-flex items-center gap-1.5 rounded bg-[var(--nexus-accent)] px-3 py-1.5 text-xs font-medium text-[#0A1017] hover:opacity-90 disabled:opacity-50"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {chatgpt.connectionStatus === 'connected' ? 'Reauthenticate' : 'Connect ChatGPT'}
              </button>
              {chatgpt.connectionStatus === 'connected' && !confirmDisconnect && (
                <button
                  type="button"
                  onClick={() => setConfirmDisconnect(true)}
                  className="inline-flex items-center gap-1.5 rounded border border-red-500/40 px-3 py-1.5 text-xs text-red-300 hover:bg-red-500/10"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Disconnect
                </button>
              )}
              {confirmDisconnect && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyId === 'chatgpt'}
                    onClick={() => handleDisconnect('chatgpt')}
                    className="rounded bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-500"
                  >
                    Confirm Disconnect
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDisconnect(false)}
                    className="rounded border border-[var(--nexus-border)] px-2.5 py-1 text-xs text-[var(--nexus-muted)]"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="grid gap-3 text-xs sm:grid-cols-2">
            <div className="rounded bg-[var(--nexus-bg)] p-3 space-y-1">
              <div className="text-[11px] uppercase text-[var(--nexus-muted)]">Session &amp; Plan</div>
              <div>Auth Method: Official Sign in with ChatGPT (PKCE + DPAPI)</div>
              <div>Plan Type: {chatgpt.planType || 'Subscription (unknown tier)'}</div>
              <div>Usage Reporting: Unknown until response headers/tokens observed</div>
            </div>
            <div className="rounded bg-[var(--nexus-bg)] p-3 space-y-1">
              <div className="text-[11px] uppercase text-[var(--nexus-muted)]">Capabilities</div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {Object.entries(chatgpt.capabilities || {})
                  .filter(([, enabled]) => Boolean(enabled))
                  .map(([cap]) => (
                    <span
                      key={cap}
                      className="rounded bg-[#202A38] px-2 py-0.5 font-mono text-[10px] text-[#36D2B2]"
                    >
                      {cap}
                    </span>
                  ))}
              </div>
            </div>
          </div>

          {chatgptModels.length > 0 && (
            <div className="rounded bg-[var(--nexus-bg)] p-3">
              <div className="text-[11px] uppercase text-[var(--nexus-muted)] mb-1.5">
                Discovered Eligible Models ({chatgptModels.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {chatgptModels.map((m) => {
                  const id = m.id ?? m.slug ?? m.name;
                  return (
                    <span
                      key={id}
                      className="rounded border border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-2 py-0.5 font-mono text-[11px] text-slate-200"
                    >
                      {id}
                    </span>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Antigravity Fixed Developer Details */}
      {antigravity && (
        <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-[#36D2B2]" />
              <h2 className="text-sm font-semibold text-[#F1F5F9]">Google Antigravity (Fixed Developer Agent)</h2>
              {statusBadge(antigravity.connectionStatus)}
            </div>
            <span className="rounded bg-[#202A38] px-2.5 py-1 text-[11px] font-medium text-[#36D2B2]">
              Role: Fixed Developer (Not a Supervisor)
            </span>
          </div>

          <div className="grid gap-3 text-xs sm:grid-cols-2">
            <div className="rounded bg-[var(--nexus-bg)] p-3 space-y-1">
              <div className="text-[11px] uppercase text-[var(--nexus-muted)]">CLI Detection</div>
              <div>
                Executable:{' '}
                <span className="font-mono text-slate-200">
                  {antigravity.exePath || 'Not detected'}
                </span>
              </div>
              <div>Version: {antigravity.version || 'Unknown'}</div>
              <div>
                Desktop Execution: Disabled in Phase 5 (read-only status; live dispatch in Phase 6)
              </div>
            </div>
            <div className="rounded bg-[var(--nexus-bg)] p-3 space-y-1">
              <div className="text-[11px] uppercase text-[var(--nexus-muted)]">
                Supported Quota &amp; Setup
              </div>
              {antigravity.usage?.rawSummary ? (
                <pre className="max-h-24 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-slate-300">
                  {antigravity.usage.rawSummary}
                </pre>
              ) : (
                <div className="text-[var(--nexus-muted)]">
                  Click &quot;Refresh Status &amp; Usage&quot; to query official `agy.exe agent status`. Sign in inside the unmodified Antigravity app.
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Deferred Providers */}
      <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4">
        <div className="flex items-center gap-2 mb-2">
          <Cpu className="h-4 w-4 text-slate-400" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
            Deferred Supervisor Integrations
          </h2>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 text-xs">
          {[gemini, claude].filter(Boolean).map((p) => (
            <div key={p.id} className="rounded bg-[var(--nexus-bg)] p-3 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#F1F5F9]">{p.name}</span>
                {statusBadge(p.connectionStatus)}
              </div>
              <p className="text-[var(--nexus-muted)]">{p.reason}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
