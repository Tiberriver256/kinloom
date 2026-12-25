import {
  extractPodcastEpisodes,
  type Narrative,
  type PodcastEpisode,
  type PodcastEpisodeKind,
} from '@kinloom/core';
import type React from 'react';
import { Suspense, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice, initialsOf, resolveAssetUrl } from '../components/Atoms.js';
import atomStyles from '../components/Atoms.module.css';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { lazyImport } from '../components/lazyImport.js';
import { SharePageButton } from '../components/SharePageButton.js';
import { buildNarrativeAudioTargetPath } from '../components/shareHelpers.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import {
  type ActiveNarrativeAudioTrack,
  type NarrativeAudioKind,
  useNarrativeAudio,
} from '../context/NarrativeAudioContext.js';
import { cx, joinClasses } from '../lib/cx.js';
import { formatDurationSeconds } from '../lib/formatDuration.js';
import { formatReaderLoadError } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import styles from './PodcastPage.module.css';

function readEditorNotesStartSeconds(narrative: Narrative): number | undefined {
  const extensions = narrative.extensions as
    | {
        readonly narrative_audio?: { readonly editor_notes_start_seconds?: unknown };
        readonly audio?: { readonly editor_notes_start_seconds?: unknown };
      }
    | undefined;
  const raw = extensions?.narrative_audio ?? extensions?.audio;
  const val = raw?.editor_notes_start_seconds;
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : undefined;
}

const TransportPlayPauseIcon: React.FC<{ playing: boolean }> = ({ playing }) =>
  playing ? (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
      <polygon points="6 4 20 12 6 20 6 4" />
    </svg>
  );

const PodcastSubscribeIcon: React.FC = () => (
  <svg
    viewBox="0 0 24 24"
    width="14"
    height="14"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 11a9 9 0 0 1 9 9" />
    <path d="M4 4a16 16 0 0 1 16 16" />
    <circle cx="5" cy="19" r="1.5" fill="currentColor" stroke="none" />
  </svg>
);

const LazySubscribePodcastModal = lazyImport(async () => {
  const module = await import('../components/SubscribePodcastModal.js');
  return { default: module.SubscribePodcastModal };
});

const KIND_LABELS: Readonly<Record<PodcastEpisodeKind, string>> = {
  biography: 'Biography',
  family_story: 'Family Story',
  memoir: 'Memoir',
  documentary: 'Documentary',
};

const KIND_FILTER_LABELS: Readonly<Record<PodcastEpisodeKind, string>> = {
  biography: 'Biographies',
  family_story: 'Family Stories',
  memoir: 'Memoirs',
  documentary: 'Documentaries',
};

function toAudioKind(kind: PodcastEpisodeKind): NarrativeAudioKind {
  if (kind === 'biography' || kind === 'memoir') {
    return kind;
  }
  return 'family_story';
}

function buildTrackForEpisode(params: {
  readonly episode: PodcastEpisode;
  readonly baseUrl: string;
  readonly editorNotesStart: number | null;
  readonly personSlug: string | null;
}): ActiveNarrativeAudioTrack {
  const { episode, baseUrl, editorNotesStart, personSlug } = params;
  const audioSrc = resolveAssetUrl(`/media/${episode.mediaKey}`, baseUrl);
  const artworkUrl = episode.artworkMediaKey
    ? resolveAssetUrl(`/media/${episode.artworkMediaKey}`, baseUrl)
    : null;
  return {
    narrativeId: episode.narrativeId,
    narrativeSlug: episode.narrativeSlug,
    narrativeTitle: episode.title,
    narrativeKind: toAudioKind(episode.kind),
    customLabel: null,
    personName: episode.author,
    personSlug,
    personInitials: episode.author ? initialsOf(episode.author) : '♫',
    src: audioSrc,
    duration: episode.durationSeconds,
    editorNotesStart,
    storyVoice: 'Charon',
    notesVoice: 'Kore',
    artworkUrl,
    isLivingSubject: false,
  };
}

function extractPersonSlugFromCanonicalPath(canonicalPath: string): string | null {
  const match = /^\/person\/([^/?#]+)/.exec(canonicalPath);
  if (!match?.[1]) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

interface EpisodeCardProps {
  readonly episode: PodcastEpisode;
  readonly isPlaying: boolean;
  readonly isActive: boolean;
  readonly shareTargetPath: string;
  readonly podcastSubtitle: string;
  readonly artworkUrl: string | null;
  readonly inlineFallbackSrc: string | null;
  readonly onPlayToggle: () => void;
}

const PodcastEpisodeCard: React.FC<EpisodeCardProps> = ({
  episode,
  isPlaying,
  isActive,
  shareTargetPath,
  podcastSubtitle,
  artworkUrl,
  inlineFallbackSrc,
  onPlayToggle,
}) => {
  const durationLabel = episode.durationSeconds ? formatDurationSeconds(episode.durationSeconds) : null;
  const playLabel = isPlaying ? 'Pause' : 'Play';

  return (
    <li
      className={joinClasses(
        cx(styles, 'podcast-episode-card'),
        isActive ? cx(styles, 'podcast-episode-card-active') : undefined
      )}
      data-testid={`podcast-episode-${episode.narrativeSlug}`}
    >
      <div className={cx(styles, 'podcast-episode-meta')}>
        <span className={cx(styles, 'podcast-episode-kind')}>{KIND_LABELS[episode.kind]}</span>
        {episode.author && <span>{episode.author}</span>}
        {durationLabel && <span>{durationLabel}</span>}
      </div>

      <h2 className={cx(styles, 'podcast-episode-title')}>
        <Link to={episode.canonicalPath} className={cx(styles, 'podcast-episode-link')}>
          {episode.title}
        </Link>
      </h2>

      {episode.description && <p className={cx(styles, 'podcast-episode-desc')}>{episode.description}</p>}

      <div className={cx(styles, 'podcast-episode-actions')}>
        <button
          type="button"
          className={cx(styles, 'podcast-play-btn')}
          data-testid={`podcast-play-${episode.narrativeSlug}`}
          aria-label={`${playLabel} ${episode.title}`}
          aria-pressed={isPlaying}
          onClick={onPlayToggle}
        >
          <TransportPlayPauseIcon playing={isPlaying} />
          <span>{playLabel}</span>
        </button>

        <SharePageButton
          className={cx(styles, 'podcast-secondary-action')}
          label="Share"
          pageTitle={episode.title}
          targetPath={shareTargetPath}
          isLiving={false}
          testId={`podcast-share-${episode.narrativeSlug}`}
          audioPreview={{
            title: episode.title,
            subtitle: podcastSubtitle,
            durationSeconds: episode.durationSeconds,
            artworkUrl,
          }}
        />
      </div>

      {inlineFallbackSrc && (
        <audio
          controls
          src={inlineFallbackSrc}
          className={cx(styles, 'podcast-inline-audio')}
          aria-label={`Audio player for ${episode.title}`}
        >
          <track kind="captions" />
        </audio>
      )}
    </li>
  );
};

export const PodcastPage: React.FC = () => {
  const { siteConfig, bundle, baseUrl, loading, error, reloadArchive } = useArchiveData();
  const audio = useNarrativeAudio();
  const [selectedKind, setSelectedKind] = useState<'all' | PodcastEpisodeKind>('all');
  const [subscribeOpen, setSubscribeOpen] = useState(false);
  const [fallbackEpisodeId, setFallbackEpisodeId] = useState<string | null>(null);

  const episodes = useMemo(() => {
    if (!bundle) {
      return [];
    }
    return extractPodcastEpisodes({
      people: bundle.people,
      narratives: bundle.narratives ?? [],
      privacy: siteConfig.privacy,
      referenceYear: siteConfig.privacy.referenceYear ?? new Date().getUTCFullYear(),
    });
  }, [bundle, siteConfig.privacy]);

  const notesStartByNarrativeId = useMemo(() => {
    const map = new Map<string, number>();
    for (const narrative of bundle?.narratives ?? []) {
      const notesStart = readEditorNotesStartSeconds(narrative);
      if (notesStart !== undefined) {
        map.set(narrative.id, notesStart);
      }
    }
    return map;
  }, [bundle?.narratives]);

  const availableKinds = useMemo(() => {
    const set = new Set<PodcastEpisodeKind>();
    for (const ep of episodes) {
      set.add(ep.kind);
    }
    return [...set];
  }, [episodes]);

  const filteredEpisodes = useMemo(
    () => (selectedKind === 'all' ? episodes : episodes.filter((ep) => ep.kind === selectedKind)),
    [episodes, selectedKind]
  );

  const handlePlayEpisode = (episode: PodcastEpisode): void => {
    if (!audio) {
      setFallbackEpisodeId((prev) => (prev === episode.narrativeId ? null : episode.narrativeId));
      return;
    }
    const track = buildTrackForEpisode({
      episode,
      baseUrl,
      editorNotesStart: notesStartByNarrativeId.get(episode.narrativeId) ?? null,
      personSlug: extractPersonSlugFromCanonicalPath(episode.canonicalPath),
    });
    audio.toggleTrack(track);
  };

  const podcastSubtitle = `${siteConfig.site.title} Podcast`;

  return (
    <div>
      <ExplorerTopBar />
      <main id="main-content" className={cx(styles, 'podcast-page')}>
        <header
          className={joinClasses(
            cx(atomStyles, 'folio-header axis-page-header'),
            cx(styles, 'podcast-header')
          )}
        >
          <div className={cx(styles, 'podcast-header-top')}>
            <div>
              <h1 className={cx(atomStyles, 'folio-title')}>Family Podcast</h1>
              <p className={cx(atomStyles, 'folio-lead')}>
                Narrated biographies and family stories from {siteConfig.site.title}.
                {bundle
                  ? ` ${episodes.length} ${episodes.length === 1 ? 'episode' : 'episodes'} available.`
                  : ''}
              </p>
            </div>
            <div className={cx(styles, 'podcast-header-actions')}>
              <button
                type="button"
                className={cx(styles, 'podcast-primary-action')}
                data-testid="podcast-page-subscribe-btn"
                onClick={() => {
                  setSubscribeOpen(true);
                }}
              >
                <PodcastSubscribeIcon />
                <span>Subscribe to Podcast</span>
              </button>
              <SharePageButton
                className={cx(styles, 'podcast-secondary-action')}
                label="Share Podcast Page"
                pageTitle="Family Podcast"
                targetPath="/podcast"
                isLiving={false}
                testId="podcast-page-share-btn"
              />
            </div>
          </div>
        </header>

        {loading && <p className={cx(controlStyles, 'empty-ring-note')}>Loading family podcast episodes…</p>}
        {error && (
          <div className={cx(styles, 'podcast-error-row')}>
            <p className={cx(controlStyles, 'empty-ring-note')}>
              {formatReaderLoadError(error, 'Unable to load archive records right now.')}
            </p>
            <button
              type="button"
              className={cx(controlStyles, 'pill-btn')}
              onClick={() => {
                reloadArchive();
              }}
            >
              Try again
            </button>
          </div>
        )}

        {bundle && availableKinds.length > 1 && (
          <div className={cx(styles, 'podcast-filters')} role="group" aria-label="Filter podcast episodes">
            <button
              type="button"
              className={cx(styles, 'podcast-filter-btn')}
              aria-pressed={selectedKind === 'all'}
              onClick={() => {
                setSelectedKind('all');
              }}
            >
              All ({episodes.length})
            </button>
            {availableKinds.map((kind) => (
              <button
                key={kind}
                type="button"
                className={cx(styles, 'podcast-filter-btn')}
                aria-pressed={selectedKind === kind}
                onClick={() => {
                  setSelectedKind(kind);
                }}
              >
                {KIND_FILTER_LABELS[kind]}
              </button>
            ))}
          </div>
        )}

        {bundle && filteredEpisodes.length === 0 ? (
          <EmptyStateNotice title="No narrated podcast episodes are available yet." />
        ) : (
          <ul className={cx(styles, 'podcast-episode-list')} data-testid="podcast-episode-list">
            {filteredEpisodes.map((episode) => {
              const isActive = audio?.activeTrack?.narrativeId === episode.narrativeId;
              const isPlaying = Boolean(isActive && audio?.isPlaying);
              const currentSec = isActive && audio ? audio.currentTime : 0;
              const shareTargetPath = buildNarrativeAudioTargetPath({
                track: {
                  narrativeId: episode.narrativeId,
                  narrativeSlug: episode.narrativeSlug,
                  personSlug: extractPersonSlugFromCanonicalPath(episode.canonicalPath),
                },
                currentTimeSeconds: currentSec,
                canonicalPath: episode.canonicalPath,
              });
              const artworkUrl = episode.artworkMediaKey
                ? resolveAssetUrl(`/media/${episode.artworkMediaKey}`, baseUrl)
                : null;
              const inlineFallbackSrc =
                !audio && fallbackEpisodeId === episode.narrativeId
                  ? resolveAssetUrl(`/media/${episode.mediaKey}`, baseUrl)
                  : null;
              return (
                <PodcastEpisodeCard
                  key={episode.guid}
                  episode={episode}
                  isPlaying={isPlaying}
                  isActive={isActive}
                  shareTargetPath={shareTargetPath}
                  podcastSubtitle={podcastSubtitle}
                  artworkUrl={artworkUrl}
                  inlineFallbackSrc={inlineFallbackSrc}
                  onPlayToggle={() => {
                    handlePlayEpisode(episode);
                  }}
                />
              );
            })}
          </ul>
        )}
      </main>
      <KinloomFooter />
      {subscribeOpen && (
        <Suspense fallback={null}>
          <LazySubscribePodcastModal
            open={true}
            onClose={() => {
              setSubscribeOpen(false);
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
