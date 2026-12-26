import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  Edit3,
  FileCode2,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  ListPlus,
  Lock,
  MessageSquarePlus,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Square,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { desktopApi } from '../../services/desktop-api.js';
import { useAppStore } from '../../stores/app-store.js';
import { useChatStore } from '../../stores/chat-store.js';
import { useOrchestrationStore } from '../../stores/orchestration-store.js';
import { useWorkspaceStore } from '../../stores/workspace-store.js';
import { SafeMarkdown } from '../../components/SafeMarkdown.jsx';

const SENSITIVE_NAME_RE = /(^\.env(\.|$)|\.pem$|\.key$|id_rsa|credentials|secret|\.npmrc$)/i;

export function DiscussionPage() {
  const { providers, settings, setActiveNav } = useAppStore();
  const { activeWorkspace: workspace, activeTabPath: activeTab, openTabs } = useWorkspaceStore();
  const { proposeTask } = useOrchestrationStore();
  const {
    conversations,
    activeConversation,
    searchQuery,
    modelsByProvider,
    modelsLoading,
    modelsError,
    selectedFiles,
    includeActiveFile,
    includeGitDiff,
    imageAttachments,
    sending,
    error,
    lastSendPayload,
    loadConversations,
    setSearchQuery,
    selectConversation,
    createConversation,
    renameConversation,
    updateConversationModel,
    deleteConversation,
    loadModels,
    toggleSelectedFile,
    removeSelectedFile,
    setIncludeActiveFile,
    setIncludeGitDiff,
    addImageAttachment,
    removeImageAttachment,
    sendMessage,
    cancelActiveRun,
  } = useChatStore();

  const [draft, setDraft] = useState('');
  const [showContextPanel, setShowContextPanel] = useState(true);
  const [workspaceFiles, setWorkspaceFiles] = useState([]);
  const [editingId, setEditingId] = useState(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [attachError, setAttachError] = useState(null);
  const [showProposalModal, setShowProposalModal] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskObjective, setTaskObjective] = useState('');
  const [taskAllowedPaths, setTaskAllowedPaths] = useState('.');
  const [taskCriteria, setTaskCriteria] = useState('Implementation matches objective\nUnit tests pass');
  const [proposing, setProposing] = useState(false);

  const messagesEndRef = useRef(null);
  const fileInputRef = useRef(null);

  const activeProviderId = activeConversation?.providerId || settings.defaultSupervisor || 'chatgpt';
  const activeProvider = providers.find((p) => p.id === activeProviderId);
  const discoveredModels = modelsByProvider[activeProviderId] || [];
  const selectedModelId = activeConversation?.modelId || discoveredModels[0]?.id || discoveredModels[0]?.slug || '';
  const selectedModelObj = discoveredModels.find((m) => (m.id ?? m.slug) === selectedModelId);
  const supportsImages = Boolean(activeProvider?.capabilities?.imageInput);

  useEffect(() => {
    loadConversations(workspace?.id ?? undefined);
  }, [workspace?.id, searchQuery]);

  useEffect(() => {
    if (activeProvider?.connectionStatus === 'connected' && discoveredModels.length === 0) {
      loadModels(activeProviderId);
    }
  }, [activeProviderId, activeProvider?.connectionStatus]);

  useEffect(() => {
    if (!workspace) {
      setWorkspaceFiles([]);
      return;
    }
    desktopApi
      .fsListDirectory('.')
      .then((res) => {
        const entries = (res?.entries ?? []).filter(
          (e) => !e.isDirectory && !e.isSecret && !SENSITIVE_NAME_RE.test(e.name),
        );
        setWorkspaceFiles(entries.map((e) => e.path));
      })
      .catch(() => setWorkspaceFiles([]));
  }, [workspace?.id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeConversation?.messages?.length, activeConversation?.messages?.at(-1)?.content]);

  const handleNewConversation = async () => {
    const provId = settings.defaultSupervisor || 'chatgpt';
    const defaultModel = modelsByProvider[provId]?.[0]?.id ?? modelsByProvider[provId]?.[0]?.slug ?? null;
    await createConversation({
      workspaceId: workspace?.id ?? null,
      title: workspace ? `${workspace.name} Discussion` : 'Project Discussion',
      providerId: provId,
      modelId: defaultModel,
    });
  };

  const handleSend = async () => {
    if (!draft.trim() || sending) return;
    let conv = activeConversation;
    if (!conv) {
      conv = await createConversation({
        workspaceId: workspace?.id ?? null,
        title: draft.trim().slice(0, 48),
        providerId: activeProviderId,
        modelId: selectedModelId || null,
      });
      if (!conv) return;
    }
    const text = draft;
    setDraft('');
    await sendMessage(text, { activeTabPath: activeTab });
  };

  const handleRetry = async () => {
    if (!lastSendPayload?.text || sending) return;
    await sendMessage(lastSendPayload.text, { activeTabPath: activeTab });
  };

  const handleImagePick = (e) => {
    setAttachError(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!supportsImages) {
      setAttachError('Selected provider/model does not support image attachments.');
      return;
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setAttachError('Only PNG, JPEG, and WebP images are supported.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setAttachError('Image attachment exceeds 2 MB limit.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        addImageAttachment({
          name: file.name,
          mimeType: file.type,
          dataUrl: reader.result,
        });
      }
    };
    reader.readAsDataURL(file);
  };

  const handleOpenProposal = () => {
    const lastAssistant = [...(activeConversation?.messages || [])]
      .reverse()
      .find((m) => m.role === 'assistant' && m.content);
    const lastUser = [...(activeConversation?.messages || [])]
      .reverse()
      .find((m) => m.role === 'user' && m.content);
    setTaskTitle((lastUser?.content || activeConversation?.title || 'Implement task').slice(0, 80));
    setTaskObjective(
      (lastAssistant?.content || lastUser?.content || 'Implement the discussed feature safely.').slice(
        0,
        1200,
      ),
    );
    setShowProposalModal(true);
  };

  const handleSubmitProposal = async (e) => {
    e.preventDefault();
    if (!workspace || !taskTitle.trim() || !taskObjective.trim()) return;
    setProposing(true);
    try {
      await proposeTask({
        workspaceId: workspace.id,
        workspacePath: workspace.path,
        title: taskTitle.trim(),
        objective: taskObjective.trim(),
        allowedPaths: taskAllowedPaths
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        acceptanceCriteria: taskCriteria
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        verification: [{ type: 'test', commandId: 'node-test', required: true }],
      });
      setShowProposalModal(false);
      setActiveNav('agent-control');
    } finally {
      setProposing(false);
    }
  };

  const chatgptConnected = providers.find((p) => p.id === 'chatgpt')?.connectionStatus === 'connected';

  return (
    <div className="flex h-full min-h-0 overflow-hidden rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)]">
      {/* Left Conversation Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--nexus-border)] bg-[var(--nexus-panel)]">
        <div className="border-b border-[var(--nexus-border)] p-3 space-y-2.5">
          <button
            type="button"
            onClick={handleNewConversation}
            title="New Conversation"
            data-testid="new-conversation-btn"
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--nexus-accent)] px-3 py-2 text-xs font-semibold text-[#081217] hover:opacity-90"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            New conversation
          </button>
          <div className="flex items-center gap-1.5 rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 text-[var(--nexus-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search discussions..."
              className="w-full bg-transparent text-xs text-[#F1F5F9] outline-none placeholder:text-[var(--nexus-muted)]"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {conversations.length === 0 ? (
            <div className="p-3 text-center text-xs text-[var(--nexus-muted)]">
              No discussions yet. Click New to start discussing your project.
            </div>
          ) : (
            conversations.map((conv) => {
              const isActive = activeConversation?.id === conv.id;
              return (
                <div
                  key={conv.id}
                  className={`group rounded-md border px-2.5 py-2 text-xs transition ${
                    isActive
                      ? 'border-[var(--nexus-accent)]/50 bg-[#1B2635] text-[#F1F5F9]'
                      : 'border-transparent hover:bg-[#19222E] text-slate-300'
                  }`}
                >
                  {editingId === conv.id ? (
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={editingTitle}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            renameConversation(conv.id, editingTitle.trim() || conv.title);
                            setEditingId(null);
                          }
                        }}
                        className="w-full rounded border border-[var(--nexus-accent)] bg-[var(--nexus-bg)] px-1.5 py-0.5 text-xs outline-none"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => {
                          renameConversation(conv.id, editingTitle.trim() || conv.title);
                          setEditingId(null);
                        }}
                        className="text-[#36D2B2]"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => selectConversation(conv.id)}
                        className="flex-1 text-left"
                      >
                        <div className="truncate font-medium">{conv.title}</div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--nexus-muted)]">
                          <span className="uppercase">{conv.providerId}</span>
                          {conv.modelId && <span className="truncate font-mono">· {conv.modelId}</span>}
                        </div>
                      </button>
                      <div className="flex shrink-0 items-center gap-1 opacity-0 group-hover:opacity-100">
                        <button
                          type="button"
                          title="Rename"
                          onClick={() => {
                            setEditingId(conv.id);
                            setEditingTitle(conv.title);
                          }}
                          className="rounded p-0.5 text-[var(--nexus-muted)] hover:text-[#F1F5F9]"
                        >
                          <Edit3 className="h-3 w-3" />
                        </button>
                        {confirmDeleteId === conv.id ? (
                          <button
                            type="button"
                            title="Confirm Delete"
                            onClick={() => {
                              deleteConversation(conv.id);
                              setConfirmDeleteId(null);
                            }}
                            className="rounded bg-red-600 px-1 text-[10px] text-white"
                          >
                            Del
                          </button>
                        ) : (
                          <button
                            type="button"
                            title="Delete"
                            onClick={() => setConfirmDeleteId(conv.id)}
                            className="rounded p-0.5 text-[var(--nexus-muted)] hover:text-red-400"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Discussion Panel */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--nexus-border)] bg-[#151C27] px-4 py-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1 rounded bg-[#202A38] px-2 py-0.5 text-[11px] font-medium text-[#36D2B2]">
              <Lock className="h-3 w-3" />
              Read-Only Discussion
            </span>
            <span className="truncate text-xs font-medium text-[#F1F5F9]">
              {activeConversation ? activeConversation.title : 'Select or start a discussion'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="create-task-proposal-btn"
              disabled={!workspace}
              onClick={handleOpenProposal}
              title={
                workspace
                  ? 'Generate a structured TaskSpec proposal (requires approval before execution)'
                  : 'Open a workspace first to propose an implementation task'
              }
              className="inline-flex items-center gap-1.5 rounded border border-[var(--nexus-accent)]/50 bg-[var(--nexus-accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--nexus-accent)] hover:bg-[var(--nexus-accent)]/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ListPlus className="h-3.5 w-3.5" />
              Create implementation task
            </button>
            {/* Supervisor Selector */}
            <select
              aria-label="Supervisor Provider"
              value={activeProviderId}
              onChange={(e) => {
                if (activeConversation) {
                  updateConversationModel(activeConversation.id, { providerId: e.target.value });
                }
                loadModels(e.target.value);
              }}
              className="rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2 py-1 text-xs text-[#F1F5F9]"
            >
              <option value="chatgpt" disabled={!chatgptConnected}>
                ChatGPT {chatgptConnected ? '(Connected)' : '(Disconnected)'}
              </option>
              <option value="gemini" disabled>
                Google Gemini (Unavailable)
              </option>
              <option value="claude" disabled>
                Claude (Unavailable)
              </option>
            </select>

            {/* Model Selector */}
            <select
              aria-label="Supervisor Model"
              data-testid="model-select"
              value={selectedModelId}
              onChange={(e) => {
                if (activeConversation) {
                  updateConversationModel(activeConversation.id, { modelId: e.target.value });
                }
              }}
              disabled={discoveredModels.length === 0}
              className="max-w-[180px] rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2 py-1 font-mono text-xs text-[#F1F5F9]"
            >
              {discoveredModels.length === 0 ? (
                <option value="">{modelsLoading ? 'Loading models...' : 'No models discovered'}</option>
              ) : (
                discoveredModels.map((m) => {
                  const id = m.id ?? m.slug ?? m.name;
                  return (
                    <option key={id} value={id}>
                      {m.display_name || m.name || id}
                    </option>
                  );
                })
              )}
            </select>

            <button
              type="button"
              title="Refresh Models"
              onClick={() => loadModels(activeProviderId)}
              className="rounded border border-[var(--nexus-border)] p-1 text-[var(--nexus-muted)] hover:text-[#F1F5F9]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${modelsLoading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              title="Toggle Workspace Context Panel"
              onClick={() => setShowContextPanel((v) => !v)}
              className="rounded border border-[var(--nexus-border)] p-1 text-[var(--nexus-muted)] hover:text-[#F1F5F9]"
            >
              {showContextPanel ? (
                <PanelRightClose className="h-3.5 w-3.5" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Provider Connection / Error Banners */}
        {!chatgptConnected && (
          <div className="flex items-center justify-between border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5" />
              ChatGPT is not connected. Connect your subscription in Settings before sending messages.
            </span>
            <button
              type="button"
              onClick={() => setActiveNav('settings')}
              className="rounded bg-amber-400/20 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-400/30"
            >
              Open AI Connections
            </button>
          </div>
        )}

        {(error || modelsError || attachError) && (
          <div className="flex items-center justify-between border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-200">
            <span>{error || modelsError || attachError}</span>
            {lastSendPayload && !sending && (
              <button
                type="button"
                onClick={handleRetry}
                className="inline-flex items-center gap-1 rounded bg-red-500/20 px-2 py-0.5 text-[11px] hover:bg-red-500/30"
              >
                <RotateCcw className="h-3 w-3" />
                Retry
              </button>
            )}
          </div>
        )}

        {/* Messages Feed */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {!activeConversation || activeConversation.messages.length === 0 ? (
            <div className="mx-auto mt-10 max-w-lg rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-bg)] p-6 text-center space-y-2">
              <Bot className="mx-auto h-7 w-7 text-[#36D2B2]" />
              <div className="text-sm font-semibold text-[#F1F5F9]">
                Project Discussion with {activeProvider?.name || 'Supervisor'}
              </div>
              <p className="text-xs text-[var(--nexus-muted)]">
                Discuss architecture, review selected workspace files, or plan next steps. Discussion mode is strictly read-only and never modifies files or runs commands automatically.
              </p>
            </div>
          ) : (
            activeConversation.messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  data-testid={`chat-message-${msg.role}`}
                  className={`rounded-xl border p-4 ${
                    isUser
                      ? 'ml-10 border-[var(--nexus-border)] bg-[#141D28]'
                      : 'mr-6 border-violet-500/25 bg-[#151424]'
                  }`}
                >
                  <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--nexus-muted)]">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[#F1F5F9]">
                      {isUser ? (
                        <User className="h-3.5 w-3.5 text-[#36D2B2]" />
                      ) : (
                        <Bot className="h-3.5 w-3.5 text-violet-300" />
                      )}
                      {isUser ? 'You' : `Supervisor (${activeProvider?.name || 'ChatGPT'})`}
                    </span>
                    <div className="flex items-center gap-2">
                      {msg.status === 'streaming' && (
                        <span className="rounded bg-[#36D2B2]/15 px-1.5 py-0.5 text-[10px] text-[#36D2B2]">
                          Streaming...
                        </span>
                      )}
                      {msg.status === 'canceled' && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                          Canceled
                        </span>
                      )}
                      {msg.status === 'interrupted' && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                          Interrupted on prior shutdown
                        </span>
                      )}
                      {msg.status === 'failed' && (
                        <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] text-red-300">
                          Failed
                        </span>
                      )}
                      <span>{new Date(msg.timestamp || Date.now()).toLocaleTimeString()}</span>
                    </div>
                  </div>

                  {msg.attachments?.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {msg.attachments.map((att, idx) => (
                        <span
                          key={`${msg.id}-att-${idx}`}
                          className="inline-flex items-center gap-1 rounded bg-[#202A38] px-2 py-0.5 font-mono text-[10px] text-slate-300"
                        >
                          <FileCode2 className="h-3 w-3 text-[#36D2B2]" />
                          {att.path || att.name}
                        </span>
                      ))}
                    </div>
                  )}

                  {isUser ? (
                    <div className="whitespace-pre-wrap text-[13px] text-slate-100">{msg.content}</div>
                  ) : (
                    <SafeMarkdown content={msg.content || (msg.status === 'streaming' ? '...' : '')} />
                  )}
                </div>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Composer */}
        <div className="border-t border-[var(--nexus-border)] bg-[#141B26] p-3 space-y-2">
          {imageAttachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {imageAttachments.map((img, idx) => (
                <div
                  key={`img-${idx}`}
                  className="flex items-center gap-1.5 rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2 py-1 text-[11px]"
                >
                  <img src={img.dataUrl} alt={img.name} className="h-6 w-6 rounded object-cover" />
                  <span className="max-w-[140px] truncate">{img.name}</span>
                  <button
                    type="button"
                    onClick={() => removeImageAttachment(idx)}
                    className="text-[var(--nexus-muted)] hover:text-red-300"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleImagePick}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={!supportsImages}
              title={
                supportsImages
                  ? 'Attach PNG/JPEG/WebP image (sent to online provider)'
                  : 'Image input unsupported by current provider'
              }
              className="rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] p-2 text-[var(--nexus-muted)] hover:text-[#F1F5F9] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ImageIcon className="h-4 w-4" />
            </button>

            <textarea
              data-testid="chat-input"
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Ask your Supervisor about architecture, code, or next tasks (Ctrl+Enter to send)..."
              className="flex-1 resize-none rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-3 py-2 text-xs text-[#F1F5F9] outline-none focus:border-[var(--nexus-accent)]"
            />

            {sending ? (
              <button
                type="button"
                data-testid="chat-stop-btn"
                onClick={cancelActiveRun}
                className="inline-flex items-center gap-1.5 rounded bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-500"
              >
                <Square className="h-3.5 w-3.5" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                data-testid="chat-send-btn"
                disabled={!draft.trim() || !chatgptConnected}
                onClick={handleSend}
                className="inline-flex items-center gap-1.5 rounded bg-[var(--nexus-accent)] px-3.5 py-2 text-xs font-medium text-[#0A1017] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
                Send
              </button>
            )}
          </div>
          <div className="flex items-center justify-between text-[10px] text-[var(--nexus-muted)]">
            <span>
              Approved workspace context and attachments are transmitted to your selected online AI provider.
            </span>
            {selectedModelObj && <span className="font-mono">{selectedModelObj.id}</span>}
          </div>
        </div>
      </div>

      {/* TaskSpec Proposal Modal (Read-Only -> Proposed Task -> Approval -> Execution) */}
      {showProposalModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <form
            onSubmit={handleSubmitProposal}
            data-testid="task-proposal-modal"
            className="w-full max-w-lg rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-5 space-y-3 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#F1F5F9]">
                Create Implementation Task Proposal
              </h2>
              <button
                type="button"
                onClick={() => setShowProposalModal(false)}
                className="text-[var(--nexus-muted)] hover:text-[#F1F5F9]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[11px] text-[var(--nexus-muted)]">
              Generates a schema-validated TaskSpec proposal. Antigravity will not start until you
              explicitly approve the task in Agent Control or Approvals.
            </p>
            <label className="block space-y-1 text-xs">
              <span className="text-[var(--nexus-muted)]">Task Title</span>
              <input
                type="text"
                required
                data-testid="proposal-title-input"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                className="w-full rounded border border-[var(--nexus-border)] bg-[#0E151E] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[var(--nexus-muted)]">Objective</span>
              <textarea
                rows={3}
                required
                data-testid="proposal-objective-input"
                value={taskObjective}
                onChange={(e) => setTaskObjective(e.target.value)}
                className="w-full rounded border border-[var(--nexus-border)] bg-[#0E151E] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[var(--nexus-muted)]">Allowed Paths (comma-separated)</span>
              <input
                type="text"
                value={taskAllowedPaths}
                onChange={(e) => setTaskAllowedPaths(e.target.value)}
                className="w-full rounded border border-[var(--nexus-border)] bg-[#0E151E] px-2.5 py-1.5 font-mono text-xs text-[#F1F5F9]"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[var(--nexus-muted)]">Acceptance Criteria (one per line)</span>
              <textarea
                rows={2}
                value={taskCriteria}
                onChange={(e) => setTaskCriteria(e.target.value)}
                className="w-full rounded border border-[var(--nexus-border)] bg-[#0E151E] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowProposalModal(false)}
                className="rounded border border-[var(--nexus-border)] px-3 py-1.5 text-xs text-[var(--nexus-muted)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={proposing}
                data-testid="submit-proposal-btn"
                className="rounded bg-[var(--nexus-accent)] px-3.5 py-1.5 text-xs font-semibold text-[#081217] hover:opacity-90 disabled:opacity-50"
              >
                {proposing ? 'Creating Proposal...' : 'Create Proposal & Review'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Right Workspace Context Panel */}
      {showContextPanel && (
        <aside
          data-testid="workspace-context-panel"
          className="flex w-64 shrink-0 flex-col border-l border-[var(--nexus-border)] bg-[#131923] p-3 text-xs"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold uppercase tracking-wider text-[11px] text-[var(--nexus-muted)]">
              Workspace Context
            </span>
            <FolderOpen className="h-3.5 w-3.5 text-[#36D2B2]" />
          </div>

          {!workspace ? (
            <div className="rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] p-2.5 text-[11px] text-[var(--nexus-muted)]">
              No workspace open. Open a project in Workspace to attach files or diffs.
            </div>
          ) : (
            <div className="flex-1 space-y-3 overflow-y-auto">
              <div className="rounded bg-[var(--nexus-bg)] p-2">
                <div className="text-[10px] uppercase text-[var(--nexus-muted)]">Active Project</div>
                <div className="truncate font-medium text-[#F1F5F9]">{workspace.name}</div>
              </div>

              <label className="flex items-center gap-2 rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] p-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeActiveFile}
                  onChange={(e) => setIncludeActiveFile(e.target.checked)}
                />
                <span className="truncate text-[11px]">
                  Active Editor File {activeTab ? `(${activeTab})` : '(None)'}
                </span>
              </label>

              <label className="flex items-center gap-2 rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] p-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeGitDiff}
                  onChange={(e) => setIncludeGitDiff(e.target.checked)}
                />
                <GitBranch className="h-3.5 w-3.5 text-[var(--nexus-muted)]" />
                <span className="text-[11px]">Include Read-Only Git Diff</span>
              </label>

              <div>
                <div className="mb-1 text-[10px] uppercase text-[var(--nexus-muted)]">
                  Explicit Files ({selectedFiles.length} selected)
                </div>
                {selectedFiles.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1">
                    {selectedFiles.map((rel) => (
                      <span
                        key={rel}
                        className="inline-flex items-center gap-1 rounded bg-[#202A38] px-1.5 py-0.5 font-mono text-[10px] text-[#36D2B2]"
                      >
                        {rel}
                        <button type="button" onClick={() => removeSelectedFile(rel)}>
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="max-h-48 space-y-1 overflow-y-auto rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] p-1.5">
                  {(() => {
                    const tabPaths = (openTabs || [])
                      .map((t) => (typeof t === 'string' ? t : t?.path))
                      .filter(Boolean);
                    const allPaths = [...new Set([...tabPaths, ...workspaceFiles])];
                    if (allPaths.length === 0) {
                      return <div className="p-1 text-[11px] text-[var(--nexus-muted)]">No root files found.</div>;
                    }
                    return allPaths.map((rel) => (
                      <label
                        key={rel}
                        data-testid={`ctx-file-${rel}`}
                        className="flex items-center gap-1.5 rounded px-1.5 py-1 hover:bg-[#1B2432] cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={selectedFiles.includes(rel)}
                          onChange={() => toggleSelectedFile(rel)}
                        />
                        <span className="truncate font-mono text-[11px]">{rel}</span>
                      </label>
                    ));
                  })()}
                </div>
              </div>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
