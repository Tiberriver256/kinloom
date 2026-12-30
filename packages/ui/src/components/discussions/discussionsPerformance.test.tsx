/** @vitest-environment jsdom */
import type { ArchiveBundle, DiscussionThread, KinloomSiteConfig } from '@kinloom/core';
import { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const coreSpies = vi.hoisted(() => ({
  reanchorTextQuote: vi.fn(),
  createNormalizedTextIndex: vi.fn(),
  renderInlineMarkdownNodes: vi.fn(),
}));

vi.mock('@kinloom/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@kinloom/core')>();
  return {
    ...actual,
    createNormalizedTextIndex: (input: string) => {
      coreSpies.createNormalizedTextIndex(input);
      return actual.createNormalizedTextIndex(input);
    },
    reanchorTextQuote: (
      fullText: string,
      anchor: Parameters<typeof actual.reanchorTextQuote>[1],
      currentRevisionId?: number,
      normalizedFullText?: Parameters<typeof actual.reanchorTextQuote>[3]
    ) => {
      coreSpies.reanchorTextQuote(fullText, anchor, currentRevisionId, normalizedFullText);
      return actual.reanchorTextQuote(fullText, anchor, currentRevisionId, normalizedFullText);
    },
  };
});

vi.mock('../markdown/archivalInlineRenderer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../markdown/archivalInlineRenderer.js')>();
  return {
    ...actual,
    renderInlineMarkdownNodes: (...args: Parameters<typeof actual.renderInlineMarkdownNodes>) => {
      coreSpies.renderInlineMarkdownNodes(...args);
      return actual.renderInlineMarkdownNodes(...args);
    },
  };
});

import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { createUnavailableDiscussionsClient } from '../../adapters/discussionsClient.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type { DiscussionsClient } from '../../lib/discussionModel.js';
import { ArchivalMarkdown } from '../ArchivalMarkdown.js';
import {
  AnnotatedTextRegion,
  DiscussionMarginRail,
  DiscussionModeProvider,
  LightboxRegionAnnotator,
  useOptionalAnnotatedField,
  useOptionalDiscussionMode,
} from './index.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_PERF_TEST',
  },
});

const TEST_BUNDLE: ArchiveBundle = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'private',
  people: [
    {
      id: 'per_clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1882',
      death_edtf: '1964',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: null,
      thumb_url: null,
    },
  ],
  places: [
    {
      id: 'plc_cedar',
      slug: 'cedar-falls',
      name: 'Cedar Falls',
      full_name: 'Cedar Falls, Iowa',
      place_type: 'town',
      lat: 42.5,
      lng: -92.4,
      parent_id: null,
    },
  ],
  events: [],
  sources: [],
  narratives: [],
  media: [
    {
      id: 'med_porch',
      kind: 'family_photo',
      file: '/media/alder-porch.jpg',
      caption: 'Alder family porch portrait, 1908',
      date_edtf: '1908',
      person_ids: ['per_clara'],
    },
  ],
  kinship: [],
}).bundle;

const BIO_MARKDOWN =
  'Clara Alder taught **piano** in [[place:plc_cedar]] during the autumn of 1906. She organized recitals for local families and recorded timber deliveries in the ledger.';
const BIO_PLAIN =
  'Clara Alder taught piano in Cedar Falls during the autumn of 1906. She organized recitals for local families and recorded timber deliveries in the ledger.';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  coreSpies.reanchorTextQuote.mockClear();
  coreSpies.createNormalizedTextIndex.mockClear();
  coreSpies.renderInlineMarkdownNodes.mockClear();
});

function makeThread(
  id: string,
  anchor: DiscussionThread['anchor'],
  kind: DiscussionThread['thread_kind'] = 'comment'
): DiscussionThread {
  return {
    thread_id: id,
    entity_type: 'person',
    entity_id: 'per_clara',
    revision_id: 5,
    anchor_kind: anchor.kind,
    anchor,
    thread_kind: kind,
    status: 'open',
    author_key: 'usr_sidney',
    author_name: 'Sidney Jones',
    notify_on_complete: false,
    claimed_by_name: null,
    resolution_summary: null,
    linked_sources: [],
    completion_email_sent_at: null,
    created_at: '2026-06-15T12:00:00Z',
    updated_at: '2026-06-15T12:00:00Z',
    completed_at: null,
    comments: [
      {
        comment_id: `cmt_${id}`,
        thread_id: id,
        author_key: 'usr_sidney',
        author_name: 'Sidney Jones',
        author_role: 'viewer',
        body_md: `Comment body for ${id}`,
        is_resolution: false,
        created_at: '2026-06-15T12:00:00Z',
        edited_at: null,
        deleted_at: null,
      },
    ],
  };
}

function makeFakeClient(threads: readonly DiscussionThread[]): DiscussionsClient {
  return {
    ...createUnavailableDiscussionsClient(),
    isAvailable: true,
    listDiscussions: vi.fn(async () => ({
      entity_type: 'person' as const,
      entity_id: 'per_clara',
      current_revision_id: 7,
      entity_revisions: {},
      threads: [...threads],
    })),
  };
}

const DiscussionConsumerSpy: React.FC<{ readonly onRender: () => void }> = ({ onRender }) => {
  useOptionalDiscussionMode();
  useEffect(() => {
    onRender();
  });
  return null;
};

const AnnotatedFieldConsumerSpy: React.FC<{ readonly onRender: () => void }> = ({ onRender }) => {
  useOptionalAnnotatedField();
  useEffect(() => {
    onRender();
  });
  return null;
};

const DiscussionModeTestHarness: React.FC = () => {
  const ctx = useOptionalDiscussionMode();
  if (!ctx || !ctx.isAvailable) {
    return null;
  }
  return (
    <div>
      <span>{`${ctx.counts.commentCount} family comments`}</span>
      <button type="button" aria-pressed={ctx.isDiscussionMode} onClick={ctx.toggleDiscussionMode}>
        {ctx.isDiscussionMode ? 'Exit Discussion Mode' : 'Turn on Discussion Mode'}
      </button>
    </div>
  );
};

const SCALED_FIELD_IDS: readonly string[] = Array.from({ length: 30 }, (_, n) => `nar_${n}`);

interface ScaledEntityHarnessState {
  readonly entityId: string;
  readonly unanchoredTick: number;
  readonly anchoredTick: number;
}

const ScaledEntityHarness: React.FC<{
  readonly onBindSetter: (setter: React.Dispatch<React.SetStateAction<ScaledEntityHarnessState>>) => void;
}> = ({ onBindSetter }) => {
  const [state, setState] = useState<ScaledEntityHarnessState>({
    entityId: 'per_clara',
    unanchoredTick: 0,
    anchoredTick: 0,
  });
  useEffect(() => {
    onBindSetter(setState);
  }, [onBindSetter]);
  return (
    <DiscussionModeProvider entityType="person" entityId={state.entityId} fallbackRevisionId={7}>
      {SCALED_FIELD_IDS.map((fieldId) => (
        <AnnotatedTextRegion
          key={`${state.entityId}-${fieldId}`}
          field={`narrative.${fieldId}`}
          text={
            fieldId === 'nar_0' || fieldId === 'nar_1'
              ? `${BIO_PLAIN} [a${state.anchoredTick}]`
              : `Unanchored section ${fieldId} tick ${state.unanchoredTick}.`
          }
          sectionLabel={`Section ${fieldId}`}
        />
      ))}
    </DiscussionModeProvider>
  );
};

describe('Discussion Mode performance regressions', () => {
  it('skips reanchorTextQuote in Reading Mode, caches normalized text once per field, and isolates hover re-renders', async () => {
    const exactThread = makeThread('thr_exact', {
      kind: 'text_quote',
      field: 'narrative.nar_bio',
      exact: 'taught piano in Cedar Falls',
      prefix: 'Clara Alder ',
      suffix: ' during the autumn',
      revision_id: 7,
    });
    const fallbackThread1 = makeThread('thr_fb_1', {
      kind: 'text_quote',
      field: 'narrative.nar_bio',
      exact: 'ORGANIZED  RECITALS  FOR  LOCAL',
      prefix: 'She ',
      suffix: ' families',
      revision_id: 5,
    });
    const fallbackThread2 = makeThread('thr_fb_2', {
      kind: 'text_quote',
      field: 'narrative.nar_bio',
      exact: 'TIMBER  DELIVERIES  IN  THE  LEDGER',
      prefix: 'recorded ',
      suffix: '.',
      revision_id: 5,
    });
    const outdatedThread = makeThread('thr_outdated', {
      kind: 'text_quote',
      field: 'narrative.nar_bio',
      exact: 'nonexistent deleted biography clause',
      prefix: '',
      suffix: '',
      revision_id: 2,
    });
    const photoThread = makeThread('thr_photo', {
      kind: 'media_region',
      media_id: 'med_porch',
      x: 0.1,
      y: 0.2,
      w: 0.3,
      h: 0.3,
      revision_id: 7,
    });

    const client = makeFakeClient([
      exactThread,
      fallbackThread1,
      fallbackThread2,
      outdatedThread,
      photoThread,
    ]);
    const placesById = new Map(TEST_BUNDLE.places.map((p) => [p.id, p]));

    let discussionConsumerRenders = 0;
    let annotatedFieldConsumerRenders = 0;

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/clara-alder']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} discussionsClient={client}>
            <Routes>
              <Route
                path="/person/:slug"
                element={
                  <DiscussionModeProvider entityType="person" entityId="per_clara" fallbackRevisionId={7}>
                    <DiscussionConsumerSpy
                      onRender={() => {
                        discussionConsumerRenders += 1;
                      }}
                    />
                    <DiscussionModeTestHarness />
                    <AnnotatedTextRegion field="narrative.nar_bio" text={BIO_PLAIN} sectionLabel="Biography">
                      <AnnotatedFieldConsumerSpy
                        onRender={() => {
                          annotatedFieldConsumerRenders += 1;
                        }}
                      />
                      <ArchivalMarkdown markdown={BIO_MARKDOWN} placesById={placesById} />
                    </AnnotatedTextRegion>
                    <DiscussionMarginRail />
                    <LightboxRegionAnnotator
                      mediaId="med_porch"
                      isDrawing={false}
                      draftRegion={null}
                      onFinishDrawing={() => {}}
                    />
                  </DiscussionModeProvider>
                }
              />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 40));
    });

    // 1. In default Reading Mode, zero reanchorTextQuote calls run while the harness shows accurate counts
    expect(coreSpies.reanchorTextQuote).toHaveBeenCalledTimes(0);
    expect(coreSpies.createNormalizedTextIndex).toHaveBeenCalledTimes(0);
    expect(container.textContent).toContain('5 family comments');

    // 2. Turn on Discussion Mode: resolves all anchors and normalizes canonical field text at most once
    const toggleBtn = container.querySelector<HTMLButtonElement>('button[aria-pressed="false"]');
    expect(toggleBtn).not.toBeNull();
    await act(async () => {
      toggleBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(coreSpies.reanchorTextQuote).toHaveBeenCalledTimes(4);
    const canonicalNormalizeCalls = coreSpies.createNormalizedTextIndex.mock.calls.filter(
      ([arg]) => arg === BIO_PLAIN
    );
    expect(canonicalNormalizeCalls).toHaveLength(1);

    // All three anchored text threads produce highlights (including entity mention mark for Cedar Falls)
    const exactMarks = container.querySelectorAll<HTMLElement>('mark[data-discussion-thread-id="thr_exact"]');
    expect(exactMarks.length).toBeGreaterThan(0);
    expect(container.querySelector('mark[data-discussion-thread-id="thr_fb_1"]')).not.toBeNull();
    expect(container.querySelector('mark[data-discussion-thread-id="thr_fb_2"]')).not.toBeNull();

    // 3. Hovering highlight mark, margin card, and lightbox pin toggles active attributes with zero parent re-renders
    const inlineRenderCallsBeforeHover = coreSpies.renderInlineMarkdownNodes.mock.calls.length;
    const discussionRendersBeforeHover = discussionConsumerRenders;
    const annotatedFieldRendersBeforeHover = annotatedFieldConsumerRenders;

    const markBtn = container.querySelector<HTMLButtonElement>(
      'mark[data-discussion-thread-id="thr_exact"] button'
    );
    expect(markBtn).not.toBeNull();

    await act(async () => {
      markBtn?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    for (const mark of exactMarks) {
      expect(mark.getAttribute('data-discussion-active')).toBe('true');
      expect(mark.className).toContain('discussion-mark-active');
    }

    await act(async () => {
      markBtn?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    for (const mark of exactMarks) {
      expect(mark.getAttribute('data-discussion-active')).toBe('false');
    }

    // Hover margin card for fallback thread 1
    const fbCardBtn = container.querySelector<HTMLButtonElement>('#discussion-thread-thr_fb_1 button');
    expect(fbCardBtn).not.toBeNull();
    await act(async () => {
      fbCardBtn?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const fbMark = container.querySelector<HTMLElement>('mark[data-discussion-thread-id="thr_fb_1"]');
    expect(fbMark?.getAttribute('data-discussion-active')).toBe('true');
    await act(async () => {
      fbCardBtn?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(fbMark?.getAttribute('data-discussion-active')).toBe('false');

    // Hover lightbox photo pin
    const photoBox = container.querySelector<HTMLElement>('[data-region-thread-id="thr_photo"]');
    const photoPin = photoBox?.querySelector<HTMLButtonElement>('button');
    expect(photoPin).not.toBeNull();
    await act(async () => {
      photoPin?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(photoBox?.getAttribute('data-region-active')).toBe('true');
    expect(photoBox?.className).toContain('lightbox-region-box-active');
    await act(async () => {
      photoPin?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(photoBox?.getAttribute('data-region-active')).toBe('false');

    // Zero re-renders of ArchivalMarkdown, AnnotatedFieldContext consumers, or DiscussionModeContext consumers
    expect(coreSpies.renderInlineMarkdownNodes.mock.calls.length).toBe(inlineRenderCallsBeforeHover);
    expect(discussionConsumerRenders).toBe(discussionRendersBeforeHover);
    expect(annotatedFieldConsumerRenders).toBe(annotatedFieldRendersBeforeHover);
  });

  it('preserves deep links (narrative text_quote + media_region lightbox handoff) and refreshes normalized highlights after text edits', async () => {
    const narrativeThread: DiscussionThread = {
      ...makeThread('thr_nar_deep', {
        kind: 'text_quote',
        field: 'body_md',
        exact: 'ORGANIZED  RECITALS  FOR  LOCAL',
        prefix: 'She ',
        suffix: ' families',
        revision_id: 5,
      }),
      entity_type: 'narrative',
      entity_id: 'nar_bio',
    };
    const photoThread = makeThread('thr_photo_deep', {
      kind: 'media_region',
      media_id: 'med_porch',
      x: 0.1,
      y: 0.2,
      w: 0.3,
      h: 0.3,
      revision_id: 7,
    });

    const client = makeFakeClient([narrativeThread, photoThread]);
    const onOpenMediaRegion = vi.fn();

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    const renderDeepLink = (initialEntry: string, bioText: string) => (
      <MemoryRouter initialEntries={[initialEntry]}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} discussionsClient={client}>
          <Routes>
            <Route
              path="/person/:slug"
              element={
                <DiscussionModeProvider
                  entityType="person"
                  entityId="per_clara"
                  fallbackRevisionId={7}
                  onOpenMediaRegion={onOpenMediaRegion}
                >
                  <DiscussionModeTestHarness />
                  <AnnotatedTextRegion field="narrative.nar_bio" text={bioText} sectionLabel="Biography" />
                  <DiscussionMarginRail />
                </DiscussionModeProvider>
              }
            />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    // 1. Direct deep link to narrative-attached thread anchors immediately on load
    await act(async () => {
      root.render(renderDeepLink('/person/clara-alder?discussion=1&thread=thr_nar_deep', BIO_PLAIN));
      await new Promise((r) => setTimeout(r, 40));
    });
    const deepMark = container.querySelector<HTMLElement>('mark[data-discussion-thread-id="thr_nar_deep"]');
    expect(deepMark).not.toBeNull();
    expect(deepMark?.getAttribute('data-discussion-active')).toBe('true');

    // 2. Toggle OFF -> edit text removing quoted clause -> toggle ON must NOT serve stale cached normalized text
    const offBtn = container.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    expect(offBtn).not.toBeNull();
    await act(async () => {
      offBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const editedBio = 'Clara Alder taught piano in Cedar Falls during the autumn of 1906.';
    await act(async () => {
      root.render(renderDeepLink('/person/clara-alder?discussion=1&thread=thr_nar_deep', editedBio));
      await new Promise((r) => setTimeout(r, 20));
    });
    const onBtn = container.querySelector<HTMLButtonElement>('button[aria-pressed="false"]');
    expect(onBtn).not.toBeNull();
    await act(async () => {
      onBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.querySelector('mark[data-discussion-thread-id="thr_nar_deep"]')).toBeNull();
    expect(container.textContent).toContain('Quoted text changed since Rev #7 (1)');

    // 3. Direct deep link to media_region thread triggers lightbox handoff callback
    const photoContainer = document.createElement('div');
    document.body.append(photoContainer);
    const photoRoot = createRoot(photoContainer);
    cleanups.push(() => {
      act(() => photoRoot.unmount());
      photoContainer.remove();
    });
    await act(async () => {
      photoRoot.render(renderDeepLink('/person/clara-alder?discussion=1&thread=thr_photo_deep', BIO_PLAIN));
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(onOpenMediaRegion).toHaveBeenCalledTimes(1);
    expect(onOpenMediaRegion).toHaveBeenCalledWith('med_porch');
  });

  it('batches 30 field registrations without redundant re-anchoring, skips unanchored field updates, and avoids stale re-anchoring on entity switch', async () => {
    const entityAThreads = [
      makeThread('thr_a_1', {
        kind: 'text_quote',
        field: 'narrative.nar_0',
        exact: 'taught piano in Cedar Falls',
        prefix: 'Clara Alder ',
        suffix: ' during the autumn',
        revision_id: 7,
      }),
      makeThread('thr_a_2', {
        kind: 'text_quote',
        field: 'narrative.nar_1',
        exact: 'ORGANIZED  RECITALS  FOR  LOCAL',
        prefix: 'She ',
        suffix: ' families',
        revision_id: 5,
      }),
    ];
    const entityBThreads = [
      {
        ...makeThread('thr_b_1', {
          kind: 'text_quote',
          field: 'narrative.nar_0',
          exact: 'recorded timber deliveries in the ledger',
          prefix: 'and ',
          suffix: '.',
          revision_id: 9,
        }),
        entity_id: 'per_thomas',
      },
    ];

    const client: DiscussionsClient = {
      ...createUnavailableDiscussionsClient(),
      isAvailable: true,
      listDiscussions: vi.fn(async (_type, entityId) => ({
        entity_type: 'person' as const,
        entity_id: entityId,
        current_revision_id: entityId === 'per_clara' ? 7 : 9,
        entity_revisions: {},
        threads: entityId === 'per_clara' ? entityAThreads : entityBThreads,
      })),
    };

    let setHarnessState!: React.Dispatch<React.SetStateAction<ScaledEntityHarnessState>>;

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} discussionsClient={client}>
            <Routes>
              <Route
                path="/person/:slug"
                element={
                  <ScaledEntityHarness
                    onBindSetter={(setter) => {
                      setHarnessState = setter;
                    }}
                  />
                }
              />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container.querySelector('mark[data-discussion-thread-id="thr_a_1"]')).not.toBeNull();
    expect(container.querySelector('mark[data-discussion-thread-id="thr_a_2"]')).not.toBeNull();
    expect(coreSpies.reanchorTextQuote).toHaveBeenCalledTimes(2);

    coreSpies.reanchorTextQuote.mockClear();
    await act(async () => {
      setHarnessState((prev) => ({ ...prev, unanchoredTick: 1 }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(coreSpies.reanchorTextQuote).toHaveBeenCalledTimes(0);

    await act(async () => {
      setHarnessState((prev) => ({ ...prev, anchoredTick: 1 }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(coreSpies.reanchorTextQuote).toHaveBeenCalledTimes(2);

    coreSpies.reanchorTextQuote.mockClear();
    await act(async () => {
      setHarnessState({ entityId: 'per_thomas', unanchoredTick: 0, anchoredTick: 0 });
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.querySelector('mark[data-discussion-thread-id="thr_b_1"]')).not.toBeNull();
    expect(container.querySelector('mark[data-discussion-thread-id="thr_a_1"]')).toBeNull();
    expect(coreSpies.reanchorTextQuote).toHaveBeenCalledTimes(1);
  });
});
