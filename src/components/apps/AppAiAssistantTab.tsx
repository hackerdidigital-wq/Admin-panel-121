import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Loader2,
  Send,
  ShieldAlert,
  Sparkles,
  User,
  XCircle,
} from 'lucide-react';
import { useToast } from '../common/Toast';
import { apiRequest } from '../../lib/api';

interface AssistantProposal {
  hasAction?: boolean;
  actionType?: 'create_announcement' | 'create_offer' | 'update_feature_flag' | 'create_event_record' | 'none';
  title?: string;
  summary?: string;
  targetEndpoint?: string;
  httpMethod?: string;
  riskLevel?: 'low' | 'medium' | 'high';
  payload?: Record<string, unknown>;
}

interface AssistantMessageRow {
  id: number;
  actionUid: string;
  appId: number;
  role: 'user' | 'assistant';
  message: string;
  model: string | null;
  proposalJson: AssistantProposal | null;
  executionResultJson: Record<string, unknown> | null;
  status: 'info' | 'pending_approval' | 'applied' | 'rejected' | 'failed';
  createdAt: string;
}

interface AppAiAssistantTabProps {
  appId: number;
  appName: string;
  packageName: string;
  canChat: boolean;
  canApprove: boolean;
  onWorkspaceMutated: () => Promise<void> | void;
}

const PROMPT_SUGGESTIONS = [
  'Create a weekend live announcement banner for players',
  'Draft a special coin & booster offer for active users',
  'Which features from the uploaded source code are ready for live remote control?',
  'Plan a seasonal event record with reward coins and dates',
];

export const AppAiAssistantTab: React.FC<AppAiAssistantTabProps> = ({
  appId,
  appName,
  packageName,
  canChat,
  canApprove,
  onWorkspaceMutated,
}) => {
  const { pushToast } = useToast();
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const [messages, setMessages] = useState<AssistantMessageRow[]>([]);
  const [geminiConfigured, setGeminiConfigured] = useState<boolean>(true);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [actingId, setActingId] = useState<number | null>(null);
  const [input, setInput] = useState('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const loadMessages = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        geminiConfigured: boolean;
        messages: AssistantMessageRow[];
      }>(`/apps/${appId}/assistant/messages`);
      setMessages(res.messages || []);
      setGeminiConfigured(Boolean(res.geminiConfigured));
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to load workspace assistant.');
    } finally {
      setLoading(false);
    }
  }, [appId]);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages.length]);

  const handleSend = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || sending) return;
    setSending(true);
    setErrorBanner(null);
    try {
      await apiRequest<{ ok: boolean; message: AssistantMessageRow }>(`/apps/${appId}/assistant/chat`, {
        method: 'POST',
        body: JSON.stringify({ message: content }),
      });
      setInput('');
      await loadMessages();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Assistant request failed.';
      setErrorBanner(msg);
      pushToast({ type: 'error', title: 'AI Assistant unavailable', description: msg });
    } finally {
      setSending(false);
    }
  };

  const handleApprove = async (actionId: number) => {
    setActingId(actionId);
    try {
      const res = await apiRequest<{
        ok: boolean;
        executionResult: Record<string, unknown>;
      }>(`/apps/${appId}/assistant/actions/${actionId}/approve`, { method: 'POST', body: JSON.stringify({}) });
      pushToast({
        type: 'success',
        title: 'Approved action applied',
        description: String(res.executionResult?.type || 'Change recorded in workspace'),
      });
      await loadMessages();
      await onWorkspaceMutated();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Action failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setActingId(null);
    }
  };

  const handleReject = async (actionId: number) => {
    setActingId(actionId);
    try {
      await apiRequest(`/apps/${appId}/assistant/actions/${actionId}/reject`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      pushToast({ type: 'info', title: 'Proposed action rejected' });
      await loadMessages();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Could not reject action',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setActingId(null);
    }
  };

  const riskBadgeClass = (risk?: string) => {
    if (risk === 'high') {
      return 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300';
    }
    if (risk === 'medium') {
      return 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300';
    }
    return 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300';
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              <Sparkles className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              Per-App AI Assistant — {appName}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Scoped strictly to <code className="font-mono">{packageName}</code>. Proposed changes never mutate live data until you review the preview card and click <strong>Approve &amp; Apply</strong>.
            </p>
          </div>
          <span
            className={`rounded-md border px-2 py-1 font-mono text-[11px] font-medium ${
              geminiConfigured
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300'
                : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300'
            }`}
          >
            {geminiConfigured ? 'Gemini Connected (Server-side)' : 'GEMINI_API_KEY Not Configured'}
          </span>
        </div>

        {!geminiConfigured && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">Live AI replies require a server-side GEMINI_API_KEY secret.</p>
              <p className="mt-0.5 text-[11px] opacity-90">
                No fake or mock AI outputs are generated. Once <code className="font-mono">GEMINI_API_KEY</code> is added to your Worker secrets or server environment, chat and action previews activate immediately.
              </p>
            </div>
          </div>
        )}

        {errorBanner && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50/80 p-3 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorBanner}</span>
          </div>
        )}

        {/* Quick Prompts */}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {PROMPT_SUGGESTIONS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={!canChat || !geminiConfigured || sending}
              onClick={() => void handleSend(prompt)}
              className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
            >
              {prompt}
            </button>
          ))}
        </div>

        {/* Message Thread */}
        <div
          ref={scrollRef}
          className="mt-4 max-h-[440px] min-h-[220px] space-y-3 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-950"
        >
          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-slate-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading workspace history...
            </div>
          ) : messages.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              <Bot className="mx-auto h-6 w-6 text-slate-400" />
              <p className="mt-2 font-medium text-slate-700 dark:text-slate-300">
                No conversations yet for {appName}.
              </p>
              <p className="mt-1 text-[11px]">
                Ask about indexed source features, draft announcements, create seasonal events, or prepare offer drafts safely.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const proposal = msg.proposalJson;
              const showActionCard =
                msg.role === 'assistant' &&
                proposal &&
                proposal.hasAction &&
                proposal.actionType &&
                proposal.actionType !== 'none';

              return (
                <div
                  key={msg.id}
                  className={`flex gap-2.5 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  {msg.role === 'assistant' && (
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
                      <Bot className="h-4 w-4" />
                    </div>
                  )}
                  <div
                    className={`max-w-2xl space-y-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                      msg.role === 'user'
                        ? 'border-blue-200 bg-blue-600 text-white dark:border-blue-700'
                        : 'border-slate-200 bg-white text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100'
                    }`}
                  >
                    <p className="whitespace-pre-wrap leading-relaxed">{msg.message}</p>

                    {showActionCard && (
                      <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-semibold">
                              Action Preview: {proposal.title || proposal.actionType}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {proposal.summary}
                            </p>
                          </div>
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${riskBadgeClass(proposal.riskLevel)}`}
                          >
                            {proposal.riskLevel || 'low'} risk
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                          <span className="rounded bg-slate-200 px-1.5 py-0.5 font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                            {proposal.httpMethod || 'POST'}
                          </span>
                          <span>{proposal.targetEndpoint || proposal.actionType}</span>
                        </div>

                        <pre className="max-h-40 overflow-auto rounded border border-slate-200 bg-white p-2 font-mono text-[11px] dark:border-slate-800 dark:bg-slate-900">
                          {JSON.stringify(proposal.payload || {}, null, 2)}
                        </pre>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          {msg.status === 'pending_approval' ? (
                            canApprove ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={actingId === msg.id}
                                  onClick={() => void handleApprove(msg.id)}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  {actingId === msg.id ? 'Applying...' : 'Approve & Apply'}
                                </button>
                                <button
                                  type="button"
                                  disabled={actingId === msg.id}
                                  onClick={() => void handleReject(msg.id)}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                >
                                  <XCircle className="h-3.5 w-3.5" />
                                  Reject
                                </button>
                              </div>
                            ) : (
                              <span className="text-[11px] text-amber-700 dark:text-amber-400">
                                Requires controls.approve permission to apply.
                              </span>
                            )
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 font-mono text-[11px] font-medium ${
                                msg.status === 'applied'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : msg.status === 'rejected'
                                    ? 'text-slate-500'
                                    : 'text-red-600 dark:text-red-400'
                              }`}
                            >
                              {msg.status === 'applied'
                                ? 'Applied & audited'
                                : msg.status === 'rejected'
                                  ? 'Rejected'
                                  : msg.status === 'failed'
                                    ? 'Execution failed'
                                    : msg.status}
                            </span>
                          )}
                          {msg.executionResultJson && (
                            <code className="truncate font-mono text-[10px] text-slate-500">
                              {JSON.stringify(msg.executionResultJson)}
                            </code>
                          )}
                        </div>
                      </div>
                    )}

                    <div
                      className={`text-[10px] ${
                        msg.role === 'user' ? 'text-blue-100' : 'text-slate-400'
                      }`}
                    >
                      {msg.model ? `${msg.model} · ` : ''}
                      {new Date(msg.createdAt).toLocaleString()}
                    </div>
                  </div>
                  {msg.role === 'user' && (
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      <User className="h-4 w-4" />
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Input Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend();
          }}
          className="mt-3 flex gap-2"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={!canChat || !geminiConfigured || sending}
            placeholder={
              !geminiConfigured
                ? 'Configure GEMINI_API_KEY in server secrets to chat...'
                : canChat
                  ? `Ask about ${appName} features, draft a banner, offer, or event...`
                  : 'Requires ai.assistant permission'
            }
            aria-label="Message AI Assistant"
            className="h-10 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 placeholder:text-slate-400 disabled:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:disabled:bg-slate-900"
          />
          <button
            type="submit"
            disabled={!canChat || !geminiConfigured || sending || !input.trim()}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {sending ? 'Thinking...' : 'Send'}
          </button>
        </form>
      </div>
    </div>
  );
};
