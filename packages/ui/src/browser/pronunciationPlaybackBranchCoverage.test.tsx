import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isSameOriginAudioUrl,
  playSequentialAudioUrls,
  playSingleAudioUrl,
  playSpeechSynthesisFallback,
  playTokenAudioUrls,
  stopActivePronunciation,
  stopPronunciationIfOwner,
} from './pronunciationPlayback.js';

class FakeAudio {
  public readonly listeners = new Map<string, (() => void)[]>();
  public paused = false;
  public throwOnCurrentTime = false;
  public playBehavior: 'resolve' | 'reject' | 'throw' = 'resolve';
  public readonly src: string;

  constructor(src: string) {
    this.src = src;
  }

  set currentTime(_val: number) {
    if (this.throwOnCurrentTime) {
      throw new Error('not seekable');
    }
  }

  pause(): void {
    this.paused = true;
  }

  addEventListener(event: string, cb: () => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
  }

  emit(event: string): void {
    for (const cb of this.listeners.get(event) ?? []) {
      cb();
    }
  }

  play(): Promise<void> {
    if (this.playBehavior === 'throw') {
      throw new Error('sync play error');
    }
    if (this.playBehavior === 'reject') {
      return Promise.reject(new Error('async play error'));
    }
    return Promise.resolve();
  }
}

describe('pronunciationPlayback branch coverage', () => {
  const originalAudio = globalThis.Audio;
  const originalAudioContext = globalThis.AudioContext;
  const originalFetch = globalThis.fetch;
  const originalSpeechSynthesis = window.speechSynthesis;
  const originalUtterance = globalThis.SpeechSynthesisUtterance;

  afterEach(() => {
    stopActivePronunciation();
    globalThis.Audio = originalAudio;
    globalThis.AudioContext = originalAudioContext;
    globalThis.fetch = originalFetch;
    Object.defineProperty(window, 'speechSynthesis', {
      value: originalSpeechSynthesis,
      configurable: true,
      writable: true,
    });
    globalThis.SpeechSynthesisUtterance = originalUtterance;
    Reflect.deleteProperty(window, 'webkitAudioContext');
    vi.useRealTimers();
  });

  it('checks same-origin URLs including invalid URLs and stops by owner', () => {
    expect(isSameOriginAudioUrl('/api/audio/1.mp3')).toBe(true);
    expect(isSameOriginAudioUrl('https://other.example.com/1.mp3')).toBe(false);
    expect(isSameOriginAudioUrl('http://[::1')).toBe(false);

    const onStopped = vi.fn();
    const otherOwner = vi.fn();
    globalThis.Audio = FakeAudio as unknown as typeof Audio;
    expect(playSingleAudioUrl('/a.mp3', onStopped)).toBe(true);
    stopPronunciationIfOwner(otherOwner);
    expect(onStopped).not.toHaveBeenCalled();
    stopPronunciationIfOwner(onStopped);
    expect(onStopped).toHaveBeenCalledTimes(1);
    stopPronunciationIfOwner(null);
  });

  it('covers playSingleAudioUrl error, rejection, and missing Audio branches', async () => {
    const onStopped = vi.fn();
    globalThis.Audio = undefined as unknown as typeof Audio;
    expect(playSingleAudioUrl('/a.mp3', onStopped)).toBe(false);

    const audioRef: { current: FakeAudio | null } = { current: null };
    class RejectAudio extends FakeAudio {
      constructor(src: string) {
        super(src);
        this.playBehavior = 'reject';
        this.throwOnCurrentTime = true;
        audioRef.current = this;
      }
    }
    globalThis.Audio = RejectAudio as unknown as typeof Audio;
    expect(playSingleAudioUrl('/reject.mp3', onStopped)).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(onStopped).toHaveBeenCalledTimes(1);
    audioRef.current?.emit('ended');
    expect(onStopped).toHaveBeenCalledTimes(1);

    const onStoppedSync = vi.fn();
    class ThrowAudio extends FakeAudio {
      constructor(src: string) {
        super(src);
        this.playBehavior = 'throw';
      }
    }
    globalThis.Audio = ThrowAudio as unknown as typeof Audio;
    expect(playSingleAudioUrl('/throw.mp3', onStoppedSync)).toBe(true);
    expect(onStoppedSync).toHaveBeenCalledTimes(1);
  });

  it('covers playSequentialAudioUrls with gap timer, zero gap, mid-gap cancel, and errors', async () => {
    vi.useFakeTimers();
    const onStopped = vi.fn();
    expect(playSequentialAudioUrls([], onStopped)).toBe(false);

    const instances: FakeAudio[] = [];
    class TrackedAudio extends FakeAudio {
      constructor(src: string) {
        super(src);
        this.throwOnCurrentTime = true;
        instances.push(this);
      }
    }
    globalThis.Audio = TrackedAudio as unknown as typeof Audio;

    // 2 clips with gap > 0, completed naturally
    expect(playSequentialAudioUrls(['/1.mp3', '/2.mp3'], onStopped, { gapMs: 50 })).toBe(true);
    expect(instances.length).toBe(1);
    instances[0]?.emit('ended');
    vi.advanceTimersByTime(50);
    expect(instances.length).toBe(2);
    instances[1]?.emit('ended');
    expect(onStopped).toHaveBeenCalledTimes(1);

    // 2 clips with gap = 0
    const onStoppedZero = vi.fn();
    instances.length = 0;
    expect(playSequentialAudioUrls(['/a.mp3', '/b.mp3'], onStoppedZero, { gapMs: 0 })).toBe(true);
    instances[0]?.emit('ended');
    expect(instances.length).toBe(2);
    // Cancel mid-playback
    stopActivePronunciation();
    expect(onStoppedZero).toHaveBeenCalledTimes(1);

    // Cancel during gap timer
    const onStoppedGap = vi.fn();
    instances.length = 0;
    expect(playSequentialAudioUrls(['/a.mp3', '/b.mp3'], onStoppedGap, { gapMs: 100 })).toBe(true);
    instances[0]?.emit('ended');
    stopActivePronunciation();
    expect(onStoppedGap).toHaveBeenCalledTimes(1);

    // Reject & sync throw in sequential playback
    const onStoppedReject = vi.fn();
    class RejectSeqAudio extends FakeAudio {
      constructor(src: string) {
        super(src);
        this.playBehavior = 'reject';
      }
    }
    globalThis.Audio = RejectSeqAudio as unknown as typeof Audio;
    expect(playSequentialAudioUrls(['/r1.mp3', '/r2.mp3'], onStoppedReject)).toBe(true);
    await vi.runAllTicks();
    expect(onStoppedReject).toHaveBeenCalledTimes(1);

    const onStoppedThrow = vi.fn();
    class ThrowSeqAudio extends FakeAudio {
      constructor(src: string) {
        super(src);
        this.playBehavior = 'throw';
      }
    }
    globalThis.Audio = ThrowSeqAudio as unknown as typeof Audio;
    expect(playSequentialAudioUrls(['/t1.mp3', '/t2.mp3'], onStoppedThrow)).toBe(true);
    expect(onStoppedThrow).toHaveBeenCalledTimes(1);
  });

  it('covers playTokenAudioUrls via webkitAudioContext success, fetch failure fallback, and abort', async () => {
    const onStoppedEmpty = vi.fn();
    expect(playTokenAudioUrls([], onStoppedEmpty)).toBe(false);

    globalThis.Audio = FakeAudio as unknown as typeof Audio;
    const onStoppedSingle = vi.fn();
    expect(playTokenAudioUrls(['/one.mp3'], onStoppedSingle)).toBe(true);
    stopActivePronunciation();
    expect(onStoppedSingle).toHaveBeenCalledTimes(1);

    // Web Audio via webkitAudioContext success path
    const sourceRef: {
      current: { onended: (() => void) | null; stop: ReturnType<typeof vi.fn> } | null;
    } = { current: null };
    class FakeAudioContext {
      public state = 'suspended';
      public sampleRate = 24000;
      public destination = {};
      public resume = vi.fn().mockResolvedValue(undefined);
      public close = vi.fn().mockResolvedValue(undefined);
      public decodeAudioData = vi.fn().mockResolvedValue({
        sampleRate: 24000,
        numberOfChannels: 1,
        length: 4,
        getChannelData: () => new Float32Array([0.1, 0.2, 0.3, 0.4]),
      });
      public createBuffer = vi.fn().mockImplementation((_ch: number, len: number) => ({
        getChannelData: () => new Float32Array(len),
      }));
      public createBufferSource = vi.fn().mockImplementation(() => {
        const src: { onended: (() => void) | null; stop: ReturnType<typeof vi.fn> } = {
          onended: null,
          stop: vi.fn().mockImplementation(() => {
            throw new Error('already stopped');
          }),
        };
        sourceRef.current = src;
        return {
          ...src,
          buffer: null,
          connect: vi.fn(),
          start: vi.fn(),
          set onended(fn: (() => void) | null) {
            src.onended = fn;
          },
          get onended() {
            return src.onended;
          },
        };
      });
    }

    globalThis.AudioContext = undefined as unknown as typeof AudioContext;
    Object.defineProperty(window, 'webkitAudioContext', {
      value: FakeAudioContext,
      configurable: true,
    });
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
    }) as unknown as typeof fetch;

    const onStoppedWeb = vi.fn();
    expect(playTokenAudioUrls(['/t1.mp3', '/t2.mp3'], onStoppedWeb)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    sourceRef.current?.onended?.();
    expect(onStoppedWeb).toHaveBeenCalledTimes(1);

    // Fetch !ok -> fallback to sequential audio when Audio is undefined -> invokes onStopped
    globalThis.Audio = undefined as unknown as typeof Audio;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      arrayBuffer: async () => new ArrayBuffer(0),
    }) as unknown as typeof fetch;
    const onStoppedFail = vi.fn();
    expect(playTokenAudioUrls(['/bad1.mp3', '/bad2.mp3'], onStoppedFail)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(onStoppedFail).toHaveBeenCalledTimes(1);
  });

  it('covers playSpeechSynthesisFallback success, speak error, and cancel error', () => {
    Object.defineProperty(window, 'speechSynthesis', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(playSpeechSynthesisFallback('Sidney', 'en-US', vi.fn())).toBe(false);

    class FakeUtterance {
      public lang = '';
      public onend: (() => void) | null = null;
      public onerror: (() => void) | null = null;
      constructor(public readonly text: string) {}
    }
    globalThis.SpeechSynthesisUtterance = FakeUtterance as unknown as typeof SpeechSynthesisUtterance;

    const spokenRef: { current: FakeUtterance | null } = { current: null };
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        speak: (u: FakeUtterance) => {
          spokenRef.current = u;
        },
        cancel: () => {
          throw new Error('headless cancel error');
        },
      },
      configurable: true,
      writable: true,
    });

    const onStopped = vi.fn();
    expect(playSpeechSynthesisFallback('Sidney', ' en-US ', onStopped)).toBe(true);
    expect(spokenRef.current?.lang).toBe('en-US');
    spokenRef.current?.onend?.();
    expect(onStopped).toHaveBeenCalledTimes(1);

    // speak throws -> calls onStopped
    const onStoppedErr = vi.fn();
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        speak: () => {
          throw new Error('speak failed');
        },
        cancel: () => {
          throw new Error('cancel failed');
        },
      },
      configurable: true,
      writable: true,
    });
    expect(playSpeechSynthesisFallback('Sidney', undefined, onStoppedErr)).toBe(true);
    expect(onStoppedErr).toHaveBeenCalledTimes(1);
    stopActivePronunciation();
  });
});
