export interface SecretCopyCheck {
  blocked: boolean;
  reason?: string;
}

const SECRET_COPY_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /-----BEGIN\s+[A-Z0-9\s]*PRIVATE KEY-----/i, reason: 'Private key material cannot be copied.' },
  { re: /"private_key"\s*:/i, reason: 'Service Account private_key JSON cannot be copied.' },
  { re: /enc:v1:[a-f0-9]{8}:/i, reason: 'Encrypted vault envelopes cannot be copied.' },
  { re: /\bya29\.[A-Za-z0-9\-._]+/, reason: 'OAuth access tokens cannot be copied.' },
  { re: /"client_secret"\s*:/i, reason: 'Client secret credentials cannot be copied.' },
  { re: /\bPUSH_ENCRYPTION_KEY\s*=\s*\S+/i, reason: 'Encryption key values cannot be copied.' },
  { re: /"twoFactorSecret"\s*:/i, reason: 'Two-factor secrets cannot be copied.' },
];

export function isSecretCopyBlocked(text: string): SecretCopyCheck {
  if (!text) return { blocked: false };
  for (const rule of SECRET_COPY_PATTERNS) {
    if (rule.re.test(text)) {
      return { blocked: true, reason: rule.reason };
    }
  }
  return { blocked: false };
}

function fallbackExecCommandCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

export async function copySafeText(
  text: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const value = typeof text === 'string' ? text : '';
  if (!value.trim()) {
    return { ok: false, error: 'Nothing to copy.' };
  }

  const secretCheck = isSecretCopyBlocked(value);
  if (secretCheck.blocked) {
    return {
      ok: false,
      error: secretCheck.reason || 'Sensitive credentials are blocked from clipboard copy.',
    };
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return { ok: true };
    } catch {
      // Fall through to execCommand fallback for iframes or restricted clipboard contexts
    }
  }

  if (fallbackExecCommandCopy(value)) {
    return { ok: true };
  }

  return {
    ok: false,
    error: 'Clipboard access was blocked by the browser. Select the text and copy manually.',
  };
}

export const SAFE_SDK_ENDPOINTS = [
  { method: 'POST', path: '/api/v1/sdk/push/register', label: 'Register FCM Token' },
  { method: 'POST', path: '/api/v1/sdk/push/unregister', label: 'Unregister FCM Token' },
  { method: 'PUT', path: '/api/v1/sdk/push/preferences', label: 'Update Push Preferences' },
  { method: 'POST', path: '/api/v1/sdk/heartbeat', label: 'Player Heartbeat' },
  { method: 'GET', path: '/api/v1/sdk/inbox', label: 'Fetch In-Game Inbox' },
  { method: 'POST', path: '/api/v1/sdk/inbox/read', label: 'Mark Inbox Item Read' },
  { method: 'POST', path: '/api/v1/sdk/inbox/read-all', label: 'Mark All Inbox Read' },
] as const;

export interface SafeIntegrationSummaryInput {
  appName: string;
  packageName: string;
  currentVersion?: string;
  projectId?: string;
  approvedProjectId?: string;
  maskedClientEmail?: string;
  vaultStatus: string;
  credentialVersion?: number;
  defaultTopic?: string;
  encryptionConfigured?: boolean;
  lastVerifiedAt?: string | null;
  lastSuccessfulTestAt?: string | null;
  apiBaseUrl?: string;
}

export function buildSafeIntegrationSummary(input: SafeIntegrationSummaryInput): string {
  const base = (input.apiBaseUrl || '').replace(/\/+$/, '');
  const lines = [
    'Zytrocore Digital Studio — Safe Firebase & FCM Integration Summary',
    `App: ${input.appName} (${input.packageName})`,
    input.currentVersion ? `Tracked Version: ${input.currentVersion}` : null,
    `Vault Status: ${input.vaultStatus}`,
    `Approved Firebase Project: ${input.approvedProjectId || 'Not set'}`,
    `Active Service Account Project: ${input.projectId || 'Not configured'}`,
    `Masked Service Account Email: ${input.maskedClientEmail || 'None'}`,
    `Credential Version: v${input.credentialVersion ?? 0}`,
    `Default Topic: ${input.defaultTopic || 'all_users'}`,
    `Envelope Encryption (AES-256-GCM): ${input.encryptionConfigured ? 'Configured' : 'Missing key'}`,
    `Last Verification: ${input.lastVerifiedAt || 'Never'}`,
    `Last Successful Test: ${input.lastSuccessfulTestAt || 'Never'}`,
    'Notification Channels: candy_mind_match_alerts, candy_mind_match_general',
    'SDK Endpoints:',
    ...SAFE_SDK_ENDPOINTS.map((ep) => `  ${ep.method} ${base}${ep.path} — ${ep.label}`),
    'Note: Private keys, access tokens, and encrypted secrets are intentionally omitted.',
  ].filter(Boolean);
  return lines.join('\n');
}

export interface SafeDiagnosticReportInput {
  diagnosticId: string;
  appName: string;
  packageName: string;
  approvedProjectId: string;
  detectedProjectId: string;
  maskedClientEmail: string;
  filename: string;
  fileSizeBytes: number;
  overallStatus: string;
  isRealVerification: boolean;
  checkedAt: string;
  steps: Array<{
    key: string;
    label: string;
    status: string;
    message: string;
    httpStatus?: number;
  }>;
}

export function buildSafeDiagnosticReport(input: SafeDiagnosticReportInput): string {
  const lines = [
    'Zytrocore Digital Studio — Firebase Vault Diagnostic Report',
    `Diagnostic ID: ${input.diagnosticId}`,
    `Timestamp: ${input.checkedAt}`,
    `App: ${input.appName} (${input.packageName})`,
    `Source File: ${input.filename} (${input.fileSizeBytes} bytes)`,
    `Approved Project ID: ${input.approvedProjectId || 'Not set'}`,
    `Detected Project ID: ${input.detectedProjectId || 'None'}`,
    `Masked Client Email: ${input.maskedClientEmail || 'None'}`,
    `Overall Result: ${input.overallStatus}`,
    `Real Google/FCM Check: ${input.isRealVerification ? 'Yes (validate_only dry-run, zero player messages sent)' : 'No'}`,
    'Verification Steps:',
    ...input.steps.map(
      (s) =>
        `  [${s.status.toUpperCase()}] ${s.key} (${s.label})${s.httpStatus ? ` [HTTP ${s.httpStatus}]` : ''}: ${s.message}`
    ),
    'Note: No private keys, OAuth access tokens, or raw Service Account JSON are included.',
  ];
  return lines.join('\n');
}

export function buildAllSafeConfigDetails(
  summary: SafeIntegrationSummaryInput,
  report?: SafeDiagnosticReportInput | null
): string {
  const parts = [buildSafeIntegrationSummary(summary)];
  if (report) {
    parts.push('', buildSafeDiagnosticReport(report));
  }
  return parts.join('\n');
}
