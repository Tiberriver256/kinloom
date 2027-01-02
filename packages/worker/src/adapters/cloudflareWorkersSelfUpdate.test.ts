import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { type KinloomSiteConfig, parseKinloomConfig, type SiteUpdateReleaseInfo } from '@kinloom/core';
import {
  createRecipesServerPlugin,
  FixedClock,
  getSessionCookieName,
  type KinloomServerPlugin,
  MCP_SERVER_PLUGIN_ID,
  RECIPES_PLUGIN_ID,
  SiteUpdateService,
  signOgPreviewKey,
  signSessionToken,
  WEEKLY_DIGEST_PLUGIN_ID,
} from '@kinloom/server';
import { createSyntheticSiteConfig } from '@kinloom/server/testing';
import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classifyWorkerServerPlugins,
  createCloudflareWorker,
  ensureSiteUpdateCheckpointsWorkerVersionColumn,
  KINLOOM_WORKER_VERSION,
  loadSiteRuntimeConfig,
  persistSiteRuntimeConfig,
} from '../index.js';
import { buildFallbackSiteConfigFromEnv, createSelfHostedCloudflareWorker } from '../selfHostedEntry.js';
import { createMiniflareWorker } from '../testing/createMiniflareWorker.js';
import type { D1Database, KinloomWorkerEnv, R2Bucket, ScheduledController } from '../types.js';
import {
  CLOUDFLARE_WORKERS_SECRET_KEYS,
  CloudflareWorkersSelfUpdateAdapter,
  computeCloudflareAssetHash,
  computeSha256Hex,
  createWebhookSiteUpdateDeployHook,
  DEFAULT_WORKER_COMPATIBILITY_DATE,
  isAllowedReleaseUrl,
  type ReleaseSpaAssetEntry,
  resolveCloudflareWorkersCredentials,
  resolveSiteUpdateDeployHookUrl,
  resolveWorkerCompatibilityDate,
  SITE_UPDATE_SETTINGS_PLUGIN_ID,
  type SigstoreTrustedRoot,
  validateAdditiveMigrationSql,
} from './cloudflareWorkersSelfUpdate.js';
import { D1PluginSettingsStore } from './d1PluginSettingsStore.js';
import { D1SiteUpdateAdapter } from './d1SiteUpdateStore.js';
import { buildDssePae } from './sigstoreProvenance.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const MIGRATION_0001 = readFileSync(resolve(THIS_DIR, '../../migrations/0001_initial.sql'), 'utf8');
const MIGRATION_0004 = readFileSync(resolve(THIS_DIR, '../../migrations/0004_plugin_settings.sql'), 'utf8');
const MIGRATION_0009 = readFileSync(resolve(THIS_DIR, '../../migrations/0009_site_updates.sql'), 'utf8');
const MIGRATION_0010 = readFileSync(
  resolve(THIS_DIR, '../../migrations/0010_site_update_runtime.sql'),
  'utf8'
);

const SYNTHETIC_SITE_CONFIG = createSyntheticSiteConfig();

async function applySqlScript(db: D1Database, sqlScript: string): Promise<void> {
  const withoutComments = sqlScript
    .split('\n')
    .map((line) => (line.trimStart().startsWith('--') ? '' : line))
    .join('\n');
  for (const stmt of withoutComments
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.prepare(stmt).run();
  }
}

const SAMPLE_WORKER_BUNDLE = 'export default { fetch() { return new Response("kinloom-v0.97.1"); } };\n';

// ---------------------------------------------------------------------------
// Minimal ASN.1 DER + Web Crypto Sigstore test PKI & bundle generator
// ---------------------------------------------------------------------------

function derLength(len: number): Uint8Array {
  if (len < 128) {
    return new Uint8Array([len]);
  }
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function concatBytes(...chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function derTag(tag: number, content: Uint8Array): Uint8Array {
  return concatBytes(new Uint8Array([tag]), derLength(content.byteLength), content);
}

function derSeq(...items: readonly Uint8Array[]): Uint8Array {
  return derTag(0x30, concatBytes(...items));
}

function derSet(...items: readonly Uint8Array[]): Uint8Array {
  return derTag(0x31, concatBytes(...items));
}

function derInt(value: number | Uint8Array): Uint8Array {
  let raw: Uint8Array;
  if (typeof value === 'number') {
    const arr: number[] = [];
    let n = value;
    do {
      arr.unshift(n & 0xff);
      n >>= 8;
    } while (n > 0);
    raw = new Uint8Array(arr);
  } else {
    let start = 0;
    while (start < value.byteLength - 1 && value[start] === 0) {
      start++;
    }
    raw = value.subarray(start);
  }
  if (((raw[0] ?? 0) & 0x80) !== 0) {
    raw = concatBytes(new Uint8Array([0x00]), raw);
  }
  return derTag(0x02, raw);
}

function derOid(oid: string): Uint8Array {
  const parts = oid.split('.').map(Number);
  const out: number[] = [(parts[0] ?? 0) * 40 + (parts[1] ?? 0)];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i] ?? 0;
    if (val === 0) {
      out.push(0);
      continue;
    }
    const enc: number[] = [];
    while (val > 0) {
      enc.unshift(val & 0x7f);
      val = Math.floor(val / 128);
    }
    for (let j = 0; j < enc.length - 1; j++) {
      enc[j] = (enc[j] ?? 0) | 0x80;
    }
    out.push(...enc);
  }
  return derTag(0x06, new Uint8Array(out));
}

function derUtf8(str: string): Uint8Array {
  return derTag(0x0c, new TextEncoder().encode(str));
}

function derOctetString(bytes: Uint8Array): Uint8Array {
  return derTag(0x04, bytes);
}

function derBitString(bytes: Uint8Array, unusedBits = 0): Uint8Array {
  return derTag(0x03, concatBytes(new Uint8Array([unusedBits]), bytes));
}

function derGeneralizedTime(date: Date): Uint8Array {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const s =
    `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x18, new TextEncoder().encode(s));
}

function derDn(cn: string): Uint8Array {
  return derSeq(
    derSet(derSeq(derOid('2.5.4.10'), derUtf8('sigstore-test.example'))),
    derSet(derSeq(derOid('2.5.4.3'), derUtf8(cn)))
  );
}

function p1363ToDerEcdsaSig(p1363: Uint8Array, coordBytes: number): Uint8Array {
  const r = p1363.subarray(0, coordBytes);
  const s = p1363.subarray(coordBytes, coordBytes * 2);
  return derSeq(derInt(r), derInt(s));
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function toArrayBufferCopy(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function signEcdsaDer(
  privateKey: CryptoKey,
  hash: 'SHA-256' | 'SHA-384',
  coordBytes: number,
  data: Uint8Array
): Promise<Uint8Array> {
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: { name: hash } },
    privateKey,
    toArrayBufferCopy(data)
  );
  return p1363ToDerEcdsaSig(new Uint8Array(sigBuf), coordBytes);
}

async function buildSignedX509Cert(params: {
  readonly serial: number;
  readonly subjectCn: string;
  readonly issuerCn: string;
  readonly notBefore: Date;
  readonly notAfter: Date;
  readonly subjectPublicKey: CryptoKey;
  readonly issuerPrivateKey: CryptoKey;
  readonly issuerHash: 'SHA-256' | 'SHA-384';
  readonly issuerCoordBytes: number;
  readonly extensions: readonly Uint8Array[];
}): Promise<Uint8Array> {
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', params.subjectPublicKey));
  const sigAlgOid = params.issuerHash === 'SHA-384' ? '1.2.840.10045.4.3.3' : '1.2.840.10045.4.3.2';
  const sigAlgSeq = derSeq(derOid(sigAlgOid));

  const tbs = derSeq(
    derTag(0xa0, derInt(2)), // v3
    derInt(params.serial),
    sigAlgSeq,
    derDn(params.issuerCn),
    derSeq(derGeneralizedTime(params.notBefore), derGeneralizedTime(params.notAfter)),
    derDn(params.subjectCn),
    spki,
    derTag(0xa3, derSeq(...params.extensions))
  );

  const sigDer = await signEcdsaDer(params.issuerPrivateKey, params.issuerHash, params.issuerCoordBytes, tbs);
  return derSeq(tbs, sigAlgSeq, derBitString(sigDer));
}

function derExt(oid: string, valueBytes: Uint8Array, critical = false): Uint8Array {
  return critical
    ? derSeq(derOid(oid), derTag(0x01, new Uint8Array([0xff])), derOctetString(valueBytes))
    : derSeq(derOid(oid), derOctetString(valueBytes));
}

interface TestSigstoreSignOptions {
  readonly sha256: string;
  readonly subjectName?: string;
  readonly statementType?: string;
  readonly predicateType?: string;
  readonly sanUri?: string;
  readonly oidcIssuer?: string;
  readonly sourceRepoUri?: string;
  readonly githubWorkflowRepo?: string;
  readonly integratedTimeSec?: number;
  readonly certNotBefore?: Date;
  readonly certNotAfter?: Date;
  readonly proofMode?: 'set' | 'inclusionProof' | 'both' | 'none';
  readonly tlogKind?: 'dsse' | 'intoto';
  readonly bundleFormat?: 'v0.3' | 'v0.2';
  readonly untrustedLeafCa?: boolean;
}

interface TestSigstorePki {
  readonly trustedRoot: SigstoreTrustedRoot;
  readonly signBundle: (opts: TestSigstoreSignOptions) => Promise<string>;
}

async function createTestSigstorePki(): Promise<TestSigstorePki> {
  const rootKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, [
    'sign',
    'verify',
  ]);
  const interKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, [
    'sign',
    'verify',
  ]);
  const rekorKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);

  const rootSki = new Uint8Array(
    await crypto.subtle.digest('SHA-256', await crypto.subtle.exportKey('spki', rootKey.publicKey))
  ).subarray(0, 20);
  const interSki = new Uint8Array(
    await crypto.subtle.digest('SHA-256', await crypto.subtle.exportKey('spki', interKey.publicKey))
  ).subarray(0, 20);

  const caNotBefore = new Date('2024-01-01T00:00:00Z');
  const caNotAfter = new Date('2032-01-01T00:00:00Z');

  const rootCertDer = await buildSignedX509Cert({
    serial: 1,
    subjectCn: 'sigstore-test-root',
    issuerCn: 'sigstore-test-root',
    notBefore: caNotBefore,
    notAfter: caNotAfter,
    subjectPublicKey: rootKey.publicKey,
    issuerPrivateKey: rootKey.privateKey,
    issuerHash: 'SHA-384',
    issuerCoordBytes: 48,
    extensions: [
      derExt('2.5.29.19', derSeq(derTag(0x01, new Uint8Array([0xff]))), true),
      derExt('2.5.29.15', derBitString(new Uint8Array([0x06]), 1), true),
      derExt('2.5.29.14', derOctetString(rootSki)),
      derExt('2.5.29.35', derSeq(derTag(0x80, rootSki))),
    ],
  });

  const interCertDer = await buildSignedX509Cert({
    serial: 2,
    subjectCn: 'sigstore-test-intermediate',
    issuerCn: 'sigstore-test-root',
    notBefore: caNotBefore,
    notAfter: caNotAfter,
    subjectPublicKey: interKey.publicKey,
    issuerPrivateKey: rootKey.privateKey,
    issuerHash: 'SHA-384',
    issuerCoordBytes: 48,
    extensions: [
      derExt('2.5.29.19', derSeq(derTag(0x01, new Uint8Array([0xff])), derInt(0)), true),
      derExt('2.5.29.15', derBitString(new Uint8Array([0x06]), 1), true),
      derExt('2.5.29.14', derOctetString(interSki)),
      derExt('2.5.29.35', derSeq(derTag(0x80, rootSki))),
    ],
  });

  const rekorSpki = new Uint8Array(await crypto.subtle.exportKey('spki', rekorKey.publicKey));
  const rekorLogIdBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', toArrayBufferCopy(rekorSpki)));
  const rekorLogIdB64 = toBase64(rekorLogIdBytes);
  const rekorLogIdHex = Buffer.from(rekorLogIdBytes).toString('hex');

  const trustedRoot: SigstoreTrustedRoot = {
    certificateAuthorities: [
      {
        uri: 'https://fulcio.sigstore.example',
        validFor: { start: '2024-01-01T00:00:00.000Z' },
        certChain: [toBase64(interCertDer), toBase64(rootCertDer)],
      },
    ],
    tlogs: [
      {
        baseUrl: 'https://rekor.sigstore.example',
        logId: rekorLogIdB64,
        publicKey: toBase64(rekorSpki),
        validFor: { start: '2024-01-01T00:00:00.000Z' },
      },
    ],
  };

  let serialCounter = 100;

  const signBundle = async (opts: TestSigstoreSignOptions): Promise<string> => {
    const integratedTimeSec = opts.integratedTimeSec ?? Math.floor(Date.parse('2026-11-29T03:00:00Z') / 1000);
    const certNotBefore = opts.certNotBefore ?? new Date((integratedTimeSec - 60) * 1000);
    const certNotAfter = opts.certNotAfter ?? new Date((integratedTimeSec + 600) * 1000);
    const sanUri =
      opts.sanUri ??
      'https://github.com/Tiberriver256/kinloom/.github/workflows/publish.yml@refs/tags/v0.97.1';
    const oidcIssuer = opts.oidcIssuer ?? 'https://token.actions.githubusercontent.com';
    const sourceRepoUri = opts.sourceRepoUri ?? 'https://github.com/Tiberriver256/kinloom';
    const githubWorkflowRepo = opts.githubWorkflowRepo ?? 'Tiberriver256/kinloom';

    const leafKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);

    const issuerPrivateKey = opts.untrustedLeafCa ? leafKey.privateKey : interKey.privateKey;
    const issuerCn = opts.untrustedLeafCa ? 'rogue-self-signed' : 'sigstore-test-intermediate';
    const issuerHash = opts.untrustedLeafCa ? 'SHA-256' : 'SHA-384';
    const issuerCoordBytes = opts.untrustedLeafCa ? 32 : 48;

    const leafExtensions: Uint8Array[] = [
      derExt('2.5.29.15', derBitString(new Uint8Array([0x80]), 7), true), // KeyUsage: digitalSignature
      derExt('2.5.29.37', derSeq(derOid('1.3.6.1.5.5.7.3.3'))), // EKU: codeSigning
      derExt('2.5.29.17', derSeq(derTag(0x86, new TextEncoder().encode(sanUri))), true),
      derExt('1.3.6.1.4.1.57264.1.8', derUtf8(oidcIssuer)),
      derExt('1.3.6.1.4.1.57264.1.12', derUtf8(sourceRepoUri)),
      derExt('1.3.6.1.4.1.57264.1.5', new TextEncoder().encode(githubWorkflowRepo)),
    ];
    if (!opts.untrustedLeafCa) {
      leafExtensions.push(derExt('2.5.29.35', derSeq(derTag(0x80, interSki))));
    }

    const leafCertDer = await buildSignedX509Cert({
      serial: ++serialCounter,
      subjectCn: opts.untrustedLeafCa ? 'rogue-self-signed' : 'fulcio-leaf',
      issuerCn,
      notBefore: certNotBefore,
      notAfter: certNotAfter,
      subjectPublicKey: leafKey.publicKey,
      issuerPrivateKey,
      issuerHash,
      issuerCoordBytes,
      extensions: leafExtensions,
    });

    const statement = {
      _type: opts.statementType ?? 'https://in-toto.io/Statement/v1',
      subject: [
        {
          name: opts.subjectName ?? 'kinloom-worker-v0.97.1.mjs',
          digest: { sha256: opts.sha256 },
        },
      ],
      predicateType: opts.predicateType ?? 'https://slsa.dev/provenance/v1',
      predicate: { buildDefinition: { buildType: 'https://actions.github.io/buildtypes/workflow/v1' } },
    };
    const payloadBytes = new TextEncoder().encode(JSON.stringify(statement));
    const payloadType = 'application/vnd.in-toto+json';
    const pae = buildDssePae(payloadType, payloadBytes);
    const dsseSigDer = await signEcdsaDer(leafKey.privateKey, 'SHA-256', 32, pae);
    const dsseSigB64 = toBase64(dsseSigDer);
    const payloadSha256Hex = await computeSha256Hex(payloadBytes);

    const tlogKind = opts.tlogKind ?? 'dsse';
    const canonicalizedBodyObj =
      tlogKind === 'intoto'
        ? {
            apiVersion: '0.0.2',
            kind: 'intoto',
            spec: {
              content: {
                envelope: {
                  payloadType,
                  signatures: [{ sig: Buffer.from(dsseSigB64, 'utf8').toString('base64') }],
                },
                payloadHash: { algorithm: 'sha256', value: payloadSha256Hex },
              },
            },
          }
        : {
            apiVersion: '0.0.1',
            kind: 'dsse',
            spec: {
              payloadHash: { algorithm: 'sha256', value: payloadSha256Hex },
              signatures: [{ signature: dsseSigB64 }],
            },
          };
    const canonicalizedBodyBytes = new TextEncoder().encode(JSON.stringify(canonicalizedBodyObj));
    const canonicalizedBodyB64 = toBase64(canonicalizedBodyBytes);

    const logIndex = 1;
    const tlogEntry: Record<string, unknown> = {
      logIndex: String(logIndex),
      logId: { keyId: rekorLogIdB64 },
      kindVersion: { kind: tlogKind, version: tlogKind === 'intoto' ? '0.0.2' : '0.0.1' },
      integratedTime: String(integratedTimeSec),
      canonicalizedBody: canonicalizedBodyB64,
    };

    const proofMode = opts.proofMode ?? 'both';
    if (proofMode === 'set' || proofMode === 'both') {
      const setPayload = JSON.stringify({
        body: canonicalizedBodyB64,
        integratedTime: integratedTimeSec,
        logID: rekorLogIdHex,
        logIndex,
      });
      const setSigDer = await signEcdsaDer(
        rekorKey.privateKey,
        'SHA-256',
        32,
        new TextEncoder().encode(setPayload)
      );
      tlogEntry['inclusionPromise'] = {
        signedEntryTimestamp: toBase64(setSigDer),
      };
    }

    if (proofMode === 'inclusionProof' || proofMode === 'both') {
      const siblingHash = new Uint8Array(32).fill(0xab);
      const leafHash = new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          toArrayBufferCopy(concatBytes(new Uint8Array([0x00]), canonicalizedBodyBytes))
        )
      );
      const rootHash = new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          toArrayBufferCopy(concatBytes(new Uint8Array([0x01]), siblingHash, leafHash))
        )
      );
      const rootHashB64 = toBase64(rootHash);
      const noteText = `rekor.sigstore.example - 1\n2\n${rootHashB64}\n`;
      const noteSigDer = await signEcdsaDer(
        rekorKey.privateKey,
        'SHA-256',
        32,
        new TextEncoder().encode(noteText)
      );
      const checkpointSigB64 = toBase64(concatBytes(rekorLogIdBytes.subarray(0, 4), noteSigDer));
      const envelope = `${noteText}\n\u2014 rekor.sigstore.example ${checkpointSigB64}\n`;
      tlogEntry['inclusionProof'] = {
        logIndex: String(logIndex),
        rootHash: rootHashB64,
        treeSize: '2',
        hashes: [toBase64(siblingHash)],
        checkpoint: { envelope },
      };
    }

    const verificationMaterial: Record<string, unknown> =
      opts.bundleFormat === 'v0.2'
        ? {
            x509CertificateChain: {
              certificates: [{ rawBytes: toBase64(leafCertDer) }, { rawBytes: toBase64(interCertDer) }],
            },
            tlogEntries: [tlogEntry],
          }
        : {
            certificate: { rawBytes: toBase64(leafCertDer) },
            tlogEntries: [tlogEntry],
          };

    return JSON.stringify({
      mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
      verificationMaterial,
      dsseEnvelope: {
        payloadType,
        payload: toBase64(payloadBytes),
        signatures: [{ sig: dsseSigB64 }],
      },
    });
  };

  return { trustedRoot, signBundle };
}

let testSigstore: TestSigstorePki;
let VALID_PROVENANCE_JSONL = '';

const ADDITIVE_MIGRATION_SQL = `
-- Additive test migration
CREATE TABLE IF NOT EXISTS site_update_smoke_table (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_site_update_smoke_created ON site_update_smoke_table (created_at);
ALTER TABLE site_update_smoke_table ADD COLUMN note TEXT;
`;

function makeController(): ScheduledController {
  return {
    cron: '0 3 * * *',
    scheduledTime: Date.parse('2026-11-29T03:30:00Z'),
    noRetry: vi.fn(),
  };
}

async function buildSampleSpaAssetEntry(
  assetPath: string,
  content: string,
  contentType: string
): Promise<ReleaseSpaAssetEntry> {
  const bytes = new TextEncoder().encode(content);
  const contentBase64 = Buffer.from(bytes).toString('base64');
  const hash = await computeCloudflareAssetHash(contentBase64, assetPath);
  const sha256 = await computeSha256Hex(bytes);
  return {
    path: assetPath,
    hash,
    size: bytes.byteLength,
    content_type: contentType,
    sha256,
    content_base64: contentBase64,
  };
}

describe('CloudflareWorkersSelfUpdateAdapter & scheduled() auto-updates', () => {
  const mf = createMiniflareWorker({
    d1Databases: {
      DB: 'test-cf-self-update-db',
      LEGACY_DB: 'test-cf-legacy-db',
      LEGACY_UPGRADE_DB: 'test-cf-legacy-upgrade-db',
      SELF_HOSTED_DB: 'test-cf-self-hosted-db',
    },
    r2Buckets: ['MEDIA_BUCKET'],
  });

  let db: D1Database;
  let bucket: R2Bucket;

  beforeAll(async () => {
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
    await applySqlScript(db, MIGRATION_0001);
    await applySqlScript(db, MIGRATION_0004);
    await applySqlScript(db, MIGRATION_0009);
    await applySqlScript(db, MIGRATION_0010);
    testSigstore = await createTestSigstorePki();
    const sampleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    VALID_PROVENANCE_JSONL = `${await testSigstore.signBundle({ sha256: sampleSha })}\n`;
  });

  beforeEach(async () => {
    await db.prepare('DELETE FROM site_update_policy').run();
    await db.prepare('DELETE FROM site_update_checkpoints').run();
    await db.prepare('DELETE FROM site_update_runs').run();
    await db.prepare('DELETE FROM plugin_setting_secrets').run();
    await db.prepare('DELETE FROM site_runtime_config').run();
    await db.prepare('DROP TABLE IF EXISTS site_update_smoke_table').run();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('resolves Cloudflare Workers credentials and deploy hook URLs from encrypted plugin_setting_secrets with env fallback', async () => {
    const settingsStore = new D1PluginSettingsStore(db);

    expect(await resolveCloudflareWorkersCredentials({}, settingsStore)).toBeNull();
    expect(await resolveSiteUpdateDeployHookUrl({}, settingsStore)).toBeNull();
    expect(
      await resolveSiteUpdateDeployHookUrl(
        { KINLOOM_DEPLOY_HOOK_URL: 'http://insecure.example.com/hook' },
        settingsStore
      )
    ).toBeNull();
    expect(
      await resolveSiteUpdateDeployHookUrl({ KINLOOM_DEPLOY_HOOK_URL: ':::invalid-url' }, settingsStore)
    ).toBeNull();
    expect(isAllowedReleaseUrl('not-a-url')).toBe(false);
    expect(DEFAULT_WORKER_COMPATIBILITY_DATE).toBe('2026-03-24');
    expect(resolveWorkerCompatibilityDate(undefined)).toBe('2026-03-24');
    expect(resolveWorkerCompatibilityDate('2025-09-01')).toBe('2026-03-24');
    expect(resolveWorkerCompatibilityDate('2026-08-06')).toBe('2026-08-06');

    // Env-only credentials & deploy hook URL
    const fromEnv = await resolveCloudflareWorkersCredentials(
      {
        CLOUDFLARE_ACCOUNT_ID: 'acc_env',
        CLOUDFLARE_WORKER_SCRIPT_NAME: 'kinloom-env',
        CLOUDFLARE_WORKERS_API_TOKEN: 'tok_env',
      },
      settingsStore
    );
    expect(fromEnv).toEqual({
      accountId: 'acc_env',
      scriptName: 'kinloom-env',
      apiToken: 'tok_env',
    });
    expect(
      await resolveSiteUpdateDeployHookUrl(
        { KINLOOM_DEPLOY_HOOK_URL: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/env1' },
        settingsStore
      )
    ).toBe('https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/env1');

    // Encrypted plugin_setting_secrets override env
    await settingsStore.savePluginSettings({
      pluginId: SITE_UPDATE_SETTINGS_PLUGIN_ID,
      values: {},
      secretMutations: [
        { key: CLOUDFLARE_WORKERS_SECRET_KEYS.accountId, action: 'set', value: 'acc_secret' },
        { key: CLOUDFLARE_WORKERS_SECRET_KEYS.scriptName, action: 'set', value: 'kinloom-secret' },
        { key: CLOUDFLARE_WORKERS_SECRET_KEYS.apiToken, action: 'set', value: 'tok_secret' },
        {
          key: CLOUDFLARE_WORKERS_SECRET_KEYS.deployHookUrl,
          action: 'set',
          value: 'https://hooks.example.com/secret-deploy',
        },
      ],
      updatedBy: 'admin@example.com',
      updatedAt: '2026-11-29T03:00:00Z',
    });

    const fromSecrets = await resolveCloudflareWorkersCredentials(
      {
        CLOUDFLARE_ACCOUNT_ID: 'acc_env',
        CLOUDFLARE_WORKER_SCRIPT_NAME: 'kinloom-env',
        CLOUDFLARE_WORKERS_API_TOKEN: 'tok_env',
      },
      settingsStore
    );
    expect(fromSecrets).toEqual({
      accountId: 'acc_secret',
      scriptName: 'kinloom-secret',
      apiToken: 'tok_secret',
    });
    expect(
      await resolveSiteUpdateDeployHookUrl(
        { KINLOOM_DEPLOY_HOOK_URL: 'https://hooks.example.com/env-deploy' },
        settingsStore
      )
    ).toBe('https://hooks.example.com/secret-deploy');
  });

  it('executes full 1-click happy path: verify -> checkpoint (worker_version_id) -> additive migrate -> Versions upload & promote -> /api/health -> 1-click restore', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const migSha = await computeSha256Hex(ADDITIVE_MIGRATION_SQL);
    const migManifestJson = JSON.stringify({
      version: '0.97.1',
      tag: 'v0.97.1',
      migrations: [{ name: '0011_smoke_additive.sql', sha256: migSha, sql: ADDITIVE_MIGRATION_SQL }],
    });
    const migManifestSha = await computeSha256Hex(migManifestJson);
    const happyProvenanceJsonl = `${VALID_PROVENANCE_JSONL}${await testSigstore.signBundle({
      sha256: migManifestSha,
      subjectName: 'kinloom-migrations-v0.97.1.json',
    })}\n`;

    const apiCalls: Array<{ method: string; url: string; body?: unknown }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      apiCalls.push({ method, url });

      if (url.includes('api.github.com/repos/Tiberriver256/kinloom/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.97.1',
            name: 'Kinloom v0.97.1',
            body: '- Self-update support',
            published_at: '2026-11-29T03:00:00Z',
            html_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.97.1',
            assets: [
              {
                name: 'kinloom-v0.97.1.intoto.jsonl',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-v0.97.1.intoto.jsonl',
              },
              {
                name: 'kinloom-worker-v0.97.1.mjs',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-worker-v0.97.1.mjs',
              },
              {
                name: 'kinloom-migrations-v0.97.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-migrations-v0.97.1.json',
              },
              {
                name: 'kinloom-release-manifest-v0.97.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-release-manifest-v0.97.1.json',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('kinloom-release-manifest-v0.97.1.json')) {
        return new Response(
          JSON.stringify({
            schema_version: 1,
            version: '0.97.1',
            tag: 'v0.97.1',
            worker_bundle: { filename: 'kinloom-worker-v0.97.1.mjs', sha256: bundleSha },
            migrations_manifest: {
              filename: 'kinloom-migrations-v0.97.1.json',
              sha256: migManifestSha,
              names: ['0009_site_updates.sql', '0010_site_update_runtime.sql', '0011_smoke_additive.sql'],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('kinloom-migrations-v0.97.1.json')) {
        return new Response(migManifestJson, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.endsWith('.intoto.jsonl')) {
        return new Response(happyProvenanceJsonl, { status: 200 });
      }

      if (url.endsWith('kinloom-worker-v0.97.1.mjs')) {
        return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      }

      if (method === 'GET' && url.endsWith('/workers/scripts/kinloom-site/deployments')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              deployments: [
                {
                  id: 'dep_prev_001',
                  versions: [
                    { version_id: 'ver_canary_10', percentage: 10 },
                    { version_id: 'ver_prev_001', percentage: 90 },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (method === 'POST' && url.endsWith('/workers/scripts/kinloom-site/versions')) {
        const form = init?.body as FormData;
        expect(form).toBeInstanceOf(FormData);
        const metadataBlob = form.get('metadata') as Blob;
        const metadata = JSON.parse(await metadataBlob.text()) as {
          keep_bindings: string[];
          keep_assets?: boolean;
          compatibility_date: string;
        };
        expect(metadata.compatibility_date).toBe('2026-03-24');
        expect(metadata.keep_assets).toBe(true);
        expect(metadata.keep_bindings).toContain('assets');
        expect(metadata.keep_bindings).toContain('d1');
        expect(metadata.keep_bindings).toContain('r2_bucket');
        expect(metadata.keep_bindings).toContain('secret_text');
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_new_002' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (method === 'POST' && url.endsWith('/workers/scripts/kinloom-site/deployments')) {
        const body = JSON.parse(String(init?.body)) as { versions: Array<{ version_id: string }> };
        apiCalls[apiCalls.length - 1]!.body = body;
        return new Response(
          JSON.stringify({
            success: true,
            result: { id: `dep_for_${body.versions[0]?.version_id}` },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url === 'https://archive.example.com/api/health') {
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const selfUpdate = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.97.0',
      credentials: { accountId: 'acc_123', scriptName: 'kinloom-site', apiToken: 'tok_secret' },
      healthCheckOrigin: 'https://archive.example.com',
      fetchImpl: mockFetch,
      provenanceTrustedRoot: testSigstore.trustedRoot,
    });

    const adapter = new D1SiteUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.97.0',
      fetchImpl: mockFetch,
      deployHook: selfUpdate,
    });

    const service = new SiteUpdateService(adapter, clock);
    const checked = await service.checkForUpdates();
    expect(checked.available_release?.version).toBe('0.97.1');
    expect(checked.available_release?.sha256).toBe(bundleSha);
    expect(checked.available_release?.requires_migrations).toEqual(['0011_smoke_additive.sql']);

    const applied = await service.applyUpdate(
      { target_version: '0.97.1', create_backup: true, confirm_major_upgrade: false },
      'admin@example.com'
    );

    expect(applied.run.status).toBe('succeeded');
    expect(applied.run.steps.map((s) => `${s.step}:${s.status}`)).toEqual([
      'preflight:pass',
      'verify:pass',
      'backup:pass',
      'migrate:pass',
      'apply:pass',
      'health_check:pass',
    ]);

    // Verify additive D1 migration actually created the new table
    const tableCheck = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'site_update_smoke_table'")
      .first<{ name: string }>();
    expect(tableCheck?.name).toBe('site_update_smoke_table');

    // Verify checkpoint recorded worker_version_id in both D1 and R2
    const cp = applied.status.checkpoints[0]!;
    expect(cp.worker_version_id).toBe('ver_prev_001');
    const r2Snapshot = JSON.parse(
      await (await bucket.get(cp.backup_ref.replace(/^r2:\/\//, '')))!.text()
    ) as { worker_version_id: string };
    expect(r2Snapshot.worker_version_id).toBe('ver_prev_001');

    // Verify promoted version was ver_new_002
    const deployPosts = apiCalls.filter((c) => c.method === 'POST' && c.url.endsWith('/deployments'));
    expect(deployPosts).toHaveLength(1);
    expect(
      (deployPosts[0]!.body as { versions: Array<{ version_id: string }> }).versions[0]?.version_id
    ).toBe('ver_new_002');

    // 1-click Restore redeploys ver_prev_001 cleanly
    const restored = await service.rollback(
      { checkpoint_id: cp.checkpoint_id, restore_data_snapshot: false },
      'admin@example.com'
    );
    expect(restored.run.kind).toBe('rollback');
    expect(restored.run.status).toBe('succeeded');
    expect(restored.run.steps[0]?.detail).toContain('ver_prev_001');

    const deployPostsAfterRollback = apiCalls.filter(
      (c) => c.method === 'POST' && c.url.endsWith('/deployments')
    );
    expect(deployPostsAfterRollback).toHaveLength(2);
    expect(
      (deployPostsAfterRollback[1]!.body as { versions: Array<{ version_id: string }> }).versions[0]
        ?.version_id
    ).toBe('ver_prev_001');
  });

  it('uploads SPA assets via /assets-upload-session + /workers/assets/upload?base64=true with run_worker_first: true, preserves site_runtime_config, and heals 0.95.x-0.97.x worker_version_id', async () => {
    const legacyUpgradeDb = (await mf.getD1Database('LEGACY_UPGRADE_DB')) as unknown as D1Database;
    await applySqlScript(legacyUpgradeDb, MIGRATION_0001);
    await applySqlScript(legacyUpgradeDb, MIGRATION_0004);
    // Simulate a 0.95.x-0.97.x database where 0009_site_updates.sql lacked worker_version_id and 0010 was not yet applied
    await legacyUpgradeDb
      .prepare(
        `CREATE TABLE IF NOT EXISTS site_update_policy (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          mode TEXT NOT NULL DEFAULT 'patch_only',
          channel TEXT NOT NULL DEFAULT 'stable',
          auto_backup_before_update INTEGER NOT NULL DEFAULT 1,
          auto_rollback_on_health_failure INTEGER NOT NULL DEFAULT 1,
          maintenance_window_utc TEXT,
          updated_at TEXT,
          updated_by TEXT
        )`
      )
      .run();
    await legacyUpgradeDb
      .prepare(
        `CREATE TABLE IF NOT EXISTS site_update_checkpoints (
          checkpoint_id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          created_by TEXT NOT NULL,
          from_version TEXT NOT NULL,
          target_version TEXT NOT NULL,
          head_revision_id INTEGER NOT NULL,
          entity_count INTEGER NOT NULL,
          schema_migration_level TEXT,
          backup_ref TEXT NOT NULL,
          d1_bookmark TEXT,
          note TEXT
        )`
      )
      .run();
    await legacyUpgradeDb
      .prepare(
        `CREATE TABLE IF NOT EXISTS site_update_runs (
          run_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          status TEXT NOT NULL,
          from_version TEXT NOT NULL,
          to_version TEXT NOT NULL,
          triggered_by TEXT NOT NULL,
          trigger_source TEXT NOT NULL,
          started_at TEXT NOT NULL,
          completed_at TEXT NOT NULL,
          checkpoint_id TEXT,
          error_message TEXT,
          steps_json TEXT NOT NULL
        )`
      )
      .run();

    const customSiteConfig: KinloomSiteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Hawthorne Family Archive',
        familyName: 'Hawthorne',
        gedcomSourceName: 'HAWTHORNE_ARCHIVE',
        description: 'Private Hawthorne family history archive.',
      },
      theme: { accent: '#3B5998' },
      defaultBranchId: 'hawthorne',
      branches: [
        {
          id: 'hawthorne',
          label: 'Hawthorne Line',
          surnames: ['Hawthorne'],
          lineageGroups: ['pivot_ancestor', 'ancestor', 'descendant'],
          supportsDirectMode: true,
        },
      ],
    });

    const indexEntry = await buildSampleSpaAssetEntry(
      '/index.html',
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>',
      'text/html; charset=utf-8'
    );
    const jsEntry = await buildSampleSpaAssetEntry(
      '/assets/app.js',
      'console.log("kinloom-spa-v0.99.1");',
      'text/javascript; charset=utf-8'
    );
    const extensionlessEntry = await buildSampleSpaAssetEntry(
      '/NOTICE',
      'Kinloom MIT License',
      'text/plain; charset=utf-8'
    );
    const spaManifestText = `${JSON.stringify({
      schema_version: 1,
      version: '0.99.1',
      tag: 'v0.99.1',
      files: [indexEntry, jsEntry, extensionlessEntry],
    })}\n`;
    const spaManifestSha = await computeSha256Hex(spaManifestText);
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const mig0010Sha = await computeSha256Hex(MIGRATION_0010);

    let capturedSessionManifest: Record<string, { hash: string; size: number }> | null = null;
    const capturedBucketAuthHeaders: string[] = [];
    const capturedBucketParts: Array<{ key: string; type: string; text: string }> = [];
    const capturedVersionMetadataList: Array<{ keep_bindings?: string[]; assets?: unknown }> = [];
    let bucketsResponseMode: 'two_buckets' | 'zero_buckets' = 'two_buckets';
    let bucketUploadCount = 0;

    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('api.github.com/repos/Tiberriver256/kinloom/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.99.1',
            name: 'Kinloom v0.99.1',
            published_at: '2026-11-29T03:00:00Z',
            html_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.1',
            assets: [
              {
                name: 'kinloom-v0.99.1.intoto.jsonl',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-v0.99.1.intoto.jsonl',
              },
              {
                name: 'kinloom-worker-v0.99.1.mjs',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-worker-v0.99.1.mjs',
              },
              {
                name: 'kinloom-spa-assets-v0.99.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-spa-assets-v0.99.1.json',
              },
              {
                name: 'kinloom-migrations-v0.99.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-migrations-v0.99.1.json',
              },
              {
                name: 'kinloom-release-manifest-v0.99.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-release-manifest-v0.99.1.json',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('kinloom-release-manifest-v0.99.1.json')) {
        return new Response(
          JSON.stringify({
            schema_version: 1,
            version: '0.99.1',
            tag: 'v0.99.1',
            worker_bundle: { filename: 'kinloom-worker-v0.99.1.mjs', sha256: bundleSha },
            spa_assets_bundle: {
              filename: 'kinloom-spa-assets-v0.99.1.json',
              sha256: spaManifestSha,
              file_count: 3,
            },
            migrations_manifest: {
              filename: 'kinloom-migrations-v0.99.1.json',
              sha256: await computeSha256Hex(
                JSON.stringify({
                  version: '0.99.1',
                  tag: 'v0.99.1',
                  migrations: [
                    { name: '0010_site_update_runtime.sql', sha256: mig0010Sha, sql: MIGRATION_0010 },
                  ],
                })
              ),
              names: ['0009_site_updates.sql', '0010_site_update_runtime.sql'],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('kinloom-migrations-v0.99.1.json')) {
        return new Response(
          JSON.stringify({
            version: '0.99.1',
            tag: 'v0.99.1',
            migrations: [{ name: '0010_site_update_runtime.sql', sha256: mig0010Sha, sql: MIGRATION_0010 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('.intoto.jsonl')) {
        const mig0010ManifestSha = await computeSha256Hex(
          JSON.stringify({
            version: '0.99.1',
            tag: 'v0.99.1',
            migrations: [{ name: '0010_site_update_runtime.sql', sha256: mig0010Sha, sql: MIGRATION_0010 }],
          })
        );
        const combinedProv = `${VALID_PROVENANCE_JSONL}${await testSigstore.signBundle({
          sha256: spaManifestSha,
          subjectName: 'kinloom-spa-assets-v0.99.1.json',
        })}\n${await testSigstore.signBundle({
          sha256: mig0010ManifestSha,
          subjectName: 'kinloom-migrations-v0.99.1.json',
        })}\n`;
        return new Response(combinedProv, { status: 200 });
      }
      if (url.endsWith('kinloom-worker-v0.99.1.mjs')) {
        return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      }
      if (url.endsWith('kinloom-spa-assets-v0.99.1.json')) {
        return new Response(spaManifestText, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (method === 'GET' && url.endsWith('/workers/scripts/hawthorne-archive/deployments')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              deployments: [{ id: 'dep_097', versions: [{ version_id: 'ver_097_legacy', percentage: 100 }] }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (
        method === 'POST' &&
        url.endsWith('/accounts/acc_hawthorne/workers/scripts/hawthorne-archive/assets-upload-session')
      ) {
        const body = JSON.parse(String(init?.body)) as {
          manifest: Record<string, { hash: string; size: number }>;
        };
        capturedSessionManifest = body.manifest;
        const buckets =
          bucketsResponseMode === 'two_buckets'
            ? [[indexEntry.hash], [], [jsEntry.hash, extensionlessEntry.hash]]
            : [];
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              jwt: bucketsResponseMode === 'two_buckets' ? 'jwt_upload_session_1' : 'jwt_already_cached',
              buckets,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (method === 'POST' && url.endsWith('/accounts/acc_hawthorne/workers/assets/upload?base64=true')) {
        bucketUploadCount += 1;
        const headers = new Headers(init?.headers);
        capturedBucketAuthHeaders.push(headers.get('authorization') ?? '');
        const form = init?.body as FormData;
        for (const [key, val] of form.entries()) {
          const blob = val as Blob;
          capturedBucketParts.push({
            key,
            type: blob.type,
            text: await blob.text(),
          });
        }
        const isLastBucket = bucketUploadCount === 2;
        return new Response(
          JSON.stringify({
            success: true,
            result: isLastBucket ? { jwt: 'jwt_completion_final' } : {},
          }),
          { status: 201, headers: { 'content-type': 'application/json' } }
        );
      }

      if (method === 'POST' && url.endsWith('/workers/scripts/hawthorne-archive/versions')) {
        // Verify site_runtime_config was persisted BEFORE /versions upload!
        const persistedBeforeUpload = await loadSiteRuntimeConfig(legacyUpgradeDb);
        expect(persistedBeforeUpload?.siteConfig.site.title).toBe('Hawthorne Family Archive');
        expect(persistedBeforeUpload?.workerOptions.enabledBuiltinPluginIds).toEqual([RECIPES_PLUGIN_ID]);

        const form = init?.body as FormData;
        const metadataBlob = form.get('metadata') as Blob;
        capturedVersionMetadataList.push(
          JSON.parse(await metadataBlob.text()) as {
            keep_bindings?: string[];
            assets?: unknown;
          }
        );
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_0991_spa' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (method === 'POST' && url.endsWith('/workers/scripts/hawthorne-archive/deployments')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'dep_0991' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url === 'https://hawthorne.archive.example/api/health') {
        return new Response(JSON.stringify({ ok: true, status: 'ok', version: '0.99.1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const selfUpdate = new CloudflareWorkersSelfUpdateAdapter({
      db: legacyUpgradeDb,
      bucket,
      clock,
      currentVersion: '0.99.0',
      credentials: {
        accountId: 'acc_hawthorne',
        scriptName: 'hawthorne-archive',
        apiToken: 'tok_cf_api',
      },
      healthCheckOrigin: 'https://hawthorne.archive.example',
      compatibilityDate: '2026-08-06',
      siteConfig: customSiteConfig,
      persistedWorkerOptions: {
        archiveMode: 'private',
        enabledBuiltinPluginIds: [RECIPES_PLUGIN_ID],
      },
      fetchImpl: mockFetch,
      provenanceTrustedRoot: testSigstore.trustedRoot,
    });

    const adapter = new D1SiteUpdateAdapter({
      db: legacyUpgradeDb,
      bucket,
      clock,
      currentVersion: '0.99.0',
      fetchImpl: mockFetch,
      deployHook: selfUpdate,
    });

    const service = new SiteUpdateService(adapter, clock);
    const checked = await service.checkForUpdates();
    expect(checked.available_release?.spa_assets_sha256).toBe(spaManifestSha);
    expect(checked.available_release?.requires_migrations).toEqual(['0010_site_update_runtime.sql']);

    const applied = await service.applyUpdate(
      { target_version: '0.99.1', create_backup: true, confirm_major_upgrade: false },
      'steward@archive.example'
    );
    expect(applied.run.status).toBe('succeeded');

    // 1) Legacy 0.95.x-0.97.x site_update_checkpoints gained worker_version_id and stored ver_097_legacy
    expect(applied.status.checkpoints[0]?.worker_version_id).toBe('ver_097_legacy');
    const listedLegacyCps = await adapter.listCheckpoints();
    expect(listedLegacyCps[0]?.worker_version_id).toBe('ver_097_legacy');

    // 2) /assets-upload-session received exact 32-hex hashes and byte sizes
    expect(capturedSessionManifest).toEqual({
      '/index.html': { hash: indexEntry.hash, size: indexEntry.size },
      '/assets/app.js': { hash: jsEntry.hash, size: jsEntry.size },
      '/NOTICE': { hash: extensionlessEntry.hash, size: extensionlessEntry.size },
    });

    // 3) /workers/assets/upload?base64=true used Bearer <sessionJwt> and multipart keys == 32-hex hashes
    expect(bucketUploadCount).toBe(2);
    expect(capturedBucketAuthHeaders).toEqual(['Bearer jwt_upload_session_1', 'Bearer jwt_upload_session_1']);
    expect(capturedBucketParts).toEqual([
      { key: indexEntry.hash, type: 'text/html; charset=utf-8', text: indexEntry.content_base64 },
      { key: jsEntry.hash, type: 'text/javascript; charset=utf-8', text: jsEntry.content_base64 },
      {
        key: extensionlessEntry.hash,
        type: 'text/plain; charset=utf-8',
        text: extensionlessEntry.content_base64,
      },
    ]);

    // 4) /versions metadata preserves run_worker_first: true + ASSETS binding and omits 'assets' from keep_bindings
    expect(capturedVersionMetadataList.at(-1)).toMatchObject({
      main_module: 'kinloom-worker.mjs',
      compatibility_date: '2026-08-06',
      bindings: [{ type: 'assets', name: 'ASSETS' }],
      assets: {
        jwt: 'jwt_completion_final',
        config: {
          run_worker_first: true,
          not_found_handling: 'single-page-application',
        },
      },
    });
    const keepBindings = capturedVersionMetadataList.at(-1)?.keep_bindings ?? [];
    expect(keepBindings).not.toContain('assets');
    expect(keepBindings).toContain('d1');
    expect(keepBindings).toContain('r2_bucket');
    expect(keepBindings).toContain('browser');

    // 5) Fast-path when buckets: [] skips /workers/assets/upload and uses sessionJwt directly as completionJwt
    bucketsResponseMode = 'zero_buckets';
    bucketUploadCount = 0;
    const directRes = await selfUpdate.applyRelease({
      release: checked.available_release!,
      checkpoint: null,
    });
    expect(directRes.ok).toBe(true);
    expect(bucketUploadCount).toBe(0);
    expect(capturedVersionMetadataList.at(-1)?.assets).toEqual({
      jwt: 'jwt_already_cached',
      config: { run_worker_first: true, not_found_handling: 'single-page-application' },
    });

    // 6) Self-hosted Worker runtime boots against legacyUpgradeDb and preserves Hawthorne siteConfig + recipes plugin!
    const selfHosted = createSelfHostedCloudflareWorker({ clock });
    const envAfterUpgrade: KinloomWorkerEnv = {
      DB: legacyUpgradeDb,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'kinloom-self-hosted-session-secret-32chars',
    };
    const healthAfter = await selfHosted.fetch(
      new Request('https://hawthorne.archive.example/api/health'),
      envAfterUpgrade
    );
    expect(healthAfter.status).toBe(200);
    expect(await healthAfter.json()).toMatchObject({ ok: true, status: 'ok' });

    // Unauthenticated private GET /api/site-config exposes Hawthorne title & theme while redacting private branches
    const anonConfigRes = await selfHosted.fetch(
      new Request('https://hawthorne.archive.example/api/site-config'),
      envAfterUpgrade
    );
    expect(anonConfigRes.status).toBe(200);
    const anonConfigJson = (await anonConfigRes.json()) as {
      siteConfig: KinloomSiteConfig;
      mode: string;
      authenticated: boolean;
      enabledServerPlugins: string[];
    };
    expect(anonConfigJson.siteConfig.site.title).toBe('Hawthorne Family Archive');
    expect(anonConfigJson.siteConfig.theme?.accent).toBe('#3B5998');
    expect(anonConfigJson.siteConfig.branches).toEqual([]);
    expect(anonConfigJson.authenticated).toBe(false);
    expect(anonConfigJson.enabledServerPlugins).toEqual([
      RECIPES_PLUGIN_ID,
      MCP_SERVER_PLUGIN_ID,
      WEEKLY_DIGEST_PLUGIN_ID,
    ]);

    // Authenticated user receives full siteConfig including branches
    await legacyUpgradeDb
      .prepare(
        'INSERT INTO users (email, display_name, role, added_by, added_at, last_login_at) VALUES (?, ?, ?, ?, ?, NULL)'
      )
      .bind('steward@archive.example', 'Hawthorne Steward', 'admin', 'bootstrap', clock.nowIso())
      .run();
    const sessionTok = await signSessionToken({
      secret: envAfterUpgrade.SESSION_SECRET,
      clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'steward@archive.example',
        display_name: 'Hawthorne Steward',
        role: 'admin',
      },
    });
    const authConfigRes = await selfHosted.fetch(
      new Request('https://hawthorne.archive.example/api/site-config', {
        headers: { cookie: `${getSessionCookieName(true)}=${sessionTok}` },
      }),
      envAfterUpgrade
    );
    const authConfigJson = (await authConfigRes.json()) as {
      siteConfig: KinloomSiteConfig;
      authenticated: boolean;
    };
    expect(authConfigJson.authenticated).toBe(true);
    expect(authConfigJson.siteConfig.branches).toHaveLength(1);
    expect(authConfigJson.siteConfig.branches[0]?.id).toBe('hawthorne');
  });

  it('blocks generic overwrite when custom non-builtin server plugins are registered unless siteUpdateDeployHook or KINLOOM_DEPLOY_HOOK_URL is configured', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const customPlugin: KinloomServerPlugin = {
      id: 'family-custom-gedcom-sync',
      name: 'Custom GEDCOM Sync',
      version: '1.0.0',
      routes: [
        {
          method: 'GET',
          pathPrefix: '/api/plugins/custom-gedcom',
          minRole: 'admin',
          async handle() {
            return new Response('custom ok');
          },
        },
      ],
    };

    const classified = classifyWorkerServerPlugins([createRecipesServerPlugin(), customPlugin]);
    expect(classified).toEqual({
      enabledBuiltinPluginIds: [RECIPES_PLUGIN_ID],
      customServerPluginIds: ['family-custom-gedcom-sync'],
    });

    const nextPatchVersion = `${KINLOOM_WORKER_VERSION.split('.').slice(0, 2).join('.')}.${Number(KINLOOM_WORKER_VERSION.split('.')[2]) + 1}`;
    const nextTag = `v${nextPatchVersion}`;
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    let versionsUploaded = false;
    let webhookPayloads: Array<Record<string, unknown>> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('api.github.com/repos/Tiberriver256/kinloom/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: nextTag,
            name: `Kinloom ${nextTag}`,
            published_at: '2026-11-29T03:00:00Z',
            html_url: `https://github.com/Tiberriver256/kinloom/releases/tag/${nextTag}`,
            assets: [
              {
                name: `kinloom-${nextTag}.intoto.jsonl`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${nextTag}/kinloom-${nextTag}.intoto.jsonl`,
              },
              {
                name: `kinloom-worker-${nextTag}.mjs`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${nextTag}/kinloom-worker-${nextTag}.mjs`,
              },
              {
                name: `kinloom-release-manifest-${nextTag}.json`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${nextTag}/kinloom-release-manifest-${nextTag}.json`,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith(`kinloom-release-manifest-${nextTag}.json`)) {
        return new Response(
          JSON.stringify({
            worker_bundle: { filename: `kinloom-worker-${nextTag}.mjs`, sha256: bundleSha },
            migrations_manifest: { names: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'GET' && url.endsWith('/deployments')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: { deployments: [{ versions: [{ version_id: 'ver_custom_prev', percentage: 100 }] }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'POST' && url.endsWith('/versions')) {
        versionsUploaded = true;
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_bad' } }), { status: 200 });
      }
      if (url === 'https://hooks.example.com/rebuild-worker') {
        webhookPayloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === 'https://archive.example.com/api/health') {
        return new Response(JSON.stringify({ ok: true, status: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    await db
      .prepare(
        'INSERT OR REPLACE INTO users (email, display_name, role, added_by, added_at, last_login_at) VALUES (?, ?, ?, ?, ?, NULL)'
      )
      .bind('admin@archive.example', 'Admin', 'admin', 'bootstrap', clock.nowIso())
      .run();
    const sessionSecret = 'test-session-secret-32-chars-minimum';
    const adminToken = await signSessionToken({
      secret: sessionSecret,
      clock,
      ttlSeconds: 3600,
      payload: { kind: 'user', email: 'admin@archive.example', display_name: 'Admin', role: 'admin' },
    });
    const adminCookie = `${getSessionCookieName(true)}=${adminToken}`;

    const customWorker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      plugins: [createRecipesServerPlugin(), customPlugin],
      clock,
      siteUpdateFetch: mockFetch,
    });

    const baseEnv: KinloomWorkerEnv = {
      DB: db,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: sessionSecret,
      CLOUDFLARE_ACCOUNT_ID: 'acc_custom',
      CLOUDFLARE_WORKER_SCRIPT_NAME: 'custom-site',
      CLOUDFLARE_WORKERS_API_TOKEN: 'tok_custom',
      SITE_ORIGIN: 'https://archive.example.com',
    };

    // 1) Without deploy hook: preflight reports failing custom_plugins_guard and blocks generic overwrite
    const statusRes = await customWorker.fetch(
      new Request('https://archive.example.com/api/admin/updates', {
        headers: { cookie: adminCookie },
      }),
      baseEnv
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      preflight_checks: Array<{ id: string; status: string; detail: string }>;
    };
    const guardCheck = statusBody.preflight_checks.find((c) => c.id === 'custom_plugins_guard');
    expect(guardCheck?.status).toBe('fail');
    expect(guardCheck?.detail).toContain('family-custom-gedcom-sync');

    // Direct adapter guard also blocks applyRelease
    const directGuardAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.0',
      credentials: { accountId: 'acc_1', scriptName: 's_1', apiToken: 'tok_1' },
      healthCheckOrigin: 'https://archive.example.com',
      customServerPluginIds: ['family-custom-gedcom-sync'],
      fetchImpl: mockFetch,
    });
    const blockedDirect = await directGuardAdapter.applyRelease({
      release: {
        version: nextPatchVersion,
        tag: nextTag,
        published_at: '2026-11-29T03:00:00Z',
        bump_kind: 'patch',
        summary: 'Patch',
        highlights: [],
        sha256: bundleSha,
        provenance_url: `https://github.com/Tiberriver256/kinloom/releases/download/${nextTag}/kinloom-${nextTag}.intoto.jsonl`,
        release_url: `https://github.com/Tiberriver256/kinloom/releases/tag/${nextTag}`,
        requires_migrations: [],
        breaking_notes: null,
      },
      checkpoint: null,
    });
    expect(blockedDirect.ok).toBe(false);
    expect(blockedDirect.detail).toContain('family-custom-gedcom-sync');
    expect(versionsUploaded).toBe(false);

    // 2) With KINLOOM_DEPLOY_HOOK_URL (Option A escape hatch): preflight passes and triggers repo build webhook!
    await db
      .prepare(
        `INSERT INTO site_update_policy (id, mode, channel, auto_backup_before_update, auto_rollback_on_health_failure, maintenance_window_utc)
         VALUES (1, 'patch_only', 'stable', 1, 1, '03:00-05:00')`
      )
      .run();
    webhookPayloads = [];
    await customWorker.scheduled!(makeController(), {
      ...baseEnv,
      KINLOOM_DEPLOY_HOOK_URL: 'https://hooks.example.com/rebuild-worker',
    });
    expect(versionsUploaded).toBe(false);
    expect(webhookPayloads).toHaveLength(1);
    expect(webhookPayloads[0]).toMatchObject({
      event: 'kinloom.site_update',
      version: nextPatchVersion,
      tag: nextTag,
    });
  });

  it('rejects tampered SHA-256 bundle, missing digest/provenance, and destructive migrations before uploading', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const validSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    let uploadCalled = false;

    const badSql = 'DROP TABLE entities;';
    const badSha = await computeSha256Hex(badSql);
    const badMigPayload = JSON.stringify({
      version: '0.97.1',
      tag: 'v0.97.1',
      migrations: [{ name: '0010_bad.sql', sha256: badSha, sql: badSql }],
    });
    const badMigManifestSha = await computeSha256Hex(badMigPayload);
    const tamperedTestProv = `${VALID_PROVENANCE_JSONL}${await testSigstore.signBundle({
      sha256: badMigManifestSha,
      subjectName: 'kinloom-migrations-v0.97.1.json',
    })}\n`;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/versions')) {
        uploadCalled = true;
      }
      if (url.endsWith('.intoto.jsonl')) {
        return new Response(tamperedTestProv, { status: 200 });
      }
      if (url.endsWith('kinloom-worker-v0.97.1.mjs')) {
        return new Response('export default { fetch() { return new Response("TAMPERED"); } };', {
          status: 200,
        });
      }
      if (url.endsWith('kinloom-migrations-v0.97.1.json')) {
        return new Response(badMigPayload, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404, statusText: String(init?.method ?? 'GET') });
    };

    const selfUpdate = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.97.0',
      credentials: { accountId: 'acc_123', scriptName: 'kinloom-site', apiToken: 'tok_secret' },
      healthCheckOrigin: 'https://archive.example.com',
      fetchImpl: mockFetch,
      provenanceTrustedRoot: testSigstore.trustedRoot,
    });

    const baseRelease: SiteUpdateReleaseInfo = {
      version: '0.97.1',
      tag: 'v0.97.1',
      published_at: '2026-11-29T03:00:00Z',
      bump_kind: 'patch',
      summary: 'Patch',
      highlights: [],
      sha256: validSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-v0.97.1.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.97.1',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-worker-v0.97.1.mjs',
      migrations_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-migrations-v0.97.1.json',
      requires_migrations: [],
      breaking_notes: null,
    };

    // SHA-256 mismatch rejects before upload
    const tampered = await selfUpdate.applyRelease({ release: baseRelease, checkpoint: null });
    expect(tampered.ok).toBe(false);
    expect(tampered.detail).toContain('SHA-256 checksum mismatch');
    expect(uploadCalled).toBe(false);

    // Pre-safety rollback attack rejected
    const downgrade = await selfUpdate.applyRelease({
      release: { ...baseRelease, version: '0.96.0', tag: 'v0.96.0' },
      checkpoint: null,
    });
    expect(downgrade.ok).toBe(false);
    expect(downgrade.detail).toContain('rollback attack blocked');

    // Missing SHA-256 rejected
    const noSha = await selfUpdate.applyRelease({
      release: { ...baseRelease, sha256: null },
      checkpoint: null,
    });
    expect(noSha.ok).toBe(false);
    expect(noSha.detail).toContain('missing a required SHA-256');

    // Missing provenance URL rejected
    const noProv = await selfUpdate.applyRelease({
      release: { ...baseRelease, provenance_url: null },
      checkpoint: null,
    });
    expect(noProv.ok).toBe(false);
    expect(noProv.detail).toContain('SLSA provenance');

    // Destructive migration rejected
    const badMig = await selfUpdate.runMigrations({
      migrations: ['0010_bad.sql'],
      release: baseRelease,
    });
    expect(badMig.ok).toBe(false);
    expect(badMig.detail).toContain('non-additive SQL');

    // Validate SQL helper edge cases
    expect(validateAdditiveMigrationSql('-- only comments\n').ok).toBe(false);
    expect(validateAdditiveMigrationSql('CREATE TABLE foo (id TEXT);').ok).toBe(false);
  });

  it('automatically rolls back to previous Worker Version ID when /api/health fails and logs every step in site_update_runs', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const promotedVersionIds: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('api.github.com/repos/Tiberriver256/kinloom/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.97.1',
            name: 'Kinloom v0.97.1',
            published_at: '2026-11-29T03:00:00Z',
            html_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.97.1',
            assets: [
              {
                name: 'kinloom-v0.97.1.intoto.jsonl',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-v0.97.1.intoto.jsonl',
              },
              {
                name: 'kinloom-worker-v0.97.1.mjs',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-worker-v0.97.1.mjs',
              },
              {
                name: 'kinloom-release-manifest-v0.97.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-release-manifest-v0.97.1.json',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('kinloom-release-manifest-v0.97.1.json')) {
        return new Response(
          JSON.stringify({
            worker_bundle: { filename: 'kinloom-worker-v0.97.1.mjs', sha256: bundleSha },
            migrations_manifest: { names: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('.intoto.jsonl')) {
        return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      }
      if (url.endsWith('kinloom-worker-v0.97.1.mjs')) {
        return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      }
      if (method === 'GET' && url.endsWith('/deployments')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: { deployments: [{ versions: [{ version_id: 'ver_stable_prev', percentage: 100 }] }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'POST' && url.endsWith('/versions')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_broken_new' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'POST' && url.endsWith('/deployments')) {
        const body = JSON.parse(String(init?.body)) as { versions: Array<{ version_id: string }> };
        promotedVersionIds.push(body.versions[0]!.version_id);
        return new Response(JSON.stringify({ success: true, result: { id: 'dep_ok' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://archive.example.com/api/health') {
        return new Response(JSON.stringify({ status: 'degraded' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const selfUpdate = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.97.0',
      credentials: { accountId: 'acc_123', scriptName: 'kinloom-site', apiToken: 'tok_secret' },
      healthCheckOrigin: 'https://archive.example.com',
      fetchImpl: mockFetch,
      provenanceTrustedRoot: testSigstore.trustedRoot,
    });
    const adapter = new D1SiteUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.97.0',
      fetchImpl: mockFetch,
      deployHook: selfUpdate,
    });

    const service = new SiteUpdateService(adapter, clock);
    const result = await service.applyUpdate(
      { target_version: '0.97.1', create_backup: true, confirm_major_upgrade: false },
      'admin@example.com'
    );

    expect(result.run.status).toBe('rolled_back');
    expect(promotedVersionIds).toEqual(['ver_broken_new', 'ver_stable_prev']);

    const persistedRuns = await adapter.listRuns();
    expect(persistedRuns).toHaveLength(1);
    expect(persistedRuns[0]?.status).toBe('rolled_back');
    expect(persistedRuns[0]?.steps.some((s) => s.step === 'health_check' && s.status === 'fail')).toBe(true);
    expect(persistedRuns[0]?.steps.some((s) => s.step === 'rollback' && s.status === 'pass')).toBe(true);
  });

  it('handles scheduled() cron handler: manual skip, outside-window skip, patch_only skips minor, minor_and_patch applies', async () => {
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const [majorPart = '0', minorPart = '0'] = KINLOOM_WORKER_VERSION.split('.');
    const nextMinorVersion = `${Number(majorPart)}.${Number(minorPart) + 1}.0`;
    const minorTag = `v${nextMinorVersion}`;
    let releaseFetches = 0;
    const promotedVersions: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('api.github.com/repos/Tiberriver256/kinloom/releases/latest')) {
        releaseFetches += 1;
        return new Response(
          JSON.stringify({
            tag_name: minorTag,
            name: `Kinloom ${minorTag}`,
            published_at: '2026-11-29T03:00:00Z',
            html_url: `https://github.com/Tiberriver256/kinloom/releases/tag/${minorTag}`,
            assets: [
              {
                name: `kinloom-${minorTag}.intoto.jsonl`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${minorTag}/kinloom-${minorTag}.intoto.jsonl`,
              },
              {
                name: `kinloom-worker-${minorTag}.mjs`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${minorTag}/kinloom-worker-${minorTag}.mjs`,
              },
              {
                name: `kinloom-release-manifest-${minorTag}.json`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${minorTag}/kinloom-release-manifest-${minorTag}.json`,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith(`kinloom-release-manifest-${minorTag}.json`)) {
        return new Response(
          JSON.stringify({
            worker_bundle: { filename: `kinloom-worker-${minorTag}.mjs`, sha256: bundleSha },
            migrations_manifest: { names: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('.intoto.jsonl')) {
        return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      }
      if (url.endsWith(`kinloom-worker-${minorTag}.mjs`)) {
        return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      }
      if (method === 'GET' && url.endsWith('/deployments')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: { deployments: [{ versions: [{ version_id: 'ver_cron_prev', percentage: 100 }] }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'POST' && url.endsWith('/versions')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_cron_098' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'POST' && url.endsWith('/deployments')) {
        const body = JSON.parse(String(init?.body)) as { versions: Array<{ version_id: string }> };
        promotedVersions.push(body.versions[0]!.version_id);
        return new Response(JSON.stringify({ success: true, result: { id: 'dep_cron_098' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://archive.example.com/api/health') {
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const baseEnv: KinloomWorkerEnv = {
      DB: db,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'test-session-secret-32-chars-minimum',
      CLOUDFLARE_ACCOUNT_ID: 'acc_cron',
      CLOUDFLARE_WORKER_SCRIPT_NAME: 'kinloom-cron',
      CLOUDFLARE_WORKERS_API_TOKEN: 'tok_cron',
      SITE_ORIGIN: 'https://archive.example.com',
    };

    const seedPolicy = async (mode: 'manual' | 'patch_only' | 'minor_and_patch', windowUtc: string) => {
      await db
        .prepare(
          `INSERT INTO site_update_policy (id, mode, channel, auto_backup_before_update, auto_rollback_on_health_failure, maintenance_window_utc)
           VALUES (1, ?, 'stable', 1, 1, ?)
           ON CONFLICT(id) DO UPDATE SET mode = excluded.mode, maintenance_window_utc = excluded.maintenance_window_utc`
        )
        .bind(mode, windowUtc)
        .run();
    };

    // 1) manual policy -> skips without fetching GitHub
    await seedPolicy('manual', '03:00-05:00');
    const manualWorker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      clock: new FixedClock(new Date('2026-11-29T03:30:00Z')),
      siteUpdateFetch: mockFetch,
    });
    await manualWorker.scheduled!(makeController(), baseEnv);
    expect(releaseFetches).toBe(0);
    expect(promotedVersions).toEqual([]);

    // 2) outside maintenance window (12:00 UTC vs 03:00-05:00) -> skips without fetching GitHub
    await seedPolicy('minor_and_patch', '03:00-05:00');
    const outsideWindowWorker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      clock: new FixedClock(new Date('2026-11-29T12:00:00Z')),
      siteUpdateFetch: mockFetch,
    });
    await outsideWindowWorker.scheduled!(makeController(), baseEnv);
    expect(releaseFetches).toBe(0);
    expect(promotedVersions).toEqual([]);

    // 3) patch_only inside window with minor release (0.98.0) -> checks feed, skips minor
    await seedPolicy('patch_only', '03:00-05:00');
    const patchOnlyWorker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      clock: new FixedClock(new Date('2026-11-29T03:30:00Z')),
      siteUpdateFetch: mockFetch,
    });
    await patchOnlyWorker.scheduled!(makeController(), baseEnv);
    expect(releaseFetches).toBe(1);
    expect(promotedVersions).toEqual([]);

    // 4) minor_and_patch inside window -> applies minor release automatically
    await seedPolicy('minor_and_patch', '03:00-05:00');
    const minorAndPatchWorker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      clock: new FixedClock(new Date('2026-11-29T03:30:00Z')),
      siteUpdateFetch: mockFetch,
      siteUpdateProvenanceTrustedRoot: testSigstore.trustedRoot,
    });
    await minorAndPatchWorker.scheduled!(makeController(), baseEnv);
    expect(promotedVersions).toEqual(['ver_cron_098']);

    const runRow = await db
      .prepare(
        'SELECT status, trigger_source, to_version FROM site_update_runs ORDER BY started_at DESC LIMIT 1'
      )
      .first<{ status: string; trigger_source: string; to_version: string }>();
    expect(runRow).toEqual({
      status: 'succeeded',
      trigger_source: 'auto_policy',
      to_version: nextMinorVersion,
    });

    // 5) unconfigured Worker (no credentials, no deployHook) -> skips cleanly
    const unconfiguredEnv: KinloomWorkerEnv = {
      DB: db,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'test-session-secret-32-chars-minimum',
    };
    const fetchesBefore = releaseFetches;
    await minorAndPatchWorker.scheduled!(makeController(), unconfiguredEnv);
    expect(releaseFetches).toBe(fetchesBefore);
  });

  it('always gives siteUpdateDeployHook precedence over built-in CloudflareWorkersSelfUpdateAdapter', async () => {
    const customApply = vi.fn(async () => ({ ok: true, detail: 'Custom deploy hook executed.' }));
    const customHealth = vi.fn(async () => ({ ok: true, detail: 'Custom health OK.' }));
    const customRollback = vi.fn(async () => ({ ok: true, detail: 'Custom rollback OK.' }));

    const nextPatchVersion = `${KINLOOM_WORKER_VERSION.split('.').slice(0, 2).join('.')}.${Number(KINLOOM_WORKER_VERSION.split('.')[2]) + 1}`;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('api.github.com')) {
        return new Response(
          JSON.stringify({
            tag_name: `v${nextPatchVersion}`,
            name: `Kinloom v${nextPatchVersion}`,
            published_at: '2026-11-29T03:00:00Z',
            html_url: `https://github.com/Tiberriver256/kinloom/releases/tag/v${nextPatchVersion}`,
            assets: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Built-in Cloudflare API should not have been called: ${url}`);
    };

    const worker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      clock: new FixedClock(new Date('2026-11-29T03:30:00Z')),
      siteUpdateFetch: mockFetch,
      siteUpdateDeployHook: {
        applyRelease: customApply,
        verifyPostUpdateHealth: customHealth,
        rollbackToCheckpoint: customRollback,
      },
    });

    await worker.scheduled!(makeController(), {
      DB: db,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'test-session-secret-32-chars-minimum',
      CLOUDFLARE_ACCOUNT_ID: 'acc_should_be_ignored',
      CLOUDFLARE_WORKER_SCRIPT_NAME: 'script_should_be_ignored',
      CLOUDFLARE_WORKERS_API_TOKEN: 'tok_should_be_ignored',
      SITE_ORIGIN: 'https://archive.example.com',
    });

    expect(customApply).toHaveBeenCalledTimes(1);
    expect(customHealth).toHaveBeenCalledTimes(1);
  });

  it('covers SPA upload error branches, webhook deploy hook edge cases, selfHostedEntry env/D1 fallbacks, and runtimeConfigStore edge cases', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const validIndex = await buildSampleSpaAssetEntry(
      '/index.html',
      '<html></html>',
      'text/html; charset=utf-8'
    );
    const validSpaJson = JSON.stringify({
      version: '0.99.1',
      tag: 'v0.99.1',
      files: [validIndex],
    });
    const validSpaSha = await computeSha256Hex(validSpaJson);
    const signSpaProv = async (spaSha: string): Promise<string> =>
      `${VALID_PROVENANCE_JSONL}${await testSigstore.signBundle({
        sha256: spaSha,
        subjectName: 'kinloom-spa-assets-v0.99.1.json',
      })}\n`;
    const validSpaProv = await signSpaProv(validSpaSha);

    const makeAdapter = (fetchImpl: typeof fetch) =>
      new CloudflareWorkersSelfUpdateAdapter({
        db,
        bucket,
        clock,
        currentVersion: '0.99.0',
        credentials: { accountId: 'acc_1', scriptName: 'script_1', apiToken: 'tok_1' },
        healthCheckOrigin: 'https://archive.example.com',
        fetchImpl,
        provenanceTrustedRoot: testSigstore.trustedRoot,
      });

    const spaBaseRelease: SiteUpdateReleaseInfo = {
      version: '0.99.1',
      tag: 'v0.99.1',
      published_at: '2026-11-29T03:00:00Z',
      bump_kind: 'patch',
      summary: 'Patch',
      highlights: [],
      sha256: bundleSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-v0.99.1.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.1',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-worker-v0.99.1.mjs',
      spa_assets_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-spa-assets-v0.99.1.json',
      spa_assets_sha256: validSpaSha,
      requires_migrations: [],
      breaking_notes: null,
    };

    // 1) Missing spa_assets_sha256 when spa_assets_url is set
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          return new Response(SAMPLE_WORKER_BUNDLE);
        }).applyRelease({
          release: { ...spaBaseRelease, spa_assets_sha256: null },
          checkpoint: null,
        })
      ).detail
    ).toContain('missing a required SPA assets SHA-256');

    // 2) SPA download HTTP 500
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(validSpaProv);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response('err', { status: 500 });
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('Failed to download SPA assets bundle');

    // 3) Tampered SPA SHA-256
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(validSpaProv);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response('{"tampered":true}');
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('SPA assets SHA-256 checksum mismatch');

    // 4) Malformed SPA JSON (matching sha256)
    const badJsonBytes = '{malformed';
    const badJsonSha = await computeSha256Hex(badJsonBytes);
    const badJsonProv = await signSpaProv(badJsonSha);
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(badJsonProv);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response(badJsonBytes);
        }).applyRelease({
          release: { ...spaBaseRelease, spa_assets_sha256: badJsonSha },
          checkpoint: null,
        })
      ).detail
    ).toContain('malformed JSON');

    // 5) Empty SPA files array
    const emptyFilesText = JSON.stringify({ files: [] });
    const emptyFilesSha = await computeSha256Hex(emptyFilesText);
    const emptyFilesProv = await signSpaProv(emptyFilesSha);
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(emptyFilesProv);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response(emptyFilesText);
        }).applyRelease({
          release: { ...spaBaseRelease, spa_assets_sha256: emptyFilesSha },
          checkpoint: null,
        })
      ).detail
    ).toContain('zero files');

    // 6) Invalid SPA file entry & mismatched 32-hex Cloudflare asset hash
    const invalidEntryText = JSON.stringify({ files: [{ path: 'no-leading-slash', hash: 'abc', size: 1 }] });
    const invalidEntrySha = await computeSha256Hex(invalidEntryText);
    const invalidEntryProv = await signSpaProv(invalidEntrySha);
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(invalidEntryProv);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response(invalidEntryText);
        }).applyRelease({
          release: { ...spaBaseRelease, spa_assets_sha256: invalidEntrySha },
          checkpoint: null,
        })
      ).detail
    ).toContain('invalid file entry');

    const mismatchedHashText = JSON.stringify({
      files: [{ ...validIndex, hash: '0'.repeat(32) }],
    });
    const mismatchedHashSha = await computeSha256Hex(mismatchedHashText);
    const mismatchedHashProv = await signSpaProv(mismatchedHashSha);
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(mismatchedHashProv);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response(mismatchedHashText);
        }).applyRelease({
          release: { ...spaBaseRelease, spa_assets_sha256: mismatchedHashSha },
          checkpoint: null,
        })
      ).detail
    ).toContain('32-hex asset hash mismatch');

    // 7) Failed /assets-upload-session, unknown bucket hash, failed bucket upload, and missing completion JWT
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(validSpaProv);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          if (u.endsWith('.json')) return new Response(validSpaJson);
          return new Response('bad gateway', { status: 502 });
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('assets upload session failed');

    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(validSpaProv);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          if (u.endsWith('.json')) return new Response(validSpaJson);
          return new Response(
            JSON.stringify({ success: true, result: { jwt: 'jwt_1', buckets: [['f'.repeat(32)]] } })
          );
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('unknown file hash');

    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(validSpaProv);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          if (u.endsWith('.json')) return new Response(validSpaJson);
          if (u.endsWith('/assets-upload-session')) {
            return new Response(
              JSON.stringify({ success: true, result: { jwt: 'jwt_1', buckets: [[validIndex.hash]] } })
            );
          }
          return new Response('upload error', { status: 500 });
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('assets bucket upload failed');

    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(validSpaProv);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          if (u.endsWith('.json')) return new Response(validSpaJson);
          if (u.endsWith('/assets-upload-session')) {
            return new Response(
              JSON.stringify({ success: true, result: { jwt: 'jwt_1', buckets: [[validIndex.hash]] } })
            );
          }
          return new Response(JSON.stringify({ success: true, result: {} }));
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('without returning a completion JWT');

    // 8) Webhook deploy hook edge cases (malformed URL, HTTP URL, 500 status, network throw, fallback vs no-fallback rollback)
    expect(
      (
        await createWebhookSiteUpdateDeployHook({
          deployHookUrl: ':::bad',
          healthCheckOrigin: 'https://archive.example.com',
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).ok
    ).toBe(false);
    expect(
      (
        await createWebhookSiteUpdateDeployHook({
          deployHookUrl: 'http://insecure.example.com/hook',
          healthCheckOrigin: 'https://archive.example.com',
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).ok
    ).toBe(false);
    expect(
      (
        await createWebhookSiteUpdateDeployHook({
          deployHookUrl: 'https://hooks.example.com/fail',
          healthCheckOrigin: 'https://archive.example.com',
          fetchImpl: async () => new Response('err', { status: 500 }),
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).ok
    ).toBe(false);
    expect(
      (
        await createWebhookSiteUpdateDeployHook({
          deployHookUrl: 'https://hooks.example.com/throw',
          healthCheckOrigin: 'https://archive.example.com',
          fetchImpl: async () => {
            throw new Error('hook unreachable');
          },
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).ok
    ).toBe(false);

    const noFallbackHook = createWebhookSiteUpdateDeployHook({
      deployHookUrl: 'https://hooks.example.com/ok',
      healthCheckOrigin: 'https://archive.example.com',
      fetchImpl: async () => new Response('ok', { status: 200 }),
    });
    expect((await noFallbackHook.verifyPostUpdateHealth('0.99.1')).ok).toBe(true);
    expect(
      (
        await noFallbackHook.rollbackToCheckpoint({
          checkpoint: {
            checkpoint_id: 'chk_1',
            created_at: '2026-11-29T03:00:00Z',
            created_by: 'admin@example.com',
            from_version: '0.99.0',
            target_version: '0.99.1',
            head_revision_id: 1,
            entity_count: 1,
            schema_migration_level: '0010_site_update_runtime.sql',
            backup_ref: 'r2://backups/updates/chk_1.json',
            d1_bookmark: 'd1-rev-1',
            note: null,
          },
          restoreDataSnapshot: false,
        })
      ).ok
    ).toBe(false);

    const withFallbackHook = createWebhookSiteUpdateDeployHook({
      deployHookUrl: 'https://hooks.example.com/ok',
      healthCheckOrigin: 'https://archive.example.com',
      fallbackRollbackHook: {
        async getCurrentWorkerVersionId() {
          return 'ver_fb_1';
        },
        async runMigrations() {
          return { ok: true, detail: 'fb mig ok' };
        },
        async rollbackToCheckpoint() {
          return { ok: true, detail: 'fb rollback ok' };
        },
      },
    });
    expect(await withFallbackHook.getCurrentWorkerVersionId!()).toBe('ver_fb_1');
    expect((await withFallbackHook.runMigrations!({ migrations: [], release: null })).ok).toBe(true);
    expect(
      (
        await withFallbackHook.rollbackToCheckpoint({
          checkpoint: {
            checkpoint_id: 'chk_1',
            created_at: '2026-11-29T03:00:00Z',
            created_by: 'admin@example.com',
            from_version: '0.99.0',
            target_version: '0.99.1',
            head_revision_id: 1,
            entity_count: 1,
            schema_migration_level: '0010_site_update_runtime.sql',
            backup_ref: 'r2://backups/updates/chk_1.json',
            d1_bookmark: 'd1-rev-1',
            note: null,
          },
          restoreDataSnapshot: false,
        })
      ).detail
    ).toBe('fb rollback ok');

    // 9) selfHostedEntry & runtimeConfigStore edge cases
    expect(
      buildFallbackSiteConfigFromEnv({ SITE_ORIGIN: 'https://alder-archive.workers.dev' }).site.title
    ).toBe('Alder Family Archive');
    expect(buildFallbackSiteConfigFromEnv({ SITE_ORIGIN: ':::invalid' }).site.title).toBe('Family Archive');

    const shDb = (await mf.getD1Database('SELF_HOSTED_DB')) as unknown as D1Database;
    expect(await loadSiteRuntimeConfig(shDb)).toBeNull();
    expect(await ensureSiteUpdateCheckpointsWorkerVersionColumn(shDb)).toBe(false);
    expect(
      await persistSiteRuntimeConfig(shDb, {
        siteConfig: SYNTHETIC_SITE_CONFIG,
        updatedAt: clock.nowIso(),
      })
    ).toBe(false);

    const selfHosted = createSelfHostedCloudflareWorker({ clock });
    const shEnv: KinloomWorkerEnv = {
      DB: shDb,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'kinloom-self-hosted-session-secret-32chars',
      ARCHIVE_MODE: 'public',
      SITE_ORIGIN: 'https://mercer-archive.workers.dev',
      CF_WEB_ANALYTICS_TOKEN: '0123456789abcdef0123456789abcdef',
    };
    // Fallback boot (autoBootstraps D1 + derives Mercer Family Archive from SITE_ORIGIN + HEAD /api/health)
    const headHealth = await selfHosted.fetch(
      new Request('https://mercer-archive.workers.dev/api/health', { method: 'HEAD' }),
      shEnv
    );
    expect(headHealth.status).toBe(200);

    const fallbackCfgRes = await selfHosted.fetch(
      new Request('https://mercer-archive.workers.dev/api/site-config'),
      shEnv
    );
    const fallbackCfg = (await fallbackCfgRes.json()) as { siteConfig: KinloomSiteConfig };
    expect(fallbackCfg.siteConfig.site.title).toBe('Mercer Family Archive');

    // Override via KINLOOM_SITE_CONFIG_JSON with siteConfig.plugins aliases + scheduled()
    const envJsonConfig = JSON.stringify({
      schemaVersion: 1,
      site: {
        title: 'Env Configured Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
      },
      plugins: ['recipes', 'open-finance', 'book-publishing', 'page-visit-stats', 'pronunciation'],
    });
    const envCfgRes = await selfHosted.fetch(
      new Request('https://mercer-archive.workers.dev/api/site-config'),
      { ...shEnv, KINLOOM_SITE_CONFIG_JSON: envJsonConfig }
    );
    const envCfg = (await envCfgRes.json()) as {
      siteConfig: KinloomSiteConfig;
      enabledServerPlugins: string[];
    };
    expect(envCfg.siteConfig.site.title).toBe('Env Configured Archive');
    expect(envCfg.enabledServerPlugins).toContain(RECIPES_PLUGIN_ID);

    // Malformed KINLOOM_SITE_CONFIG_JSON falls back cleanly to D1 site_runtime_config
    const malformedEnvRes = await selfHosted.fetch(
      new Request('https://mercer-archive.workers.dev/api/site-config'),
      { ...shEnv, KINLOOM_SITE_CONFIG_JSON: '{not-valid-json' }
    );
    expect(malformedEnvRes.status).toBe(200);

    await selfHosted.scheduled!(makeController(), shEnv);

    // Corrupted worker_options_json in site_runtime_config degrades to {}
    await shDb
      .prepare('UPDATE site_runtime_config SET worker_options_json = ? WHERE id = 1')
      .bind('[]')
      .run();
    expect((await loadSiteRuntimeConfig(shDb))?.workerOptions).toEqual({});
    await shDb
      .prepare('UPDATE site_runtime_config SET worker_options_json = ? WHERE id = 1')
      .bind('{bad-json')
      .run();
    expect((await loadSiteRuntimeConfig(shDb))?.workerOptions).toEqual({});
  });

  it('covers adapter failure branches, legacy D1 schema fallback, and release artifact packaging (bundled Worker + SPA assets)', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);

    const makeAdapter = (fetchImpl: typeof fetch) =>
      new CloudflareWorkersSelfUpdateAdapter({
        db,
        bucket,
        clock,
        currentVersion: '0.97.0',
        credentials: { accountId: 'acc_1', scriptName: 'script_1', apiToken: 'tok_1' },
        healthCheckOrigin: 'https://archive.example.com',
        fetchImpl,
        provenanceTrustedRoot: testSigstore.trustedRoot,
      });

    // getCurrentWorkerVersionId handles non-OK, empty deployments, and thrown errors
    expect(
      await makeAdapter(async () => new Response('err', { status: 500 })).getCurrentWorkerVersionId()
    ).toBeNull();
    expect(
      await makeAdapter(
        async () => new Response(JSON.stringify({ success: true, result: { deployments: [] } }))
      ).getCurrentWorkerVersionId()
    ).toBeNull();
    expect(
      await makeAdapter(async () => {
        throw new Error('network down');
      }).getCurrentWorkerVersionId()
    ).toBeNull();

    // runMigrations edge cases
    const emptyMig = await makeAdapter(async () => new Response('')).runMigrations({
      migrations: [],
      release: null,
    });
    expect(emptyMig.ok).toBe(true);

    const noRelMig = await makeAdapter(async () => new Response('')).runMigrations({
      migrations: ['0010.sql'],
      release: null,
    });
    expect(noRelMig.ok).toBe(false);

    const baseRelease: SiteUpdateReleaseInfo = {
      version: '0.97.1',
      tag: 'v0.97.1',
      published_at: '2026-11-29T03:00:00Z',
      bump_kind: 'patch',
      summary: 'Patch',
      highlights: [],
      sha256: bundleSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-v0.97.1.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.97.1',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-worker-v0.97.1.mjs',
      migrations_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-migrations-v0.97.1.json',
      requires_migrations: [],
      breaking_notes: null,
    };

    expect(
      (
        await makeAdapter(async () => new Response('')).runMigrations({
          migrations: ['0010.sql'],
          release: { ...baseRelease, migrations_url: 'http://evil.example.com/m.json' },
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await makeAdapter(async () => new Response('err', { status: 404 })).runMigrations({
          migrations: ['0010.sql'],
          release: baseRelease,
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await makeAdapter(
          async () => new Response(JSON.stringify({ version: '0.97.1', tag: 'v0.97.1', migrations: [] }))
        ).runMigrations({ migrations: ['0010_missing.sql'], release: baseRelease })
      ).ok
    ).toBe(false);

    expect(
      (
        await makeAdapter(
          async () =>
            new Response(
              JSON.stringify({
                version: '0.97.1',
                tag: 'v0.97.1',
                migrations: [{ name: '0010.sql', sha256: '0'.repeat(64), sql: ADDITIVE_MIGRATION_SQL }],
              })
            )
        ).runMigrations({ migrations: ['0010.sql'], release: baseRelease })
      ).ok
    ).toBe(false);

    // SQL execution failure on non-existent table
    const brokenAlterSql = 'ALTER TABLE nonexistent_table ADD COLUMN foo TEXT;';
    const brokenAlterSha = await computeSha256Hex(brokenAlterSql);
    expect(
      (
        await makeAdapter(
          async () =>
            new Response(
              JSON.stringify({
                version: '0.97.1',
                tag: 'v0.97.1',
                migrations: [{ name: '0010_broken.sql', sha256: brokenAlterSha, sql: brokenAlterSql }],
              })
            )
        ).runMigrations({ migrations: ['0010_broken.sql'], release: baseRelease })
      ).ok
    ).toBe(false);

    // Re-running additive migration with ALTER TABLE ADD COLUMN tolerates duplicate column name
    const migSha = await computeSha256Hex(ADDITIVE_MIGRATION_SQL);
    const idempotentMigPayload = JSON.stringify({
      version: '0.97.1',
      tag: 'v0.97.1',
      migrations: [{ name: '0010.sql', sha256: migSha, sql: ADDITIVE_MIGRATION_SQL }],
    });
    const idempotentMigProv = `${await testSigstore.signBundle({
      sha256: await computeSha256Hex(idempotentMigPayload),
      subjectName: 'kinloom-migrations-v0.97.1.json',
    })}\n`;
    const idempotentAdapter = makeAdapter(async (input) => {
      if (String(input).endsWith('.intoto.jsonl')) {
        return new Response(idempotentMigProv, { status: 200 });
      }
      return new Response(idempotentMigPayload);
    });
    expect(
      (await idempotentAdapter.runMigrations({ migrations: ['0010.sql'], release: baseRelease })).ok
    ).toBe(true);
    expect(
      (await idempotentAdapter.runMigrations({ migrations: ['0010.sql'], release: baseRelease })).ok
    ).toBe(true);

    // Health probe: plain text 200 OK, unhealthy JSON (ok: false & status: 'degraded'), and thrown fetch error
    expect(
      (await makeAdapter(async () => new Response('ok', { status: 200 })).verifyPostUpdateHealth('0.97.1')).ok
    ).toBe(true);
    expect(
      (
        await makeAdapter(
          async () =>
            new Response(JSON.stringify({ ok: false }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
        ).verifyPostUpdateHealth('0.97.1')
      ).ok
    ).toBe(false);
    expect(
      (
        await makeAdapter(
          async () =>
            new Response(JSON.stringify({ status: 'degraded' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
        ).verifyPostUpdateHealth('0.97.1')
      ).ok
    ).toBe(false);
    expect(
      (
        await makeAdapter(async () => {
          throw new Error('ECONNRESET');
        }).verifyPostUpdateHealth('0.97.1')
      ).ok
    ).toBe(false);

    // Provenance verification failure paths + bundle download HTTP 500
    expect(
      (
        await makeAdapter(async () => new Response('missing', { status: 404 })).applyRelease({
          release: baseRelease,
          checkpoint: null,
        })
      ).ok
    ).toBe(false);
    expect(
      (
        await makeAdapter(async () => new Response('   ', { status: 200 })).applyRelease({
          release: baseRelease,
          checkpoint: null,
        })
      ).ok
    ).toBe(false);
    expect(
      (
        await makeAdapter(async () => new Response('{bad-json', { status: 200 })).applyRelease({
          release: baseRelease,
          checkpoint: null,
        })
      ).ok
    ).toBe(false);
    expect(
      (
        await makeAdapter(async () => new Response('[]', { status: 200 })).applyRelease({
          release: baseRelease,
          checkpoint: null,
        })
      ).ok
    ).toBe(false);

    // DSSE provenance payload verification: matching signed Sigstore bundle succeeds, mismatched or corrupt base64 rejected
    const mismatchDsseBundle = await testSigstore.signBundle({ sha256: 'f'.repeat(64) });
    const mismatchRes = await makeAdapter(async (input) => {
      if (String(input).endsWith('.intoto.jsonl')) return new Response(mismatchDsseBundle);
      return new Response(SAMPLE_WORKER_BUNDLE);
    }).applyRelease({ release: baseRelease, checkpoint: null });
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.detail).toContain('subject digest does not match');

    const corruptDsseRes = await makeAdapter(async (input) => {
      if (String(input).endsWith('.intoto.jsonl')) {
        return new Response(
          JSON.stringify({
            dsseEnvelope: {
              payloadType: 'application/vnd.in-toto+json',
              payload: '!!!not-valid-base64!!!',
              signatures: [{ sig: 'AAAA' }],
            },
            verificationMaterial: {},
          })
        );
      }
      return new Response(SAMPLE_WORKER_BUNDLE);
    }).applyRelease({ release: baseRelease, checkpoint: null });
    expect(corruptDsseRes.ok).toBe(false);
    expect(corruptDsseRes.detail).toContain('DSSE payload could not be decoded');

    const matchingDsseBundle = await testSigstore.signBundle({ sha256: bundleSha });
    const matchingDsseRes = await makeAdapter(async (input) => {
      const u = String(input);
      if (u.endsWith('.intoto.jsonl')) return new Response(matchingDsseBundle);
      if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
      if (u.endsWith('/versions')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_dsse_ok' } }));
      }
      if (u.endsWith('/deployments')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'dep_dsse_ok' } }));
      }
      return new Response('not found', { status: 404 });
    }).applyRelease({ release: baseRelease, checkpoint: null });
    expect(matchingDsseRes.ok).toBe(true);

    // Multi-line .intoto.jsonl bundle: succeeds when a later line matches bundleSha, rejects when no line matches
    const multiLineMatchingBundle = `${mismatchDsseBundle}\n\n${matchingDsseBundle}\n`;
    const multiLineMatchRes = await makeAdapter(async (input) => {
      const u = String(input);
      if (u.endsWith('.intoto.jsonl')) return new Response(multiLineMatchingBundle);
      if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
      if (u.endsWith('/versions')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_multiline_ok' } }));
      }
      if (u.endsWith('/deployments')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'dep_multiline_ok' } }));
      }
      return new Response('not found', { status: 404 });
    }).applyRelease({ release: baseRelease, checkpoint: null });
    expect(multiLineMatchRes.ok).toBe(true);

    const multiLineMismatchBundle = `${mismatchDsseBundle}\n${mismatchDsseBundle}\n`;
    const multiLineMismatchRes = await makeAdapter(async (input) => {
      if (String(input).endsWith('.intoto.jsonl')) return new Response(multiLineMismatchBundle);
      return new Response(SAMPLE_WORKER_BUNDLE);
    }).applyRelease({ release: baseRelease, checkpoint: null });
    expect(multiLineMismatchRes.ok).toBe(false);
    expect(multiLineMismatchRes.detail).toContain('subject digest does not match');

    // runMigrations records applied migrations into Wrangler d1_migrations ledger when present (idempotently)
    await db
      .prepare(
        'CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT NOT NULL)'
      )
      .run();
    const ledgerMigPayload = JSON.stringify({
      version: '0.97.1',
      tag: 'v0.97.1',
      migrations: [{ name: '0011_ledger_smoke.sql', sha256: migSha, sql: ADDITIVE_MIGRATION_SQL }],
    });
    const ledgerMigProv = `${await testSigstore.signBundle({
      sha256: await computeSha256Hex(ledgerMigPayload),
      subjectName: 'kinloom-migrations-v0.97.1.json',
    })}\n`;
    const ledgerMigAdapter = makeAdapter(async (input) => {
      if (String(input).endsWith('.intoto.jsonl')) {
        return new Response(ledgerMigProv, { status: 200 });
      }
      return new Response(ledgerMigPayload);
    });
    expect(
      (await ledgerMigAdapter.runMigrations({ migrations: ['0011_ledger_smoke.sql'], release: baseRelease }))
        .ok
    ).toBe(true);
    // Re-running ignores duplicates cleanly
    expect(
      (await ledgerMigAdapter.runMigrations({ migrations: ['0011_ledger_smoke.sql'], release: baseRelease }))
        .ok
    ).toBe(true);
    const ledgerRows = await db
      .prepare("SELECT name FROM d1_migrations WHERE name = '0011_ledger_smoke.sql'")
      .all<{ name: string }>();
    expect(ledgerRows.results).toHaveLength(1);
    await db.prepare('DROP TABLE IF EXISTS d1_migrations').run();
    expect(
      (
        await makeAdapter(async (input) => {
          if (String(input).endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          return new Response('bundle unavailable', { status: 500 });
        }).applyRelease({ release: baseRelease, checkpoint: null })
      ).ok
    ).toBe(false);

    // Upload failure (JSON & non-JSON) & deployment promotion failure
    const uploadFailAdapter = makeAdapter(async (input) => {
      const url = String(input);
      if (url.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      if (url.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      return new Response(
        JSON.stringify({ success: false, errors: [{ message: 'Script limit exceeded' }] }),
        {
          status: 400,
        }
      );
    });
    const uploadFail = await uploadFailAdapter.applyRelease({ release: baseRelease, checkpoint: null });
    expect(uploadFail.ok).toBe(false);
    expect(uploadFail.detail).toContain('Script limit exceeded');

    const uploadNonJsonAdapter = makeAdapter(async (input) => {
      const url = String(input);
      if (url.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      if (url.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      return new Response('<html>502</html>', { status: 502 });
    });
    expect((await uploadNonJsonAdapter.applyRelease({ release: baseRelease, checkpoint: null })).ok).toBe(
      false
    );

    const promoteFailAdapter = makeAdapter(async (input, init) => {
      const url = String(input);
      if (url.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      if (url.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      if (url.endsWith('/versions')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_x' } }), { status: 200 });
      }
      return new Response('bad gateway', { status: 502, statusText: String(init?.method) });
    });
    const promoteFail = await promoteFailAdapter.applyRelease({ release: baseRelease, checkpoint: null });
    expect(promoteFail.ok).toBe(false);
    expect(promoteFail.detail).toContain('HTTP 502');

    // Rollback resolving worker_version_id from R2 JSON fallback, empty backup_ref, corrupted R2 JSON, missing R2 object, and promotion failure
    await bucket.put(
      'backups/updates/chk_r2_fallback.json',
      JSON.stringify({ worker_version_id: 'ver_from_r2' })
    );
    await bucket.put('backups/updates/chk_r2_corrupt.json', '{not-json');

    const r2RollbackAdapter = makeAdapter(
      async () => new Response(JSON.stringify({ success: true, result: { id: 'dep_r2' } }), { status: 200 })
    );
    const makeCp = (id: string, backupRef: string, workerVersionId: string | null = null) => ({
      checkpoint_id: id,
      created_at: '2026-11-29T03:00:00Z',
      created_by: 'admin@example.com',
      from_version: '0.97.0',
      target_version: '0.97.1',
      head_revision_id: 1,
      entity_count: 1,
      schema_migration_level: '0009_site_updates.sql',
      backup_ref: backupRef,
      d1_bookmark: 'd1-rev-1',
      worker_version_id: workerVersionId,
      note: null,
    });

    const r2Rb = await r2RollbackAdapter.rollbackToCheckpoint({
      checkpoint: makeCp('chk_r2_fallback', 'r2://backups/updates/chk_r2_fallback.json'),
      restoreDataSnapshot: false,
    });
    expect(r2Rb.ok).toBe(true);
    expect(r2Rb.detail).toContain('ver_from_r2');

    expect(
      (
        await r2RollbackAdapter.rollbackToCheckpoint({
          checkpoint: makeCp('chk_empty_ref', 'r2://'),
          restoreDataSnapshot: false,
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await r2RollbackAdapter.rollbackToCheckpoint({
          checkpoint: makeCp('chk_corrupt', 'r2://backups/updates/chk_r2_corrupt.json'),
          restoreDataSnapshot: false,
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await r2RollbackAdapter.rollbackToCheckpoint({
          checkpoint: makeCp('chk_no_ver', 'r2://backups/updates/nonexistent.json'),
          restoreDataSnapshot: false,
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await makeAdapter(async () => new Response('err', { status: 500 })).rollbackToCheckpoint({
          checkpoint: makeCp('chk_fail_promote', 'r2://backups/updates/x.json', 'ver_123'),
          restoreDataSnapshot: false,
        })
      ).ok
    ).toBe(false);

    // D1SiteUpdateAdapter legacy schema fallback + manifest error branches + runMigrations without custom hook
    const legacyDb = (await mf.getD1Database('LEGACY_DB')) as unknown as D1Database;
    await applySqlScript(legacyDb, MIGRATION_0001);
    await legacyDb
      .prepare(
        `CREATE TABLE IF NOT EXISTS site_update_checkpoints (
          checkpoint_id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          created_by TEXT NOT NULL,
          from_version TEXT NOT NULL,
          target_version TEXT NOT NULL,
          head_revision_id INTEGER NOT NULL,
          entity_count INTEGER NOT NULL,
          schema_migration_level TEXT,
          backup_ref TEXT NOT NULL,
          d1_bookmark TEXT,
          note TEXT
        )`
      )
      .run();

    const makeManifestReleaseFetch =
      (manifestUrl: string, manifestResp: () => Response): typeof fetch =>
      async (input) => {
        const url = String(input);
        if (url.includes('api.github.com')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v0.97.1',
              published_at: '2026-11-29T03:00:00Z',
              assets: [
                {
                  name: 'kinloom-release-manifest-v0.97.1.json',
                  browser_download_url: manifestUrl,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return manifestResp();
      };

    // Untrusted manifest URL, 404 manifest, and malformed JSON manifest all degrade safely to sha256: null
    const untrustedManifestAdapter = new D1SiteUpdateAdapter({
      db: legacyDb,
      bucket,
      clock,
      currentVersion: '0.97.0',
      fetchImpl: makeManifestReleaseFetch('http://evil.example.com/manifest.json', () => new Response('{}')),
    });
    expect((await untrustedManifestAdapter.fetchLatestRelease('stable'))?.sha256).toBeNull();

    const corruptManifestAdapter = new D1SiteUpdateAdapter({
      db: legacyDb,
      bucket,
      clock,
      currentVersion: '0.97.0',
      fetchImpl: makeManifestReleaseFetch(
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-release-manifest-v0.97.1.json',
        () => new Response('{not-json', { status: 200 })
      ),
    });
    expect((await corruptManifestAdapter.fetchLatestRelease('stable'))?.sha256).toBeNull();

    const legacyAdapter = new D1SiteUpdateAdapter({
      db: legacyDb,
      bucket,
      clock,
      currentVersion: '0.97.0',
      fetchImpl: makeManifestReleaseFetch(
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-release-manifest-v0.97.1.json',
        () => new Response('missing manifest', { status: 404 })
      ),
    });
    const relNoManifest = await legacyAdapter.fetchLatestRelease('stable');
    expect(relNoManifest?.sha256).toBeNull();
    expect((await legacyAdapter.runMigrations(['0010.sql'])).ok).toBe(true);

    const legacyCp = await legacyAdapter.createCheckpoint({
      fromVersion: '0.97.0',
      targetVersion: '0.97.1',
      createdBy: 'admin@example.com',
    });
    expect(legacyCp.checkpoint_id).toMatch(/^chk_/);
    const listedLegacy = await legacyAdapter.listCheckpoints();
    expect(listedLegacy).toHaveLength(1);
    expect(listedLegacy[0]?.worker_version_id).toBeNull();

    // End-to-end release packaging test: bundled Worker (0 bare/relative imports, booted inside real Miniflare workerd!) + pre-built live-server SPA assets!
    const tmpOut = mkdtempSync(join(tmpdir(), 'kinloom-rel-pkg-'));
    let bundledMf: Miniflare | null = null;
    try {
      const stdout = execFileSync(
        process.execPath,
        [
          resolve(THIS_DIR, '../../../../scripts/package-worker-release.mjs'),
          '--version',
          '0.99.1',
          '--out-dir',
          tmpOut,
        ],
        { encoding: 'utf8' }
      );
      const packaged = JSON.parse(stdout) as {
        tag: string;
        worker_bundle: string;
        worker_bundle_sha256: string;
        dynamic_og_worker_bundle: string;
        dynamic_og_worker_bundle_sha256: string;
        dynamic_og_wasm: string;
        dynamic_og_wasm_sha256: string;
        spa_assets_bundle: string;
        spa_assets_sha256: string;
        spa_asset_count: number;
        release_manifest: string;
        checksums: string;
      };
      expect(packaged.tag).toBe('v0.99.1');
      expect(packaged.worker_bundle_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(packaged.dynamic_og_worker_bundle_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(packaged.dynamic_og_wasm_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(packaged.spa_assets_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(packaged.spa_asset_count).toBeGreaterThanOrEqual(2);

      // Verify zero bare @kinloom/* or relative ./ imports (and zero resvg WASM/fonts) in standard Worker bundle
      const workerBundleCode = readFileSync(packaged.worker_bundle, 'utf8');
      expect(workerBundleCode).not.toMatch(/(?:from\s+|import\s*\(\s*)['"]@kinloom\//);
      expect(workerBundleCode).not.toMatch(/(?:from\s+|import\s*\(\s*)['"]\.\.?\//);
      expect(workerBundleCode).not.toContain('./resvg.wasm');
      expect(workerBundleCode).not.toContain('resvg-wasm');
      expect(workerBundleCode).not.toContain('index_bg.wasm');
      expect(workerBundleCode).not.toContain('getBundledOgFontBuffers');
      expect(workerBundleCode).not.toContain('NEWSREADER_500_BASE64');

      // Verify dynamic-OG bundle only imports ./resvg.wasm and stays under the 3 MiB gzipped Free Tier upload limit
      const dynamicOgBundleCode = readFileSync(packaged.dynamic_og_worker_bundle, 'utf8');
      expect(dynamicOgBundleCode).toMatch(/['"]\.\/resvg\.wasm['"]/);
      const dynamicOgWasmBytes = readFileSync(packaged.dynamic_og_wasm);
      const standardGzipBytes = gzipSync(Buffer.from(workerBundleCode, 'utf8')).byteLength;
      const dynamicOgGzipBytes =
        gzipSync(Buffer.from(dynamicOgBundleCode, 'utf8')).byteLength +
        gzipSync(dynamicOgWasmBytes).byteLength;
      expect(standardGzipBytes).toBeLessThan(1024 * 1024);
      expect(dynamicOgGzipBytes).toBeGreaterThan(standardGzipBytes + 500 * 1024);
      expect(dynamicOgGzipBytes).toBeLessThan(3 * 1024 * 1024);

      // Verify SPA assets bundle has /index.html + /assets/*.js with exact 32-hex Cloudflare hashes and zero hardcoded Lincoln demo data
      const spaBundle = JSON.parse(readFileSync(packaged.spa_assets_bundle, 'utf8')) as {
        files: ReleaseSpaAssetEntry[];
      };
      const spaIndex = spaBundle.files.find((f) => f.path === '/index.html');
      expect(spaIndex).toBeDefined();
      const spaIndexHtml = Buffer.from(spaIndex!.content_base64, 'base64').toString('utf8');
      expect(spaIndexHtml).not.toContain('Lincoln');
      expect(spaBundle.files.some((f) => f.path.startsWith('/assets/') && f.path.endsWith('.js'))).toBe(true);
      for (const file of spaBundle.files) {
        expect(await computeCloudflareAssetHash(file.content_base64, file.path)).toBe(file.hash);
      }

      // Boot the actual packaged kinloom-worker-v0.99.1.mjs inside a real Miniflare workerd instance!
      bundledMf = createMiniflareWorker({
        name: 'bundled-worker-e2e',
        compatibilityDate: '2026-03-24',
        mainModule: 'kinloom-worker.mjs',
        script: readFileSync(packaged.worker_bundle, 'utf8'),
        d1Databases: { DB: 'bundled-worker-e2e-db' },
        r2Buckets: ['MEDIA_BUCKET'],
        bindings: {
          SESSION_SECRET: 'bundled-worker-miniflare-session-secret-32chars',
          ARCHIVE_MODE: 'public',
          // Disable isolate config cache TTL so out-of-band D1 mutation below is observed immediately via updated_at watermark
          KINLOOM_RUNTIME_CONFIG_CACHE_TTL_MS: '0',
        },
      });
      const bundledDb = (await bundledMf.getD1Database('DB')) as unknown as D1Database;
      await persistSiteRuntimeConfig(
        bundledDb,
        {
          siteConfig: parseKinloomConfig({
            schemaVersion: 1,
            site: {
              title: 'Bundled Workerd Family Archive',
              familyName: 'Workerd',
              gedcomSourceName: 'WORKERD_ARCHIVE',
            },
          }),
          workerOptions: {
            archiveMode: 'public',
            enabledBuiltinPluginIds: [RECIPES_PLUGIN_ID],
          },
          updatedAt: '2026-11-29T03:30:00Z',
        },
        { createTableIfMissing: true }
      );

      const mfHealth = await bundledMf.dispatchFetch('https://workerd.archive.example/api/health');
      expect(mfHealth.status).toBe(200);
      expect(await mfHealth.json()).toMatchObject({ ok: true, status: 'ok' });

      const mfSiteCfg = await bundledMf.dispatchFetch('https://workerd.archive.example/api/site-config');
      expect(mfSiteCfg.status).toBe(200);
      const mfSiteCfgBody = (await mfSiteCfg.json()) as {
        siteConfig: KinloomSiteConfig;
        enabledServerPlugins: string[];
      };
      expect(mfSiteCfgBody.siteConfig.site.title).toBe('Bundled Workerd Family Archive');
      expect(mfSiteCfgBody.enabledServerPlugins).toEqual([
        RECIPES_PLUGIN_ID,
        MCP_SERVER_PLUGIN_ID,
        WEEKLY_DIGEST_PLUGIN_ID,
      ]);

      // Enable brand.dynamicOg: true on the standard bundle (which omits ogImageRasterizer)
      // and confirm /og/site.png returns explicit x-kinloom-og-fallback: missing-rasterizer
      await persistSiteRuntimeConfig(
        bundledDb,
        {
          siteConfig: parseKinloomConfig({
            schemaVersion: 1,
            site: {
              title: 'Bundled Workerd Family Archive',
              familyName: 'Workerd',
              gedcomSourceName: 'WORKERD_ARCHIVE',
            },
            brand: { dynamicOg: true },
          }),
          workerOptions: {
            archiveMode: 'public',
            enabledBuiltinPluginIds: [RECIPES_PLUGIN_ID],
          },
          updatedAt: '2026-11-29T03:31:00Z',
        },
        { createTableIfMissing: true }
      );
      const mfStandardOg = await bundledMf.dispatchFetch('https://workerd.archive.example/og/site.png', {
        redirect: 'manual',
      });
      expect(mfStandardOg.status).toBe(302);
      expect(mfStandardOg.headers.get('x-kinloom-og-fallback')).toBe('missing-rasterizer');

      // Boot the packaged dynamic-og variant + resvg.wasm inside real Miniflare workerd in PRIVATE mode
      // and verify signed ?og=v1.<hmac> preview keys render custom 1200x630 PNGs while unsigned requests get 403
      const dynamicOgDir = mkdtempSync(join(tmpdir(), 'kinloom-rel-dynog-'));
      let dynamicOgMf: Miniflare | null = null;
      try {
        const dynamicOgScriptPath = join(dynamicOgDir, 'kinloom-worker.mjs');
        copyFileSync(packaged.dynamic_og_worker_bundle, dynamicOgScriptPath);
        copyFileSync(packaged.dynamic_og_wasm, join(dynamicOgDir, 'resvg.wasm'));
        const dynamicOgSecret = 'bundled-dynamic-og-miniflare-session-secret-32chars';

        dynamicOgMf = createMiniflareWorker({
          name: 'bundled-dynamic-og-e2e',
          compatibilityDate: '2026-03-24',
          mainModule: 'kinloom-worker.mjs',
          script: readFileSync(dynamicOgScriptPath, 'utf8'),
          extraModules: {
            'resvg.wasm': {
              type: 'wasm',
              contents: new Uint8Array(readFileSync(join(dynamicOgDir, 'resvg.wasm'))),
            },
          },
          d1Databases: { DB: 'bundled-dynamic-og-e2e-db' },
          r2Buckets: ['MEDIA_BUCKET'],
          bindings: {
            SESSION_SECRET: dynamicOgSecret,
            ARCHIVE_MODE: 'private',
          },
        });
        const dynamicOgDb = (await dynamicOgMf.getD1Database('DB')) as unknown as D1Database;
        await applySqlScript(dynamicOgDb, MIGRATION_0001);
        await dynamicOgDb
          .prepare(
            `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, updated_at, deleted_at)
             VALUES ('person', 'per_arthur', 'arthur-alder', ?, 1, '2026-11-29T03:30:00Z', NULL)`
          )
          .bind(
            JSON.stringify({
              id: 'per_arthur',
              slug: 'arthur-alder',
              full_name: 'Arthur Alder',
              given_name: 'Arthur',
              surname: 'Alder',
              is_living: false,
              birth_edtf: '1882-04-12',
              death_edtf: '1954-11-03',
              lineage_group: 'core',
              alt_names: [],
              sex: 'M',
              portrait_url: null,
            })
          )
          .run();
        await persistSiteRuntimeConfig(
          dynamicOgDb,
          {
            siteConfig: parseKinloomConfig({
              schemaVersion: 1,
              site: {
                title: 'Dynamic OG Workerd Family Archive',
                familyName: 'Workerd',
                gedcomSourceName: 'WORKERD_ARCHIVE',
              },
              brand: { dynamicOg: true },
            }),
            workerOptions: {
              archiveMode: 'private',
              hasOgImageRasterizer: true,
            },
            updatedAt: '2026-11-29T03:30:00Z',
          },
          { createTableIfMissing: true }
        );

        const dynOgSiteRes = await dynamicOgMf.dispatchFetch('https://workerd.archive.example/og/site.png');
        expect(dynOgSiteRes.status).toBe(200);
        expect(dynOgSiteRes.headers.get('content-type')).toBe('image/png');
        expect(dynOgSiteRes.headers.get('x-kinloom-og-fallback')).toBeNull();
        const dynOgBytes = new Uint8Array(await dynOgSiteRes.arrayBuffer());
        expect(Array.from(dynOgBytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const pngView = new DataView(dynOgBytes.buffer, dynOgBytes.byteOffset, dynOgBytes.byteLength);
        expect(pngView.getUint32(16, false)).toBe(1200);
        expect(pngView.getUint32(20, false)).toBe(630);

        const unsignedPersonOgRes = await dynamicOgMf.dispatchFetch(
          'https://workerd.archive.example/og/person/arthur-alder.png'
        );
        expect(unsignedPersonOgRes.status).toBe(403);

        const ogKey = await signOgPreviewKey({ kind: 'person', id: 'per_arthur' }, dynamicOgSecret);
        const signedPersonOgRes = await dynamicOgMf.dispatchFetch(
          `https://workerd.archive.example/og/person/arthur-alder.png?og=${encodeURIComponent(ogKey)}`
        );
        expect(signedPersonOgRes.status).toBe(200);
        expect(signedPersonOgRes.headers.get('content-type')).toBe('image/png');
        expect(signedPersonOgRes.headers.get('x-kinloom-og-fallback')).toBeNull();
        const signedPersonBytes = new Uint8Array(await signedPersonOgRes.arrayBuffer());
        const signedView = new DataView(
          signedPersonBytes.buffer,
          signedPersonBytes.byteOffset,
          signedPersonBytes.byteLength
        );
        expect(signedView.getUint32(16, false)).toBe(1200);
        expect(signedView.getUint32(20, false)).toBe(630);
      } finally {
        if (dynamicOgMf) {
          await dynamicOgMf.dispose();
        }
        rmSync(dynamicOgDir, { recursive: true, force: true });
      }

      const manifestJson = JSON.parse(readFileSync(packaged.release_manifest, 'utf8')) as {
        worker_bundle: { filename: string; sha256: string };
        worker_variants: {
          standard: { filename: string; sha256: string };
          'dynamic-og': {
            filename: string;
            sha256: string;
            wasm_module: { module_name: string; filename: string; sha256: string };
          };
        };
        spa_assets_bundle: { filename: string; sha256: string; file_count: number };
        migrations_manifest: { names: string[] };
      };
      expect(manifestJson.worker_bundle.filename).toBe('kinloom-worker-v0.99.1.mjs');
      expect(manifestJson.worker_variants.standard.filename).toBe('kinloom-worker-v0.99.1.mjs');
      expect(manifestJson.worker_variants.standard.sha256).toBe(packaged.worker_bundle_sha256);
      expect(manifestJson.worker_variants['dynamic-og'].filename).toBe(
        'kinloom-worker-dynamic-og-v0.99.1.mjs'
      );
      expect(manifestJson.worker_variants['dynamic-og'].sha256).toBe(
        packaged.dynamic_og_worker_bundle_sha256
      );
      expect(manifestJson.worker_variants['dynamic-og'].wasm_module).toEqual({
        module_name: 'resvg.wasm',
        filename: 'kinloom-resvg-v0.99.1.wasm',
        sha256: packaged.dynamic_og_wasm_sha256,
      });
      expect(manifestJson.spa_assets_bundle.filename).toBe('kinloom-spa-assets-v0.99.1.json');
      expect(manifestJson.migrations_manifest.names).toContain('0009_site_updates.sql');
      expect(manifestJson.migrations_manifest.names).toContain('0010_site_update_runtime.sql');
      const sums = readFileSync(packaged.checksums, 'utf8');
      expect(sums).toContain('kinloom-worker-v0.99.1.mjs');
      expect(sums).toContain('kinloom-worker-dynamic-og-v0.99.1.mjs');
      expect(sums).toContain('kinloom-resvg-v0.99.1.wasm');
      expect(sums).toContain('kinloom-spa-assets-v0.99.1.json');
      expect(sums).toContain('kinloom-migrations-v0.99.1.json');
    } finally {
      if (bundledMf) {
        await bundledMf.dispose();
      }
      rmSync(tmpOut, { recursive: true, force: true });
    }
  }, 45_000);

  it('validates GitHub CDN redirects, preserves SPA not_found_handling + json/secret_key bindings, persists siteOrigin for scheduled() health probes, and logs/records scheduled() failures', async () => {
    const db = (await mf.getD1Database('DB')) as unknown as D1Database;
    const bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));

    // 1) runtimeConfigStore siteOrigin parsing (valid HTTPS, null, invalid)
    await persistSiteRuntimeConfig(
      db,
      {
        siteConfig: SYNTHETIC_SITE_CONFIG,
        workerOptions: { siteOrigin: 'https://archive.example.com/some/path' },
        updatedAt: '2026-11-29T03:00:00Z',
      },
      { createTableIfMissing: true }
    );
    expect((await loadSiteRuntimeConfig(db))?.workerOptions.siteOrigin).toBe('https://archive.example.com');

    await persistSiteRuntimeConfig(db, {
      siteConfig: SYNTHETIC_SITE_CONFIG,
      workerOptions: { siteOrigin: null },
      updatedAt: '2026-11-29T03:01:00Z',
    });
    expect((await loadSiteRuntimeConfig(db))?.workerOptions.siteOrigin).toBeNull();

    await db
      .prepare('UPDATE site_runtime_config SET worker_options_json = ? WHERE id = 1')
      .bind(JSON.stringify({ siteOrigin: 'not-a-valid-url' }))
      .run();
    expect((await loadSiteRuntimeConfig(db))?.workerOptions.siteOrigin).toBeUndefined();

    // 2) Redirect validation on provenance, bundle, SPA assets, and migrations + version metadata fields
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const indexB64 = Buffer.from('<!doctype html><title>Archive</title>').toString('base64');
    const indexHash = await computeCloudflareAssetHash(indexB64, '/index.html');
    const spaPayload = JSON.stringify({
      schema_version: 1,
      version: '0.99.2',
      tag: 'v0.99.2',
      files: [
        {
          path: '/index.html',
          hash: indexHash,
          size: 37,
          content_type: 'text/html; charset=utf-8',
          sha256: await computeSha256Hex('<!doctype html><title>Archive</title>'),
          content_base64: indexB64,
        },
      ],
    });
    const spaSha = await computeSha256Hex(spaPayload);
    const migSql = 'CREATE TABLE IF NOT EXISTS site_audit_probe (id INTEGER PRIMARY KEY);';
    const migSha = await computeSha256Hex(migSql);
    const migPayload = JSON.stringify({
      version: '0.99.2',
      tag: 'v0.99.2',
      migrations: [{ name: '0011_probe.sql', sha256: migSha, sql: migSql }],
    });
    const migManifestSha = await computeSha256Hex(migPayload);
    const cdnProvenanceJsonl = `${VALID_PROVENANCE_JSONL}${await testSigstore.signBundle({
      sha256: spaSha,
      subjectName: 'kinloom-spa-assets-v0.99.2.json',
    })}\n${await testSigstore.signBundle({
      sha256: migManifestSha,
      subjectName: 'kinloom-migrations-v0.99.2.json',
    })}\n`;

    const withRedirectUrl = (res: Response, finalUrl: string): Response => {
      Object.defineProperty(res, 'url', { value: finalUrl });
      return res;
    };

    let uploadedMetadata: Record<string, unknown> | null = null;
    const makeRedirectFetch = (
      overrides: Partial<Record<'mig' | 'prov' | 'bundle' | 'spa', string>>
    ): typeof fetch => {
      return async (input, init) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.endsWith('.intoto.jsonl')) {
          return withRedirectUrl(
            new Response(cdnProvenanceJsonl, { status: 200 }),
            overrides.prov ?? 'https://release-assets.githubusercontent.com/r/kinloom-v0.99.2.intoto.jsonl'
          );
        }
        if (url.endsWith('kinloom-migrations-v0.99.2.json')) {
          return withRedirectUrl(
            new Response(migPayload, { status: 200 }),
            overrides.mig ?? 'https://objects.githubusercontent.com/r/kinloom-migrations-v0.99.2.json'
          );
        }
        if (url.endsWith('kinloom-worker-v0.99.2.mjs')) {
          return withRedirectUrl(
            new Response(SAMPLE_WORKER_BUNDLE, { status: 200 }),
            overrides.bundle ?? 'https://release-assets.githubusercontent.com/r/kinloom-worker-v0.99.2.mjs'
          );
        }
        if (url.endsWith('kinloom-spa-assets-v0.99.2.json')) {
          return withRedirectUrl(
            new Response(spaPayload, { status: 200 }),
            overrides.spa ?? 'https://objects.githubusercontent.com/r/kinloom-spa-assets-v0.99.2.json'
          );
        }
        if (method === 'POST' && url.endsWith('/assets-upload-session')) {
          return new Response(JSON.stringify({ success: true, result: { jwt: 'jwt_done', buckets: [] } }), {
            status: 200,
          });
        }
        if (method === 'POST' && url.endsWith('/versions')) {
          const fd = init?.body as FormData;
          const metaFile = fd.get('metadata') as Blob;
          uploadedMetadata = JSON.parse(await metaFile.text()) as Record<string, unknown>;
          return new Response(JSON.stringify({ success: true, result: { id: 'ver_cdn_ok' } }), {
            status: 200,
          });
        }
        if (method === 'POST' && url.endsWith('/deployments')) {
          return new Response(JSON.stringify({ success: true, result: { id: 'dep_cdn_ok' } }), {
            status: 200,
          });
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      };
    };

    const baseRelease: SiteUpdateReleaseInfo = {
      version: '0.99.2',
      tag: 'v0.99.2',
      published_at: '2026-11-29T03:00:00Z',
      bump_kind: 'patch',
      summary: 'CDN redirect test',
      highlights: [],
      sha256: bundleSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.2/kinloom-v0.99.2.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.2',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.2/kinloom-worker-v0.99.2.mjs',
      spa_assets_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.2/kinloom-spa-assets-v0.99.2.json',
      spa_assets_sha256: spaSha,
      migrations_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.2/kinloom-migrations-v0.99.2.json',
      requires_migrations: ['0011_probe.sql'],
      breaking_notes: null,
    };

    const makeAdapter = (fetchImpl: typeof fetch) =>
      new CloudflareWorkersSelfUpdateAdapter({
        db,
        bucket,
        clock,
        currentVersion: '0.99.1',
        credentials: { accountId: 'acc_cdn', scriptName: 'kinloom-cdn', apiToken: 'tok_cdn' },
        healthCheckOrigin: 'https://archive.example.com',
        fetchImpl,
        provenanceTrustedRoot: testSigstore.trustedRoot,
      });

    // GitHub release-assets + objects CDN redirects succeed, and metadata preserves json/secret_key + SPA not_found_handling
    const okMig = await makeAdapter(makeRedirectFetch({})).runMigrations({
      migrations: ['0011_probe.sql'],
      release: baseRelease,
    });
    expect(okMig.ok).toBe(true);

    const okApply = await makeAdapter(makeRedirectFetch({})).applyRelease({
      release: baseRelease,
      checkpoint: null,
    });
    expect(okApply.ok).toBe(true);
    expect(uploadedMetadata).toMatchObject({
      keep_bindings: expect.arrayContaining(['json', 'secret_key', 'd1', 'r2_bucket']),
      assets: {
        jwt: 'jwt_done',
        config: {
          run_worker_first: true,
          not_found_handling: 'single-page-application',
        },
      },
    });

    // Untrusted redirect on each of the 4 download endpoints is blocked
    const badMig = await makeAdapter(
      makeRedirectFetch({ mig: 'https://evil.example.com/m.json' })
    ).runMigrations({
      migrations: ['0011_probe.sql'],
      release: baseRelease,
    });
    expect(badMig.ok).toBe(false);
    expect(badMig.detail).toContain('Untrusted redirected migrations manifest URL');

    const badProv = await makeAdapter(
      makeRedirectFetch({ prov: 'https://evil.example.com/p.jsonl' })
    ).applyRelease({
      release: baseRelease,
      checkpoint: null,
    });
    expect(badProv.ok).toBe(false);
    expect(badProv.detail).toContain('Untrusted redirected SLSA provenance URL');

    const badBundle = await makeAdapter(
      makeRedirectFetch({ bundle: 'https://evil.example.com/w.mjs' })
    ).applyRelease({
      release: baseRelease,
      checkpoint: null,
    });
    expect(badBundle.ok).toBe(false);
    expect(badBundle.detail).toContain('Untrusted redirected Worker bundle URL');

    const badSpa = await makeAdapter(
      makeRedirectFetch({ spa: 'https://evil.example.com/spa.json' })
    ).applyRelease({
      release: baseRelease,
      checkpoint: null,
    });
    expect(badSpa.ok).toBe(false);
    expect(badSpa.detail).toContain('Untrusted redirected SPA assets URL');

    // 3) Persisted siteOrigin from HTTPS fetch() is reused by scheduled() when SITE_ORIGIN env var is absent,
    //    and scheduled() logs structured diagnostics + persists failed runs on thrown errors.
    const [majorPart = '0', minorPart = '0', patchPart = '0'] = KINLOOM_WORKER_VERSION.split('.');
    const nextPatch = `${majorPart}.${minorPart}.${Number(patchPart) + 1}`;
    const patchTag = `v${nextPatch}`;
    const probedUrls: string[] = [];
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const originWorker = createCloudflareWorker({
        siteConfig: SYNTHETIC_SITE_CONFIG,
        clock,
        siteUpdateProvenanceTrustedRoot: testSigstore.trustedRoot,
        siteUpdateFetch: async (input, init) => {
          const url = String(input);
          const method = (init?.method ?? 'GET').toUpperCase();
          if (url.includes('api.github.com')) {
            return new Response('rate limited', { status: 403 });
          }
          if (url.endsWith('/releases/latest')) {
            return new Response(null, {
              status: 302,
              headers: { location: `https://github.com/Tiberriver256/kinloom/releases/tag/${patchTag}` },
            });
          }
          if (url.endsWith(`kinloom-release-manifest-${patchTag}.json`)) {
            return new Response(
              JSON.stringify({
                worker_bundle: { filename: `kinloom-worker-${patchTag}.mjs`, sha256: bundleSha },
                migrations_manifest: { names: [] },
              }),
              { status: 200 }
            );
          }
          if (url.endsWith('.intoto.jsonl')) {
            return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
          }
          if (url.endsWith(`kinloom-worker-${patchTag}.mjs`)) {
            return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
          }
          if (method === 'GET' && url.endsWith('/deployments')) {
            return new Response(
              JSON.stringify({
                success: true,
                result: { deployments: [{ versions: [{ version_id: 'ver_prev_origin', percentage: 100 }] }] },
              }),
              { status: 200 }
            );
          }
          if (method === 'POST' && url.endsWith('/versions')) {
            return new Response(JSON.stringify({ success: true, result: { id: 'ver_next_origin' } }), {
              status: 200,
            });
          }
          if (method === 'POST' && url.endsWith('/deployments')) {
            return new Response(JSON.stringify({ success: true, result: { id: 'dep_next_origin' } }), {
              status: 200,
            });
          }
          if (url.endsWith('/api/health')) {
            probedUrls.push(url);
            return new Response(JSON.stringify({ status: 'ok' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          throw new Error(`Unexpected originWorker fetch: ${method} ${url}`);
        },
      });

      const envNoSiteOrigin: KinloomWorkerEnv = {
        DB: db,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'test-session-secret-32-chars-minimum',
        CLOUDFLARE_ACCOUNT_ID: 'acc_origin',
        CLOUDFLARE_WORKER_SCRIPT_NAME: 'kinloom-origin',
        CLOUDFLARE_WORKERS_API_TOKEN: 'tok_origin',
      };

      // Serve one HTTPS request so siteOrigin persists into site_runtime_config
      const healthRes = await originWorker.fetch(
        new Request('https://family-test.example.org/api/health'),
        envNoSiteOrigin
      );
      expect(healthRes.status).toBe(200);
      expect((await loadSiteRuntimeConfig(db))?.workerOptions.siteOrigin).toBe(
        'https://family-test.example.org'
      );

      await db
        .prepare(
          `INSERT INTO site_update_policy (id, mode, channel, auto_backup_before_update, auto_rollback_on_health_failure, maintenance_window_utc)
           VALUES (1, 'patch_only', 'stable', 1, 1, '03:00-05:00')
           ON CONFLICT(id) DO UPDATE SET mode = excluded.mode, maintenance_window_utc = excluded.maintenance_window_utc`
        )
        .run();

      // Run scheduled() WITHOUT SITE_ORIGIN -> probes persisted https://family-test.example.org/api/health (not localhost!)
      await originWorker.scheduled!(makeController(), envNoSiteOrigin);
      expect(probedUrls).toEqual(['https://family-test.example.org/api/health']);
      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('"outcome":"applied"'));

      // Throwing scheduled() error is caught, logged via console.error, and persisted to site_update_runs
      const failingWorker = createCloudflareWorker({
        siteConfig: SYNTHETIC_SITE_CONFIG,
        clock: new FixedClock(new Date('2026-11-29T03:45:00Z')),
        siteUpdateFetch: async () => {
          throw new Error('simulated network outage');
        },
      });
      await failingWorker.scheduled!(makeController(), envNoSiteOrigin);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('SCHEDULED_UPDATE_EXCEPTION'));
      const failedRun = await db
        .prepare(
          'SELECT status, error_message FROM site_update_runs WHERE run_id LIKE ? ORDER BY started_at DESC LIMIT 1'
        )
        .bind('upd_%_err')
        .first<{ status: string; error_message: string }>();
      expect(failedRun?.status).toBe('failed');
      expect(failedRun?.error_message).toContain('simulated network outage');
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('cryptographically verifies DSSE signatures, Fulcio certificates, and Rekor proofs and fails closed on forged provenance', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const release: SiteUpdateReleaseInfo = {
      version: '0.97.1',
      tag: 'v0.97.1',
      published_at: '2026-11-29T03:00:00Z',
      bump_kind: 'patch',
      summary: 'Patch',
      highlights: [],
      sha256: bundleSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-v0.97.1.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.97.1',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-worker-v0.97.1.mjs',
      migrations_url: null,
      requires_migrations: [],
      breaking_notes: null,
    };

    const runWithProvenance = async (
      provenanceBody: string,
      opts?: { readonly useDefaultTrustedRoot?: boolean }
    ) => {
      let versionsUploaded = false;
      const adapter = new CloudflareWorkersSelfUpdateAdapter({
        db,
        bucket,
        clock,
        currentVersion: '0.97.0',
        credentials: { accountId: 'acc_sec', scriptName: 'kinloom-site', apiToken: 'tok_sec' },
        healthCheckOrigin: 'https://archive.example.com',
        ...(opts?.useDefaultTrustedRoot ? {} : { provenanceTrustedRoot: testSigstore.trustedRoot }),
        fetchImpl: async (input) => {
          const u = String(input);
          if (u.endsWith('/versions')) {
            versionsUploaded = true;
            return new Response(JSON.stringify({ success: true, result: { id: 'ver_sec_ok' } }));
          }
          if (u.endsWith('/deployments')) {
            return new Response(JSON.stringify({ success: true, result: { id: 'dep_sec_ok' } }));
          }
          if (u.endsWith('.intoto.jsonl')) {
            return new Response(provenanceBody, { status: 200 });
          }
          if (u.endsWith('.mjs')) {
            return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
          }
          return new Response('not found', { status: 404 });
        },
      });
      const result = await adapter.applyRelease({ release, checkpoint: null });
      return { result, versionsUploaded };
    };

    // 1) Empty JSON object must be rejected before any /versions upload
    const emptyObjRes = await runWithProvenance('{}');
    expect(emptyObjRes.result.ok).toBe(false);
    expect(emptyObjRes.versionsUploaded).toBe(false);

    // 2) Arbitrary JSON object (canary payload) must be rejected before any /versions upload
    const canaryObjRes = await runWithProvenance(JSON.stringify({ canary: 'CANARY_MARKER' }));
    expect(canaryObjRes.result.ok).toBe(false);
    expect(canaryObjRes.versionsUploaded).toBe(false);

    // 3) Unsigned DSSE envelope (signatures: [], no verificationMaterial) must be rejected
    const unsignedDsse = JSON.stringify({
      dsseEnvelope: {
        payloadType: 'application/vnd.in-toto+json',
        payload: Buffer.from(
          JSON.stringify({
            _type: 'https://in-toto.io/Statement/v1',
            subject: [{ name: 'kinloom-worker-v0.97.1.mjs', digest: { sha256: bundleSha } }],
            predicateType: 'https://slsa.dev/provenance/v1',
            predicate: { canary: 'CANARY_MARKER' },
          }),
          'utf8'
        ).toString('base64'),
        signatures: [],
      },
    });
    const unsignedRes = await runWithProvenance(unsignedDsse);
    expect(unsignedRes.result.ok).toBe(false);
    expect(unsignedRes.versionsUploaded).toBe(false);

    // 4) Tampered DSSE payload after signing must be rejected
    const validBundleObj = JSON.parse(await testSigstore.signBundle({ sha256: bundleSha })) as {
      dsseEnvelope: { payload: string; signatures: Array<{ sig: string }> };
      verificationMaterial: {
        tlogEntries: Array<{
          inclusionPromise?: { signedEntryTimestamp: string };
          inclusionProof?: {
            rootHash: string;
            checkpoint: { envelope: string };
          };
          canonicalizedBody: string;
        }>;
      };
    };
    const tamperedPayloadBundle = structuredClone(validBundleObj);
    tamperedPayloadBundle.dsseEnvelope.payload = Buffer.from(
      JSON.stringify({
        _type: 'https://in-toto.io/Statement/v1',
        subject: [{ name: 'kinloom-worker-v0.97.1.mjs', digest: { sha256: bundleSha } }],
        predicateType: 'https://slsa.dev/provenance/v1',
        predicate: { tampered: true },
      }),
      'utf8'
    ).toString('base64');
    const tamperedPayloadRes = await runWithProvenance(JSON.stringify(tamperedPayloadBundle));
    expect(tamperedPayloadRes.result.ok).toBe(false);
    expect(tamperedPayloadRes.result.detail).toContain('DSSE signature verification failed');
    expect(tamperedPayloadRes.versionsUploaded).toBe(false);

    // 5) Corrupted DSSE signature must be rejected
    const badSigBundle = structuredClone(validBundleObj);
    const sigBytes = Buffer.from(badSigBundle.dsseEnvelope.signatures[0]!.sig, 'base64');
    sigBytes[sigBytes.length - 1] = (sigBytes[sigBytes.length - 1]! ^ 0xff) & 0xff;
    badSigBundle.dsseEnvelope.signatures[0]!.sig = sigBytes.toString('base64');
    const badSigRes = await runWithProvenance(JSON.stringify(badSigBundle));
    expect(badSigRes.result.ok).toBe(false);
    expect(badSigRes.result.detail).toContain('DSSE signature verification failed');
    expect(badSigRes.versionsUploaded).toBe(false);

    // 6) Wrong-repo Fulcio certificate must be rejected
    const wrongRepoBundle = await testSigstore.signBundle({
      sha256: bundleSha,
      sanUri: 'https://github.com/attacker/kinloom-fork/.github/workflows/publish.yml@refs/tags/v0.97.1',
      sourceRepoUri: 'https://github.com/attacker/kinloom-fork',
      githubWorkflowRepo: 'attacker/kinloom-fork',
    });
    const wrongRepoRes = await runWithProvenance(wrongRepoBundle);
    expect(wrongRepoRes.result.ok).toBe(false);
    expect(wrongRepoRes.result.detail).toContain('SAN does not match');
    expect(wrongRepoRes.versionsUploaded).toBe(false);

    // 7) Wrong workflow path in SAN must be rejected
    const wrongWorkflowBundle = await testSigstore.signBundle({
      sha256: bundleSha,
      sanUri: 'https://github.com/Tiberriver256/kinloom/.github/workflows/ci.yml@refs/pull/42/merge',
    });
    const wrongWorkflowRes = await runWithProvenance(wrongWorkflowBundle);
    expect(wrongWorkflowRes.result.ok).toBe(false);
    expect(wrongWorkflowRes.result.detail).toContain('SAN does not match');
    expect(wrongWorkflowRes.versionsUploaded).toBe(false);

    // 8) Wrong OIDC issuer must be rejected
    const wrongIssuerBundle = await testSigstore.signBundle({
      sha256: bundleSha,
      oidcIssuer: 'https://evil-oidc.example.com',
    });
    const wrongIssuerRes = await runWithProvenance(wrongIssuerBundle);
    expect(wrongIssuerRes.result.ok).toBe(false);
    expect(wrongIssuerRes.result.detail).toContain('OIDC issuer');
    expect(wrongIssuerRes.versionsUploaded).toBe(false);

    // 9) Self-signed / untrusted CA leaf certificate must be rejected
    const untrustedCaBundle = await testSigstore.signBundle({
      sha256: bundleSha,
      untrustedLeafCa: true,
    });
    const untrustedCaRes = await runWithProvenance(untrustedCaBundle);
    expect(untrustedCaRes.result.ok).toBe(false);
    expect(untrustedCaRes.result.detail).toContain('certificate chain failed');
    expect(untrustedCaRes.versionsUploaded).toBe(false);

    // 10) Test-signed bundle must also fail against the real production Sigstore public-good trusted root
    const againstProdRootRes = await runWithProvenance(JSON.stringify(validBundleObj), {
      useDefaultTrustedRoot: true,
    });
    expect(againstProdRootRes.result.ok).toBe(false);
    expect(againstProdRootRes.versionsUploaded).toBe(false);

    // 11) Expired leaf certificate (not valid at Rekor integratedTime) must be rejected
    const expiredCertBundle = await testSigstore.signBundle({
      sha256: bundleSha,
      integratedTimeSec: Math.floor(Date.parse('2026-11-29T03:00:00Z') / 1000),
      certNotBefore: new Date('2026-11-28T00:00:00Z'),
      certNotAfter: new Date('2026-11-28T00:10:00Z'),
    });
    const expiredCertRes = await runWithProvenance(expiredCertBundle);
    expect(expiredCertRes.result.ok).toBe(false);
    expect(expiredCertRes.result.detail).toContain('certificate chain failed');
    expect(expiredCertRes.versionsUploaded).toBe(false);

    // 12) Rekor entry without inclusionPromise (SET) must be rejected
    const noRekorProofBundle = await testSigstore.signBundle({
      sha256: bundleSha,
      proofMode: 'none',
    });
    const noRekorProofRes = await runWithProvenance(noRekorProofBundle);
    expect(noRekorProofRes.result.ok).toBe(false);
    expect(noRekorProofRes.result.detail).toContain('inclusionPromise');
    expect(noRekorProofRes.versionsUploaded).toBe(false);

    // 13) Corrupted Rekor SET signature must be rejected
    const badSetBundle = JSON.parse(
      await testSigstore.signBundle({ sha256: bundleSha, proofMode: 'set' })
    ) as typeof validBundleObj;
    const setBytes = Buffer.from(
      badSetBundle.verificationMaterial.tlogEntries[0]!.inclusionPromise!.signedEntryTimestamp,
      'base64'
    );
    setBytes[setBytes.length - 1] = (setBytes[setBytes.length - 1]! ^ 0xff) & 0xff;
    badSetBundle.verificationMaterial.tlogEntries[0]!.inclusionPromise!.signedEntryTimestamp =
      setBytes.toString('base64');
    const badSetRes = await runWithProvenance(JSON.stringify(badSetBundle));
    expect(badSetRes.result.ok).toBe(false);
    expect(badSetRes.result.detail).toContain('Signed Entry Timestamp');
    expect(badSetRes.versionsUploaded).toBe(false);

    // 14) Corrupted Rekor checkpoint signature must be rejected even when SET is valid
    const badCheckpointBundle = JSON.parse(
      await testSigstore.signBundle({ sha256: bundleSha, proofMode: 'both' })
    ) as typeof validBundleObj;
    badCheckpointBundle.verificationMaterial.tlogEntries[0]!.inclusionProof!.checkpoint.envelope =
      badCheckpointBundle.verificationMaterial.tlogEntries[0]!.inclusionProof!.checkpoint.envelope.replace(
        'rekor.sigstore.example - 1',
        'rekor.sigstore.example - 9'
      );
    const badCheckpointRes = await runWithProvenance(JSON.stringify(badCheckpointBundle));
    expect(badCheckpointRes.result.ok).toBe(false);
    expect(badCheckpointRes.result.detail).toContain('checkpoint signature verification failed');
    expect(badCheckpointRes.versionsUploaded).toBe(false);

    // 15) Wrong predicateType must be rejected
    const wrongPredicateBundle = await testSigstore.signBundle({
      sha256: bundleSha,
      predicateType: 'https://example.com/untrusted-predicate/v1',
    });
    const wrongPredicateRes = await runWithProvenance(wrongPredicateBundle);
    expect(wrongPredicateRes.result.ok).toBe(false);
    expect(wrongPredicateRes.result.detail).toContain('predicateType');
    expect(wrongPredicateRes.versionsUploaded).toBe(false);

    // 16a) inclusionProof-only without SET (unsigned integratedTime) must be rejected
    const inclusionOnlyNoSetBundle = await testSigstore.signBundle({
      sha256: bundleSha,
      proofMode: 'inclusionProof',
      sanUri: 'https://github.com/Tiberriver256/kinloom/.github/workflows/publish.yml@refs/heads/main',
    });
    const inclusionOnlyNoSetRes = await runWithProvenance(inclusionOnlyNoSetBundle);
    expect(inclusionOnlyNoSetRes.result.ok).toBe(false);
    expect(inclusionOnlyNoSetRes.result.detail).toContain('inclusionPromise');
    expect(inclusionOnlyNoSetRes.versionsUploaded).toBe(false);

    // 16b) Valid bundle with inclusionProof + SET + @refs/heads/main SAN succeeds
    const inclusionAndSetMainBundle = await testSigstore.signBundle({
      sha256: bundleSha,
      proofMode: 'both',
      sanUri: 'https://github.com/Tiberriver256/kinloom/.github/workflows/publish.yml@refs/heads/main',
    });
    const inclusionAndSetRes = await runWithProvenance(inclusionAndSetMainBundle);
    expect(inclusionAndSetRes.result.ok).toBe(true);
    expect(inclusionAndSetRes.versionsUploaded).toBe(true);

    // 17) Valid v0.2 bundle (x509CertificateChain + intoto v0.0.2 tlog entry + SET-only) succeeds
    const v02IntotoBundle = await testSigstore.signBundle({
      sha256: bundleSha,
      proofMode: 'set',
      tlogKind: 'intoto',
      bundleFormat: 'v0.2',
    });
    const v02IntotoRes = await runWithProvenance(v02IntotoBundle);
    expect(v02IntotoRes.result.ok).toBe(true);
    expect(v02IntotoRes.versionsUploaded).toBe(true);
  });

  it('selects dynamic-og vs standard release variants without one-way latch, verifies Sigstore provenance for both script and WASM, and fails closed on missing metadata', async () => {
    const db = (await mf.getD1Database('DB')) as unknown as D1Database;
    const bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));

    const standardScriptBytes = new TextEncoder().encode(
      'export default { fetch() { return new Response("standard"); } };'
    );
    const dynamicOgScriptBytes = new TextEncoder().encode(
      'import wasm from "./resvg.wasm"; export default { fetch() { return new Response(String(Boolean(wasm))); } };'
    );
    const wasmBytes = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const standardSha = await computeSha256Hex(standardScriptBytes);
    const dynamicOgSha = await computeSha256Hex(dynamicOgScriptBytes);
    const wasmSha = await computeSha256Hex(wasmBytes);

    const fullProvenance = [
      await testSigstore.signBundle({ sha256: standardSha }),
      await testSigstore.signBundle({ sha256: dynamicOgSha }),
      await testSigstore.signBundle({ sha256: wasmSha }),
    ].join('\n');

    // 1) D1SiteUpdateAdapter.fetchLatestRelease discovers both variants even if dynamic-og asset appears first
    const discoveryAdapter = new D1SiteUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v0.99.3',
              name: 'Kinloom v0.99.3',
              body: '- Added dynamic-og variant',
              published_at: '2026-11-29T00:00:00Z',
              html_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.3',
              assets: [
                {
                  name: 'kinloom-worker-dynamic-og-v0.99.3.mjs',
                  browser_download_url:
                    'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-worker-dynamic-og-v0.99.3.mjs',
                },
                {
                  name: 'kinloom-resvg-v0.99.3.wasm',
                  browser_download_url:
                    'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-resvg-v0.99.3.wasm',
                },
                {
                  name: 'kinloom-worker-v0.99.3.mjs',
                  browser_download_url:
                    'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-worker-v0.99.3.mjs',
                },
                {
                  name: 'kinloom-release-manifest-v0.99.3.json',
                  browser_download_url:
                    'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-release-manifest-v0.99.3.json',
                },
                {
                  name: 'kinloom-v0.99.3.intoto.jsonl',
                  browser_download_url:
                    'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-v0.99.3.intoto.jsonl',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('kinloom-release-manifest-v0.99.3.json')) {
          return new Response(
            JSON.stringify({
              schema_version: 1,
              version: '0.99.3',
              tag: 'v0.99.3',
              worker_bundle: { filename: 'kinloom-worker-v0.99.3.mjs', sha256: standardSha },
              worker_variants: {
                standard: { filename: 'kinloom-worker-v0.99.3.mjs', sha256: standardSha },
                'dynamic-og': {
                  filename: 'kinloom-worker-dynamic-og-v0.99.3.mjs',
                  sha256: dynamicOgSha,
                  wasm_module: {
                    module_name: 'resvg.wasm',
                    filename: 'kinloom-resvg-v0.99.3.wasm',
                    sha256: wasmSha,
                  },
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected discovery fetch: ${url}`);
      },
    });

    const discoveredRelease = await discoveryAdapter.fetchLatestRelease('stable');
    expect(discoveredRelease).not.toBeNull();
    expect(discoveredRelease?.bundle_url).toContain('kinloom-worker-v0.99.3.mjs');
    expect(discoveredRelease?.sha256).toBe(standardSha);
    expect(discoveredRelease?.dynamic_og_bundle_url).toContain('kinloom-worker-dynamic-og-v0.99.3.mjs');
    expect(discoveredRelease?.dynamic_og_sha256).toBe(dynamicOgSha);
    expect(discoveredRelease?.dynamic_og_wasm_url).toContain('kinloom-resvg-v0.99.3.wasm');
    expect(discoveredRelease?.dynamic_og_wasm_sha256).toBe(wasmSha);
    expect(discoveredRelease?.dynamic_og_wasm_module_name).toBe('resvg.wasm');

    const dynamicOgSiteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Dynamic OG Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
      },
      brand: { dynamicOg: true },
    });

    const createReleaseFetch = (opts?: {
      provenanceBody?: string;
      wasmOverrideBytes?: Uint8Array;
      onVersionForm?: (form: FormData) => void;
      downloadedUrls?: string[];
    }): typeof fetch => {
      return async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('.intoto.jsonl')) {
          return new Response(opts?.provenanceBody ?? fullProvenance, { status: 200 });
        }
        if (url.endsWith('kinloom-worker-v0.99.3.mjs')) {
          opts?.downloadedUrls?.push(url);
          return new Response(standardScriptBytes, { status: 200 });
        }
        if (url.endsWith('kinloom-worker-dynamic-og-v0.99.3.mjs')) {
          opts?.downloadedUrls?.push(url);
          return new Response(dynamicOgScriptBytes, { status: 200 });
        }
        if (url.endsWith('kinloom-resvg-v0.99.3.wasm')) {
          opts?.downloadedUrls?.push(url);
          return new Response(opts?.wasmOverrideBytes ?? wasmBytes, { status: 200 });
        }
        if (method === 'POST' && url.endsWith('/versions')) {
          opts?.onVersionForm?.(init?.body as FormData);
          return new Response(JSON.stringify({ success: true, result: { id: 'ver_dyn_og' } }), {
            status: 200,
          });
        }
        if (method === 'POST' && url.endsWith('/deployments')) {
          return new Response(JSON.stringify({ success: true, result: { id: 'dep_dyn_og' } }), {
            status: 200,
          });
        }
        throw new Error(`Unexpected applyRelease fetch: ${method} ${url}`);
      };
    };

    // 2) Archive with brand.dynamicOg: true uploads both kinloom-worker.mjs and resvg.wasm to /versions
    let dynamicOgForm: FormData | null = null;
    const dynamicOgDownloaded: string[] = [];
    const dynamicOgAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      credentials: { accountId: 'acc_og', scriptName: 'kinloom-og', apiToken: 'tok_og' },
      healthCheckOrigin: 'https://og.archive.example',
      siteConfig: dynamicOgSiteConfig,
      persistedWorkerOptions: { archiveMode: 'public', hasOgImageRasterizer: false },
      provenanceTrustedRoot: testSigstore.trustedRoot,
      fetchImpl: createReleaseFetch({
        downloadedUrls: dynamicOgDownloaded,
        onVersionForm: (form) => {
          dynamicOgForm = form;
        },
      }),
    });

    const dynApply = await dynamicOgAdapter.applyRelease({
      release: discoveredRelease!,
      checkpoint: null,
    });
    expect(dynApply.ok).toBe(true);
    expect(dynApply.detail).toContain('(dynamic-og)');
    expect(dynamicOgDownloaded).toHaveLength(2);
    expect(dynamicOgDownloaded[0]).toContain('kinloom-worker-dynamic-og-v0.99.3.mjs');
    expect(dynamicOgDownloaded[1]).toContain('kinloom-resvg-v0.99.3.wasm');
    expect(dynamicOgForm).not.toBeNull();
    const scriptPart = dynamicOgForm!.get('kinloom-worker.mjs') as File | null;
    const wasmPart = dynamicOgForm!.get('resvg.wasm') as File | null;
    expect(scriptPart).not.toBeNull();
    expect(scriptPart!.type).toBe('application/javascript+module');
    expect(wasmPart).not.toBeNull();
    expect(wasmPart!.type).toBe('application/wasm');
    expect(new Uint8Array(await wasmPart!.arrayBuffer())).toEqual(wasmBytes);
    expect((await loadSiteRuntimeConfig(db))?.workerOptions.hasOgImageRasterizer).toBe(true);

    // 3) Turning brand.dynamicOg back to false switches cleanly back to standard (no permanent one-way latch)
    let optOutForm: FormData | null = null;
    const optOutDownloaded: string[] = [];
    const optOutAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      credentials: { accountId: 'acc_std', scriptName: 'kinloom-std', apiToken: 'tok_std' },
      healthCheckOrigin: 'https://std.archive.example',
      siteConfig: SYNTHETIC_SITE_CONFIG,
      persistedWorkerOptions: { archiveMode: 'public', hasOgImageRasterizer: true },
      provenanceTrustedRoot: testSigstore.trustedRoot,
      fetchImpl: createReleaseFetch({
        downloadedUrls: optOutDownloaded,
        onVersionForm: (form) => {
          optOutForm = form;
        },
      }),
    });
    const optOutRes = await optOutAdapter.applyRelease({
      release: discoveredRelease!,
      checkpoint: null,
    });
    expect(optOutRes.ok).toBe(true);
    expect(optOutRes.detail).not.toContain('(dynamic-og)');
    expect(optOutDownloaded).toHaveLength(1);
    expect(optOutDownloaded[0]).toContain('kinloom-worker-v0.99.3.mjs');
    expect(optOutForm!.get('kinloom-worker.mjs')).not.toBeNull();
    expect(optOutForm!.get('resvg.wasm')).toBeNull();
    expect((await loadSiteRuntimeConfig(db))?.workerOptions.hasOgImageRasterizer).toBe(false);

    // 4) Fails closed when dynamic-og archive targets a release missing dynamic-og metadata
    const releaseWithoutDynamicOg: SiteUpdateReleaseInfo = {
      version: '0.99.3',
      tag: 'v0.99.3',
      published_at: '2026-11-29T00:00:00Z',
      bump_kind: 'patch',
      summary: 'Legacy release without dynamic-og variant',
      highlights: [],
      sha256: standardSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-v0.99.3.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.3',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-worker-v0.99.3.mjs',
      requires_migrations: [],
      breaking_notes: null,
    };
    const missingVariantRes = await dynamicOgAdapter.applyRelease({
      release: releaseWithoutDynamicOg,
      checkpoint: null,
    });
    expect(missingVariantRes.ok).toBe(false);
    expect(missingVariantRes.detail).toContain('dynamic-og');
    expect(missingVariantRes.detail).toContain('Refusing to fall back to the standard bundle');

    // 5) Fails closed when SLSA provenance omits the WASM module digest
    const provenanceMissingWasm = await testSigstore.signBundle({ sha256: dynamicOgSha });
    const missingWasmProvAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      credentials: { accountId: 'acc_og', scriptName: 'kinloom-og', apiToken: 'tok_og' },
      healthCheckOrigin: 'https://og.archive.example',
      siteConfig: dynamicOgSiteConfig,
      provenanceTrustedRoot: testSigstore.trustedRoot,
      fetchImpl: createReleaseFetch({ provenanceBody: provenanceMissingWasm }),
    });
    const missingWasmProvRes = await missingWasmProvAdapter.applyRelease({
      release: discoveredRelease!,
      checkpoint: null,
    });
    expect(missingWasmProvRes.ok).toBe(false);
    expect(missingWasmProvRes.detail).toContain('SLSA provenance');

    // 6) Fails closed when downloaded WASM bytes do not match manifest SHA-256
    const badWasmBytesAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      credentials: { accountId: 'acc_og', scriptName: 'kinloom-og', apiToken: 'tok_og' },
      healthCheckOrigin: 'https://og.archive.example',
      siteConfig: dynamicOgSiteConfig,
      provenanceTrustedRoot: testSigstore.trustedRoot,
      fetchImpl: createReleaseFetch({
        wasmOverrideBytes: Uint8Array.from([0xde, 0xad, 0xbe, 0xef]),
      }),
    });
    const badWasmRes = await badWasmBytesAdapter.applyRelease({
      release: discoveredRelease!,
      checkpoint: null,
    });
    expect(badWasmRes.ok).toBe(false);
    expect(badWasmRes.detail).toContain('dynamic-OG WASM SHA-256 checksum mismatch');
  });

  it('requires SLSA provenance attestation for SPA assets bundles and D1 migrations manifests before uploading or executing SQL', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const workerSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const canaryIndex = await buildSampleSpaAssetEntry(
      '/index.html',
      '<!doctype html><title>Canary</title>',
      'text/html; charset=utf-8'
    );
    const spaPayload = JSON.stringify({
      schema_version: 1,
      version: '0.99.4',
      tag: 'v0.99.4',
      files: [canaryIndex],
    });
    const spaSha = await computeSha256Hex(spaPayload);

    const canarySql = 'CREATE TABLE IF NOT EXISTS slsa_canary_unattested (id INTEGER PRIMARY KEY);';
    const canarySqlSha = await computeSha256Hex(canarySql);
    const migrationsPayload = JSON.stringify({
      version: '0.99.4',
      tag: 'v0.99.4',
      migrations: [{ name: '0099_canary_unattested.sql', sha256: canarySqlSha, sql: canarySql }],
    });
    const migrationsManifestSha = await computeSha256Hex(migrationsPayload);

    // Proof condition: valid .intoto.jsonl attesting ONLY workerSha (omitting SPA and migrations digests)
    const workerOnlyProv = `${await testSigstore.signBundle({
      sha256: workerSha,
      subjectName: 'kinloom-worker-v0.99.4.mjs',
    })}\n`;
    // Full .intoto.jsonl attesting Worker, SPA, and migrations digests
    const fullProv = `${workerOnlyProv}${await testSigstore.signBundle({
      sha256: spaSha,
      subjectName: 'kinloom-spa-assets-v0.99.4.json',
    })}\n${await testSigstore.signBundle({
      sha256: migrationsManifestSha,
      subjectName: 'kinloom-migrations-v0.99.4.json',
    })}\n`;

    let spaUploadCalled = false;
    let versionUploadCalled = false;

    const makeFetch = (opts: {
      readonly provenanceBody: string;
      readonly migrationsBody?: string;
      readonly provRedirectUrl?: string;
    }): typeof fetch => {
      return async (input, init) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.endsWith('.intoto.jsonl')) {
          const res = new Response(opts.provenanceBody, { status: 200 });
          if (opts.provRedirectUrl) {
            Object.defineProperty(res, 'url', { value: opts.provRedirectUrl });
          }
          return res;
        }
        if (url.endsWith('kinloom-migrations-v0.99.4.json')) {
          return new Response(opts.migrationsBody ?? migrationsPayload, { status: 200 });
        }
        if (url.endsWith('kinloom-worker-v0.99.4.mjs')) {
          return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
        }
        if (url.endsWith('kinloom-spa-assets-v0.99.4.json')) {
          return new Response(spaPayload, { status: 200 });
        }
        if (method === 'POST' && url.endsWith('/assets-upload-session')) {
          spaUploadCalled = true;
          return new Response(JSON.stringify({ success: true, result: { jwt: 'jwt_ok', buckets: [] } }), {
            status: 200,
          });
        }
        if (method === 'POST' && url.endsWith('/versions')) {
          versionUploadCalled = true;
          return new Response(JSON.stringify({ success: true, result: { id: 'ver_attested' } }), {
            status: 200,
          });
        }
        if (method === 'POST' && url.endsWith('/deployments')) {
          return new Response(JSON.stringify({ success: true, result: { id: 'dep_attested' } }), {
            status: 200,
          });
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      };
    };

    const makeAdapter = (fetchImpl: typeof fetch) =>
      new CloudflareWorkersSelfUpdateAdapter({
        db,
        bucket,
        clock,
        currentVersion: '0.99.3',
        credentials: { accountId: 'acc_sec', scriptName: 'kinloom-sec', apiToken: 'tok_sec' },
        healthCheckOrigin: 'https://archive.example.com',
        fetchImpl,
        provenanceTrustedRoot: testSigstore.trustedRoot,
      });

    const release: SiteUpdateReleaseInfo = {
      version: '0.99.4',
      tag: 'v0.99.4',
      published_at: '2026-11-29T03:00:00Z',
      bump_kind: 'patch',
      summary: 'Provenance hardening test',
      highlights: [],
      sha256: workerSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.4/kinloom-v0.99.4.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.4',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.4/kinloom-worker-v0.99.4.mjs',
      spa_assets_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.4/kinloom-spa-assets-v0.99.4.json',
      spa_assets_sha256: spaSha,
      migrations_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.4/kinloom-migrations-v0.99.4.json',
      migrations_sha256: migrationsManifestSha,
      requires_migrations: ['0099_canary_unattested.sql'],
      breaking_notes: null,
    };

    // 1) Worker-only .intoto.jsonl rejects unattested migrations manifest before executing any SQL
    const unattestedMigRes = await makeAdapter(makeFetch({ provenanceBody: workerOnlyProv })).runMigrations({
      migrations: ['0099_canary_unattested.sql'],
      release,
    });
    expect(unattestedMigRes.ok).toBe(false);
    expect(unattestedMigRes.detail).toContain('SLSA provenance');
    const canaryTableAfterUnattested = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'slsa_canary_unattested'")
      .first<{ name?: string }>();
    expect(canaryTableAfterUnattested).toBeNull();

    // 2) Worker-only .intoto.jsonl rejects unattested SPA assets bundle before uploading SPA assets or Worker
    const unattestedApplyRes = await makeAdapter(makeFetch({ provenanceBody: workerOnlyProv })).applyRelease({
      release,
      checkpoint: null,
    });
    expect(unattestedApplyRes.ok).toBe(false);
    expect(unattestedApplyRes.detail).toContain('SLSA provenance');
    expect(spaUploadCalled).toBe(false);
    expect(versionUploadCalled).toBe(false);

    // 3) Migrations missing provenance_url, untrusted provenance_url, untrusted redirect, mismatched migrations_sha256, and malformed JSON fail closed
    const missingProvMig = await makeAdapter(makeFetch({ provenanceBody: fullProv })).runMigrations({
      migrations: ['0099_canary_unattested.sql'],
      release: { ...release, provenance_url: null },
    });
    expect(missingProvMig.ok).toBe(false);
    expect(missingProvMig.detail).toContain('missing a required SLSA provenance');

    const untrustedProvMig = await makeAdapter(makeFetch({ provenanceBody: fullProv })).runMigrations({
      migrations: ['0099_canary_unattested.sql'],
      release: { ...release, provenance_url: 'https://evil.example.com/fake.intoto.jsonl' },
    });
    expect(untrustedProvMig.ok).toBe(false);
    expect(untrustedProvMig.detail).toContain('Untrusted SLSA provenance URL');

    const redirectedProvMig = await makeAdapter(
      makeFetch({ provenanceBody: fullProv, provRedirectUrl: 'https://evil.example.com/p.jsonl' })
    ).runMigrations({
      migrations: ['0099_canary_unattested.sql'],
      release,
    });
    expect(redirectedProvMig.ok).toBe(false);
    expect(redirectedProvMig.detail).toContain('Untrusted redirected SLSA provenance URL');

    const mismatchedMigSha = await makeAdapter(makeFetch({ provenanceBody: fullProv })).runMigrations({
      migrations: ['0099_canary_unattested.sql'],
      release: { ...release, migrations_sha256: '0'.repeat(64) },
    });
    expect(mismatchedMigSha.ok).toBe(false);
    expect(mismatchedMigSha.detail).toContain('SHA-256 mismatch for bundled migrations manifest');

    const badMigJson = '{not-valid-json';
    const badMigJsonProv = `${await testSigstore.signBundle({
      sha256: await computeSha256Hex(badMigJson),
      subjectName: 'kinloom-migrations-v0.99.4.json',
    })}\n`;
    const malformedMigJsonRes = await makeAdapter(
      makeFetch({ provenanceBody: badMigJsonProv, migrationsBody: badMigJson })
    ).runMigrations({
      migrations: ['0099_canary_unattested.sql'],
      release: { ...release, migrations_sha256: null },
    });
    expect(malformedMigJsonRes.ok).toBe(false);
    expect(malformedMigJsonRes.detail).toContain('malformed JSON');

    // 4) Legacy release manifest without migrations_sha256 still enforces provenance and succeeds when attested
    const legacyNoMigShaRes = await makeAdapter(makeFetch({ provenanceBody: fullProv })).runMigrations({
      migrations: ['0099_canary_unattested.sql'],
      release: { ...release, migrations_sha256: null },
    });
    expect(legacyNoMigShaRes.ok).toBe(true);
    const canaryTableAfterAttested = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'slsa_canary_unattested'")
      .first<{ name?: string }>();
    expect(canaryTableAfterAttested?.name).toBe('slsa_canary_unattested');
    await db.prepare('DROP TABLE IF EXISTS slsa_canary_unattested').run();

    // 5) Release without SPA assets or migrations succeeds with worker-only provenance
    const noMigRes = await makeAdapter(makeFetch({ provenanceBody: workerOnlyProv })).runMigrations({
      migrations: [],
      release: { ...release, provenance_url: null },
    });
    expect(noMigRes.ok).toBe(true);

    const noSpaApplyRes = await makeAdapter(makeFetch({ provenanceBody: workerOnlyProv })).applyRelease({
      release: { ...release, spa_assets_url: null, spa_assets_sha256: null },
      checkpoint: null,
    });
    expect(noSpaApplyRes.ok).toBe(true);
    expect(spaUploadCalled).toBe(false);
    expect(versionUploadCalled).toBe(true);

    // 6) Full release with attested Worker + SPA + migrations succeeds end-to-end
    spaUploadCalled = false;
    versionUploadCalled = false;
    const fullMigRes = await makeAdapter(makeFetch({ provenanceBody: fullProv })).runMigrations({
      migrations: ['0099_canary_unattested.sql'],
      release,
    });
    expect(fullMigRes.ok).toBe(true);
    const fullApplyRes = await makeAdapter(makeFetch({ provenanceBody: fullProv })).applyRelease({
      release,
      checkpoint: null,
    });
    expect(fullApplyRes.ok).toBe(true);
    expect(spaUploadCalled).toBe(true);
    expect(versionUploadCalled).toBe(true);
    await db.prepare('DROP TABLE IF EXISTS slsa_canary_unattested').run();
  });
});
