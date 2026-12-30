import { and, desc, eq, sql } from 'drizzle-orm';
import {
  appAiActions,
  appAnalysisRuns,
  appAnnouncements,
  appApiKeys,
  appCollections,
  appControlProposals,
  appDeployments,
  appFeatureInventory,
  appModules,
  appProducts,
  appRecords,
  appSourceDiffs,
  appSourceFiles,
  appSourceSnapshots,
  connectedApps,
  featureFlags,
} from '../../db/schema.ts';
import { runGeminiSourceReview, runGeminiWorkspaceAssistant, type AssistantActionProposal } from '../../lib/geminiAnalyzer.ts';
import {
  extractAndValidateZip,
  SOURCE_LIMITS,
  type SafeExtractedFile,
} from '../../lib/sourceArchive.ts';
import {
  computeSnapshotDiff,
  extractFileSymbols,
  runDeterministicSourceIndex,
  verifyFeatureCitations,
  type DetectedFeature,
  type DeterministicIndexResult,
} from '../../lib/sourceIndexer.ts';
import { computeSha256, generateUid, sanitizeText } from '../../lib/security.ts';
import { normalizePackageName } from '../../lib/packageSync.ts';
import { slugify } from '../../lib/validation.ts';
import { writeAuditLog } from '../audit.ts';
import { requireAppAccess, requirePermission } from '../auth.ts';
import { errorResponse, jsonResponse, readJsonBody } from '../http.ts';
import type { WorkerRouter } from '../router.ts';
import type { WorkerContext } from '../types.ts';

// Temporary chunk buffer for environments without Cloudflare R2 (local dev & tests).
const pendingChunkBuffers = new Map<string, Map<number, Uint8Array>>();

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/^data:[^;]+;base64,/, '').trim();
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function generateApiKeyRaw(): Promise<{ rawKey: string; keyPrefix: string; keyHash: string }> {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const rawKey = `aegis_live_${hex}`;
  const keyPrefix = rawKey.slice(0, 18);
  const keyHash = await computeSha256(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

function buildStorageKey(appUid: string | null, snapshotUid: string, relativePath: string): string {
  const ns = appUid || 'drafts';
  return `apps/${ns}/snapshots/${snapshotUid}/${relativePath}`;
}

async function persistExtractedSnapshot(params: {
  ctx: WorkerContext;
  snapshotId: number;
  snapshotUid: string;
  appId: number | null;
  appUid: string | null;
  originalFilename: string;
  zipBytes: Uint8Array;
  existingPackageHint?: string;
}): Promise<
  | {
      ok: true;
      index: DeterministicIndexResult;
      archiveSha256: string;
      detectedRoot: string;
      totalEntries: number;
      extractedFilesCount: number;
      ignoredCount: number;
      blockedCount: number;
      redactedSecretsTotal: number;
      storageBackend: string;
      diffSummary: Record<string, unknown> | null;
    }
  | { ok: false; status: number; error: string }
> {
  const { ctx, snapshotId, snapshotUid, appId, appUid, zipBytes } = params;

  const extraction = extractAndValidateZip(zipBytes, SOURCE_LIMITS);
  if (!extraction.ok) {
    await ctx.db
      .update(appSourceSnapshots)
      .set({
        status: 'failed',
        errorMessage: extraction.error || 'ZIP validation failed.',
        updatedAt: new Date(),
      })
      .where(eq(appSourceSnapshots.id, snapshotId));
    return { ok: false, status: 400, error: extraction.error || 'ZIP validation failed.' };
  }

  const archiveSha256 = await computeSha256(zipBytes);
  const hasR2 = Boolean(ctx.env.SOURCE_BUCKET);
  const storageBackend = hasR2 ? 'r2' : 'd1_text';

  if (hasR2 && ctx.env.SOURCE_BUCKET) {
    const rawKey = buildStorageKey(appUid, snapshotUid, '__archive.zip');
    await ctx.env.SOURCE_BUCKET.put(rawKey, zipBytes, {
      httpMetadata: { contentType: 'application/zip' },
    });
  }

  // Clear any prior indexed files for this snapshot id (safe re-process)
  await ctx.db.delete(appSourceFiles).where(eq(appSourceFiles.snapshotId, snapshotId));
  await ctx.db.delete(appFeatureInventory).where(eq(appFeatureInventory.snapshotId, snapshotId));
  await ctx.db.delete(appControlProposals).where(eq(appControlProposals.snapshotId, snapshotId));

  // Batch insert file rows with SHA-256 & extracted symbols
  const insertedFilesForDiff: Array<{
    relativePath: string;
    sha256: string;
    symbolsJson: Record<string, unknown>;
  }> = [];

  const fileRowsToInsert: Array<typeof appSourceFiles.$inferInsert> = [];
  for (const f of extraction.files) {
    const contentHash = f.contentText ? await computeSha256(f.contentText) : '';
    const symbols = extractFileSymbols(f);
    const storageKey = hasR2 ? buildStorageKey(appUid, snapshotUid, f.relativePath) : '';

    if (hasR2 && ctx.env.SOURCE_BUCKET && f.isText && f.contentText) {
      await ctx.env.SOURCE_BUCKET.put(storageKey, f.contentText, {
        httpMetadata: { contentType: 'text/plain; charset=utf-8' },
      });
    }

    insertedFilesForDiff.push({
      relativePath: f.relativePath,
      sha256: contentHash,
      symbolsJson: symbols,
    });

    fileRowsToInsert.push({
      snapshotId,
      appId,
      relativePath: f.relativePath,
      category: f.category,
      sizeBytes: f.sizeBytes,
      lineCount: f.lineCount,
      sha256: contentHash,
      isText: f.isText,
      isTruncated: f.isTruncated,
      storageKey,
      contentText: f.contentText,
      symbolsJson: symbols,
    });
  }

  for (let i = 0; i < fileRowsToInsert.length; i += 25) {
    await ctx.db.insert(appSourceFiles).values(fileRowsToInsert.slice(i, i + 25));
  }

  // Deterministic static index
  const index = runDeterministicSourceIndex(extraction.files);
  const availablePaths = new Set(extraction.files.map((f) => f.relativePath));
  const verifiedFeatures = verifyFeatureCitations(index.features, availablePaths);

  if (verifiedFeatures.length > 0) {
    await ctx.db.insert(appFeatureInventory).values(
      verifiedFeatures.map((ft) => ({
        snapshotId,
        appId,
        featureKey: ft.featureKey,
        category: ft.category,
        title: ft.title,
        description: ft.description,
        status: ft.status,
        confidence: ft.confidence,
        verifiedCitationCount: ft.evidence.length,
        evidenceJson: ft.evidence as unknown as Array<Record<string, unknown>>,
        existingApiMatch: ft.existingApiMatch,
        missingApiSpec: ft.missingApiSpec,
        controlType: ft.controlType,
      }))
    );
  }

  if (index.controlProposals.length > 0) {
    await ctx.db.insert(appControlProposals).values(
      index.controlProposals.map((cp) => ({
        proposalUid: generateUid('ctrl'),
        appId,
        snapshotId,
        featureKey: cp.featureKey,
        title: cp.title,
        category: cp.category,
        controlType: cp.controlType,
        honestyStatus: cp.honestyStatus,
        targetSystem: cp.targetSystem,
        description: cp.description,
        uiSchemaJson: cp.uiSchema as unknown as Record<string, unknown>,
        integrationBundleJson: cp.integrationBundle as unknown as Record<string, unknown>,
        status: 'proposed',
      }))
    );
  }

  // Update snapshot metadata
  const summaryPayload = {
    platform: index.platform,
    categoryCounts: index.categoryCounts,
    assetsSummary: index.assetsSummary,
    dependenciesCount: index.dependencies.length,
    permissionsCount: index.permissions.length,
    screensCount: index.screens.length,
    endpointsCount: index.discoveredEndpoints.length,
    admobIds: index.admobIds,
    firebaseProjectIds: index.firebaseProjectIds,
    ignoredSample: extraction.ignoredPaths.slice(0, 40),
    blockedSample: extraction.blockedPaths.slice(0, 40),
    redactedSecretsTotal: extraction.redactedSecretsTotal,
    integrationAudit: index.integrationAudit,
  };

  await ctx.db
    .update(appSourceSnapshots)
    .set({
      archiveSha256,
      compressedBytes: extraction.compressedBytes,
      uncompressedBytes: extraction.uncompressedBytes,
      detectedRoot: extraction.detectedRoot,
      detectedPlatform: index.platform,
      detectedPackageName: index.packageName || params.existingPackageHint || '',
      detectedVersionName: index.versionName,
      detectedVersionCode: index.versionCode,
      totalEntries: extraction.totalEntries,
      extractedFilesCount: extraction.files.length,
      ignoredEntriesCount: extraction.totalIgnored,
      blockedEntriesCount: extraction.totalBlocked,
      storageBackend,
      status: 'indexed',
      summaryJson: summaryPayload,
      errorMessage: '',
      updatedAt: new Date(),
    })
    .where(eq(appSourceSnapshots.id, snapshotId));

  // If replacing an existing app's source, compute diff against currently active snapshot
  let diffSummary: Record<string, unknown> | null = null;
  if (appId !== null) {
    const prevActiveRows = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(
        and(
          eq(appSourceSnapshots.appId, appId),
          eq(appSourceSnapshots.isActive, true)
        )
      )
      .orderBy(desc(appSourceSnapshots.createdAt))
      .limit(1);
    const prevActive = prevActiveRows[0];
    if (prevActive && prevActive.id !== snapshotId) {
      const [baseFiles, baseFeatures, existingProposals] = await Promise.all([
        ctx.db
          .select({
            relativePath: appSourceFiles.relativePath,
            sha256: appSourceFiles.sha256,
            symbolsJson: appSourceFiles.symbolsJson,
          })
          .from(appSourceFiles)
          .where(eq(appSourceFiles.snapshotId, prevActive.id)),
        ctx.db
          .select({
            featureKey: appFeatureInventory.featureKey,
            title: appFeatureInventory.title,
            category: appFeatureInventory.category,
            status: appFeatureInventory.status,
          })
          .from(appFeatureInventory)
          .where(eq(appFeatureInventory.snapshotId, prevActive.id)),
        ctx.db
          .select({
            id: appControlProposals.id,
            title: appControlProposals.title,
            featureKey: appControlProposals.featureKey,
            status: appControlProposals.status,
          })
          .from(appControlProposals)
          .where(
            and(
              eq(appControlProposals.appId, appId),
              eq(appControlProposals.status, 'approved')
            )
          ),
      ]);

      const diff = computeSnapshotDiff({
        baseFiles,
        targetFiles: insertedFilesForDiff,
        baseFeatures,
        targetFeatures: verifiedFeatures.map((f) => ({
          featureKey: f.featureKey,
          title: f.title,
          category: f.category,
          status: f.status,
        })),
        existingControls: existingProposals,
      });

      const [diffRow] = await ctx.db
        .insert(appSourceDiffs)
        .values({
          appId,
          baseSnapshotId: prevActive.id,
          targetSnapshotId: snapshotId,
          addedFilesCount: diff.addedFilesCount,
          modifiedFilesCount: diff.modifiedFilesCount,
          removedFilesCount: diff.removedFilesCount,
          addedFeaturesJson: diff.addedFeatures as unknown as Array<Record<string, unknown>>,
          modifiedFeaturesJson: diff.modifiedFeatures as unknown as Array<Record<string, unknown>>,
          removedFeaturesJson: diff.removedFeatures as unknown as Array<Record<string, unknown>>,
          apiChangesJson: diff.apiChanges as unknown as Array<Record<string, unknown>>,
          breakingWarningsJson: diff.breakingWarnings as unknown as Array<Record<string, unknown>>,
          controlsToUpdateJson: diff.controlsToUpdate as unknown as Array<Record<string, unknown>>,
          summaryJson: {
            baseSnapshotUid: prevActive.snapshotUid,
            baseVersionLabel: prevActive.versionLabel,
            addedFiles: diff.addedFiles,
            modifiedFiles: diff.modifiedFiles,
            removedFiles: diff.removedFiles,
          },
        })
        .returning();

      diffSummary = {
        diffId: diffRow.id,
        baseSnapshotId: prevActive.id,
        baseVersionLabel: prevActive.versionLabel,
        addedFilesCount: diff.addedFilesCount,
        modifiedFilesCount: diff.modifiedFilesCount,
        removedFilesCount: diff.removedFilesCount,
        addedFeatures: diff.addedFeatures,
        modifiedFeatures: diff.modifiedFeatures,
        removedFeatures: diff.removedFeatures,
        apiChanges: diff.apiChanges,
        breakingWarnings: diff.breakingWarnings,
        controlsToUpdate: diff.controlsToUpdate,
      };
    }
  }

  return {
    ok: true,
    index,
    archiveSha256,
    detectedRoot: extraction.detectedRoot,
    totalEntries: extraction.totalEntries,
    extractedFilesCount: extraction.files.length,
    ignoredCount: extraction.totalIgnored,
    blockedCount: extraction.totalBlocked,
    redactedSecretsTotal: extraction.redactedSecretsTotal,
    storageBackend,
    diffSummary,
  };
}

async function runAnalysisForSnapshot(params: {
  ctx: WorkerContext;
  snapshot: typeof appSourceSnapshots.$inferSelect;
  mode: 'deterministic' | 'hybrid' | 'ai';
}): Promise<Response> {
  const { ctx, snapshot, mode } = params;
  const runUid = generateUid('run');
  const now = new Date();

  const [runRow] = await ctx.db
    .insert(appAnalysisRuns)
    .values({
      runUid,
      snapshotId: snapshot.id,
      appId: snapshot.appId,
      mode,
      model: mode === 'deterministic' ? 'deterministic' : 'gemini-4-hydrogen',
      status: 'running',
      progressPercent: 15,
      stage: 'Reading indexed source snapshot',
      startedAt: now,
      createdBy: ctx.adminUser!.id,
    })
    .returning();

  const sourceFiles = await ctx.db
    .select()
    .from(appSourceFiles)
    .where(eq(appSourceFiles.snapshotId, snapshot.id));

  const filesForIndex: SafeExtractedFile[] = sourceFiles.map((f) => ({
    relativePath: f.relativePath,
    category: f.category as SafeExtractedFile['category'],
    sizeBytes: f.sizeBytes,
    lineCount: f.lineCount,
    isText: f.isText,
    isTruncated: f.isTruncated,
    contentText: f.contentText,
    redactedSecretsCount: 0,
  }));

  const index = runDeterministicSourceIndex(filesForIndex);
  const availablePaths = new Set(sourceFiles.map((f) => f.relativePath));

  let aiStatus: 'completed' | 'skipped_deterministic' | 'skipped_no_api_key' | 'error' =
    'skipped_deterministic';
  let aiSummary: Record<string, unknown> = {};
  let aiError = '';
  let tokensEstimated = Math.ceil(index.compactDigest.length / 4);
  let usedModel = 'deterministic';

  if (mode === 'ai' || mode === 'hybrid') {
    const apiKey = ctx.env.GEMINI_API_KEY;
    if (!apiKey) {
      if (mode === 'ai') {
        await ctx.db
          .update(appAnalysisRuns)
          .set({
            status: 'failed',
            progressPercent: 100,
            stage: 'GEMINI_API_KEY missing',
            errorMessage: 'GEMINI_API_KEY is not configured in server secrets.',
            completedAt: new Date(),
          })
          .where(eq(appAnalysisRuns.id, runRow.id));
        return errorResponse(
          503,
          'GEMINI_API_KEY is not configured in server secrets. Run deterministic analysis or add the server key to enable Gemini review.'
        );
      }
      aiStatus = 'skipped_no_api_key';
    } else {
      await ctx.db
        .update(appAnalysisRuns)
        .set({ progressPercent: 55, stage: 'Running Gemini source architecture analysis' })
        .where(eq(appAnalysisRuns.id, runRow.id));

      const priorityCats = new Set(['android_manifest', 'gradle', 'backend_api', 'compose_ui', 'database_schema']);
      const keySlices = sourceFiles
        .filter((f) => f.isText && f.contentText && priorityCats.has(f.category))
        .slice(0, 12)
        .map((f) => ({ path: f.relativePath, snippet: f.contentText.slice(0, 3500) }));

      const geminiRes = await runGeminiSourceReview({
        apiKey,
        model: 'gemini-4-hydrogen',
        index,
        keyFileSnippets: keySlices,
      });

      if (!geminiRes.ok) {
        if (mode === 'ai') {
          await ctx.db
            .update(appAnalysisRuns)
            .set({
              status: 'failed',
              progressPercent: 100,
              stage: 'Gemini request failed',
              errorMessage: geminiRes.error,
              completedAt: new Date(),
            })
            .where(eq(appAnalysisRuns.id, runRow.id));
          return errorResponse(geminiRes.status, geminiRes.error);
        }
        aiStatus = 'error';
        aiError = geminiRes.error;
      } else {
        aiStatus = 'completed';
        usedModel = geminiRes.model;
        tokensEstimated = geminiRes.tokensEstimated;
        aiSummary = geminiRes.data as unknown as Record<string, unknown>;

        // Merge any AI-discovered features ONLY if their cited file exists in the snapshot!
        const existingKeys = new Set(index.features.map((f) => f.featureKey));
        const extraVerified: DetectedFeature[] = [];
        for (const af of geminiRes.data.additionalFeatures || []) {
          const cleanKey = sanitizeText(af.featureKey, 64).toLowerCase().replace(/[^a-z0-9_]/g, '_');
          if (!cleanKey || existingKeys.has(cleanKey)) continue;
          if (!af.filePath || !availablePaths.has(af.filePath)) continue;
          existingKeys.add(cleanKey);
          extraVerified.push({
            featureKey: cleanKey,
            category: af.category || 'screen_ui',
            title: sanitizeText(af.title, 120) || cleanKey,
            description: sanitizeText(af.description, 400),
            status: (['enabled', 'disabled', 'hardcoded', 'configurable'].includes(af.status)
              ? af.status
              : 'hardcoded') as DetectedFeature['status'],
            confidence: Math.min(95, Math.max(40, Math.round(Number(af.confidence) || 75))),
            evidence: [
              {
                path: af.filePath,
                line: Math.max(1, Math.floor(Number(af.line) || 1)),
                symbol: sanitizeText(af.symbol, 80) || af.title,
                snippet: '',
              },
            ],
            existingApiMatch: sanitizeText(af.existingApiMatch, 160),
            missingApiSpec: sanitizeText(af.missingApiSpec, 240),
            controlType: 'module',
          });
        }

        if (extraVerified.length > 0) {
          await ctx.db.insert(appFeatureInventory).values(
            extraVerified.map((ft) => ({
              snapshotId: snapshot.id,
              appId: snapshot.appId,
              featureKey: ft.featureKey,
              category: ft.category,
              title: ft.title,
              description: ft.description,
              status: ft.status,
              confidence: ft.confidence,
              verifiedCitationCount: ft.evidence.length,
              evidenceJson: ft.evidence as unknown as Array<Record<string, unknown>>,
              existingApiMatch: ft.existingApiMatch,
              missingApiSpec: ft.missingApiSpec,
              controlType: ft.controlType,
            }))
          );
        }
      }
    }
  }

  const allFeatures = await ctx.db
    .select()
    .from(appFeatureInventory)
    .where(eq(appFeatureInventory.snapshotId, snapshot.id));

  const reportPayload = {
    aiStatus,
    aiError,
    aiModel: usedModel,
    aiReview: aiSummary,
    platform: index.platform,
    packageName: index.packageName,
    versionName: index.versionName,
    versionCode: index.versionCode,
    screens: index.screens,
    dependencies: index.dependencies,
    permissions: index.permissions,
    admobIds: index.admobIds,
    firebaseProjectIds: index.firebaseProjectIds,
    discoveredEndpoints: index.discoveredEndpoints,
    discoveredUrls: index.discoveredUrls,
    assetsSummary: index.assetsSummary,
    categoryCounts: index.categoryCounts,
    featuresCount: allFeatures.length,
    verifiedCitationsTotal: allFeatures.reduce((s, f) => s + f.verifiedCitationCount, 0),
  };

  await ctx.db
    .update(appAnalysisRuns)
    .set({
      model: usedModel,
      status: 'completed',
      progressPercent: 100,
      stage: aiStatus === 'completed' ? 'AI + deterministic analysis complete' : 'Deterministic analysis complete',
      tokensEstimated,
      reportJson: reportPayload,
      integrationAuditJson: index.integrationAudit as unknown as Record<string, unknown>,
      errorMessage: aiError,
      completedAt: new Date(),
    })
    .where(eq(appAnalysisRuns.id, runRow.id));

  await ctx.db
    .update(appSourceSnapshots)
    .set({ status: snapshot.isActive ? 'active' : 'analyzed', updatedAt: new Date() })
    .where(eq(appSourceSnapshots.id, snapshot.id));

  await writeAuditLog(ctx.db, {
    actorId: ctx.adminUser!.id,
    actorEmail: ctx.adminUser!.email,
    action: 'source.analysis_completed',
    module: 'apps',
    targetType: 'app_source_snapshot',
    targetId: snapshot.id,
    details: {
      appId: snapshot.appId,
      mode,
      aiStatus,
      model: usedModel,
      featuresCount: allFeatures.length,
      tokensEstimated,
    },
    ipAddress: ctx.clientIp,
    userAgent: ctx.userAgent,
  });

  const proposals = await ctx.db
    .select()
    .from(appControlProposals)
    .where(eq(appControlProposals.snapshotId, snapshot.id));

  return jsonResponse({
    ok: true,
    run: {
      id: runRow.id,
      runUid,
      mode,
      model: usedModel,
      status: 'completed',
      progressPercent: 100,
      aiStatus,
      aiError,
      tokensEstimated,
      report: reportPayload,
      integrationAudit: index.integrationAudit,
    },
    features: allFeatures,
    proposals,
  });
}

async function assembleChunks(ctx: WorkerContext, snapshotUid: string, appUid: string | null, totalChunks: number): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let totalLen = 0;
  if (ctx.env.SOURCE_BUCKET) {
    for (let i = 0; i < totalChunks; i++) {
      const key = buildStorageKey(appUid, snapshotUid, `__chunks/${i}.part`);
      const obj = await ctx.env.SOURCE_BUCKET.get(key);
      if (!obj) return null;
      const chunk = new Uint8Array(await obj.arrayBuffer());
      parts.push(chunk);
      totalLen += chunk.byteLength;
    }
    // Cleanup temporary chunk objects
    const keys = Array.from({ length: totalChunks }, (_, i) => buildStorageKey(appUid, snapshotUid, `__chunks/${i}.part`));
    await ctx.env.SOURCE_BUCKET.delete(keys).catch(() => {});
  } else {
    const map = pendingChunkBuffers.get(snapshotUid);
    if (!map) return null;
    for (let i = 0; i < totalChunks; i++) {
      const chunk = map.get(i);
      if (!chunk) return null;
      parts.push(chunk);
      totalLen += chunk.byteLength;
    }
    pendingChunkBuffers.delete(snapshotUid);
  }

  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const p of parts) {
    combined.set(p, offset);
    offset += p.byteLength;
  }
  return combined;
}

export function registerSourceAnalyzerRoutes(router: WorkerRouter): void {
  // =========================================================================
  // 1. NEW APP ONBOARDING: STAGED SOURCE ZIP DRAFT ROUTES
  // =========================================================================
  router.post('/api/source-drafts/upload', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'source.upload');
    if (permFail) return permFail;

    const body = await readJsonBody<{
      draftName?: string;
      draftPackageName?: string;
      draftDescription?: string;
      filename?: string;
      zipBase64?: string;
    }>(ctx.request);

    const filename = sanitizeText(body.filename || 'source.zip', 140);
    if (!filename.toLowerCase().endsWith('.zip')) {
      return errorResponse(400, 'Only .zip source archives are supported.');
    }
    if (!body.zipBase64 || typeof body.zipBase64 !== 'string') {
      return errorResponse(400, 'ZIP payload (zipBase64) is required.');
    }

    let zipBytes: Uint8Array;
    try {
      zipBytes = decodeBase64ToBytes(body.zipBase64);
    } catch {
      return errorResponse(400, 'Invalid base64 ZIP payload.');
    }

    const snapshotUid = generateUid('snap');
    const [snapshot] = await ctx.db
      .insert(appSourceSnapshots)
      .values({
        snapshotUid,
        appId: null,
        draftName: sanitizeText(body.draftName, 120),
        draftPackageName: normalizePackageName(body.draftPackageName || ''),
        draftDescription: sanitizeText(body.draftDescription, 600),
        versionLabel: 'src-1',
        originalFilename: filename,
        compressedBytes: zipBytes.byteLength,
        status: 'uploading',
        uploadTotalChunks: 1,
        uploadChunksReceived: 1,
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    const result = await persistExtractedSnapshot({
      ctx,
      snapshotId: snapshot.id,
      snapshotUid,
      appId: null,
      appUid: null,
      originalFilename: filename,
      zipBytes,
      existingPackageHint: normalizePackageName(body.draftPackageName || ''),
    });

    if (!result.ok) {
      return errorResponse(result.status, result.error);
    }

    const [updated] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(eq(appSourceSnapshots.id, snapshot.id))
      .limit(1);
    const [features, proposals] = await Promise.all([
      ctx.db.select().from(appFeatureInventory).where(eq(appFeatureInventory.snapshotId, snapshot.id)),
      ctx.db.select().from(appControlProposals).where(eq(appControlProposals.snapshotId, snapshot.id)),
    ]);

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'source.draft_uploaded',
      module: 'apps',
      targetType: 'app_source_snapshot',
      targetId: snapshot.id,
      details: {
        filename,
        extractedFiles: result.extractedFilesCount,
        ignoredCount: result.ignoredCount,
        blockedCount: result.blockedCount,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse(
      {
        ok: true,
        snapshot: updated,
        extraction: {
          detectedRoot: result.detectedRoot,
          totalEntries: result.totalEntries,
          extractedFilesCount: result.extractedFilesCount,
          ignoredCount: result.ignoredCount,
          blockedCount: result.blockedCount,
          redactedSecretsTotal: result.redactedSecretsTotal,
          storageBackend: result.storageBackend,
          archiveSha256: result.archiveSha256,
        },
        features,
        proposals,
      },
      201
    );
  });

  router.post('/api/source-drafts/uploads/init', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'source.upload');
    if (permFail) return permFail;

    const body = await readJsonBody<{
      draftName?: string;
      draftPackageName?: string;
      draftDescription?: string;
      filename?: string;
      totalBytes?: number;
      totalChunks?: number;
    }>(ctx.request);

    const filename = sanitizeText(body.filename || 'source.zip', 140);
    if (!filename.toLowerCase().endsWith('.zip')) {
      return errorResponse(400, 'Only .zip source archives are supported.');
    }
    const totalBytes = Math.max(0, Math.floor(Number(body.totalBytes) || 0));
    if (totalBytes > SOURCE_LIMITS.maxCompressedBytes) {
      return errorResponse(400, 'ZIP exceeds the 100 MB compressed archive limit.');
    }
    const totalChunks = Math.max(1, Math.min(200, Math.floor(Number(body.totalChunks) || 1)));
    const snapshotUid = generateUid('snap');

    const [snapshot] = await ctx.db
      .insert(appSourceSnapshots)
      .values({
        snapshotUid,
        appId: null,
        draftName: sanitizeText(body.draftName, 120),
        draftPackageName: normalizePackageName(body.draftPackageName || ''),
        draftDescription: sanitizeText(body.draftDescription, 600),
        versionLabel: 'src-1',
        originalFilename: filename,
        compressedBytes: totalBytes,
        status: 'uploading',
        uploadTotalChunks: totalChunks,
        uploadChunksReceived: 0,
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    if (!ctx.env.SOURCE_BUCKET) {
      pendingChunkBuffers.set(snapshotUid, new Map());
    }

    return jsonResponse({ ok: true, snapshot }, 201);
  });

  router.put('/api/source-drafts/uploads/:snapshotId/chunks/:index', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'source.upload');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const chunkIndex = Number(ctx.params.index);
    if (!Number.isFinite(snapshotId) || !Number.isInteger(chunkIndex) || chunkIndex < 0) {
      return errorResponse(400, 'Invalid snapshotId or chunk index.');
    }

    const [snapshot] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(and(eq(appSourceSnapshots.id, snapshotId), sql`${appSourceSnapshots.appId} IS NULL`))
      .limit(1);
    if (!snapshot) return errorResponse(404, 'Draft upload session not found.');
    if (chunkIndex >= snapshot.uploadTotalChunks) {
      return errorResponse(400, 'Chunk index out of bounds.');
    }

    const chunkBytes = new Uint8Array(await ctx.request.arrayBuffer());
    if (chunkBytes.byteLength === 0 || chunkBytes.byteLength > 8 * 1024 * 1024) {
      return errorResponse(400, 'Invalid chunk size (must be > 0 and <= 8 MB).');
    }

    if (ctx.env.SOURCE_BUCKET) {
      const key = buildStorageKey(null, snapshot.snapshotUid, `__chunks/${chunkIndex}.part`);
      await ctx.env.SOURCE_BUCKET.put(key, chunkBytes);
    } else {
      let map = pendingChunkBuffers.get(snapshot.snapshotUid);
      if (!map) {
        map = new Map();
        pendingChunkBuffers.set(snapshot.snapshotUid, map);
      }
      map.set(chunkIndex, chunkBytes);
    }

    const nextCount = Math.min(snapshot.uploadTotalChunks, Math.max(snapshot.uploadChunksReceived, chunkIndex + 1));
    await ctx.db
      .update(appSourceSnapshots)
      .set({ uploadChunksReceived: nextCount, updatedAt: new Date() })
      .where(eq(appSourceSnapshots.id, snapshotId));

    return jsonResponse({ ok: true, chunkIndex, received: nextCount, totalChunks: snapshot.uploadTotalChunks });
  });

  router.post('/api/source-drafts/uploads/:snapshotId/complete', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'source.upload');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const [snapshot] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(and(eq(appSourceSnapshots.id, snapshotId), sql`${appSourceSnapshots.appId} IS NULL`))
      .limit(1);
    if (!snapshot) return errorResponse(404, 'Draft upload session not found.');

    const combined = await assembleChunks(ctx, snapshot.snapshotUid, null, snapshot.uploadTotalChunks);
    if (!combined) {
      return errorResponse(400, 'One or more uploaded ZIP chunks are missing. Please retry upload.');
    }

    const result = await persistExtractedSnapshot({
      ctx,
      snapshotId: snapshot.id,
      snapshotUid: snapshot.snapshotUid,
      appId: null,
      appUid: null,
      originalFilename: snapshot.originalFilename,
      zipBytes: combined,
      existingPackageHint: snapshot.draftPackageName,
    });
    if (!result.ok) return errorResponse(result.status, result.error);

    const [updated] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(eq(appSourceSnapshots.id, snapshot.id))
      .limit(1);
    const [features, proposals] = await Promise.all([
      ctx.db.select().from(appFeatureInventory).where(eq(appFeatureInventory.snapshotId, snapshot.id)),
      ctx.db.select().from(appControlProposals).where(eq(appControlProposals.snapshotId, snapshot.id)),
    ]);

    return jsonResponse({ ok: true, snapshot: updated, extraction: result, features, proposals });
  });

  router.get('/api/source-drafts/:snapshotId', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const [snapshot] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(eq(appSourceSnapshots.id, snapshotId))
      .limit(1);
    if (!snapshot) return errorResponse(404, 'Source snapshot not found.');

    const [features, proposals, runs, files] = await Promise.all([
      ctx.db.select().from(appFeatureInventory).where(eq(appFeatureInventory.snapshotId, snapshotId)),
      ctx.db.select().from(appControlProposals).where(eq(appControlProposals.snapshotId, snapshotId)),
      ctx.db
        .select()
        .from(appAnalysisRuns)
        .where(eq(appAnalysisRuns.snapshotId, snapshotId))
        .orderBy(desc(appAnalysisRuns.createdAt))
        .limit(5),
      ctx.db
        .select({
          id: appSourceFiles.id,
          relativePath: appSourceFiles.relativePath,
          category: appSourceFiles.category,
          sizeBytes: appSourceFiles.sizeBytes,
          lineCount: appSourceFiles.lineCount,
          isText: appSourceFiles.isText,
        })
        .from(appSourceFiles)
        .where(eq(appSourceFiles.snapshotId, snapshotId))
        .limit(500),
    ]);

    return jsonResponse({ snapshot, features, proposals, runs, files });
  });

  router.post('/api/source-drafts/:snapshotId/analyze', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'source.analyze');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const [snapshot] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(eq(appSourceSnapshots.id, snapshotId))
      .limit(1);
    if (!snapshot) return errorResponse(404, 'Source draft snapshot not found.');

    const body = await readJsonBody<{ mode?: string }>(ctx.request);
    const mode = body.mode === 'ai' ? 'ai' : body.mode === 'deterministic' ? 'deterministic' : 'hybrid';
    return runAnalysisForSnapshot({ ctx, snapshot, mode });
  });

  router.post('/api/source-drafts/:snapshotId/commit', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const [snapshot] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(and(eq(appSourceSnapshots.id, snapshotId), sql`${appSourceSnapshots.appId} IS NULL`))
      .limit(1);
    if (!snapshot) return errorResponse(404, 'Draft snapshot not found or already committed.');

    const body = await readJsonBody<{
      appName?: string;
      packageName?: string;
      description?: string;
      platform?: string;
      versionName?: string;
      versionCode?: number;
      approvedFeatureKeys?: string[];
    }>(ctx.request);

    const appName = sanitizeText(body.appName || snapshot.draftName || 'New App', 120);
    const rawPkg = body.packageName || snapshot.draftPackageName || snapshot.detectedPackageName;
    const pkg = normalizePackageName(rawPkg || '');
    const platform = sanitizeText(body.platform || snapshot.detectedPlatform || 'android', 32).toLowerCase();

    if (!appName) return errorResponse(400, 'App name is required.');
    if (platform === 'android' && !pkg) {
      return errorResponse(400, 'Package Name (e.g., com.company.myapp) is required for Android apps.');
    }

    if (pkg) {
      const existingPkg = await ctx.db
        .select({ id: connectedApps.id, name: connectedApps.name })
        .from(connectedApps)
        .where(sql`lower(${connectedApps.packageName}) = ${pkg}`)
        .limit(1);
      if (existingPkg[0]) {
        return errorResponse(
          409,
          `Package "${pkg}" is already connected to "${existingPkg[0].name}". Use Upload / Replace Source Code ZIP inside that app's workspace instead.`
        );
      }
    }

    const appUid = generateUid('app');
    const slugBase = slugify(appName) || 'app';
    const existingSlug = await ctx.db
      .select({ id: connectedApps.id })
      .from(connectedApps)
      .where(eq(connectedApps.slug, slugBase))
      .limit(1);
    const slug = existingSlug[0] ? `${slugBase}-${Date.now().toString(36).slice(-4)}` : slugBase;
    const backendNamespace = `ns_${slug.replace(/[^a-z0-9]/g, '_')}_${appUid.slice(-6)}`;

    const approvedSet = new Set(Array.isArray(body.approvedFeatureKeys) ? body.approvedFeatureKeys : []);
    const proposals = await ctx.db
      .select()
      .from(appControlProposals)
      .where(eq(appControlProposals.snapshotId, snapshotId));

    const [createdApp] = await ctx.db
      .insert(connectedApps)
      .values({
        appUid,
        slug,
        name: appName,
        description: sanitizeText(body.description || snapshot.draftDescription, 600),
        platform,
        packageName: pkg,
        packageOrDomain: pkg || appName,
        backendNamespace,
        integrationMode: 'aegis_managed',
        currentVersion: sanitizeText(body.versionName || snapshot.detectedVersionName || '1.0.0', 32),
        status: 'connected',
        syncStatus: 'source_indexed',
        settingsJson: {
          version_code: Math.max(1, Math.floor(Number(body.versionCode ?? snapshot.detectedVersionCode) || 1)),
        },
        enabledModules: proposals
          .filter((p) => approvedSet.size === 0 || approvedSet.has(p.featureKey))
          .map((p) => p.featureKey),
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    // Issue initial SDK API key
    const { rawKey, keyPrefix, keyHash } = await generateApiKeyRaw();
    await ctx.db.insert(appApiKeys).values({
      appId: createdApp.id,
      name: 'Initial Source Workspace Key',
      keyPrefix,
      keyHash,
      scopes: ['config:read', 'users:write', 'events:write', 'data:read', 'data:write'],
      isActive: true,
      createdBy: ctx.adminUser!.id,
    });

    // Attach snapshot + extracted records to new app
    await ctx.db
      .update(appSourceSnapshots)
      .set({ appId: createdApp.id, isActive: true, status: 'active', updatedAt: new Date() })
      .where(eq(appSourceSnapshots.id, snapshotId));
    await ctx.db.update(appSourceFiles).set({ appId: createdApp.id }).where(eq(appSourceFiles.snapshotId, snapshotId));
    await ctx.db.update(appAnalysisRuns).set({ appId: createdApp.id }).where(eq(appAnalysisRuns.snapshotId, snapshotId));
    await ctx.db.update(appFeatureInventory).set({ appId: createdApp.id }).where(eq(appFeatureInventory.snapshotId, snapshotId));
    await ctx.db.update(appControlProposals).set({ appId: createdApp.id }).where(eq(appControlProposals.snapshotId, snapshotId));

    // Materialize approved controls into isolated app_modules / app_collections
    const approvedControls: string[] = [];
    for (const p of proposals) {
      if (approvedSet.size > 0 && !approvedSet.has(p.featureKey)) continue;
      let collectionId: number | null = null;
      const uiSchema = (p.uiSchemaJson || {}) as {
        collectionSlug?: string;
        collectionName?: string;
        fields?: Array<{ key: string; label: string; type: string }>;
      };
      if (p.targetSystem === 'collection' && uiSchema.collectionSlug) {
        const [col] = await ctx.db
          .insert(appCollections)
          .values({
            appId: createdApp.id,
            slug: uiSchema.collectionSlug,
            name: uiSchema.collectionName || p.title,
            description: p.description,
            fieldsJson: (uiSchema.fields || []).map((f) => ({
              name: f.key,
              label: f.label,
              type: f.type === 'date' ? 'text' : f.type,
              required: false,
            })),
            createdBy: ctx.adminUser!.id,
          })
          .returning();
        collectionId = col.id;
      }

      const [mod] = await ctx.db
        .insert(appModules)
        .values({
          appId: createdApp.id,
          moduleKey: p.featureKey,
          name: p.title,
          category: p.category,
          status: p.honestyStatus === 'connected_verified' ? 'active' : 'draft',
          configJson: { honestyStatus: p.honestyStatus, targetSystem: p.targetSystem },
          migrationSql: String((p.integrationBundleJson as Record<string, unknown>)?.sqlMigration || ''),
          generatedCode: String((p.integrationBundleJson as Record<string, unknown>)?.androidKotlinSnippet || ''),
          uiSchema: p.uiSchemaJson || {},
          createdBy: ctx.adminUser!.id,
        })
        .returning();

      await ctx.db
        .update(appControlProposals)
        .set({
          status: 'approved',
          approvedModuleId: mod.id,
          approvedCollectionId: collectionId,
          approvedBy: ctx.adminUser!.id,
          approvedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(appControlProposals.id, p.id));
      approvedControls.push(p.title);
    }

    await ctx.db.insert(appDeployments).values({
      deploymentUid: generateUid('dep'),
      appId: createdApp.id,
      snapshotId,
      actionType: 'snapshot_promoted',
      summary: `Created isolated workspace from ZIP snapshot ${snapshot.originalFilename} with ${approvedControls.length} approved control(s).`,
      afterStateJson: { approvedControls, packageName: pkg },
      status: 'applied',
      createdBy: ctx.adminUser!.id,
    });

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'source.app_created_from_zip',
      module: 'apps',
      targetType: 'connected_app',
      targetId: createdApp.id,
      details: { appUid, packageName: pkg, snapshotId, approvedControlsCount: approvedControls.length },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse(
      {
        ok: true,
        app: createdApp,
        initialApiKey: rawKey,
        approvedControlsCount: approvedControls.length,
      },
      201
    );
  });

  // =========================================================================
  // 2. EXISTING APP: UPLOAD / REPLACE SOURCE ZIP, SNAPSHOTS, DIFF & ROLLBACK
  // =========================================================================
  router.get('/api/apps/:id/source/snapshots', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const [appRows, snapshots, diffs, deployments, proposals, runs] = await Promise.all([
      ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1),
      ctx.db
        .select()
        .from(appSourceSnapshots)
        .where(eq(appSourceSnapshots.appId, appId))
        .orderBy(desc(appSourceSnapshots.createdAt))
        .limit(30),
      ctx.db
        .select()
        .from(appSourceDiffs)
        .where(eq(appSourceDiffs.appId, appId))
        .orderBy(desc(appSourceDiffs.createdAt))
        .limit(15),
      ctx.db
        .select()
        .from(appDeployments)
        .where(eq(appDeployments.appId, appId))
        .orderBy(desc(appDeployments.createdAt))
        .limit(30),
      ctx.db
        .select()
        .from(appControlProposals)
        .where(eq(appControlProposals.appId, appId))
        .orderBy(desc(appControlProposals.createdAt))
        .limit(100),
      ctx.db
        .select()
        .from(appAnalysisRuns)
        .where(eq(appAnalysisRuns.appId, appId))
        .orderBy(desc(appAnalysisRuns.createdAt))
        .limit(15),
    ]);

    if (!appRows[0]) return errorResponse(404, 'Connected app not found.');
    const activeSnapshot = snapshots.find((s) => s.isActive) ?? snapshots[0] ?? null;
    const features = activeSnapshot
      ? await ctx.db
          .select()
          .from(appFeatureInventory)
          .where(eq(appFeatureInventory.snapshotId, activeSnapshot.id))
      : [];

    return jsonResponse({
      ok: true,
      appId,
      r2Configured: Boolean(ctx.env.SOURCE_BUCKET),
      geminiConfigured: Boolean(ctx.env.GEMINI_API_KEY),
      activeSnapshot,
      snapshots,
      features,
      proposals,
      diffs,
      deployments,
      runs,
    });
  });

  router.post('/api/apps/:id/source/upload', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'source.upload');
    if (permFail) return permFail;

    const [app] = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    if (!app) return errorResponse(404, 'Connected app not found.');

    const body = await readJsonBody<{ filename?: string; versionLabel?: string; zipBase64?: string }>(ctx.request);
    const filename = sanitizeText(body.filename || 'source.zip', 140);
    if (!filename.toLowerCase().endsWith('.zip')) {
      return errorResponse(400, 'Only .zip source archives are supported.');
    }
    if (!body.zipBase64 || typeof body.zipBase64 !== 'string') {
      return errorResponse(400, 'ZIP payload (zipBase64) is required.');
    }

    let zipBytes: Uint8Array;
    try {
      zipBytes = decodeBase64ToBytes(body.zipBase64);
    } catch {
      return errorResponse(400, 'Invalid base64 ZIP payload.');
    }

    const existingCountRes = await ctx.db
      .select({ count: sql<number>`count(*)` })
      .from(appSourceSnapshots)
      .where(eq(appSourceSnapshots.appId, appId));
    const nextIdx = Number(existingCountRes[0]?.count || 0) + 1;
    const versionLabel = sanitizeText(body.versionLabel || `src-${nextIdx}`, 40);
    const snapshotUid = generateUid('snap');

    const [snapshot] = await ctx.db
      .insert(appSourceSnapshots)
      .values({
        snapshotUid,
        appId,
        versionLabel,
        originalFilename: filename,
        compressedBytes: zipBytes.byteLength,
        status: 'uploading',
        uploadTotalChunks: 1,
        uploadChunksReceived: 1,
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    const result = await persistExtractedSnapshot({
      ctx,
      snapshotId: snapshot.id,
      snapshotUid,
      appId,
      appUid: app.appUid,
      originalFilename: filename,
      zipBytes,
      existingPackageHint: app.packageName || app.packageOrDomain,
    });
    if (!result.ok) return errorResponse(result.status, result.error);

    const [updated] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(eq(appSourceSnapshots.id, snapshot.id))
      .limit(1);
    const [features, proposals] = await Promise.all([
      ctx.db.select().from(appFeatureInventory).where(eq(appFeatureInventory.snapshotId, snapshot.id)),
      ctx.db.select().from(appControlProposals).where(eq(appControlProposals.snapshotId, snapshot.id)),
    ]);

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'source.app_zip_uploaded',
      module: 'apps',
      targetType: 'app_source_snapshot',
      targetId: snapshot.id,
      details: { appId, versionLabel, filename, hasDiff: Boolean(result.diffSummary) },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse(
      {
        ok: true,
        snapshot: updated,
        extraction: result,
        features,
        proposals,
        diff: result.diffSummary,
      },
      201
    );
  });

  router.post('/api/apps/:id/source/uploads/init', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'source.upload');
    if (permFail) return permFail;

    const [app] = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    if (!app) return errorResponse(404, 'Connected app not found.');

    const body = await readJsonBody<{ filename?: string; versionLabel?: string; totalBytes?: number; totalChunks?: number }>(ctx.request);
    const filename = sanitizeText(body.filename || 'source.zip', 140);
    if (!filename.toLowerCase().endsWith('.zip')) {
      return errorResponse(400, 'Only .zip source archives are supported.');
    }
    const totalBytes = Math.max(0, Math.floor(Number(body.totalBytes) || 0));
    if (totalBytes > SOURCE_LIMITS.maxCompressedBytes) {
      return errorResponse(400, 'ZIP exceeds the 100 MB compressed archive limit.');
    }
    const totalChunks = Math.max(1, Math.min(200, Math.floor(Number(body.totalChunks) || 1)));

    const existingCountRes = await ctx.db
      .select({ count: sql<number>`count(*)` })
      .from(appSourceSnapshots)
      .where(eq(appSourceSnapshots.appId, appId));
    const nextIdx = Number(existingCountRes[0]?.count || 0) + 1;
    const snapshotUid = generateUid('snap');

    const [snapshot] = await ctx.db
      .insert(appSourceSnapshots)
      .values({
        snapshotUid,
        appId,
        versionLabel: sanitizeText(body.versionLabel || `src-${nextIdx}`, 40),
        originalFilename: filename,
        compressedBytes: totalBytes,
        status: 'uploading',
        uploadTotalChunks: totalChunks,
        uploadChunksReceived: 0,
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    if (!ctx.env.SOURCE_BUCKET) {
      pendingChunkBuffers.set(snapshotUid, new Map());
    }
    return jsonResponse({ ok: true, snapshot }, 201);
  });

  router.put('/api/apps/:id/source/uploads/:snapshotId/chunks/:index', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'source.upload');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const chunkIndex = Number(ctx.params.index);
    const [app] = await ctx.db.select({ id: connectedApps.id, appUid: connectedApps.appUid }).from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    const [snapshot] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(and(eq(appSourceSnapshots.id, snapshotId), eq(appSourceSnapshots.appId, appId)))
      .limit(1);
    if (!app || !snapshot) return errorResponse(404, 'Upload session not found for this app.');
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= snapshot.uploadTotalChunks) {
      return errorResponse(400, 'Chunk index out of bounds.');
    }

    const chunkBytes = new Uint8Array(await ctx.request.arrayBuffer());
    if (chunkBytes.byteLength === 0 || chunkBytes.byteLength > 8 * 1024 * 1024) {
      return errorResponse(400, 'Invalid chunk size.');
    }

    if (ctx.env.SOURCE_BUCKET) {
      await ctx.env.SOURCE_BUCKET.put(buildStorageKey(app.appUid, snapshot.snapshotUid, `__chunks/${chunkIndex}.part`), chunkBytes);
    } else {
      let map = pendingChunkBuffers.get(snapshot.snapshotUid);
      if (!map) {
        map = new Map();
        pendingChunkBuffers.set(snapshot.snapshotUid, map);
      }
      map.set(chunkIndex, chunkBytes);
    }

    const nextCount = Math.min(snapshot.uploadTotalChunks, Math.max(snapshot.uploadChunksReceived, chunkIndex + 1));
    await ctx.db
      .update(appSourceSnapshots)
      .set({ uploadChunksReceived: nextCount, updatedAt: new Date() })
      .where(eq(appSourceSnapshots.id, snapshotId));

    return jsonResponse({ ok: true, chunkIndex, received: nextCount, totalChunks: snapshot.uploadTotalChunks });
  });

  router.post('/api/apps/:id/source/uploads/:snapshotId/complete', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'source.upload');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const [app] = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    const [snapshot] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(and(eq(appSourceSnapshots.id, snapshotId), eq(appSourceSnapshots.appId, appId)))
      .limit(1);
    if (!app || !snapshot) return errorResponse(404, 'Upload session not found for this app.');

    const combined = await assembleChunks(ctx, snapshot.snapshotUid, app.appUid, snapshot.uploadTotalChunks);
    if (!combined) return errorResponse(400, 'Missing ZIP chunks. Please retry upload.');

    const result = await persistExtractedSnapshot({
      ctx,
      snapshotId: snapshot.id,
      snapshotUid: snapshot.snapshotUid,
      appId,
      appUid: app.appUid,
      originalFilename: snapshot.originalFilename,
      zipBytes: combined,
      existingPackageHint: app.packageName || app.packageOrDomain,
    });
    if (!result.ok) return errorResponse(result.status, result.error);

    const [updated] = await ctx.db.select().from(appSourceSnapshots).where(eq(appSourceSnapshots.id, snapshot.id)).limit(1);
    const [features, proposals] = await Promise.all([
      ctx.db.select().from(appFeatureInventory).where(eq(appFeatureInventory.snapshotId, snapshot.id)),
      ctx.db.select().from(appControlProposals).where(eq(appControlProposals.snapshotId, snapshot.id)),
    ]);

    return jsonResponse({ ok: true, snapshot: updated, extraction: result, features, proposals, diff: result.diffSummary });
  });

  router.get('/api/apps/:id/source/snapshots/:snapshotId/files', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const [snap] = await ctx.db
      .select({ id: appSourceSnapshots.id })
      .from(appSourceSnapshots)
      .where(and(eq(appSourceSnapshots.id, snapshotId), eq(appSourceSnapshots.appId, appId)))
      .limit(1);
    if (!snap) return errorResponse(404, 'Snapshot not found for this app.');

    const rows = await ctx.db
      .select({
        id: appSourceFiles.id,
        relativePath: appSourceFiles.relativePath,
        category: appSourceFiles.category,
        sizeBytes: appSourceFiles.sizeBytes,
        lineCount: appSourceFiles.lineCount,
        isText: appSourceFiles.isText,
        isTruncated: appSourceFiles.isTruncated,
        symbolsJson: appSourceFiles.symbolsJson,
      })
      .from(appSourceFiles)
      .where(and(eq(appSourceFiles.snapshotId, snapshotId), eq(appSourceFiles.appId, appId)))
      .limit(1000);

    return jsonResponse({ ok: true, snapshotId, files: rows });
  });

  router.get('/api/apps/:id/source/snapshots/:snapshotId/files/:fileId', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const fileId = Number(ctx.params.fileId);
    const [row] = await ctx.db
      .select()
      .from(appSourceFiles)
      .where(
        and(
          eq(appSourceFiles.id, fileId),
          eq(appSourceFiles.snapshotId, snapshotId),
          eq(appSourceFiles.appId, appId)
        )
      )
      .limit(1);
    if (!row) return errorResponse(404, 'Extracted file not found.');
    return jsonResponse({ ok: true, file: row });
  });

  router.post('/api/apps/:id/source/snapshots/:snapshotId/analyze', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'source.analyze');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const [snapshot] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(and(eq(appSourceSnapshots.id, snapshotId), eq(appSourceSnapshots.appId, appId)))
      .limit(1);
    if (!snapshot) return errorResponse(404, 'Snapshot not found for this app.');

    const body = await readJsonBody<{ mode?: string }>(ctx.request);
    const mode = body.mode === 'ai' ? 'ai' : body.mode === 'deterministic' ? 'deterministic' : 'hybrid';
    return runAnalysisForSnapshot({ ctx, snapshot, mode });
  });

  router.get('/api/apps/:id/source/snapshots/:snapshotId/diff', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const rows = await ctx.db
      .select()
      .from(appSourceDiffs)
      .where(and(eq(appSourceDiffs.appId, appId), eq(appSourceDiffs.targetSnapshotId, snapshotId)))
      .orderBy(desc(appSourceDiffs.createdAt))
      .limit(1);
    return jsonResponse({ ok: true, diff: rows[0] ?? null });
  });

  router.post('/api/apps/:id/source/snapshots/:snapshotId/promote', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'controls.approve');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const [snapshot] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(and(eq(appSourceSnapshots.id, snapshotId), eq(appSourceSnapshots.appId, appId)))
      .limit(1);
    if (!snapshot) return errorResponse(404, 'Snapshot not found for this app.');

    const prevActive = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(and(eq(appSourceSnapshots.appId, appId), eq(appSourceSnapshots.isActive, true)))
      .limit(1);

    await ctx.db
      .update(appSourceSnapshots)
      .set({ isActive: false, status: 'superseded', updatedAt: new Date() })
      .where(and(eq(appSourceSnapshots.appId, appId), eq(appSourceSnapshots.isActive, true)));

    await ctx.db
      .update(appSourceSnapshots)
      .set({ isActive: true, status: 'active', updatedAt: new Date() })
      .where(eq(appSourceSnapshots.id, snapshotId));

    await ctx.db.insert(appDeployments).values({
      deploymentUid: generateUid('dep'),
      appId,
      snapshotId,
      actionType: 'snapshot_promoted',
      summary: `Promoted snapshot ${snapshot.versionLabel} (${snapshot.originalFilename}) as active. Existing live configs preserved.`,
      beforeStateJson: { previousActiveSnapshotId: prevActive[0]?.id ?? null },
      afterStateJson: { activeSnapshotId: snapshotId },
      status: 'applied',
      createdBy: ctx.adminUser!.id,
    });

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'source.snapshot_promoted',
      module: 'apps',
      targetType: 'app_source_snapshot',
      targetId: snapshotId,
      details: { appId, versionLabel: snapshot.versionLabel },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ ok: true, activeSnapshotId: snapshotId });
  });

  router.post('/api/apps/:id/source/snapshots/:snapshotId/rollback', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'controls.approve');
    if (permFail) return permFail;

    const snapshotId = Number(ctx.params.snapshotId);
    const [target] = await ctx.db
      .select()
      .from(appSourceSnapshots)
      .where(and(eq(appSourceSnapshots.id, snapshotId), eq(appSourceSnapshots.appId, appId)))
      .limit(1);
    if (!target) return errorResponse(404, 'Rollback target snapshot not found.');

    await ctx.db
      .update(appSourceSnapshots)
      .set({ isActive: false, status: 'rolled_back', updatedAt: new Date() })
      .where(and(eq(appSourceSnapshots.appId, appId), eq(appSourceSnapshots.isActive, true)));

    await ctx.db
      .update(appSourceSnapshots)
      .set({ isActive: true, status: 'active', updatedAt: new Date() })
      .where(eq(appSourceSnapshots.id, snapshotId));

    await ctx.db.insert(appDeployments).values({
      deploymentUid: generateUid('dep'),
      appId,
      snapshotId,
      actionType: 'snapshot_rollback',
      summary: `Rolled back active source snapshot to ${target.versionLabel} (${target.originalFilename}).`,
      afterStateJson: { activeSnapshotId: snapshotId },
      status: 'applied',
      createdBy: ctx.adminUser!.id,
    });

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'source.snapshot_rollback',
      module: 'apps',
      targetType: 'app_source_snapshot',
      targetId: snapshotId,
      details: { appId, versionLabel: target.versionLabel },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ ok: true, activeSnapshotId: snapshotId, versionLabel: target.versionLabel });
  });

  // =========================================================================
  // 3. DYNAMIC ADMIN CONTROL PROPOSALS & INTEGRATION BUNDLES
  // =========================================================================
  router.get('/api/apps/:id/controls/proposals', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const proposals = await ctx.db
      .select()
      .from(appControlProposals)
      .where(eq(appControlProposals.appId, appId))
      .orderBy(desc(appControlProposals.createdAt));
    return jsonResponse({ ok: true, proposals });
  });

  router.post('/api/apps/:id/controls/proposals/:proposalId/approve', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'controls.approve');
    if (permFail) return permFail;

    const proposalId = Number(ctx.params.proposalId);
    const [proposal] = await ctx.db
      .select()
      .from(appControlProposals)
      .where(and(eq(appControlProposals.id, proposalId), eq(appControlProposals.appId, appId)))
      .limit(1);
    if (!proposal) return errorResponse(404, 'Control proposal not found.');

    const uiSchema = (proposal.uiSchemaJson || {}) as {
      collectionSlug?: string;
      collectionName?: string;
      fields?: Array<{ key: string; label: string; type: string }>;
    };

    let collectionId = proposal.approvedCollectionId;
    if (proposal.targetSystem === 'collection' && uiSchema.collectionSlug && !collectionId) {
      const existingCol = await ctx.db
        .select({ id: appCollections.id })
        .from(appCollections)
        .where(and(eq(appCollections.appId, appId), eq(appCollections.slug, uiSchema.collectionSlug)))
        .limit(1);
      if (existingCol[0]) {
        collectionId = existingCol[0].id;
      } else {
        const [col] = await ctx.db
          .insert(appCollections)
          .values({
            appId,
            slug: uiSchema.collectionSlug,
            name: uiSchema.collectionName || proposal.title,
            description: proposal.description,
            fieldsJson: (uiSchema.fields || []).map((f) => ({
              name: f.key,
              label: f.label,
              type: f.type === 'date' ? 'text' : f.type,
              required: false,
            })),
            createdBy: ctx.adminUser!.id,
          })
          .returning();
        collectionId = col.id;
      }
    }

    let moduleId = proposal.approvedModuleId;
    if (!moduleId) {
      const existingMod = await ctx.db
        .select({ id: appModules.id })
        .from(appModules)
        .where(and(eq(appModules.appId, appId), eq(appModules.moduleKey, proposal.featureKey)))
        .limit(1);
      if (existingMod[0]) {
        moduleId = existingMod[0].id;
      } else {
        const [mod] = await ctx.db
          .insert(appModules)
          .values({
            appId,
            moduleKey: proposal.featureKey || `ctrl_${proposal.id}`,
            name: proposal.title,
            category: proposal.category,
            status: proposal.honestyStatus === 'connected_verified' ? 'active' : 'draft',
            configJson: { honestyStatus: proposal.honestyStatus, targetSystem: proposal.targetSystem },
            migrationSql: String((proposal.integrationBundleJson as Record<string, unknown>)?.sqlMigration || ''),
            generatedCode: String((proposal.integrationBundleJson as Record<string, unknown>)?.androidKotlinSnippet || ''),
            uiSchema: proposal.uiSchemaJson || {},
            createdBy: ctx.adminUser!.id,
          })
          .returning();
        moduleId = mod.id;
      }
    }

    const [updated] = await ctx.db
      .update(appControlProposals)
      .set({
        status: 'approved',
        approvedModuleId: moduleId,
        approvedCollectionId: collectionId,
        approvedBy: ctx.adminUser!.id,
        approvedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(appControlProposals.id, proposalId))
      .returning();

    await ctx.db.insert(appDeployments).values({
      deploymentUid: generateUid('dep'),
      appId,
      snapshotId: proposal.snapshotId,
      actionType: 'control_approved',
      summary: `Approved Admin Control "${proposal.title}" (${proposal.honestyStatus}).`,
      afterStateJson: { proposalId, moduleId, collectionId },
      status: 'applied',
      createdBy: ctx.adminUser!.id,
    });

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'controls.proposal_approved',
      module: 'apps',
      targetType: 'app_control_proposal',
      targetId: proposalId,
      details: { appId, title: proposal.title, honestyStatus: proposal.honestyStatus },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ ok: true, proposal: updated, moduleId, collectionId });
  });

  router.post('/api/apps/:id/controls/proposals/:proposalId/reject', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'controls.approve');
    if (permFail) return permFail;

    const proposalId = Number(ctx.params.proposalId);
    const [updated] = await ctx.db
      .update(appControlProposals)
      .set({ status: 'rejected', updatedAt: new Date() })
      .where(and(eq(appControlProposals.id, proposalId), eq(appControlProposals.appId, appId)))
      .returning();
    if (!updated) return errorResponse(404, 'Control proposal not found.');
    return jsonResponse({ ok: true, proposal: updated });
  });

  router.get('/api/apps/:id/controls/proposals/:proposalId/integration-bundle', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const proposalId = Number(ctx.params.proposalId);
    const [proposal] = await ctx.db
      .select()
      .from(appControlProposals)
      .where(and(eq(appControlProposals.id, proposalId), eq(appControlProposals.appId, appId)))
      .limit(1);
    if (!proposal) return errorResponse(404, 'Control proposal not found.');

    return jsonResponse({
      ok: true,
      title: proposal.title,
      honestyStatus: proposal.honestyStatus,
      bundle: proposal.integrationBundleJson,
    });
  });

  // =========================================================================
  // 4. PER-APP AI ASSISTANT (NATURAL LANGUAGE -> PREVIEW -> APPROVE -> APPLY)
  // =========================================================================
  router.get('/api/apps/:id/assistant/messages', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const messages = await ctx.db
      .select()
      .from(appAiActions)
      .where(eq(appAiActions.appId, appId))
      .orderBy(desc(appAiActions.createdAt))
      .limit(60);

    return jsonResponse({
      ok: true,
      geminiConfigured: Boolean(ctx.env.GEMINI_API_KEY),
      messages: messages.reverse(),
    });
  });

  router.post('/api/apps/:id/assistant/chat', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'ai.assistant');
    if (permFail) return permFail;

    const apiKey = ctx.env.GEMINI_API_KEY;
    if (!apiKey) {
      return errorResponse(
        503,
        'GEMINI_API_KEY is not configured in server secrets. Configure it in server secrets to enable the workspace AI Assistant.'
      );
    }

    const body = await readJsonBody<{ message?: string }>(ctx.request);
    const question = sanitizeText(body.message, 1500);
    if (!question) return errorResponse(400, 'Please enter a message for the AI Assistant.');

    const [appRows, activeSnaps, flags, annCountRows, prodCountRows, recentRows] = await Promise.all([
      ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1),
      ctx.db
        .select({ id: appSourceSnapshots.id })
        .from(appSourceSnapshots)
        .where(and(eq(appSourceSnapshots.appId, appId), eq(appSourceSnapshots.isActive, true)))
        .limit(1),
      ctx.db.select({ key: featureFlags.key, isEnabled: featureFlags.isEnabled }).from(featureFlags).where(eq(featureFlags.appId, appId)).limit(40),
      ctx.db.select({ count: sql<number>`count(*)` }).from(appAnnouncements).where(eq(appAnnouncements.appId, appId)),
      ctx.db.select({ count: sql<number>`count(*)` }).from(appProducts).where(eq(appProducts.appId, appId)),
      ctx.db
        .select({ role: appAiActions.role, message: appAiActions.message })
        .from(appAiActions)
        .where(eq(appAiActions.appId, appId))
        .orderBy(desc(appAiActions.createdAt))
        .limit(8),
    ]);

    const app = appRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const features = activeSnaps[0]
      ? await ctx.db
          .select({
            featureKey: appFeatureInventory.featureKey,
            title: appFeatureInventory.title,
            status: appFeatureInventory.status,
            existingApiMatch: appFeatureInventory.existingApiMatch,
          })
          .from(appFeatureInventory)
          .where(eq(appFeatureInventory.snapshotId, activeSnaps[0].id))
      : [];

    // Save user message first
    await ctx.db.insert(appAiActions).values({
      actionUid: generateUid('msg'),
      appId,
      role: 'user',
      message: question,
      status: 'info',
      createdBy: ctx.adminUser!.id,
    });

    const aiRes = await runGeminiWorkspaceAssistant({
      apiKey,
      appContext: {
        appId,
        appName: app.name,
        packageName: app.packageName || app.packageOrDomain,
        platform: app.platform,
        features,
        flags,
        announcementsCount: Number(annCountRows[0]?.count || 0),
        offersCount: Number(prodCountRows[0]?.count || 0),
        recentMessages: recentRows.reverse(),
      },
      question,
    });

    if (!aiRes.ok) {
      return errorResponse(aiRes.status, aiRes.error);
    }

    const hasAction = aiRes.data.proposal?.hasAction && aiRes.data.proposal.actionType !== 'none';
    const [assistantMsg] = await ctx.db
      .insert(appAiActions)
      .values({
        actionUid: generateUid('act'),
        appId,
        role: 'assistant',
        message: aiRes.data.reply,
        model: aiRes.model,
        proposalJson: (aiRes.data.proposal || {}) as unknown as Record<string, unknown>,
        status: hasAction ? 'pending_approval' : 'info',
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    return jsonResponse({ ok: true, message: assistantMsg });
  });

  router.post('/api/apps/:id/assistant/actions/:actionId/approve', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'controls.approve');
    if (permFail) return permFail;

    const actionId = Number(ctx.params.actionId);
    const [actionRow] = await ctx.db
      .select()
      .from(appAiActions)
      .where(and(eq(appAiActions.id, actionId), eq(appAiActions.appId, appId)))
      .limit(1);
    if (!actionRow) return errorResponse(404, 'Assistant action not found.');
    if (actionRow.status !== 'pending_approval') {
      return errorResponse(409, `Action is already ${actionRow.status}.`);
    }

    const [app] = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    if (!app) return errorResponse(404, 'Connected app not found.');

    const proposal = actionRow.proposalJson as unknown as AssistantActionProposal;
    const payload = (proposal.payload || {}) as Record<string, unknown>;
    let executionResult: Record<string, unknown>;

    try {
      if (proposal.actionType === 'create_announcement') {
        const title = sanitizeText(payload.title || proposal.title || 'Live Announcement', 140);
        const message = sanitizeText(payload.message || payload.body || proposal.summary, 1000);
        const [created] = await ctx.db
          .insert(appAnnouncements)
          .values({
            appId,
            packageName: app.packageName || app.packageOrDomain,
            title,
            body: message,
            actionUrl: sanitizeText(payload.cta_url || payload.action_url || '', 300),
            priority: Math.max(0, Math.floor(Number(payload.priority) || 1)),
            active: payload.is_active === false ? 0 : 1,
            createdBy: ctx.adminUser!.id,
          })
          .returning();
        executionResult = { type: 'announcement_created', id: created.id, title: created.title };
      } else if (proposal.actionType === 'create_event_record') {
        let [eventsCol] = await ctx.db
          .select()
          .from(appCollections)
          .where(and(eq(appCollections.appId, appId), eq(appCollections.slug, 'events')))
          .limit(1);
        if (!eventsCol) {
          [eventsCol] = await ctx.db
            .insert(appCollections)
            .values({
              appId,
              slug: 'events',
              name: 'Events & Seasonal Campaigns',
              description: 'Created from approved AI Assistant event action.',
              fieldsJson: [
                { name: 'event_title', label: 'Event Title', type: 'text', required: true },
                { name: 'starts_at', label: 'Start Date', type: 'text', required: false },
                { name: 'ends_at', label: 'End Date', type: 'text', required: false },
                { name: 'reward_coins', label: 'Reward Coins', type: 'number', required: false },
                { name: 'active', label: 'Active', type: 'boolean', required: false },
              ],
              createdBy: ctx.adminUser!.id,
            })
            .returning();
        }
        const [rec] = await ctx.db
          .insert(appRecords)
          .values({
            appId,
            collectionId: eventsCol.id,
            recordUid: generateUid('evt'),
            dataJson: payload,
            createdByUserId: ctx.adminUser!.id,
          })
          .returning();
        executionResult = { type: 'event_created', collectionSlug: 'events', recordId: rec.id };
      } else if (proposal.actionType === 'create_offer') {
        const name = sanitizeText(payload.name || proposal.title || 'Promo Offer', 140);
        const [prod] = await ctx.db
          .insert(appProducts)
          .values({
            appId,
            packageName: app.packageName || app.packageOrDomain,
            productUid: generateUid('offer'),
            slug: `${slugify(name)}-${Date.now().toString(36).slice(-4)}`,
            itemType: 'offer',
            name,
            description: sanitizeText(payload.description || proposal.summary, 600),
            category: 'offers',
            priceCents: Math.max(0, Math.floor(Number(payload.price_cents) || 0)),
            status: 'draft', // Safe draft so admin verifies live pricing before publishing
            metadata: {
              on_claim: 'hide_and_cooldown',
              bonus_coins: Math.max(0, Math.floor(Number(payload.bonus_coins) || 100)),
            },
            createdBy: ctx.adminUser!.id,
          })
          .returning();
        executionResult = { type: 'offer_draft_created', productId: prod.id, name: prod.name };
      } else if (proposal.actionType === 'update_feature_flag') {
        const key = sanitizeText(payload.key || payload.flag_key || '', 80);
        if (!key) return errorResponse(400, 'Flag key is missing from proposed action.');
        const nextEnabled = Boolean(payload.is_enabled ?? payload.enabled ?? true);
        const [existingFlag] = await ctx.db
          .select()
          .from(featureFlags)
          .where(and(eq(featureFlags.appId, appId), eq(featureFlags.key, key)))
          .limit(1);
        if (existingFlag) {
          await ctx.db
            .update(featureFlags)
            .set({ isEnabled: nextEnabled, updatedBy: ctx.adminUser!.id, updatedAt: new Date() })
            .where(eq(featureFlags.id, existingFlag.id));
          executionResult = { type: 'flag_updated', key, isEnabled: nextEnabled };
        } else {
          await ctx.db.insert(featureFlags).values({
            appId,
            key,
            name: sanitizeText(payload.name || key, 100),
            description: proposal.summary,
            isEnabled: nextEnabled,
            updatedBy: ctx.adminUser!.id,
          });
          executionResult = { type: 'flag_created', key, isEnabled: nextEnabled };
        }
      } else {
        return errorResponse(400, 'Unsupported assistant action type.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to execute approved action.';
      await ctx.db
        .update(appAiActions)
        .set({ status: 'failed', executionResultJson: { error: message } })
        .where(eq(appAiActions.id, actionId));
      return errorResponse(500, message);
    }

    const [updated] = await ctx.db
      .update(appAiActions)
      .set({
        status: 'applied',
        executionResultJson: executionResult,
        appliedBy: ctx.adminUser!.id,
        appliedAt: new Date(),
      })
      .where(eq(appAiActions.id, actionId))
      .returning();

    await ctx.db.insert(appDeployments).values({
      deploymentUid: generateUid('dep'),
      appId,
      actionType: 'assistant_action_applied',
      summary: `Applied approved AI Assistant action: ${proposal.title || proposal.actionType}.`,
      afterStateJson: executionResult,
      status: 'applied',
      createdBy: ctx.adminUser!.id,
    });

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'assistant.action_applied',
      module: 'ai',
      targetType: 'app_ai_action',
      targetId: actionId,
      details: { appId, actionType: proposal.actionType, executionResult },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ ok: true, action: updated, executionResult });
  });

  router.post('/api/apps/:id/assistant/actions/:actionId/reject', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'controls.approve');
    if (permFail) return permFail;

    const actionId = Number(ctx.params.actionId);
    const [updated] = await ctx.db
      .update(appAiActions)
      .set({ status: 'rejected' })
      .where(and(eq(appAiActions.id, actionId), eq(appAiActions.appId, appId)))
      .returning();
    if (!updated) return errorResponse(404, 'Assistant action not found.');
    return jsonResponse({ ok: true, action: updated });
  });
}
