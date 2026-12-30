import { describe, expect, it } from 'vitest';
import {
  buildDssePae,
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
    while (start < value.byteLength - 1 && value[start] === 0) start += 1;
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
  for (let i = 2; i < parts.length; i += 1) {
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
    for (let j = 0; j < enc.length - 1; j += 1) enc[j] = (enc[j] ?? 0) | 0x80;
    out.push(...enc);
  }
  return derTag(0x06, new Uint8Array(out));
}

function derUtf8(str: string): Uint8Array {
  return derTag(0x0c, new TextEncoder().encode(str));
}

function derGeneralizedTime(date: Date): Uint8Array {
  const pad = (n: number) => String(n).padStart(2, '0');
  const s = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x18, new TextEncoder().encode(s));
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

async function signDer(
  key: CryptoKey,
  data: Uint8Array,
  hash: 'SHA-256' | 'SHA-384' = 'SHA-256',
  coordBytes = 32
): Promise<Uint8Array> {
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: { name: hash } }, key, toBuf(data))
  );
  return derSeq(derInt(sig.subarray(0, coordBytes)), derInt(sig.subarray(coordBytes, coordBytes * 2)));
}

async function makeCert(params: {
  readonly serial: number;
  readonly subjectCn: string;
  readonly issuerCn: string;
  readonly notBefore: Date;
  readonly notAfter: Date;
  readonly subjectPub: CryptoKey;
  readonly issuerPriv: CryptoKey;
  readonly sigHash?: 'SHA-256' | 'SHA-384';
  readonly coordBytes?: number;
  readonly extensions: readonly Uint8Array[];
}): Promise<Uint8Array> {
  const hash = params.sigHash ?? 'SHA-256';
  const coordBytes = params.coordBytes ?? 32;
  const sigOid = hash === 'SHA-384' ? '1.2.840.10045.4.3.3' : '1.2.840.10045.4.3.2';
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', params.subjectPub));
  const sigAlg = derSeq(derOid(sigOid));
  const tbs = derSeq(
    derTag(0xa0, derInt(2)),
    derInt(params.serial),
    sigAlg,
    derDn(params.issuerCn),
    derSeq(derGeneralizedTime(params.notBefore), derGeneralizedTime(params.notAfter)),
    derDn(params.subjectCn),
    spki,
    derTag(0xa3, derSeq(...params.extensions))
  );
  const sig = await signDer(params.issuerPriv, tbs, hash, coordBytes);
  return derSeq(tbs, sigAlg, derTag(0x03, concatBytes(new Uint8Array([0x00]), sig)));
}

describe('sigstoreProvenance branch coverage', () => {
  const sampleSha = 'c'.repeat(64);
  const releaseRepo = 'example-org/kinloom-test';

  it('encodes DSSEv1 PAE byte lengths accurately for multi-byte UTF-8 payloads', () => {
    const payload = new TextEncoder().encode('café');
    const pae = buildDssePae('application/vnd.in-toto+json', payload);
    const expectedPrefix = `DSSEv1 ${'application/vnd.in-toto+json'.length} application/vnd.in-toto+json ${payload.byteLength} `;
    expect(new TextDecoder().decode(pae)).toBe(`${expectedPrefix}café`);
  });

  it('verifies P-384 + SHA-384 + GeneralizedTime + Fulcio v2 issuer + main branch SAN + intoto v0.0.2', async () => {
    const rootKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, [
      'sign',
      'verify',
    ]);
    const intKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, [
      'sign',
      'verify',
    ]);
    const leafKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, [
      'sign',
      'verify',
    ]);
    const rekorKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, [
      'sign',
      'verify',
    ]);

    const rootSki = new Uint8Array(20).fill(0xa1);
    const intSki = new Uint8Array(20).fill(0xb2);

    const rootCert = await makeCert({
      serial: 1,
      subjectCn: 'p384-root',
      issuerCn: 'p384-root',
      notBefore: new Date('2025-01-01T00:00:00Z'),
      notAfter: new Date('2035-01-01T00:00:00Z'),
      subjectPub: rootKey.publicKey,
      issuerPriv: rootKey.privateKey,
      sigHash: 'SHA-384',
      coordBytes: 48,
      extensions: [
        derExt('2.5.29.19', derSeq(derTag(0x01, new Uint8Array([0xff]))), true),
        derExt('2.5.29.14', derTag(0x04, rootSki)),
      ],
    });

    const intCert = await makeCert({
      serial: 2,
      subjectCn: 'p384-int',
      issuerCn: 'p384-root',
      notBefore: new Date('2025-01-01T00:00:00Z'),
      notAfter: new Date('2035-01-01T00:00:00Z'),
      subjectPub: intKey.publicKey,
      issuerPriv: rootKey.privateKey,
      sigHash: 'SHA-384',
      coordBytes: 48,
      extensions: [
        // BasicConstraints CA=true, pathLenConstraint=0
        derExt('2.5.29.19', derSeq(derTag(0x01, new Uint8Array([0xff])), derInt(0)), true),
        derExt('2.5.29.15', derTag(0x03, new Uint8Array([0x02, 0x04])), true),
        derExt('2.5.29.14', derTag(0x04, intSki)),
        derExt('2.5.29.35', derSeq(derTag(0x80, rootSki))),
      ],
    });

    const integratedSec = Math.floor(Date.parse('2026-08-15T12:00:00Z') / 1000);
    const makeLeaf = (opts?: {
      readonly san?: string;
      readonly issuer?: string | null;
      readonly aki?: Uint8Array;
      readonly notBefore?: Date;
      readonly notAfter?: Date;
      readonly sourceRepoUri?: string;
      readonly workflowRepo?: string;
    }) =>
      makeCert({
        serial: 3,
        subjectCn: 'p384-leaf',
        issuerCn: 'p384-int',
        notBefore: opts?.notBefore ?? new Date((integratedSec - 60) * 1000),
        notAfter: opts?.notAfter ?? new Date((integratedSec + 600) * 1000),
        subjectPub: leafKey.publicKey,
        issuerPriv: intKey.privateKey,
        sigHash: 'SHA-384',
        coordBytes: 48,
        extensions: [
          derExt('2.5.29.15', derTag(0x03, new Uint8Array([0x07, 0x80])), true),
          derExt('2.5.29.37', derSeq(derOid('1.3.6.1.5.5.7.3.3'))),
          derExt('2.5.29.35', derSeq(derTag(0x80, opts?.aki ?? intSki))),
          derExt(
            '2.5.29.17',
            derSeq(
              derTag(
                0x86,
                new TextEncoder().encode(
                  opts?.san ??
                    `https://github.com/${releaseRepo}/.github/workflows/publish.yml@refs/heads/main`
                )
              )
            ),
            true
          ),
          ...(opts?.issuer === null
            ? []
            : [
                derExt(
                  '1.3.6.1.4.1.57264.1.8',
                  derUtf8(opts?.issuer ?? 'https://token.actions.githubusercontent.com')
                ),
              ]),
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
          uri: 'https://fulcio.example.org',
          validFor: { start: '2025-01-01T00:00:00Z', end: '2035-01-01T00:00:00Z' },
          certChain: [toB64(rootCert)],
        },
      ],
      tlogs: [
        {
          baseUrl: 'https://rekor.example.org',
          logId: toB64(rekorLogId),
          publicKey: toB64(rekorSpki),
          validFor: { start: '2025-01-01T00:00:00Z', end: '2035-01-01T00:00:00Z' },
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
    const dsseSig = await signDer(leafKey.privateKey, pae, 'SHA-384', 48);
    const payloadSha = Buffer.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', toBuf(statementBytes)))
    ).toString('hex');

    // Valid intoto v0.0.2 double-base64 signature
    const intotoBodyBytes = new TextEncoder().encode(
      JSON.stringify({
        apiVersion: '0.0.2',
        kind: 'intoto',
        spec: {
          content: {
            envelope: {
              signatures: [{ sig: toB64(new TextEncoder().encode(toB64(dsseSig))) }],
            },
            payloadHash: { algorithm: 'sha256', value: payloadSha },
          },
        },
      })
    );
    const intotoBodyB64 = toB64(intotoBodyBytes);
    const signSet = async (bodyB64: string, logIndex: number, intTime = integratedSec) => {
      const payload = JSON.stringify({
        body: bodyB64,
        integratedTime: intTime,
        logID: Buffer.from(rekorLogId).toString('hex'),
        logIndex,
      });
      return toB64(await signDer(rekorKey.privateKey, new TextEncoder().encode(payload), 'SHA-384', 48));
    };

    const leafCert = await makeLeaf({
      sourceRepoUri: `https://github.com/${releaseRepo.toUpperCase()}`,
      workflowRepo: releaseRepo.toUpperCase(),
    });
    const validIntotoBundle = {
      verificationMaterial: {
        x509CertificateChain: {
          certificates: [{ rawBytes: toB64(leafCert) }, { rawBytes: toB64(intCert) }],
        },
        tlogEntries: [
          {
            logIndex: 0,
            logId: { keyId: toB64(rekorLogId) },
            integratedTime: integratedSec,
            canonicalizedBody: intotoBodyB64,
            inclusionPromise: { signedEntryTimestamp: await signSet(intotoBodyB64, 0) },
          },
        ],
      },
      dsseEnvelope: {
        payloadType: 'application/vnd.in-toto+json',
        payload: toB64(statementBytes),
        signatures: [{ sig: toB64(dsseSig) }],
      },
    };

    // Multi-line JSONL recovery: line 1 malformed, line 2 valid with uppercase expectedSha256
    const okRes = await verifySigstoreProvenanceJsonl({
      jsonlText: `{malformed\n${JSON.stringify(validIntotoBundle)}`,
      expectedSha256: sampleSha.toUpperCase(),
      releaseRepo,
      trustedRoot,
    });
    expect(okRes).toEqual({
      ok: true,
      detail: 'SLSA provenance Sigstore bundle cryptographically verified.',
    });

    // Identity failure cases: missing issuer, wrong issuer, empty tag ref, wrong workflow path
    const missingIssuerLeaf = await makeLeaf({ issuer: null });
    const missingIssuerBundle = structuredClone(validIntotoBundle);
    missingIssuerBundle.verificationMaterial.x509CertificateChain.certificates[0] = {
      rawBytes: toB64(missingIssuerLeaf),
    };
    expect(
      await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify(missingIssuerBundle),
        expectedSha256: sampleSha,
        releaseRepo,
        trustedRoot,
      })
    ).toEqual({
      ok: false,
      detail: 'SLSA provenance certificate OIDC issuer "missing" does not match GitHub Actions.',
    });

    const wrongIssuerLeaf = await makeLeaf({ issuer: 'https://accounts.example.com' });
    const wrongIssuerBundle = structuredClone(validIntotoBundle);
    wrongIssuerBundle.verificationMaterial.x509CertificateChain.certificates[0] = {
      rawBytes: toB64(wrongIssuerLeaf),
    };
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(wrongIssuerBundle),
          expectedSha256: sampleSha,
          releaseRepo,
          trustedRoot,
        })
      ).detail
    ).toContain('accounts.example.com');

    for (const badSan of [
      `https://github.com/${releaseRepo}/.github/workflows/publish.yml@refs/tags/`,
      `https://github.com/${releaseRepo}/.github/workflows/other.yml@refs/heads/main`,
    ]) {
      const badSanLeaf = await makeLeaf({ san: badSan });
      const b = structuredClone(validIntotoBundle);
      b.verificationMaterial.x509CertificateChain.certificates[0] = { rawBytes: toB64(badSanLeaf) };
      expect(
        (
          await verifySigstoreProvenanceJsonl({
            jsonlText: JSON.stringify(b),
            expectedSha256: sampleSha,
            releaseRepo,
            trustedRoot,
          })
        ).detail
      ).toContain('SAN does not match');
    }

    // AKI/SKI mismatch breaks certificate chain
    const badAkiLeaf = await makeLeaf({ aki: new Uint8Array(20).fill(0xff) });
    const badAkiBundle = structuredClone(validIntotoBundle);
    badAkiBundle.verificationMaterial.x509CertificateChain.certificates[0] = {
      rawBytes: toB64(badAkiLeaf),
    };
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(badAkiBundle),
          expectedSha256: sampleSha,
          releaseRepo,
          trustedRoot,
        })
      ).detail
    ).toContain('certificate chain failed verification');

    // Expired leaf certificate relative to Rekor integratedTime
    const expiredLeaf = await makeLeaf({
      notBefore: new Date((integratedSec - 600) * 1000),
      notAfter: new Date((integratedSec - 10) * 1000),
    });
    const expiredBundle = structuredClone(validIntotoBundle);
    expiredBundle.verificationMaterial.x509CertificateChain.certificates[0] = {
      rawBytes: toB64(expiredLeaf),
    };
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(expiredBundle),
          expectedSha256: sampleSha,
          releaseRepo,
          trustedRoot,
        })
      ).ok
    ).toBe(false);

    // Rekor tlog validFor window outside integratedTime
    const expiredTlogRoot: SigstoreTrustedRoot = {
      certificateAuthorities: trustedRoot.certificateAuthorities,
      tlogs: [
        {
          ...trustedRoot.tlogs[0]!,
          validFor: { start: '2025-01-01T00:00:00Z', end: '2025-12-31T00:00:00Z' },
        },
      ],
    };
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(validIntotoBundle),
          expectedSha256: sampleSha,
          releaseRepo,
          trustedRoot: expiredTlogRoot,
        })
      ).detail
    ).toContain('logId is not in the trusted root');

    // CA validFor window outside integratedTime
    const expiredCaRoot: SigstoreTrustedRoot = {
      certificateAuthorities: [
        {
          ...trustedRoot.certificateAuthorities[0]!,
          validFor: { start: '2025-01-01T00:00:00Z', end: '2025-12-31T00:00:00Z' },
        },
      ],
      tlogs: trustedRoot.tlogs,
    };
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(validIntotoBundle),
          expectedSha256: sampleSha,
          releaseRepo,
          trustedRoot: expiredCaRoot,
        })
      ).ok
    ).toBe(false);

    // Corrupted CA certChain in trustedRoot rejected cleanly
    const corruptCaRoot: SigstoreTrustedRoot = {
      certificateAuthorities: [
        {
          uri: 'https://fulcio.example.org',
          certChain: ['!!!bad-b64!!!'],
        },
      ],
      tlogs: trustedRoot.tlogs,
    };
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(validIntotoBundle),
          expectedSha256: sampleSha,
          releaseRepo,
          trustedRoot: corruptCaRoot,
        })
      ).ok
    ).toBe(false);

    // Tampered SET signature -> exact SET error
    const badSetBundle = structuredClone(validIntotoBundle);
    badSetBundle.verificationMaterial.tlogEntries[0]!.inclusionPromise.signedEntryTimestamp = await signSet(
      intotoBodyB64,
      99
    );
    expect(
      await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify(badSetBundle),
        expectedSha256: sampleSha,
        releaseRepo,
        trustedRoot,
      })
    ).toEqual({
      ok: false,
      detail: 'SLSA provenance Rekor Signed Entry Timestamp signature verification failed.',
    });

    // Multi-entry tlogEntries: malformed first entry skipped, valid second entry passes
    const multiEntryBundle = structuredClone(validIntotoBundle);
    multiEntryBundle.verificationMaterial.tlogEntries = [
      'not-an-entry' as unknown as (typeof validIntotoBundle.verificationMaterial.tlogEntries)[0],
      validIntotoBundle.verificationMaterial.tlogEntries[0]!,
    ];
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(multiEntryBundle),
          expectedSha256: sampleSha,
          releaseRepo,
          trustedRoot,
        })
      ).ok
    ).toBe(true);

    // Intermediate violating keyCertSign=false rejected
    const noKeyCertSignInt = await makeCert({
      serial: 4,
      subjectCn: 'p384-int',
      issuerCn: 'p384-root',
      notBefore: new Date('2025-01-01T00:00:00Z'),
      notAfter: new Date('2035-01-01T00:00:00Z'),
      subjectPub: intKey.publicKey,
      issuerPriv: rootKey.privateKey,
      sigHash: 'SHA-384',
      coordBytes: 48,
      extensions: [
        derExt('2.5.29.19', derSeq(derTag(0x01, new Uint8Array([0xff]))), true),
        derExt('2.5.29.15', derTag(0x03, new Uint8Array([0x07, 0x80])), true), // digitalSignature only
        derExt('2.5.29.14', derTag(0x04, intSki)),
      ],
    });
    const badIntBundle = structuredClone(validIntotoBundle);
    badIntBundle.verificationMaterial.x509CertificateChain.certificates[1] = {
      rawBytes: toB64(noKeyCertSignInt),
    };
    expect(
      (
        await verifySigstoreProvenanceJsonl({
          jsonlText: JSON.stringify(badIntBundle),
          expectedSha256: sampleSha,
          releaseRepo,
          trustedRoot,
        })
      ).ok
    ).toBe(false);

    // Checkpoint edge cases: wrong treeSize, wrong rootHash, witness-only checkpoint, missing separator
    const leafHash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', toBuf(concatBytes(new Uint8Array([0x00]), intotoBodyBytes)))
    );
    const rootB64 = toB64(leafHash);
    const note = `rekor.example.org - 1\n1\n${rootB64}\n`;
    const witnessOnlyCp = `${note}\n\u2014 witness.example.org ${toB64(concatBytes(new Uint8Array([1, 2, 3, 4]), new Uint8Array(72)))}\n`;

    for (const badProof of [
      {
        logIndex: 1, // mismatch with entry.logIndex=0
        treeSize: 1,
        rootHash: rootB64,
        hashes: [],
        checkpoint: { envelope: `${note}\n\u2014 rekor.example.org AA==\n` },
      },
      {
        logIndex: 0,
        treeSize: 1,
        rootHash: rootB64,
        hashes: [toB64(new Uint8Array(32))], // wrong hash count
        checkpoint: { envelope: `${note}\n\u2014 rekor.example.org AA==\n` },
      },
      {
        logIndex: 0,
        treeSize: 1,
        rootHash: rootB64,
        hashes: [],
        checkpoint: { envelope: `rekor.example.org - 1\n2\n${rootB64}\n\n\u2014 r AA==\n` },
      },
      {
        logIndex: 0,
        treeSize: 1,
        rootHash: rootB64,
        hashes: [],
        checkpoint: { envelope: witnessOnlyCp },
      },
      {
        logIndex: 0,
        treeSize: 1,
        rootHash: rootB64,
        hashes: [],
        checkpoint: { envelope: 'no-blank-line-separator' },
      },
    ]) {
      const b = structuredClone(validIntotoBundle) as Record<string, unknown>;
      (b['verificationMaterial'] as Record<string, unknown>)['tlogEntries'] = [
        {
          ...validIntotoBundle.verificationMaterial.tlogEntries[0]!,
          inclusionProof: badProof,
        },
      ];
      expect(
        (
          await verifySigstoreProvenanceJsonl({
            jsonlText: JSON.stringify(b),
            expectedSha256: sampleSha,
            releaseRepo,
            trustedRoot,
          })
        ).ok
      ).toBe(false);
    }

    // intoto v0.0.2 malformed inner base64 & dsse v0.0.1 with 2 signatures
    for (const badBody of [
      {
        apiVersion: '0.0.2',
        kind: 'intoto',
        spec: {
          content: {
            envelope: { signatures: [{ sig: toB64(new TextEncoder().encode('!!!')) }] },
            payloadHash: { algorithm: 'sha256', value: payloadSha },
          },
        },
      },
      {
        apiVersion: '0.0.1',
        kind: 'dsse',
        spec: {
          payloadHash: { algorithm: 'sha256', value: payloadSha },
          signatures: [{ signature: toB64(dsseSig) }, { signature: toB64(dsseSig) }],
        },
      },
    ]) {
      const badBodyB64 = toB64(new TextEncoder().encode(JSON.stringify(badBody)));
      const b = structuredClone(validIntotoBundle);
      b.verificationMaterial.tlogEntries = [
        {
          logIndex: 0,
          logId: { keyId: toB64(rekorLogId) },
          integratedTime: integratedSec,
          canonicalizedBody: badBodyB64,
          inclusionPromise: { signedEntryTimestamp: await signSet(badBodyB64, 0) },
        },
      ];
      expect(
        (
          await verifySigstoreProvenanceJsonl({
            jsonlText: JSON.stringify(b),
            expectedSha256: sampleSha,
            releaseRepo,
            trustedRoot,
          })
        ).detail
      ).toBe('SLSA provenance Rekor entry body does not match the DSSE envelope.');
    }

    // Statement & envelope errors
    expect(
      await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify({ verificationMaterial: {} }),
        expectedSha256: sampleSha,
        releaseRepo,
        trustedRoot,
      })
    ).toEqual({
      ok: false,
      detail: 'SLSA provenance bundle is missing a valid dsseEnvelope.',
    });
    expect(
      await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify({ dsseEnvelope: {} }),
        expectedSha256: sampleSha,
        releaseRepo,
        trustedRoot,
      })
    ).toEqual({
      ok: false,
      detail: 'SLSA provenance bundle is missing verificationMaterial.',
    });
    expect(
      await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify({
          dsseEnvelope: {
            payloadType: 'application/vnd.in-toto+json',
            payload: toB64(
              new TextEncoder().encode(
                JSON.stringify({
                  _type: 'https://in-toto.io/Statement/v1',
                  predicateType: 'https://slsa.dev/provenance/v0.2',
                })
              )
            ),
            signatures: [{ sig: 'AA==' }],
          },
          verificationMaterial: {},
        }),
        expectedSha256: sampleSha,
        releaseRepo,
        trustedRoot,
      })
    ).toEqual({
      ok: false,
      detail: 'SLSA provenance statement predicateType must be "https://slsa.dev/provenance/v1".',
    });
    expect(
      await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify({
          dsseEnvelope: {
            payloadType: 'application/vnd.in-toto+json',
            payload: toB64(
              new TextEncoder().encode(
                JSON.stringify({
                  _type: 'https://in-toto.io/Statement/v1',
                  predicateType: 'https://slsa.dev/provenance/v1',
                  subject: [{ digest: { sha256: 'd'.repeat(64) } }],
                })
              )
            ),
            signatures: [{ sig: 'AA==' }],
          },
          verificationMaterial: {},
        }),
        expectedSha256: sampleSha,
        releaseRepo,
        trustedRoot,
      })
    ).toEqual({
      ok: false,
      detail: 'SLSA provenance DSSE attestation subject digest does not match Worker bundle SHA-256.',
    });

    // Missing tlogEntries
    const noTlogBundle = structuredClone(validIntotoBundle);
    noTlogBundle.verificationMaterial.tlogEntries = [];
    expect(
      await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify(noTlogBundle),
        expectedSha256: sampleSha,
        releaseRepo,
        trustedRoot,
      })
    ).toEqual({
      ok: false,
      detail: 'SLSA provenance bundle is missing Rekor tlogEntries.',
    });

    // Non-UTF-8 DSSE payload rejected cleanly
    expect(
      await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify({
          dsseEnvelope: {
            payloadType: 'application/vnd.in-toto+json',
            payload: toB64(new Uint8Array([0xff, 0xfe, 0xfd])),
            signatures: [{ sig: 'AA==' }],
          },
          verificationMaterial: {},
        }),
        expectedSha256: sampleSha,
        releaseRepo,
        trustedRoot,
      })
    ).toEqual({
      ok: false,
      detail: 'SLSA provenance DSSE payload could not be decoded.',
    });

    // Malformed X.509 DER certificates exercising parseX509Certificate, parseAsn1Time, parseSpkiCurve, and extension validators
    const validSpki = new Uint8Array(await crypto.subtle.exportKey('spki', leafKey.publicKey));
    const sigAlg = derSeq(derOid('1.2.840.10045.4.3.2'));
    const dummySig = derTag(0x03, new Uint8Array([0x00, 0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01]));
    const goodValidity = derSeq(
      derTag(0x17, new TextEncoder().encode('990101000000Z')),
      derTag(0x17, new TextEncoder().encode('300101000000Z'))
    );
    const wrapCert = (tbsChildren: Uint8Array[], sigBit = dummySig, alg = sigAlg) =>
      derSeq(derSeq(...tbsChildren), alg, sigBit);

    const malformedCerts: Uint8Array[] = [
      // Not a 3-element sequence
      derSeq(derInt(1)),
      // Non-zero unused bits in sigBitString
      wrapCert(
        [derInt(1), sigAlg, derDn('I'), goodValidity, derDn('S'), validSpki],
        derTag(0x03, new Uint8Array([0x01, 0xaa]))
      ),
      // Non-OID in sigAlg
      wrapCert(
        [derInt(1), sigAlg, derDn('I'), goodValidity, derDn('S'), validSpki],
        dummySig,
        derSeq(derInt(1))
      ),
      // Missing validity children
      wrapCert([derInt(1), sigAlg, derDn('I'), derSeq(derInt(1)), derDn('S'), validSpki]),
      // Invalid UTCTime, invalid GeneralizedTime, invalid time tag
      wrapCert([
        derInt(1),
        sigAlg,
        derDn('I'),
        derSeq(
          derTag(0x17, new TextEncoder().encode('badtime')),
          derTag(0x17, new TextEncoder().encode('260101000000Z'))
        ),
        derDn('S'),
        validSpki,
      ]),
      wrapCert([
        derInt(1),
        sigAlg,
        derDn('I'),
        derSeq(
          derTag(0x18, new TextEncoder().encode('badgen')),
          derTag(0x18, new TextEncoder().encode('20260101000000Z'))
        ),
        derDn('S'),
        validSpki,
      ]),
      wrapCert([derInt(1), sigAlg, derDn('I'), derSeq(derInt(1), derInt(2)), derDn('S'), validSpki]),
      // Non-EC SPKI (RSA OID 1.2.840.113549.1.1.1) & malformed SPKI
      wrapCert([
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        derSeq(derSeq(derOid('1.2.840.113549.1.1.1'), derOid('1.2.840.10045.3.1.7')), dummySig),
      ]),
      wrapCert([derInt(1), sigAlg, derDn('I'), goodValidity, derDn('S'), derSeq(derInt(1))]),
      wrapCert([
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        derSeq(derSeq(derInt(1), derInt(2)), dummySig),
      ]),
      // Malformed extensions: non-sequence ext, invalid BasicConstraints, negative/non-minimal pathLen, bad KeyUsage, bad EKU, Fulcio V1 issuer + bad DER V2 issuer
      wrapCert([
        derTag(0xa0, derInt(2)),
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        validSpki,
        derTag(0xa3, derSeq(derSeq(derInt(1)))),
      ]),
      wrapCert([
        derTag(0xa0, derInt(2)),
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        validSpki,
        derTag(0xa3, derSeq(derExt('2.5.29.19', derInt(1)))),
      ]),
      wrapCert([
        derTag(0xa0, derInt(2)),
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        validSpki,
        derTag(
          0xa3,
          derSeq(
            derExt(
              '2.5.29.19',
              derSeq(derTag(0x01, new Uint8Array([0xff])), derTag(0x02, new Uint8Array([0x80])))
            )
          )
        ),
      ]),
      wrapCert([
        derTag(0xa0, derInt(2)),
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        validSpki,
        derTag(
          0xa3,
          derSeq(
            derExt(
              '2.5.29.19',
              derSeq(derTag(0x01, new Uint8Array([0xff])), derTag(0x02, new Uint8Array([0x00, 0x01])))
            )
          )
        ),
      ]),
      wrapCert([
        derTag(0xa0, derInt(2)),
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        validSpki,
        derTag(0xa3, derSeq(derExt('2.5.29.15', derTag(0x03, new Uint8Array([0x08, 0x80]))))),
      ]),
      wrapCert([
        derTag(0xa0, derInt(2)),
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        validSpki,
        derTag(0xa3, derSeq(derExt('2.5.29.15', derInt(1)))),
      ]),
      wrapCert([
        derTag(0xa0, derInt(2)),
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        validSpki,
        derTag(0xa3, derSeq(derExt('2.5.29.37', derInt(1)))),
      ]),
      wrapCert([
        derTag(0xa0, derInt(2)),
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        validSpki,
        derTag(0xa3, derSeq(derExt('2.5.29.37', derSeq(derInt(1))))),
      ]),
      wrapCert([
        derTag(0xa0, derInt(2)),
        derInt(1),
        sigAlg,
        derDn('I'),
        goodValidity,
        derDn('S'),
        validSpki,
        derTag(
          0xa3,
          derSeq(
            derExt(
              '2.5.29.19',
              derSeq(derTag(0x01, new Uint8Array([0xff])), derTag(0x02, new Uint8Array([0x01])))
            ),
            derExt(
              '1.3.6.1.4.1.57264.1.1',
              new TextEncoder().encode('https://token.actions.githubusercontent.com')
            ),
            derExt('1.3.6.1.4.1.57264.1.8', derInt(1))
          )
        ),
      ]),
    ];

    for (const badCert of malformedCerts) {
      const b = structuredClone(validIntotoBundle);
      b.verificationMaterial.x509CertificateChain.certificates[0] = { rawBytes: toB64(badCert) };
      const res = await verifySigstoreProvenanceJsonl({
        jsonlText: JSON.stringify(b),
        expectedSha256: sampleSha,
        releaseRepo,
        trustedRoot,
      });
      expect(res.ok).toBe(false);
    }
  });
});
