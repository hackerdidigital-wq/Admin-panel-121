import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, RotateCcw, Send, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../common/Toast';

export interface StudioRevisionRow {
  id: number;
  revisionUid: string;
  revisionNumber: number;
  label: string;
  changeSummary: string;
  status: string;
  diffJson: Array<{ path: string; before: unknown; after: unknown }>;
  validationJson: { valid?: boolean; errors?: string[]; warnings?: string[]; checkedAt?: string };
  verifyStatus: string;
  verifySha256: string;
  verifyAt: string | null;
  verifyDetailsJson: Record<string, unknown>;
  rollbackOfId: number | null;
  publishedAt: string | null;
  createdAt: string;
}

interface StudioRevisionsPanelProps {
  mode: 'history' | 'publish' | 'rollback';
  heading: string;
  subtitle: string;
  appId?: number | null;
}

export const StudioRevisionsPanel: React.FC<StudioRevisionsPanelProps> = ({
  mode,
  heading,
  subtitle,
  appId,
}) => {
  const { hasPerm } = useAuth();
  const { pushToast } = useToast();
  const canManage = hasPerm('apps.manage');

  const [revisions, setRevisions] = useState<StudioRevisionRow[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmPublishId, setConfirmPublishId] = useState<number | null>(null);
  const [newLabel, setNewLabel] = useState('');

  const loadRevisions = useCallback(async () => {
    setLoading(true);
    try {
      const qs = appId ? `?appId=${appId}` : '';
      const res = await apiRequest<{ data: StudioRevisionRow[] }>(`/studio/revisions${qs}`);
      setRevisions(res.data);
      if (res.data.length > 0 && !selectedId) {
        setSelectedId(res.data[0].id);
      }
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to load revisions.' });
    } finally {
      setLoading(false);
    }
  }, [appId, pushToast, selectedId]);

  useEffect(() => {
    void loadRevisions();
  }, [loadRevisions]);

  const handleSnapshotDraft = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ data: StudioRevisionRow }>('/studio/revisions/draft', {
        method: 'POST',
        body: JSON.stringify({
          appId: appId ?? null,
          label: newLabel.trim() || `Snapshot ${new Date().toISOString().slice(0, 10)}`,
          changeSummary: 'Captured current live configuration as draft revision',
        }),
      });
      setNewLabel('');
      setSelectedId(res.data.id);
      pushToast({ type: 'success', title: `Created draft #${res.data.revisionNumber}` });
      await loadRevisions();
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof Error ? err.message : 'Could not create draft.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAction = async (revId: number, action: 'validate' | 'publish' | 'verify' | 'rollback') => {
    setBusy(true);
    try {
      await apiRequest(`/studio/revisions/${revId}/${action}`, { method: 'POST' });
      setConfirmPublishId(null);
      const msgs = {
        validate: 'Validation complete',
        publish: 'Published to D1 live config',
        verify: 'Backend payload hash verified (no-store)',
        rollback: 'Rolled back cleanly and audited',
      };
      pushToast({ type: 'success', title: msgs[action] });
      await loadRevisions();
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof Error ? err.message : `Action "${action}" failed.` });
    } finally {
      setBusy(false);
    }
  };

  const selected = revisions.find((r) => r.id === selectedId) ?? revisions[0] ?? null;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            {heading}
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadRevisions()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          {canManage && mode !== 'rollback' && (
            <div className="flex items-center gap-2">
              <input
                aria-label="Draft revision label"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Draft label..."
                className="h-9 w-40 rounded-lg border border-slate-200 bg-white px-2.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSnapshotDraft()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-medium whitespace-nowrap text-white hover:bg-blue-700 disabled:opacity-50"
              >
                Create Draft Snapshot
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Pipeline Steps Summary */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        <span>Workflow:</span>
        <strong className="text-slate-800 dark:text-slate-200">Draft</strong>
        <span aria-hidden="true">→</span>
        <strong className="text-slate-800 dark:text-slate-200">Validate</strong>
        <span aria-hidden="true">→</span>
        <strong className="text-slate-800 dark:text-slate-200">Preview</strong>
        <span aria-hidden="true">→</span>
        <strong className="text-slate-800 dark:text-slate-200">Confirm</strong>
        <span aria-hidden="true">→</span>
        <strong className="text-slate-800 dark:text-slate-200">Publish</strong>
        <span aria-hidden="true">→</span>
        <strong className="text-slate-800 dark:text-slate-200">Verify</strong>
      </div>

      {loading ? (
        <div className="h-44 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
      ) : revisions.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            No configuration revisions recorded yet
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Connect Candy Mind Match first, then edit Live Game Controls or create a Draft Snapshot
            to start the validated publish workflow.
          </p>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-12 lg:items-start">
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white lg:col-span-5 dark:border-slate-800 dark:bg-slate-900">
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {revisions.map((rev) => {
                const isActive = selected?.id === rev.id;
                return (
                  <li key={rev.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(rev.id)}
                      className={`flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition-colors ${
                        isActive
                          ? 'bg-blue-500/10 text-slate-900 dark:text-slate-100'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold">
                          <span className="font-mono tabular-nums text-blue-600 dark:text-blue-400">
                            #{rev.revisionNumber}
                          </span>{' '}
                          {rev.label}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {rev.status}
                          <span className="mx-1.5">·</span>
                          {rev.diffJson?.length || 0} diff(s)
                          <span className="mx-1.5">·</span>
                          {rev.verifyStatus}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                        {new Date(rev.createdAt).toLocaleDateString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                        })}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {selected && (
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                    Revision #{selected.revisionNumber} — {selected.label}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {selected.changeSummary} · Status: {selected.status} · Verification:{' '}
                    {selected.verifyStatus}
                  </p>
                </div>

                {canManage && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAction(selected.id, 'validate')}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Validate
                    </button>
                    {selected.status !== 'published' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmPublishId(selected.id)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-medium whitespace-nowrap text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Publish
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAction(selected.id, 'verify')}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Verify Backend
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAction(selected.id, 'rollback')}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-500/40 px-3 text-xs font-medium whitespace-nowrap text-amber-700 hover:bg-amber-500/10 disabled:opacity-50 dark:text-amber-300"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Rollback to This
                    </button>
                  </div>
                )}
              </div>

              {confirmPublishId === selected.id && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
                  <span>
                    Confirm publishing Revision #{selected.revisionNumber} to the D1 live config
                    endpoints? This updates <span className="font-mono">/api/v1/sdk/remote-config</span>{' '}
                    immediately.
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmPublishId(null)}
                      className="h-8 rounded border border-slate-400/40 px-3 font-medium"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAction(selected.id, 'publish')}
                      className="h-8 rounded bg-blue-600 px-3 font-medium text-white hover:bg-blue-700"
                    >
                      Confirm &amp; Publish
                    </button>
                  </div>
                </div>
              )}

              {/* Validation output */}
              {(selected.validationJson?.errors?.length || selected.validationJson?.warnings?.length) ? (
                <div className="space-y-1.5 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
                  {selected.validationJson.errors?.map((err, i) => (
                    <p key={`e-${i}`} className="text-red-600 dark:text-red-400">
                      Error: {err}
                    </p>
                  ))}
                  {selected.validationJson.warnings?.map((warn, i) => (
                    <p key={`w-${i}`} className="text-amber-600 dark:text-amber-400">
                      Warning: {warn}
                    </p>
                  ))}
                </div>
              ) : null}

              {/* Verification hash */}
              {selected.verifySha256 && (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-emerald-800 dark:text-emerald-300">
                  <div>
                    Backend payload verified (
                    <code className="font-mono text-[11px]">Cache-Control: no-store</code>).
                    SHA-256:{' '}
                    <span className="break-all font-mono">{selected.verifySha256}</span>
                  </div>
                  <div className="mt-1 text-[11px] opacity-80">
                    Note: Live Android device receipt must still be checked on a real device or
                    heartbeat log.
                  </div>
                </div>
              )}

              {/* Field Diff Preview */}
              <div>
                <h3 className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Configuration Diff Preview ({selected.diffJson?.length || 0} fields)
                </h3>
                {(!selected.diffJson || selected.diffJson.length === 0) ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Matches the baseline live configuration (no field deltas recorded).
                  </p>
                ) : (
                  <div className="max-h-72 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full border-collapse text-left text-[11px]">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                          <th className="px-3 py-2 font-medium">Field Path</th>
                          <th className="px-3 py-2 font-medium">Before</th>
                          <th className="px-3 py-2 font-medium">After</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono dark:divide-slate-800">
                        {selected.diffJson.map((d, idx) => (
                          <tr key={idx}>
                            <td className="px-3 py-2 text-slate-800 dark:text-slate-200">{d.path}</td>
                            <td className="px-3 py-2 text-slate-500 dark:text-slate-400">
                              {JSON.stringify(d.before)}
                            </td>
                            <td className="px-3 py-2 text-blue-600 dark:text-blue-400">
                              {JSON.stringify(d.after)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
