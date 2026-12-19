import { describe, expect, it, vi } from 'vitest';
import {
  type FamilySearchDownloadBytesResult,
  type RunFamilySearchDownloadWorkflowOptions,
  runFamilySearchDownloadWorkflow,
} from './downloadWorkflow.js';
import { FamilySearchError } from './types.js';

const SAMPLE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function makeBaseOptions(
  overrides: Partial<RunFamilySearchDownloadWorkflowOptions<string>> = {}
): RunFamilySearchDownloadWorkflowOptions<string> {
  return {
    memoryIdOrUrl: 'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
    env: 'production',
    imageMetaOrigin: 'https://www.familysearch.org',
    dasOrigin: 'https://www.familysearch.org',
    memoryMetaOrigin: 'https://www.familysearch.org',
    imageMetaAccept: 'application/x-gedcomx-v1+json',
    dasAccept: 'application/json',
    memoryMetaAccept: 'application/x-gedcomx-v1+json',
    withContext: async (fn) => fn('test-context'),
    fetchImageMetaJson: async () => ({}),
    fetchMemoryMetaJson: async () => ({}),
    downloadVerifiedImage: async (_ctx, req) => ({
      sourceUrl: req.distUrl,
      bytes: SAMPLE_JPEG,
      contentType: 'image/jpeg',
      ark: req.ark,
      dgsNumber: req.frameIdentity.dgs_number,
      imageNumber: req.frameIdentity.image_number,
    }),
    downloadArtifactUrl: async (_ctx, req) => ({
      sourceUrl: req.url,
      bytes: SAMPLE_JPEG,
      contentType: 'image/jpeg',
      ark: req.ark,
      dgsNumber: null,
      imageNumber: null,
    }),
    ...overrides,
  };
}

describe('runFamilySearchDownloadWorkflow', () => {
  it('rejects disallowed, credentialed, path-bearing, or control-character origins before entering withContext', async () => {
    let withContextCalls = 0;
    const withContext = async <T>(fn: (ctx: string) => Promise<T>): Promise<T> => {
      withContextCalls += 1;
      return fn('ctx');
    };

    for (const badOrigin of [
      'https://archive.example.com',
      'https://user:pass@www.familysearch.org',
      'https://www.familysearch.org/extra',
      'https://www.familysearch.org?q=1',
      'https://www.familysearch.org\n',
    ]) {
      await expect(
        runFamilySearchDownloadWorkflow(
          makeBaseOptions({
            imageMetaOrigin: badOrigin,
            withContext,
          })
        )
      ).rejects.toThrow(FamilySearchError);
    }
    expect(withContextCalls).toBe(0);
  });

  it('rejects non-zero --offset for non-record_image_ark targets before entering withContext', async () => {
    let withContextCalls = 0;
    const withContext = async <T>(fn: (ctx: string) => Promise<T>): Promise<T> => {
      withContextCalls += 1;
      return fn('ctx');
    };

    await expect(
      runFamilySearchDownloadWorkflow(
        makeBaseOptions({
          memoryIdOrUrl: '12345678',
          downloadOptions: { offset: 1 },
          withContext,
        })
      )
    ).rejects.toMatchObject({
      errorCode: 'INVALID_ARGUMENT',
      exitCode: 2,
    });
    expect(withContextCalls).toBe(0);
  });

  it('short-circuits cross-origin artifact_url targets before invoking withContext', async () => {
    let withContextCalls = 0;
    const withContext = async <T>(fn: (ctx: string) => Promise<T>): Promise<T> => {
      withContextCalls += 1;
      return fn('ctx');
    };
    const directResult: FamilySearchDownloadBytesResult = {
      sourceUrl: 'https://familysearchcdn.org/example.jpg',
      bytes: SAMPLE_JPEG,
      contentType: 'image/jpeg',
      ark: null,
      dgsNumber: null,
      imageNumber: null,
    };

    const result = await runFamilySearchDownloadWorkflow(
      makeBaseOptions({
        memoryIdOrUrl: 'https://familysearchcdn.org/example.jpg',
        tryDownloadDirectArtifactUrl: async () => directResult,
        withContext,
      })
    );
    expect(result).toBe(directResult);
    expect(withContextCalls).toBe(0);
  });

  it('falls through to withContext when tryDownloadDirectArtifactUrl returns null', async () => {
    let withContextCalls = 0;
    const withContext = async <T>(fn: (ctx: string) => Promise<T>): Promise<T> => {
      withContextCalls += 1;
      return fn('ctx');
    };

    const result = await runFamilySearchDownloadWorkflow(
      makeBaseOptions({
        memoryIdOrUrl: 'https://www.familysearch.org/service/memories/media/12345.jpg',
        tryDownloadDirectArtifactUrl: async () => null,
        withContext,
      })
    );
    expect(withContextCalls).toBe(1);
    expect(result.sourceUrl).toBe('https://www.familysearch.org/service/memories/media/12345.jpg');
  });

  it('downloads record_image_ark with offset 0 and resolves parent DGS/image identity', async () => {
    const fetchImageMetaJson = vi.fn(async (_ctx: string, req: { url: string }) => {
      if (req.url.endsWith('/ark:/61903/3:1:3Q9M-EXAMPLE-0001')) {
        return {
          links: {
            'image-dist': { href: 'https://www.familysearch.org/das/v2/TH-1-2-3/dist.jpg' },
          },
        };
      }
      if (req.url.includes('/das/v2/TH-1-2-3/parents')) {
        return {
          parents: [{ nameSpace: 'dgs', childName: '001234567_00005', parentApid: 'TH-0-0-1' }],
        };
      }
      throw new Error(`Unexpected URL: ${req.url}`);
    });

    const result = await runFamilySearchDownloadWorkflow(
      makeBaseOptions({
        memoryIdOrUrl: 'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        fetchImageMetaJson,
      })
    );
    expect(result.ark).toBe('ark:/61903/3:1:3Q9M-EXAMPLE-0001');
    expect(result.dgsNumber).toBe('001234567');
    expect(result.imageNumber).toBe(5);
  });

  it('rethrows ANTI_BOT_CHALLENGE or SESSION_EXPIRED from parent identity lookup', async () => {
    const fetchImageMetaJson = vi.fn(async (_ctx: string, req: { url: string }) => {
      if (req.url.endsWith('/ark:/61903/3:1:3Q9M-EXAMPLE-0001')) {
        return {
          links: {
            'image-dist': { href: 'https://www.familysearch.org/das/v2/TH-1-2-3/dist.jpg' },
          },
        };
      }
      throw new FamilySearchError('SESSION_EXPIRED', 'Expired', { status: 401 });
    });

    await expect(
      runFamilySearchDownloadWorkflow(
        makeBaseOptions({
          memoryIdOrUrl: 'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
          fetchImageMetaJson,
        })
      )
    ).rejects.toMatchObject({ errorCode: 'SESSION_EXPIRED' });
  });

  it('downloads das_frame_locator and das_apid targets with fallback identity', async () => {
    const fetchImageMetaJson = vi.fn(async (_ctx: string, req: { url: string }) => {
      if (req.url.includes('/parents')) {
        return {
          parents: [{ nameSpace: 'dgs', childName: '004567890_00012', parentApid: 'TH-0-0-2' }],
        };
      }
      return {
        apid: 'TH-1942-27858-12345-67',
        links: {
          'image-dist': { href: 'https://www.familysearch.org/das/v2/TH-1942-27858-12345-67/dist.jpg' },
        },
      };
    });

    const locatorResult = await runFamilySearchDownloadWorkflow(
      makeBaseOptions({
        memoryIdOrUrl: 'dgs:001234567.00003',
        fetchImageMetaJson,
      })
    );
    expect(locatorResult.dgsNumber).toBe('001234567');
    expect(locatorResult.imageNumber).toBe(3);

    const apidResult = await runFamilySearchDownloadWorkflow(
      makeBaseOptions({
        memoryIdOrUrl: 'TH-1942-27858-12345-67',
        fetchImageMetaJson,
      })
    );
    expect(apidResult.dgsNumber).toBe('004567890');
    expect(apidResult.imageNumber).toBe(12);
  });

  it('resolves adjacent record_image_ark via prev/next links when available', async () => {
    const fetchImageMetaJson = vi.fn(async (_ctx: string, req: { url: string }) => {
      if (req.url.endsWith('/ark:/61903/3:1:3Q9M-EXAMPLE-0001')) {
        return {
          links: {
            'image-dist': { href: 'https://www.familysearch.org/das/v2/TH-1-1-1/dist.jpg' },
            next: { href: 'https://www.familysearch.org/ark:/61903/3:1:3Q9M-EXAMPLE-0002' },
          },
        };
      }
      if (req.url.endsWith('/ark:/61903/3:1:3Q9M-EXAMPLE-0002')) {
        return {
          links: {
            'image-dist': { href: 'https://www.familysearch.org/das/v2/TH-1-1-2/dist.jpg' },
          },
        };
      }
      return {};
    });

    const result = await runFamilySearchDownloadWorkflow(
      makeBaseOptions({
        memoryIdOrUrl: 'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        downloadOptions: { offset: 1 },
        fetchImageMetaJson,
      })
    );
    expect(result.ark).toBe('ark:/61903/3:1:3Q9M-EXAMPLE-0002');
    expect(result.sourceUrl).toBe('https://www.familysearch.org/das/v2/TH-1-1-2/dist.jpg');
  });

  it('resolves adjacent record_image_ark via DAS parents and children fallback, and errors before frame 1', async () => {
    const fetchImageMetaJson = vi.fn(async (_ctx: string, req: { url: string }) => {
      if (req.url.endsWith('/ark:/61903/3:1:3Q9M-EXAMPLE-0001')) {
        return {
          links: {
            'image-dist': { href: 'https://www.familysearch.org/das/v2/TH-1-1-1/dist.jpg' },
          },
        };
      }
      if (req.url.includes('/das/v2/TH-1-1-1/parents')) {
        return {
          parents: [{ nameSpace: 'dgs', childName: '001234567_00002', parentApid: 'TH-0-0-1' }],
        };
      }
      if (req.url.includes('/children?pos=2&count=1')) {
        return {
          children: [
            {
              apid: 'TH-1-1-3',
              name: '001234567_00003',
              ark: 'ark:/61903/3:1:3Q9M-EXAMPLE-0003',
            },
          ],
        };
      }
      if (req.url.endsWith('/das/v2/TH-1-1-3')) {
        return {
          apid: 'TH-1-1-3',
          links: {
            'image-dist': { href: 'https://www.familysearch.org/das/v2/TH-1-1-3/dist.jpg' },
          },
        };
      }
      return {};
    });

    const nextResult = await runFamilySearchDownloadWorkflow(
      makeBaseOptions({
        memoryIdOrUrl: 'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        downloadOptions: { offset: 1 },
        fetchImageMetaJson,
      })
    );
    expect(nextResult.dgsNumber).toBe('001234567');
    expect(nextResult.imageNumber).toBe(3);

    await expect(
      runFamilySearchDownloadWorkflow(
        makeBaseOptions({
          memoryIdOrUrl: 'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
          downloadOptions: { offset: -5 },
          fetchImageMetaJson,
        })
      )
    ).rejects.toMatchObject({
      errorCode: 'NOT_FOUND',
      message: expect.stringContaining('before frame 1'),
    });
  });

  it('unifies memory_id and memory_ark artifact lookup and throws NOT_FOUND when no artifact URL exists', async () => {
    const fetchMemoryMetaJson = vi.fn(async (_ctx: string, req: { url: string }) => {
      if (req.url.includes('/platform/memories/memories/999001')) {
        return {
          sourceDescriptions: [{ about: 'https://familysearchcdn.org/memories/999001.jpg' }],
        };
      }
      if (req.url.endsWith('/ark:/61903/3:2:7777-EXAMPLE-0001')) {
        return {
          sourceDescriptions: [{ about: 'https://familysearchcdn.org/memories/ark-memory.jpg' }],
        };
      }
      return { sourceDescriptions: [] };
    });

    const byId = await runFamilySearchDownloadWorkflow(
      makeBaseOptions({
        memoryIdOrUrl: '999001',
        fetchMemoryMetaJson,
      })
    );
    expect(byId.sourceUrl).toBe('https://familysearchcdn.org/memories/999001.jpg');
    expect(byId.ark).toBeNull();

    const byArk = await runFamilySearchDownloadWorkflow(
      makeBaseOptions({
        memoryIdOrUrl: 'ark:/61903/3:2:7777-EXAMPLE-0001',
        fetchMemoryMetaJson,
      })
    );
    expect(byArk.sourceUrl).toBe('https://familysearchcdn.org/memories/ark-memory.jpg');
    expect(byArk.ark).toBe('ark:/61903/3:2:7777-EXAMPLE-0001');

    await expect(
      runFamilySearchDownloadWorkflow(
        makeBaseOptions({
          memoryIdOrUrl: '999999',
          fetchMemoryMetaJson,
        })
      )
    ).rejects.toMatchObject({
      errorCode: 'NOT_FOUND',
      message: "No downloadable artifact URL found for memory '999999'.",
    });
  });
});
