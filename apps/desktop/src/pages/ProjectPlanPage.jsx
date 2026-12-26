import React, { useState } from 'react';
import { CheckCircle2, Clock, Lock, Shield, Sparkles } from 'lucide-react';
import { useAppStore } from '../stores/app-store.js';

const MILESTONES = [
  {
    id: '01',
    title: 'Phase 0–1: Subscription Integration POC',
    summary: 'Official Sign in with ChatGPT (PKCE + DPAPI) and unmodified Antigravity CLI.',
    status: 'Verified',
    criteria: [
      'DPAPI-encrypted SIWC session & JWKS verification',
      'Live ChatGPT model discovery & streaming inference',
      'Antigravity CLI detection, bounded file creation & cancellation',
    ],
  },
  {
    id: '02',
    title: 'Phase 2: Autonomous Dual-Agent Orchestration',
    summary: 'Bounded Supervisor-to-Developer loop with deterministic verification gates.',
    status: 'Verified',
    criteria: [
      '2 sequential tasks completed with automated correction loop',
      'Fail-closed Git evidence collector & safe local checkpoints',
      'JSONL run journal & crash-safe state recovery',
    ],
  },
  {
    id: '03',
    title: 'Phase 3–4: Desktop Shell, Express & Monaco Editor',
    summary: 'Hardened Electron window, loopback Express API, local workspace & multi-tab Monaco.',
    status: 'Verified',
    criteria: [
      'nodeIntegration: false, contextIsolation: true, sandbox: true',
      '127.0.0.1 Express server with x-nexus-auth & SSE event hub',
      'Lazy File Explorer, conflict detection, Chokidar watcher, search & Git diff',
    ],
  },
  {
    id: '04',
    title: 'Phase 5: Multi-Provider Connections & Discussion',
    summary: 'Selectable Supervisor UI, discovered models, Workspace Context & streaming chat.',
    status: 'Verified',
    criteria: [
      'Read-only Discussion mode with SafeMarkdown & image/file guards',
      'Live ChatGPT streaming + relaunch conversation recovery verified',
      'Gemini & Claude honestly marked Unavailable until validated',
    ],
  },
  {
    id: '05',
    title: 'Phase 6: Desktop Task Dispatch & Orchestration',
    summary: 'Connect AutonomousOrchestrator to Agent Control with explicit approval gates.',
    status: 'Scheduled',
    criteria: [
      'Explicit approval before developer writes or verification commands',
      'Live diff, test output, and Windows process-tree cancellation',
    ],
  },
];

export function ProjectPlanPage() {
  const { providers } = useAppStore();
  const [selectedId, setSelectedId] = useState('04');
  const selected = MILESTONES.find((m) => m.id === selectedId) || MILESTONES[0];

  const chatgpt = providers.find((p) => p.id === 'chatgpt');
  const antigravity = providers.find((p) => p.id === 'antigravity');

  return (
    <div className="mx-auto max-w-6xl grid gap-5 lg:grid-cols-12">
      {/* Left: Project Brief */}
      <aside className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 lg:col-span-3 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-[#F1F5F9]">Nexus AI IDE</h2>
          <p className="text-[11px] text-[var(--nexus-muted)]">Project planning &amp; roadmap</p>
        </div>

        <div className="rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3 text-xs space-y-2">
          <div className="font-semibold text-[var(--nexus-accent)]">Project brief</div>
          <p className="text-[11px] leading-relaxed text-[var(--nexus-muted)]">
            Local-first, subscription-powered multi-agent desktop IDE pairing selectable Supervisors
            (ChatGPT, Gemini, Claude) with Google Antigravity as the fixed Developer Agent.
          </p>
        </div>

        <div className="space-y-2 text-[11px]">
          <div className="flex justify-between">
            <span className="text-[var(--nexus-muted)]">Stack</span>
            <span className="text-[#F1F5F9]">Electron · React · Express</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--nexus-muted)]">Local-first</span>
            <span className="text-emerald-300">Yes (primary)</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--nexus-muted)]">Paid API fallback</span>
            <span className="text-emerald-300">Disabled</span>
          </div>
        </div>
      </aside>

      {/* Center: Milestones & Selected Task Details */}
      <section className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 lg:col-span-6 space-y-3">
        <div>
          <h1 className="text-sm font-semibold text-[#F1F5F9]">Project Plan — Nexus Roadmap</h1>
          <p className="text-[11px] text-[var(--nexus-muted)]">
            Phases 0–5 verified; persisted plan editing &amp; Phase 6 dispatch require owner approval.
          </p>
        </div>

        <div className="space-y-2">
          {MILESTONES.map((m) => {
            const active = m.id === selectedId;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setSelectedId(m.id)}
                className={`flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition ${
                  active
                    ? 'border-[var(--nexus-accent)] bg-[#0E1E24]'
                    : 'border-[var(--nexus-border)] bg-[#0E151E] hover:border-[#2C3B4E]'
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <span className="mt-0.5 font-mono text-xs font-semibold text-[var(--nexus-muted)]">
                    {m.id}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-[#F1F5F9]">{m.title}</div>
                    <div className="truncate text-[11px] text-[var(--nexus-muted)]">{m.summary}</div>
                  </div>
                </div>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                    m.status === 'Verified'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  {m.status === 'Verified' ? <CheckCircle2 size={11} /> : <Clock size={11} />}
                  {m.status}
                </span>
              </button>
            );
          })}
        </div>

        <div className="rounded-xl border border-[var(--nexus-border)] bg-[#0E151E] p-4 space-y-2">
          <div className="text-xs font-semibold text-[#F1F5F9]">
            {selected.id} · Acceptance Criteria
          </div>
          <ul className="space-y-1.5 text-[11px] text-[var(--nexus-muted)]">
            {selected.criteria.map((c) => (
              <li key={c} className="flex items-center gap-2">
                <CheckCircle2
                  size={12}
                  className={
                    selected.status === 'Verified' ? 'text-[var(--nexus-accent)]' : 'text-slate-500'
                  }
                />
                <span>{c}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Right: Run Configuration */}
      <aside className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 lg:col-span-3 space-y-4">
        <div>
          <h2 className="text-xs font-semibold text-[#F1F5F9]">Run configuration</h2>
          <p className="text-[11px] text-[var(--nexus-muted)]">Accounts &amp; safety policy</p>
        </div>

        <div className="space-y-2 text-[11px]">
          <div className="flex items-center justify-between rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] px-3 py-2">
            <span>ChatGPT Plus</span>
            <span className="text-emerald-300">{chatgpt?.connectionStatus ?? 'connected'}</span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] px-3 py-2">
            <span>Antigravity</span>
            <span className="text-emerald-300">{antigravity?.connectionStatus ?? 'connected'}</span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] px-3 py-2 opacity-70">
            <span>Gemini / Claude</span>
            <span className="text-slate-400">unavailable</span>
          </div>
        </div>

        <div className="rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3 text-[11px] space-y-1.5">
          <div className="flex items-center gap-1.5 font-semibold text-[#F1F5F9]">
            <Shield size={13} className="text-[var(--nexus-accent)]" />
            Safety controls
          </div>
          <div className="text-[var(--nexus-muted)]">• Read-only Discussion active</div>
          <div className="text-[var(--nexus-muted)]">• Approval required for writes</div>
          <div className="text-[var(--nexus-muted)]">• Local-only workspace storage</div>
        </div>

        <button
          type="button"
          disabled
          className="flex w-full cursor-not-allowed items-center justify-center gap-1.5 rounded-lg bg-[#1F2B38] px-3 py-2 text-xs font-semibold text-[var(--nexus-muted)]"
          title="Desktop orchestration dispatch activates in Phase 6"
        >
          <Lock size={13} />
          Phase 6 Approval Required
        </button>
      </aside>
    </div>
  );
}
