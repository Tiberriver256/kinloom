/** @vitest-environment jsdom */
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

class MockAudioElement {
  static instances: MockAudioElement[] = [];
  static throwOnPlay = false;
  static rejectOnPlay = false;
  static throwOnCurrentTime = false;
  readonly listeners = new Map<string, Array<() => void>>();
  paused = false;
  private _currentTime = 0;

  constructor(public readonly src: string) {
    MockAudioElement.instances.push(this);
  }

  get currentTime(): number {
    return this._currentTime;
  }

  set currentTime(val: number) {
    if (MockAudioElement.throwOnCurrentTime) {
      throw new Error('not seekable');
    }
    this._currentTime = val;
  }

  addEventListener(event: string, fn: () => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(fn);
    this.listeners.set(event, list);
  }

  emit(event: string): void {
    const list = this.listeners.get(event) ?? [];
    this.listeners.delete(event);
    for (const fn of list) fn();
  }

  pause(): void {
    this.paused = true;
  }

  play(): Promise<void> {
    if (MockAudioElement.throwOnPlay) {
      throw new Error('sync play error');
    }
    if (MockAudioElement.rejectOnPlay) {
      return Promise.reject(new Error('async play error'));
    }
    return Promise.resolve();
  }
}

describe('pronunciationPlayback behavioral coverage', () => {
  const origAudio = globalThis.Audio;
  const origAudioContext = globalThis.AudioContext;
  const origFetch = globalThis.fetch;
  const origSpeechUtterance = globalThis.SpeechSynthesisUtterance;
  const origSpeechSynthesis = window.speechSynthesis;

  afterEach(() => {
    stopActivePronunciation();
    MockAudioElement.instances = [];
    MockAudioElement.throwOnPlay = false;
    MockAudioElement.rejectOnPlay = false;
    MockAudioElement.throwOnCurrentTime = false;
    globalThis.Audio = origAudio;
    globalThis.AudioContext = origAudioContext;
    globalThis.fetch = origFetch;
    globalThis.SpeechSynthesisUtterance = origSpeechUtterance;
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      writable: true,
      value: origSpeechSynthesis,
    });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('checks same-origin audio URLs and handles single and sequential Audio playback + errors', async () => {
    expect(isSameOriginAudioUrl('/audio/a.mp3')).toBe(true);
    expect(isSameOriginAudioUrl('https://other-origin.example/a.mp3')).toBe(false);
    expect(isSameOriginAudioUrl('http://[::1')).toBe(false);

    // Without Audio global
    globalThis.Audio = undefined as unknown as typeof Audio;
    expect(playSingleAudioUrl('/a.mp3', vi.fn())).toBe(false);
    expect(playSequentialAudioUrls(['/a.mp3'], vi.fn())).toBe(false);
    expect(playSequentialAudioUrls([], vi.fn())).toBe(false);
    expect(playTokenAudioUrls([], vi.fn())).toBe(false);

    // With MockAudioElement
    globalThis.Audio = MockAudioElement as unknown as typeof Audio;

    // Single URL happy path + owner stop
    const onStop1 = vi.fn();
    expect(playTokenAudioUrls(['/a.mp3'], onStop1)).toBe(true);
    stopPronunciationIfOwner(vi.fn()); // non-owner ignored
    expect(onStop1).not.toHaveBeenCalled();
    stopPronunciationIfOwner(onStop1);
    expect(onStop1).toHaveBeenCalledTimes(1);

    // Single URL sync throw + currentTime throw
    MockAudioElement.throwOnPlay = true;
    MockAudioElement.throwOnCurrentTime = true;
    const onStop2 = vi.fn();
    expect(playSingleAudioUrl('/b.mp3', onStop2)).toBe(true);
    expect(onStop2).toHaveBeenCalledTimes(1);

    // Single URL async rejection
    MockAudioElement.throwOnPlay = false;
    MockAudioElement.rejectOnPlay = true;
    const onStop3 = vi.fn();
    expect(playSingleAudioUrl('/c.mp3', onStop3)).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(onStop3).toHaveBeenCalledTimes(1);

    // Sequential playback with gapMs > 0 and gapMs === 0
    vi.useFakeTimers();
    MockAudioElement.rejectOnPlay = false;
    MockAudioElement.throwOnCurrentTime = false;
    MockAudioElement.instances = [];
    const onSeqStop = vi.fn();
    expect(playSequentialAudioUrls(['/1.mp3', '/2.mp3'], onSeqStop, { gapMs: 50 })).toBe(true);
    expect(MockAudioElement.instances).toHaveLength(1);
    MockAudioElement.instances[0]!.emit('ended');
    vi.advanceTimersByTime(50);
    expect(MockAudioElement.instances).toHaveLength(2);
    MockAudioElement.instances[1]!.emit('ended');
    expect(onSeqStop).toHaveBeenCalledTimes(1);

    // Sequential with gapMs = 0 and stop mid-gap
    MockAudioElement.instances = [];
    const onSeqStop2 = vi.fn();
    expect(playSequentialAudioUrls(['/1.mp3', '/2.mp3'], onSeqStop2, { gapMs: 0 })).toBe(true);
    MockAudioElement.instances[0]!.emit('ended');
    expect(MockAudioElement.instances).toHaveLength(2);
    stopActivePronunciation();
    expect(onSeqStop2).toHaveBeenCalledTimes(1);

    // Sequential with sync play throw and async reject
    MockAudioElement.throwOnPlay = true;
    const onSeqErr = vi.fn();
    expect(playSequentialAudioUrls(['/1.mp3'], onSeqErr)).toBe(true);
    expect(onSeqErr).toHaveBeenCalledTimes(1);

    MockAudioElement.throwOnPlay = false;
    MockAudioElement.rejectOnPlay = true;
    const onSeqRej = vi.fn();
    expect(playSequentialAudioUrls(['/1.mp3'], onSeqRej)).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(onSeqRej).toHaveBeenCalledTimes(1);
  });

  it('stitches multi-token same-origin audio via Web Audio API and falls back cleanly on fetch/decode failure', async () => {
    globalThis.Audio = MockAudioElement as unknown as typeof Audio;
    let lastSource: {
      onended: (() => void) | null;
      stop: ReturnType<typeof vi.fn>;
      start: ReturnType<typeof vi.fn>;
    } | null = null;
    const closeSpy = vi.fn(async () => {});
    const resumeSpy = vi.fn(async () => {});

    class FakeAudioContext {
      state = 'suspended';
      sampleRate = 24000;
      destination = {};
      resume = resumeSpy;
      close = closeSpy;
      async decodeAudioData(): Promise<AudioBuffer> {
        return {
          numberOfChannels: 1,
          length: 4,
          sampleRate: 24000,
          getChannelData: () => new Float32Array([0.1, 0.2, 0.3, 0.4]),
        } as unknown as AudioBuffer;
      }
      createBuffer(channels: number, length: number): AudioBuffer {
        const arrays = Array.from({ length: channels }, () => new Float32Array(length));
        return {
          numberOfChannels: channels,
          length,
          getChannelData: (ch: number) => arrays[ch]!,
        } as unknown as AudioBuffer;
      }
      createBufferSource(): AudioBufferSourceNode {
        const src = {
          buffer: null,
          onended: null as (() => void) | null,
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
        lastSource = src;
        return src as unknown as AudioBufferSourceNode;
      }
    }

    globalThis.AudioContext = FakeAudioContext as unknown as typeof AudioContext;
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
    })) as unknown as typeof fetch;

    const onWebAudioDone = vi.fn();
    expect(playTokenAudioUrls(['/tok1.mp3', '/tok2.mp3'], onWebAudioDone, { gapMs: 10 })).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(resumeSpy).toHaveBeenCalled();
    const src = lastSource as unknown as {
      start: ReturnType<typeof vi.fn>;
      onended?: (() => void) | null;
    } | null;
    expect(src?.start).toHaveBeenCalledWith(0);
    src?.onended?.();
    expect(onWebAudioDone).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalled();

    // Non-OK fetch falls back to sequential Audio
    MockAudioElement.instances = [];
    globalThis.fetch = vi.fn(async () => ({ ok: false })) as unknown as typeof fetch;
    const onFallbackDone = vi.fn();
    expect(playTokenAudioUrls(['/tok1.mp3', '/tok2.mp3'], onFallbackDone)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(MockAudioElement.instances.length).toBeGreaterThan(0);
    stopActivePronunciation();
    expect(onFallbackDone).toHaveBeenCalledTimes(1);

    // Non-OK fetch when Audio is also unavailable calls onStopped directly
    globalThis.Audio = undefined as unknown as typeof Audio;
    const onNoFallback = vi.fn();
    expect(playTokenAudioUrls(['/tok1.mp3', '/tok2.mp3'], onNoFallback)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(onNoFallback).toHaveBeenCalledTimes(1);
  });

  it('supports SpeechSynthesis fallback including language, end/error events, and throw handling', () => {
    expect(playSpeechSynthesisFallback('Alder', 'en-US', vi.fn())).toBe(false);

    const spoken: Array<{
      text: string;
      lang: string;
      onend: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];
    class MockUtterance {
      lang = '';
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public readonly text: string) {}
    }
    globalThis.SpeechSynthesisUtterance = MockUtterance as unknown as typeof SpeechSynthesisUtterance;
    const cancelSpy = vi.fn();
    let throwOnSpeak = false;
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      writable: true,
      value: {
        speak: (u: MockUtterance) => {
          if (throwOnSpeak) throw new Error('speak failed');
          spoken.push(u);
        },
        cancel: cancelSpy,
      },
    });

    const onDone = vi.fn();
    expect(playSpeechSynthesisFallback('Alder', 'en-US', onDone)).toBe(true);
    expect(spoken[0]?.lang).toBe('en-US');
    spoken[0]?.onend?.();
    expect(onDone).toHaveBeenCalledTimes(1);

    throwOnSpeak = true;
    const onErr = vi.fn();
    expect(playSpeechSynthesisFallback('Alder', undefined, onErr)).toBe(true);
    expect(onErr).toHaveBeenCalledTimes(1);
  });
});
