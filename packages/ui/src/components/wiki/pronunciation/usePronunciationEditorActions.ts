import type {
  ArchiveDataSource,
  EntityType,
  InspectedPersonPronunciationToken,
  Pronunciation,
} from '@kinloom/core';
import { useState } from 'react';
import {
  generatePronunciationAudio,
  type SharedTokenDraft,
  saveSharedTokenPronunciation,
} from './pronunciationDraft.js';

function createTokenDraft(token: InspectedPersonPronunciationToken, targetTerm: string): SharedTokenDraft {
  const existing = token.entry;
  return {
    term: targetTerm,
    displayText: token.text,
    existingShared: existing,
    phonetic: existing?.phonetic ?? '',
    ipa: existing?.ipa ?? '',
    language: existing?.language ?? '',
    note: existing?.note ?? '',
    source_label: existing?.source_label ?? '',
    source_url: existing?.source_url ?? '',
    region: existing?.region ?? '',
  };
}

function resolveAudioTargetText(
  entityType: Extract<EntityType, 'person' | 'place'>,
  fullName: string,
  placeName: string
): string {
  return entityType === 'person' ? fullName.trim() : placeName.trim() || fullName.trim();
}

export function useSharedTokenEditor(
  resolvedDataSource: ArchiveDataSource | undefined,
  onSetPronunciations: (next: Record<string, Pronunciation>) => void
) {
  const [activeTokenDraft, setActiveTokenDraft] = useState<SharedTokenDraft | null>(null);
  const [sharedSaveStatus, setSharedSaveStatus] = useState<'idle' | 'saving' | 'success' | 'error'>('idle');
  const [sharedSaveMessage, setSharedSaveMessage] = useState<string | null>(null);

  const openOrToggleTokenEditor = (token: InspectedPersonPronunciationToken): void => {
    const targetTerm = (token.lexiconKey ?? token.text).trim();
    if (!targetTerm) {
      return;
    }
    if (activeTokenDraft && activeTokenDraft.term.toLowerCase() === targetTerm.toLowerCase()) {
      setActiveTokenDraft(null);
      return;
    }
    setActiveTokenDraft(createTokenDraft(token, targetTerm));
    setSharedSaveStatus('idle');
    setSharedSaveMessage(null);
  };

  const handleSaveSharedToken = async (): Promise<void> => {
    if (!activeTokenDraft || sharedSaveStatus === 'saving' || !activeTokenDraft.term.trim()) {
      return;
    }
    setSharedSaveStatus('saving');
    setSharedSaveMessage(null);
    try {
      const result = await saveSharedTokenPronunciation(activeTokenDraft, resolvedDataSource);
      if (!result.ok) {
        setSharedSaveStatus('error');
        setSharedSaveMessage(result.message);
        return;
      }
      if (result.pronunciations) {
        onSetPronunciations(result.pronunciations);
      }
      setSharedSaveStatus('success');
      setSharedSaveMessage(result.message);
      setActiveTokenDraft(null);
    } catch (err) {
      setSharedSaveStatus('error');
      setSharedSaveMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancelSharedToken = (): void => {
    setActiveTokenDraft(null);
    if (sharedSaveStatus === 'error') {
      setSharedSaveStatus('idle');
      setSharedSaveMessage(null);
    }
  };

  return {
    activeTokenDraft,
    setActiveTokenDraft,
    sharedSaveStatus,
    sharedSaveMessage,
    openOrToggleTokenEditor,
    handleSaveSharedToken,
    handleCancelSharedToken,
  };
}

export function usePronunciationAudioGenerator(params: {
  entityType: Extract<EntityType, 'person' | 'place'>;
  entityId: string;
  fullName: string;
  placeName: string;
  draftPronunciation: Pronunciation | null;
  resolvedDataSource: ArchiveDataSource | undefined;
  onAudioUrlGenerated: (audioUrl: string) => void;
}) {
  const [audioGenStatus, setAudioGenStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [audioGenMessage, setAudioGenMessage] = useState<string | null>(null);

  const handleGeneratePronunciationAudio = async (): Promise<void> => {
    if (audioGenStatus === 'loading') {
      return;
    }
    const text = resolveAudioTargetText(params.entityType, params.fullName, params.placeName);
    if (!text) {
      setAudioGenStatus('error');
      setAudioGenMessage('Enter a name before generating pronunciation audio.');
      return;
    }
    setAudioGenStatus('loading');
    setAudioGenMessage(null);
    try {
      const result = await generatePronunciationAudio({
        entityType: params.entityType,
        entityId: params.entityId,
        text,
        draftPronunciation: params.draftPronunciation,
        dataSource: params.resolvedDataSource,
      });
      if (!result.ok) {
        setAudioGenStatus('error');
        setAudioGenMessage(result.message);
        return;
      }
      params.onAudioUrlGenerated(result.audioUrl);
      setAudioGenStatus('success');
      setAudioGenMessage(result.message);
    } catch (err) {
      setAudioGenStatus('error');
      setAudioGenMessage(err instanceof Error ? err.message : String(err));
    }
  };

  return {
    audioGenStatus,
    audioGenMessage,
    handleGeneratePronunciationAudio,
  };
}
