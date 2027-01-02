import { desc, eq, inArray } from 'drizzle-orm';
import { auditLogs, connectedApps, systemSettings, userAppPermissions, users } from '../../db/schema.ts';
import { buildSafeIntegrationSummary } from '../../lib/clipboard.ts';
import {
  appendVaultHistory,
  extractEncryptionKeyId,
  extractPublicFirebaseVault,
  extractStoredFirebaseVault,
  MAX_SERVICE_ACCOUNT_JSON_BYTES,
  redactFirebaseVaultSecretsFromText,
  sanitizeUploadFilename,
  validateApprovedProjectId,
  verifyServiceAccountCredentials,
  type StoredFirebaseVaultState,
} from '../../lib/firebaseVault.ts';
import {
  decryptPushSecret,
  encryptPushSecret,
  hasPushEncryptionKey,
  resolvePushEncryptionKeys,
} from '../../lib/pushCrypto.ts';
import {
  extractPublicPushConfig,
  maskServiceAccountEmail,
  sanitizeTopicName,
  type StoredPushFcmConfig,
} from '../../lib/pushNotifications.ts';
import { hasPermission } from '../../lib/rbac.ts';
import {
  computeSha256,
  constantTimeEqual,
  generateSessionToken,
  SlidingWindowLimiter,
  verifyPassword,
  verifyTotpToken,
} from '../../lib/security.ts';
import { CANDY_SPEC_CONFLICTS } from '../../lib/zytrocoreStudio.ts';
import { writeAuditLog } from '../audit.ts';
import { requireAppAccess, requireAuth, requirePermission } from '../auth.ts';
import { errorResponse, jsonResponse, readJsonBody } from '../http.ts';
import type { WorkerRouter } from '../router.ts';
import type { WorkerContext } from '../types.ts';

const VAULT_GRANT_TTL_MS = 10 * 60_000; // 10 minutes
const VAULT_GRANT_HEADER = 'x-vault-reauth-token';
const encoder = new TextEncoder();

interface StoredVaultGrant {
  tokenHash: string;
  userId: number;
  sessionId: number;
  expiresAt: string;
  twoFactorVerified: boolean;
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function vaultGrantKey(sessionId: number): string {
  return `vault_grant.s_${sessionId}`;
}

function isProductionEnv(env: WorkerContext['env']): boolean {
  const mode = String(env.APP_ENV || '').trim().toLowerCase();
  return mode === 'production' || mode === 'prod';
}

function getUtf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

function getSafeStoredFcmRaw(settingsJson: Record<string, unknown>): StoredPushFcmConfig | null {
  const raw = asObj(settingsJson.pushFcmConfig);
  const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim().toLowerCase() : '';
  const clientEmail = typeof raw.clientEmail === 'string' ? raw.clientEmail.trim() : '';
  const privateKey = typeof raw.privateKey === 'string' ? raw.privateKey.trim() : '';
  if (!projectId || !clientEmail || !privateKey) return null;
  return {
    type: 'service_account',
    projectId,
    clientEmail,
    privateKey,
    privateKeyId: typeof raw.privateKeyId === 'string' ? raw.privateKeyId.trim() : '',
    tokenUri: 'https://oauth2.googleapis.com/token',
    defaultTopic: sanitizeTopicName(raw.defaultTopic, 'all_users'),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

async function readVaultGrantState(
  ctx: WorkerContext
): Promise<{ valid: true; grant: StoredVaultGrant } | { valid: false; reason: string; expired?: boolean }> {
  const admin = ctx.adminUser;
  if (!admin) return { valid: false, reason: 'UNAUTHORIZED' };
  const rawHeader = ctx.request.headers.get(VAULT_GRANT_HEADER)?.trim() || '';
  if (!rawHeader) {
    return { valid: false, reason: 'VAULT_REAUTH_REQUIRED' };
  }

  const rows = await ctx.db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, vaultGrantKey(admin.sessionId)))
    .limit(1);
  const val = asObj(rows[0]?.value);
  const storedHash = typeof val.tokenHash === 'string' ? val.tokenHash : '';
  const storedUserId = Number(val.userId);
  const storedSessionId = Number(val.sessionId);
  const expiresAt = typeof val.expiresAt === 'string' ? val.expiresAt : '';

  if (!storedHash || storedUserId !== admin.id || storedSessionId !== admin.sessionId || !expiresAt) {
    return { valid: false, reason: 'VAULT_REAUTH_INVALID' };
  }
  if (new Date(expiresAt).getTime() <= Date.now()) {
    await ctx.db.delete(systemSettings).where(eq(systemSettings.key, vaultGrantKey(admin.sessionId)));
    return { valid: false, reason: 'VAULT_REAUTH_EXPIRED', expired: true };
  }

  const presentedHash = await computeSha256(rawHeader);
  if (!constantTimeEqual(encoder.encode(presentedHash), encoder.encode(storedHash))) {
    return { valid: false, reason: 'VAULT_REAUTH_INVALID' };
  }

  return {
    valid: true,
    grant: {
      tokenHash: storedHash,
      userId: storedUserId,
      sessionId: storedSessionId,
      expiresAt,
      twoFactorVerified: Boolean(val.twoFactorVerified),
    },
  };
}

async function requireVaultGrant(ctx: WorkerContext): Promise<Response | null> {
  const check = await readVaultGrantState(ctx);
  if (!check.valid) {
    return errorResponse(
      403,
      check.expired
        ? 'Security Vault unlock expired. Re-authenticate to continue.'
        : 'Security Vault is locked. Fresh administrator re-authentication is required.',
      { code: check.reason }
    );
  }
  return null;
}

async function loadTargetApp(ctx: WorkerContext, requestedAppId: unknown) {
  const appId = Number(requestedAppId);
  if (!Number.isFinite(appId) || appId <= 0) return null;
  const rows = await ctx.db
    .select()
    .from(connectedApps)
    .where(eq(connectedApps.id, Math.floor(appId)))
    .limit(1);
  return rows[0] ?? null;
}

export function registerFirebaseVaultRoutes(
  router: WorkerRouter,
  options?: { fetchFn?: typeof fetch }
): void {
  const failedReauthAttempts = new Map<string, number[]>();
  const REAUTH_WINDOW_MS = 15 * 60_000;
  const REAUTH_MAX_FAILS = 5;
  const uploadLimiter = new SlidingWindowLimiter(15, 60_000);
  const fetchFn = options?.fetchFn;

  const pruneFailedAttempts = (key: string, now: number): number[] => {
    const existing = (failedReauthAttempts.get(key) || []).filter((t) => now - t < REAUTH_WINDOW_MS);
    if (existing.length > 0) {
      failedReauthAttempts.set(key, existing);
    } else {
      failedReauthAttempts.delete(key);
    }
    return existing;
  };

  // 1. Fresh Re-authentication for Security Vault (password + optional existing TOTP 2FA)
  router.post('/api/vault/firebase/reauth', async (ctx: WorkerContext) => {
    const authFail = await requireAuth(ctx);
    if (authFail) return authFail;
    const admin = ctx.adminUser!;

    if (!hasPermission(admin.permissions, ['settings.read', 'apps.read', 'apps.manage'])) {
      return errorResponse(403, 'Forbidden: Insufficient permissions to unlock Security Vault.');
    }

    const limiterKey = `${admin.id}:${ctx.clientIp}`;
    const now = Date.now();
    const recentFails = pruneFailedAttempts(limiterKey, now);
    if (recentFails.length >= REAUTH_MAX_FAILS) {
      const oldest = recentFails[0];
      return errorResponse(
        429,
        'Too many failed Security Vault unlock attempts. Please wait before trying again.',
        {
          code: 'VAULT_REAUTH_RATE_LIMITED',
          retryAfterMs: Math.max(1000, REAUTH_WINDOW_MS - (now - oldest)),
        }
      );
    }

    const body = await readJsonBody<{ password?: string; totpCode?: string }>(ctx.request);
    const password = typeof body.password === 'string' ? body.password : '';
    const totpCode = typeof body.totpCode === 'string' ? body.totpCode.trim() : '';

    const userRows = await ctx.db.select().from(users).where(eq(users.id, admin.id)).limit(1);
    const userRow = userRows[0];

    const recordFailure = async (reason: string, message: string) => {
      const failTime = Date.now();
      const updated = [...pruneFailedAttempts(limiterKey, failTime), failTime];
      failedReauthAttempts.set(limiterKey, updated);
      const locked = updated.length >= REAUTH_MAX_FAILS;
      const remaining = Math.max(0, REAUTH_MAX_FAILS - updated.length);

      await writeAuditLog(ctx.db, {
        actorId: admin.id,
        actorEmail: admin.email,
        action: 'vault.reauth_failed',
        module: 'firebase_vault',
        targetType: 'user',
        targetId: admin.id,
        details: { reason, rateLimited: locked, failedCount: updated.length },
        ipAddress: ctx.clientIp,
        userAgent: ctx.userAgent,
        status: 'failure',
      });
      if (locked) {
        return errorResponse(
          429,
          'Too many failed Security Vault unlock attempts. Please wait before trying again.',
          {
            code: 'VAULT_REAUTH_RATE_LIMITED',
            retryAfterMs: Math.max(1000, REAUTH_WINDOW_MS - (failTime - updated[0])),
          }
        );
      }
      return errorResponse(401, message, { code: reason, attemptsRemaining: remaining });
    };

    if (!userRow?.passwordHash || !password) {
      return recordFailure('INVALID_PASSWORD', 'Administrator password is required to unlock Security Vault.');
    }

    const passwordValid = await verifyPassword(password, userRow.passwordHash);
    if (!passwordValid) {
      return recordFailure('INVALID_PASSWORD', 'Incorrect administrator password.');
    }

    let twoFactorVerified = false;
    if (userRow.twoFactorEnabled && userRow.twoFactorSecret) {
      if (!totpCode) {
        return errorResponse(401, 'Two-factor authentication code (6 digits) is required.', {
          code: 'TOTP_REQUIRED',
          requiresTwoFactor: true,
        });
      }
      const totpOk = await verifyTotpToken(userRow.twoFactorSecret, totpCode);
      if (!totpOk) {
        return recordFailure('INVALID_TOTP', 'Invalid two-factor authentication code.');
      }
      twoFactorVerified = true;
    }

    // Clear failed-attempt counter on successful unlock
    failedReauthAttempts.delete(limiterKey);

    const rawGrant = generateSessionToken();
    const tokenHash = await computeSha256(rawGrant);
    const expiresAt = new Date(Date.now() + VAULT_GRANT_TTL_MS).toISOString();
    const key = vaultGrantKey(admin.sessionId);

    const existing = await ctx.db
      .select({ key: systemSettings.key })
      .from(systemSettings)
      .where(eq(systemSettings.key, key))
      .limit(1);

    const payload: StoredVaultGrant = {
      tokenHash,
      userId: admin.id,
      sessionId: admin.sessionId,
      expiresAt,
      twoFactorVerified,
    };

    if (existing[0]) {
      await ctx.db
        .update(systemSettings)
        .set({ value: payload as unknown as Record<string, unknown>, updatedBy: admin.id, updatedAt: new Date() })
        .where(eq(systemSettings.key, key));
    } else {
      await ctx.db.insert(systemSettings).values({
        key,
        category: 'security_internal',
        value: payload as unknown as Record<string, unknown>,
        description: 'Short-lived hashed Security Vault unlock grant (expires automatically).',
        updatedBy: admin.id,
        updatedAt: new Date(),
      });
    }

    await writeAuditLog(ctx.db, {
      actorId: admin.id,
      actorEmail: admin.email,
      action: 'vault.reauth_success',
      module: 'firebase_vault',
      targetType: 'session',
      targetId: admin.sessionId,
      details: { twoFactorVerified, expiresAt },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
      status: 'success',
    });

    return jsonResponse({
      unlocked: true,
      vaultGrantToken: rawGrant,
      expiresAt,
      ttlSeconds: Math.floor(VAULT_GRANT_TTL_MS / 1000),
      twoFactorVerified,
    });
  });

  // 2. Lock Security Vault immediately
  router.post('/api/vault/firebase/lock', async (ctx: WorkerContext) => {
    const authFail = await requireAuth(ctx);
    if (authFail) return authFail;
    const admin = ctx.adminUser!;
    await ctx.db.delete(systemSettings).where(eq(systemSettings.key, vaultGrantKey(admin.sessionId)));

    await writeAuditLog(ctx.db, {
      actorId: admin.id,
      actorEmail: admin.email,
      action: 'vault.locked',
      module: 'firebase_vault',
      targetType: 'session',
      targetId: admin.sessionId,
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ locked: true });
  });

  // 3. Vault Status & Safe Integration Overview (NO secrets ever returned)
  router.get('/api/vault/firebase/status', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'settings.read');
    if (permFail) return permFail;
    const admin = ctx.adminUser!;

    const allApps = await ctx.db.select().from(connectedApps).orderBy(connectedApps.id);
    let accessibleApps = allApps;
    if (admin.roleSlug !== 'super_admin' && !admin.permissions.has('*')) {
      const grants = await ctx.db
        .select()
        .from(userAppPermissions)
        .where(eq(userAppPermissions.userId, admin.id));
      if (grants.length > 0) {
        const allowedIds = new Set(grants.map((g) => g.appId));
        accessibleApps = allApps.filter((a) => allowedIds.has(a.id));
      }
    }

    const reqAppId = Number(ctx.url.searchParams.get('appId'));
    const selectedApp =
      (Number.isFinite(reqAppId) && reqAppId > 0
        ? allApps.find((a) => a.id === reqAppId)
        : undefined) ||
      accessibleApps.find((a) => a.packageName.toLowerCase() === 'com.cyberking.candymindmatch') ||
      accessibleApps[0] ||
      null;

    if (selectedApp) {
      const accessFail = await requireAppAccess(ctx, selectedApp.id, 'apps.read');
      if (accessFail) return accessFail;
    }

    const encKeys = await resolvePushEncryptionKeys(ctx.env);
    const primaryEnc = encKeys.find((k) => k.isPrimary);
    const hasPrevKey = encKeys.some((k) => !k.isPrimary);
    const encryption = {
      configured: hasPushEncryptionKey(ctx.env),
      algorithm: 'AES-256-GCM',
      keyIdPreview: primaryEnc?.keyId || '',
      prevKeyConfigured: hasPrevKey,
      productionMode: isProductionEnv(ctx.env),
    };

    const reauthCheck = await readVaultGrantState(ctx);
    const reauthStatus = reauthCheck.valid
      ? {
          unlocked: true,
          expiresAt: reauthCheck.grant.expiresAt,
          twoFactorVerified: reauthCheck.grant.twoFactorVerified,
          requiresTwoFactor: admin.twoFactorEnabled,
        }
      : {
          unlocked: false,
          expiresAt: null,
          twoFactorVerified: false,
          requiresTwoFactor: admin.twoFactorEnabled,
        };

    const recentAudits = await ctx.db
      .select({
        id: auditLogs.id,
        actorEmail: auditLogs.actorEmail,
        action: auditLogs.action,
        module: auditLogs.module,
        targetType: auditLogs.targetType,
        targetId: auditLogs.targetId,
        status: auditLogs.status,
        details: auditLogs.details,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .where(inArray(auditLogs.module, ['firebase_vault', 'push']))
      .orderBy(desc(auditLogs.id))
      .limit(20);

    const appSummaries = accessibleApps.map((app) => {
      const v = extractPublicFirebaseVault(app.settingsJson);
      return {
        id: app.id,
        name: app.name,
        packageName: app.packageName,
        currentVersion: app.currentVersion || '',
        vaultStatus: v.status,
        projectId: v.projectId,
        approvedProjectId: v.approvedProjectId,
      };
    });

    if (!selectedApp) {
      return jsonResponse({
        apps: appSummaries,
        selectedApp: null,
        vault: null,
        pushConfig: null,
        encryption,
        conflict: null,
        safeIntegrationSummary: '',
        auditLogs: recentAudits,
        reauthStatus,
      });
    }

    const vault = extractPublicFirebaseVault(selectedApp.settingsJson);
    const pushConfig = extractPublicPushConfig(selectedApp.settingsJson);
    const isCandy = selectedApp.packageName.toLowerCase() === 'com.cyberking.candymindmatch';
    const conflict = isCandy
      ? CANDY_SPEC_CONFLICTS.find((c) => c.id === 'firebase_project_id') || null
      : null;

    const safeIntegrationSummary = buildSafeIntegrationSummary({
      appName: selectedApp.name,
      packageName: selectedApp.packageName,
      currentVersion: selectedApp.currentVersion || '',
      projectId: vault.projectId || pushConfig.projectId,
      approvedProjectId: vault.approvedProjectId,
      maskedClientEmail: vault.maskedClientEmail || pushConfig.clientEmailMasked,
      vaultStatus: vault.status,
      credentialVersion: vault.credentialVersion,
      defaultTopic: vault.defaultTopic || pushConfig.defaultTopic,
      encryptionConfigured: encryption.configured,
      lastVerifiedAt: vault.lastVerifiedAt,
      lastSuccessfulTestAt: vault.lastSuccessfulTestAt,
      apiBaseUrl: ctx.env.APP_URL || '',
    });

    const selectedSettings = asObj(selectedApp.settingsJson);
    const versionCodeCandidate = Number(selectedSettings.versionCode ?? selectedSettings.currentVersionCode);

    return jsonResponse({
      apps: appSummaries,
      selectedApp: {
        id: selectedApp.id,
        name: selectedApp.name,
        packageName: selectedApp.packageName,
        currentVersion: selectedApp.currentVersion || '',
        currentVersionCode: Number.isFinite(versionCodeCandidate) && versionCodeCandidate > 0 ? versionCodeCandidate : null,
      },
      vault,
      pushConfig,
      encryption,
      conflict,
      safeIntegrationSummary,
      auditLogs: recentAudits.map((row) => ({
        ...row,
        createdAt: new Date(row.createdAt).toISOString(),
      })),
      reauthStatus,
    });
  });

  // 4. Explicitly set Approved Production Firebase Project ID
  router.put('/api/vault/firebase/approved-project', async (ctx: WorkerContext) => {
    const authFail = await requireAuth(ctx);
    if (authFail) return authFail;
    const vaultFail = await requireVaultGrant(ctx);
    if (vaultFail) return vaultFail;

    const body = await readJsonBody<{ appId?: number; approvedProjectId?: string }>(ctx.request);
    const app = await loadTargetApp(ctx, body.appId);
    if (!app) return errorResponse(404, 'Application not found.');

    const accessFail = await requireAppAccess(ctx, app.id, 'apps.manage');
    if (accessFail) return accessFail;

    const projectCheck = validateApprovedProjectId(body.approvedProjectId);
    if (!projectCheck.ok) {
      return errorResponse(400, projectCheck.error);
    }

    const settings = { ...asObj(app.settingsJson) };
    const currentVault = extractStoredFirebaseVault(settings);
    const nextVault: StoredFirebaseVaultState = {
      ...currentVault,
      approvedProjectId: projectCheck.value,
      history: appendVaultHistory(currentVault.history, {
        version: currentVault.credentialVersion,
        action: 'approved_project_updated',
        status: currentVault.status,
        projectId: currentVault.projectId || projectCheck.value,
        maskedClientEmail: currentVault.maskedClientEmail,
        privateKeyId: currentVault.privateKeyId,
        encryptionKeyId: currentVault.encryptionKeyId,
        actorEmail: ctx.adminUser!.email,
        note: `Approved production Firebase project set to "${projectCheck.value}".`,
      }),
    };
    settings.firebaseVault = nextVault;

    await ctx.db
      .update(connectedApps)
      .set({ settingsJson: settings, updatedAt: new Date() })
      .where(eq(connectedApps.id, app.id));

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'vault.approved_project_updated',
      module: 'firebase_vault',
      targetType: 'connected_app',
      targetId: app.id,
      details: { appId: app.id, approvedProjectId: projectCheck.value },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({
      ok: true,
      vault: extractPublicFirebaseVault(settings),
    });
  });

  // 5. One-File Upload -> Validate -> Project Match -> Real OAuth -> Real FCM Probe -> Encrypt -> Activate
  router.post('/api/vault/firebase/upload-and-activate', async (ctx: WorkerContext) => {
    const authFail = await requireAuth(ctx);
    if (authFail) return authFail;
    const vaultFail = await requireVaultGrant(ctx);
    if (vaultFail) return vaultFail;
    const admin = ctx.adminUser!;

    const rate = uploadLimiter.consume(`${admin.id}:${ctx.clientIp}`);
    if (!rate.allowed) {
      return errorResponse(429, 'Too many credential upload attempts. Please wait a minute.', {
        retryAfterMs: rate.resetMs,
      });
    }

    const body = await readJsonBody<{
      appId?: number;
      filename?: string;
      fileSizeBytes?: number;
      serviceAccountJson?: string;
      approvedProjectId?: string;
      defaultTopic?: string;
      replaceConfirmed?: boolean;
    }>(ctx.request);

    const app = await loadTargetApp(ctx, body.appId);
    if (!app) return errorResponse(404, 'Application not found.');

    const accessFail = await requireAppAccess(ctx, app.id, 'apps.manage');
    if (accessFail) return accessFail;

    const fileCheck = sanitizeUploadFilename(body.filename);
    if (!fileCheck.ok) {
      return errorResponse(400, fileCheck.error);
    }

    const rawJson = typeof body.serviceAccountJson === 'string' ? body.serviceAccountJson : '';
    const actualBytes = getUtf8ByteLength(rawJson);
    const declaredBytes = Number(body.fileSizeBytes);
    if (actualBytes === 0) {
      return errorResponse(400, 'Service Account JSON file is empty.');
    }
    if (
      actualBytes > MAX_SERVICE_ACCOUNT_JSON_BYTES ||
      (Number.isFinite(declaredBytes) && declaredBytes > MAX_SERVICE_ACCOUNT_JSON_BYTES)
    ) {
      return errorResponse(
        413,
        `Service Account JSON exceeds the maximum allowed size of ${MAX_SERVICE_ACCOUNT_JSON_BYTES / 1024} KB.`
      );
    }

    const settings = { ...asObj(app.settingsJson) };
    const currentVault = extractStoredFirebaseVault(settings);

    const effectiveApprovedProject =
      typeof body.approvedProjectId === 'string' && body.approvedProjectId.trim()
        ? body.approvedProjectId.trim().toLowerCase()
        : currentVault.approvedProjectId;

    if (!effectiveApprovedProject) {
      return errorResponse(
        400,
        'Select and confirm the approved production Firebase Project ID before uploading credentials.',
        { code: 'APPROVED_PROJECT_REQUIRED' }
      );
    }

    const approvedCheck = validateApprovedProjectId(effectiveApprovedProject);
    if (!approvedCheck.ok) {
      return errorResponse(400, approvedCheck.error, { code: 'INVALID_APPROVED_PROJECT' });
    }

    const topic = sanitizeTopicName(body.defaultTopic, currentVault.defaultTopic || 'all_users');
    const verification = await verifyServiceAccountCredentials({
      serviceAccountJson: rawJson,
      filename: fileCheck.value,
      fileSizeBytes: actualBytes,
      approvedProjectId: approvedCheck.value,
      defaultTopic: topic,
      fetchFn,
    });

    const nowIso = new Date().toISOString();

    if (!verification.ok) {
      // Preserve existing active credential untouched on ANY verification failure
      const hasWorkingActive =
        currentVault.status === 'active' && Boolean(getSafeStoredFcmRaw(settings));
      const nextVault: StoredFirebaseVaultState = {
        ...currentVault,
        status: hasWorkingActive ? 'active' : 'failed',
        lastVerifiedAt: nowIso,
        lastError: verification.errorMessage,
        lastDiagnosticId: verification.report.diagnosticId,
        lastVerificationReport: verification.report,
        history: appendVaultHistory(currentVault.history, {
          version: currentVault.credentialVersion,
          action: 'verification_failed',
          status: hasWorkingActive ? 'active' : 'failed',
          projectId: verification.report.detectedProjectId || currentVault.projectId,
          maskedClientEmail:
            verification.report.maskedClientEmail || currentVault.maskedClientEmail,
          privateKeyId: verification.report.privateKeyId || currentVault.privateKeyId,
          encryptionKeyId: currentVault.encryptionKeyId,
          actorEmail: admin.email,
          diagnosticId: verification.report.diagnosticId,
          filename: fileCheck.value,
          note: `Failed at ${verification.report.failedStage}: ${verification.errorMessage}${hasWorkingActive ? ' (previous active credential preserved)' : ''}`,
        }),
      };
      settings.firebaseVault = nextVault;
      await ctx.db
        .update(connectedApps)
        .set({ settingsJson: settings, updatedAt: new Date() })
        .where(eq(connectedApps.id, app.id));

      await writeAuditLog(ctx.db, {
        actorId: admin.id,
        actorEmail: admin.email,
        action: 'vault.credential_verification_failed',
        module: 'firebase_vault',
        targetType: 'connected_app',
        targetId: app.id,
        details: {
          appId: app.id,
          diagnosticId: verification.report.diagnosticId,
          failedStage: verification.report.failedStage,
          errorCode: verification.errorCode,
          approvedProjectId: approvedCheck.value,
          detectedProjectId: verification.report.detectedProjectId,
          preservedActive: hasWorkingActive,
        },
        ipAddress: ctx.clientIp,
        userAgent: ctx.userAgent,
        status: 'failure',
      });

      return errorResponse(verification.httpStatus, verification.errorMessage, {
        code: verification.errorCode,
        verificationReport: verification.report,
        preservedActive: hasWorkingActive,
      });
    }

    // Require explicit confirmation before replacing an already-active working credential
    const existingRawFcm = getSafeStoredFcmRaw(settings);
    const isReplacingActive = currentVault.status === 'active' && Boolean(existingRawFcm);
    if (isReplacingActive && body.replaceConfirmed !== true) {
      return errorResponse(
        409,
        'An active Firebase credential is already configured. Confirm replacement before activating the new file.',
        {
          code: 'REPLACEMENT_CONFIRMATION_REQUIRED',
          verificationReport: verification.report,
          existingProjectId: currentVault.projectId,
          existingMaskedEmail: currentVault.maskedClientEmail,
        }
      );
    }

    // Fail closed in production when PUSH_ENCRYPTION_KEY is missing
    const encConfigured = hasPushEncryptionKey(ctx.env);
    if (!encConfigured && isProductionEnv(ctx.env)) {
      return errorResponse(
        503,
        'Server encryption key (PUSH_ENCRYPTION_KEY) is missing in production. Set it via Cloudflare Worker Secrets before activating credentials.',
        { code: 'ENCRYPTION_KEY_MISSING' }
      );
    }

    const encryptedPrivateKey = await encryptPushSecret(verification.config.privateKey, ctx.env);
    const normalizedFullJson = JSON.stringify({
      type: 'service_account',
      project_id: verification.config.projectId,
      client_email: verification.config.clientEmail,
      private_key: verification.config.privateKey,
      private_key_id: verification.config.privateKeyId,
      token_uri: verification.config.tokenUri,
    });
    const encryptedFullCredential = await encryptPushSecret(normalizedFullJson, ctx.env);
    const encryptionKeyId = extractEncryptionKeyId(encryptedFullCredential);

    const nextPushFcmConfig: StoredPushFcmConfig = {
      ...verification.config,
      privateKey: encryptedPrivateKey,
      defaultTopic: topic,
      updatedAt: nowIso,
    };

    const previousBackup = existingRawFcm
      ? {
          pushFcmConfig: existingRawFcm,
          encryptedFullCredential: currentVault.encryptedFullCredential || '',
          projectId: currentVault.projectId || existingRawFcm.projectId,
          maskedClientEmail:
            currentVault.maskedClientEmail || maskServiceAccountEmail(existingRawFcm.clientEmail),
          privateKeyId: currentVault.privateKeyId || existingRawFcm.privateKeyId,
          encryptionKeyId: currentVault.encryptionKeyId,
          credentialVersion: currentVault.credentialVersion || 1,
          activatedAt: currentVault.activatedAt || existingRawFcm.updatedAt || nowIso,
          defaultTopic: currentVault.defaultTopic || existingRawFcm.defaultTopic || 'all_users',
        }
      : currentVault.previousCredentialBackup || null;

    const nextVersion = Math.max(0, currentVault.credentialVersion) + 1;
    const nextVault: StoredFirebaseVaultState = {
      status: 'active',
      approvedProjectId: approvedCheck.value,
      projectId: verification.config.projectId,
      maskedClientEmail: maskServiceAccountEmail(verification.config.clientEmail),
      privateKeyId: verification.config.privateKeyId,
      defaultTopic: topic,
      filename: fileCheck.value,
      fileSizeBytes: actualBytes,
      credentialVersion: nextVersion,
      encryptionAlgorithm: encryptionKeyId ? 'AES-256-GCM' : 'unencrypted',
      encryptionKeyId,
      uploadedAt: nowIso,
      activatedAt: nowIso,
      lastVerifiedAt: nowIso,
      lastSuccessfulTestAt: nowIso,
      lastError: null,
      lastDiagnosticId: verification.report.diagnosticId,
      lastVerificationReport: verification.report,
      encryptedFullCredential,
      previousCredentialBackup: previousBackup,
      history: appendVaultHistory(currentVault.history, {
        version: nextVersion,
        action: isReplacingActive ? 'replaced' : 'activated',
        status: 'active',
        projectId: verification.config.projectId,
        maskedClientEmail: maskServiceAccountEmail(verification.config.clientEmail),
        privateKeyId: verification.config.privateKeyId,
        encryptionKeyId,
        actorEmail: admin.email,
        diagnosticId: verification.report.diagnosticId,
        filename: fileCheck.value,
        note: isReplacingActive
          ? `Replaced active credential with v${nextVersion} (previous version backed up).`
          : `Validated, encrypted, and activated credential v${nextVersion}.`,
      }),
    };

    settings.pushFcmConfig = nextPushFcmConfig;
    settings.firebaseVault = nextVault;
    settings.firebaseProjectId = verification.config.projectId;

    await ctx.db
      .update(connectedApps)
      .set({ settingsJson: settings, updatedAt: new Date() })
      .where(eq(connectedApps.id, app.id));

    await writeAuditLog(ctx.db, {
      actorId: admin.id,
      actorEmail: admin.email,
      action: isReplacingActive ? 'vault.credential_replaced' : 'vault.credential_activated',
      module: 'firebase_vault',
      targetType: 'connected_app',
      targetId: app.id,
      details: {
        appId: app.id,
        projectId: verification.config.projectId,
        maskedClientEmail: nextVault.maskedClientEmail,
        credentialVersion: nextVersion,
        encryptionAlgorithm: nextVault.encryptionAlgorithm,
        encryptionKeyId,
        diagnosticId: verification.report.diagnosticId,
        filename: fileCheck.value,
        realVerification: verification.report.isRealVerification,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({
      ok: true,
      activated: true,
      encryptionConfigured: encConfigured,
      vault: extractPublicFirebaseVault(settings),
      pushConfig: extractPublicPushConfig(settings),
      verificationReport: verification.report,
    });
  });

  // 6. Re-verify stored active credential via real OAuth2 + FCM validate_only probe
  router.post('/api/vault/firebase/verify', async (ctx: WorkerContext) => {
    const authFail = await requireAuth(ctx);
    if (authFail) return authFail;
    const vaultFail = await requireVaultGrant(ctx);
    if (vaultFail) return vaultFail;
    const admin = ctx.adminUser!;

    const body = await readJsonBody<{ appId?: number }>(ctx.request);
    const app = await loadTargetApp(ctx, body.appId);
    if (!app) return errorResponse(404, 'Application not found.');

    const accessFail = await requireAppAccess(ctx, app.id, 'apps.manage');
    if (accessFail) return accessFail;

    const settings = { ...asObj(app.settingsJson) };
    const currentVault = extractStoredFirebaseVault(settings);
    const rawFcm = getSafeStoredFcmRaw(settings);
    if (!rawFcm && !currentVault.encryptedFullCredential) {
      return errorResponse(404, 'No Firebase credential is stored for this app.');
    }

    let fullJsonToTest = '';
    if (currentVault.encryptedFullCredential) {
      const dec = await decryptPushSecret(currentVault.encryptedFullCredential, ctx.env);
      if (!dec.ok) {
        return errorResponse(500, redactFirebaseVaultSecretsFromText(dec.error));
      }
      fullJsonToTest = dec.value;
    } else if (rawFcm) {
      const dec = await decryptPushSecret(rawFcm.privateKey, ctx.env);
      if (!dec.ok) {
        return errorResponse(500, redactFirebaseVaultSecretsFromText(dec.error));
      }
      fullJsonToTest = JSON.stringify({
        type: 'service_account',
        project_id: rawFcm.projectId,
        client_email: rawFcm.clientEmail,
        private_key: dec.value,
        private_key_id: rawFcm.privateKeyId,
        token_uri: rawFcm.tokenUri,
      });
    }

    const approvedProject = currentVault.approvedProjectId || rawFcm?.projectId || '';
    const verification = await verifyServiceAccountCredentials({
      serviceAccountJson: fullJsonToTest,
      filename: currentVault.filename || 'stored-credential.json',
      fileSizeBytes: getUtf8ByteLength(fullJsonToTest),
      approvedProjectId: approvedProject,
      defaultTopic: currentVault.defaultTopic || rawFcm?.defaultTopic || 'all_users',
      fetchFn,
    });

    const nowIso = new Date().toISOString();
    const nextVault: StoredFirebaseVaultState = {
      ...currentVault,
      lastVerifiedAt: nowIso,
      lastSuccessfulTestAt: verification.ok ? nowIso : currentVault.lastSuccessfulTestAt,
      lastError: verification.ok ? null : verification.errorMessage,
      lastDiagnosticId: verification.report.diagnosticId,
      lastVerificationReport: verification.report,
      history: appendVaultHistory(currentVault.history, {
        version: currentVault.credentialVersion,
        action: verification.ok ? 'verified' : 'verification_failed',
        status: currentVault.status,
        projectId: currentVault.projectId,
        maskedClientEmail: currentVault.maskedClientEmail,
        privateKeyId: currentVault.privateKeyId,
        encryptionKeyId: currentVault.encryptionKeyId,
        actorEmail: admin.email,
        diagnosticId: verification.report.diagnosticId,
        note: verification.ok
          ? 'Real OAuth2 + FCM validate_only probe passed (zero player messages sent).'
          : `Verification failed at ${verification.report.failedStage}: ${verification.errorMessage}`,
      }),
    };
    settings.firebaseVault = nextVault;

    await ctx.db
      .update(connectedApps)
      .set({ settingsJson: settings, updatedAt: new Date() })
      .where(eq(connectedApps.id, app.id));

    await writeAuditLog(ctx.db, {
      actorId: admin.id,
      actorEmail: admin.email,
      action: verification.ok ? 'vault.credential_verified' : 'vault.credential_verify_failed',
      module: 'firebase_vault',
      targetType: 'connected_app',
      targetId: app.id,
      details: {
        appId: app.id,
        diagnosticId: verification.report.diagnosticId,
        ok: verification.ok,
        failedStage: verification.ok ? null : verification.report.failedStage,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
      status: verification.ok ? 'success' : 'failure',
    });

    if (!verification.ok) {
      return errorResponse(verification.httpStatus, verification.errorMessage, {
        code: verification.errorCode,
        verificationReport: verification.report,
        vault: extractPublicFirebaseVault(settings),
      });
    }

    return jsonResponse({
      ok: true,
      verificationReport: verification.report,
      vault: extractPublicFirebaseVault(settings),
    });
  });

  // 7. Lifecycle Actions: disable, enable, revoke, restore_previous, rotate_key
  router.post('/api/vault/firebase/action', async (ctx: WorkerContext) => {
    const authFail = await requireAuth(ctx);
    if (authFail) return authFail;
    const vaultFail = await requireVaultGrant(ctx);
    if (vaultFail) return vaultFail;
    const admin = ctx.adminUser!;

    const body = await readJsonBody<{
      appId?: number;
      action?: 'disable' | 'enable' | 'revoke' | 'restore_previous' | 'rotate_key';
    }>(ctx.request);

    const app = await loadTargetApp(ctx, body.appId);
    if (!app) return errorResponse(404, 'Application not found.');

    const accessFail = await requireAppAccess(ctx, app.id, 'apps.manage');
    if (accessFail) return accessFail;

    const action = body.action;
    const settings = { ...asObj(app.settingsJson) };
    const currentVault = extractStoredFirebaseVault(settings);
    const nowIso = new Date().toISOString();

    if (action === 'disable') {
      if (!getSafeStoredFcmRaw(settings)) {
        return errorResponse(400, 'No stored credential to disable.');
      }
      settings.firebaseVault = {
        ...currentVault,
        status: 'disabled',
        history: appendVaultHistory(currentVault.history, {
          version: currentVault.credentialVersion,
          action: 'disabled',
          status: 'disabled',
          projectId: currentVault.projectId,
          maskedClientEmail: currentVault.maskedClientEmail,
          privateKeyId: currentVault.privateKeyId,
          encryptionKeyId: currentVault.encryptionKeyId,
          actorEmail: admin.email,
          note: 'FCM sends paused safely. Encrypted credential preserved for re-enable.',
        }),
      };
    } else if (action === 'enable') {
      const rawFcm = getSafeStoredFcmRaw(settings);
      if (!rawFcm) {
        return errorResponse(400, 'No stored credential is available to re-enable.');
      }
      let fullJson: string;
      if (currentVault.encryptedFullCredential) {
        const dec = await decryptPushSecret(currentVault.encryptedFullCredential, ctx.env);
        if (!dec.ok) return errorResponse(500, redactFirebaseVaultSecretsFromText(dec.error));
        fullJson = dec.value;
      } else {
        const dec = await decryptPushSecret(rawFcm.privateKey, ctx.env);
        if (!dec.ok) return errorResponse(500, redactFirebaseVaultSecretsFromText(dec.error));
        fullJson = JSON.stringify({
          type: 'service_account',
          project_id: rawFcm.projectId,
          client_email: rawFcm.clientEmail,
          private_key: dec.value,
          private_key_id: rawFcm.privateKeyId,
          token_uri: rawFcm.tokenUri,
        });
      }
      const verification = await verifyServiceAccountCredentials({
        serviceAccountJson: fullJson,
        filename: currentVault.filename || 'stored-credential.json',
        fileSizeBytes: getUtf8ByteLength(fullJson),
        approvedProjectId: currentVault.approvedProjectId || rawFcm.projectId,
        defaultTopic: currentVault.defaultTopic || rawFcm.defaultTopic || 'all_users',
        fetchFn,
      });
      if (!verification.ok) {
        return errorResponse(
          verification.httpStatus,
          `Cannot re-enable credential because verification failed: ${verification.errorMessage}`,
          { code: verification.errorCode, verificationReport: verification.report }
        );
      }
      settings.firebaseVault = {
        ...currentVault,
        status: 'active',
        lastVerifiedAt: nowIso,
        lastSuccessfulTestAt: nowIso,
        lastError: null,
        lastDiagnosticId: verification.report.diagnosticId,
        lastVerificationReport: verification.report,
        history: appendVaultHistory(currentVault.history, {
          version: currentVault.credentialVersion,
          action: 'enabled',
          status: 'active',
          projectId: currentVault.projectId,
          maskedClientEmail: currentVault.maskedClientEmail,
          privateKeyId: currentVault.privateKeyId,
          encryptionKeyId: currentVault.encryptionKeyId,
          actorEmail: admin.email,
          diagnosticId: verification.report.diagnosticId,
          note: 'Credential re-verified and re-enabled.',
        }),
      };
    } else if (action === 'revoke') {
      delete settings.pushFcmConfig;
      settings.firebaseVault = {
        ...currentVault,
        status: 'revoked',
        projectId: '',
        maskedClientEmail: '',
        privateKeyId: '',
        filename: '',
        fileSizeBytes: 0,
        encryptionAlgorithm: 'unencrypted',
        encryptionKeyId: '',
        encryptedFullCredential: undefined,
        previousCredentialBackup: null,
        lastError: null,
        history: appendVaultHistory(currentVault.history, {
          version: currentVault.credentialVersion,
          action: 'revoked',
          status: 'revoked',
          projectId: currentVault.projectId,
          maskedClientEmail: currentVault.maskedClientEmail,
          privateKeyId: currentVault.privateKeyId,
          encryptionKeyId: currentVault.encryptionKeyId,
          actorEmail: admin.email,
          note: 'Stored Service Account credentials and backup permanently revoked and wiped.',
        }),
      };
    } else if (action === 'restore_previous') {
      const backup = currentVault.previousCredentialBackup;
      if (!backup?.pushFcmConfig?.privateKey) {
        return errorResponse(404, 'No previous credential backup is available to restore.');
      }
      const nextVersion = Math.max(0, currentVault.credentialVersion) + 1;
      const currentActiveFcm = getSafeStoredFcmRaw(settings);
      settings.pushFcmConfig = {
        ...backup.pushFcmConfig,
        updatedAt: nowIso,
      };
      settings.firebaseProjectId = backup.projectId;
      settings.firebaseVault = {
        ...currentVault,
        status: 'active',
        approvedProjectId: backup.projectId,
        projectId: backup.projectId,
        maskedClientEmail: backup.maskedClientEmail,
        privateKeyId: backup.privateKeyId,
        defaultTopic: backup.defaultTopic || currentVault.defaultTopic,
        credentialVersion: nextVersion,
        encryptionAlgorithm: backup.encryptionKeyId ? 'AES-256-GCM' : 'unencrypted',
        encryptionKeyId: backup.encryptionKeyId,
        activatedAt: nowIso,
        lastError: null,
        encryptedFullCredential: backup.encryptedFullCredential || undefined,
        previousCredentialBackup: currentActiveFcm
          ? {
              pushFcmConfig: currentActiveFcm,
              encryptedFullCredential: currentVault.encryptedFullCredential || '',
              projectId: currentVault.projectId || currentActiveFcm.projectId,
              maskedClientEmail: currentVault.maskedClientEmail,
              privateKeyId: currentVault.privateKeyId,
              encryptionKeyId: currentVault.encryptionKeyId,
              credentialVersion: currentVault.credentialVersion,
              activatedAt: currentVault.activatedAt || nowIso,
              defaultTopic: currentVault.defaultTopic,
            }
          : null,
        history: appendVaultHistory(currentVault.history, {
          version: nextVersion,
          action: 'restored_previous',
          status: 'active',
          projectId: backup.projectId,
          maskedClientEmail: backup.maskedClientEmail,
          privateKeyId: backup.privateKeyId,
          encryptionKeyId: backup.encryptionKeyId,
          actorEmail: admin.email,
          note: `Restored previous credential backup (formerly v${backup.credentialVersion}) as v${nextVersion}.`,
        }),
      };
    } else if (action === 'rotate_key') {
      if (!hasPushEncryptionKey(ctx.env)) {
        return errorResponse(
          503,
          'PUSH_ENCRYPTION_KEY must be configured before rotating encryption keys.',
          { code: 'ENCRYPTION_KEY_MISSING' }
        );
      }
      const rawFcm = getSafeStoredFcmRaw(settings);
      if (!rawFcm) {
        return errorResponse(404, 'No stored credential available to re-encrypt.');
      }
      const decPriv = await decryptPushSecret(rawFcm.privateKey, ctx.env);
      if (!decPriv.ok) {
        return errorResponse(500, redactFirebaseVaultSecretsFromText(decPriv.error));
      }
      const newPrivEnv = await encryptPushSecret(decPriv.value, ctx.env);
      let newFullEnv: string;
      if (currentVault.encryptedFullCredential) {
        const decFull = await decryptPushSecret(currentVault.encryptedFullCredential, ctx.env);
        if (!decFull.ok) {
          return errorResponse(500, redactFirebaseVaultSecretsFromText(decFull.error));
        }
        newFullEnv = await encryptPushSecret(decFull.value, ctx.env);
      } else {
        newFullEnv = await encryptPushSecret(
          JSON.stringify({
            type: 'service_account',
            project_id: rawFcm.projectId,
            client_email: rawFcm.clientEmail,
            private_key: decPriv.value,
            private_key_id: rawFcm.privateKeyId,
            token_uri: rawFcm.tokenUri,
          }),
          ctx.env
        );
      }
      const newKeyId = extractEncryptionKeyId(newFullEnv);
      settings.pushFcmConfig = { ...rawFcm, privateKey: newPrivEnv, updatedAt: nowIso };
      settings.firebaseVault = {
        ...currentVault,
        encryptionAlgorithm: newKeyId ? 'AES-256-GCM' : 'unencrypted',
        encryptionKeyId: newKeyId,
        encryptedFullCredential: newFullEnv,
        history: appendVaultHistory(currentVault.history, {
          version: currentVault.credentialVersion,
          action: 'key_rotated',
          status: currentVault.status,
          projectId: currentVault.projectId,
          maskedClientEmail: currentVault.maskedClientEmail,
          privateKeyId: currentVault.privateKeyId,
          encryptionKeyId: newKeyId,
          actorEmail: admin.email,
          note: `Re-encrypted stored credential with active AES-256-GCM key (${newKeyId || 'n/a'}).`,
        }),
      };
    } else {
      return errorResponse(400, 'Unsupported vault action.');
    }

    await ctx.db
      .update(connectedApps)
      .set({ settingsJson: settings, updatedAt: new Date() })
      .where(eq(connectedApps.id, app.id));

    await writeAuditLog(ctx.db, {
      actorId: admin.id,
      actorEmail: admin.email,
      action: `vault.credential_${action}`,
      module: 'firebase_vault',
      targetType: 'connected_app',
      targetId: app.id,
      details: { appId: app.id, action, resultingStatus: extractPublicFirebaseVault(settings).status },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({
      ok: true,
      action,
      vault: extractPublicFirebaseVault(settings),
      pushConfig: extractPublicPushConfig(settings),
    });
  });
}
