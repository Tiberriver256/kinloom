/**
 * Offline Web Crypto verifier for Sigstore SLSA provenance bundles (`.intoto.jsonl`).
 *
 * Designed for Cloudflare Workers (`workerd`) with zero Node-only dependencies and zero external
 * network calls. Verifies:
 * 1. Sigstore bundle structure (`dsseEnvelope` + `verificationMaterial`).
 * 2. DSSEv1 Pre-Authentication Encoding signature using the leaf Fulcio X.509 certificate.
 * 3. Fulcio X.509 certificate chain against a pinned Sigstore trusted root at the verified Rekor
 *    `integratedTime`, including BasicConstraints, DN chaining, AKI/SKI matching, and signatures.
 * 4. GitHub Actions OIDC identity claims (issuer, workflow SAN URI, and repository extensions).
 * 5. Rekor transparency log entry (`dsse` v0.0.1 / `intoto` v0.0.2) binding the DSSE signature
 *    and payload digest, verified via RFC 6962 Merkle inclusion proof + SignedNote checkpoint
 *    and/or Signed Entry Timestamp (SET).
 * 6. Decoded in-toto Statement v1 with SLSA Provenance v1 predicate and matching SHA-256 subject.
 */

export interface SigstoreTimeRange {
  readonly start?: string;
  readonly end?: string;
}

export interface SigstoreCertificateAuthority {
  readonly uri: string;
  readonly validFor?: SigstoreTimeRange;
  /** Base64-encoded DER X.509 certificates (leaf/intermediate to root). */
  readonly certChain: readonly string[];
}

export interface SigstoreTransparencyLog {
  readonly baseUrl: string;
  /** Base64-encoded SHA-256 log ID (SHA-256 of the SPKI public key). */
  readonly logId: string;
  /** Base64-encoded DER SubjectPublicKeyInfo public key. */
  readonly publicKey: string;
  readonly validFor?: SigstoreTimeRange;
}

export interface SigstoreTrustedRoot {
  readonly certificateAuthorities: readonly SigstoreCertificateAuthority[];
  readonly tlogs: readonly SigstoreTransparencyLog[];
}

export interface VerifySigstoreProvenanceParams {
  readonly jsonlText: string;
  readonly expectedSha256: string;
  readonly releaseRepo: string;
  readonly trustedRoot?: SigstoreTrustedRoot;
}

export interface SigstoreVerificationResult {
  readonly ok: boolean;
  readonly detail: string;
}

/**
 * Bundled Sigstore public-good trusted root (Fulcio CAs + Rekor public key) extracted from
 * `https://tuf-repo-cdn.sigstore.dev` `trusted_root.json`.
 */
export const DEFAULT_SIGSTORE_TRUSTED_ROOT: SigstoreTrustedRoot = {
  certificateAuthorities: [
    {
      uri: 'https://fulcio.sigstore.dev',
      validFor: {
        start: '2021-03-07T03:20:29.000Z',
        end: '2022-12-31T23:59:59.999Z',
      },
      certChain: [
        'MIIB+DCCAX6gAwIBAgITNVkDZoCiofPDsy7dfm6geLbuhzAKBggqhkjOPQQDAzAqMRUwEwYDVQQKEwxzaWdzdG9yZS5kZXYxETAPBgNVBAMTCHNpZ3N0b3JlMB4XDTIxMDMwNzAzMjAyOVoXDTMxMDIyMzAzMjAyOVowKjEVMBMGA1UEChMMc2lnc3RvcmUuZGV2MREwDwYDVQQDEwhzaWdzdG9yZTB2MBAGByqGSM49AgEGBSuBBAAiA2IABLSyA7Ii5k+pNO8ZEWY0ylemWDowOkNa3kL+GZE5Z5GWehL9/A9bRNA3RbrsZ5i0JcastaRL7Sp5fp/jD5dxqc/UdTVnlvS16an+2Yfswe/QuLolRUCrcOE2+2iA5+tzd6NmMGQwDgYDVR0PAQH/BAQDAgEGMBIGA1UdEwEB/wQIMAYBAf8CAQEwHQYDVR0OBBYEFMjFHQBBmiQpMlEk6w2uSu1KBtPsMB8GA1UdIwQYMBaAFMjFHQBBmiQpMlEk6w2uSu1KBtPsMAoGCCqGSM49BAMDA2gAMGUCMH8liWJfMui6vXXBhjDgY4MwslmN/TJxVe/83WrFomwmNf056y1X48F9c4m3a3ozXAIxAKjRay5/aj/jsKKGIkmQatjI8uupHr/+CxFvaJWmpYqNkLDGRU+9orzh5hI2RrcuaQ==',
      ],
    },
    {
      uri: 'https://fulcio.sigstore.dev',
      validFor: {
        start: '2022-04-13T20:06:15.000Z',
      },
      certChain: [
        'MIICGjCCAaGgAwIBAgIUALnViVfnU0brJasmRkHrn/UnfaQwCgYIKoZIzj0EAwMwKjEVMBMGA1UEChMMc2lnc3RvcmUuZGV2MREwDwYDVQQDEwhzaWdzdG9yZTAeFw0yMjA0MTMyMDA2MTVaFw0zMTEwMDUxMzU2NThaMDcxFTATBgNVBAoTDHNpZ3N0b3JlLmRldjEeMBwGA1UEAxMVc2lnc3RvcmUtaW50ZXJtZWRpYXRlMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAE8RVS/ysH+NOvuDZyPIZtilgUF9NlarYpAd9HP1vBBH1U5CV77LSS7s0ZiH4nE7Hv7ptS6LvvR/STk798LVgMzLlJ4HeIfF3tHSaexLcYpSASr1kS0N/RgBJz/9jWCiXno3sweTAOBgNVHQ8BAf8EBAMCAQYwEwYDVR0lBAwwCgYIKwYBBQUHAwMwEgYDVR0TAQH/BAgwBgEB/wIBADAdBgNVHQ4EFgQU39Ppz1YkEZb5qNjpKFWixi4YZD8wHwYDVR0jBBgwFoAUWMAeX5FFpWapesyQoZMi0CrFxfowCgYIKoZIzj0EAwMDZwAwZAIwPCsQK4DYiZYDPIaDi5HFKnfxXx6ASSVmERfsynYBiX2X6SJRnZU84/9DZdnFvvxmAjBOt6QpBlc4J/0DxvkTCqpclvziL6BCCPnjdlIB3Pu3BxsPmygUY7Ii2zbdCdliiow=',
        'MIIB9zCCAXygAwIBAgIUALZNAPFdxHPwjeDloDwyYChAO/4wCgYIKoZIzj0EAwMwKjEVMBMGA1UEChMMc2lnc3RvcmUuZGV2MREwDwYDVQQDEwhzaWdzdG9yZTAeFw0yMTEwMDcxMzU2NTlaFw0zMTEwMDUxMzU2NThaMCoxFTATBgNVBAoTDHNpZ3N0b3JlLmRldjERMA8GA1UEAxMIc2lnc3RvcmUwdjAQBgcqhkjOPQIBBgUrgQQAIgNiAAT7XeFT4rb3PQGwS4IajtLk3/OlnpgangaBclYpsYBr5i+4ynB07ceb3LP0OIOZdxexX69c5iVuyJRQ+Hz05yi+UF3uBWAlHpiS5sh0+H2GHE7SXrk1EC5m1Tr19L9gg92jYzBhMA4GA1UdDwEB/wQEAwIBBjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQWBBRYwB5fkUWlZql6zJChkyLQKsXF+jAfBgNVHSMEGDAWgBRYwB5fkUWlZql6zJChkyLQKsXF+jAKBggqhkjOPQQDAwNpADBmAjEAj1nHeXZp+13NWBNa+EDsDP8G1WWg1tCMWP/WHPqpaVo0jhsweNFZgSs0eE7wYI4qAjEA2WB9ot98sIkoF3vZYdd3/VtWB5b9TNMea7Ix/stJ5TfcLLeABLE4BNJOsQ4vnBHJ',
      ],
    },
  ],
  tlogs: [
    {
      baseUrl: 'https://rekor.sigstore.dev',
      logId: 'wNI9atQGlz+VWfO6LRygH4QUfY/8W4RFwiT5i5WRgB0=',
      publicKey:
        'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2G2Y+2tabdTV5BcGiBIx0a9fAFwrkBbmLSGtks4L3qX6yYY0zufBnhC8Ur/iy55GhWP/9A/bY2LhC30M9+RYtw==',
      validFor: {
        start: '2021-01-12T11:53:27.000Z',
      },
    },
  ],
};

const IN_TOTO_PAYLOAD_TYPE = 'application/vnd.in-toto+json';
const IN_TOTO_STATEMENT_TYPE = 'https://in-toto.io/Statement/v1';
const SLSA_PROVENANCE_V1_TYPE = 'https://slsa.dev/provenance/v1';
const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const PUBLISH_WORKFLOW_PATH = '.github/workflows/publish.yml';

const OID_EC_PUBLIC_KEY = '1.2.840.10045.2.1';
const OID_PRIME256V1 = '1.2.840.10045.3.1.7';
const OID_SECP384R1 = '1.3.132.0.34';
const OID_ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2';
const OID_ECDSA_WITH_SHA384 = '1.2.840.10045.4.3.3';
const OID_ECDSA_WITH_SHA512 = '1.2.840.10045.4.3.4';

const OID_EXT_SUBJECT_KEY_ID = '2.5.29.14';
const OID_EXT_KEY_USAGE = '2.5.29.15';
const OID_EXT_SUBJECT_ALT_NAME = '2.5.29.17';
const OID_EXT_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_EXT_AUTHORITY_KEY_ID = '2.5.29.35';
const OID_EXT_EXTENDED_KEY_USAGE = '2.5.29.37';
const OID_EKU_CODE_SIGNING = '1.3.6.1.5.5.7.3.3';
const OID_FULCIO_ISSUER_V1 = '1.3.6.1.4.1.57264.1.1';
const OID_FULCIO_GITHUB_WORKFLOW_REPO = '1.3.6.1.4.1.57264.1.5';
const OID_FULCIO_ISSUER_V2 = '1.3.6.1.4.1.57264.1.8';
const OID_FULCIO_SOURCE_REPO_URI = '1.3.6.1.4.1.57264.1.12';

const MAX_ASN1_DEPTH = 32;

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF8_ENCODER = new TextEncoder();

interface EcCurveSpec {
  readonly namedCurve: 'P-256' | 'P-384';
  readonly defaultHash: 'SHA-256' | 'SHA-384';
  readonly coordBytes: number;
}

const EC_CURVE_BY_OID: Readonly<Record<string, EcCurveSpec>> = {
  [OID_PRIME256V1]: { namedCurve: 'P-256', defaultHash: 'SHA-256', coordBytes: 32 },
  [OID_SECP384R1]: { namedCurve: 'P-384', defaultHash: 'SHA-384', coordBytes: 48 },
};

const ECDSA_HASH_BY_OID: Readonly<Record<string, 'SHA-256' | 'SHA-384' | 'SHA-512'>> = {
  [OID_ECDSA_WITH_SHA256]: 'SHA-256',
  [OID_ECDSA_WITH_SHA384]: 'SHA-384',
  [OID_ECDSA_WITH_SHA512]: 'SHA-512',
};

interface Asn1Node {
  readonly tag: number;
  readonly start: number;
  readonly headerLength: number;
  readonly contentStart: number;
  readonly contentLength: number;
  readonly end: number;
  readonly bytes: Uint8Array;
  readonly children: readonly Asn1Node[];
}

interface ParsedX509Cert {
  readonly raw: Uint8Array;
  readonly tbsBytes: Uint8Array;
  readonly signatureAlgorithmOid: string;
  readonly signatureDer: Uint8Array;
  readonly issuerRaw: Uint8Array;
  readonly subjectRaw: Uint8Array;
  readonly notBefore: Date;
  readonly notAfter: Date;
  readonly spkiRaw: Uint8Array;
  readonly curve: EcCurveSpec;
  readonly isCA: boolean;
  readonly pathLenConstraint: number | undefined;
  readonly digitalSignature: boolean | undefined;
  readonly keyCertSign: boolean | undefined;
  readonly hasCodeSigningEku: boolean;
  readonly subjectKeyId: Uint8Array | undefined;
  readonly authorityKeyId: Uint8Array | undefined;
  readonly sanUris: readonly string[];
  readonly fulcioIssuer: string | undefined;
  readonly fulcioSourceRepoUri: string | undefined;
  readonly fulcioGithubWorkflowRepo: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= (a[i] as number) ^ (b[i] as number);
  }
  return diff === 0;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array | null {
  const trimmed = hex.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.length % 2 !== 0 || !/^[0-9a-f]+$/.test(trimmed)) {
    return null;
  }
  const out = new Uint8Array(trimmed.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function decodeBase64Strict(input: string): Uint8Array | null {
  if (typeof input !== 'string' || input.length === 0 || input.length % 4 !== 0) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(input)) {
    return null;
  }
  try {
    const binary = atob(input);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function sha256Bytes(...chunks: readonly Uint8Array[]): Promise<Uint8Array> {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const digest = await crypto.subtle.digest('SHA-256', merged.buffer);
  return new Uint8Array(digest);
}

function parseNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function parseNonNegativeBigInt(value: unknown): bigint | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }
  return null;
}

function isWithinTimeRange(targetDate: Date, range: SigstoreTimeRange | undefined): boolean {
  const ts = targetDate.getTime();
  if (Number.isNaN(ts)) {
    return false;
  }
  if (range?.start) {
    const startMs = Date.parse(range.start);
    if (Number.isNaN(startMs) || ts < startMs) {
      return false;
    }
  }
  if (range?.end) {
    const endMs = Date.parse(range.end);
    if (Number.isNaN(endMs) || ts > endMs) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Minimal strict ASN.1 DER parser
// ---------------------------------------------------------------------------

function parseAsn1Element(buf: Uint8Array, offset: number, limit: number, depth = 0): Asn1Node | null {
  if (depth > MAX_ASN1_DEPTH || offset >= limit) {
    return null;
  }
  const tag = buf[offset] as number;
  // Reject high-tag-number form (not needed for X.509 / ECDSA DER)
  if ((tag & 0x1f) === 0x1f) {
    return null;
  }
  if (offset + 1 >= limit) {
    return null;
  }
  const lenByte = buf[offset + 1] as number;
  let contentLength = 0;
  let headerLength = 2;
  if ((lenByte & 0x80) === 0) {
    contentLength = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    // Reject indefinite length (numOctets === 0) and lengths > 4 octets
    if (numOctets === 0 || numOctets > 4 || offset + 2 + numOctets > limit) {
      return null;
    }
    // Reject non-minimal long-form length with a leading 0x00 byte
    if ((buf[offset + 2] as number) === 0x00) {
      return null;
    }
    headerLength = 2 + numOctets;
    for (let i = 0; i < numOctets; i++) {
      contentLength = contentLength * 256 + (buf[offset + 2 + i] as number);
    }
    if (contentLength < 128 || !Number.isSafeInteger(contentLength)) {
      return null; // Non-canonical DER length
    }
  }
  const contentStart = offset + headerLength;
  const end = contentStart + contentLength;
  if (end > limit) {
    return null;
  }

  const isConstructed = (tag & 0x20) !== 0;
  const children: Asn1Node[] = [];
  if (isConstructed) {
    let cursor = contentStart;
    while (cursor < end) {
      const child = parseAsn1Element(buf, cursor, end, depth + 1);
      if (!child) {
        return null;
      }
      children.push(child);
      cursor = child.end;
    }
  }

  return {
    tag,
    start: offset,
    headerLength,
    contentStart,
    contentLength,
    end,
    bytes: buf.subarray(contentStart, end),
    children,
  };
}

function parseAsn1Exact(buf: Uint8Array): Asn1Node | null {
  const node = parseAsn1Element(buf, 0, buf.byteLength, 0);
  if (!node || node.end !== buf.byteLength) {
    return null;
  }
  return node;
}

function decodeOid(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0) {
    return null;
  }
  const first = bytes[0] as number;
  const arcs: number[] = [Math.floor(first / 40), first % 40];
  let value = 0;
  let inArc = false;
  for (let i = 1; i < bytes.byteLength; i++) {
    const b = bytes[i] as number;
    if (!inArc && b === 0x80) {
      return null; // Non-minimal base-128 encoding
    }
    inArc = true;
    value = value * 128 + (b & 0x7f);
    if (!Number.isSafeInteger(value)) {
      return null;
    }
    if ((b & 0x80) === 0) {
      arcs.push(value);
      value = 0;
      inArc = false;
    }
  }
  if (inArc) {
    return null;
  }
  return arcs.join('.');
}

function decodeSmallNonNegativeInteger(node: Asn1Node): number | null {
  if (node.tag !== 0x02 || node.bytes.byteLength === 0 || node.bytes.byteLength > 4) {
    return null;
  }
  const firstByte = node.bytes[0] as number;
  if ((firstByte & 0x80) !== 0) {
    return null; // Negative
  }
  if (firstByte === 0x00 && node.bytes.byteLength > 1 && ((node.bytes[1] as number) & 0x80) === 0) {
    return null; // Non-minimal DER integer encoding
  }
  let val = 0;
  for (let i = 0; i < node.bytes.byteLength; i++) {
    val = val * 256 + (node.bytes[i] as number);
  }
  return val;
}

function parseAsn1Time(node: Asn1Node): Date | null {
  let raw: string;
  try {
    raw = UTF8_DECODER.decode(node.bytes);
  } catch {
    return null;
  }
  if (node.tag === 0x17) {
    // UTCTime: YYMMDDHHMMSSZ
    const match = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(raw);
    if (!match) {
      return null;
    }
    const yy = Number(match[1]);
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    const ms = Date.UTC(
      year,
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6])
    );
    return Number.isNaN(ms) ? null : new Date(ms);
  }
  if (node.tag === 0x18) {
    // GeneralizedTime: YYYYMMDDHHMMSSZ
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(raw);
    if (!match) {
      return null;
    }
    const ms = Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6])
    );
    return Number.isNaN(ms) ? null : new Date(ms);
  }
  return null;
}

function decodeDerUtf8OrRawString(extValueBytes: Uint8Array, expectDerString: boolean): string | undefined {
  if (expectDerString) {
    const inner = parseAsn1Exact(extValueBytes);
    if (!inner || (inner.tag !== 0x0c && inner.tag !== 0x16 && inner.tag !== 0x13)) {
      return undefined;
    }
    try {
      return UTF8_DECODER.decode(inner.bytes);
    } catch {
      return undefined;
    }
  }
  try {
    return UTF8_DECODER.decode(extValueBytes);
  } catch {
    return undefined;
  }
}

function parseSpkiCurve(spkiNode: Asn1Node): EcCurveSpec | null {
  if (spkiNode.tag !== 0x30 || spkiNode.children.length < 2) {
    return null;
  }
  const algId = spkiNode.children[0];
  if (algId?.tag !== 0x30 || algId.children.length < 2) {
    return null;
  }
  const algOidNode = algId.children[0];
  const paramOidNode = algId.children[1];
  if (algOidNode?.tag !== 0x06 || paramOidNode?.tag !== 0x06) {
    return null;
  }
  const algOid = decodeOid(algOidNode.bytes);
  const curveOid = decodeOid(paramOidNode.bytes);
  if (algOid !== OID_EC_PUBLIC_KEY || !curveOid) {
    return null;
  }
  return EC_CURVE_BY_OID[curveOid] ?? null;
}

function parseX509Certificate(raw: Uint8Array): ParsedX509Cert | null {
  const certSeq = parseAsn1Exact(raw);
  if (certSeq?.tag !== 0x30 || certSeq.children.length !== 3) {
    return null;
  }
  const tbs = certSeq.children[0];
  const sigAlgSeq = certSeq.children[1];
  const sigBitString = certSeq.children[2];
  if (tbs?.tag !== 0x30 || sigAlgSeq?.tag !== 0x30 || sigBitString?.tag !== 0x03) {
    return null;
  }
  const sigAlgOidNode = sigAlgSeq.children[0];
  if (sigAlgOidNode?.tag !== 0x06) {
    return null;
  }
  const signatureAlgorithmOid = decodeOid(sigAlgOidNode.bytes);
  if (!signatureAlgorithmOid) {
    return null;
  }
  if (sigBitString.bytes.byteLength < 2 || (sigBitString.bytes[0] as number) !== 0x00) {
    return null;
  }
  const signatureDer = sigBitString.bytes.subarray(1);

  // TBSCertificate fields: optional [0] version, serialNumber, signature, issuer, validity, subject, subjectPublicKeyInfo, optional extensions [3]
  let idx = 0;
  const firstChild = tbs.children[0];
  if (firstChild && firstChild.tag === 0xa0) {
    idx = 1;
  }
  const issuerNode = tbs.children[idx + 2];
  const validityNode = tbs.children[idx + 3];
  const subjectNode = tbs.children[idx + 4];
  const spkiNode = tbs.children[idx + 5];
  if (!issuerNode || !validityNode || !subjectNode || !spkiNode) {
    return null;
  }
  if (validityNode.tag !== 0x30 || validityNode.children.length !== 2) {
    return null;
  }
  const notBeforeNode = validityNode.children[0];
  const notAfterNode = validityNode.children[1];
  if (!notBeforeNode || !notAfterNode) {
    return null;
  }
  const notBefore = parseAsn1Time(notBeforeNode);
  const notAfter = parseAsn1Time(notAfterNode);
  if (!notBefore || !notAfter) {
    return null;
  }

  const curve = parseSpkiCurve(spkiNode);
  if (!curve) {
    return null;
  }

  let isCA = false;
  let pathLenConstraint: number | undefined;
  let digitalSignature: boolean | undefined;
  let keyCertSign: boolean | undefined;
  let hasCodeSigningEku = false;
  let subjectKeyId: Uint8Array | undefined;
  let authorityKeyId: Uint8Array | undefined;
  const sanUris: string[] = [];
  let fulcioIssuerV1: string | undefined;
  let fulcioIssuerV2: string | undefined;
  let fulcioSourceRepoUri: string | undefined;
  let fulcioGithubWorkflowRepo: string | undefined;

  const extensionsWrapper = tbs.children.slice(idx + 6).find((child) => child.tag === 0xa3);
  const extensionsSeq = extensionsWrapper?.children[0];
  if (extensionsSeq && extensionsSeq.tag === 0x30) {
    for (const extNode of extensionsSeq.children) {
      if (extNode.tag !== 0x30 || extNode.children.length < 2 || extNode.children.length > 3) {
        return null;
      }
      const extOidNode = extNode.children[0];
      const extValueNode = extNode.children[extNode.children.length - 1];
      if (extOidNode?.tag !== 0x06 || extValueNode?.tag !== 0x04) {
        return null;
      }
      const oid = decodeOid(extOidNode.bytes);
      if (!oid) {
        return null;
      }

      if (oid === OID_EXT_BASIC_CONSTRAINTS) {
        const bcSeq = parseAsn1Exact(extValueNode.bytes);
        if (bcSeq?.tag !== 0x30) {
          return null;
        }
        const caBool = bcSeq.children[0];
        if (caBool && caBool.tag === 0x01 && caBool.bytes.byteLength === 1) {
          isCA = (caBool.bytes[0] as number) !== 0x00;
        }
        const pathLenNode = bcSeq.children[1];
        if (pathLenNode && pathLenNode.tag === 0x02) {
          const parsedPathLen = decodeSmallNonNegativeInteger(pathLenNode);
          if (parsedPathLen === null) {
            return null;
          }
          pathLenConstraint = parsedPathLen;
        }
      } else if (oid === OID_EXT_KEY_USAGE) {
        const kuBits = parseAsn1Exact(extValueNode.bytes);
        if (kuBits?.tag !== 0x03 || kuBits.bytes.byteLength < 2) {
          return null;
        }
        const unusedBits = kuBits.bytes[0] as number;
        if (unusedBits > 7) {
          return null;
        }
        const firstByte = kuBits.bytes[1] as number;
        // digitalSignature is bit 0 (0x80 in MSB-first bit string)
        digitalSignature = (firstByte & 0x80) !== 0;
        // keyCertSign is bit 5 (0x04 in MSB-first bit string)
        keyCertSign = (firstByte & 0x04) !== 0;
      } else if (oid === OID_EXT_EXTENDED_KEY_USAGE) {
        const ekuSeq = parseAsn1Exact(extValueNode.bytes);
        if (ekuSeq?.tag !== 0x30) {
          return null;
        }
        for (const ekuOidNode of ekuSeq.children) {
          if (ekuOidNode.tag !== 0x06) {
            return null;
          }
          if (decodeOid(ekuOidNode.bytes) === OID_EKU_CODE_SIGNING) {
            hasCodeSigningEku = true;
          }
        }
      } else if (oid === OID_EXT_SUBJECT_KEY_ID) {
        const skiNode = parseAsn1Exact(extValueNode.bytes);
        if (skiNode && skiNode.tag === 0x04) {
          subjectKeyId = skiNode.bytes;
        }
      } else if (oid === OID_EXT_AUTHORITY_KEY_ID) {
        const akiSeq = parseAsn1Exact(extValueNode.bytes);
        if (akiSeq && akiSeq.tag === 0x30) {
          const keyIdNode = akiSeq.children.find((c) => c.tag === 0x80);
          if (keyIdNode) {
            authorityKeyId = keyIdNode.bytes;
          }
        }
      } else if (oid === OID_EXT_SUBJECT_ALT_NAME) {
        const sanSeq = parseAsn1Exact(extValueNode.bytes);
        if (sanSeq && sanSeq.tag === 0x30) {
          for (const generalName of sanSeq.children) {
            if (generalName.tag === 0x86) {
              try {
                sanUris.push(UTF8_DECODER.decode(generalName.bytes));
              } catch {
                // Ignore malformed SAN entry
              }
            }
          }
        }
      } else if (oid === OID_FULCIO_ISSUER_V1) {
        fulcioIssuerV1 = decodeDerUtf8OrRawString(extValueNode.bytes, false);
      } else if (oid === OID_FULCIO_ISSUER_V2) {
        fulcioIssuerV2 = decodeDerUtf8OrRawString(extValueNode.bytes, true);
      } else if (oid === OID_FULCIO_SOURCE_REPO_URI) {
        fulcioSourceRepoUri = decodeDerUtf8OrRawString(extValueNode.bytes, true);
      } else if (oid === OID_FULCIO_GITHUB_WORKFLOW_REPO) {
        fulcioGithubWorkflowRepo = decodeDerUtf8OrRawString(extValueNode.bytes, false);
      }
    }
  }

  return {
    raw,
    tbsBytes: raw.subarray(tbs.start, tbs.end),
    signatureAlgorithmOid,
    signatureDer,
    issuerRaw: raw.subarray(issuerNode.start, issuerNode.end),
    subjectRaw: raw.subarray(subjectNode.start, subjectNode.end),
    notBefore,
    notAfter,
    spkiRaw: raw.subarray(spkiNode.start, spkiNode.end),
    curve,
    isCA,
    pathLenConstraint,
    digitalSignature,
    keyCertSign,
    hasCodeSigningEku,
    subjectKeyId,
    authorityKeyId,
    sanUris,
    fulcioIssuer: fulcioIssuerV2 ?? fulcioIssuerV1,
    fulcioSourceRepoUri,
    fulcioGithubWorkflowRepo,
  };
}

// ---------------------------------------------------------------------------
// ECDSA DER -> IEEE P1363 conversion and Web Crypto signature verification
// ---------------------------------------------------------------------------

function derIntegerToFixedBytes(node: Asn1Node, coordBytes: number): Uint8Array | null {
  if (node.tag !== 0x02 || node.bytes.byteLength === 0) {
    return null;
  }
  const bytes = node.bytes;
  // Must be strictly positive in ECDSA (r, s > 0)
  if (((bytes[0] as number) & 0x80) !== 0) {
    return null;
  }
  let start = 0;
  if ((bytes[0] as number) === 0x00) {
    if (bytes.byteLength === 1 || ((bytes[1] as number) & 0x80) === 0) {
      return null; // Zero or non-minimal leading zero
    }
    start = 1;
  }
  const unsigned = bytes.subarray(start);
  if (unsigned.byteLength === 0 || unsigned.byteLength > coordBytes) {
    return null;
  }
  const out = new Uint8Array(coordBytes);
  out.set(unsigned, coordBytes - unsigned.byteLength);
  return out;
}

function derEcdsaSigToP1363(derSig: Uint8Array, coordBytes: number): Uint8Array | null {
  const seq = parseAsn1Exact(derSig);
  if (seq?.tag !== 0x30 || seq.children.length !== 2) {
    return null;
  }
  const rNode = seq.children[0];
  const sNode = seq.children[1];
  if (!rNode || !sNode) {
    return null;
  }
  const r = derIntegerToFixedBytes(rNode, coordBytes);
  const s = derIntegerToFixedBytes(sNode, coordBytes);
  if (!r || !s) {
    return null;
  }
  const out = new Uint8Array(coordBytes * 2);
  out.set(r, 0);
  out.set(s, coordBytes);
  return out;
}

async function verifyEcdsaDerSignature(params: {
  readonly spkiRaw: Uint8Array;
  readonly curve: EcCurveSpec;
  readonly hash: 'SHA-256' | 'SHA-384' | 'SHA-512';
  readonly message: Uint8Array;
  readonly derSignature: Uint8Array;
}): Promise<boolean> {
  const p1363 = derEcdsaSigToP1363(params.derSignature, params.curve.coordBytes);
  if (!p1363) {
    return false;
  }
  try {
    const publicKey = await crypto.subtle.importKey(
      'spki',
      toArrayBuffer(params.spkiRaw),
      { name: 'ECDSA', namedCurve: params.curve.namedCurve },
      false,
      ['verify']
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: { name: params.hash } },
      publicKey,
      toArrayBuffer(p1363),
      toArrayBuffer(params.message)
    );
  } catch {
    return false;
  }
}

async function verifyCertificateSignature(cert: ParsedX509Cert, issuer: ParsedX509Cert): Promise<boolean> {
  const hash = ECDSA_HASH_BY_OID[cert.signatureAlgorithmOid];
  if (!hash) {
    return false;
  }
  return verifyEcdsaDerSignature({
    spkiRaw: issuer.spkiRaw,
    curve: issuer.curve,
    hash,
    message: cert.tbsBytes,
    derSignature: cert.signatureDer,
  });
}

// ---------------------------------------------------------------------------
// DSSEv1 Pre-Authentication Encoding (PAE)
// ---------------------------------------------------------------------------

/**
 * Computes DSSEv1 Pre-Authentication Encoding:
 * `DSSEv1 <len(type)> <type> <len(payload)> <payload>`
 */
export function buildDssePae(payloadType: string, payloadBytes: Uint8Array): Uint8Array {
  const typeBytes = UTF8_ENCODER.encode(payloadType);
  const prefix = UTF8_ENCODER.encode(
    `DSSEv1 ${typeBytes.byteLength} ${payloadType} ${payloadBytes.byteLength} `
  );
  const out = new Uint8Array(prefix.byteLength + payloadBytes.byteLength);
  out.set(prefix, 0);
  out.set(payloadBytes, prefix.byteLength);
  return out;
}

// ---------------------------------------------------------------------------
// X.509 Certificate Chain & Fulcio GitHub Actions Identity Verification
// ---------------------------------------------------------------------------

function isCertValidAt(cert: ParsedX509Cert, targetDate: Date): boolean {
  const ts = targetDate.getTime();
  return ts >= cert.notBefore.getTime() && ts <= cert.notAfter.getTime();
}

function isSelfIssued(cert: ParsedX509Cert): boolean {
  return bytesEqual(cert.subjectRaw, cert.issuerRaw);
}

async function verifyCertificateChainAgainstCa(params: {
  readonly leaf: ParsedX509Cert;
  readonly extraUntrusted: readonly ParsedX509Cert[];
  readonly caCerts: readonly ParsedX509Cert[];
  readonly targetDate: Date;
}): Promise<boolean> {
  const { leaf, extraUntrusted, caCerts, targetDate } = params;
  if (leaf.isCA || leaf.digitalSignature !== true || !leaf.hasCodeSigningEku) {
    return false;
  }
  if (!isCertValidAt(leaf, targetDate)) {
    return false;
  }
  if (caCerts.length === 0) {
    return false;
  }

  const allPool: ParsedX509Cert[] = [leaf, ...extraUntrusted, ...caCerts];
  const isTrustedCert = (candidate: ParsedX509Cert): boolean =>
    caCerts.some((trusted) => bytesEqual(trusted.raw, candidate.raw));

  // Build chain from leaf up to a self-signed trusted root (max depth 6)
  const visited = new Set<string>();
  const chain: ParsedX509Cert[] = [leaf];
  let current = leaf;

  while (chain.length <= 6) {
    const currentKey = bytesToHex(current.raw);
    if (visited.has(currentKey)) {
      return false;
    }
    visited.add(currentKey);

    if (isTrustedCert(current) && isSelfIssued(current)) {
      if (!(await verifyCertificateSignature(current, current))) {
        return false;
      }
      break;
    }

    let nextIssuer: ParsedX509Cert | null = null;
    for (const candidate of allPool) {
      if (bytesEqual(candidate.raw, current.raw)) {
        continue;
      }
      if (!bytesEqual(candidate.subjectRaw, current.issuerRaw)) {
        continue;
      }
      if (
        current.authorityKeyId &&
        candidate.subjectKeyId &&
        !bytesEqual(current.authorityKeyId, candidate.subjectKeyId)
      ) {
        continue;
      }
      if (!candidate.isCA || candidate.keyCertSign === false) {
        continue;
      }
      if (!isCertValidAt(candidate, targetDate)) {
        continue;
      }
      if (await verifyCertificateSignature(current, candidate)) {
        nextIssuer = candidate;
        break;
      }
    }

    if (!nextIssuer) {
      return false;
    }
    chain.push(nextIssuer);
    current = nextIssuer;
  }

  // Must terminate at a trusted root CA and have at least leaf + CA
  const root = chain[chain.length - 1];
  if (chain.length < 2 || !root || !isTrustedCert(root) || !isSelfIssued(root)) {
    return false;
  }

  // Verify BasicConstraints pathLenConstraint on all CA certificates in the chain
  for (let i = 1; i < chain.length; i++) {
    const ca = chain[i] as ParsedX509Cert;
    if (!ca.isCA) {
      return false;
    }
    if (ca.pathLenConstraint !== undefined && ca.pathLenConstraint < i - 1) {
      return false;
    }
  }

  return true;
}

async function verifyFulcioCertificateChain(params: {
  readonly leaf: ParsedX509Cert;
  readonly extraUntrusted: readonly ParsedX509Cert[];
  readonly trustedRoot: SigstoreTrustedRoot;
  readonly targetDate: Date;
}): Promise<boolean> {
  for (const ca of params.trustedRoot.certificateAuthorities) {
    if (!isWithinTimeRange(params.targetDate, ca.validFor)) {
      continue;
    }
    const parsedCaCerts: ParsedX509Cert[] = [];
    let allValid = true;
    for (const b64 of ca.certChain) {
      const der = decodeBase64Strict(b64);
      const parsed = der ? parseX509Certificate(der) : null;
      if (!parsed) {
        allValid = false;
        break;
      }
      parsedCaCerts.push(parsed);
    }
    if (!allValid || parsedCaCerts.length === 0) {
      continue;
    }
    if (
      await verifyCertificateChainAgainstCa({
        leaf: params.leaf,
        extraUntrusted: params.extraUntrusted,
        caCerts: parsedCaCerts,
        targetDate: params.targetDate,
      })
    ) {
      return true;
    }
  }
  return false;
}

function verifyFulcioGitHubIdentity(cert: ParsedX509Cert, releaseRepo: string): SigstoreVerificationResult {
  const normalizedRepo = releaseRepo.trim().toLowerCase();
  if (!normalizedRepo.includes('/')) {
    return {
      ok: false,
      detail: 'SLSA provenance verification requires a valid owner/repo release repository.',
    };
  }

  if (cert.fulcioIssuer !== GITHUB_OIDC_ISSUER) {
    return {
      ok: false,
      detail: `SLSA provenance certificate OIDC issuer "${cert.fulcioIssuer ?? 'missing'}" does not match GitHub Actions.`,
    };
  }

  const expectedTagSanPrefix = `https://github.com/${normalizedRepo}/${PUBLISH_WORKFLOW_PATH}@refs/tags/`;
  const expectedMainSan = `https://github.com/${normalizedRepo}/${PUBLISH_WORKFLOW_PATH}@refs/heads/main`;
  const hasValidSan = cert.sanUris.some((uri) => {
    const lower = uri.toLowerCase();
    return (
      lower === expectedMainSan ||
      (lower.startsWith(expectedTagSanPrefix) && lower.length > expectedTagSanPrefix.length)
    );
  });
  if (!hasValidSan) {
    return {
      ok: false,
      detail: `SLSA provenance certificate SAN does not match ${releaseRepo} publish workflow.`,
    };
  }

  const expectedRepoUri = `https://github.com/${normalizedRepo}`;
  if (
    cert.fulcioSourceRepoUri !== undefined &&
    cert.fulcioSourceRepoUri.trim().toLowerCase() !== expectedRepoUri
  ) {
    return {
      ok: false,
      detail: `SLSA provenance certificate source repository URI "${cert.fulcioSourceRepoUri}" does not match ${releaseRepo}.`,
    };
  }

  if (
    cert.fulcioGithubWorkflowRepo !== undefined &&
    cert.fulcioGithubWorkflowRepo.trim().toLowerCase() !== normalizedRepo
  ) {
    return {
      ok: false,
      detail: `SLSA provenance certificate workflow repository "${cert.fulcioGithubWorkflowRepo}" does not match ${releaseRepo}.`,
    };
  }

  return { ok: true, detail: 'Fulcio GitHub Actions identity verified.' };
}

// ---------------------------------------------------------------------------
// Rekor Transparency Log Verification (Body + RFC 6962 Merkle + Checkpoint + SET)
// ---------------------------------------------------------------------------

function verifyRekorBodyMatchesDsse(params: {
  readonly canonicalizedBodyBytes: Uint8Array;
  readonly expectedDsseSignature: Uint8Array;
  readonly expectedPayloadSha256Hex: string;
}): boolean {
  let bodyObj: unknown;
  try {
    bodyObj = JSON.parse(UTF8_DECODER.decode(params.canonicalizedBodyBytes));
  } catch {
    return false;
  }
  if (!isRecord(bodyObj)) {
    return false;
  }

  const kind = bodyObj['kind'];
  const apiVersion = bodyObj['apiVersion'];
  const spec = bodyObj['spec'];
  if (!isRecord(spec)) {
    return false;
  }

  if (kind === 'dsse' && apiVersion === '0.0.1') {
    const signatures = spec['signatures'];
    if (!Array.isArray(signatures) || signatures.length !== 1) {
      return false;
    }
    const firstSig = signatures[0];
    if (!isRecord(firstSig) || typeof firstSig['signature'] !== 'string') {
      return false;
    }
    const tlogSigBytes = decodeBase64Strict(firstSig['signature']);
    if (!tlogSigBytes || !bytesEqual(tlogSigBytes, params.expectedDsseSignature)) {
      return false;
    }
    const payloadHash = spec['payloadHash'];
    if (
      !isRecord(payloadHash) ||
      typeof payloadHash['algorithm'] !== 'string' ||
      payloadHash['algorithm'].trim().toLowerCase() !== 'sha256' ||
      typeof payloadHash['value'] !== 'string'
    ) {
      return false;
    }
    return payloadHash['value'].trim().toLowerCase() === params.expectedPayloadSha256Hex;
  }

  if (kind === 'intoto' && apiVersion === '0.0.2') {
    const content = spec['content'];
    if (!isRecord(content)) {
      return false;
    }
    const envelope = content['envelope'];
    if (
      !isRecord(envelope) ||
      !Array.isArray(envelope['signatures']) ||
      envelope['signatures'].length !== 1
    ) {
      return false;
    }
    const firstSig = envelope['signatures'][0];
    if (!isRecord(firstSig) || typeof firstSig['sig'] !== 'string') {
      return false;
    }
    // Rekor intoto v0.0.2 double-base64-encodes the DSSE signature
    const onceDecoded = decodeBase64Strict(firstSig['sig']);
    if (!onceDecoded) {
      return false;
    }
    let innerB64: string;
    try {
      innerB64 = UTF8_DECODER.decode(onceDecoded);
    } catch {
      return false;
    }
    const tlogSigBytes = decodeBase64Strict(innerB64);
    if (!tlogSigBytes || !bytesEqual(tlogSigBytes, params.expectedDsseSignature)) {
      return false;
    }
    const payloadHash = content['payloadHash'];
    if (
      !isRecord(payloadHash) ||
      typeof payloadHash['algorithm'] !== 'string' ||
      payloadHash['algorithm'].trim().toLowerCase() !== 'sha256' ||
      typeof payloadHash['value'] !== 'string'
    ) {
      return false;
    }
    return payloadHash['value'].trim().toLowerCase() === params.expectedPayloadSha256Hex;
  }

  return false;
}

function bitLengthBigInt(n: bigint): number {
  if (n === 0n) {
    return 0;
  }
  return n.toString(2).length;
}

function onesCountBigInt(n: bigint): number {
  let count = 0;
  let v = n;
  while (v > 0n) {
    if ((v & 1n) === 1n) {
      count++;
    }
    v >>= 1n;
  }
  return count;
}

async function verifyMerkleInclusionProof(params: {
  readonly canonicalizedBodyBytes: Uint8Array;
  readonly logIndex: bigint;
  readonly treeSize: bigint;
  readonly rootHash: Uint8Array;
  readonly hashes: readonly Uint8Array[];
}): Promise<boolean> {
  const { canonicalizedBodyBytes, logIndex, treeSize, rootHash, hashes } = params;
  if (logIndex < 0n || treeSize <= 0n || logIndex >= treeSize) {
    return false;
  }

  const inner = bitLengthBigInt(logIndex ^ (treeSize - 1n));
  const border = onesCountBigInt(logIndex >> BigInt(inner));
  if (hashes.length !== inner + border) {
    return false;
  }

  const leafPrefix = new Uint8Array([0x00]);
  const nodePrefix = new Uint8Array([0x01]);
  let acc = await sha256Bytes(leafPrefix, canonicalizedBodyBytes);

  for (let i = 0; i < inner; i++) {
    const sibling = hashes[i] as Uint8Array;
    if (((logIndex >> BigInt(i)) & 1n) === 1n) {
      acc = await sha256Bytes(nodePrefix, sibling, acc);
    } else {
      acc = await sha256Bytes(nodePrefix, acc, sibling);
    }
  }
  for (let i = inner; i < hashes.length; i++) {
    const sibling = hashes[i] as Uint8Array;
    acc = await sha256Bytes(nodePrefix, sibling, acc);
  }

  return bytesEqual(acc, rootHash);
}

interface ParsedTlogAuthority {
  readonly logIdBytes: Uint8Array;
  readonly spkiRaw: Uint8Array;
  readonly curve: EcCurveSpec;
  readonly validFor: SigstoreTimeRange | undefined;
}

function parseTrustedTlogs(trustedRoot: SigstoreTrustedRoot): readonly ParsedTlogAuthority[] {
  const parsed: ParsedTlogAuthority[] = [];
  for (const tlog of trustedRoot.tlogs) {
    const logIdBytes = decodeBase64Strict(tlog.logId);
    const spkiRaw = decodeBase64Strict(tlog.publicKey);
    const spkiNode = spkiRaw ? parseAsn1Exact(spkiRaw) : null;
    const curve = spkiNode ? parseSpkiCurve(spkiNode) : null;
    if (logIdBytes && spkiRaw && curve) {
      parsed.push({ logIdBytes, spkiRaw, curve, validFor: tlog.validFor });
    }
  }
  return parsed;
}

async function verifyCheckpointEnvelope(params: {
  readonly envelope: string;
  readonly expectedRootHash: Uint8Array;
  readonly expectedTreeSize: bigint;
  readonly validTlogs: readonly ParsedTlogAuthority[];
}): Promise<boolean> {
  const { envelope, expectedRootHash, expectedTreeSize, validTlogs } = params;
  const separatorIdx = envelope.indexOf('\n\n');
  if (separatorIdx === -1) {
    return false;
  }
  const noteText = envelope.slice(0, separatorIdx + 1);
  const sigSection = envelope.slice(separatorIdx + 2);

  const noteLines = noteText.trimEnd().split('\n');
  if (noteLines.length < 3) {
    return false;
  }
  const checkpointTreeSize = parseNonNegativeBigInt(noteLines[1]);
  const checkpointRootHash = typeof noteLines[2] === 'string' ? decodeBase64Strict(noteLines[2]) : null;
  if (
    checkpointTreeSize === null ||
    checkpointTreeSize !== expectedTreeSize ||
    !checkpointRootHash ||
    !bytesEqual(checkpointRootHash, expectedRootHash)
  ) {
    return false;
  }

  const sigLines = sigSection
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (sigLines.length === 0) {
    return false;
  }

  const noteBytes = UTF8_ENCODER.encode(noteText);
  let verifiedCount = 0;

  for (const line of sigLines) {
    if (!line.startsWith('\u2014 ')) {
      return false;
    }
    const rest = line.slice(2);
    const spaceIdx = rest.indexOf(' ');
    if (spaceIdx <= 0 || spaceIdx === rest.length - 1 || rest.indexOf(' ', spaceIdx + 1) !== -1) {
      return false;
    }
    const sigB64 = rest.slice(spaceIdx + 1);
    const sigRaw = decodeBase64Strict(sigB64);
    if (!sigRaw || sigRaw.byteLength < 5) {
      return false;
    }
    const keyHint = sigRaw.subarray(0, 4);
    const sigDer = sigRaw.subarray(4);

    const matchingTlogs = validTlogs.filter(
      (tlog) => tlog.logIdBytes.byteLength >= 4 && bytesEqual(tlog.logIdBytes.subarray(0, 4), keyHint)
    );
    // Witnessed C2SP checkpoints include additional witness cosignature lines whose key hints
    // do not match the Rekor transparency log key; ignore those and require >= 1 trusted Rekor sig.
    if (matchingTlogs.length === 0) {
      continue;
    }
    let lineVerified = false;
    for (const matchingTlog of matchingTlogs) {
      const sigOk = await verifyEcdsaDerSignature({
        spkiRaw: matchingTlog.spkiRaw,
        curve: matchingTlog.curve,
        hash: matchingTlog.curve.defaultHash,
        message: noteBytes,
        derSignature: sigDer,
      });
      if (sigOk) {
        lineVerified = true;
        break;
      }
    }
    if (!lineVerified) {
      return false;
    }
    verifiedCount++;
  }

  return verifiedCount > 0;
}

async function verifyTlogEntry(params: {
  readonly entry: Record<string, unknown>;
  readonly expectedDsseSignature: Uint8Array;
  readonly expectedPayloadSha256Hex: string;
  readonly trustedTlogs: readonly ParsedTlogAuthority[];
}): Promise<
  { readonly ok: true; readonly integratedDate: Date } | { readonly ok: false; readonly detail: string }
> {
  const { entry, expectedDsseSignature, expectedPayloadSha256Hex, trustedTlogs } = params;

  const integratedTimeSec = parseNonNegativeInt(entry['integratedTime']);
  if (integratedTimeSec === null || integratedTimeSec === 0) {
    return { ok: false, detail: 'SLSA provenance Rekor entry is missing a valid integratedTime.' };
  }
  const integratedDate = new Date(integratedTimeSec * 1000);

  const logIndexNum = parseNonNegativeInt(entry['logIndex']);
  if (logIndexNum === null) {
    return { ok: false, detail: 'SLSA provenance Rekor entry is missing a valid logIndex.' };
  }

  const logIdObj = entry['logId'];
  const logIdKeyIdB64 =
    isRecord(logIdObj) && typeof logIdObj['keyId'] === 'string' ? logIdObj['keyId'] : null;
  const logIdBytes = logIdKeyIdB64 ? decodeBase64Strict(logIdKeyIdB64) : null;
  if (!logIdBytes) {
    return { ok: false, detail: 'SLSA provenance Rekor entry is missing a valid logId.' };
  }

  const matchingTlogs = trustedTlogs.filter(
    (tlog) => bytesEqual(tlog.logIdBytes, logIdBytes) && isWithinTimeRange(integratedDate, tlog.validFor)
  );
  if (matchingTlogs.length === 0) {
    return { ok: false, detail: 'SLSA provenance Rekor entry logId is not in the trusted root.' };
  }

  const canonicalizedBodyB64 =
    typeof entry['canonicalizedBody'] === 'string' ? entry['canonicalizedBody'] : null;
  const canonicalizedBodyBytes = canonicalizedBodyB64 ? decodeBase64Strict(canonicalizedBodyB64) : null;
  if (!canonicalizedBodyB64 || !canonicalizedBodyBytes) {
    return { ok: false, detail: 'SLSA provenance Rekor entry is missing canonicalizedBody.' };
  }

  if (
    !verifyRekorBodyMatchesDsse({
      canonicalizedBodyBytes,
      expectedDsseSignature,
      expectedPayloadSha256Hex,
    })
  ) {
    return { ok: false, detail: 'SLSA provenance Rekor entry body does not match the DSSE envelope.' };
  }

  const inclusionProof = entry['inclusionProof'];
  const inclusionPromise = entry['inclusionPromise'];

  // Require a cryptographically verified Rekor SET (inclusionPromise) before trusting integratedTime
  // to bound short-lived Fulcio certificate validity.
  if (inclusionPromise === undefined || inclusionPromise === null) {
    return {
      ok: false,
      detail:
        'SLSA provenance Rekor entry is missing inclusionPromise (Signed Entry Timestamp required to authenticate integratedTime).',
    };
  }
  if (!isRecord(inclusionPromise) || typeof inclusionPromise['signedEntryTimestamp'] !== 'string') {
    return { ok: false, detail: 'SLSA provenance Rekor inclusionPromise is malformed.' };
  }
  const setBytes = decodeBase64Strict(inclusionPromise['signedEntryTimestamp']);
  if (!setBytes) {
    return { ok: false, detail: 'SLSA provenance Rekor Signed Entry Timestamp is not valid base64.' };
  }
  // RFC 8785 canonical JSON for Rekor SET: keys sorted alphabetically, no whitespace
  const setPayloadJson = JSON.stringify({
    body: canonicalizedBodyB64,
    integratedTime: integratedTimeSec,
    logID: bytesToHex(logIdBytes),
    logIndex: logIndexNum,
  });
  const setPayloadBytes = UTF8_ENCODER.encode(setPayloadJson);

  let setVerified = false;
  for (const tlog of matchingTlogs) {
    if (
      await verifyEcdsaDerSignature({
        spkiRaw: tlog.spkiRaw,
        curve: tlog.curve,
        hash: tlog.curve.defaultHash,
        message: setPayloadBytes,
        derSignature: setBytes,
      })
    ) {
      setVerified = true;
      break;
    }
  }
  if (!setVerified) {
    return {
      ok: false,
      detail: 'SLSA provenance Rekor Signed Entry Timestamp signature verification failed.',
    };
  }

  if (inclusionProof !== undefined && inclusionProof !== null) {
    if (!isRecord(inclusionProof)) {
      return { ok: false, detail: 'SLSA provenance Rekor inclusionProof is malformed.' };
    }
    const proofLogIndex = parseNonNegativeBigInt(inclusionProof['logIndex']);
    const treeSize = parseNonNegativeBigInt(inclusionProof['treeSize']);
    const rootHashBytes =
      typeof inclusionProof['rootHash'] === 'string' ? decodeBase64Strict(inclusionProof['rootHash']) : null;
    const rawHashes = inclusionProof['hashes'];
    const checkpointObj = inclusionProof['checkpoint'];
    const checkpointEnvelope =
      isRecord(checkpointObj) && typeof checkpointObj['envelope'] === 'string'
        ? checkpointObj['envelope']
        : null;

    if (
      proofLogIndex === null ||
      proofLogIndex !== BigInt(logIndexNum) ||
      treeSize === null ||
      !rootHashBytes ||
      !Array.isArray(rawHashes) ||
      !checkpointEnvelope
    ) {
      return { ok: false, detail: 'SLSA provenance Rekor inclusionProof is missing required fields.' };
    }

    const decodedHashes: Uint8Array[] = [];
    for (const h of rawHashes) {
      const bytes = typeof h === 'string' ? decodeBase64Strict(h) : null;
      if (!bytes) {
        return { ok: false, detail: 'SLSA provenance Rekor inclusionProof contains invalid hash bytes.' };
      }
      decodedHashes.push(bytes);
    }

    const merkleOk = await verifyMerkleInclusionProof({
      canonicalizedBodyBytes,
      logIndex: proofLogIndex,
      treeSize,
      rootHash: rootHashBytes,
      hashes: decodedHashes,
    });
    if (!merkleOk) {
      return { ok: false, detail: 'SLSA provenance Rekor Merkle inclusion proof verification failed.' };
    }

    const checkpointOk = await verifyCheckpointEnvelope({
      envelope: checkpointEnvelope,
      expectedRootHash: rootHashBytes,
      expectedTreeSize: treeSize,
      validTlogs: matchingTlogs,
    });
    if (!checkpointOk) {
      return { ok: false, detail: 'SLSA provenance Rekor checkpoint signature verification failed.' };
    }
  }

  return { ok: true, integratedDate };
}

// ---------------------------------------------------------------------------
// Single Sigstore Bundle Line & Multi-Line JSONL Verification
// ---------------------------------------------------------------------------

function extractCertificatesFromVerificationMaterial(
  verificationMaterial: Record<string, unknown>
): { readonly leaf: ParsedX509Cert; readonly extraUntrusted: readonly ParsedX509Cert[] } | null {
  const rawCerts: Uint8Array[] = [];

  // Sigstore bundle v0.3: verificationMaterial.certificate.rawBytes
  const singleCert = verificationMaterial['certificate'];
  if (isRecord(singleCert) && typeof singleCert['rawBytes'] === 'string') {
    const der = decodeBase64Strict(singleCert['rawBytes']);
    if (!der) {
      return null;
    }
    rawCerts.push(der);
  }

  // Sigstore bundle v0.1 / v0.2: verificationMaterial.x509CertificateChain.certificates[].rawBytes
  const certChain = verificationMaterial['x509CertificateChain'];
  if (rawCerts.length === 0 && isRecord(certChain) && Array.isArray(certChain['certificates'])) {
    for (const item of certChain['certificates']) {
      if (!isRecord(item) || typeof item['rawBytes'] !== 'string') {
        return null;
      }
      const der = decodeBase64Strict(item['rawBytes']);
      if (!der) {
        return null;
      }
      rawCerts.push(der);
    }
  }

  if (rawCerts.length === 0) {
    return null;
  }

  const parsed: ParsedX509Cert[] = [];
  for (const der of rawCerts) {
    const cert = parseX509Certificate(der);
    if (!cert) {
      return null;
    }
    parsed.push(cert);
  }

  const leaf = parsed[0];
  if (!leaf) {
    return null;
  }
  return { leaf, extraUntrusted: parsed.slice(1) };
}

async function verifySigstoreBundleRecord(params: {
  readonly record: Record<string, unknown>;
  readonly expectedSha256: string;
  readonly releaseRepo: string;
  readonly trustedRoot: SigstoreTrustedRoot;
  readonly trustedTlogs: readonly ParsedTlogAuthority[];
}): Promise<SigstoreVerificationResult> {
  const { record, expectedSha256, releaseRepo, trustedRoot, trustedTlogs } = params;

  const dsseEnvelope = record['dsseEnvelope'];
  if (!isRecord(dsseEnvelope)) {
    return { ok: false, detail: 'SLSA provenance bundle is missing a valid dsseEnvelope.' };
  }
  const verificationMaterial = record['verificationMaterial'];
  if (!isRecord(verificationMaterial)) {
    return { ok: false, detail: 'SLSA provenance bundle is missing verificationMaterial.' };
  }

  const payloadType = dsseEnvelope['payloadType'];
  if (payloadType !== IN_TOTO_PAYLOAD_TYPE) {
    return {
      ok: false,
      detail: `SLSA provenance DSSE payloadType must be "${IN_TOTO_PAYLOAD_TYPE}".`,
    };
  }

  const payloadB64 = dsseEnvelope['payload'];
  if (typeof payloadB64 !== 'string' || payloadB64.length === 0) {
    return { ok: false, detail: 'SLSA provenance DSSE envelope is missing payload.' };
  }
  const payloadBytes = decodeBase64Strict(payloadB64);
  if (!payloadBytes) {
    return { ok: false, detail: 'SLSA provenance DSSE payload could not be decoded.' };
  }

  const signatures = dsseEnvelope['signatures'];
  if (!Array.isArray(signatures) || signatures.length === 0) {
    return { ok: false, detail: 'SLSA provenance DSSE envelope has no signatures.' };
  }

  let decodedStatement: unknown;
  try {
    decodedStatement = JSON.parse(UTF8_DECODER.decode(payloadBytes));
  } catch {
    return { ok: false, detail: 'SLSA provenance DSSE payload could not be decoded.' };
  }
  if (!isRecord(decodedStatement)) {
    return { ok: false, detail: 'SLSA provenance DSSE payload is not a valid in-toto statement.' };
  }

  if (decodedStatement['_type'] !== IN_TOTO_STATEMENT_TYPE) {
    return {
      ok: false,
      detail: `SLSA provenance statement _type must be "${IN_TOTO_STATEMENT_TYPE}".`,
    };
  }
  if (decodedStatement['predicateType'] !== SLSA_PROVENANCE_V1_TYPE) {
    return {
      ok: false,
      detail: `SLSA provenance statement predicateType must be "${SLSA_PROVENANCE_V1_TYPE}".`,
    };
  }

  const subjects = decodedStatement['subject'];
  const hasMatchingDigest =
    Array.isArray(subjects) &&
    subjects.some((subj) => {
      if (!isRecord(subj)) {
        return false;
      }
      const digest = subj['digest'];
      if (!isRecord(digest)) {
        return false;
      }
      const sha = digest['sha256'];
      return typeof sha === 'string' && sha.trim().toLowerCase() === expectedSha256;
    });
  if (!hasMatchingDigest) {
    return {
      ok: false,
      detail: 'SLSA provenance DSSE attestation subject digest does not match Worker bundle SHA-256.',
    };
  }

  // Extract Fulcio leaf certificate (and any bundled intermediates)
  const extractedCerts = extractCertificatesFromVerificationMaterial(verificationMaterial);
  if (!extractedCerts) {
    return {
      ok: false,
      detail: 'SLSA provenance bundle is missing a valid Fulcio X.509 certificate in verificationMaterial.',
    };
  }

  // Verify Fulcio GitHub Actions OIDC identity claims before cryptographic checks
  const identityCheck = verifyFulcioGitHubIdentity(extractedCerts.leaf, releaseRepo);
  if (!identityCheck.ok) {
    return identityCheck;
  }

  // Verify DSSEv1 PAE ECDSA signature against the leaf certificate public key
  const paeBytes = buildDssePae(payloadType, payloadBytes);
  let verifiedDsseSignature: Uint8Array | null = null;
  for (const sigEntry of signatures) {
    if (!isRecord(sigEntry) || typeof sigEntry['sig'] !== 'string') {
      continue;
    }
    const sigBytes = decodeBase64Strict(sigEntry['sig']);
    if (!sigBytes) {
      continue;
    }
    const sigValid = await verifyEcdsaDerSignature({
      spkiRaw: extractedCerts.leaf.spkiRaw,
      curve: extractedCerts.leaf.curve,
      hash: extractedCerts.leaf.curve.defaultHash,
      message: paeBytes,
      derSignature: sigBytes,
    });
    if (sigValid) {
      verifiedDsseSignature = sigBytes;
      break;
    }
  }
  if (!verifiedDsseSignature) {
    return { ok: false, detail: 'SLSA provenance DSSE signature verification failed.' };
  }

  // Verify Rekor transparency log entry (SET and/or Merkle inclusion proof + checkpoint)
  const tlogEntries = verificationMaterial['tlogEntries'];
  if (!Array.isArray(tlogEntries) || tlogEntries.length === 0) {
    return { ok: false, detail: 'SLSA provenance bundle is missing Rekor tlogEntries.' };
  }

  const payloadSha256Hex = bytesToHex(await sha256Bytes(payloadBytes));
  let verifiedIntegratedDate: Date | null = null;
  let lastTlogError = 'SLSA provenance Rekor transparency log verification failed.';

  for (const entry of tlogEntries) {
    if (!isRecord(entry)) {
      lastTlogError = 'SLSA provenance Rekor tlogEntry is malformed.';
      continue;
    }
    const tlogRes = await verifyTlogEntry({
      entry,
      expectedDsseSignature: verifiedDsseSignature,
      expectedPayloadSha256Hex: payloadSha256Hex,
      trustedTlogs,
    });
    if (tlogRes.ok) {
      verifiedIntegratedDate = tlogRes.integratedDate;
      break;
    }
    lastTlogError = tlogRes.detail;
  }

  if (!verifiedIntegratedDate) {
    return { ok: false, detail: lastTlogError };
  }

  // Verify Fulcio X.509 certificate chain against trusted root at the verified Rekor integratedTime
  const chainValid = await verifyFulcioCertificateChain({
    leaf: extractedCerts.leaf,
    extraUntrusted: extractedCerts.extraUntrusted,
    trustedRoot,
    targetDate: verifiedIntegratedDate,
  });
  if (!chainValid) {
    return {
      ok: false,
      detail: 'SLSA provenance Fulcio X.509 certificate chain failed verification against trusted root.',
    };
  }

  return { ok: true, detail: 'SLSA provenance Sigstore bundle cryptographically verified.' };
}

/**
 * Verifies a `.intoto.jsonl` Sigstore SLSA provenance bundle against an expected Worker bundle
 * SHA-256 digest and GitHub repository (`owner/repo`). Fails closed on any missing or invalid
 * signature, certificate chain, OIDC identity, Rekor proof, or subject digest.
 */
export async function verifySigstoreProvenanceJsonl(
  params: VerifySigstoreProvenanceParams
): Promise<SigstoreVerificationResult> {
  const normalizedSha = params.expectedSha256.trim().toLowerCase();
  if (hexToBytes(normalizedSha)?.byteLength !== 32) {
    return {
      ok: false,
      detail: 'SLSA provenance verification requires a valid 64-character SHA-256 expected digest.',
    };
  }

  const lines = params.jsonlText
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return { ok: false, detail: 'SLSA provenance bundle is empty.' };
  }

  const trustedRoot = params.trustedRoot ?? DEFAULT_SIGSTORE_TRUSTED_ROOT;
  const trustedTlogs = parseTrustedTlogs(trustedRoot);
  if (trustedRoot.certificateAuthorities.length === 0 || trustedTlogs.length === 0) {
    return { ok: false, detail: 'SLSA provenance trusted root has no valid Fulcio CAs or Rekor keys.' };
  }

  let lastFailureDetail: string | null = null;

  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      lastFailureDetail = 'SLSA provenance bundle contains malformed JSON.';
      continue;
    }
    if (!isRecord(parsed)) {
      lastFailureDetail = 'SLSA provenance bundle is not a valid JSONL attestation.';
      continue;
    }

    const result = await verifySigstoreBundleRecord({
      record: parsed,
      expectedSha256: normalizedSha,
      releaseRepo: params.releaseRepo,
      trustedRoot,
      trustedTlogs,
    });
    if (result.ok) {
      return result;
    }
    lastFailureDetail = result.detail;
  }

  return {
    ok: false,
    detail: lastFailureDetail ?? 'SLSA provenance bundle contains no matching verified attestation.',
  };
}
