import type { Pronunciation, PronunciationVariant } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  playSingleAudioUrl,
  playSpeechSynthesisFallback,
  playTokenAudioUrls,
  stopActivePronunciation,
  stopPronunciationIfOwner,
} from '../../browser/pronunciationPlayback.js';
import { resolveAssetUrl } from '../Atoms.js';
import { extractTokenAudioUrls, type PronunciationBadgeData } from './pronunciationBadgeHelpers.js';

export interface UsePronunciationPlaybackParams {
  readonly activeEntry: Pronunciation | PronunciationVariant | null | undefined;
  readonly effectiveVariantIdx: number | null;
  readonly pronunciation: PronunciationBadgeData | null | undefined;
  readonly baseUrl: string | undefined;
  readonly label: string;
}

export function usePronunciationPlayback({
  activeEntry,
  effectiveVariantIdx,
  pronunciation,
  baseUrl,
  label,
}: UsePronunciationPlaybackParams): {
  readonly playing: boolean;
  readonly handleTogglePlay: (event: React.MouseEvent<HTMLButtonElement>) => void;
} {
  const [playing, setPlaying] = useState(false);
  const stopSelfRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return (): void => {
      stopPronunciationIfOwner(stopSelfRef.current);
    };
  }, []);

  const handleTogglePlay = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      event.preventDefault();

      if (playing) {
        stopActivePronunciation();
        return;
      }

      stopActivePronunciation();

      const onStopped = (): void => {
        setPlaying(false);
        if (stopSelfRef.current === onStopped) {
          stopSelfRef.current = null;
        }
      };

      const startPlayback = (play: () => boolean): boolean => {
        stopSelfRef.current = onStopped;
        setPlaying(true);
        if (play()) {
          return true;
        }
        onStopped();
        return false;
      };

      const audioUrl = activeEntry?.audio_url?.trim();
      if (audioUrl) {
        const resolved = resolveAssetUrl(audioUrl, baseUrl);
        if (!resolved || startPlayback(() => playSingleAudioUrl(resolved, onStopped))) {
          return;
        }
      }

      if (effectiveVariantIdx === null) {
        const resolvedTokenUrls = extractTokenAudioUrls(pronunciation)
          .map((raw) => resolveAssetUrl(raw.trim(), baseUrl))
          .filter((url): url is string => Boolean(url));
        if (
          resolvedTokenUrls.length > 0 &&
          startPlayback(() => playTokenAudioUrls(resolvedTokenUrls, onStopped))
        ) {
          return;
        }
      }

      // Pass natural orthography (`label`) rather than ALL-CAPS hyphenated respellings so
      // browser TTS speaks words instead of spelling stressed syllables letter by letter.
      startPlayback(() => playSpeechSynthesisFallback(label, activeEntry?.language, onStopped));
    },
    [playing, activeEntry, effectiveVariantIdx, pronunciation, baseUrl, label]
  );

  return { playing, handleTogglePlay };
}
