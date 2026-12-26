import type { KinloomTutorialChapterInput, Person } from '@kinloom/core';
import type React from 'react';
import { initialsOf, resolveAssetUrl } from '../components/Atoms.js';
import {
  buildNarrativeAudioDownload,
  extractAudioExtension,
  type NarrativeAudioDownloadDescriptor,
  type NarrativeAudioDownloadInput,
  sanitizeAudioFilenameStem,
} from '../lib/narrativeAudioDownload.js';
import { KINLOOM_UI_VERSION } from '../version.js';
import {
  type ActiveNarrativeAudioTrack,
  type NarrativeAudioKind,
  type NarrativeAudioLabels,
  type NarrativeAudioPluginOptions,
  NarrativeAudioProvider,
  type NarrativeAudioTrackMeta,
  NarrativeAudioUrlHydrator,
  resolveNarrativeAudioLabels,
} from './narrativeAudio/audioContext.js';
import { NarrativeAudioDock } from './narrativeAudio/NarrativeAudioDock.js';
import { NarrativeAudioMarginBar } from './narrativeAudio/NarrativeAudioMarginBar.js';
import {
  isNarrativePersonLiving,
  readNarrativeAudioMeta,
  resolveNarrativeAudioKind,
} from './narrativeAudio/narrativeAudioShare.js';
import type {
  KinloomOnboardingContext,
  KinloomOnboardingStep,
  KinloomTutorialContext,
  KinloomUiPlugin,
  KinloomUiPluginSlotContext,
} from './types.js';

export type {
  ActiveNarrativeAudioTrack,
  NarrativeAudioDownloadDescriptor,
  NarrativeAudioDownloadInput,
  NarrativeAudioKind,
  NarrativeAudioLabels,
  NarrativeAudioPluginOptions,
  NarrativeAudioTrackMeta,
};
export {
  buildNarrativeAudioDownload,
  extractAudioExtension,
  readNarrativeAudioMeta,
  resolveNarrativeAudioKind,
  resolveNarrativeAudioLabels,
  sanitizeAudioFilenameStem,
};

const NARRATIVE_AUDIO_DOCS = {
  id: 'docs-narrative-audio-ui',
  title: 'Narrative Audio Player',
  summary: 'Persistent audio player and narrative header controls for spoken family stories.',
  sections: [
    {
      id: 'playback',
      heading: 'Audio Playback Across Routes',
      markdown:
        'Adds a listen button to narrative headers and mounts a persistent mini-player in the app shell so visitors can keep listening while navigating the archive.',
    },
  ],
} as const;

function findFirstNarratedPublicPerson(ctx: Pick<KinloomOnboardingContext, 'bundle'>): Person | null {
  const bundle = ctx.bundle;
  if (!bundle) {
    return null;
  }
  const peopleById = new Map(bundle.people.map((person) => [person.id, person]));
  const narratedPersonIds = new Set<string>();
  for (const narrative of bundle.narratives ?? []) {
    if (readNarrativeAudioMeta(narrative) === null) {
      continue;
    }
    if (narrative.subject_person_id) {
      narratedPersonIds.add(narrative.subject_person_id);
    }
    for (const personId of narrative.person_ids) {
      narratedPersonIds.add(personId);
    }
  }
  const candidates: Person[] = [];
  for (const personId of narratedPersonIds) {
    const person = peopleById.get(personId);
    if (person && !isNarrativePersonLiving(person)) {
      candidates.push(person);
    }
  }
  if (candidates.length === 0) {
    return null;
  }
  return candidates.toSorted((a, b) => a.full_name.localeCompare(b.full_name))[0] ?? null;
}

export function createNarrativeAudioPlugin(options: NarrativeAudioPluginOptions = {}): KinloomUiPlugin {
  const id = options.id ?? 'kinloom-narrative-audio';
  const listenStepId = `${id}:listen-biography`;
  const defaultStoryVoice = options.defaultStoryVoice ?? 'Charon';
  const defaultNotesVoice = options.defaultNotesVoice ?? 'Kore';

  const renderNarrativeHeader = (ctx: KinloomUiPluginSlotContext): React.ReactNode => {
    const privacy = ctx.siteConfig?.privacy;
    if (!ctx.narrative || isNarrativePersonLiving(ctx.person, privacy)) {
      return null;
    }
    const meta = readNarrativeAudioMeta(ctx.narrative);
    if (!meta) {
      return null;
    }
    const rawPortrait = ctx.person ? (ctx.person.thumb_url ?? ctx.person.portrait_url ?? null) : null;
    const isVerifiedDeceasedPerson = Boolean(ctx.person && !isNarrativePersonLiving(ctx.person, privacy));
    const track: ActiveNarrativeAudioTrack = {
      narrativeId: ctx.narrative.id,
      narrativeSlug: ctx.narrative.slug,
      narrativeTitle: ctx.narrative.title,
      narrativeKind: resolveNarrativeAudioKind(ctx.narrative, ctx.person),
      customLabel: meta.label ?? null,
      personName: ctx.person?.full_name ?? null,
      personSlug: ctx.person?.slug ?? null,
      personInitials: ctx.person ? initialsOf(ctx.person.full_name) : '♫',
      src: resolveAssetUrl(meta.file, ctx.baseUrl),
      duration: meta.duration_seconds ?? null,
      editorNotesStart: meta.editor_notes_start_seconds ?? null,
      storyVoice: meta.story_voice ?? defaultStoryVoice,
      notesVoice: meta.notes_voice ?? defaultNotesVoice,
      artworkUrl: isVerifiedDeceasedPerson && rawPortrait ? resolveAssetUrl(rawPortrait, ctx.baseUrl) : null,
      isLivingSubject: ctx.person ? !isVerifiedDeceasedPerson : undefined,
    };
    return <NarrativeAudioMarginBar track={track} onboardingStepId={listenStepId} />;
  };

  return {
    id,
    name: 'Narrative Audio',
    documentation: NARRATIVE_AUDIO_DOCS,
    version: KINLOOM_UI_VERSION,
    changelog: [
      {
        version: '0.61.0',
        date: '2026-11-28',
        summary: 'Kind-aware Narrative Audio margin bar and persistent playback dock.',
        changes: [
          { category: 'added', text: 'Kind-aware Narrative Audio margin bar and persistent playback dock.' },
        ],
      },
    ],
    status: 'active',
    provider: NarrativeAudioProvider,
    slots: {
      narrativeHeader: renderNarrativeHeader,
      appShell: () => (
        <>
          <NarrativeAudioUrlHydrator
            defaultStoryVoice={defaultStoryVoice}
            defaultNotesVoice={defaultNotesVoice}
          />
          <NarrativeAudioDock onboardingStepId={listenStepId} />
        </>
      ),
    },
    getOnboardingSteps(ctx: KinloomOnboardingContext): readonly KinloomOnboardingStep[] {
      const targetPerson = findFirstNarratedPublicPerson(ctx);
      if (!targetPerson) {
        return [];
      }
      return [
        {
          id: `${id}:listen-biography`,
          title: 'Listen to a narrated story',
          description: `Open ${targetPerson.full_name}'s Person Profile and play a spoken family biography while you browse.`,
          roles: ['viewer', 'editor'],
          order: 180,
          action: {
            kind: 'route',
            to: `/person/${targetPerson.slug}`,
            label: `Listen on ${targetPerson.full_name}`,
          },
          tutorialChapterId: `${id}:listening`,
        },
      ];
    },
    getTutorialChapters(ctx: KinloomTutorialContext): readonly KinloomTutorialChapterInput[] {
      const targetPerson = findFirstNarratedPublicPerson(ctx);
      if (!targetPerson) {
        return [];
      }
      return [
        {
          id: `${id}:listening`,
          title: 'Listening to Narrated Biographies & Stories',
          summary:
            'Play spoken family biographies from any Person Profile, jump to Editor’s Notes, and keep listening across pages.',
          minRole: 'viewer',
          order: 190,
          estimatedSeconds: 45,
          steps: [
            {
              id: 'narrative-audio-margin-bar',
              title: 'Play a narrated biography from the margin bar',
              instructions: `Open ${targetPerson.full_name}'s Person Profile and press the Listen button in the archival margin bar to start playback.`,
              transcript: `When a Person Profile includes recorded audio, an archival margin bar appears above the biography. Select Listen to hear the spoken biography narration.`,
              targetRoute: `/person/${targetPerson.slug}`,
              targetRouteLabel: `Open ${targetPerson.full_name}`,
              highlights: [
                'Shows the narrator voice and total runtime before you press play.',
                'Supports 1×, 1.25×, 1.5×, and 2× playback speeds.',
              ],
            },
            {
              id: 'narrative-audio-notes-and-dock',
              title: 'Jump to Editor’s Notes and browse with the persistent dock',
              instructions:
                'Use the Editor’s Notes button to skip directly to research commentary, and keep listening in the compact bottom dock as you explore other pages.',
              transcript: `Select Editor’s Notes to jump straight to source commentary. Once started, the persistent bottom audio dock stays open across routes so you can inspect the Family Tree or Migration Map without interrupting playback.`,
              targetRoute: '/tree',
              targetRouteLabel: 'Explore Family Tree',
              highlights: [
                'Playback survives navigation across People, Places, Time, Tree, and Map.',
                'Skip backward or forward 15 seconds or dismiss the dock at any time.',
              ],
            },
          ],
        },
      ];
    },
  };
}
