import { unzipSync, type Unzipped } from 'fflate';

export const SOURCE_LIMITS = {
  maxCompressedBytes: 100 * 1024 * 1024, // 100 MB
  maxUncompressedBytes: 300 * 1024 * 1024, // 300 MB
  maxEntries: 15_000,
  maxCompressionRatio: 100,
  maxTextFileBytes: 2 * 1024 * 1024, // 2 MB read limit
  maxInlineContentBytes: 120 * 1024, // 120 KB stored in D1 text column
  maxExtractedEntriesToPersist: 1_500, // cap per snapshot for D1 performance
} as const;

export type SourceFileCategory =
  | 'android_manifest'
  | 'gradle'
  | 'kotlin'
  | 'java'
  | 'compose_ui'
  | 'xml_layout'
  | 'xml_values'
  | 'backend_api'
  | 'database_schema'
  | 'config'
  | 'asset_image'
  | 'asset_font'
  | 'asset_animation'
  | 'source_text'
  | 'binary_metadata';

export interface SafeExtractedFile {
  relativePath: string;
  category: SourceFileCategory;
  sizeBytes: number;
  lineCount: number;
  isText: boolean;
  isTruncated: boolean;
  contentText: string;
  redactedSecretsCount: number;
}

export interface SafeExtractionResult {
  ok: boolean;
  error?: string;
  detectedRoot: string;
  totalEntries: number;
  compressedBytes: number;
  uncompressedBytes: number;
  files: SafeExtractedFile[];
  ignoredPaths: string[];
  blockedPaths: string[];
  totalIgnored: number;
  totalBlocked: number;
  redactedSecretsTotal: number;
}

const IGNORED_DIR_SEGMENTS = new Set([
  'build',
  '.gradle',
  '.idea',
  '.git',
  '.svn',
  'captures',
  'node_modules',
  'dist',
  '__macosx',
  '.kotlin',
  '.cxx',
  'pods',
  '.dart_tool',
]);

const IGNORED_EXTENSIONS = new Set([
  '.apk',
  '.aab',
  '.dex',
  '.class',
  '.jar',
  '.aar',
  '.so',
  '.o',
  '.obj',
  '.hprof',
  '.iml',
  '.ipr',
  '.iws',
  '.ds_store',
  '.lock',
]);

const BLOCKED_SECRET_FILENAMES = new Set([
  'local.properties',
  'google-services-private.json',
  'service-account.json',
  '.env',
  '.env.local',
  '.env.production',
  'id_rsa',
  'id_ed25519',
]);

const BLOCKED_EXTENSIONS = new Set([
  '.jks',
  '.keystore',
  '.p12',
  '.pfx',
  '.pem',
  '.key',
  '.ppk',
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.sh',
  '.ps1',
  '.msi',
  '.dmg',
]);

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico', '.bmp']);
const FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.woff', '.woff2']);
const ANIM_EXTENSIONS = new Set(['.lottie', '.riv', '.tgs']);
const TEXT_EXTENSIONS = new Set([
  '.kt',
  '.kts',
  '.java',
  '.xml',
  '.gradle',
  '.properties',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.sql',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.dart',
  '.swift',
  '.cs',
  '.py',
  '.md',
  '.txt',
  '.html',
  '.css',
  '.pro',
  '.cfg',
  '.ini',
  '.graphql',
  '.proto',
]);

function getExtension(path: string): string {
  const base = path.split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot).toLowerCase();
}

export function isUnsafeZipPath(rawPath: string): { unsafe: boolean; reason?: string } {
  if (!rawPath || rawPath.includes('\0')) {
    return { unsafe: true, reason: 'null_byte_or_empty' };
  }
  const normalized = rawPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    return { unsafe: true, reason: 'absolute_path' };
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '..')) {
    return { unsafe: true, reason: 'path_traversal' };
  }
  return { unsafe: false };
}

export function normalizeSafeZipPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
}

export function shouldBlockFilePath(safePath: string): { blocked: boolean; reason?: string } {
  const lower = safePath.toLowerCase();
  const base = lower.split('/').pop() || '';
  if (BLOCKED_SECRET_FILENAMES.has(base)) {
    return { blocked: true, reason: 'private_secret_or_local_env' };
  }
  if (base.endsWith('.env') || base.includes('service-account') || base.includes('firebase-adminsdk')) {
    return { blocked: true, reason: 'private_credential_file' };
  }
  const ext = getExtension(lower);
  if (BLOCKED_EXTENSIONS.has(ext)) {
    return { blocked: true, reason: ext === '.jks' || ext === '.keystore' || ext === '.pem' ? 'signing_key_or_cert' : 'executable_or_script_blocked' };
  }
  return { blocked: false };
}

export function shouldIgnorePath(safePath: string): boolean {
  const lower = safePath.toLowerCase();
  const segments = lower.split('/').filter(Boolean);
  for (let i = 0; i < segments.length - 1; i++) {
    if (IGNORED_DIR_SEGMENTS.has(segments[i])) return true;
  }
  const base = segments[segments.length - 1] || '';
  if (IGNORED_DIR_SEGMENTS.has(base)) return true;
  if (base === 'thumbs.db' || base.startsWith('._')) return true;
  const ext = getExtension(lower);
  if (IGNORED_EXTENSIONS.has(ext)) return true;
  return false;
}

export function detectProjectRoot(paths: string[]): string {
  const cleanPaths = paths
    .map(normalizeSafeZipPath)
    .filter((p) => p && !shouldIgnorePath(p) && !shouldBlockFilePath(p).blocked);
  if (cleanPaths.length === 0) return '';

  // Find root markers closest to top level
  const markers = ['settings.gradle.kts', 'settings.gradle', 'build.gradle.kts', 'build.gradle', 'package.json', 'pubspec.yaml', 'androidmanifest.xml'];
  let bestPrefix: string | null = null;
  let bestDepth = Infinity;

  for (const p of cleanPaths) {
    const parts = p.split('/');
    const base = parts[parts.length - 1].toLowerCase();
    if (markers.includes(base)) {
      const dir = parts.slice(0, -1).join('/');
      const depth = parts.length - 1;
      if (base === 'androidmanifest.xml') {
        // Manifest typically lives at app/src/main/AndroidManifest.xml
        const idx = parts.findIndex((s) => s.toLowerCase() === 'src');
        const rootGuess = idx > 1 ? parts.slice(0, idx - 1).join('/') : idx === 1 ? '' : dir;
        const guessDepth = rootGuess ? rootGuess.split('/').length : 0;
        if (guessDepth < bestDepth) {
          bestDepth = guessDepth;
          bestPrefix = rootGuess;
        }
      } else if (depth < bestDepth) {
        bestDepth = depth;
        bestPrefix = dir;
      }
    }
  }

  if (bestPrefix !== null) return bestPrefix;

  // Fallback: single shared top-level wrapper folder
  const topSegments = new Set(cleanPaths.map((p) => p.split('/')[0]));
  if (topSegments.size === 1) {
    const sole = Array.from(topSegments)[0];
    if (cleanPaths.every((p) => p.includes('/'))) return sole;
  }
  return '';
}

export function classifySourceFile(relativePath: string, contentPreview = ''): SourceFileCategory {
  const lower = relativePath.toLowerCase();
  const base = lower.split('/').pop() || '';
  const ext = getExtension(lower);

  if (base === 'androidmanifest.xml') return 'android_manifest';
  if (base.endsWith('.gradle') || base.endsWith('.gradle.kts') || base === 'libs.versions.toml') return 'gradle';
  if (ext === '.kt') {
    if (/@Composable\b|setContent\s*\{|Modifier\./.test(contentPreview)) return 'compose_ui';
    if (/(Api|Service|Client|Retrofit|Repository|RemoteConfig|Endpoints?)/i.test(base) || /@(GET|POST|PUT|PATCH|DELETE)\(/.test(contentPreview)) {
      return 'backend_api';
    }
    if (/(Dao|Database|Entity|Room|Migration|Schema)/i.test(base) || /@(Entity|Dao|Database)\b/.test(contentPreview)) {
      return 'database_schema';
    }
    return 'kotlin';
  }
  if (ext === '.java') {
    if (/(Api|Service|Client|Retrofit|Repository)/i.test(base)) return 'backend_api';
    if (/(Dao|Database|Entity|Room)/i.test(base)) return 'database_schema';
    return 'java';
  }
  if (ext === '.xml') {
    if (lower.includes('/layout')) return 'xml_layout';
    if (lower.includes('/values')) return 'xml_values';
    return 'config';
  }
  if (ext === '.sql' || ext === '.prisma' || ext === '.graphql' || /schema\.(ts|js|json)$/i.test(base)) {
    return 'database_schema';
  }
  if ((ext === '.ts' || ext === '.js' || ext === '.py') && /(route|api|server|worker|controller|endpoint)/i.test(lower)) {
    return 'backend_api';
  }
  if (ext === '.json' && base.includes('lottie')) return 'asset_animation';
  if (ext === '.json' || ext === '.yaml' || ext === '.yml' || ext === '.toml' || ext === '.properties' || ext === '.pro') {
    return 'config';
  }
  if (IMAGE_EXTENSIONS.has(ext)) return 'asset_image';
  if (FONT_EXTENSIONS.has(ext)) return 'asset_font';
  if (ANIM_EXTENSIONS.has(ext)) return 'asset_animation';
  if (TEXT_EXTENSIONS.has(ext)) return 'source_text';
  return 'binary_metadata';
}

const SECRET_PATTERNS: Array<{ regex: RegExp; replacement: string }> = [
  { regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, replacement: '[REDACTED_PRIVATE_KEY]' },
  { regex: /\bAIza[0-9A-Za-z\-_]{30,45}\b/g, replacement: '[REDACTED_GOOGLE_API_KEY]' },
  { regex: /\bsk-[A-Za-z0-9\-_]{24,}\b/g, replacement: '[REDACTED_API_SECRET]' },
  { regex: /\bgh[pousr]_[A-Za-z0-9]{24,}\b/g, replacement: '[REDACTED_GITHUB_TOKEN]' },
  { regex: /("private_key"\s*:\s*)"[^"]+"/gi, replacement: '$1"[REDACTED_PRIVATE_KEY]"' },
  { regex: /((?:api[_-]?key|client[_-]?secret|auth[_-]?token|password|signing[_-]?key|storePassword|keyPassword)\s*[:=]\s*["'])([^"'\r\n]{8,})(["'])/gi, replacement: '$1[REDACTED_SECRET]$3' },
  { regex: /\b(Bearer\s+)[A-Za-z0-9._-]{20,}/gi, replacement: '$1[REDACTED_BEARER_TOKEN]' },
];

export function redactSecretsInText(input: string): { text: string; redactedCount: number } {
  let text = input;
  let redactedCount = 0;
  for (const rule of SECRET_PATTERNS) {
    text = text.replace(rule.regex, (...args) => {
      redactedCount += 1;
      return rule.replacement
        .replace('$1', typeof args[1] === 'string' ? args[1] : '')
        .replace('$3', typeof args[3] === 'string' ? args[3] : '');
    });
  }
  return { text, redactedCount };
}

function isLikelyTextFile(path: string, bytes: Uint8Array): boolean {
  const ext = getExtension(path);
  if (IMAGE_EXTENSIONS.has(ext) || FONT_EXTENSIONS.has(ext) || ANIM_EXTENSIONS.has(ext)) {
    return false;
  }
  if (TEXT_EXTENSIONS.has(ext)) return true;
  const sampleLen = Math.min(bytes.byteLength, 512);
  if (sampleLen === 0) return true;
  let nullBytes = 0;
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) nullBytes += 1;
  }
  return nullBytes === 0;
}

export function extractAndValidateZip(
  zipBytes: Uint8Array,
  limits: Partial<typeof SOURCE_LIMITS> = {}
): SafeExtractionResult {
  const cfg = { ...SOURCE_LIMITS, ...limits };
  const compressedBytes = zipBytes.byteLength;
  if (compressedBytes === 0) {
    return emptyFail('Uploaded ZIP file is empty.', compressedBytes);
  }
  if (compressedBytes > cfg.maxCompressedBytes) {
    return emptyFail(
      `ZIP exceeds the ${Math.round(cfg.maxCompressedBytes / 1024 / 1024)} MB compressed archive limit.`,
      compressedBytes
    );
  }
  // Verify ZIP local file / central directory signature (PK\x03\x04 or PK\x05\x06)
  if (
    zipBytes.byteLength < 4 ||
    zipBytes[0] !== 0x50 ||
    zipBytes[1] !== 0x4b ||
    (zipBytes[2] !== 0x03 && zipBytes[2] !== 0x05 && zipBytes[2] !== 0x07)
  ) {
    return emptyFail('File does not have a valid ZIP archive header.', compressedBytes);
  }

  let rawEntries: Unzipped;
  try {
    let seenEntries = 0;
    let seenBytes = 0;
    rawEntries = unzipSync(zipBytes, {
      filter(info) {
        seenEntries += 1;
        if (seenEntries > cfg.maxEntries) {
          throw new Error(`Archive exceeds maximum entry count (${cfg.maxEntries}).`);
        }
        const rawSize = typeof info.originalSize === 'number' ? info.originalSize : 0;
        seenBytes += rawSize;
        if (seenBytes > cfg.maxUncompressedBytes) {
          throw new Error(
            `Archive exceeds uncompressed size limit (${Math.round(cfg.maxUncompressedBytes / 1024 / 1024)} MB).`
          );
        }
        const unsafeCheck = isUnsafeZipPath(info.name);
        if (unsafeCheck.unsafe) return false;
        const normalized = normalizeSafeZipPath(info.name);
        if (!normalized || info.name.endsWith('/')) return false;
        if (shouldBlockFilePath(normalized).blocked) return false;
        if (shouldIgnorePath(normalized)) return false;
        // Skip inflating large binary blobs during extraction (keep metadata stub only)
        const ext = getExtension(normalized);
        if (IMAGE_EXTENSIONS.has(ext) || FONT_EXTENSIONS.has(ext) || ANIM_EXTENSIONS.has(ext)) {
          return false;
        }
        if (rawSize > cfg.maxTextFileBytes) return false;
        return true;
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to parse ZIP archive.';
    return emptyFail(`Invalid or unsafe ZIP archive: ${message}`, compressedBytes);
  }

  // Second pass over full ZIP metadata (without inflating binaries) to collect ignored/blocked paths & root
  const allEntryNames: string[] = [];
  const ignoredPaths: string[] = [];
  const blockedPaths: string[] = [];
  let totalEntries = 0;
  let totalUncompressed = 0;

  try {
    unzipSync(zipBytes, {
      filter(info) {
        totalEntries += 1;
        const originalSize = typeof info.originalSize === 'number' ? info.originalSize : 0;
        totalUncompressed += originalSize;
        const unsafeCheck = isUnsafeZipPath(info.name);
        if (unsafeCheck.unsafe) {
          blockedPaths.push(`${info.name} (${unsafeCheck.reason})`);
          return false;
        }
        const normalized = normalizeSafeZipPath(info.name);
        if (!normalized || info.name.endsWith('/')) return false;
        const blockCheck = shouldBlockFilePath(normalized);
        if (blockCheck.blocked) {
          blockedPaths.push(`${normalized} (${blockCheck.reason})`);
          return false;
        }
        if (shouldIgnorePath(normalized)) {
          if (ignoredPaths.length < 200) ignoredPaths.push(normalized);
          return false;
        }
        allEntryNames.push(normalized);
        return false; // metadata only
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to inspect ZIP metadata.';
    return emptyFail(`Corrupted ZIP metadata: ${message}`, compressedBytes);
  }

  if (totalEntries > cfg.maxEntries) {
    return emptyFail(`Archive exceeds maximum entry count (${cfg.maxEntries}).`, compressedBytes);
  }
  if (totalUncompressed > cfg.maxUncompressedBytes) {
    return emptyFail(
      `Archive exceeds maximum uncompressed limit (${Math.round(cfg.maxUncompressedBytes / 1024 / 1024)} MB).`,
      compressedBytes
    );
  }
  if (compressedBytes > 0 && totalUncompressed / compressedBytes > cfg.maxCompressionRatio && totalUncompressed > 10 * 1024 * 1024) {
    return emptyFail(
      `Suspicious compression ratio (${Math.round(totalUncompressed / compressedBytes)}:1). Rejected as a potential decompression bomb.`,
      compressedBytes
    );
  }

  const detectedRoot = detectProjectRoot(allEntryNames);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const files: SafeExtractedFile[] = [];
  let redactedSecretsTotal = 0;

  // Build entries map preserving original relative order (root stripped)
  const inflatedByNorm = new Map<string, Uint8Array>();
  for (const [rawName, data] of Object.entries(rawEntries)) {
    inflatedByNorm.set(normalizeSafeZipPath(rawName), data);
  }

  const seenRelative = new Set<string>();
  for (const fullPath of allEntryNames) {
    if (files.length >= cfg.maxExtractedEntriesToPersist) break;
    const relPath =
      detectedRoot && fullPath.startsWith(`${detectedRoot}/`)
        ? fullPath.slice(detectedRoot.length + 1)
        : fullPath;
    if (!relPath || seenRelative.has(relPath)) continue;
    seenRelative.add(relPath);

    const bytes = inflatedByNorm.get(fullPath);
    if (!bytes) {
      // Binary asset metadata stub or oversized text file
      const ext = getExtension(relPath);
      const isAsset = IMAGE_EXTENSIONS.has(ext) || FONT_EXTENSIONS.has(ext) || ANIM_EXTENSIONS.has(ext);
      files.push({
        relativePath: relPath,
        category: classifySourceFile(relPath),
        sizeBytes: 0,
        lineCount: 0,
        isText: false,
        isTruncated: !isAsset,
        contentText: '',
        redactedSecretsCount: 0,
      });
      continue;
    }

    const textFlag = isLikelyTextFile(relPath, bytes);
    if (!textFlag) {
      files.push({
        relativePath: relPath,
        category: classifySourceFile(relPath),
        sizeBytes: bytes.byteLength,
        lineCount: 0,
        isText: false,
        isTruncated: false,
        contentText: '',
        redactedSecretsCount: 0,
      });
      continue;
    }

    const decoded = decoder.decode(bytes);
    const { text: redacted, redactedCount } = redactSecretsInText(decoded);
    redactedSecretsTotal += redactedCount;
    const isTruncated = redacted.length > cfg.maxInlineContentBytes;
    const storedText = isTruncated ? redacted.slice(0, cfg.maxInlineContentBytes) : redacted;
    const lineCount = storedText ? storedText.split(/\r?\n/).length : 0;
    const category = classifySourceFile(relPath, storedText.slice(0, 4000));

    files.push({
      relativePath: relPath,
      category,
      sizeBytes: bytes.byteLength,
      lineCount,
      isText: true,
      isTruncated,
      contentText: storedText,
      redactedSecretsCount: redactedCount,
    });
  }

  return {
    ok: true,
    detectedRoot,
    totalEntries,
    compressedBytes,
    uncompressedBytes: totalUncompressed,
    files,
    ignoredPaths,
    blockedPaths: blockedPaths.slice(0, 200),
    totalIgnored: ignoredPaths.length,
    totalBlocked: blockedPaths.length,
    redactedSecretsTotal,
  };
}

function emptyFail(error: string, compressedBytes: number): SafeExtractionResult {
  return {
    ok: false,
    error,
    detectedRoot: '',
    totalEntries: 0,
    compressedBytes,
    uncompressedBytes: 0,
    files: [],
    ignoredPaths: [],
    blockedPaths: [],
    totalIgnored: 0,
    totalBlocked: 0,
    redactedSecretsTotal: 0,
  };
}
