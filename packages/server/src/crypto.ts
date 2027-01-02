import { asSha256Hex, type Sha256Hex } from '@kinloom/core';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, '0');
  }
  return out;
}

export function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function base64UrlEncodeString(value: string): string {
  return base64UrlEncodeBytes(TEXT_ENCODER.encode(value));
}

const STRICT_BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export function base64UrlDecodeBytes(encoded: string): Uint8Array | null {
  try {
    const padded = encoded.replaceAll('-', '+').replaceAll('_', '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + '='.repeat(padLen));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function base64UrlDecodeBytesStrict(encoded: string): Uint8Array | null {
  if (!STRICT_BASE64URL_RE.test(encoded)) {
    return null;
  }
  const bytes = base64UrlDecodeBytes(encoded);
  if (!bytes || base64UrlEncodeBytes(bytes) !== encoded) {
    return null;
  }
  return bytes;
}

export function base64UrlDecodeString(encoded: string): string | null {
  const bytes = base64UrlDecodeBytes(encoded);
  if (!bytes) {
    return null;
  }
  try {
    return TEXT_DECODER.decode(bytes);
  } catch {
    return null;
  }
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function randomBase64Url(byteLength = 24): string {
  return base64UrlEncodeBytes(randomBytes(byteLength));
}

export function generateEntityId(prefix: string): string {
  return `${prefix}_${toHex(randomBytes(8))}`;
}

interface NodeCryptoLike {
  createHash(algorithm: string): {
    update(data: string | Uint8Array): {
      digest(): Uint8Array;
      digest(encoding: 'hex'): string;
    };
  };
}

let resolvedNodeCrypto: NodeCryptoLike | null | undefined;
function getNodeCrypto(): NodeCryptoLike | null {
  if (resolvedNodeCrypto !== undefined) {
    return resolvedNodeCrypto;
  }
  try {
    const proc = Reflect.get(globalThis, 'process') as
      | { getBuiltinModule?: (id: string) => unknown }
      | undefined;
    const mod = proc?.getBuiltinModule?.('node:crypto') as NodeCryptoLike | undefined;
    resolvedNodeCrypto = mod && typeof mod.createHash === 'function' ? mod : null;
  } catch {
    resolvedNodeCrypto = null;
  }
  return resolvedNodeCrypto;
}

export async function sha256Bytes(input: string | ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const nodeCrypto = getNodeCrypto();
  if (nodeCrypto) {
    const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
    const digest = nodeCrypto.createHash('sha256').update(bytes).digest();
    return new Uint8Array(digest.buffer, digest.byteOffset, digest.byteLength);
  }
  let source: ArrayBuffer | ArrayBufferView;
  if (typeof input === 'string') {
    source = TEXT_ENCODER.encode(input);
  } else {
    source = input;
  }
  const digest = await crypto.subtle.digest('SHA-256', source as ArrayBuffer);
  return new Uint8Array(digest);
}

export async function sha256Hex(input: string | ArrayBuffer | Uint8Array): Promise<Sha256Hex> {
  const nodeCrypto = getNodeCrypto();
  if (nodeCrypto) {
    const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
    return asSha256Hex(nodeCrypto.createHash('sha256').update(bytes).digest('hex'));
  }
  const digest = await sha256Bytes(input);
  return asSha256Hex(toHex(digest));
}

export async function pkceChallengeFromVerifier(codeVerifier: string): Promise<string> {
  const digest = await sha256Bytes(codeVerifier);
  return base64UrlEncodeBytes(digest);
}

const MAX_CACHED_HMAC_KEYS = 32;
const hmacKeyCache = new Map<string, CryptoKey>();

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const existing = hmacKeyCache.get(secret);
  if (existing !== undefined) {
    hmacKeyCache.delete(secret);
    hmacKeyCache.set(secret, existing);
    return existing;
  }
  const secretBytes = TEXT_ENCODER.encode(secret);
  const key = await crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
  if (hmacKeyCache.size >= MAX_CACHED_HMAC_KEYS && !hmacKeyCache.has(secret)) {
    const oldestKey = hmacKeyCache.keys().next().value;
    if (oldestKey !== undefined) {
      hmacKeyCache.delete(oldestKey);
    }
  }
  hmacKeyCache.set(secret, key);
  return key;
}

export async function hmacSignBase64Url(secret: string, payload: string): Promise<string> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(payload));
  return base64UrlEncodeBytes(new Uint8Array(sig));
}

export async function hmacVerifyBase64Url(
  secret: string,
  payload: string,
  signatureBase64Url: string
): Promise<boolean> {
  const sigBytes = base64UrlDecodeBytes(signatureBase64Url);
  if (!sigBytes) {
    return false;
  }
  const key = await importHmacKey(secret);
  const sigBuffer = new Uint8Array(sigBytes).buffer;
  return crypto.subtle.verify('HMAC', key, sigBuffer, TEXT_ENCODER.encode(payload));
}

export async function readBodyToString(body: ReadableStream<Uint8Array> | string): Promise<string> {
  if (typeof body === 'string') {
    return body;
  }
  const bytes = await readStreamToBytes(body);
  return TEXT_DECODER.decode(bytes);
}

export async function readStreamToBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export function bytesToStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  const copy = new Uint8Array(bytes);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(copy);
      controller.close();
    },
  });
}

export function matchesIfNoneMatch(ifNoneMatch: string | null | undefined, etag: string): boolean {
  if (!ifNoneMatch) {
    return false;
  }
  const normalizedTarget = etag.replace(/^W\//, '').trim();
  for (const rawPart of ifNoneMatch.split(',')) {
    const part = rawPart.trim();
    if (part === '*') {
      return true;
    }
    if (part.replace(/^W\//, '').trim() === normalizedTarget) {
      return true;
    }
  }
  return false;
}
