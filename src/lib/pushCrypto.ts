/**
 * Cloudflare Workers & Node.js 22+ compatible AES-256-GCM envelope encryption
 * for stored Firebase Service Account private keys and FCM device tokens.
 *
 * Envelope format:
 *   enc:v1:<keyId>:<ivBase64Url>:<ciphertextWithTagBase64Url>
 *
 * Key rotation strategy:
 *   - Set PUSH_ENCRYPTION_KEY (primary) and optionally PUSH_ENCRYPTION_KEY_PREV (previous).
 *   - Writes always encrypt with the primary key.
 *   - Reads try the key matching <keyId> first, then fall back across configured keys.
 *   - Legacy plaintext values (without the "enc:v1:" prefix) are read transparently
 *     and reported by needsPushReEncryption() so migration/rotation endpoints can
 *     re-encrypt them in place without downtime.
 */

const ENVELOPE_PREFIX = 'enc:v1:';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface PushEncryptionEnvLike {
  PUSH_ENCRYPTION_KEY?: string;
  PUSH_ENCRYPTION_KEY_PREV?: string;
}

export interface DerivedKeyEntry {
  keyId: string;
  key: CryptoKey;
  isPrimary: boolean;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function deriveAesKeyFromSecret(rawSecret: string): Promise<{ keyId: string; key: CryptoKey }> {
  const trimmed = rawSecret.trim();
  // Always derive a uniform 256-bit key via SHA-256 so base64, hex, or high-entropy passphrases all work safely.
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(trimmed)));
  const keyId = Array.from(digest.slice(0, 4))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  return { keyId, key };
}

export function isEncryptedPushSecret(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(ENVELOPE_PREFIX);
}

export function hasPushEncryptionKey(env?: PushEncryptionEnvLike | null): boolean {
  return Boolean(env?.PUSH_ENCRYPTION_KEY && env.PUSH_ENCRYPTION_KEY.trim().length >= 16);
}

export async function resolvePushEncryptionKeys(
  env?: PushEncryptionEnvLike | null
): Promise<DerivedKeyEntry[]> {
  const entries: DerivedKeyEntry[] = [];
  const primaryRaw = env?.PUSH_ENCRYPTION_KEY?.trim() || '';
  const prevRaw = env?.PUSH_ENCRYPTION_KEY_PREV?.trim() || '';

  if (primaryRaw.length >= 16) {
    const derived = await deriveAesKeyFromSecret(primaryRaw);
    entries.push({ ...derived, isPrimary: true });
  }
  if (prevRaw.length >= 16 && prevRaw !== primaryRaw) {
    const derived = await deriveAesKeyFromSecret(prevRaw);
    if (!entries.some((e) => e.keyId === derived.keyId)) {
      entries.push({ ...derived, isPrimary: false });
    }
  }
  return entries;
}

/**
 * Encrypts a sensitive string using AES-256-GCM when PUSH_ENCRYPTION_KEY is configured.
 * If no key is configured in local dev/test, returns the original value untouched so
 * the caller can report `encryptionConfigured: false` honestly instead of using a fake key.
 */
export async function encryptPushSecret(
  plaintext: string,
  env?: PushEncryptionEnvLike | null
): Promise<string> {
  if (!plaintext) return plaintext;
  const keys = await resolvePushEncryptionKeys(env);
  const primary = keys.find((k) => k.isPrimary);
  if (!primary) return plaintext;

  // Avoid double-encrypting if caller passes an already-encrypted envelope for the current primary key
  if (plaintext.startsWith(`${ENVELOPE_PREFIX}${primary.keyId}:`)) {
    return plaintext;
  }

  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    primary.key,
    encoder.encode(plaintext)
  );
  return `${ENVELOPE_PREFIX}${primary.keyId}:${bytesToBase64Url(iv)}:${bytesToBase64Url(new Uint8Array(ct))}`;
}

/**
 * Decrypts an AES-256-GCM envelope using primary or previous key.
 * Transparently returns legacy plaintext values (without the "enc:v1:" prefix).
 */
export async function decryptPushSecret(
  stored: string,
  env?: PushEncryptionEnvLike | null
): Promise<{ ok: true; value: string; wasEncrypted: boolean } | { ok: false; error: string }> {
  if (!stored) return { ok: true, value: '', wasEncrypted: false };
  if (!isEncryptedPushSecret(stored)) {
    return { ok: true, value: stored, wasEncrypted: false };
  }

  const parts = stored.slice(ENVELOPE_PREFIX.length).split(':');
  if (parts.length !== 3) {
    return { ok: false, error: 'Malformed encrypted push secret envelope.' };
  }
  const [keyId, ivB64u, ctB64u] = parts;
  const keys = await resolvePushEncryptionKeys(env);
  if (keys.length === 0) {
    return {
      ok: false,
      error: 'PUSH_ENCRYPTION_KEY is required to decrypt stored push credentials/tokens.',
    };
  }

  // Try matching keyId first, then any other configured key
  const ordered = [
    ...keys.filter((k) => k.keyId === keyId),
    ...keys.filter((k) => k.keyId !== keyId),
  ];

  let ivBytes: Uint8Array;
  let ctBytes: Uint8Array;
  try {
    ivBytes = base64UrlToBytes(ivB64u);
    ctBytes = base64UrlToBytes(ctB64u);
  } catch {
    return { ok: false, error: 'Invalid base64 encoding inside encrypted push secret envelope.' };
  }

  for (const candidate of ordered) {
    try {
      const pt = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: ivBytes.slice(0) },
        candidate.key,
        ctBytes.slice(0)
      );
      return { ok: true, value: decoder.decode(pt), wasEncrypted: true };
    } catch {
      // Try next configured rotation key
    }
  }

  return {
    ok: false,
    error: `Unable to decrypt push secret with configured PUSH_ENCRYPTION_KEY (envelope keyId: ${keyId}).`,
  };
}

/**
 * Returns true when a stored value is either plaintext (unmigrated) or encrypted
 * with a non-primary key and should be rotated/re-encrypted.
 */
export async function needsPushReEncryption(
  stored: string,
  env?: PushEncryptionEnvLike | null
): Promise<boolean> {
  if (!stored) return false;
  const keys = await resolvePushEncryptionKeys(env);
  const primary = keys.find((k) => k.isPrimary);
  if (!primary) return false;
  return !stored.startsWith(`${ENVELOPE_PREFIX}${primary.keyId}:`);
}
