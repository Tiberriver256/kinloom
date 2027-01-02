import { createContext, use, useContext } from 'react';
import { createPluginBridgeKey, usePluginBridgeValue } from './pluginBridge.js';

export type NarrativeAudioKind = 'biography' | 'family_story' | 'research_note' | 'memoir';

export interface NarrativeAudioLabels {
  readonly marginLabel: string;
  readonly dockLabel: string;
  readonly returnLabel: string;
}

export interface NarrativeAudioTrackMeta {
  readonly file: string;
  readonly duration_seconds?: number | undefined;
  readonly editor_notes_start_seconds?: number | undefined;
  readonly story_voice?: string | undefined;
  readonly notes_voice?: string | undefined;
  readonly label?: string | undefined;
}

export interface ActiveNarrativeAudioTrack {
  readonly narrativeId: string;
  readonly narrativeSlug?: string | null;
  readonly narrativeTitle: string;
  readonly narrativeKind: NarrativeAudioKind;
  readonly customLabel?: string | null;
  readonly personName: string | null;
  readonly personSlug: string | null;
  readonly personInitials: string;
  readonly src: string;
  readonly duration: number | null;
  readonly editorNotesStart: number | null;
  readonly storyVoice: string;
  readonly notesVoice: string;
  readonly artworkUrl?: string | null | undefined;
  readonly isLivingSubject?: boolean | undefined;
}

export interface NarrativeAudioContextValue {
  readonly activeTrack: ActiveNarrativeAudioTrack | null;
  readonly isPlaying: boolean;
  readonly playbackError: string | null;
  readonly duration: number;
  readonly playbackRate: number;
  readonly getCurrentTime: () => number;
  readonly toggleTrack: (track: ActiveNarrativeAudioTrack) => void;
  readonly togglePlayPause: () => void;
  readonly seek: (seconds: number) => void;
  readonly seekTrack: (track: ActiveNarrativeAudioTrack, seconds: number, autoPlay?: boolean) => void;
  readonly skip: (deltaSeconds: number) => void;
  readonly cycleSpeed: () => void;
  readonly dismiss: () => void;
}

/**
 * Shared React context seam between core UI routes (e.g. `/podcast`) and the narrative audio plugin.
 * Carries stable playback state and controls without high-frequency `currentTime` ticks.
 * Living-person privacy filtering is enforced by callers before constructing `ActiveNarrativeAudioTrack`.
 */
export const NarrativeAudioContext = createContext<NarrativeAudioContextValue | null>(null);

export const NARRATIVE_AUDIO_BRIDGE_KEY = createPluginBridgeKey<NarrativeAudioContextValue | null>(
  'NarrativeAudioContext',
  null
);

export function useNarrativeAudio(): NarrativeAudioContextValue | null {
  const direct = useContext(NarrativeAudioContext);
  const bridged = usePluginBridgeValue(NARRATIVE_AUDIO_BRIDGE_KEY);
  return direct ?? bridged;
}

/**
 * High-frequency playback time context (~4 Hz `timeupdate` ticks during playback).
 * Subscribe only from focused scrub bar, time readout, and notes-mode sub-components.
 */
export const NarrativeAudioTimeContext = createContext<number>(0);

export const NARRATIVE_AUDIO_TIME_BRIDGE_KEY = createPluginBridgeKey<number>('NarrativeAudioTimeContext', 0);

export function useNarrativeAudioTime(enabled = true): number {
  const directAudio = useContext(NarrativeAudioContext);
  const directTime = enabled ? use(NarrativeAudioTimeContext) : 0;
  const bridgedAudio = usePluginBridgeValue(NARRATIVE_AUDIO_BRIDGE_KEY, enabled);
  const bridgedTime = usePluginBridgeValue(NARRATIVE_AUDIO_TIME_BRIDGE_KEY, enabled);
  if (!enabled) {
    return 0;
  }
  if (directAudio !== null) {
    return directTime;
  }
  return bridgedAudio !== null ? bridgedTime : directTime;
}
