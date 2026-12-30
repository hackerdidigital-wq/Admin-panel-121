import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileArchive,
  FileCode2,
  Loader2,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import { useToast } from '../common/Toast';
import type { ConnectedAppRecord } from '../../contexts/AppScopeContext';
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

interface SourceZipUploadPanelProps {
  onCreatedApp: (app: ConnectedAppRecord, initialApiKey: string | null) => Promise<void> | void;
  onCancel?: () => void;
}

export const SourceZipUploadPanel: React.FC<SourceZipUploadPanelProps> = ({
  onCreatedApp,
  onCancel,
}) => {
  const { pushToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [appName, setAppName] = useState('');
  const [packageName, setPackageName] = useState('');
  const [appDescription, setAppDescription] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<SourceUploadProgress | null>(null);
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Post-extraction state
  const [snapshot, setSnapshot] = useState<SnapshotSummary | null>(null);
  const [features, setFeatures] = useState<FeatureInventoryRow[]>([]);
  const [proposals, setProposals] = useState<ControlProposalRow[]>([]);
  const [selectedFeatureKeys, setSelectedFeatureKeys] = useState<Set<string>>(new Set());

  // Analysis state
  const [analysisMode, setAnalysisMode] = useState<'hybrid' | 'deterministic' | 'ai'>('hybrid');
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisPercent, setAnalysisPercent] = useState(0);
  const [analysisResult, setAnalysisResult] = useState<{
    aiStatus: string;
    aiError?: string;
    model: string;
    report?: Record<string, unknown>;
  } | null>(null);

  // Review / commit state
  const [showReport, setShowReport] = useState(false);
  const [showControlsStep, setShowControlsStep] = useState(false);
  const [committing, setCommitting] = useState(false);

  const handleFilePick = (file: File | null) => {
    setErrorMsg(null);
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setErrorMsg('Only a single .zip archive is supported. Do not upload individual source files.');
      return;
    }
    setSelectedFile(file);
  };

  const handleUploadAndExtract = async () => {
    if (!selectedFile) {
      setErrorMsg('Please select a source code .zip file first.');
      return;
    }
    setErrorMsg(null);
    setUploading(true);
    try {
      const res = await uploadSourceZipChunked({
        file: selectedFile,
        mode: 'draft',
        draftName: appName.trim(),
        draftPackageName: packageName.trim(),
        draftDescription: appDescription.trim(),
        onProgress: setProgress,
      });
      setSnapshot(res.snapshot);
      setFeatures(res.features);
      setProposals(res.proposals);
      setSelectedFeatureKeys(new Set(res.proposals.map((p) => p.featureKey)));
      if (!packageName.trim() && res.snapshot.detectedPackageName) {
        setPackageName(res.snapshot.detectedPackageName);
      }
      if (!appName.trim()) {
        const guessed = selectedFile.name.replace(/\.zip$/i, '').replace(/[-_]+/g, ' ').trim();
        if (guessed) setAppName(guessed);
      }
      pushToast({
        type: 'success',
        title: 'ZIP validated & extracted automatically',
        description: `${res.snapshot.extractedFilesCount} clean files indexed (${res.snapshot.ignoredEntriesCount} ignored, ${res.snapshot.blockedEntriesCount} blocked).`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'ZIP upload/extraction failed.';
      setErrorMsg(message);
      pushToast({ type: 'error', title: 'ZIP extraction failed', description: message });
    } finally {
      setUploading(false);
    }
  };

  const handleStartAnalysis = async () => {
    if (!snapshot) return;
    setErrorMsg(null);
    setAnalyzing(true);
    setAnalysisPercent(25);
    try {
      const timer = setInterval(() => {
        setAnalysisPercent((prev) => (prev < 85 ? prev + 15 : prev));
      }, 600);
      const res = await apiRequest<{
        ok: boolean;
        run: {
          model: string;
          aiStatus: string;
          aiError?: string;
          report: Record<string, unknown>;
        };
        features: FeatureInventoryRow[];
        proposals: ControlProposalRow[];
      }>(`/source-drafts/${snapshot.id}/analyze`, {
        method: 'POST',
        body: JSON.stringify({ mode: analysisMode }),
      });
      clearInterval(timer);
      setAnalysisPercent(100);
      setFeatures(res.features || []);
      setProposals(res.proposals || []);
      setSelectedFeatureKeys(new Set((res.proposals || []).map((p) => p.featureKey)));
      setAnalysisResult({
        aiStatus: res.run.aiStatus,
        aiError: res.run.aiError,
        model: res.run.model,
        report: res.run.report,
      });
      setShowReport(true);
      pushToast({
        type: 'success',
        title: 'Source code analysis complete',
        description:
          res.run.aiStatus === 'completed'
            ? `Verified ${res.features.length} features with ${res.run.model}.`
            : `Verified ${res.features.length} features via deterministic scan (${res.run.aiStatus}).`,
      });
    } catch (err) {
      setAnalysisPercent(0);
      const message = err instanceof Error ? err.message : 'Analysis failed.';
      setErrorMsg(message);
      pushToast({ type: 'error', title: 'Analysis failed', description: message });
    } finally {
      setAnalyzing(false);
    }
  };

  const toggleProposalKey = (key: string) => {
    setSelectedFeatureKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleCommitWorkspace = async () => {
    if (!snapshot) return;
    setErrorMsg(null);
    const trimmedName = appName.trim();
    const trimmedPkg = packageName.trim();
    if (!trimmedName) {
      setErrorMsg('App Name is required before creating the workspace.');
      return;
    }
    if ((snapshot.detectedPlatform || 'android') === 'android' && !trimmedPkg) {
      setErrorMsg('App ID / Package Name (e.g., com.company.myapp) is required.');
      return;
    }

    setCommitting(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        app: ConnectedAppRecord;
        initialApiKey: string | null;
        approvedControlsCount: number;
      }>(`/source-drafts/${snapshot.id}/commit`, {
        method: 'POST',
        body: JSON.stringify({
          appName: trimmedName,
          packageName: trimmedPkg,
          description: appDescription.trim(),
          platform: snapshot.detectedPlatform || 'android',
          versionName: snapshot.detectedVersionName || '1.0.0',
          versionCode: snapshot.detectedVersionCode || 1,
          approvedFeatureKeys: Array.from(selectedFeatureKeys),
        }),
      });
      pushToast({
        type: 'success',
        title: `Created ${res.app.name} workspace`,
        description: `${res.approvedControlsCount} verified Admin Control(s) provisioned.`,
      });
      await onCreatedApp(res.app, res.initialApiKey);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create workspace.';
      setErrorMsg(message);
      pushToast({ type: 'error', title: 'Workspace creation failed', description: message });
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5 text-xs text-blue-900 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-200">
        <p className="font-semibold">Upload Complete App Source Code (ZIP)</p>
        <p className="mt-1 text-[11px] leading-relaxed opacity-90">
          Upload one full project ZIP (Android Studio / Kotlin / Java / Compose / Backend). The console safely validates, ignores <code className="font-mono">build/</code>, <code className="font-mono">.gradle/</code> &amp; private keystores, redacts secrets, extracts automatically, and prepares verified Admin Controls inside an isolated workspace.
        </p>
      </div>

      {errorMsg && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Step 1: App Identity & ZIP Picker */}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300">App Name *</span>
          <input
            type="text"
            value={appName}
            onChange={(e) => setAppName(e.target.value)}
            placeholder="e.g. Shayari Lok"
            className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300">App ID / Package Name</span>
          <input
            type="text"
            value={packageName}
            onChange={(e) => setPackageName(e.target.value)}
            placeholder="Auto-detected from Gradle / Manifest"
            className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </label>
      </div>

      <label className="block space-y-1">
        <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300">App Description</span>
        <textarea
          rows={2}
          value={appDescription}
          onChange={(e) => setAppDescription(e.target.value)}
          placeholder="Short summary of this app's screens, features, and backend setup (optional)..."
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
        />
      </label>

      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          handleFilePick(e.dataTransfer.files?.[0] || null);
        }}
        className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-center dark:border-slate-700 dark:bg-slate-950/60"
      >
        <FileArchive className="h-7 w-7 text-blue-600 dark:text-blue-400" />
        <p className="mt-2 text-xs font-medium text-slate-800 dark:text-slate-200">
          {selectedFile ? selectedFile.name : 'Drag & drop complete source code ZIP here'}
        </p>
        <p className="mt-0.5 text-[11px] text-slate-500">
          {selectedFile
            ? `${formatBytes(selectedFile.size)} · Ready for secure chunked upload (max 100 MB)`
            : 'Single .zip file only · Never requires manual unzipping or individual file selection'}
        </p>
        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,application/zip"
          aria-label="Upload Source Code ZIP"
          className="sr-only"
          onChange={(e) => handleFilePick(e.target.files?.[0] || null)}
        />
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <Upload className="h-3.5 w-3.5" />
            {selectedFile ? 'Choose Different ZIP' : 'Upload Source Code ZIP'}
          </button>
          <button
            type="button"
            disabled={!selectedFile || uploading}
            onClick={() => void handleUploadAndExtract()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
            {uploading ? 'Uploading & Extracting...' : 'Validate & Extract ZIP'}
          </button>
        </div>
      </div>

      {/* Upload & Extraction Progress */}
      {progress && (
        <div className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-slate-700 dark:text-slate-300">{progress.label}</span>
            <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">{progress.percent}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
            <div
              className="h-full rounded-full bg-blue-600 transition-all duration-300"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
        </div>
      )}

      {/* Step 2: Validation Summary + Start AI Analysis */}
      {snapshot && (
        <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5 dark:border-emerald-900/60 dark:bg-emerald-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
              ZIP Validated &amp; Extracted · Root: <code className="font-mono">{snapshot.detectedRoot || '/'}</code>
            </div>
            <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
              {snapshot.detectedPlatform.toUpperCase()} · {snapshot.detectedPackageName || 'no-package'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
            <div className="rounded-lg bg-white/80 p-2 dark:bg-slate-900/70">
              <p className="text-slate-500">Clean Files</p>
              <p className="font-semibold text-slate-900 dark:text-slate-100">{snapshot.extractedFilesCount}</p>
            </div>
            <div className="rounded-lg bg-white/80 p-2 dark:bg-slate-900/70">
              <p className="text-slate-500">Ignored (build/.gradle)</p>
              <p className="font-semibold text-slate-900 dark:text-slate-100">{snapshot.ignoredEntriesCount}</p>
            </div>
            <div className="rounded-lg bg-white/80 p-2 dark:bg-slate-900/70">
              <p className="text-slate-500">Blocked (keys/unsafe)</p>
              <p className="font-semibold text-slate-900 dark:text-slate-100">{snapshot.blockedEntriesCount}</p>
            </div>
            <div className="rounded-lg bg-white/80 p-2 dark:bg-slate-900/70">
              <p className="text-slate-500">Verified Features</p>
              <p className="font-semibold text-slate-900 dark:text-slate-100">{features.length}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <select
              aria-label="Analysis mode"
              value={analysisMode}
              onChange={(e) => setAnalysisMode(e.target.value as 'hybrid' | 'deterministic' | 'ai')}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="hybrid">Hybrid (Static + Gemini if configured)</option>
              <option value="deterministic">Static Index Only (Zero AI cost)</option>
              <option value="ai">Strict Gemini AI Analysis</option>
            </select>
            <button
              type="button"
              disabled={analyzing}
              onClick={() => void handleStartAnalysis()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {analyzing ? 'Analyzing Source...' : 'Start AI Analysis'}
            </button>
            <button
              type="button"
              onClick={() => setShowReport((v) => !v)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <FileCode2 className="h-3.5 w-3.5" />
              Review Report ({features.length})
            </button>
            <button
              type="button"
              onClick={() => setShowControlsStep(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-medium text-white hover:bg-emerald-700"
            >
              Generate Admin Controls ({proposals.length})
            </button>
          </div>

          {analyzing && (
            <div className="h-1.5 overflow-hidden rounded-full bg-emerald-200 dark:bg-emerald-950">
              <div className="h-full bg-emerald-600 transition-all duration-300" style={{ width: `${analysisPercent}%` }} />
            </div>
          )}

          {analysisResult && (
            <div className="rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] dark:border-slate-800 dark:bg-slate-900">
              <span className="font-semibold">Analysis Status:</span> {analysisResult.aiStatus} · Model:{' '}
              <code className="font-mono">{analysisResult.model}</code>
              {analysisResult.aiStatus === 'skipped_no_api_key' && (
                <p className="mt-1 text-amber-700 dark:text-amber-300">
                  GEMINI_API_KEY is not configured in server secrets yet—deterministic verified feature inventory succeeded without fake AI outputs.
                </p>
              )}
              {analysisResult.aiError && (
                <p className="mt-1 text-red-600 dark:text-red-400">{analysisResult.aiError}</p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Review Report */}
      {showReport && features.length > 0 && (
        <div className="max-h-60 space-y-2 overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Verified Feature Inventory (with exact file citations)
          </p>
          {features.map((ft) => (
            <div key={ft.featureKey} className="rounded-lg border border-slate-100 p-2.5 text-xs dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-900 dark:text-slate-100">{ft.title}</span>
                <span className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-600 dark:border-slate-700 dark:text-slate-300">
                  {ft.status}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500">{ft.description}</p>
              {ft.evidenceJson.slice(0, 2).map((ev, idx) => (
                <p key={idx} className="mt-1 font-mono text-[10px] text-blue-600 dark:text-blue-400">
                  {ev.path}:{ev.line} · {ev.symbol}
                </p>
              ))}
            </div>
          ))}
        </div>
      )}

      {/* Control Generation & Final Approval */}
      {showControlsStep && snapshot && (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Proposed Admin Controls (Verified Features Only)
          </p>
          {proposals.length === 0 ? (
            <p className="text-xs text-slate-500">
              No feature-specific controls matched yet. You can still create the isolated workspace and browse extracted source code.
            </p>
          ) : (
            <div className="max-h-56 space-y-2 overflow-y-auto">
              {proposals.map((p) => {
                const badge = honestyBadgeMeta(p.honestyStatus);
                return (
                  <label
                    key={p.featureKey}
                    className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 p-2.5 text-xs hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40"
                  >
                    <input
                      type="checkbox"
                      checked={selectedFeatureKeys.has(p.featureKey)}
                      onChange={() => toggleProposalKey(p.featureKey)}
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-slate-900 dark:text-slate-100">{p.title}</span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}>
                          {badge.label}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">{p.description}</p>
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="h-9 rounded-lg border border-slate-300 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
            )}
            <button
              type="button"
              disabled={committing}
              onClick={() => void handleCommitWorkspace()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {committing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              {committing ? 'Creating Workspace...' : 'Approve & Create App Workspace'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
