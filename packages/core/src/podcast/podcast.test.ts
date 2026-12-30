import { describe, expect, it } from 'vitest';
import { KINLOOM_PODCAST_ARTWORK_SIZE, renderPodcastArtworkSvg } from '../brandkitSvg.js';
import type { Narrative, RawPerson } from '../schemas/entities.js';
import type { DocumentaryStory } from '../schemas/stories.js';
import {
  buildDocumentaryChapterRecords,
  buildDocumentaryWebVtt,
  buildNarrativePlainTextTranscript,
  extractPodcastChaptersAndTranscripts,
  formatWebVttTimestamp,
  serializePodcastChaptersJson,
} from './chaptersAndTranscripts.js';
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
  buildPodcastChaptersUrl,
  buildPodcastEnclosureUrl,
  buildPodcastEpisodeArtworkUrl,
  buildPodcastTranscriptUrl,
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

  it('emits default and custom <itunes:category> tags with optional nested subcategory', () => {
    const defaultXml = serializePodcastFeedXml([], {
      title: 'Family Archive Podcast',
      description: 'Narrated stories',
      siteOrigin: 'https://archive.example.org',
      selfFeedUrl: 'https://archive.example.org/api/podcast/feed.xml',
      buildDate: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(defaultXml).toContain('    <itunes:category text="History" />');

    const nestedXml = serializePodcastFeedXml([], {
      title: 'Family Archive Podcast',
      description: 'Narrated stories',
      siteOrigin: 'https://archive.example.org',
      selfFeedUrl: 'https://archive.example.org/api/podcast/feed.xml',
      buildDate: new Date('2026-06-01T00:00:00.000Z'),
      category: 'Society & Culture',
      subcategory: 'Personal Journals',
    });
    expect(nestedXml).toContain(
      '    <itunes:category text="Society &amp; Culture">\n      <itunes:category text="Personal Journals" />\n    </itunes:category>'
    );
  });

  it('extracts artworkMediaKey, hasChapters, and transcriptFormat and serializes Podcasting 2.0 tags', () => {
    const deceased = makePerson({
      id: 'p-deceased',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      is_living: false,
      birth_edtf: '1884-02-12',
      death_edtf: '1958-10-03',
      portrait_url: '/media/portraits/sidney.jpg',
    });
    const living = makePerson({
      id: 'p-living',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1992-06-18',
      death_edtf: '',
      portrait_url: '/media/portraits/alex.jpg',
    });

    const narrative = makeNarrative({
      id: 'n-bio',
      slug: 'sidney-bio',
      kind: 'biography',
      subject_person_id: 'p-deceased',
      person_ids: ['p-deceased'],
      title: 'Sidney Jones Bio',
      body_md: '## Early Years\nSidney Jones grew up with **Alex Garcia** in the valley.',
      updated_at: '2026-05-10T10:00:00.000Z',
      extensions: {
        narrative_audio: {
          file: '/media/audio/sidney.mp3',
          size_bytes: 1024,
        },
      },
    });

    const docWithBeatMedia: DocumentaryStory = {
      schemaVersion: 1,
      id: 'doc-1',
      slug: 'sidney-doc',
      personId: 'p-deceased',
      personName: 'Sidney Jones',
      title: 'Sidney Documentary',
      summary: 'Documentary summary.',
      publishedAt: '2026-05-15T12:00:00.000Z',
      citations: [],
      format: 'documentary',
      aspectRatio: '16:9',
      audio: { asset: '/media/audio/sidney-doc.mp3', durationMs: 65_000 },
      beats: [
        {
          id: 'b-1',
          title: 'Arrival with Alex Garcia',
          startMs: 0,
          durationMs: 25_000,
          narration: 'Sidney arrived with Alex Garcia in 1898.',
          caption: 'Arrival',
          media: { asset: '/media/photos/homestead-1898.jpg', alt: 'Homestead' },
          citationIds: [],
        },
        {
          id: 'b-2',
          title: 'Later Years',
          startMs: 25_000,
          durationMs: 40_000,
          narration: 'Later years on the farm.',
          caption: 'Farm',
          media: { asset: '/media/photos/farm-1920.jpg', alt: 'Farm' },
          citationIds: [],
        },
      ],
    };

    const docFallbackPortrait: DocumentaryStory = {
      ...docWithBeatMedia,
      id: 'doc-2',
      slug: 'sidney-doc-portrait',
      beats: [
        {
          id: 'b-1',
          title: 'Voice Only',
          startMs: 0,
          durationMs: 30_000,
          narration: 'Only audio narration.',
          caption: 'Audio',
          citationIds: [],
        },
      ],
    };

    const episodes = extractPodcastEpisodes({
      people: [deceased, living],
      narratives: [narrative],
      stories: [docWithBeatMedia, docFallbackPortrait],
      referenceYear: 2026,
    });

    const bioEp = episodes.find((e) => e.narrativeId === 'n-bio')!;
    expect(bioEp.artworkMediaKey).toBe('portraits/sidney.jpg');
    expect(bioEp.hasChapters).toBe(false);
    expect(bioEp.transcriptFormat).toBe('plain');

    const docEp1 = episodes.find((e) => e.narrativeId === 'doc-1')!;
    expect(docEp1.artworkMediaKey).toBe('photos/homestead-1898.jpg');
    expect(docEp1.hasChapters).toBe(true);
    expect(docEp1.transcriptFormat).toBe('vtt');

    const docEp2 = episodes.find((e) => e.narrativeId === 'doc-2')!;
    expect(docEp2.artworkMediaKey).toBe('portraits/sidney.jpg');
    expect(docEp2.hasChapters).toBe(true);
    expect(docEp2.transcriptFormat).toBe('vtt');

    expect(
      buildPodcastEpisodeArtworkUrl({
        siteOrigin: 'https://archive.example.org/',
        mediaKey: 'photos/homestead 1898.jpg',
        token: 'v1.tok',
      })
    ).toBe('https://archive.example.org/api/podcast/image/photos/homestead%201898.jpg?token=v1.tok');
    expect(
      buildPodcastEpisodeArtworkUrl({
        siteOrigin: 'https://archive.example.org',
        mediaKey: 'portraits/sidney.jpg',
      })
    ).toBe('https://archive.example.org/api/podcast/image/portraits/sidney.jpg');
    expect(
      buildPodcastChaptersUrl({
        siteOrigin: 'https://archive.example.org',
        episodeId: 'doc-1',
        token: 'v1.tok',
      })
    ).toBe('https://archive.example.org/api/podcast/chapters/doc-1.json?token=v1.tok');
    expect(
      buildPodcastChaptersUrl({
        siteOrigin: 'https://archive.example.org',
        episodeId: 'doc-1',
      })
    ).toBe('https://archive.example.org/api/podcast/chapters/doc-1.json');
    expect(
      buildPodcastTranscriptUrl({
        siteOrigin: 'https://archive.example.org',
        episodeId: 'doc-1',
        format: 'vtt',
        token: 'v1.tok',
      })
    ).toBe('https://archive.example.org/api/podcast/transcript/doc-1.vtt?token=v1.tok');
    expect(
      buildPodcastTranscriptUrl({
        siteOrigin: 'https://archive.example.org',
        episodeId: 'n-bio',
        format: 'plain',
      })
    ).toBe('https://archive.example.org/api/podcast/transcript/n-bio.txt');

    const xml = serializePodcastFeedXml([docEp1, bioEp], {
      title: 'Test Family Archive Podcast',
      description: 'Narrated stories',
      siteOrigin: 'https://archive.example.org',
      selfFeedUrl: 'https://archive.example.org/api/podcast/feed.xml?token=v1.tok',
      buildDate: new Date('2026-06-01T00:00:00.000Z'),
      token: 'v1.tok',
    });

    expect(xml).toContain(
      '      <itunes:image href="https://archive.example.org/api/podcast/image/photos/homestead-1898.jpg?token=v1.tok" />'
    );
    expect(xml).toContain(
      '      <podcast:chapters url="https://archive.example.org/api/podcast/chapters/doc-1.json?token=v1.tok" type="application/json+chapters" />'
    );
    expect(xml).toContain(
      '      <podcast:transcript url="https://archive.example.org/api/podcast/transcript/doc-1.vtt?token=v1.tok" type="text/vtt" />'
    );
    expect(xml).toContain(
      '      <itunes:image href="https://archive.example.org/api/podcast/image/portraits/sidney.jpg?token=v1.tok" />'
    );
    expect(xml).toContain(
      '      <podcast:transcript url="https://archive.example.org/api/podcast/transcript/n-bio.txt?token=v1.tok" type="text/plain" />'
    );
  });

  it('builds Podcasting 2.0 JSON Chapters v1.2.0, WebVTT cues, and plain-text transcripts with living-name scrubbing', () => {
    expect(formatWebVttTimestamp(0)).toBe('00:00:00.000');
    expect(formatWebVttTimestamp(15_450)).toBe('00:00:15.450');
    expect(formatWebVttTimestamp(3_725_008)).toBe('01:02:05.008');
    expect(formatWebVttTimestamp(-500)).toBe('00:00:00.000');
    expect(formatWebVttTimestamp(Number.NaN)).toBe('00:00:00.000');

    const deceased = makePerson({
      id: 'p-deceased',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      is_living: false,
    });
    const living = makePerson({
      id: 'p-living',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1992-06-18',
      death_edtf: '',
    });

    const story: DocumentaryStory = {
      schemaVersion: 1,
      id: 'doc-1',
      slug: 'sidney-doc',
      personId: 'p-deceased',
      personName: 'Sidney Jones',
      title: 'Sidney Documentary',
      summary: 'Summary.',
      citations: [],
      format: 'documentary',
      aspectRatio: '16:9',
      audio: { asset: '/media/audio/sidney-doc.mp3', durationMs: 45_500 },
      beats: [
        {
          id: 'b-2',
          title: 'Second Chapter',
          startMs: 15_500,
          durationMs: 30_000,
          narration: 'Arrow --> cue\n\nSecond paragraph.',
          caption: 'Second',
          citationIds: [],
        },
        {
          id: 'b-1',
          title: 'Opening with Alex Garcia',
          startMs: 0,
          durationMs: 15_500,
          narration: 'Remembered by Alex Garcia in 1898.',
          caption: 'First',
          media: { asset: '/media/photos/beat-1.jpg', alt: 'Beat 1' },
          citationIds: [],
        },
      ],
    };

    const livingStory: DocumentaryStory = {
      ...story,
      id: 'doc-living',
      slug: 'alex-doc',
      personId: 'p-living',
      personName: 'Alex Garcia',
      audio: { asset: '/media/audio/alex-doc.mp3', durationMs: 30_000 },
    };

    const narrative = makeNarrative({
      id: 'n-bio',
      slug: 'sidney-bio',
      kind: 'biography',
      subject_person_id: 'p-deceased',
      person_ids: ['p-deceased'],
      title: 'Sidney Bio',
      body_md: '# Heading\nPreserved by [Alex Garcia](/person/alex-garcia) for Sidney Jones.',
      extensions: {
        narrative_audio: { file: '/media/audio/sidney.mp3', size_bytes: 512 },
      },
    });

    const livingNarrative = makeNarrative({
      id: 'n-living',
      slug: 'alex-bio',
      kind: 'biography',
      subject_person_id: 'p-living',
      person_ids: ['p-living'],
      title: 'Alex Bio',
      body_md: 'Private living text.',
      extensions: {
        narrative_audio: { file: '/media/audio/alex.mp3', size_bytes: 512 },
      },
    });

    const extracted = extractPodcastChaptersAndTranscripts({
      people: [deceased, living],
      narratives: [narrative, livingNarrative],
      stories: [story, livingStory],
      referenceYear: 2026,
    });

    // Living episodes excluded fail-closed
    expect(extracted.chaptersByEpisodeId.has('doc-living')).toBe(false);
    expect(extracted.transcriptsByEpisodeId.has('doc-living')).toBe(false);
    expect(extracted.transcriptsByEpisodeId.has('n-living')).toBe(false);

    // Documentary chapters sorted, scrubbed, and serialized with caller token
    const chapters = extracted.chaptersByEpisodeId.get('doc-1')!;
    expect(chapters).toHaveLength(2);
    expect(chapters[0]?.startTime).toBe(0);
    expect(chapters[0]?.title).not.toContain('Alex Garcia');
    expect(chapters[0]?.imgMediaKey).toBe('photos/beat-1.jpg');
    expect(chapters[1]?.startTime).toBe(15.5);
    expect(chapters[1]?.imgMediaKey).toBeUndefined();

    const jsonDoc = serializePodcastChaptersJson(chapters, {
      siteOrigin: 'https://archive.example.org',
      token: 'v1.user-a',
    });
    expect(jsonDoc).toEqual({
      version: '1.2.0',
      chapters: [
        {
          startTime: 0,
          title: chapters[0]!.title,
          img: 'https://archive.example.org/api/podcast/image/photos/beat-1.jpg?token=v1.user-a',
        },
        {
          startTime: 15.5,
          title: 'Second Chapter',
        },
      ],
    });

    // Documentary WebVTT transcript
    const vtt = extracted.transcriptsByEpisodeId.get('doc-1')!;
    expect(vtt.format).toBe('vtt');
    expect(vtt.content).toMatch(/^WEBVTT\n\n/);
    expect(vtt.content).toContain('00:00:00.000 --> 00:00:15.500\n');
    expect(vtt.content).toContain('00:00:15.500 --> 00:00:45.500\nArrow -> cue\nSecond paragraph.');
    expect(vtt.content).not.toContain('Alex Garcia');

    // Narrative plain-text transcript
    const plain = extracted.transcriptsByEpisodeId.get('n-bio')!;
    expect(plain.format).toBe('plain');
    expect(plain.content).toContain('Sidney Jones');
    expect(plain.content).not.toContain('Alex Garcia');
    expect(plain.content).not.toContain('# Heading');

    // Direct helper checks with null livingPattern and empty inputs
    expect(buildDocumentaryChapterRecords(story, null)[0]?.title).toBe('Opening with Alex Garcia');
    expect(buildDocumentaryWebVtt(story, null)).toContain('Remembered by Alex Garcia in 1898.');
    expect(buildNarrativePlainTextTranscript(narrative, null)).toContain('Alex Garcia');
    expect(
      buildDocumentaryWebVtt(
        {
          ...story,
          beats: [{ ...story.beats[0]!, narration: '   ' }],
        },
        null
      )
    ).toBeNull();
    expect(buildNarrativePlainTextTranscript({ ...narrative, body_md: '   ' }, null)).toBeNull();

    // Negative/non-finite durations clamp end >= start in WebVTT and blank chapter titles fall back safely
    const malformedBeatStory: DocumentaryStory = {
      ...story,
      beats: [
        {
          id: 'b-bad',
          title: '   ',
          startMs: 10_000,
          durationMs: -5_000,
          narration: 'Clamped cue.',
          caption: 'Cap',
          citationIds: [],
        },
      ],
    };
    expect(buildDocumentaryChapterRecords(malformedBeatStory, null)[0]?.title).toBe('Chapter 1');
    expect(buildDocumentaryWebVtt(malformedBeatStory, null)).toContain(
      '00:00:10.000 --> 00:00:10.000\nClamped cue.'
    );
  });

  it('supports custom static URL builders in serializePodcastFeedXml and serializePodcastChaptersJson', () => {
    const xml = serializePodcastFeedXml(
      [
        {
          guid: 'kinloom:podcast:doc-1:audio/doc-1.mp3',
          narrativeId: 'doc-1',
          narrativeSlug: 'springfield-years',
          kind: 'documentary',
          title: 'Springfield Years',
          description: 'Narrated documentary.',
          author: 'Sidney Jones',
          canonicalPath: '/stories/springfield-years',
          mediaKey: 'audio/doc-1.mp3',
          mimeType: 'audio/mpeg',
          sizeBytes: 42000,
          durationSeconds: 125,
          pubDateIso: '2026-01-15T12:00:00.000Z',
          artworkMediaKey: 'photos/doc-cover.jpg',
          hasChapters: true,
          transcriptFormat: 'vtt',
        },
      ],
      {
        title: 'Alder Family Podcast',
        description: 'Narrated biographies and stories.',
        siteOrigin: 'https://archive.example.org/alder',
        selfFeedUrl: 'https://archive.example.org/alder/podcast.xml',
        artworkUrl: 'https://archive.example.org/alder/podcast/artwork.png',
        buildDate: new Date('2026-06-01T00:00:00.000Z'),
        urlBuilders: {
          buildEnclosureUrl: ({ siteOrigin, mediaKey }) => `${siteOrigin}/media/${mediaKey}`,
          buildEpisodeArtworkUrl: ({ siteOrigin, mediaKey }) => `${siteOrigin}/media/${mediaKey}`,
          buildChaptersUrl: ({ siteOrigin, episodeId }) =>
            `${siteOrigin}/podcast/chapters/${encodeURIComponent(episodeId)}.json`,
          buildTranscriptUrl: ({ siteOrigin, episodeId, format }) =>
            `${siteOrigin}/podcast/transcripts/${encodeURIComponent(episodeId)}.${format === 'vtt' ? 'vtt' : 'txt'}`,
        },
      }
    );

    expect(xml).toContain('<podcast:locked>yes</podcast:locked>');
    expect(xml).toContain('<itunes:block>yes</itunes:block>');
    expect(xml).toContain(
      '<atom:link href="https://archive.example.org/alder/podcast.xml" rel="self" type="application/rss+xml" />'
    );
    expect(xml).toContain(
      '<enclosure url="https://archive.example.org/alder/media/audio/doc-1.mp3" length="42000" type="audio/mpeg" />'
    );
    expect(xml).toContain(
      '<itunes:image href="https://archive.example.org/alder/media/photos/doc-cover.jpg" />'
    );
    expect(xml).toContain(
      '<podcast:chapters url="https://archive.example.org/alder/podcast/chapters/doc-1.json" type="application/json+chapters" />'
    );
    expect(xml).toContain(
      '<podcast:transcript url="https://archive.example.org/alder/podcast/transcripts/doc-1.vtt" type="text/vtt" />'
    );
    expect(xml).not.toContain('/api/podcast/');

    const chaptersDoc = serializePodcastChaptersJson(
      [{ startTime: 0, title: 'Opening', imgMediaKey: 'photos/beat-1.jpg' }],
      {
        siteOrigin: 'https://archive.example.org/alder',
        buildEpisodeArtworkUrl: ({ siteOrigin, mediaKey }) => `${siteOrigin}/media/${mediaKey}`,
      }
    );
    expect(chaptersDoc.chapters[0]?.img).toBe('https://archive.example.org/alder/media/photos/beat-1.jpg');
  });

  it('covers media key validation, audio metadata parsing, episode kind inference, description truncation, and documentary privacy guards', () => {
    // normalizePodcastMediaKey rejections
    for (const bad of [
      '',
      '   ',
      'http://example.com/a.mp3',
      'https://example.com/a.mp3',
      'data:audio/mpeg;base64,AAAA',
      '/sources/not-media.mp3',
      'audio\\bad.mp3',
      'audio/bad\0.mp3',
      'audio/../escape.mp3',
      'audio/./dot.mp3',
      'audio//empty.mp3',
    ]) {
      expect(normalizePodcastMediaKey(bad), bad).toBeNull();
    }
    expect(normalizePodcastMediaKey('media/audio/ep.mp3?v=1#t=2')).toBe('audio/ep.mp3');
    expect(resolveAudioMimeTypeFromPath('audio/clip.unknown')).toBe('audio/mpeg');
    expect(resolveAudioMimeTypeFromPath('audio/noext')).toBe('audio/mpeg');
    expect(resolveAudioMimeTypeFromPath('audio/clip.opus?x=1')).toBe('audio/opus');

    // readPodcastAudioMeta edge cases
    expect(readPodcastAudioMeta(undefined)).toBeNull();
    expect(
      readPodcastAudioMeta(
        makeNarrative({
          id: 'n-arr',
          slug: 'n-arr',
          title: 'Arr',
          extensions: { narrative_audio: ['not-obj'] },
        })
      )
    ).toBeNull();
    expect(
      readPodcastAudioMeta(
        makeNarrative({
          id: 'n-ws',
          slug: 'n-ws',
          title: 'Ws',
          extensions: { narrative_audio: { file: '   ' } },
        })
      )
    ).toBeNull();
    expect(
      readPodcastAudioMeta(
        makeNarrative({
          id: 'n-ext',
          slug: 'n-ext',
          title: 'Ext',
          extensions: { narrative_audio: { file: 'https://example.com/x.mp3' } },
        })
      )
    ).toBeNull();
    const metaFallbackMime = readPodcastAudioMeta(
      makeNarrative({
        id: 'n-ogg',
        slug: 'n-ogg',
        title: 'Ogg',
        extensions: {
          narrative_audio: {
            file: 'media/audio/note.ogg',
            mime_type: 'text/plain',
            size_bytes: -5,
            duration_seconds: -1,
            label: 'Oral Recording',
          },
        },
      })
    );
    expect(metaFallbackMime).toEqual({
      file: 'media/audio/note.ogg',
      mediaKey: 'audio/note.ogg',
      mimeType: 'audio/ogg',
      sizeBytes: 0,
      label: 'Oral Recording',
    });

    // resolvePodcastEpisodeKind defaults when kind is omitted
    expect(
      resolvePodcastEpisodeKind(makeNarrative({ id: 'n-k1', slug: 'k1', title: 'K1', kind: 'research_note' }))
    ).toBeNull();
    expect(
      resolvePodcastEpisodeKind(
        makeNarrative({
          id: 'n-k2',
          slug: 'k2',
          title: 'K2',
          kind: undefined,
          subject_person_id: 'p1',
          person_ids: [],
        })
      )
    ).toBe('biography');
    expect(
      resolvePodcastEpisodeKind(
        makeNarrative({ id: 'n-k3', slug: 'k3', title: 'K3', kind: undefined, person_ids: ['p1'] })
      )
    ).toBe('biography');
    expect(
      resolvePodcastEpisodeKind(
        makeNarrative({ id: 'n-k4', slug: 'k4', title: 'K4', kind: undefined, person_ids: ['p1', 'p2'] })
      )
    ).toBe('family_story');

    const deceased = makePerson({
      id: 'p-dec',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      portrait_url: '/media/portraits/sidney.jpg',
    });
    const living = makePerson({
      id: 'p-liv',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1994',
      death_edtf: '',
    });
    const longBody = 'Homestead chronicle '.repeat(70);

    const episodes = extractPodcastEpisodes({
      people: [deceased, living],
      narratives: [
        makeNarrative({
          id: 'n-long',
          slug: 'long-story',
          kind: 'family_story',
          person_ids: ['p-dec', 'p-other'],
          title: 'Long Family Story',
          summary: undefined,
          body_md: longBody,
          updated_at: 'not-a-date',
          extensions: { narrative_audio: { file: '/media/audio/long.mp3' } },
        }),
        makeNarrative({
          id: 'n-empty-body',
          slug: 'empty-body',
          kind: 'memoir',
          subject_person_id: 'p-dec',
          person_ids: ['p-dec'],
          title: 'Empty Body Memoir',
          summary: 'Short summary',
          body_md: '',
          updated_at: 'not-a-date',
          extensions: { narrative_audio: { file: '/media/audio/empty.mp3' } },
        }),
      ],
      stories: [
        // Non-documentary / invalid asset / living-linked stories excluded
        {
          schemaVersion: 1,
          aspectRatio: '16:9',
          citations: [],
          id: 's-bad-asset',
          slug: 'bad-asset',
          title: 'Bad Asset',
          summary: 'Summary',
          format: 'documentary',
          personId: 'p-dec',
          audio: { asset: 'https://external.example.com/a.mp3', durationMs: 5000 },
          beats: [],
        },
        {
          schemaVersion: 1,
          aspectRatio: '16:9',
          citations: [],
          id: 's-living-name',
          slug: 'living-name',
          title: 'Living Name Story',
          summary: 'Summary',
          format: 'documentary',
          personId: 'unknown-id',
          personName: 'Alex Garcia',
          audio: { asset: '/media/audio/s-liv.mp3', durationMs: 5000 },
          beats: [],
        },
        // Valid documentary with >1000-char summary, portrait fallback artwork, and empty beat narration
        {
          schemaVersion: 1,
          aspectRatio: '16:9',
          citations: [],
          id: 's-valid',
          slug: 'valid-doc',
          title: 'Sidney Jones & Alex Garcia Documentary',
          summary: `${'Archival summary '.repeat(75)} Alex Garcia`,
          format: 'documentary',
          personId: 'sidney-jones',
          author: 'Archive Desk',
          publishedAt: '2026-05-01T00:00:00Z',
          audio: { asset: '/media/audio/valid.mp3', durationMs: 0 },
          beats: [
            {
              id: 'b1',
              startMs: 0,
              durationMs: 2000,
              title: 'Beat 1',
              narration: '   ',
              caption: '',
              citationIds: [],
            },
          ],
        },
      ],
      referenceYear: 2026,
    });

    expect(episodes.map((e) => e.narrativeId)).toEqual(['s-valid', 'n-empty-body', 'n-long']);
    const longEp = episodes.find((e) => e.narrativeId === 'n-long');
    expect(longEp?.description.endsWith('…')).toBe(true);
    expect(longEp?.canonicalPath).toBe('/stories/long-story');
    const emptyBodyEp = episodes.find((e) => e.narrativeId === 'n-empty-body');
    expect(emptyBodyEp?.transcriptFormat).toBeNull();
    expect(emptyBodyEp?.artworkMediaKey).toBe('portraits/sidney.jpg');
    const docEp = episodes.find((e) => e.narrativeId === 's-valid');
    expect(docEp?.description.endsWith('…')).toBe(true);
    expect(docEp?.title).not.toContain('Alex Garcia');
    expect(docEp?.artworkMediaKey).toBe('portraits/sidney.jpg');
    expect(docEp?.durationSeconds).toBeNull();
    expect(docEp?.transcriptFormat).toBeNull();
  });
});
