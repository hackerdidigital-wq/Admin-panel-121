import { apiRequest, getCsrfToken } from './api';

const CHUNK_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB chunks (safe for local dev & Cloudflare Workers)

export interface SourceUploadProgress {
  phase: 'validating' | 'uploading' | 'extracting' | 'done';
  percent: number;
  label: string;
}

export interface SnapshotSummary {
  id: number;
  snapshotUid: string;
  appId: number | null;
  draftName: string;
  draftPackageName: string;
  draftDescription: string;
  versionLabel: string;
  originalFilename: string;
  archiveSha256: string;
  compressedBytes: number;
  uncompressedBytes: number;
  detectedRoot: string;
  detectedPlatform: string;
  detectedPackageName: string;
  detectedVersionName: string;
  detectedVersionCode: number | null;
  totalEntries: number;
  extractedFilesCount: number;
  ignoredEntriesCount: number;
  blockedEntriesCount: number;
  storageBackend: string;
  status: string;
  isActive: boolean;
  summaryJson: Record<string, unknown>;
  errorMessage: string;
  createdAt: string;
  updatedAt: string;
}

export interface FeatureInventoryRow {
  id: number;
  featureKey: string;
  category: string;
  title: string;
  description: string;
  status: string;
  confidence: number;
  verifiedCitationCount: number;
  evidenceJson: Array<{ path: string; line: number; symbol: string; snippet: string }>;
  existingApiMatch: string;
  missingApiSpec: string;
  controlType: string;
}

export interface ControlProposalRow {
  id: number;
  proposalUid: string;
  featureKey: string;
  title: string;
  category: string;
  controlType: string;
  honestyStatus: string;
  targetSystem: string;
  description: string;
  uiSchemaJson: Record<string, unknown>;
  integrationBundleJson: {
    sqlMigration?: string;
    workerRouteSnippet?: string;
    androidKotlinSnippet?: string;
    verificationNote?: string;
  };
  status: string;
  approvedModuleId: number | null;
  approvedCollectionId: number | null;
}

export async function validateZipFileHeader(file: File): Promise<{ ok: boolean; error?: string }> {
  if (!file.name.toLowerCase().endsWith('.zip')) {
    return { ok: false, error: 'Please select a .zip source code archive.' };
  }
  if (file.size === 0) {
    return { ok: false, error: 'The selected ZIP file is empty.' };
  }
  if (file.size > 100 * 1024 * 1024) {
    return { ok: false, error: 'ZIP exceeds the 100 MB compressed archive limit.' };
  }
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (head.length < 4 || head[0] !== 0x50 || head[1] !== 0x4b || (head[2] !== 0x03 && head[2] !== 0x05 && head[2] !== 0x07)) {
    return { ok: false, error: 'Selected file does not have a valid ZIP archive header.' };
  }
  return { ok: true };
}

export async function uploadSourceZipChunked(params: {
  file: File;
  mode: 'draft' | 'app';
  appId?: number;
  draftName?: string;
  draftPackageName?: string;
  draftDescription?: string;
  versionLabel?: string;
  onProgress?: (progress: SourceUploadProgress) => void;
}): Promise<{
  snapshot: SnapshotSummary;
  features: FeatureInventoryRow[];
  proposals: ControlProposalRow[];
  diff?: Record<string, unknown> | null;
}> {
  const { file, mode, appId, onProgress } = params;
  onProgress?.({ phase: 'validating', percent: 5, label: 'Validating ZIP archive header & size...' });
  const headerCheck = await validateZipFileHeader(file);
  if (!headerCheck.ok) {
    throw new Error(headerCheck.error || 'Invalid ZIP archive.');
  }

  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));
  const initPath =
    mode === 'draft' ? '/source-drafts/uploads/init' : `/apps/${appId}/source/uploads/init`;

  const initRes = await apiRequest<{ ok: boolean; snapshot: SnapshotSummary }>(initPath, {
    method: 'POST',
    body: JSON.stringify({
      filename: file.name,
      totalBytes: file.size,
      totalChunks,
      draftName: params.draftName,
      draftPackageName: params.draftPackageName,
      draftDescription: params.draftDescription,
      versionLabel: params.versionLabel,
    }),
  });

  const snapshotId = initRes.snapshot.id;
  const csrf = getCsrfToken();

  for (let i = 0; i < totalChunks; i++) {
    const start = i * CHUNK_SIZE_BYTES;
    const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
    const slice = file.slice(start, end);
    const chunkPct = Math.round(10 + ((i + 1) / totalChunks) * 65);
    onProgress?.({
      phase: 'uploading',
      percent: chunkPct,
      label: `Uploading chunk ${i + 1} of ${totalChunks}...`,
    });

    const chunkUrl =
      mode === 'draft'
        ? `/api/source-drafts/uploads/${snapshotId}/chunks/${i}`
        : `/api/apps/${appId}/source/uploads/${snapshotId}/chunks/${i}`;

    const headers = new Headers();
    headers.set('Content-Type', 'application/octet-stream');
    if (csrf) headers.set('X-CSRF-Token', csrf);

    const res = await fetch(chunkUrl, {
      method: 'PUT',
      credentials: 'include',
      headers,
      body: slice,
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errJson.error || `Chunk ${i + 1} upload failed (HTTP ${res.status}).`);
    }
  }

  onProgress?.({
    phase: 'extracting',
    percent: 85,
    label: 'Extracting safely, filtering build/secrets & indexing project...',
  });

  const completePath =
    mode === 'draft'
      ? `/source-drafts/uploads/${snapshotId}/complete`
      : `/apps/${appId}/source/uploads/${snapshotId}/complete`;

  const completeRes = await apiRequest<{
    ok: boolean;
    snapshot: SnapshotSummary;
    features: FeatureInventoryRow[];
    proposals: ControlProposalRow[];
    diff?: Record<string, unknown> | null;
  }>(completePath, { method: 'POST', body: JSON.stringify({}) });

  onProgress?.({ phase: 'done', percent: 100, label: 'Extraction & indexing complete.' });
  return {
    snapshot: completeRes.snapshot,
    features: completeRes.features || [],
    proposals: completeRes.proposals || [],
    diff: completeRes.diff ?? null,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function honestyBadgeMeta(status: string): { label: string; className: string } {
  switch (status) {
    case 'connected_verified':
      return {
        label: 'Connected (Verified)',
        className: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300',
      };
    case 'backend_ready_app_update_needed':
      return {
        label: 'Backend Ready · App Update Needed',
        className: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300',
      };
    default:
      return {
        label: 'Proposal Only (Not Wired)',
        className: 'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300',
      };
  }
}
