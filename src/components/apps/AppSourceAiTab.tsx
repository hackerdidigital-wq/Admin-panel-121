import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  FileArchive,
  GitCompare,
  History,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { useToast } from '../common/Toast';
import { apiRequest } from '../../lib/api';
import {
  formatBytes,
  honestyBadgeMeta,
  uploadSourceZipChunked,
  type ControlProposalRow,
  type FeatureInventoryRow,
  type SnapshotSummary,
  type SourceUploadProgress,
} from '../../lib/sourceUploadClient';

interface DiffRow {
  id: number;
  baseSnapshotId: number | null;
  targetSnapshotId: number;
  addedFilesCount: number;
  modifiedFilesCount: number;
  removedFilesCount: number;
  addedFeaturesJson: Array<{ featureKey: string; title: string; category: string }>;
  modifiedFeaturesJson: Array<{ featureKey: string; title: string; beforeStatus: string; afterStatus: string }>;
  removedFeaturesJson: Array<{ featureKey: string; title: string; category: string }>;
  apiChangesJson: Array<{ change: string; endpoint: string }>;
  breakingWarningsJson: Array<{ severity: string; message: string }>;
  controlsToUpdateJson: Array<{ title: string; featureKey: string; reason: string }>;
  createdAt: string;
}

interface DeploymentRow {
  id: number;
  actionType: string;
  summary: string;
  status: string;
  createdAt: string;
}

interface ExtractedFileRow {
  id: number;
  relativePath: string;
  category: string;
  sizeBytes: number;
  lineCount: number;
  isText: boolean;
}

interface AppSourceAiTabProps {
  appId: number;
  appName: string;
  canUpload: boolean;
  canAnalyze: boolean;
  canApprove: boolean;
  onWorkspaceMutated: () => Promise<void> | void;
}

export const AppSourceAiTab: React.FC<AppSourceAiTabProps> = ({
  appId,
  appName,
  canUpload,
  canAnalyze,
  canApprove,
  onWorkspaceMutated,
}) => {
  const { pushToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [subView, setSubView] = useState<'features' | 'controls' | 'diffs' | 'files' | 'history'>('features');
  const [r2Configured, setR2Configured] = useState(false);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [activeSnapshot, setActiveSnapshot] = useState<SnapshotSummary | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotSummary[]>([]);
  const [features, setFeatures] = useState<FeatureInventoryRow[]>([]);
  const [proposals, setProposals] = useState<ControlProposalRow[]>([]);
  const [diffs, setDiffs] = useState<DiffRow[]>([]);
  const [deployments, setDeployments] = useState<DeploymentRow[]>([]);

  // Upload / replace state
  const [replacing, setReplacing] = useState(false);
  const [progress, setProgress] = useState<SourceUploadProgress | null>(null);
  const [versionLabel, setVersionLabel] = useState('');
  const [analyzing, setAnalyzing] = useState(false);

  // Source file browser state
  const [sourceFiles, setSourceFiles] = useState<ExtractedFileRow[]>([]);
  const [selectedFileContent, setSelectedFileContent] = useState<{ path: string; content: string } | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);

  // Integration bundle drawer
  const [bundleModal, setBundleModal] = useState<{
    title: string;
    honestyStatus: string;
    bundle: ControlProposalRow['integrationBundleJson'];
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        r2Configured: boolean;
        geminiConfigured: boolean;
        activeSnapshot: SnapshotSummary | null;
        snapshots: SnapshotSummary[];
        features: FeatureInventoryRow[];
        proposals: ControlProposalRow[];
        diffs: DiffRow[];
        deployments: DeploymentRow[];
      }>(`/apps/${appId}/source/snapshots`);
      setR2Configured(res.r2Configured);
      setGeminiConfigured(res.geminiConfigured);
      setActiveSnapshot(res.activeSnapshot);
      setSnapshots(res.snapshots || []);
      setFeatures(res.features || []);
      setProposals(res.proposals || []);
      setDiffs(res.diffs || []);
      setDeployments(res.deployments || []);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to load source analyzer data',
        description: err instanceof Error ? err.message : 'Server error.',
      });
    } finally {
      setLoading(false);
    }
  }, [appId, pushToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadFiles = useCallback(
    async (snapId: number) => {
      setLoadingFiles(true);
      try {
        const res = await apiRequest<{ files: ExtractedFileRow[] }>(`/apps/${appId}/source/snapshots/${snapId}/files`);
        setSourceFiles(res.files || []);
      } catch {
        setSourceFiles([]);
      } finally {
        setLoadingFiles(false);
      }
    },
    [appId]
  );

  useEffect(() => {
    if (subView === 'files' && activeSnapshot) {
      void loadFiles(activeSnapshot.id);
    }
  }, [subView, activeSnapshot, loadFiles]);

  const handleReplaceZip = async (file: File | null) => {
    if (!file) return;
    setReplacing(true);
    try {
      const res = await uploadSourceZipChunked({
        file,
        mode: 'app',
        appId,
        versionLabel: versionLabel.trim() || undefined,
        onProgress: setProgress,
      });
      setVersionLabel('');
      pushToast({
        type: 'success',
        title: 'New source ZIP extracted & staged',
        description: res.diff
          ? 'Version diff computed against your active snapshot. Review before promoting.'
          : `${res.snapshot.extractedFilesCount} clean files indexed. Existing live settings untouched.`,
      });
      await loadData();
      if (res.diff) setSubView('diffs');
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Replace ZIP failed',
        description: err instanceof Error ? err.message : 'Could not process ZIP.',
      });
    } finally {
      setReplacing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRunAnalysis = async (snapId: number) => {
    setAnalyzing(true);
    try {
      const res = await apiRequest<{
        run: { aiStatus: string; model: string };
        features: FeatureInventoryRow[];
      }>(`/apps/${appId}/source/snapshots/${snapId}/analyze`, {
        method: 'POST',
        body: JSON.stringify({ mode: geminiConfigured ? 'hybrid' : 'deterministic' }),
      });
      pushToast({
        type: 'success',
        title: 'Analysis complete',
        description: `${res.features.length} verified features (${res.run.model} · ${res.run.aiStatus}).`,
      });
      await loadData();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Analysis failed',
        description: err instanceof Error ? err.message : 'Server error.',
      });
    } finally {
      setAnalyzing(false);
    }
  };

  const handlePromoteOrRollback = async (snapId: number, action: 'promote' | 'rollback') => {
    try {
      await apiRequest(`/apps/${appId}/source/snapshots/${snapId}/${action}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      pushToast({
        type: 'success',
        title: action === 'promote' ? 'Snapshot promoted as active' : 'Rolled back to snapshot',
        description: 'Existing AdMob, store offers, push credentials & live configs were preserved.',
      });
      await loadData();
      await onWorkspaceMutated();
    } catch (err) {
      pushToast({
        type: 'error',
        title: `Failed to ${action}`,
        description: err instanceof Error ? err.message : 'Permission or server error.',
      });
    }
  };

  const handleControlDecision = async (proposalId: number, decision: 'approve' | 'reject') => {
    try {
      await apiRequest(`/apps/${appId}/controls/proposals/${proposalId}/${decision}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      pushToast({
        type: 'success',
        title: decision === 'approve' ? 'Admin Control approved & provisioned' : 'Proposal rejected',
      });
      await loadData();
      await onWorkspaceMutated();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Action failed',
        description: err instanceof Error ? err.message : 'Server error.',
      });
    }
  };

  const handleOpenBundle = async (p: ControlProposalRow) => {
    setBundleModal({
      title: p.title,
      honestyStatus: p.honestyStatus,
      bundle: p.integrationBundleJson || {},
    });
  };

  const handleOpenFile = async (snapId: number, fileId: number) => {
    try {
      const res = await apiRequest<{ file: { relativePath: string; contentText: string; isText: boolean } }>(
        `/apps/${appId}/source/snapshots/${snapId}/files/${fileId}`
      );
      setSelectedFileContent({
        path: res.file.relativePath,
        content: res.file.isText ? res.file.contentText || '(empty text file)' : '(binary asset metadata only)',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Cannot open file',
        description: err instanceof Error ? err.message : 'Error reading file.',
      });
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Action Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <FileArchive className="h-4 w-4 text-blue-600" />
            Source Code Analyzer &amp; Dynamic Controls — {appName}
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Storage: <strong className="text-slate-700 dark:text-slate-200">{r2Configured ? 'Cloudflare R2 + D1 Index' : 'Isolated D1 Text Index (R2 optional)'}</strong>
            {' · '}
            AI Engine: <strong className="text-slate-700 dark:text-slate-200">{geminiConfigured ? 'Gemini Ready (Server-side)' : 'Deterministic Ready (GEMINI_API_KEY unset)'}</strong>
          </p>
        </div>

        {canUpload && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={versionLabel}
              onChange={(e) => setVersionLabel(e.target.value)}
              placeholder="Version label (e.g. v1.3.0)"
              className="h-9 w-44 rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,application/zip"
              aria-label="Upload or Replace Source Code ZIP"
              className="sr-only"
              onChange={(e) => void handleReplaceZip(e.target.files?.[0] || null)}
            />
            <button
              type="button"
              disabled={replacing}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {replacing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              {replacing ? 'Processing ZIP...' : 'Upload / Replace Source Code ZIP'}
            </button>
          </div>
        )}
      </div>

      {progress && replacing && (
        <div className="space-y-1.5 rounded-lg border border-blue-200 bg-blue-50/70 p-3 dark:border-blue-900 dark:bg-blue-950/30">
          <div className="flex justify-between text-xs text-blue-900 dark:text-blue-200">
            <span>{progress.label}</span>
            <span className="font-mono font-semibold">{progress.percent}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-blue-200 dark:bg-blue-900">
            <div className="h-full bg-blue-600 transition-all" style={{ width: `${progress.percent}%` }} />
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-12 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading snapshots &amp; analysis...
        </div>
      ) : !activeSnapshot ? (
        <div className="rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-6 py-10 text-center dark:border-slate-700 dark:bg-slate-900/40">
          <FileArchive className="mx-auto h-8 w-8 text-slate-400" />
          <p className="mt-2 text-sm font-medium text-slate-800 dark:text-slate-200">No source code ZIP uploaded yet for {appName}</p>
          <p className="mt-1 text-xs text-slate-500">
            Upload the complete project ZIP to automatically detect features, generate verified Admin Controls, and compare future updates—without affecting live configs.
          </p>
        </div>
      ) : (
        <>
          {/* Active Snapshot Summary Strip */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-[11px] text-slate-500">Active Snapshot</p>
              <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                {activeSnapshot.versionLabel} · {activeSnapshot.originalFilename}
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                {formatBytes(activeSnapshot.compressedBytes)} → {activeSnapshot.extractedFilesCount} clean files
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-[11px] text-slate-500">Verified Features</p>
              <p className="mt-1 text-xl font-semibold text-slate-900 dark:text-slate-100">{features.length}</p>
              <p className="text-[10px] text-slate-500">Root: {activeSnapshot.detectedRoot || '/'}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-[11px] text-slate-500">Control Proposals</p>
              <p className="mt-1 text-xl font-semibold text-slate-900 dark:text-slate-100">
                {proposals.filter((p) => p.status === 'approved').length} / {proposals.length}
              </p>
              <p className="text-[10px] text-slate-500">Approved &amp; active in workspace</p>
            </div>
            <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-[11px] text-slate-500">AI Review</p>
              {canAnalyze && (
                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() => void handleRunAnalysis(activeSnapshot.id)}
                  className="mt-1.5 inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-blue-600 dark:hover:bg-blue-500"
                >
                  {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  {analyzing ? 'Analyzing...' : 'Re-Run Analysis'}
                </button>
              )}
            </div>
          </div>

          {/* Sub-navigation tabs */}
          <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2 dark:border-slate-800">
            {[
              { id: 'features', label: `Feature Inventory (${features.length})` },
              { id: 'controls', label: `Admin Controls (${proposals.length})` },
              { id: 'diffs', label: `Version Diffs (${diffs.length})` },
              { id: 'files', label: `Extracted Files (${activeSnapshot.extractedFilesCount})` },
              { id: 'history', label: `Snapshots & Rollback (${snapshots.length})` },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubView(item.id as typeof subView)}
                className={`h-8 rounded-lg px-3 text-xs font-medium transition ${
                  subView === item.id
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Sub-view 1: Features */}
          {subView === 'features' && (
            <div className="grid gap-3 md:grid-cols-2">
              {features.map((ft) => (
                <div key={ft.id} className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">{ft.title}</p>
                      <p className="text-[10px] uppercase tracking-wide text-slate-500">{ft.category.replace('_', ' ')}</p>
                    </div>
                    <span className="rounded border border-slate-200 px-2 py-0.5 text-[10px] font-medium uppercase text-slate-700 dark:border-slate-700 dark:text-slate-300">
                      {ft.status}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">{ft.description}</p>
                  {ft.existingApiMatch && (
                    <p className="mt-2 text-[11px] text-emerald-700 dark:text-emerald-400">
                      <ShieldCheck className="mr-1 inline h-3.5 w-3.5" />
                      API Match: <code className="font-mono">{ft.existingApiMatch}</code>
                    </p>
                  )}
                  {ft.missingApiSpec && (
                    <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                      Gap: {ft.missingApiSpec}
                    </p>
                  )}
                  <div className="mt-2.5 space-y-1 border-t border-slate-100 pt-2 dark:border-slate-800">
                    {ft.evidenceJson.slice(0, 3).map((ev, idx) => (
                      <p key={idx} className="truncate font-mono text-[10px] text-blue-600 dark:text-blue-400">
                        {ev.path}:{ev.line} ({ev.symbol})
                      </p>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Sub-view 2: Controls */}
          {subView === 'controls' && (
            <div className="space-y-3">
              {proposals.map((p) => {
                const badge = honestyBadgeMeta(p.honestyStatus);
                return (
                  <div key={p.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">{p.title}</span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}>
                          {badge.label}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {p.status}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500">{p.description}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleOpenBundle(p)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
                      >
                        <Code2 className="h-3.5 w-3.5" />
                        Integration Bundle
                      </button>
                      {canApprove && p.status !== 'approved' && (
                        <button
                          type="button"
                          onClick={() => void handleControlDecision(p.id, 'approve')}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-medium text-white hover:bg-emerald-700"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Approve
                        </button>
                      )}
                      {canApprove && p.status === 'proposed' && (
                        <button
                          type="button"
                          onClick={() => void handleControlDecision(p.id, 'reject')}
                          className="h-8 rounded-lg border border-red-200 px-2.5 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-red-900 dark:text-red-400"
                        >
                          Reject
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Sub-view 3: Diffs */}
          {subView === 'diffs' && (
            <div className="space-y-3">
              {diffs.length === 0 ? (
                <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900">
                  Upload a newer ZIP version using <strong>Upload / Replace Source Code ZIP</strong> to automatically generate a structural and feature diff.
                </p>
              ) : (
                diffs.map((d) => (
                  <div key={d.id} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-semibold">
                        <GitCompare className="h-4 w-4 text-blue-600" />
                        Snapshot Diff #{d.targetSnapshotId} vs #{d.baseSnapshotId ?? 'none'}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        +{d.addedFilesCount} added · ~{d.modifiedFilesCount} modified · -{d.removedFilesCount} removed
                      </span>
                    </div>
                    {d.breakingWarningsJson.length > 0 && (
                      <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
                        {d.breakingWarningsJson.map((w, idx) => (
                          <p key={idx} className="flex items-start gap-1.5">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{w.message}</span>
                          </p>
                        ))}
                      </div>
                    )}
                    <div className="grid gap-3 sm:grid-cols-3 text-xs">
                      <div>
                        <p className="font-semibold text-emerald-700 dark:text-emerald-400">Added Features ({d.addedFeaturesJson.length})</p>
                        {d.addedFeaturesJson.map((f, i) => <p key={i} className="mt-1 text-[11px]">+ {f.title}</p>)}
                      </div>
                      <div>
                        <p className="font-semibold text-blue-700 dark:text-blue-400">Modified ({d.modifiedFeaturesJson.length})</p>
                        {d.modifiedFeaturesJson.map((f, i) => <p key={i} className="mt-1 text-[11px]">~ {f.title} ({f.beforeStatus} → {f.afterStatus})</p>)}
                      </div>
                      <div>
                        <p className="font-semibold text-red-700 dark:text-red-400">Removed ({d.removedFeaturesJson.length})</p>
                        {d.removedFeaturesJson.map((f, i) => <p key={i} className="mt-1 text-[11px]">- {f.title}</p>)}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Sub-view 4: Files */}
          {subView === 'files' && (
            <div className="grid gap-4 lg:grid-cols-5">
              <div className="max-h-96 overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
                {loadingFiles ? (
                  <p className="p-4 text-xs text-slate-500">Loading files...</p>
                ) : (
                  sourceFiles.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => void handleOpenFile(activeSnapshot.id, f.id)}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <span className="truncate font-mono text-slate-800 dark:text-slate-200">{f.relativePath}</span>
                      <span className="ml-2 shrink-0 text-[10px] text-slate-400">{f.lineCount}L</span>
                    </button>
                  ))
                )}
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-950 p-3 text-slate-100 dark:border-slate-800 lg:col-span-3">
                <p className="mb-2 font-mono text-[11px] text-blue-300">
                  {selectedFileContent ? selectedFileContent.path : 'Select a file to preview (secrets automatically redacted)'}
                </p>
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-slate-200">
                  {selectedFileContent ? selectedFileContent.content : '// Click any extracted file on the left to inspect it.'}
                </pre>
              </div>
            </div>
          )}

          {/* Sub-view 5: Snapshots & Deployment History */}
          {subView === 'history' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-2">
                <p className="flex items-center gap-1.5 text-xs font-semibold">
                  <History className="h-4 w-4 text-blue-600" /> Source Snapshots
                </p>
                {snapshots.map((s) => (
                  <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
                    <div>
                      <p className="font-semibold">
                        {s.versionLabel} {s.isActive && <span className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">ACTIVE</span>}
                      </p>
                      <p className="font-mono text-[10px] text-slate-500">{s.originalFilename} · {s.extractedFilesCount} files</p>
                    </div>
                    {canApprove && !s.isActive && (
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handlePromoteOrRollback(s.id, 'promote')}
                          className="h-7 rounded-lg bg-blue-600 px-2.5 text-[11px] font-medium text-white hover:bg-blue-700"
                        >
                          Promote
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePromoteOrRollback(s.id, 'rollback')}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700"
                        >
                          <RotateCcw className="h-3 w-3" /> Rollback
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="space-y-2">
                <p className="text-xs font-semibold">Deployment &amp; Approval Log</p>
                {deployments.length === 0 ? (
                  <p className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900">No deployment actions yet.</p>
                ) : (
                  deployments.map((dep) => (
                    <div key={dep.id} className="rounded-xl border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
                      <p className="font-medium text-slate-900 dark:text-slate-100">{dep.summary}</p>
                      <p className="mt-1 font-mono text-[10px] text-slate-500">{dep.actionType} · {new Date(dep.createdAt).toLocaleString()}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Integration Bundle Modal */}
      {bundleModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">{bundleModal.title} — Integration Bundle</h3>
                <p className="mt-0.5 text-[11px] text-slate-500">{bundleModal.bundle.verificationNote}</p>
              </div>
              <button
                type="button"
                aria-label="Close integration bundle"
                onClick={() => setBundleModal(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <p className="mb-1 text-[11px] font-semibold">SQL Migration Draft</p>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-emerald-300">
                  {bundleModal.bundle.sqlMigration || '-- None needed'}
                </pre>
              </div>
              <div>
                <p className="mb-1 text-[11px] font-semibold">Backend / API Route</p>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-blue-300">
                  {bundleModal.bundle.workerRouteSnippet || '// Existing route'}
                </pre>
              </div>
              <div>
                <p className="mb-1 text-[11px] font-semibold">Android Kotlin Snippet</p>
                <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-amber-200">
                  {bundleModal.bundle.androidKotlinSnippet || '// Existing SDK client'}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
