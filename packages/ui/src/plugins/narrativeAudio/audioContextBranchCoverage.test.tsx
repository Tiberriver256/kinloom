import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ActiveNarrativeAudioTrack,
  NARRATIVE_PLAYBACK_SPEEDS,
  NarrativeAudioProvider,
  resolveNarrativeAudioLabels,
  useNarrativeAudio,
  useNarrativeAudioTime,
} from './audioContext.js';

let host: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
});

function makeTrack(overrides: Partial<ActiveNarrativeAudioTrack> = {}): ActiveNarrativeAudioTrack {
  return {
    narrativeId: 'n1',
    narrativeSlug: 'story-1',
    narrativeTitle: 'The Old Homestead',
    narrativeKind: 'family_story',
    personName: 'Ada Alder',
    personSlug: 'ada-alder',
    personInitials: 'AS',
    src: '/media/homestead.mp3',
    duration: 120,
    editorNotesStart: 90,
    storyVoice: 'Charon',
    notesVoice: 'Kore',
    ...overrides,
  };
}

const Harness: React.FC<{
  readonly trackA: ActiveNarrativeAudioTrack;
  readonly trackB: ActiveNarrativeAudioTrack;
}> = ({ trackA, trackB }) => {
  const ctx = useNarrativeAudio();
  const currentTime = useNarrativeAudioTime();
  if (!ctx) return null;
  return (
    <div>
      <span data-testid="playing">{String(ctx.isPlaying)}</span>
      <span data-testid="rate">{String(ctx.playbackRate)}</span>
      <span data-testid="time">{String(currentTime)}</span>
      <span data-testid="duration">{String(ctx.duration)}</span>
      <span data-testid="error">{ctx.playbackError ?? ''}</span>
      <button type="button" data-action="toggle-play" onClick={() => ctx.togglePlayPause()}>
        TogglePlayPause
      </button>
      <button type="button" data-action="toggle-a" onClick={() => ctx.toggleTrack(trackA)}>
        ToggleA
      </button>
      <button type="button" data-action="seek-a" onClick={() => ctx.seekTrack(trackA, 45, true)}>
        SeekA
      </button>
      <button type="button" data-action="seek-b" onClick={() => ctx.seekTrack(trackB, 30, true)}>
        SeekB
      </button>
      <button type="button" data-action="skip-15" onClick={() => ctx.skip(15)}>
        Skip15
      </button>
      <button type="button" data-action="speed" onClick={() => ctx.cycleSpeed()}>
        Speed
      </button>
      <button type="button" data-action="dismiss" onClick={() => ctx.dismiss()}>
        Dismiss
      </button>
    </div>
  );
};

describe('narrativeAudio audioContext behavioral branch coverage', () => {
  it('resolves labels for custom labels, narrative kinds, and canonical [1, 1.25, 1.5] speeds', () => {
    expect(NARRATIVE_PLAYBACK_SPEEDS).toEqual([1, 1.25, 1.5]);
    expect(
      resolveNarrativeAudioLabels({ narrativeKind: 'biography', customLabel: '  Oral History  ' })
    ).toEqual({
      marginLabel: 'Listen to Oral History',
      dockLabel: 'Oral History Narration',
      returnLabel: '↩ Oral History',
    });
    expect(resolveNarrativeAudioLabels({ narrativeKind: 'biography' }).marginLabel).toBe(
      'Listen to Biography'
    );
    expect(resolveNarrativeAudioLabels({ narrativeKind: 'family_story' }).marginLabel).toBe(
      'Listen to Story'
    );
    expect(resolveNarrativeAudioLabels({ narrativeKind: 'research_note' }).marginLabel).toBe(
      'Listen to Research Note'
    );
    expect(resolveNarrativeAudioLabels({ narrativeKind: 'memoir' }).marginLabel).toBe('Listen to Memoir');
  });

  it('handles playback toggles, seeking across tracks, speed cycling (1x -> 1.25x -> 1.5x -> 1x), audio element events, and playback errors', async () => {
    const trackA = makeTrack();
    const trackB = makeTrack({
      narrativeId: 'n2',
      narrativeTitle: 'Memoir',
      src: '/media/memoir.mp3',
      duration: null,
    });

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        <NarrativeAudioProvider>
          <Harness trackA={trackA} trackB={trackB} />
        </NarrativeAudioProvider>
      );
    });

    const audio = host.querySelector('audio') as HTMLAudioElement;
    const playSpy = vi
      .spyOn(audio, 'play')
      .mockRejectedValueOnce(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }))
      .mockRejectedValueOnce(new Error('Network failure'))
      .mockResolvedValue(undefined);
    vi.spyOn(audio, 'pause').mockImplementation(() => {});

    const clickAction = (action: string): void => {
      const btn = host?.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
      act(() => {
        btn?.click();
      });
    };
    const readTestId = (id: string): string =>
      host?.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';

    // No active track yet -> togglePlayPause is a no-op
    clickAction('toggle-play');
    expect(readTestId('playing')).toBe('false');

    // Start trackA (hits NotAllowedError -> ignored)
    clickAction('toggle-a');
    expect(readTestId('playing')).toBe('true');

    // Toggle same track pauses it
    clickAction('toggle-a');
    expect(readTestId('playing')).toBe('false');

    // Toggle play/pause resumes (hits Network failure -> sets playbackError)
    clickAction('toggle-play');
    await act(async () => {
      await Promise.resolve();
    });
    expect(readTestId('error')).toMatch(/Audio narration could not be loaded/);

    // Seek on active track and skip forward
    clickAction('seek-a');
    expect(readTestId('time')).toBe('45');
    clickAction('skip-15');
    expect(readTestId('time')).toBe('60');

    // Seek to a different track (trackB with null duration)
    clickAction('seek-b');
    expect(readTestId('time')).toBe('30');

    // Cycle playback speed 1 -> 1.25 -> 1.5 -> 1
    expect(readTestId('rate')).toBe('1');
    clickAction('speed');
    expect(readTestId('rate')).toBe('1.25');
    clickAction('speed');
    expect(readTestId('rate')).toBe('1.5');
    clickAction('speed');
    expect(readTestId('rate')).toBe('1');

    // Audio element events
    Object.defineProperty(audio, 'duration', { value: 240, configurable: true });
    act(() => {
      audio.dispatchEvent(new Event('loadedmetadata'));
      audio.dispatchEvent(new Event('canplay'));
      audio.dispatchEvent(new Event('timeupdate'));
      audio.dispatchEvent(new Event('ended'));
    });
    expect(readTestId('duration')).toBe('240');
    expect(readTestId('playing')).toBe('false');

    act(() => {
      audio.dispatchEvent(new Event('error'));
    });
    expect(readTestId('error')).toMatch(/Audio narration could not be loaded/);

    clickAction('dismiss');
    expect(readTestId('error')).toBe('');
    expect(playSpy).toHaveBeenCalled();
  });
});
