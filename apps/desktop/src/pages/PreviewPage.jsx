import React, { useEffect, useState } from 'react';
import { Globe, Image as ImageIcon, Monitor, RefreshCw, Smartphone, Tablet } from 'lucide-react';
import { desktopApi } from '../services/desktop-api.js';
import { useWorkspaceStore } from '../stores/workspace-store.js';

const VIEWPORTS = {
  desktop: { label: 'Desktop', width: '100%' },
  tablet: { label: 'Tablet (768px)', width: '768px' },
  mobile: { label: 'Mobile (375px)', width: '375px' },
};

export function PreviewPage() {
  const { activeWorkspace } = useWorkspaceStore();
  const [tab, setTab] = useState('browser');
  const [urlInput, setUrlInput] = useState('http://127.0.0.1:3000');
  const [activeUrl, setActiveUrl] = useState('');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [viewport, setViewport] = useState('desktop');
  const [urlError, setUrlError] = useState('');
  const [assetsData, setAssetsData] = useState({ generation: { available: false, reason: '' }, assets: [] });

  useEffect(() => {
    if (!desktopApi.isAvailable()) return;
    desktopApi
      .apiRequest('GET', '/api/assets')
      .then(setAssetsData)
      .catch(() => {});
  }, [activeWorkspace?.id]);

  const handleLoadUrl = (e) => {
    e.preventDefault();
    setUrlError('');
    try {
      const parsed = new URL(urlInput.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setUrlError('Only http:// or https:// URLs are permitted.');
        return;
      }
      if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
        setUrlError('For security, Browser Preview defaults to local loopback servers (localhost / 127.0.0.1).');
        return;
      }
      setActiveUrl(parsed.toString());
    } catch {
      setUrlError('Enter a valid local development URL (e.g. http://127.0.0.1:3000).');
    }
  };

  return (
    <div data-testid="phase13-preview-page" className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="tab-browser-preview"
            onClick={() => setTab('browser')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
              tab === 'browser' ? 'bg-[var(--nexus-accent)] text-[#081217]' : 'bg-[#0E151E] text-[var(--nexus-muted)]'
            }`}
          >
            <Globe size={13} />
            Sandboxed Browser Preview
          </button>
          <button
            type="button"
            data-testid="tab-asset-studio"
            onClick={() => setTab('assets')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
              tab === 'assets' ? 'bg-[var(--nexus-accent)] text-[#081217]' : 'bg-[#0E151E] text-[var(--nexus-muted)]'
            }`}
          >
            <ImageIcon size={13} />
            AI Asset Studio
          </button>
        </div>
        <span className="text-[11px] text-[var(--nexus-muted)]">
          Isolated sandbox · No Nexus preload bridge or provider tokens exposed
        </span>
      </div>

      {tab === 'browser' ? (
        <div className="space-y-3 rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4">
          <form onSubmit={handleLoadUrl} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              data-testid="preview-url-input"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              className="min-w-64 flex-1 rounded border border-[var(--nexus-border)] bg-[#0E151E] px-3 py-1.5 font-mono text-xs text-[#F1F5F9]"
              placeholder="http://127.0.0.1:3000"
            />
            <button
              type="submit"
              data-testid="preview-load-btn"
              className="rounded-lg bg-[var(--nexus-accent)] px-3 py-1.5 text-xs font-semibold text-[#081217]"
            >
              Load URL
            </button>
            <button
              type="button"
              data-testid="preview-refresh-btn"
              onClick={() => activeUrl && setRefreshNonce((n) => n + 1)}
              className="rounded border border-[var(--nexus-border)] p-1.5 text-[var(--nexus-muted)] hover:text-[#F1F5F9]"
              title="Refresh"
            >
              <RefreshCw size={13} />
            </button>
            <div className="flex items-center gap-1 border-l border-[var(--nexus-border)] pl-2">
              <button type="button" onClick={() => setViewport('desktop')} className={`rounded p-1.5 ${viewport === 'desktop' ? 'bg-[var(--nexus-elevated)] text-[var(--nexus-accent)]' : 'text-[var(--nexus-muted)]'}`} title="Desktop">
                <Monitor size={13} />
              </button>
              <button type="button" onClick={() => setViewport('tablet')} className={`rounded p-1.5 ${viewport === 'tablet' ? 'bg-[var(--nexus-elevated)] text-[var(--nexus-accent)]' : 'text-[var(--nexus-muted)]'}`} title="Tablet">
                <Tablet size={13} />
              </button>
              <button type="button" onClick={() => setViewport('mobile')} className={`rounded p-1.5 ${viewport === 'mobile' ? 'bg-[var(--nexus-elevated)] text-[var(--nexus-accent)]' : 'text-[var(--nexus-muted)]'}`} title="Mobile">
                <Smartphone size={13} />
              </button>
            </div>
          </form>

          {urlError && <div className="rounded bg-red-500/10 px-3 py-2 text-xs text-red-300">{urlError}</div>}

          <div className="flex min-h-[380px] justify-center rounded-lg border border-[var(--nexus-border)] bg-[#0A0F16] p-3">
            {activeUrl ? (
              <iframe
                key={`${activeUrl}-${refreshNonce}`}
                data-testid="preview-iframe"
                title="Sandboxed App Preview"
                src={activeUrl}
                sandbox="allow-scripts allow-forms allow-same-origin"
                style={{ width: VIEWPORTS[viewport].width, height: 360 }}
                className="rounded border border-[var(--nexus-border)] bg-white"
              />
            ) : (
              <div className="flex items-center text-xs text-[var(--nexus-muted)]">
                Enter an owner-selected local dev server URL (e.g. http://127.0.0.1:3000) to preview safely.
              </div>
            )}
          </div>
        </div>
      ) : (
        <div data-testid="asset-studio-panel" className="space-y-3 rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 text-xs">
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-200">
            <strong>Image Generation:</strong>{' '}
            {assetsData.generation?.available ? 'Connected' : `Unavailable — ${assetsData.generation?.reason}`}
          </div>
          <div className="font-semibold text-[#F1F5F9]">Workspace Assets ({assetsData.assets?.length ?? 0})</div>
          {(assetsData.assets ?? []).length === 0 ? (
            <p className="text-[var(--nexus-muted)]">No assets in workspace assets/ directory.</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-3">
              {assetsData.assets.map((a) => (
                <div key={a.relPath} className="rounded border border-[var(--nexus-border)] bg-[#0E151E] p-2">
                  <div className="font-mono text-[#F1F5F9]">{a.name}</div>
                  <div className="text-[10px] text-[var(--nexus-muted)]">{a.category} · {a.sizeBytes} bytes</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
