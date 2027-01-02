import {
  maskServiceAccountEmail,
  parseAndValidateServiceAccountJson,
  sanitizeTopicName,
  type StoredPushFcmConfig,
} from './pushNotifications.ts';
import { fetchGoogleOAuthAccessToken } from './pushSystem.ts';

export const MAX_SERVICE_ACCOUNT_JSON_BYTES = 65_536; // Strict 64 KB cap
const PROJECT_ID_RE = /^[a-z0-9-]{4,80}$/;
const MAX_HISTORY_ENTRIES = 25;

export type FirebaseVaultStatus =
  | 'not_configured'
  | 'file_uploaded'
  | 'verification_running'
  | 'json_valid'
  | 'project_matched'
  | 'oauth_authenticated'
  | 'fcm_authorized'
  | 'active'
  | 'failed'
  | 'disabled'
  | 'revoked';

export type FirebaseVaultStepKey =
  | 'JSON_VALID'
  | 'PROJECT_MATCHED'
  | 'OAUTH_AUTHENTICATED'
  | 'FCM_AUTHORIZED'
  | 'READY_TO_ACTIVATE';

export type FirebaseVaultStepStatus = 'passed' | 'failed' | 'skipped' | 'pending';

export interface FirebaseVaultVerificationStep {
  key: FirebaseVaultStepKey;
  label: string;
  status: FirebaseVaultStepStatus;
  message: string;
  httpStatus?: number;
  errorCode?: string;
}

export interface FirebaseVaultVerificationReport {
  diagnosticId: string;
  filename: string;
  fileSizeBytes: number;
  approvedProjectId: string;
  detectedProjectId: string;
  maskedClientEmail: string;
  privateKeyId: string;
  overallStatus: 'ready_to_activate' | 'failed';
  failedStage: FirebaseVaultStepKey | null;
  isRealVerification: boolean;
  checkedAt: string;
  steps: FirebaseVaultVerificationStep[];
}

export interface FirebaseVaultHistoryEntry {
  id: string;
  version: number;
  action:
    | 'activated'
    | 'replaced'
    | 'verified'
    | 'verification_failed'
    | 'disabled'
    | 'enabled'
    | 'revoked'
    | 'restored_previous'
    | 'key_rotated'
    | 'approved_project_updated';
  status: FirebaseVaultStatus;
  projectId: string;
  maskedClientEmail: string;
  privateKeyId: string;
  encryptionKeyId: string;
  actorEmail: string;
  diagnosticId?: string;
  filename?: string;
  note: string;
  timestamp: string;
}

export interface StoredVaultBackup {
  pushFcmConfig: StoredPushFcmConfig;
  encryptedFullCredential: string;
  projectId: string;
  maskedClientEmail: string;
  privateKeyId: string;
  encryptionKeyId: string;
  credentialVersion: number;
  activatedAt: string;
  defaultTopic: string;
}

export interface StoredFirebaseVaultState {
  status: FirebaseVaultStatus;
  approvedProjectId: string;
  projectId: string;
  maskedClientEmail: string;
  privateKeyId: string;
  defaultTopic: string;
  filename: string;
  fileSizeBytes: number;
  credentialVersion: number;
  encryptionAlgorithm: 'AES-256-GCM' | 'unencrypted';
  encryptionKeyId: string;
  uploadedAt: string | null;
  activatedAt: string | null;
  lastVerifiedAt: string | null;
  lastSuccessfulTestAt: string | null;
  lastError: string | null;
  lastDiagnosticId: string | null;
  lastVerificationReport: FirebaseVaultVerificationReport | null;
  // Server-only encrypted fields (NEVER returned by any API endpoint)
  encryptedFullCredential?: string;
  previousCredentialBackup?: StoredVaultBackup | null;
  history: FirebaseVaultHistoryEntry[];
}

export interface PublicFirebaseVaultState {
  status: FirebaseVaultStatus;
  approvedProjectId: string;
  projectId: string;
  maskedClientEmail: string;
  privateKeyId: string;
  defaultTopic: string;
  filename: string;
  fileSizeBytes: number;
  credentialVersion: number;
  encryptionAlgorithm: 'AES-256-GCM' | 'unencrypted';
  encryptionKeyId: string;
  isEncrypted: boolean;
  hasActiveCredential: boolean;
  hasPreviousBackup: boolean;
  previousBackupSummary: {
    projectId: string;
    maskedClientEmail: string;
    credentialVersion: number;
    activatedAt: string;
  } | null;
  uploadedAt: string | null;
  activatedAt: string | null;
  lastVerifiedAt: string | null;
  lastSuccessfulTestAt: string | null;
  lastError: string | null;
  lastDiagnosticId: string | null;
  lastVerificationReport: FirebaseVaultVerificationReport | null;
  history: FirebaseVaultHistoryEntry[];
}

function asRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function cleanStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function makeDiagnosticId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `fbv_${Date.now().toString(36)}_${hex}`;
}

export function extractEncryptionKeyId(envelope: string): string {
  if (typeof envelope !== 'string' || !envelope.startsWith('enc:v1:')) return '';
  const parts = envelope.slice('enc:v1:'.length).split(':');
  return parts.length === 3 && /^[a-f0-9]{8}$/i.test(parts[0]) ? parts[0].toLowerCase() : '';
}

export function sanitizeUploadFilename(
  raw: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  const rawStr = cleanStr(raw, 200);
  if (!rawStr) {
    return { ok: false, error: 'A .json Service Account filename is required.' };
  }
  const baseName = rawStr.replace(/\\/g, '/').split('/').pop() || '';
  const safe = baseName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  if (!safe.toLowerCase().endsWith('.json')) {
    return { ok: false, error: 'Only .json Firebase Service Account files are accepted.' };
  }
  return { ok: true, value: safe };
}

export function validateApprovedProjectId(
  raw: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  const cleaned = cleanStr(raw, 80).toLowerCase();
  if (!cleaned || !PROJECT_ID_RE.test(cleaned)) {
    return {
      ok: false,
      error: 'Approved Firebase Project ID must be 4–80 lowercase letters, numbers, or hyphens.',
    };
  }
  return { ok: true, value: cleaned };
}

export function redactFirebaseVaultSecretsFromText(message: string): string {
  if (!message) return '';
  return message
    .replace(/-----BEGIN\s+[A-Z0-9\s]*PRIVATE KEY-----[\s\S]*?-----END\s+[A-Z0-9\s]*PRIVATE KEY-----/gi, '[REDACTED_PRIVATE_KEY]')
    .replace(/enc:v1:[a-f0-9]{8}:[A-Za-z0-9\-_]+:[A-Za-z0-9\-_]+/gi, '[REDACTED_ENCRYPTED_ENVELOPE]')
    .replace(/\bya29\.[A-Za-z0-9\-._]+/g, '[REDACTED_ACCESS_TOKEN]')
    .slice(0, 400);
}

export function appendVaultHistory(
  current: FirebaseVaultHistoryEntry[] | undefined,
  entry: Omit<FirebaseVaultHistoryEntry, 'id' | 'timestamp'> & { timestamp?: string }
): FirebaseVaultHistoryEntry[] {
  const next: FirebaseVaultHistoryEntry = {
    ...entry,
    note: redactFirebaseVaultSecretsFromText(entry.note || ''),
    id: `vh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: entry.timestamp || new Date().toISOString(),
  };
  return [next, ...(Array.isArray(current) ? current : [])].slice(0, MAX_HISTORY_ENTRIES);
}

function emptyPublicVault(): PublicFirebaseVaultState {
  return {
    status: 'not_configured',
    approvedProjectId: '',
    projectId: '',
    maskedClientEmail: '',
    privateKeyId: '',
    defaultTopic: 'all_users',
    filename: '',
    fileSizeBytes: 0,
    credentialVersion: 0,
    encryptionAlgorithm: 'unencrypted',
    encryptionKeyId: '',
    isEncrypted: false,
    hasActiveCredential: false,
    hasPreviousBackup: false,
    previousBackupSummary: null,
    uploadedAt: null,
    activatedAt: null,
    lastVerifiedAt: null,
    lastSuccessfulTestAt: null,
    lastError: null,
    lastDiagnosticId: null,
    lastVerificationReport: null,
    history: [],
  };
}

export function extractStoredFirebaseVault(settingsJson: unknown): StoredFirebaseVaultState {
  const settings = asRecord(settingsJson);
  const rawVault = asRecord(settings.firebaseVault);
  const rawFcm = asRecord(settings.pushFcmConfig);
  const hasLegacyFcm =
    typeof rawFcm.projectId === 'string' &&
    rawFcm.projectId.length > 0 &&
    typeof rawFcm.privateKey === 'string' &&
    rawFcm.privateKey.length > 0;

  if (Object.keys(rawVault).length === 0) {
    if (hasLegacyFcm) {
      const legacyKey = String(rawFcm.privateKey);
      const keyId = extractEncryptionKeyId(legacyKey);
      return {
        status: 'active',
        approvedProjectId: cleanStr(rawFcm.projectId, 80).toLowerCase(),
        projectId: cleanStr(rawFcm.projectId, 80).toLowerCase(),
        maskedClientEmail: maskServiceAccountEmail(cleanStr(rawFcm.clientEmail, 180)),
        privateKeyId: cleanStr(rawFcm.privateKeyId, 80),
        defaultTopic: sanitizeTopicName(rawFcm.defaultTopic, 'all_users'),
        filename: 'legacy-configured.json',
        fileSizeBytes: 0,
        credentialVersion: 1,
        encryptionAlgorithm: keyId ? 'AES-256-GCM' : 'unencrypted',
        encryptionKeyId: keyId,
        uploadedAt: cleanStr(rawFcm.updatedAt, 60) || null,
        activatedAt: cleanStr(rawFcm.updatedAt, 60) || null,
        lastVerifiedAt: null,
        lastSuccessfulTestAt: null,
        lastError: null,
        lastDiagnosticId: null,
        lastVerificationReport: null,
        history: [],
      };
    }
    return {
      ...emptyPublicVault(),
      previousCredentialBackup: null,
    };
  }

  const validStatuses: FirebaseVaultStatus[] = [
    'not_configured',
    'file_uploaded',
    'verification_running',
    'json_valid',
    'project_matched',
    'oauth_authenticated',
    'fcm_authorized',
    'active',
    'failed',
    'disabled',
    'revoked',
  ];
  const rawStatus = cleanStr(rawVault.status, 40) as FirebaseVaultStatus;
  const status: FirebaseVaultStatus = validStatuses.includes(rawStatus)
    ? rawStatus
    : hasLegacyFcm
      ? 'active'
      : 'not_configured';

  const rawBackup = rawVault.previousCredentialBackup
    ? (rawVault.previousCredentialBackup as StoredVaultBackup)
    : null;

  return {
    status,
    approvedProjectId: cleanStr(rawVault.approvedProjectId, 80).toLowerCase(),
    projectId: cleanStr(rawVault.projectId, 80).toLowerCase(),
    maskedClientEmail: cleanStr(rawVault.maskedClientEmail, 180),
    privateKeyId: cleanStr(rawVault.privateKeyId, 80),
    defaultTopic: sanitizeTopicName(rawVault.defaultTopic, 'all_users'),
    filename: cleanStr(rawVault.filename, 120),
    fileSizeBytes: Number.isFinite(Number(rawVault.fileSizeBytes))
      ? Math.max(0, Math.floor(Number(rawVault.fileSizeBytes)))
      : 0,
    credentialVersion: Number.isFinite(Number(rawVault.credentialVersion))
      ? Math.max(0, Math.floor(Number(rawVault.credentialVersion)))
      : 0,
    encryptionAlgorithm:
      rawVault.encryptionAlgorithm === 'AES-256-GCM' ? 'AES-256-GCM' : 'unencrypted',
    encryptionKeyId: cleanStr(rawVault.encryptionKeyId, 16),
    uploadedAt: cleanStr(rawVault.uploadedAt, 60) || null,
    activatedAt: cleanStr(rawVault.activatedAt, 60) || null,
    lastVerifiedAt: cleanStr(rawVault.lastVerifiedAt, 60) || null,
    lastSuccessfulTestAt: cleanStr(rawVault.lastSuccessfulTestAt, 60) || null,
    lastError: rawVault.lastError ? redactFirebaseVaultSecretsFromText(String(rawVault.lastError)) : null,
    lastDiagnosticId: cleanStr(rawVault.lastDiagnosticId, 60) || null,
    lastVerificationReport:
      rawVault.lastVerificationReport && typeof rawVault.lastVerificationReport === 'object'
        ? (rawVault.lastVerificationReport as FirebaseVaultVerificationReport)
        : null,
    encryptedFullCredential:
      typeof rawVault.encryptedFullCredential === 'string'
        ? rawVault.encryptedFullCredential
        : undefined,
    previousCredentialBackup:
      rawBackup && rawBackup.pushFcmConfig && typeof rawBackup.pushFcmConfig === 'object'
        ? rawBackup
        : null,
    history: Array.isArray(rawVault.history)
      ? (rawVault.history as FirebaseVaultHistoryEntry[]).slice(0, MAX_HISTORY_ENTRIES)
      : [],
  };
}

export function extractPublicFirebaseVault(settingsJson: unknown): PublicFirebaseVaultState {
  const settings = asRecord(settingsJson);
  const stored = extractStoredFirebaseVault(settings);
  const rawFcm = asRecord(settings.pushFcmConfig);
  const hasStoredKey =
    typeof rawFcm.privateKey === 'string' &&
    rawFcm.privateKey.trim().length > 0 &&
    stored.status !== 'revoked';
  const backup = stored.previousCredentialBackup;
  return {
    status: stored.status,
    approvedProjectId: stored.approvedProjectId,
    projectId: stored.projectId,
    maskedClientEmail: stored.maskedClientEmail,
    privateKeyId: stored.privateKeyId,
    defaultTopic: stored.defaultTopic,
    filename: stored.filename,
    fileSizeBytes: stored.fileSizeBytes,
    credentialVersion: stored.credentialVersion,
    encryptionAlgorithm: stored.encryptionAlgorithm,
    encryptionKeyId: stored.encryptionKeyId,
    isEncrypted: stored.encryptionAlgorithm === 'AES-256-GCM',
    hasActiveCredential: hasStoredKey,
    hasPreviousBackup: Boolean(backup?.pushFcmConfig?.privateKey),
    previousBackupSummary: backup
      ? {
          projectId: backup.projectId,
          maskedClientEmail: backup.maskedClientEmail,
          credentialVersion: backup.credentialVersion,
          activatedAt: backup.activatedAt,
        }
      : null,
    uploadedAt: stored.uploadedAt,
    activatedAt: stored.activatedAt,
    lastVerifiedAt: stored.lastVerifiedAt,
    lastSuccessfulTestAt: stored.lastSuccessfulTestAt,
    lastError: stored.lastError,
    lastDiagnosticId: stored.lastDiagnosticId,
    lastVerificationReport: stored.lastVerificationReport,
    history: stored.history,
  };
}

/**
 * Strips encrypted Service Account JSON envelopes and previous encrypted credential
 * backups from `settingsJson.firebaseVault` before returning any API response.
 */
export function redactFirebaseVaultFromSettings(settingsJson: unknown): Record<string, unknown> {
  const current = { ...asRecord(settingsJson) };
  if ('firebaseVault' in current) {
    current.firebaseVault = extractPublicFirebaseVault(current);
  }
  return current;
}

/**
 * Performs a real Firebase Cloud Messaging HTTP v1 IAM permission probe using
 * `validate_only: true`. Google validates OAuth + `cloudmessaging.messages.create`
 * permission WITHOUT delivering any notification to any device or topic subscriber.
 */
export async function probeFcmV1Permission(params: {
  projectId: string;
  accessToken: string;
  fetchFn?: typeof fetch;
}): Promise<{
  ok: boolean;
  httpStatus: number;
  errorCode: string;
  errorMessage: string;
  isRealProbe: true;
}> {
  const fetchFn = params.fetchFn ?? globalThis.fetch;
  if (!PROJECT_ID_RE.test(params.projectId)) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_PROJECT_ID',
      errorMessage: 'Firebase project_id format is invalid.',
      isRealProbe: true,
    };
  }

  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(params.projectId)}/messages:send`;
  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        validate_only: true,
        message: {
          topic: 'aegis_vault_permission_probe',
        },
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (response.ok) {
      return {
        ok: true,
        httpStatus: response.status,
        errorCode: '',
        errorMessage: 'FCM HTTP v1 permission verified via validate_only dry-run (zero player messages sent).',
        isRealProbe: true,
      };
    }

    const errJson = asRecord(await response.json().catch(() => ({})));
    const errObj = asRecord(errJson.error);
    const errorCode =
      cleanStr(errObj.status, 80) ||
      (response.status === 401 || response.status === 403
        ? 'FCM_PERMISSION_DENIED'
        : response.status === 404
          ? 'FCM_API_OR_PROJECT_NOT_FOUND'
          : `FCM_HTTP_${response.status}`);
    const rawMsg =
      cleanStr(errObj.message, 280) || `FCM HTTP v1 permission check failed with HTTP ${response.status}.`;

    return {
      ok: false,
      httpStatus: response.status,
      errorCode,
      errorMessage: redactFirebaseVaultSecretsFromText(rawMsg),
      isRealProbe: true,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      errorCode: 'FCM_NETWORK_ERROR',
      errorMessage: redactFirebaseVaultSecretsFromText(
        err instanceof Error
          ? `Could not reach fcm.googleapis.com: ${err.message}`
          : 'Could not reach Firebase Cloud Messaging API.'
      ),
      isRealProbe: true,
    };
  }
}

export async function verifyServiceAccountCredentials(params: {
  serviceAccountJson: string;
  filename: string;
  fileSizeBytes: number;
  approvedProjectId: string;
  defaultTopic?: string;
  fetchFn?: typeof fetch;
}): Promise<
  | {
      ok: true;
      config: StoredPushFcmConfig;
      report: FirebaseVaultVerificationReport;
    }
  | {
      ok: false;
      httpStatus: number;
      errorCode: string;
      errorMessage: string;
      report: FirebaseVaultVerificationReport;
    }
> {
  const diagnosticId = makeDiagnosticId();
  const checkedAt = new Date().toISOString();
  const approvedId = cleanStr(params.approvedProjectId, 80).toLowerCase();

  const steps: FirebaseVaultVerificationStep[] = [
    { key: 'JSON_VALID', label: 'Validate Service Account JSON', status: 'pending', message: 'Pending' },
    { key: 'PROJECT_MATCHED', label: 'Match Approved Production Project', status: 'pending', message: 'Pending' },
    { key: 'OAUTH_AUTHENTICATED', label: 'Exchange Google OAuth2 Token', status: 'pending', message: 'Pending' },
    { key: 'FCM_AUTHORIZED', label: 'Probe FCM HTTP v1 Permission', status: 'pending', message: 'Pending' },
    { key: 'READY_TO_ACTIVATE', label: 'Ready to Encrypt & Activate', status: 'pending', message: 'Pending' },
  ];

  const fail = (
    stage: FirebaseVaultStepKey,
    httpStatus: number,
    errorCode: string,
    errorMessage: string,
    detectedProjectId = '',
    maskedClientEmail = '',
    privateKeyId = '',
    isRealVerification = false,
    stepHttpStatus?: number
  ) => {
    const stageIdx = steps.findIndex((s) => s.key === stage);
    for (let i = stageIdx + 1; i < steps.length; i++) {
      steps[i] = { ...steps[i], status: 'skipped', message: 'Skipped due to earlier check failure.' };
    }
    const safeMsg = redactFirebaseVaultSecretsFromText(errorMessage);
    steps[stageIdx] = {
      ...steps[stageIdx],
      status: 'failed',
      message: safeMsg,
      errorCode,
      ...(stepHttpStatus !== undefined ? { httpStatus: stepHttpStatus } : {}),
    };
    return {
      ok: false as const,
      httpStatus,
      errorCode,
      errorMessage: safeMsg,
      report: {
        diagnosticId,
        filename: params.filename,
        fileSizeBytes: params.fileSizeBytes,
        approvedProjectId: approvedId,
        detectedProjectId,
        maskedClientEmail,
        privateKeyId,
        overallStatus: 'failed' as const,
        failedStage: stage,
        isRealVerification,
        checkedAt,
        steps,
      },
    };
  };

  // Step 1: Parse & validate JSON structure and PKCS#8 private key
  const parsed = parseAndValidateServiceAccountJson(
    params.serviceAccountJson,
    params.defaultTopic || 'all_users'
  );
  if (!parsed.ok) {
    return fail('JSON_VALID', 400, 'INVALID_SERVICE_ACCOUNT_JSON', parsed.error);
  }
  const cfg = parsed.config;
  const maskedEmail = maskServiceAccountEmail(cfg.clientEmail);
  steps[0] = {
    key: 'JSON_VALID',
    label: 'Validate Service Account JSON',
    status: 'passed',
    message: `Valid service_account JSON for ${maskedEmail}.`,
  };

  // Step 2: Explicit approved production project match (never auto-guess)
  if (!approvedId || !PROJECT_ID_RE.test(approvedId)) {
    return fail(
      'PROJECT_MATCHED',
      400,
      'APPROVED_PROJECT_REQUIRED',
      'Select and save the approved production Firebase Project ID before activating credentials.',
      cfg.projectId,
      maskedEmail,
      cfg.privateKeyId
    );
  }
  if (cfg.projectId !== approvedId) {
    return fail(
      'PROJECT_MATCHED',
      409,
      'FIREBASE_PROJECT_ID_MISMATCH',
      `Uploaded Service Account project_id "${cfg.projectId}" does not match approved project "${approvedId}". Existing active credentials were preserved.`,
      cfg.projectId,
      maskedEmail,
      cfg.privateKeyId
    );
  }
  steps[1] = {
    key: 'PROJECT_MATCHED',
    label: 'Match Approved Production Project',
    status: 'passed',
    message: `Matched approved Firebase project "${cfg.projectId}".`,
  };

  // Step 3: Real Google OAuth2 token exchange
  const oauth = await fetchGoogleOAuthAccessToken(cfg, params.fetchFn);
  if (!oauth.ok) {
    return fail(
      'OAUTH_AUTHENTICATED',
      422,
      oauth.errorCode || 'OAUTH_EXCHANGE_FAILED',
      oauth.errorMessage,
      cfg.projectId,
      maskedEmail,
      cfg.privateKeyId,
      true,
      oauth.httpStatus
    );
  }
  steps[2] = {
    key: 'OAUTH_AUTHENTICATED',
    label: 'Exchange Google OAuth2 Token',
    status: 'passed',
    message: 'Google OAuth2 JWT exchange succeeded (token used transiently in memory only).',
    httpStatus: 200,
  };

  // Step 4: Real FCM HTTP v1 IAM permission probe (validate_only: true)
  const probe = await probeFcmV1Permission({
    projectId: cfg.projectId,
    accessToken: oauth.accessToken,
    fetchFn: params.fetchFn,
  });
  if (!probe.ok) {
    return fail(
      'FCM_AUTHORIZED',
      422,
      probe.errorCode,
      probe.errorMessage,
      cfg.projectId,
      maskedEmail,
      cfg.privateKeyId,
      true,
      probe.httpStatus
    );
  }
  steps[3] = {
    key: 'FCM_AUTHORIZED',
    label: 'Probe FCM HTTP v1 Permission',
    status: 'passed',
    message: probe.errorMessage,
    httpStatus: probe.httpStatus,
  };

  // Step 5: Ready to encrypt and activate
  steps[4] = {
    key: 'READY_TO_ACTIVATE',
    label: 'Ready to Encrypt & Activate',
    status: 'passed',
    message: 'All checks passed. Ready to encrypt with AES-256-GCM and activate for FCM HTTP v1.',
  };

  return {
    ok: true,
    config: cfg,
    report: {
      diagnosticId,
      filename: params.filename,
      fileSizeBytes: params.fileSizeBytes,
      approvedProjectId: approvedId,
      detectedProjectId: cfg.projectId,
      maskedClientEmail: maskedEmail,
      privateKeyId: cfg.privateKeyId,
      overallStatus: 'ready_to_activate',
      failedStage: null,
      isRealVerification: true,
      checkedAt,
      steps,
    },
  };
}
