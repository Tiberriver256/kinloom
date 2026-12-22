import { afterEach, describe, expect, it, vi } from 'vitest';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

afterEach(() => {
  vi.resetModules();
  vi.doUnmock('@resvg/resvg-wasm');
});

describe('resvgOgRasterizer cross-request isolation', () => {
  it('initializes WASM per request without sharing cross-request Promises and handles Already initialized idempotently', async () => {
    let initCalls = 0;
    let wasmReady = false;
    const initWasm = vi.fn(async () => {
      initCalls += 1;
      if (wasmReady) {
        throw new Error('Already initialized. The `initWasm()` function can be used only once.');
      }
      wasmReady = true;
    });
    class MockResvg {
      render() {
        return {
          asPng: () => PNG_BYTES,
          free: () => undefined,
        };
      }
      free() {
        return undefined;
      }
    }

    vi.resetModules();
    vi.doMock('@resvg/resvg-wasm', () => ({
      initWasm,
      Resvg: MockResvg,
    }));

    const { createResvgOgImageRasterizer } = await import('./resvgOgRasterizer.js');

    let loaderCalls = 0;
    let rejectReq1!: (err: Error) => void;
    const req1Blocked = new Promise<Uint8Array>((_resolve, reject) => {
      rejectReq1 = reject;
    });
    const rasterizer = createResvgOgImageRasterizer({
      wasmModule: async () => {
        loaderCalls += 1;
        if (loaderCalls === 1) {
          return req1Blocked;
        }
        return new Uint8Array([0, 0x61, 0x73, 0x6d]);
      },
      fontBuffers: [new Uint8Array([1, 2, 3])],
    });

    // Request 1 stalls in wasmModule loader; Request 2 executes independently without awaiting Request 1.
    const req1 = rasterizer.rasterizeSvgToPng('<svg></svg>');
    const req2Bytes = await rasterizer.rasterizeSvgToPng('<svg></svg>');
    expect(req2Bytes).toEqual(PNG_BYTES);
    expect(loaderCalls).toBe(2);
    expect(initCalls).toBe(1);

    // Rejecting Request 1 only rejects Request 1 and does not poison wasmInitialized.
    rejectReq1(new Error('Simulated cross-request cancellation'));
    await expect(req1).rejects.toThrow(/Simulated cross-request cancellation/);

    // Subsequent warm request hits synchronous wasmInitialized flag with zero loader or initWasm calls.
    const req3Bytes = await rasterizer.rasterizeSvgToPng('<svg></svg>');
    expect(req3Bytes).toEqual(PNG_BYTES);
    expect(loaderCalls).toBe(2);
    expect(initCalls).toBe(1);
  });

  it('treats concurrent Already initialized errors as success and propagates real initWasm failures', async () => {
    let mode: 'already_initialized' | 'real_error' = 'real_error';
    const initWasm = vi.fn(async () => {
      if (mode === 'already_initialized') {
        throw new Error('Already initialized. The `initWasm()` function can be used only once.');
      }
      throw new Error('WASM compile failed');
    });
    class MockResvg {
      render() {
        return {
          asPng: () => PNG_BYTES,
          free: () => undefined,
        };
      }
      free() {
        return undefined;
      }
    }

    vi.resetModules();
    vi.doMock('@resvg/resvg-wasm', () => ({
      initWasm,
      Resvg: MockResvg,
    }));

    const { createResvgOgImageRasterizer } = await import('./resvgOgRasterizer.js');
    const rasterizer = createResvgOgImageRasterizer({
      wasmModule: new Uint8Array([0, 0x61, 0x73, 0x6d]),
      fontBuffers: [new Uint8Array([1, 2, 3])],
    });

    // Non-Already-initialized failure propagates and does not mark wasmInitialized = true.
    await expect(rasterizer.rasterizeSvgToPng('<svg></svg>')).rejects.toThrow(/WASM compile failed/);

    // Already initialized error from a concurrent request succeeds idempotently and caches wasmInitialized = true.
    mode = 'already_initialized';
    const bytes = await rasterizer.rasterizeSvgToPng('<svg></svg>');
    expect(bytes).toEqual(PNG_BYTES);
    expect(initWasm).toHaveBeenCalledTimes(2);

    // Warm call skips initWasm synchronously.
    await rasterizer.rasterizeSvgToPng('<svg></svg>');
    expect(initWasm).toHaveBeenCalledTimes(2);
  });

  it('re-checks wasmInitialized after an async wasmModule loader resolves', async () => {
    const initWasm = vi.fn(async () => undefined);
    class MockResvg {
      render() {
        return {
          asPng: () => PNG_BYTES,
          free: () => undefined,
        };
      }
      free() {
        return undefined;
      }
    }

    vi.resetModules();
    vi.doMock('@resvg/resvg-wasm', () => ({
      initWasm,
      Resvg: MockResvg,
    }));

    const { createResvgOgImageRasterizer } = await import('./resvgOgRasterizer.js');

    let resolveReq1!: (bytes: Uint8Array) => void;
    const req1Loader = new Promise<Uint8Array>((resolve) => {
      resolveReq1 = resolve;
    });
    let calls = 0;
    const rasterizer = createResvgOgImageRasterizer({
      wasmModule: () => {
        calls += 1;
        if (calls === 1) {
          return req1Loader;
        }
        return Promise.resolve(new Uint8Array([0, 0x61, 0x73, 0x6d]));
      },
      fontBuffers: [new Uint8Array([1, 2, 3])],
    });

    const p1 = rasterizer.rasterizeSvgToPng('<svg></svg>');
    const r2 = await rasterizer.rasterizeSvgToPng('<svg></svg>');
    expect(r2).toEqual(PNG_BYTES);
    expect(initWasm).toHaveBeenCalledTimes(1);

    resolveReq1(new Uint8Array([0, 0x61, 0x73, 0x6d]));
    const r1 = await p1;
    expect(r1).toEqual(PNG_BYTES);
    // Request 1 observed wasmInitialized === true after its loader resolved and skipped redundant initWasm.
    expect(initWasm).toHaveBeenCalledTimes(1);
  });
});
