import { timingSafeEqualStrings } from './security.ts';

const USER_TOKEN_PREFIX = 'aegis_ut_';

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmacSha256(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toBase64Url(new Uint8Array(sig));
}

export async function signSdkUserToken(
  secret: string,
  appId: number,
  userId: string
): Promise<string> {
  const cleanUserId = userId.trim();
  const sig = await hmacSha256(secret, `v1:${appId}:${cleanUserId}`);
  return `${USER_TOKEN_PREFIX}${sig}`;
}

export async function verifySdkUserToken(
  secret: string,
  appId: number,
  userId: string,
  token: string
): Promise<boolean> {
  if (!secret || !userId.trim() || !token.startsWith(USER_TOKEN_PREFIX)) {
    return false;
  }
  const expected = await signSdkUserToken(secret, appId, userId);
  return timingSafeEqualStrings(expected, token.trim());
}

export function isSdkUserTokenFormat(token: string): boolean {
  return token.trim().startsWith(USER_TOKEN_PREFIX);
}
