import { describe, expect, it } from 'vitest';
import { KINLOOM_PODCAST_ARTWORK_SIZE, renderPodcastArtworkSvg } from '../brandkitSvg.js';
import type { Narrative, RawPerson } from '../schemas/entities.js';
import type { DocumentaryStory } from '../schemas/stories.js';
import {
  extractPodcastEpisodes,
  normalizePodcastMediaKey,
  PODCAST_EPISODE_KINDS,
  readPodcastAudioMeta,
  resolveAudioMimeTypeFromPath,
  resolvePodcastEpisodeKind,
} from './extractEpisodes.js';
import {
  buildPodcastArtworkUrl,
  buildPodcastEnclosureUrl,
  formatItunesDuration,
  serializePodcastFeedXml,
} from './serializeRss.js';

function makePerson(overrides: Partial<RawPerson> & Pick<RawPerson, 'id' | 'slug' | 'full_name'>): RawPerson {
  return {
    given_name: overrides.full_name.split(' ')[0] ?? 'Test',
    surname: overrides.full_name.split(' ').slice(1).join(' ') || 'Person',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'direct',
    birth_edtf: '1880-01-01',
    death_edtf: '1950-01-01',
    portrait_url: null,
    ...overrides,
  };
}

function makeNarrative(overrides: Partial<Narrative> & Pick<Narrative, 'id' | 'slug' | 'title'>): Narrative {
  return {
    body_md: 'A narrated historical story about the family.',
    person_ids: [],
    place_ids: [],
    event_ids: [],
    source_ids: [],
    ...overrides,
  };
}

describe('podcast episode extraction and RSS serialization', () => {
  it('normalizes local media keys and rejects external URLs or traversal', () => {
    expect(normalizePodcastMediaKey('/media/audio/sidney-bio.mp3')).toBe('audio/sidney-bio.mp3');
    expect(normalizePodcastMediaKey('media/audio/sidney-bio.m4a?download=1')).toBe('audio/sidney-bio.m4a');
    expect(normalizePodcastMediaKey('audio/story.ogg')).toBe('audio/story.ogg');
    expect(normalizePodcastMediaKey('https://cdn.example.org/audio.mp3')).toBeNull();
    expect(normalizePodcastMediaKey('/sources/doc.pdf')).toBeNull();
    expect(normalizePodcastMediaKey('/media/../secret.mp3')).toBeNull();
    expect(normalizePodcastMediaKey('')).toBeNull();
  });

  it('derives audio MIME types from extensions and falls back to audio/mpeg', () => {
    expect(resolveAudioMimeTypeFromPath('audio/a.mp3')).toBe('audio/mpeg');
    expect(resolveAudioMimeTypeFromPath('audio/a.m4a')).toBe('audio/mp4');
    expect(resolveAudioMimeTypeFromPath('audio/a.ogg')).toBe('audio/ogg');
    expect(resolveAudioMimeTypeFromPath('audio/a.wav')).toBe('audio/wav');
    expect(resolveAudioMimeTypeFromPath('audio/a.flac')).toBe('audio/flac');
    expect(resolveAudioMimeTypeFromPath('audio/a.opus')).toBe('audio/opus');
    expect(resolveAudioMimeTypeFromPath('audio/a.aac')).toBe('audio/aac');
    expect(resolveAudioMimeTypeFromPath('audio/a.webm')).toBe('audio/webm');
    expect(resolveAudioMimeTypeFromPath('audio/unknown')).toBe('audio/mpeg');
  });

  it('reads narrative_audio or audio extensions with optional size_bytes and mime_type fallbacks', () => {
    const withNarrativeAudio = makeNarrative({
      id: 'n-1',
      slug: 'sidney-bio',
      title: 'Sidney Bio',
      extensions: {
        narrative_audio: {
          file: '/media/audio/sidney.m4a',
          duration_seconds: 185,
          size_bytes: 2048000,
          mime_type: 'audio/mp4',
        },
      },
    });
    expect(readPodcastAudioMeta(withNarrativeAudio)).toEqual({
      file: '/media/audio/sidney.m4a',
      mediaKey: 'audio/sidney.m4a',
      mimeType: 'audio/mp4',
      sizeBytes: 2048000,
      durationSeconds: 185,
    });

    const withFallbackAudio = makeNarrative({
      id: 'n-2',
      slug: 'family-crossing',
      title: 'Family Crossing',
      extensions: {
        audio: {
          file: '/media/audio/crossing.ogg',
        },
      },
    });
    expect(readPodcastAudioMeta(withFallbackAudio)).toEqual({
      file: '/media/audio/crossing.ogg',
      mediaKey: 'audio/crossing.ogg',
      mimeType: 'audio/ogg',
      sizeBytes: 0,
    });

    expect(readPodcastAudioMeta(makeNarrative({ id: 'n-3', slug: 'none', title: 'No audio' }))).toBeNull();
  });

  it('resolves episode kinds and excludes research_note narratives', () => {
    expect(
      resolvePodcastEpisodeKind(makeNarrative({ id: 'n-1', slug: 'a', title: 'A', kind: 'memoir' }))
    ).toBe('memoir');
    expect(
      resolvePodcastEpisodeKind(makeNarrative({ id: 'n-2', slug: 'b', title: 'B', kind: 'research_note' }))
    ).toBeNull();
    expect(
      resolvePodcastEpisodeKind(makeNarrative({ id: 'n-3', slug: 'c', title: 'C', subject_person_id: 'p-1' }))
    ).toBe('biography');
    expect(
      resolvePodcastEpisodeKind(
        makeNarrative({ id: 'n-4', slug: 'd', title: 'D', person_ids: ['p-1', 'p-2'] })
      )
    ).toBe('family_story');
  });

  it('excludes narratives linked to living people and scrubs living relatives names in titles and descriptions', () => {
    const deceased = makePerson({
      id: 'p-deceased',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      is_living: false,
      birth_edtf: '1884-02-12',
      death_edtf: '1958-10-03',
    });
    const livingExplicit = makePerson({
      id: 'p-living',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1992-06-18',
      death_edtf: '',
    });
    const livingByCutoff = makePerson({
      id: 'p-cutoff',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      is_living: false,
      birth_edtf: '1988-03-04',
      death_edtf: '',
    });

    const narratives: Narrative[] = [
      makeNarrative({
        id: 'n-deceased-bio',
        slug: 'sidney-jones-bio',
        kind: 'biography',
        subject_person_id: 'p-deceased',
        person_ids: ['p-deceased'],
        title: 'Sidney Jones and memories kept by Alex Garcia',
        summary: 'Preserved by Alex Garcia and Zhang Wei in the family archive.',
        updated_at: '2026-05-10T10:00:00.000Z',
        extensions: {
          narrative_audio: {
            file: '/media/audio/sidney.mp3',
            duration_seconds: 3725,
            size_bytes: 5400000,
          },
        },
      }),
      makeNarrative({
        id: 'n-living-subject',
        slug: 'alex-bio',
        kind: 'biography',
        subject_person_id: 'p-living',
        person_ids: ['p-living'],
        title: 'Alex Garcia Biography',
        extensions: {
          narrative_audio: { file: '/media/audio/alex.mp3' },
        },
      }),
      makeNarrative({
        id: 'n-living-linked',
        slug: 'group-story',
        kind: 'family_story',
        person_ids: ['p-deceased', 'p-cutoff'],
        title: 'Story with Zhang Wei',
        extensions: {
          narrative_audio: { file: '/media/audio/group.mp3' },
        },
      }),
      makeNarrative({
        id: 'n-memoir',
        slug: 'homestead-memoir',
        kind: 'memoir',
        person_ids: ['p-deceased'],
        title: 'Homestead Memoir',
        body_md: '## Chapter 1\nLife on the homestead with [Sidney Jones](/person/sidney-jones).',
        updated_at: '2026-05-15T10:00:00.000Z',
        extensions: {
          audio: { file: '/media/audio/memoir.m4a', duration_seconds: 125 },
        },
      }),
    ];

    const episodes = extractPodcastEpisodes({
      people: [deceased, livingExplicit, livingByCutoff],
      narratives,
      privacy: { livingCutoffYears: 101 },
      referenceYear: 2026,
      kinds: PODCAST_EPISODE_KINDS,
    });

    expect(episodes.map((e) => e.narrativeId)).toEqual(['n-memoir', 'n-deceased-bio']);

    const bioEpisode = episodes.find((e) => e.narrativeId === 'n-deceased-bio')!;
    expect(bioEpisode.title).not.toContain('Alex Garcia');
    expect(bioEpisode.title).toContain('Sidney Jones');
    expect(bioEpisode.description).not.toContain('Alex Garcia');
    expect(bioEpisode.description).not.toContain('Zhang Wei');
    expect(bioEpisode.guid).toBe('kinloom:podcast:n-deceased-bio:audio/sidney.mp3');

    const filtered = extractPodcastEpisodes({
      people: [deceased, livingExplicit, livingByCutoff],
      narratives,
      privacy: { livingCutoffYears: 101 },
      referenceYear: 2026,
      kinds: ['memoir'],
    });
    expect(filtered.map((e) => e.narrativeId)).toEqual(['n-memoir']);
  });

  it('serializes valid RSS 2.0 + iTunes XML with locked/block tags, duration, stable guid, and tokenized enclosures', () => {
    expect(formatItunesDuration(125)).toBe('2:05');
    expect(formatItunesDuration(3725)).toBe('1:02:05');
    expect(
      buildPodcastEnclosureUrl({
        siteOrigin: 'https://archive.example.org/',
        mediaKey: 'audio/sidney bio.mp3',
        token: 'v1.abc_123',
      })
    ).toBe('https://archive.example.org/api/podcast/audio/audio/sidney%20bio.mp3?token=v1.abc_123');

    const xml = serializePodcastFeedXml(
      [
        {
          guid: 'kinloom:podcast:n-1:audio/sidney.mp3',
          narrativeId: 'n-1',
          narrativeSlug: 'sidney-bio',
          kind: 'biography',
          title: 'Sidney & Martha <Story>',
          description: 'A narrated biography.',
          author: 'Sidney Jones',
          canonicalPath: '/person/sidney-jones',
          mediaKey: 'audio/sidney.mp3',
          mimeType: 'audio/mpeg',
          sizeBytes: 123456,
          durationSeconds: 3725,
          pubDateIso: '2026-05-10T10:00:00.000Z',
        },
      ],
      {
        title: 'Test Family Archive Podcast',
        description: 'Narrated archive stories',
        siteOrigin: 'https://archive.example.org',
        selfFeedUrl: 'https://archive.example.org/api/podcast/feed.xml?token=v1.tok',
        buildDate: new Date('2026-06-01T12:00:00.000Z'),
        token: 'v1.tok',
      }
    );

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<podcast:locked>yes</podcast:locked>');
    expect(xml).toContain('<itunes:block>yes</itunes:block>');
    expect(xml).toContain('<title>Sidney &amp; Martha &lt;Story&gt;</title>');
    expect(xml).toContain('<guid isPermaLink="false">kinloom:podcast:n-1:audio/sidney.mp3</guid>');
    expect(xml).toContain(
      '<enclosure url="https://archive.example.org/api/podcast/audio/audio/sidney.mp3?token=v1.tok" length="123456" type="audio/mpeg" />'
    );
    expect(xml).toContain('<itunes:duration>1:02:05</itunes:duration>');

    expect(
      buildPodcastEnclosureUrl({
        siteOrigin: 'https://archive.example.org',
        mediaKey: 'audio/public.ogg',
      })
    ).toBe('https://archive.example.org/api/podcast/audio/audio/public.ogg');
    expect(formatItunesDuration(0)).toBe('0:00');
    expect(formatItunesDuration(Number.NaN)).toBe('0:00');

    const minimalXml = serializePodcastFeedXml(
      [
        {
          guid: 'kinloom:podcast:n-2:audio/public.ogg',
          narrativeId: 'n-2',
          narrativeSlug: 'public-story',
          kind: 'family_story',
          title: 'Public Story',
          description: '',
          author: '',
          canonicalPath: '/narratives/public-story',
          mediaKey: 'audio/public.ogg',
          mimeType: 'audio/ogg',
          sizeBytes: 0,
          durationSeconds: null,
          pubDateIso: 'not-a-date',
        },
      ],
      {
        title: 'Public Archive Podcast',
        description: 'Public stories',
        siteOrigin: 'https://archive.example.org',
        selfFeedUrl: 'https://archive.example.org/api/podcast/feed.xml',
        buildDate: new Date('2026-06-01T00:00:00.000Z'),
      }
    );
    expect(minimalXml).toContain('<pubDate>Mon, 01 Jun 2026 00:00:00 GMT</pubDate>');
    expect(minimalXml).toContain('length="0"');
    expect(minimalXml).not.toContain('<itunes:duration>');
  });

  it('indexes non-living documentary stories, excludes living ones, and scrubs living names', () => {
    const deceased = makePerson({
      id: 'p-deceased',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      is_living: false,
      birth_edtf: '1880-01-01',
      death_edtf: '1950-01-01',
    });
    const living = makePerson({
      id: 'p-living',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1992-06-18',
      death_edtf: '',
    });
    const makeDocStory = (overrides: Partial<DocumentaryStory>): DocumentaryStory => ({
      schemaVersion: 1,
      id: 'doc-1',
      slug: 'sidney-homestead-doc',
      personId: 'p-deceased',
      personName: 'Sidney Jones',
      title: 'Sidney Homestead with Alex Garcia',
      summary: 'A documentary narrated for Alex Garcia about the 1898 homestead.',
      publishedAt: '2026-05-15T12:00:00.000Z',
      author: 'Archive Desk',
      citations: [],
      format: 'documentary',
      aspectRatio: '16:9',
      audio: {
        asset: '/media/audio/sidney-doc.mp3',
        durationMs: 95_400,
      },
      beats: [
        {
          id: 'b-1',
          title: 'Opening',
          startMs: 0,
          durationMs: 95_400,
          narration: 'In 1898 the homestead was built.',
          caption: 'The homestead',
          citationIds: [],
        },
      ],
      ...overrides,
    });

    const episodes = extractPodcastEpisodes({
      people: [deceased, living],
      narratives: [],
      stories: [
        makeDocStory({}),
        makeDocStory({
          id: 'doc-living',
          slug: 'alex-doc',
          personId: 'p-living',
          personName: 'Alex Garcia',
          title: 'Alex Living Story',
          audio: { asset: '/media/audio/alex-doc.mp3', durationMs: 60_000 },
        }),
        makeDocStory({
          id: 'doc-no-audio',
          slug: 'silent-doc',
          audio: undefined,
        }),
        makeDocStory({
          id: 'doc-external-audio',
          slug: 'external-doc',
          audio: { asset: 'https://cdn.example.org/ext.mp3', durationMs: 60_000 },
        }),
      ],
      referenceYear: 2026,
      kinds: ['documentary'],
    });

    expect(episodes).toHaveLength(1);
    const ep = episodes[0]!;
    expect(ep.kind).toBe('documentary');
    expect(ep.guid).toBe('kinloom:podcast:story:doc-1:audio/sidney-doc.mp3');
    expect(ep.canonicalPath).toBe('/stories/sidney-homestead-doc');
    expect(ep.mediaKey).toBe('audio/sidney-doc.mp3');
    expect(ep.durationSeconds).toBe(95);
    expect(ep.author).toBe('Sidney Jones');
    expect(ep.title).not.toContain('Alex Garcia');
    expect(ep.description).not.toContain('Alex Garcia');
  });

  it('emits channel itunes:image, RSS image, and optional item itunes:image tags', () => {
    expect(buildPodcastArtworkUrl({ siteOrigin: 'https://archive.example.org/', token: 'v1.tok' })).toBe(
      'https://archive.example.org/api/podcast/artwork.png?token=v1.tok'
    );
    expect(buildPodcastArtworkUrl({ siteOrigin: 'https://archive.example.org' })).toBe(
      'https://archive.example.org/api/podcast/artwork.png'
    );

    const xml = serializePodcastFeedXml(
      [
        {
          guid: 'kinloom:podcast:story:doc-1:audio/doc.mp3',
          narrativeId: 'doc-1',
          narrativeSlug: 'homestead',
          kind: 'documentary',
          title: 'Homestead Documentary',
          description: 'A documentary story.',
          author: 'Sidney Jones',
          canonicalPath: '/stories/homestead',
          mediaKey: 'audio/doc.mp3',
          mimeType: 'audio/mpeg',
          sizeBytes: 0,
          durationSeconds: 120,
          pubDateIso: '2026-05-15T12:00:00.000Z',
          artworkUrl: 'https://archive.example.org/api/podcast/artwork.png?token=v1.tok',
        },
      ],
      {
        title: 'Test Family Archive Podcast',
        description: 'Narrated archive stories',
        siteOrigin: 'https://archive.example.org',
        selfFeedUrl: 'https://archive.example.org/api/podcast/feed.xml?token=v1.tok',
        artworkUrl: 'https://archive.example.org/api/podcast/artwork.png?token=v1.tok',
        buildDate: new Date('2026-06-01T12:00:00.000Z'),
        token: 'v1.tok',
      }
    );

    expect(xml).toContain(
      '    <itunes:image href="https://archive.example.org/api/podcast/artwork.png?token=v1.tok" />'
    );
    expect(xml).toContain('    <image>');
    expect(xml).toContain(
      '      <url>https://archive.example.org/api/podcast/artwork.png?token=v1.tok</url>'
    );
    expect(xml).toContain(
      '      <itunes:image href="https://archive.example.org/api/podcast/artwork.png?token=v1.tok" />'
    );
    expect(xml).toContain('<podcast:locked>yes</podcast:locked>');
    expect(xml).toContain('<itunes:block>yes</itunes:block>');
  });

  it('renders a 1400x1400 square podcast artwork SVG from brandkit options', () => {
    const svg = renderPodcastArtworkSvg({
      title: 'Alder Family Archive',
      subtitle: 'Narrated Biographies & Stories',
      surface: 'navy',
      accent: '#2F5245',
    });
    expect(svg).toContain(`viewBox="0 0 ${KINLOOM_PODCAST_ARTWORK_SIZE} ${KINLOOM_PODCAST_ARTWORK_SIZE}"`);
    expect(svg).toContain(`width="${KINLOOM_PODCAST_ARTWORK_SIZE}" height="${KINLOOM_PODCAST_ARTWORK_SIZE}"`);
    expect(svg).toContain('Alder Family');
    expect(svg).toContain('Archive');
    expect(svg).toContain('FAMILY ARCHIVE PODCAST');
  });

  it('excludes cutoff-living (is_living: false) and living-personName documentary stories and strips XML control chars', () => {
    const cutoffLiving = makePerson({
      id: 'p-cutoff',
      slug: 'jordan-cutoff',
      full_name: 'Jordan Cutoff',
      is_living: false,
      birth_edtf: '1991-03-12',
      death_edtf: '',
    });
    const episodes = extractPodcastEpisodes({
      people: [cutoffLiving],
      narratives: [],
      stories: [
        {
          schemaVersion: 1,
          id: 'doc-cutoff',
          slug: 'cutoff-doc',
          personId: 'p-cutoff',
          personName: 'Jordan Cutoff',
          title: 'Cutoff Doc',
          summary: 'Must be excluded by resolveEffectiveLiving.',
          publishedAt: '2026-05-15T12:00:00.000Z',
          author: 'Archive Desk',
          citations: [],
          format: 'documentary',
          aspectRatio: '16:9',
          audio: { asset: '/media/audio/cutoff.mp3', durationMs: 60_000 },
          beats: [
            {
              id: 'b-1',
              title: 'Beat',
              startMs: 0,
              durationMs: 60_000,
              narration: 'Beat',
              caption: 'Beat',
              citationIds: [],
            },
          ],
        },
        {
          schemaVersion: 1,
          id: 'doc-name-match',
          slug: 'name-match-doc',
          personId: 'unlisted-person-id',
          personName: 'Jordan Cutoff',
          title: 'Name Match Doc',
          summary: 'Must be excluded because personName matches living person.',
          publishedAt: '2026-05-15T12:00:00.000Z',
          author: 'Archive Desk',
          citations: [],
          format: 'documentary',
          aspectRatio: '16:9',
          audio: { asset: '/media/audio/name-match.mp3', durationMs: 60_000 },
          beats: [
            {
              id: 'b-1',
              title: 'Beat',
              startMs: 0,
              durationMs: 60_000,
              narration: 'Beat',
              caption: 'Beat',
              citationIds: [],
            },
          ],
        },
      ],
      referenceYear: 2026,
      kinds: ['documentary'],
    });
    expect(episodes).toHaveLength(0);

    const xml = serializePodcastFeedXml(
      [
        {
          guid: 'kinloom:podcast:n-xml:audio/xml.mp3',
          narrativeId: 'n-xml',
          narrativeSlug: 'xml-test',
          kind: 'documentary',
          title: 'Title with ]]> & \u0000\u0008<script>',
          description: 'Desc with ]]> & \u000b\u001f control chars',
          author: 'Sidney',
          canonicalPath: '/stories/xml-test',
          mediaKey: 'audio/xml.mp3',
          mimeType: 'audio/mpeg',
          sizeBytes: 100,
          durationSeconds: 30,
          pubDateIso: '2026-05-15T12:00:00.000Z',
        },
      ],
      {
        title: 'Test Feed',
        description: 'Desc',
        siteOrigin: 'https://archive.example.org',
        selfFeedUrl: 'https://archive.example.org/api/podcast/feed.xml',
        buildDate: new Date('2026-06-01T00:00:00.000Z'),
      }
    );
    expect(xml).toContain('Title with ]]&gt; &amp; &lt;script&gt;');
    expect(xml).not.toContain('\u0000');
    expect(xml).not.toContain('\u0008');
    expect(xml).not.toContain('\u000b');
    expect(xml).not.toContain(']]>');
  });
});
