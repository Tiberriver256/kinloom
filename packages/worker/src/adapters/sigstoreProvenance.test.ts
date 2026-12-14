import { describe, expect, it } from 'vitest';
import {
  buildDssePae,
  DEFAULT_SIGSTORE_TRUSTED_ROOT,
  type SigstoreTrustedRoot,
  verifySigstoreProvenanceJsonl,
} from './sigstoreProvenance.js';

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

function derLen(len: number): Uint8Array {
  if (len < 128) return new Uint8Array([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Uint8Array): Uint8Array {
  return concatBytes(new Uint8Array([tag]), derLen(content.byteLength), content);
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
    while (start < value.byteLength - 1 && value[start] === 0) start++;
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
    for (let j = 0; j < enc.length - 1; j++) enc[j] = (enc[j] ?? 0) | 0x80;
    out.push(...enc);
  }
  return derTag(0x06, new Uint8Array(out));
}

function derUtf8(str: string): Uint8Array {
  return derTag(0x0c, new TextEncoder().encode(str));
}

function derUtcTime(date: Date): Uint8Array {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yy = pad(date.getUTCFullYear() % 100);
  const s = `${yy}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x17, new TextEncoder().encode(s));
}

function derDn(cn: string): Uint8Array {
  return derSeq(derSet(derSeq(derOid('2.5.4.3'), derUtf8(cn))));
}

function derExt(oid: string, valueBytes: Uint8Array, critical = false): Uint8Array {
  return critical
    ? derSeq(derOid(oid), derTag(0x01, new Uint8Array([0xff])), derTag(0x04, valueBytes))
    : derSeq(derOid(oid), derTag(0x04, valueBytes));
}

function toB64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function toBuf(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function signDer(key: CryptoKey, data: Uint8Array): Promise<Uint8Array> {
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: { name: 'SHA-256' } }, key, toBuf(data))
  );
  return derSeq(derInt(sig.subarray(0, 32)), derInt(sig.subarray(32, 64)));
}

async function makeCert(params: {
  readonly serial: number;
  readonly subjectCn: string;
  readonly issuerCn: string;
  readonly notBefore: Date;
  readonly notAfter: Date;
  readonly subjectPub: CryptoKey;
  readonly issuerPriv: CryptoKey;
  readonly extensions: readonly Uint8Array[];
}): Promise<Uint8Array> {
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', params.subjectPub));
  const sigAlg = derSeq(derOid('1.2.840.10045.4.3.2'));
  const tbs = derSeq(
    derTag(0xa0, derInt(2)),
    derInt(params.serial),
    sigAlg,
    derDn(params.issuerCn),
    derSeq(derUtcTime(params.notBefore), derUtcTime(params.notAfter)),
    derDn(params.subjectCn),
    spki,
    derTag(0xa3, derSeq(...params.extensions))
  );
  const sig = await signDer(params.issuerPriv, tbs);
  return derSeq(tbs, sigAlg, derTag(0x03, concatBytes(new Uint8Array([0x00]), sig)));
}

describe('verifySigstoreProvenanceJsonl edge cases', () => {
  const sampleSha = 'a'.repeat(64);
  const repo = 'Tiberriver256/kinloom';

  it('rejects invalid expectedSha256, empty JSONL, malformed trustedRoot, and structural bundle errors', async () => {
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: '{}',
          expectedSha256: 'not-hex',
          releaseRepo: repo,
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: '   \n\n  ',
          expectedSha256: sampleSha,
          releaseRepo: repo,
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: '{}',
          expectedSha256: sampleSha,
          releaseRepo: repo,
          trustedRoot: { certificateAuthorities: [], tlogs: [] },
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: 'not-json\n[]\n{}',
          expectedSha256: sampleSha,
          releaseRepo: repo,
          trustedRoot: DEFAULT_SIGSTORE_TRUSTED_ROOT,
        })
      ).ok
    ).toBe(false);

    // Wrong payloadType, missing payload, empty signatures, invalid statement JSON / _type
    const badBundles = [
      {
        dsseEnvelope: { payloadType: 'text/plain', payload: 'e30=', signatures: [{ sig: 'AA==' }] },
        verificationMaterial: {},
      },
      {
        dsseEnvelope: {
          payloadType: 'application/vnd.in-toto+json',
          payload: '',
          signatures: [{ sig: 'AA==' }],
        },
        verificationMaterial: {},
      },
      {
        dsseEnvelope: { payloadType: 'application/vnd.in-toto+json', payload: 'e30=', signatures: [] },
        verificationMaterial: {},
      },
      {
        dsseEnvelope: {
          payloadType: 'application/vnd.in-toto+json',
          payload: Buffer.from('[]').toString('base64'),
          signatures: [{ sig: 'AA==' }],
        },
        verificationMaterial: {},
      },
      {
        dsseEnvelope: {
          payloadType: 'application/vnd.in-toto+json',
          payload: Buffer.from(JSON.stringify({ _type: 'wrong' })).toString('base64'),
          signatures: [{ sig: 'AA==' }],
        },
        verificationMaterial: {},
      },
      {
        dsseEnvelope: {
          payloadType: 'application/vnd.in-toto+json',
          payload: Buffer.from(
            JSON.stringify({
              _type: 'https://in-toto.io/Statement/v1',
              predicateType: 'https://slsa.dev/provenance/v1',
              subject: [{ digest: { sha256: sampleSha } }],
            })
          ).toString('base64'),
          signatures: [{ sig: 'AA==' }],
        },
        verificationMaterial: { certificate: { rawBytes: '!!!bad-b64!!!' } },
      },
      {
        dsseEnvelope: {
          payloadType: 'application/vnd.in-toto+json',
          payload: Buffer.from(
            JSON.stringify({
              _type: 'https://in-toto.io/Statement/v1',
              predicateType: 'https://slsa.dev/provenance/v1',
              subject: [{ digest: { sha256: sampleSha } }],
            })
          ).toString('base64'),
          signatures: [{ sig: 'AA==' }],
        },
        verificationMaterial: { x509CertificateChain: { certificates: [{ rawBytes: 'AAAA' }] } },
      },
    ];

    for (const bundle of badBundles) {
      const res = await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify(bundle),
        expectedSha256: sampleSha,
        releaseRepo: repo,
      });
      expect(res.ok).toBe(false);
    }
  });

  it('verifies UTCTime + Fulcio v1 issuer and rejects Rekor/Merkle/repo/releaseRepo edge cases', async () => {
    const rootKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const leafKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const rekorKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);

    const rootCert = await makeCert({
      serial: 1,
      subjectCn: 'utc-root',
      issuerCn: 'utc-root',
      notBefore: new Date('2025-01-01T00:00:00Z'),
      notAfter: new Date('2030-01-01T00:00:00Z'),
      subjectPub: rootKey.publicKey,
      issuerPriv: rootKey.privateKey,
      extensions: [derExt('2.5.29.19', derSeq(derTag(0x01, new Uint8Array([0xff]))), true)],
    });

    const integratedSec = Math.floor(Date.parse('2026-06-01T00:00:00Z') / 1000);
    const makeLeaf = (opts?: {
      readonly sourceRepoUri?: string;
      readonly workflowRepo?: string;
      readonly isCA?: boolean;
      readonly omitDigitalSignature?: boolean;
      readonly omitCodeSigningEku?: boolean;
    }) =>
      makeCert({
        serial: 2,
        subjectCn: 'utc-leaf',
        issuerCn: 'utc-root',
        notBefore: new Date((integratedSec - 30) * 1000),
        notAfter: new Date((integratedSec + 300) * 1000),
        subjectPub: leafKey.publicKey,
        issuerPriv: rootKey.privateKey,
        extensions: [
          ...(opts?.isCA ? [derExt('2.5.29.19', derSeq(derTag(0x01, new Uint8Array([0xff]))), true)] : []),
          ...(opts?.omitDigitalSignature
            ? []
            : [derExt('2.5.29.15', derTag(0x03, new Uint8Array([0x07, 0x80])), true)]),
          ...(opts?.omitCodeSigningEku ? [] : [derExt('2.5.29.37', derSeq(derOid('1.3.6.1.5.5.7.3.3')))]),
          derExt(
            '2.5.29.17',
            derSeq(
              derTag(
                0x86,
                new TextEncoder().encode(
                  'https://github.com/Tiberriver256/kinloom/.github/workflows/publish.yml@refs/tags/v1.0.0'
                )
              )
            ),
            true
          ),
          // Fulcio v1 raw UTF-8 issuer OID
          derExt(
            '1.3.6.1.4.1.57264.1.1',
            new TextEncoder().encode('https://token.actions.githubusercontent.com')
          ),
          ...(opts?.sourceRepoUri ? [derExt('1.3.6.1.4.1.57264.1.12', derUtf8(opts.sourceRepoUri))] : []),
          ...(opts?.workflowRepo
            ? [derExt('1.3.6.1.4.1.57264.1.5', new TextEncoder().encode(opts.workflowRepo))]
            : []),
        ],
      });

    const rekorSpki = new Uint8Array(await crypto.subtle.exportKey('spki', rekorKey.publicKey));
    const rekorLogId = new Uint8Array(await crypto.subtle.digest('SHA-256', toBuf(rekorSpki)));
    const trustedRoot: SigstoreTrustedRoot = {
      certificateAuthorities: [
        {
          uri: 'https://fulcio.example',
          validFor: { start: '2025-01-01T00:00:00Z', end: '2030-01-01T00:00:00Z' },
          certChain: [toB64(rootCert)],
        },
      ],
      tlogs: [
        {
          baseUrl: 'https://rekor.example',
          logId: toB64(rekorLogId),
          publicKey: toB64(rekorSpki),
          validFor: { start: '2025-01-01T00:00:00Z', end: '2030-01-01T00:00:00Z' },
        },
      ],
    };

    const statementBytes = new TextEncoder().encode(
      JSON.stringify({
        _type: 'https://in-toto.io/Statement/v1',
        predicateType: 'https://slsa.dev/provenance/v1',
        subject: [{ name: 'worker.mjs', digest: { sha256: sampleSha } }],
      })
    );
    const pae = buildDssePae('application/vnd.in-toto+json', statementBytes);
    const dsseSig = await signDer(leafKey.privateKey, pae);
    const payloadSha = Buffer.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', toBuf(statementBytes)))
    ).toString('hex');

    const bodyBytes = new TextEncoder().encode(
      JSON.stringify({
        apiVersion: '0.0.1',
        kind: 'dsse',
        spec: {
          payloadHash: { algorithm: 'sha256', value: payloadSha },
          signatures: [{ signature: toB64(dsseSig) }],
        },
      })
    );
    const bodyB64 = toB64(bodyBytes);
    const setPayload = JSON.stringify({
      body: bodyB64,
      integratedTime: integratedSec,
      logID: Buffer.from(rekorLogId).toString('hex'),
      logIndex: 0,
    });
    const setSig = await signDer(rekorKey.privateKey, new TextEncoder().encode(setPayload));

    const validLeaf = await makeLeaf();
    const baseBundle = {
      verificationMaterial: {
        certificate: { rawBytes: toB64(validLeaf) },
        tlogEntries: [
          {
            logIndex: 0,
            logId: { keyId: toB64(rekorLogId) },
            integratedTime: integratedSec,
            canonicalizedBody: bodyB64,
            inclusionPromise: { signedEntryTimestamp: toB64(setSig) },
          },
        ],
      },
      dsseEnvelope: {
        payloadType: 'application/vnd.in-toto+json',
        payload: toB64(statementBytes),
        signatures: [{ sig: toB64(dsseSig) }],
      },
    };

    // Valid UTCTime + Fulcio v1 issuer passes
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(baseBundle),
          expectedSha256: sampleSha,
          releaseRepo: repo,
          trustedRoot,
        })
      ).ok
    ).toBe(true);

    // Invalid releaseRepo format rejected
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(baseBundle),
          expectedSha256: sampleSha,
          releaseRepo: 'invalid-repo',
          trustedRoot,
        })
      ).ok
    ).toBe(false);

    // Mismatched sourceRepoUri extension rejected
    const badSourceRepoLeaf = await makeLeaf({ sourceRepoUri: 'https://github.com/other/repo' });
    const badSourceRepoBundle = structuredClone(baseBundle);
    badSourceRepoBundle.verificationMaterial.certificate.rawBytes = toB64(badSourceRepoLeaf);
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(badSourceRepoBundle),
          expectedSha256: sampleSha,
          releaseRepo: repo,
          trustedRoot,
        })
      ).detail
    ).toContain('source repository URI');

    // Mismatched githubWorkflowRepo extension rejected
    const badWorkflowRepoLeaf = await makeLeaf({ workflowRepo: 'other/repo' });
    const badWorkflowRepoBundle = structuredClone(baseBundle);
    badWorkflowRepoBundle.verificationMaterial.certificate.rawBytes = toB64(badWorkflowRepoLeaf);
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(badWorkflowRepoBundle),
          expectedSha256: sampleSha,
          releaseRepo: repo,
          trustedRoot,
        })
      ).detail
    ).toContain('workflow repository');

    // Missing tlogEntries, bad integratedTime, bad logIndex, bad logId, mismatched Rekor body, bad Merkle proof
    const tlogCases: Array<Record<string, unknown>> = [
      { logIndex: 0, logId: { keyId: toB64(rekorLogId) }, integratedTime: 0, canonicalizedBody: bodyB64 },
      {
        logIndex: -1,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: bodyB64,
      },
      {
        logIndex: 0,
        logId: { keyId: toB64(new Uint8Array(32)) },
        integratedTime: integratedSec,
        canonicalizedBody: bodyB64,
      },
      {
        logIndex: 0,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: '!!!',
      },
      {
        logIndex: 0,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: toB64(
          new TextEncoder().encode(JSON.stringify({ kind: 'unknown', apiVersion: '1', spec: {} }))
        ),
      },
      {
        logIndex: 0,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: bodyB64,
        inclusionProof: {
          logIndex: 0,
          treeSize: 1,
          rootHash: toB64(new Uint8Array(32)),
          hashes: [],
          checkpoint: { envelope: 'bad' },
        },
      },
      {
        logIndex: 0,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: bodyB64,
        inclusionProof: {
          logIndex: 5,
          treeSize: 2,
          rootHash: toB64(new Uint8Array(32)),
          hashes: [],
          checkpoint: { envelope: 'a\n2\nAAAA\n\n\u2014 x AAAAAAAA\n' },
        },
      },
    ];
    for (const badEntry of tlogCases) {
      const b = structuredClone(baseBundle) as Record<string, unknown>;
      (b['verificationMaterial'] as Record<string, unknown>)['tlogEntries'] = [badEntry];
      const res = await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify(b),
        expectedSha256: sampleSha,
        releaseRepo: repo,
        trustedRoot,
      });
      expect(res.ok).toBe(false);
    }

    // Multi-level Merkle inclusion proof (treeSize=5, logIndex=2: exercises inner left/right AND border right)
    const leafHash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', toBuf(concatBytes(new Uint8Array([0x00]), bodyBytes)))
    );
    const hInner0 = new Uint8Array(32).fill(0x11);
    const hInner1 = new Uint8Array(32).fill(0x22);
    const hBorder = new Uint8Array(32).fill(0x33);
    // For logIndex=2 (binary 010), treeSize=5 (size-1=4, 2^4=6 -> inner=3):
    // bit 0 = 0 -> hash(leaf, hInner0)
    // bit 1 = 1 -> hash(hInner1, acc)
    // bit 2 = 0 -> hash(acc, hBorder)
    const step1 = new Uint8Array(
      await crypto.subtle.digest('SHA-256', toBuf(concatBytes(new Uint8Array([0x01]), leafHash, hInner0)))
    );
    const step2 = new Uint8Array(
      await crypto.subtle.digest('SHA-256', toBuf(concatBytes(new Uint8Array([0x01]), hInner1, step1)))
    );
    const root5 = new Uint8Array(
      await crypto.subtle.digest('SHA-256', toBuf(concatBytes(new Uint8Array([0x01]), step2, hBorder)))
    );
    const root5B64 = toB64(root5);
    const note5 = `rekor.example - 1\n5\n${root5B64}\n`;
    const note5Sig = await signDer(rekorKey.privateKey, new TextEncoder().encode(note5));
    const witnessKeyHint = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const witnessSigPayload = concatBytes(witnessKeyHint, new Uint8Array(72).fill(0x55));
    // Witnessed C2SP checkpoint: Rekor signature + third-party witness cosignature line
    const cp5Env = `${note5}\n\u2014 rekor.example ${toB64(concatBytes(rekorLogId.subarray(0, 4), note5Sig))}\n\u2014 sigstore.witness ${toB64(witnessSigPayload)}\n`;
    const setPayloadIdx2 = JSON.stringify({
      body: bodyB64,
      integratedTime: integratedSec,
      logID: Buffer.from(rekorLogId).toString('hex'),
      logIndex: 2,
    });
    const setSigIdx2 = await signDer(rekorKey.privateKey, new TextEncoder().encode(setPayloadIdx2));

    // inclusionProof without SET must be rejected because integratedTime is unauthenticated
    const merkleWithoutSetBundle = structuredClone(baseBundle) as Record<string, unknown>;
    (merkleWithoutSetBundle['verificationMaterial'] as Record<string, unknown>)['tlogEntries'] = [
      {
        logIndex: '2',
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: String(integratedSec),
        canonicalizedBody: bodyB64,
        inclusionProof: {
          logIndex: '2',
          treeSize: '5',
          rootHash: root5B64,
          hashes: [toB64(hInner0), toB64(hInner1), toB64(hBorder)],
          checkpoint: { envelope: cp5Env },
        },
      },
    ];
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(merkleWithoutSetBundle),
          expectedSha256: sampleSha,
          releaseRepo: repo,
          trustedRoot,
        })
      ).ok
    ).toBe(false);

    // Witnessed C2SP checkpoint + valid Merkle inclusion proof + valid SET passes
    const merkleBundle = structuredClone(baseBundle) as Record<string, unknown>;
    (merkleBundle['verificationMaterial'] as Record<string, unknown>)['tlogEntries'] = [
      {
        logIndex: '2',
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: String(integratedSec),
        canonicalizedBody: bodyB64,
        inclusionPromise: { signedEntryTimestamp: toB64(setSigIdx2) },
        inclusionProof: {
          logIndex: '2',
          treeSize: '5',
          rootHash: root5B64,
          hashes: [toB64(hInner0), toB64(hInner1), toB64(hBorder)],
          checkpoint: { envelope: cp5Env },
        },
      },
    ];
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(merkleBundle),
          expectedSha256: sampleSha,
          releaseRepo: repo,
          trustedRoot,
        })
      ).ok
    ).toBe(true);

    // Leaf certificate constraint rejections: isCA=true, missing digitalSignature, missing codeSigning EKU
    for (const badLeaf of [
      await makeLeaf({ isCA: true }),
      await makeLeaf({ omitDigitalSignature: true }),
      await makeLeaf({ omitCodeSigningEku: true }),
    ]) {
      const b = structuredClone(baseBundle);
      b.verificationMaterial.certificate.rawBytes = toB64(badLeaf);
      expect(
        (
          await verifySigstoreProvenanceJsonl({
            jsonlText: JSON.stringify(b),
            expectedSha256: sampleSha,
            releaseRepo: repo,
            trustedRoot,
          })
        ).ok
      ).toBe(false);
    }

    // Rekor payloadHash.algorithm must be strictly 'sha256' for both dsse v0.0.1 and intoto v0.0.2
    for (const badBodyObj of [
      {
        apiVersion: '0.0.1',
        kind: 'dsse',
        spec: {
          payloadHash: { algorithm: 'sha512', value: payloadSha },
          signatures: [{ signature: toB64(dsseSig) }],
        },
      },
      {
        apiVersion: '0.0.1',
        kind: 'dsse',
        spec: {
          payloadHash: { value: payloadSha },
          signatures: [{ signature: toB64(dsseSig) }],
        },
      },
      {
        apiVersion: '0.0.2',
        kind: 'intoto',
        spec: {
          content: {
            envelope: {
              signatures: [{ sig: toB64(new TextEncoder().encode(toB64(dsseSig))) }],
            },
            payloadHash: { algorithm: 'sha1', value: payloadSha },
          },
        },
      },
    ]) {
      const badBodyB64 = toB64(new TextEncoder().encode(JSON.stringify(badBodyObj)));
      const badSetPayload = JSON.stringify({
        body: badBodyB64,
        integratedTime: integratedSec,
        logID: Buffer.from(rekorLogId).toString('hex'),
        logIndex: 0,
      });
      const badSetSig = await signDer(rekorKey.privateKey, new TextEncoder().encode(badSetPayload));
      const b = structuredClone(baseBundle);
      b.verificationMaterial.tlogEntries = [
        {
          logIndex: 0,
          logId: { keyId: toB64(rekorLogId) },
          integratedTime: integratedSec,
          canonicalizedBody: badBodyB64,
          inclusionPromise: { signedEntryTimestamp: toB64(badSetSig) },
        },
      ];
      expect(
        (
          await verifySigstoreProvenanceJsonl({
            jsonlText: JSON.stringify(b),
            expectedSha256: sampleSha,
            releaseRepo: repo,
            trustedRoot,
          })
        ).ok
      ).toBe(false);
    }

    // ASN.1 DER parser hardening: recursion depth > 32, non-minimal lengths, indefinite length, trailing bytes
    let deeplyNested: Uint8Array = new Uint8Array([0x05, 0x00]);
    for (let d = 0; d < 40; d++) {
      deeplyNested = derSeq(deeplyNested);
    }
    const nonMinimalShortLen = new Uint8Array([0x30, 0x81, 0x02, 0x05, 0x00]);
    const leadingZeroLongLen = concatBytes(new Uint8Array([0x30, 0x82, 0x00, 0x80]), new Uint8Array(128));
    const indefiniteLen = new Uint8Array([0x30, 0x80, 0x05, 0x00, 0x00, 0x00]);
    const trailingBytesCert = concatBytes(validLeaf, new Uint8Array([0x00]));
    for (const badCertBytes of [
      deeplyNested,
      nonMinimalShortLen,
      leadingZeroLongLen,
      indefiniteLen,
      trailingBytesCert,
    ]) {
      const b = structuredClone(baseBundle);
      b.verificationMaterial.certificate.rawBytes = toB64(badCertBytes);
      expect(
        (
          await verifySigstoreProvenanceJsonl({
            jsonlText: JSON.stringify(b),
            expectedSha256: sampleSha,
            releaseRepo: repo,
            trustedRoot,
          })
        ).ok
      ).toBe(false);
    }

    // Malformed inclusionProof / checkpoint / inclusionPromise / DSSE DER signatures
    const extraBadEntries: Array<Record<string, unknown>> = [
      {
        logIndex: 0,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: bodyB64,
        inclusionProof: 'not-an-object',
      },
      {
        logIndex: 0,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: bodyB64,
        inclusionProof: {
          logIndex: '2',
          treeSize: '5',
          rootHash: root5B64,
          hashes: ['!!!not-b64!!!'],
          checkpoint: { envelope: cp5Env },
        },
      },
      {
        logIndex: 0,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: bodyB64,
        inclusionProof: {
          logIndex: '2',
          treeSize: '5',
          rootHash: root5B64,
          hashes: [toB64(hInner0), toB64(hInner1), toB64(hBorder)],
          checkpoint: { envelope: `${note5}\nbad-sig-line\n` },
        },
      },
      {
        logIndex: 0,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: bodyB64,
        inclusionProof: {
          logIndex: '2',
          treeSize: '5',
          rootHash: root5B64,
          hashes: [toB64(hInner0), toB64(hInner1), toB64(hBorder)],
          checkpoint: { envelope: `${note5}\n\u2014 rekor.example ${toB64(new Uint8Array(10))}\n` },
        },
      },
      {
        logIndex: 0,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: bodyB64,
        inclusionPromise: 'not-an-object',
      },
      {
        logIndex: 0,
        logId: { keyId: toB64(rekorLogId) },
        integratedTime: integratedSec,
        canonicalizedBody: bodyB64,
        inclusionPromise: { signedEntryTimestamp: '!!!not-b64!!!' },
      },
    ];
    for (const badEntry of extraBadEntries) {
      const b = structuredClone(baseBundle) as Record<string, unknown>;
      (b['verificationMaterial'] as Record<string, unknown>)['tlogEntries'] = [badEntry];
      expect(
        (
          await verifySigstoreProvenanceJsonl({
            jsonlText: JSON.stringify(b),
            expectedSha256: sampleSha,
            releaseRepo: repo,
            trustedRoot,
          })
        ).ok
      ).toBe(false);
    }

    // Malformed DER ECDSA signatures (non-sequence, negative integer, non-minimal zero)
    for (const badDer of [
      new Uint8Array([0x05, 0x00]),
      derSeq(derTag(0x02, new Uint8Array([0x80])), derInt(1)),
      derSeq(derTag(0x02, new Uint8Array([0x00, 0x01])), derInt(1)),
      derSeq(derTag(0x02, new Uint8Array(40).fill(0x01)), derInt(1)),
    ]) {
      const b = structuredClone(baseBundle);
      b.dsseEnvelope.signatures = [{ sig: toB64(badDer) }];
      expect(
        (
          await verifySigstoreProvenanceJsonl({
            jsonlText: JSON.stringify(b),
            expectedSha256: sampleSha,
            releaseRepo: repo,
            trustedRoot,
          })
        ).ok
      ).toBe(false);
    }
  });
});
