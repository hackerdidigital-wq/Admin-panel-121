import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileJson2,
  History,
  KeyRound,
  Lock,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { ApiError, apiRequest } from '../../lib/api';
import {
  buildAllSafeConfigDetails,
  buildSafeDiagnosticReport,
  SAFE_SDK_ENDPOINTS,
} from '../../lib/clipboard';
import {
  MAX_SERVICE_ACCOUNT_JSON_BYTES,
  type FirebaseVaultStatus,
  type FirebaseVaultVerificationReport,
  type PublicFirebaseVaultState,
} from '../../lib/firebaseVault';
import { useAuth } from '../../contexts/AuthContext';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { CopyButton } from '../common/CopyButton';
import { useToast } from '../common/Toast';

interface VaultAppSummary {
  id: number;
  name: string;
  packageName: string;
  currentVersion: string;
  vaultStatus: FirebaseVaultStatus;
  projectId: string;
  approvedProjectId: string;
}

interface VaultAuditRow {
  id: number;
  actorEmail: string;
  action: string;
  module: string;
  targetType: string;
  targetId: string;
  status: string;
  details: Record<string, unknown>;
  createdAt: string;
}

interface VaultStatusResponse {
  apps: VaultAppSummary[];
  selectedApp: {
    id: number;
    name: string;
    packageName: string;
    currentVersion: string;
    currentVersionCode: number | null;
  } | null;
  vault: PublicFirebaseVaultState | null;
  pushConfig: {
    configured: boolean;
    projectId: string;
    firebaseProjectId: string;
    clientEmailMasked: string;
    defaultTopic: string;
    updatedAt: string | null;
    registeredDevicesCount: number;
  } | null;
  encryption: {
    configured: boolean;
    algorithm: string;
    keyIdPreview: string;
    prevKeyConfigured: boolean;
    productionMode: boolean;
  };
  conflict: {
    id: string;
    field: string;
    existingCodeValue: string;
    royal200SpecValue: string;
    resolutionStatus: string;
    verificationGuidance: string;
  } | null;
  safeIntegrationSummary: string;
  auditLogs: VaultAuditRow[];
  reauthStatus: {
    unlocked: boolean;
    expiresAt: string | null;
    twoFactorVerified: boolean;
    requiresTwoFactor: boolean;
  };
}

const STATUS_META: Record<
  FirebaseVaultStatus,
  { label: string; toneClass: string }
> = {
  not_configured: { label: 'Not Configured', toneClass: 'text-slate-600 dark:text-slate-400' },
  file_uploaded: { label: 'File Uploaded', toneClass: 'text-blue-600 dark:text-blue-400' },
  verification_running: {
    label: 'Verification Running',
    toneClass: 'text-blue-600 dark:text-blue-400',
  },
  json_valid: { label: 'JSON Valid', toneClass: 'text-blue-600 dark:text-blue-400' },
  project_matched: { label: 'Project Matched', toneClass: 'text-blue-600 dark:text-blue-400' },
  oauth_authenticated: {
    label: 'OAuth Authenticated',
    toneClass: 'text-blue-600 dark:text-blue-400',
  },
  fcm_authorized: { label: 'FCM Authorized', toneClass: 'text-emerald-600 dark:text-emerald-400' },
  active: { label: 'Active', toneClass: 'text-emerald-600 dark:text-emerald-400' },
  failed: { label: 'Failed', toneClass: 'text-rose-600 dark:text-rose-400' },
  disabled: { label: 'Disabled', toneClass: 'text-amber-600 dark:text-amber-400' },
  revoked: { label: 'Revoked', toneClass: 'text-rose-600 dark:text-rose-400' },
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export const FirebaseSecurityVaultPage: React.FC = () => {
  const { adminUser, hasPerm } = useAuth();
  const { pushToast } = useToast();
  const canManage = hasPerm('apps.manage');

  // Vault unlock token stays STRICTLY in React memory (never localStorage or sessionStorage)
  const [vaultGrantToken, setVaultGrantToken] = useState<string | null>(null);
  const [vaultExpiresAt, setVaultExpiresAt] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);

  // Re-auth form state
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [requiresTotp, setRequiresTotp] = useState(Boolean(adminUser?.twoFactorEnabled));
  const [unlocking, setUnlocking] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);

  // Loaded Vault state
  const [selectedAppId, setSelectedAppId] = useState<number | null>(null);
  const [data, setData] = useState<VaultStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // Approved project editor
  const [approvedProjectDraft, setApprovedProjectDraft] = useState('');
  const [defaultTopicDraft, setDefaultTopicDraft] = useState('all_users');
  const [savingApproved, setSavingApproved] = useState(false);

  // One-file upload state (raw file text is cleared immediately after server submission)
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [dragging, setDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<{
    name: string;
    size: number;
    content: string;
  } | null>(null);
  const [localUiStatus, setLocalUiStatus] = useState<FirebaseVaultStatus | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [latestReport, setLatestReport] = useState<FirebaseVaultVerificationReport | null>(null);

  // Confirmation dialogs
  const [replacePrompt, setReplacePrompt] = useState<{
    open: boolean;
    existingProjectId: string;
    existingMaskedEmail: string;
    report: FirebaseVaultVerificationReport | null;
    pendingFile: { name: string; size: number; content: string } | null;
  }>({
    open: false,
    existingProjectId: '',
    existingMaskedEmail: '',
    report: null,
    pendingFile: null,
  });
  const [confirmAction, setConfirmAction] = useState<{
    open: boolean;
    action: 'disable' | 'enable' | 'revoke' | 'restore_previous' | 'rotate_key' | null;
    title: string;
    description: string;
    confirmLabel: string;
    destructive: boolean;
  }>({
    open: false,
    action: null,
    title: '',
    description: '',
    confirmLabel: 'Confirm',
    destructive: false,
  });
  const [actionBusy, setActionBusy] = useState(false);
  const [verifyingStored, setVerifyingStored] = useState(false);

  const authHeaders = useMemo<Record<string, string>>(() => {
    const headers: Record<string, string> = {};
    if (vaultGrantToken) {
      headers['X-Vault-Reauth-Token'] = vaultGrantToken;
    }
    return headers;
  }, [vaultGrantToken]);

  const loadVaultStatus = useCallback(
    async (overrideAppId?: number | null) => {
      setLoading(true);
      try {
        const targetId = overrideAppId !== undefined ? overrideAppId : selectedAppId;
        const qs = targetId ? `?appId=${targetId}` : '';
        const res = await apiRequest<VaultStatusResponse>(`/vault/firebase/status${qs}`, {
          headers: vaultGrantToken ? { 'X-Vault-Reauth-Token': vaultGrantToken } : undefined,
        });
        setData(res);
        setRequiresTotp(Boolean(res.reauthStatus.requiresTwoFactor));
        if (res.selectedApp && res.selectedApp.id !== selectedAppId) {
          setSelectedAppId(res.selectedApp.id);
        }
        setApprovedProjectDraft(res.vault?.approvedProjectId || '');
        setDefaultTopicDraft(res.vault?.defaultTopic || 'all_users');
        if (res.vault?.lastVerificationReport) {
          setLatestReport(res.vault.lastVerificationReport);
        }
        if (vaultGrantToken && !res.reauthStatus.unlocked) {
          setVaultGrantToken(null);
          setVaultExpiresAt(null);
        }
      } catch (err) {
        pushToast({
          type: 'error',
          title: 'Failed to load Security Vault status',
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        setLoading(false);
      }
    },
    [pushToast, selectedAppId, vaultGrantToken]
  );

  useEffect(() => {
    void loadVaultStatus();
  }, [loadVaultStatus]);

  // Countdown timer for active Vault unlock grant
  useEffect(() => {
    if (!vaultExpiresAt || !vaultGrantToken) {
      setRemainingSeconds(0);
      return;
    }
    const tick = () => {
      const diff = Math.max(0, Math.floor((new Date(vaultExpiresAt).getTime() - Date.now()) / 1000));
      setRemainingSeconds(diff);
      if (diff === 0) {
        setVaultGrantToken(null);
        setVaultExpiresAt(null);
        setSelectedFile(null);
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [vaultExpiresAt, vaultGrantToken]);

  const isUnlocked = Boolean(vaultGrantToken && remainingSeconds > 0);
  const effectiveStatus: FirebaseVaultStatus =
    localUiStatus || data?.vault?.status || 'not_configured';
  const statusMeta = STATUS_META[effectiveStatus] || STATUS_META.not_configured;

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlocking(true);
    setReauthError(null);
    try {
      const res = await apiRequest<{
        unlocked: boolean;
        vaultGrantToken: string;
        expiresAt: string;
      }>('/vault/firebase/reauth', {
        method: 'POST',
        body: JSON.stringify({
          password,
          totpCode: totpCode.trim() || undefined,
        }),
      });
      setVaultGrantToken(res.vaultGrantToken);
      setVaultExpiresAt(res.expiresAt);
      setPassword('');
      setTotpCode('');
      pushToast({ type: 'success', title: 'Security Vault unlocked for 10 minutes' });
    } catch (err) {
      if (err instanceof ApiError && err.data?.requiresTwoFactor) {
        setRequiresTotp(true);
      }
      setReauthError(err instanceof Error ? err.message : 'Unable to unlock Security Vault.');
    } finally {
      setUnlocking(false);
    }
  };

  const handleLock = async () => {
    try {
      await apiRequest('/vault/firebase/lock', {
        method: 'POST',
        headers: authHeaders,
      });
    } catch {
      // Lock client state regardless
    }
    setVaultGrantToken(null);
    setVaultExpiresAt(null);
    setSelectedFile(null);
    setLocalUiStatus(null);
    pushToast({ type: 'info', title: 'Security Vault locked' });
  };

  const handleSaveApprovedProject = async (explicitProjectId?: string) => {
    if (!data?.selectedApp) return;
    const candidate = (explicitProjectId ?? approvedProjectDraft).trim().toLowerCase();
    if (!candidate) {
      pushToast({ type: 'warning', title: 'Enter a valid Firebase Project ID first' });
      return;
    }
    setSavingApproved(true);
    try {
      await apiRequest('/vault/firebase/approved-project', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          appId: data.selectedApp.id,
          approvedProjectId: candidate,
        }),
      });
      setApprovedProjectDraft(candidate);
      pushToast({ type: 'success', title: `Approved production project set to "${candidate}"` });
      await loadVaultStatus(data.selectedApp.id);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Could not save approved project',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingApproved(false);
    }
  };

  const ingestFile = async (file: File | null | undefined) => {
    if (!file) return;
    setUploadError(null);
    if (!file.name.toLowerCase().endsWith('.json')) {
      setUploadError('Only .json Firebase Admin SDK Service Account files are accepted.');
      return;
    }
    if (file.size > MAX_SERVICE_ACCOUNT_JSON_BYTES) {
      setUploadError(
        `File is ${formatBytes(file.size)}, which exceeds the 64 KB safety limit.`
      );
      return;
    }
    if (file.size === 0) {
      setUploadError('The selected JSON file is empty.');
      return;
    }
    try {
      const content = await file.text();
      setSelectedFile({ name: file.name, size: file.size, content });
      setLocalUiStatus('file_uploaded');
    } catch {
      setUploadError('Could not read the selected file.');
    }
  };

  const submitUpload = async (
    fileToSubmit: { name: string; size: number; content: string },
    replaceConfirmed = false
  ) => {
    if (!data?.selectedApp) return;
    if (!approvedProjectDraft.trim()) {
      setUploadError('Select and confirm the approved production Firebase Project ID first.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setUploading(true);
    setUploadError(null);
    setLocalUiStatus('verification_running');

    try {
      const res = await apiRequest<{
        ok: boolean;
        encryptionConfigured: boolean;
        vault: PublicFirebaseVaultState;
        verificationReport: FirebaseVaultVerificationReport;
      }>('/vault/firebase/upload-and-activate', {
        method: 'POST',
        headers: authHeaders,
        signal: controller.signal,
        body: JSON.stringify({
          appId: data.selectedApp.id,
          filename: fileToSubmit.name,
          fileSizeBytes: fileToSubmit.size,
          serviceAccountJson: fileToSubmit.content,
          approvedProjectId: approvedProjectDraft.trim().toLowerCase(),
          defaultTopic: defaultTopicDraft.trim() || 'all_users',
          replaceConfirmed,
        }),
      });

      // Immediately discard raw JSON content from browser memory
      setSelectedFile(null);
      setReplacePrompt((p) => ({ ...p, open: false, pendingFile: null }));
      setLatestReport(res.verificationReport);
      setLocalUiStatus(null);
      pushToast({
        type: 'success',
        title: res.encryptionConfigured
          ? 'Firebase credential verified, encrypted, and activated'
          : 'Firebase credential verified and activated (local dev key not set)',
      });
      await loadVaultStatus(data.selectedApp.id);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setLocalUiStatus('file_uploaded');
        setUploadError('Verification cancelled before activation.');
        return;
      }
      if (err instanceof ApiError) {
        const report = err.data?.verificationReport as FirebaseVaultVerificationReport | undefined;
        if (report) setLatestReport(report);

        if (err.status === 409 && err.data?.code === 'REPLACEMENT_CONFIRMATION_REQUIRED') {
          setLocalUiStatus('fcm_authorized');
          setReplacePrompt({
            open: true,
            existingProjectId: String(err.data.existingProjectId || ''),
            existingMaskedEmail: String(err.data.existingMaskedEmail || ''),
            report: report || null,
            pendingFile: fileToSubmit,
          });
          return;
        }
        if (err.status === 403 && String(err.data?.code || '').startsWith('VAULT_REAUTH')) {
          setVaultGrantToken(null);
          setVaultExpiresAt(null);
        }
        setUploadError(err.message);
        setLocalUiStatus(null);
        await loadVaultStatus(data.selectedApp.id);
      } else {
        setUploadError(err instanceof Error ? err.message : 'Verification failed.');
        setLocalUiStatus('failed');
      }
    } finally {
      setUploading(false);
      abortRef.current = null;
    }
  };

  const handleCancelUpload = () => {
    abortRef.current?.abort();
  };

  const handleVerifyStored = async () => {
    if (!data?.selectedApp) return;
    setVerifyingStored(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        verificationReport: FirebaseVaultVerificationReport;
      }>('/vault/firebase/verify', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ appId: data.selectedApp.id }),
      });
      setLatestReport(res.verificationReport);
      pushToast({
        type: 'success',
        title: 'OAuth2 & FCM HTTP v1 permission verified',
        description: 'Dry-run validate_only check passed with zero player messages sent.',
      });
      await loadVaultStatus(data.selectedApp.id);
    } catch (err) {
      if (err instanceof ApiError && err.data?.verificationReport) {
        setLatestReport(err.data.verificationReport as FirebaseVaultVerificationReport);
      }
      pushToast({
        type: 'error',
        title: 'Credential verification failed',
        description: err instanceof Error ? err.message : undefined,
      });
      await loadVaultStatus(data.selectedApp.id);
    } finally {
      setVerifyingStored(false);
    }
  };

  const runLifecycleAction = async () => {
    if (!data?.selectedApp || !confirmAction.action) return;
    setActionBusy(true);
    try {
      await apiRequest('/vault/firebase/action', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          appId: data.selectedApp.id,
          action: confirmAction.action,
        }),
      });
      pushToast({
        type: 'success',
        title: `Credential action completed: ${confirmAction.confirmLabel}`,
      });
      setConfirmAction((p) => ({ ...p, open: false, action: null }));
      await loadVaultStatus(data.selectedApp.id);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Action failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setActionBusy(false);
    }
  };

  const diagnosticReportText = useMemo(() => {
    if (!latestReport || !data?.selectedApp) return '';
    return buildSafeDiagnosticReport({
      diagnosticId: latestReport.diagnosticId,
      appName: data.selectedApp.name,
      packageName: data.selectedApp.packageName,
      approvedProjectId: latestReport.approvedProjectId,
      detectedProjectId: latestReport.detectedProjectId,
      maskedClientEmail: latestReport.maskedClientEmail,
      filename: latestReport.filename,
      fileSizeBytes: latestReport.fileSizeBytes,
      overallStatus: latestReport.overallStatus,
      isRealVerification: latestReport.isRealVerification,
      checkedAt: latestReport.checkedAt,
      steps: latestReport.steps,
    });
  }, [data?.selectedApp, latestReport]);

  const allSafeConfigText = useMemo(() => {
    if (!data?.selectedApp || !data.vault) return '';
    return buildAllSafeConfigDetails(
      {
        appName: data.selectedApp.name,
        packageName: data.selectedApp.packageName,
        currentVersion: data.selectedApp.currentVersion,
        projectId: data.vault.projectId,
        approvedProjectId: data.vault.approvedProjectId,
        maskedClientEmail: data.vault.maskedClientEmail,
        vaultStatus: data.vault.status,
        credentialVersion: data.vault.credentialVersion,
        defaultTopic: data.vault.defaultTopic,
        encryptionConfigured: data.encryption.configured,
        lastVerifiedAt: data.vault.lastVerifiedAt,
        lastSuccessfulTestAt: data.vault.lastSuccessfulTestAt,
      },
      latestReport
        ? {
            diagnosticId: latestReport.diagnosticId,
            appName: data.selectedApp.name,
            packageName: data.selectedApp.packageName,
            approvedProjectId: latestReport.approvedProjectId,
            detectedProjectId: latestReport.detectedProjectId,
            maskedClientEmail: latestReport.maskedClientEmail,
            filename: latestReport.filename,
            fileSizeBytes: latestReport.fileSizeBytes,
            overallStatus: latestReport.overallStatus,
            isRealVerification: latestReport.isRealVerification,
            checkedAt: latestReport.checkedAt,
            steps: latestReport.steps,
          }
        : null
    );
  }, [data, latestReport]);

  const formatRemaining = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const vault = data?.vault;

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
              Security Vault — Firebase & FCM
            </h1>
            <span className={`font-mono text-xs font-semibold uppercase tracking-wide ${statusMeta.toneClass}`}>
              {statusMeta.label}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Upload one Firebase Admin SDK JSON file to verify, encrypt with AES-256-GCM, and activate FCM HTTP v1 automatically across the panel.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data && data.apps.length > 0 && (
            <select
              aria-label="Select application"
              value={selectedAppId ?? ''}
              onChange={(e) => {
                const nextId = Number(e.target.value);
                setSelectedAppId(nextId);
                setSelectedFile(null);
                setUploadError(null);
                setLocalUiStatus(null);
                void loadVaultStatus(nextId);
              }}
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              {data.apps.map((app) => (
                <option key={app.id} value={app.id}>
                  {app.name} ({app.packageName})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void loadVaultStatus()}
            disabled={loading}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {isUnlocked && (
            <button
              type="button"
              onClick={() => void handleLock()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Lock className="h-3.5 w-3.5" />
              <span className="tabular-nums">Lock ({formatRemaining(remainingSeconds)})</span>
            </button>
          )}
        </div>
      </div>

      {/* Status Dashboard Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Active Firebase Project
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span className="truncate font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
              {vault?.projectId || 'Not configured'}
            </span>
            {vault?.projectId && (
              <CopyButton value={vault.projectId} label="Project ID" variant="icon" />
            )}
          </div>
          <div className="mt-1 truncate text-[11px] text-slate-500 dark:text-slate-400">
            {vault?.maskedClientEmail || 'No service account email stored'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Credential Version
          </div>
          <div className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {vault?.credentialVersion ? `v${vault.credentialVersion}` : 'None'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Uploaded: {formatDateTime(vault?.uploadedAt)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Envelope Encryption
          </div>
          <div
            className={`mt-1.5 text-sm font-semibold ${
              data?.encryption.configured
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-amber-600 dark:text-amber-400'
            }`}
          >
            {data?.encryption.configured ? 'AES-256-GCM Ready' : 'Key Missing'}
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
            {data?.encryption.keyIdPreview
              ? `Key ID: ${data.encryption.keyIdPreview}${data.encryption.prevKeyConfigured ? ' (+prev)' : ''}`
              : 'Set PUSH_ENCRYPTION_KEY secret'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Last Verification Test
          </div>
          <div className="mt-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
            {vault?.lastSuccessfulTestAt ? 'Verified' : vault?.lastError ? 'Failed' : 'Not Tested'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Success: {formatDateTime(vault?.lastSuccessfulTestAt)}
          </div>
        </div>
      </div>

      {/* Fresh Re-Authentication Gate */}
      {!isUnlocked ? (
        <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto max-w-md space-y-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                <Lock className="h-5 w-5" strokeWidth={1.8} />
              </div>
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  Re-authenticate to Unlock Vault Controls
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  Confirm your administrator password{requiresTotp ? ' and 6-digit authenticator code' : ''} to upload, verify, rotate, disable, or revoke Firebase credentials. Unlock expires automatically after 10 minutes.
                </p>
              </div>
            </div>

            {reauthError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300"
              >
                {reauthError}
              </div>
            )}

            <form onSubmit={handleUnlock} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Administrator Password
                </label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your account password"
                  className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              {requiresTotp && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Two-Factor Authentication Code (6 Digits)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-sm tracking-widest text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={unlocking}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
              >
                <Unlock className="h-4 w-4" />
                {unlocking ? 'Verifying...' : 'Unlock Security Vault'}
              </button>
            </form>
          </div>
        </section>
      ) : (
        <div className="space-y-6">
          {/* Approved Production Project Conflict & Selector */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  1. Approved Production Firebase Project ID
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Uploads are rejected if the JSON <code className="font-mono">project_id</code> does not match the project you explicitly approve here.
                </p>
              </div>
              {vault?.approvedProjectId && (
                <CopyButton value={vault.approvedProjectId} label="Approved ID" />
              )}
            </div>

            {data?.conflict && (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/25 dark:text-amber-200">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div className="space-y-2">
                    <p>
                      <strong className="font-semibold">Project ID Verification Needed:</strong>{' '}
                      Existing config references <code className="font-mono">psychic-advantage-nsmzh</code> while the Royal 200 report references <code className="font-mono">candy-mind-match</code>. Confirm the live APK <code className="font-mono">google-services.json</code> before approving.
                    </p>
                    {canManage && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setApprovedProjectDraft('candy-mind-match')}
                          className="h-8 rounded-md border border-amber-300 bg-white px-2.5 font-mono text-[11px] font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-950"
                        >
                          Use candy-mind-match
                        </button>
                        <button
                          type="button"
                          onClick={() => setApprovedProjectDraft('psychic-advantage-nsmzh')}
                          className="h-8 rounded-md border border-amber-300 bg-white px-2.5 font-mono text-[11px] font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-950"
                        >
                          Use psychic-advantage-nsmzh
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-end gap-3">
              <div className="min-w-[220px] flex-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Approved Project ID
                </label>
                <input
                  type="text"
                  disabled={!canManage}
                  value={approvedProjectDraft}
                  onChange={(e) => setApprovedProjectDraft(e.target.value.trim().toLowerCase())}
                  placeholder="e.g. candy-mind-match"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div className="w-48">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Default FCM Topic
                </label>
                <input
                  type="text"
                  disabled={!canManage}
                  value={defaultTopicDraft}
                  onChange={(e) => setDefaultTopicDraft(e.target.value)}
                  placeholder="all_users"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              {canManage && (
                <button
                  type="button"
                  disabled={savingApproved || !approvedProjectDraft.trim()}
                  onClick={() => void handleSaveApprovedProject()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-900 px-4 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:border-slate-700 dark:bg-blue-600 dark:hover:bg-blue-700"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {savingApproved ? 'Saving...' : 'Save Approved Project'}
                </button>
              )}
            </div>
          </section>

          {/* One-File Upload & Automatic Activation */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="space-y-1">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                2. Upload Firebase Service Account JSON (One-File Automatic Activation)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Validated server-side only (max 64 KB). Runs real Google OAuth2 exchange and a <code className="font-mono">validate_only: true</code> FCM permission probe without sending any player notification. Private keys are never displayed or saved in browser storage.
              </p>
            </div>

            {!canManage ? (
              <p className="mt-4 text-xs text-slate-500">
                Read-only access: <code className="font-mono">apps.manage</code> permission is required to upload or modify credentials.
              </p>
            ) : (
              <>
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    void ingestFile(e.dataTransfer.files?.[0]);
                  }}
                  className={`mt-4 flex flex-col items-center justify-center rounded-xl border border-dashed p-6 text-center transition-colors ${
                    dragging
                      ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-950/20'
                      : 'border-slate-300 bg-slate-50/60 dark:border-slate-700 dark:bg-slate-950/40'
                  }`}
                >
                  <FileJson2 className="h-7 w-7 text-slate-400" strokeWidth={1.6} />
                  <p className="mt-2 text-xs font-medium text-slate-700 dark:text-slate-200">
                    Drag & drop your Firebase Admin SDK <code className="font-mono">.json</code> file here
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    Maximum 64 KB · Never persisted in localStorage or sessionStorage
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      void ingestFile(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Browse JSON File
                  </button>
                </div>

                {selectedFile && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs dark:border-slate-700 dark:bg-slate-950/60">
                    <div className="min-w-0">
                      <p className="truncate font-mono font-medium text-slate-900 dark:text-slate-100">
                        {selectedFile.name}
                      </p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {formatBytes(selectedFile.size)} · Loaded transiently in memory
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {uploading ? (
                        <button
                          type="button"
                          onClick={handleCancelUpload}
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                        >
                          <X className="h-3.5 w-3.5" />
                          Cancel
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedFile(null);
                              setLocalUiStatus(null);
                              setUploadError(null);
                            }}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                          >
                            Clear
                          </button>
                          <button
                            type="button"
                            onClick={() => void submitUpload(selectedFile, false)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-blue-600 px-3.5 text-xs font-semibold text-white hover:bg-blue-700"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Verify, Encrypt & Activate
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {uploadError && (
                  <div
                    role="alert"
                    className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300"
                  >
                    <span>{uploadError}</span>
                    {selectedFile && !uploading && (
                      <button
                        type="button"
                        onClick={() => void submitUpload(selectedFile, false)}
                        className="shrink-0 font-semibold underline hover:no-underline"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                )}
              </>
            )}

            {/* Lifecycle Action Bar */}
            {canManage && vault && (vault.hasActiveCredential || vault.hasPreviousBackup) && (
              <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
                {vault.hasActiveCredential && (
                  <>
                    <button
                      type="button"
                      disabled={verifyingStored}
                      onClick={() => void handleVerifyStored()}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${verifyingStored ? 'animate-spin' : ''}`} />
                      Test Connection (Dry-Run)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmAction({
                          open: true,
                          action: 'rotate_key',
                          title: 'Re-encrypt with Active AES-256-GCM Key',
                          description:
                            'Decrypts the stored credential using the configured rotation keys and re-encrypts it with the current primary PUSH_ENCRYPTION_KEY.',
                          confirmLabel: 'Rotate Encryption',
                          destructive: false,
                        })
                      }
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      Rotate Encryption Key
                    </button>
                  </>
                )}

                {vault.status === 'active' && vault.hasActiveCredential && (
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmAction({
                        open: true,
                        action: 'disable',
                        title: 'Pause FCM Push Delivery',
                        description:
                          'Disables outbound FCM HTTP v1 sends immediately while preserving the encrypted credential so you can re-enable later.',
                        confirmLabel: 'Disable Credential',
                        destructive: false,
                      })
                    }
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 text-xs font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300"
                  >
                    <PauseCircle className="h-3.5 w-3.5" />
                    Disable
                  </button>
                )}

                {vault.status === 'disabled' && vault.hasActiveCredential && (
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmAction({
                        open: true,
                        action: 'enable',
                        title: 'Re-verify & Enable Credential',
                        description:
                          'Runs a real Google OAuth2 and FCM validate_only permission check before restoring active push delivery.',
                        confirmLabel: 'Verify & Enable',
                        destructive: false,
                      })
                    }
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-medium text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300"
                  >
                    <PlayCircle className="h-3.5 w-3.5" />
                    Re-Enable
                  </button>
                )}

                {vault.hasPreviousBackup && (
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmAction({
                        open: true,
                        action: 'restore_previous',
                        title: 'Restore Previous Credential Version',
                        description: `Switches back to ${vault.previousBackupSummary?.projectId || 'previous'} (v${vault.previousBackupSummary?.credentialVersion ?? 0}, ${vault.previousBackupSummary?.maskedClientEmail || 'masked'}).`,
                        confirmLabel: 'Restore Previous',
                        destructive: false,
                      })
                    }
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restore Previous
                  </button>
                )}

                {vault.hasActiveCredential && (
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmAction({
                        open: true,
                        action: 'revoke',
                        title: 'Permanently Revoke & Wipe Credentials',
                        description:
                          'Removes the stored encrypted Firebase Service Account JSON and backup from this app. Outbound FCM push delivery stops immediately until a new file is uploaded.',
                        confirmLabel: 'Revoke Credentials',
                        destructive: true,
                      })
                    }
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Revoke
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Verification Pipeline Report */}
      {latestReport && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Verification Checklist
              </h2>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Diagnostic ID: <code className="font-mono">{latestReport.diagnosticId}</code> · Checked {formatDateTime(latestReport.checkedAt)}
                {latestReport.isRealVerification ? ' · Live validate_only dry-run (0 messages sent)' : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <CopyButton value={latestReport.diagnosticId} label="Diagnostic ID" />
              <CopyButton value={diagnosticReportText} label="Copy Diagnostic Report" />
            </div>
          </div>

          <div className="mt-4 divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {latestReport.steps.map((step) => {
              const Icon =
                step.status === 'passed'
                  ? CheckCircle2
                  : step.status === 'failed'
                    ? XCircle
                    : Clock;
              const tone =
                step.status === 'passed'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : step.status === 'failed'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-400';
              return (
                <div key={step.key} className="flex items-start gap-3 px-4 py-3 text-xs">
                  <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${tone}`} strokeWidth={1.8} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {step.label}
                      </span>
                      <span className="font-mono text-[10px] uppercase text-slate-500">
                        {step.key}
                      </span>
                      {step.httpStatus ? (
                        <span className="font-mono text-[10px] tabular-nums text-slate-500">
                          HTTP {step.httpStatus}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-slate-600 dark:text-slate-400">{step.message}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Safe Copy System Panel */}
      {data?.selectedApp && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                One-Click Safe Copy Integration Details
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Private keys, OAuth access tokens, and encrypted secrets are strictly blocked from copy.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <CopyButton value={data.safeIntegrationSummary} label="Copy Integration Summary" />
              {diagnosticReportText && (
                <CopyButton value={diagnosticReportText} label="Copy Diagnostic Report" />
              )}
              <CopyButton
                value={allSafeConfigText}
                label="Copy All Safe Configuration Details"
              />
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-500">Android Package Name</div>
                <div className="truncate font-mono font-medium text-slate-900 dark:text-slate-100">
                  {data.selectedApp.packageName}
                </div>
              </div>
              <CopyButton value={data.selectedApp.packageName} label="Package Name" variant="icon" />
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-500">Active Firebase Project ID</div>
                <div className="truncate font-mono font-medium text-slate-900 dark:text-slate-100">
                  {vault?.projectId || vault?.approvedProjectId || 'Not set'}
                </div>
              </div>
              {(vault?.projectId || vault?.approvedProjectId) && (
                <CopyButton
                  value={vault?.projectId || vault?.approvedProjectId || ''}
                  label="Project ID"
                  variant="icon"
                />
              )}
            </div>
          </div>

          <div className="mt-4 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800">
            <div className="border-b border-slate-200 bg-slate-50 px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
              Preserved Android SDK Endpoints
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {SAFE_SDK_ENDPOINTS.map((ep) => (
                <div
                  key={ep.path}
                  className="flex items-center justify-between gap-3 px-3.5 py-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="w-11 shrink-0 font-mono text-[10px] font-semibold text-blue-600 dark:text-blue-400">
                      {ep.method}
                    </span>
                    <code className="truncate font-mono text-slate-800 dark:text-slate-200">
                      {ep.path}
                    </code>
                    <span className="hidden text-[11px] text-slate-500 sm:inline">{ep.label}</span>
                  </div>
                  <CopyButton value={ep.path} label={ep.path} variant="icon" />
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Credential Version History & Audit Trail */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <History className="h-4 w-4 text-slate-500" />
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Credential Version History
            </h2>
          </div>
          {!vault?.history?.length ? (
            <p className="p-5 text-xs text-slate-500">No Vault credential events recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 text-[11px] uppercase text-slate-500 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2 font-medium">Ver</th>
                    <th className="px-4 py-2 font-medium">Action</th>
                    <th className="px-4 py-2 font-medium">Project</th>
                    <th className="px-4 py-2 font-medium">When</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {vault.history.slice(0, 10).map((entry) => (
                    <tr key={entry.id}>
                      <td className="px-4 py-2.5 font-mono tabular-nums">v{entry.version}</td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {entry.action.replace(/_/g, ' ')}
                        </div>
                        <div className="max-w-[260px] truncate text-[11px] text-slate-500">
                          {entry.note}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px]">
                        {entry.projectId || '—'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-slate-500">
                        {formatDateTime(entry.timestamp)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <ClipboardCheck className="h-4 w-4 text-slate-500" />
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Security Audit Trail
            </h2>
          </div>
          {!data?.auditLogs?.length ? (
            <p className="p-5 text-xs text-slate-500">No Vault or Push audit entries yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 text-[11px] uppercase text-slate-500 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2 font-medium">Action</th>
                    <th className="px-4 py-2 font-medium">Actor</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium">When</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.auditLogs.slice(0, 10).map((row) => (
                    <tr key={row.id}>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-800 dark:text-slate-200">
                        {row.action}
                      </td>
                      <td className="px-4 py-2.5 text-[11px] text-slate-600 dark:text-slate-400">
                        {row.actorEmail}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-[11px] font-medium ${
                          row.status === 'success'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {row.status}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-slate-500">
                        {formatDateTime(row.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Explicit Replace Confirmation Dialog */}
      <ConfirmDialog
        open={replacePrompt.open}
        title="Replace Active Firebase Credential?"
        description={`A verified credential is already active for "${replacePrompt.existingProjectId}" (${replacePrompt.existingMaskedEmail || 'masked'}). Confirming backs up the current encrypted credential and activates the newly verified file.`}
        confirmLabel="Replace & Activate"
        busy={uploading}
        onCancel={() => {
          setReplacePrompt((p) => ({ ...p, open: false, pendingFile: null }));
          setLocalUiStatus(null);
        }}
        onConfirm={() => {
          if (replacePrompt.pendingFile) {
            void submitUpload(replacePrompt.pendingFile, true);
          }
        }}
      />

      {/* Lifecycle Action Confirmation Dialog */}
      <ConfirmDialog
        open={confirmAction.open}
        title={confirmAction.title}
        description={confirmAction.description}
        confirmLabel={confirmAction.confirmLabel}
        destructive={confirmAction.destructive}
        busy={actionBusy}
        onCancel={() => setConfirmAction((p) => ({ ...p, open: false, action: null }))}
        onConfirm={() => void runLifecycleAction()}
      />
    </div>
  );
};
