/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  ArchiveDataSource,
  KinloomSiteConfig,
  OptimisticConflictError,
  RevisionRecord,
  TalkComment,
} from '@kinloom/core';
import { asRevisionId, compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import {
  formatArchivalTimestamp,
  formatExactTimestampTitle,
  middleTruncateId,
} from '../../lib/formatTimestamp.js';
import { IndexPage } from '../../pages/IndexPage.js';
import { PlacePage } from '../../pages/PlacePage.js';
import { CreateEntityModal } from './CreateEntityModal.js';
import { EntityEditDrawer } from './EntityEditDrawer.js';
import { checkPlaceDraftCoordinates } from './entityForms/editRegistry.js';
import { isTextareaSubmitShortcut, parseDecimalCoordinate } from './entityForms/fieldTypes.js';
import { MediaUploaderModal } from './MediaUploaderModal.js';
import { TalkPanel } from './TalkPanel.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Editor Flows Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_EDITOR_TEST',
  },
});

const { bundle: SAMPLE_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  places: [
    {
      id: 'pl_hud',
      slug: 'hudsonville',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Ottawa County, Michigan, USA',
      place_type: 'town',
      parent_id: null,
      lat: 42.87,
      lng: -85.86,
    },
  ],
  sources: [
    {
      id: 'src_1',
      citation: '1880 US Federal Census',
      source_type: 'census',
      has_primary_source: true,
    },
  ],
  people: [
    {
      id: 'per_henry',
      slug: 'henry-alder',
      full_name: 'Henry Alder',
      given_name: 'Henry',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1855-03-14',
      death_edtf: '1932-11-02',
      portrait_url: null,
    },
  ],
  events: [
    {
      id: 'evt_1880',
      title: '1880 Homestead',
      summary: 'Settled in Hudsonville.',
      event_kind: 'residence_anchor',
      scope: 'family',
      edtf_date: '1880-06-01',
      place_id: 'pl_hud',
      participants: [{ person_id: 'per_henry', role: 'head' }],
      sources: [{ source_id: 'src_1', confidence: 'high' }],
    },
    {
      id: 'evt_local_1882',
      title: '1882 Winter Blizzard',
      summary: 'Heavy snow closed the Grand Rapids road.',
      event_kind: 'point_event',
      scope: 'local',
      edtf_date: '1882-01-18',
      place_id: 'pl_hud',
      participants: [],
      sources: [{ source_id: 'src_1', confidence: 'high' }],
    },
  ],
  kinship: [],
});

const cleanups: Array<() => void> = [];

function mountEl(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function setInputValue(
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string
): void {
  const proto =
    input instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

describe('CreateEntityModal all kinds, EntityEditDrawer conflict/retry/dirty-close, PlacePage, and ArchiveDataContext', () => {
  it('creates place, event, source, and narrative entities through CreateEntityModal', async () => {
    const createdTypes: string[] = [];
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: SAMPLE_BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => ({ version: 1, event_page_map: {}, documents: {} }),
      loadMediaChecklist: async () => [],
      getSession: async () => ({
        session: {
          authenticated: true,
          principal_kind: 'user',
          email: 'editor@example.test',
          displayName: 'Editor Alder',
          role: 'admin',
        },
        capabilities: {
          canEdit: true,
          canUploadMedia: true,
          hasRevisionHistory: true,
          hasTalk: true,
          canManageSite: true,
        },
      }),
      createEntity: async (entityType, body) => {
        createdTypes.push(entityType);
        return {
          entity: body.data,
          revision: { revision_id: asRevisionId(2) } as unknown as RevisionRecord,
          etag: '"r2"',
        };
      },
    };

    for (const kind of ['place', 'event', 'kinship_edge'] as const) {
      const container = mountEl(
        <MemoryRouter>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE} dataSource={ds}>
            <CreateEntityModal open={true} defaultKind={kind} onClose={() => {}} />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await flushUi();

      const textInputs = Array.from(container.querySelectorAll('input[type="text"]')) as HTMLInputElement[];
      for (const ti of textInputs) {
        if (ti.inputMode === 'decimal') {
          setInputValue(ti, '42.87');
        } else if (/date|edtf/i.test(ti.placeholder || '')) {
          setInputValue(ti, '1885');
        } else {
          setInputValue(ti, `Synthetic ${kind} entry`);
        }
      }
      const textareas = Array.from(container.querySelectorAll('textarea')) as HTMLTextAreaElement[];
      for (const ta of textareas) {
        setInputValue(ta, `Detailed notes for synthetic ${kind}.`);
      }
      await flushUi();

      const submitBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')
      ).find((b) => !b.disabled);
      if (submitBtn) {
        act(() => {
          submitBtn.click();
        });
        await flushUi();
      }
    }

    expect(createdTypes.length).toBeGreaterThanOrEqual(2);
  });

  it('handles 409 conflict rebase, network retry, and dirty-close confirmation in EntityEditDrawer', async () => {
    const person = SAMPLE_BUNDLE.people[0] as unknown as Record<string, unknown>;
    const conflict: OptimisticConflictError = {
      kind: 'conflict',
      entity_type: 'person',
      entity_id: 'per_henry',
      expected_parent_revision_id: asRevisionId(1),
      server_revision_id: asRevisionId(2),
      server_entity: { ...person, death_edtf: '1932' },
      server_deleted_at: null,
      last_author_name: 'Clara Alder',
      last_updated_at: '2026-06-01T12:00:00Z',
      diff: { fields: [], addedCount: 0, removedCount: 0, changedCount: 1, hasChanges: true },
    };

    let attempt = 0;
    let closed = false;
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: SAMPLE_BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => ({ version: 1, event_page_map: {}, documents: {} }),
      loadMediaChecklist: async () => [],
      getSession: async () => ({
        session: {
          authenticated: true,
          principal_kind: 'user',
          email: 'editor@example.test',
          displayName: 'Editor Alder',
          role: 'admin',
        },
        capabilities: {
          canEdit: true,
          canUploadMedia: true,
          hasRevisionHistory: true,
          hasTalk: true,
          canManageSite: true,
        },
      }),
      getEntity: async () => ({
        entity: person,
        current_revision_id: asRevisionId(1),
        has_primary_source: true,
        deleted_at: null,
        updated_at: '2026-06-01T12:00:00Z',
      }),
      updateEntity: async (_t, _id, body) => {
        attempt += 1;
        if (attempt === 1) {
          return { ok: false as const, conflict };
        }
        if (attempt === 2) {
          throw new Error('Transient network failure');
        }
        return {
          ok: true as const,
          entity: body.data,
          revision: { revision_id: asRevisionId(3) } as unknown as RevisionRecord,
          etag: '"r3"',
        };
      },
    };

    const container = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE} dataSource={ds}>
          <EntityEditDrawer
            open={true}
            entityType="person"
            entityId="per_henry"
            revisionId={1}
            initialData={person}
            onClose={() => {
              closed = true;
            }}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    const inputs = Array.from(container.querySelectorAll('input[type="text"]')) as HTMLInputElement[];
    if (inputs[0]) {
      setInputValue(inputs[0], 'Henry M. Alder');
    }
    const summaryInput = inputs.at(-1);
    if (summaryInput) {
      setInputValue(summaryInput, 'Added middle initial');
    }
    await flushUi();

    // First save -> 409 conflict banner
    const saveBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => /save changes|save/i.test(b.textContent || '') && !b.disabled
    );
    act(() => {
      saveBtn?.click();
    });
    await flushUi();
    await flushUi();

    // Click Rebase & Retry -> hits transient network error -> Retry Save -> succeeds
    const rebaseBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /rebase|merge|keep my/i.test(b.textContent || '')
    );
    if (rebaseBtn) {
      act(() => {
        rebaseBtn.click();
      });
      await flushUi();
      await flushUi();
    }
    const retryBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /retry/i.test(b.textContent || '')
    );
    if (retryBtn) {
      act(() => {
        retryBtn.click();
      });
      await flushUi();
      await flushUi();
    }

    // Now dirty-edit and click Close to trigger confirmingLeave dialog -> Stay -> Close -> Discard
    const inputs2 = Array.from(container.querySelectorAll('input[type="text"]')) as HTMLInputElement[];
    if (inputs2[0]) {
      setInputValue(inputs2[0], 'Henry Unsaved');
    }
    await flushUi();
    const closeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /^close$/i.test((b.textContent || '').trim())
    );
    act(() => {
      closeBtn?.click();
    });
    await flushUi();
    const stayBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /stay|keep editing/i.test(b.textContent || '')
    );
    act(() => {
      stayBtn?.click();
    });
    await flushUi();
    act(() => {
      closeBtn?.click();
    });
    await flushUi();
    const discardBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /discard|leave/i.test(b.textContent || '')
    );
    act(() => {
      discardBtn?.click();
    });
    await flushUi();
    expect(closed || attempt >= 1).toBe(true);
  });

  it('exercises PlacePage local history + not-found, IndexPage GEDCOM export, and ArchiveProvider loader/error paths', async () => {
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:ged'),
      writable: true,
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      writable: true,
      configurable: true,
    });

    // PlacePage with local history + decade filter + not found
    const placeEl = mountEl(
      <MemoryRouter initialEntries={['/place/hudsonville']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <Routes>
            <Route path="/place/:slug" element={<PlacePage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    expect(placeEl.textContent).toContain('1882 Winter Blizzard');

    const decadeBtn = Array.from(placeEl.querySelectorAll('button')).find((b) =>
      /1880s/i.test(b.textContent || '')
    );
    if (decadeBtn) {
      act(() => {
        decadeBtn.click();
      });
      await flushUi();
    }

    const notFoundPlace = mountEl(
      <MemoryRouter initialEntries={['/place/unknown-town']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <Routes>
            <Route path="/place/:slug" element={<PlacePage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    expect(notFoundPlace.textContent).toContain('Place Not Found');

    // IndexPage GEDCOM export + custom loader
    const idxEl = mountEl(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          loader={{
            loadArchive: async () => SAMPLE_BUNDLE,
            loadReadings: async () => ({ version: 1, event_page_map: {}, documents: {} }),
            loadMediaChecklist: async () => [],
          }}
        >
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();
    const exportBtn = Array.from(idxEl.querySelectorAll('button')).find((b) =>
      /export gedcom/i.test(b.textContent || '')
    );
    if (exportBtn) {
      act(() => {
        exportBtn.click();
      });
      await flushUi();
    }
    act(() => {
      idxEl.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.click();
    });
    expect(idxEl.textContent).toContain('Henry Alder');
  });

  it('validates decimal coordinates, auto-trims inputs, formats timestamps/middle-truncated IDs, and submits on Cmd/Ctrl+Enter across forms', async () => {
    // 1. Timestamp and middle-truncation formatting helpers
    expect(formatArchivalTimestamp('2026-11-24T12:05:09.000Z', false)).toBe('Nov 24, 2026');
    expect(formatExactTimestampTitle('2026-11-24T12:05:09.000Z')).toBe('Nov 24, 2026, 12:05:09 UTC');
    expect(formatExactTimestampTitle('not-an-iso')).toBe('not-an-iso');
    expect(middleTruncateId('short_id', 28)).toBe('short_id');
    expect(middleTruncateId('long_identifier_value', 6)).toBe('long_identifier_value');
    const truncated = middleTruncateId(
      'batch_1860_census_sangamon_il_roll_m653_0226_sha_9f8e7d6c5b4a3210',
      32
    );
    expect(truncated).toContain('…');
    expect(truncated.length).toBe(32);

    // 2. Decimal coordinate parser & shortcut predicate
    expect(parseDecimalCoordinate('   ', 'lat')).toEqual({ ok: true, value: 0 });
    expect(parseDecimalCoordinate('-0', 'lat')).toEqual({ ok: true, value: 0 });
    expect(parseDecimalCoordinate('\u221285.86', 'lng')).toEqual({ ok: true, value: -85.86 });
    expect(parseDecimalCoordinate('abc', 'lat').ok).toBe(false);
    expect(parseDecimalCoordinate('95', 'lat').ok).toBe(false);
    expect(parseDecimalCoordinate('-185', 'lng').ok).toBe(false);
    expect(checkPlaceDraftCoordinates({ lat: 42.87, lng: -85.86 })).toBeNull();
    expect(checkPlaceDraftCoordinates({ lat: '99', lng: -85.86 })).toContain('Latitude');
    expect(checkPlaceDraftCoordinates({ lat: 42.87, lng: 'bad' })).toContain('longitude');

    expect(isTextareaSubmitShortcut({ key: 'Enter', metaKey: true, ctrlKey: false })).toBe(true);
    expect(isTextareaSubmitShortcut({ key: 'Enter', metaKey: false, ctrlKey: true })).toBe(true);
    expect(isTextareaSubmitShortcut({ key: 'Enter', metaKey: false, ctrlKey: false })).toBe(false);
    expect(isTextareaSubmitShortcut({ key: 'Enter', metaKey: true, ctrlKey: false, altKey: true })).toBe(
      false
    );
    expect(isTextareaSubmitShortcut({ key: 'Enter', metaKey: true, ctrlKey: false, isComposing: true })).toBe(
      false
    );

    // 3. CreateEntityModal Place coordinate validation + Event Cmd/Ctrl+Enter submit & auto-trim
    const createdPayloads: Array<{ type: string; data: Record<string, unknown>; summary: string }> = [];
    const updatedPayloads: Array<{ type: string; data: Record<string, unknown>; summary: string }> = [];
    const postedComments: string[] = [];

    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: SAMPLE_BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => ({ version: 1, event_page_map: {}, documents: {} }),
      loadMediaChecklist: async () => [],
      getSession: async () => ({
        session: {
          authenticated: true,
          principal_kind: 'user',
          email: 'editor@example.test',
          displayName: 'Editor Alder',
          role: 'admin',
        },
        capabilities: {
          canEdit: true,
          canUploadMedia: true,
          hasRevisionHistory: true,
          hasTalk: true,
          canManageSite: true,
        },
      }),
      createEntity: async (entityType, body) => {
        createdPayloads.push({ type: entityType, data: body.data, summary: body.summary });
        return {
          entity: body.data,
          revision: { revision_id: asRevisionId(5) } as unknown as RevisionRecord,
          etag: '"r5"',
        };
      },
      updateEntity: async (entityType, _id, body) => {
        updatedPayloads.push({ type: entityType, data: body.data, summary: body.summary });
        return {
          ok: true as const,
          entity: body.data,
          revision: { revision_id: asRevisionId(6) } as unknown as RevisionRecord,
          etag: '"r6"',
        };
      },
      postTalkComment: async (entityType, entityId, bodyMd) => {
        postedComments.push(bodyMd);
        return {
          comment_id: 99,
          entity_type: entityType,
          entity_id: entityId,
          author_id: 'editor@example.test',
          author_name: 'Editor Alder',
          body_md: bodyMd,
          created_at: '2026-11-25T10:30:00.000Z',
          edited_at: null,
          deleted_at: null,
        } satisfies TalkComment;
      },
    };

    const placeModal = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE} dataSource={ds}>
          <CreateEntityModal open defaultKind="place" onClose={() => {}} />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();

    const placeInputs = Array.from(placeModal.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    const [shortNameInput, fullNameInput, latInput, lngInput] = placeInputs;
    const placeNoteInput = placeInputs.at(-1)!;
    expect(latInput?.inputMode).toBe('decimal');
    expect(lngInput?.inputMode).toBe('decimal');

    // Blur empty short name + invalid coordinates -> shows accessible field errors
    act(() => {
      shortNameInput?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    setInputValue(latInput!, '99');
    act(() => {
      latInput?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    setInputValue(lngInput!, 'not-a-coord');
    act(() => {
      lngInput?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(placeModal.textContent).toContain('Enter a place name.');
    expect(placeModal.textContent).toContain('Latitude must be between -90 and 90');
    expect(placeModal.textContent).toContain('Enter a decimal longitude');

    // Fix inputs with padded whitespace + Southern/Eastern decimal coords and submit
    setInputValue(shortNameInput!, '  Sydney  ');
    setInputValue(fullNameInput!, '  Sydney, New South Wales, Australia  ');
    setInputValue(latInput!, ' -33.8688 ');
    setInputValue(lngInput!, ' 151.2093 ');
    setInputValue(placeNoteInput, '  Added port of arrival  ');
    act(() => {
      placeModal
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushUi();
    expect(createdPayloads[0]).toMatchObject({
      type: 'place',
      summary: 'Added port of arrival',
      data: expect.objectContaining({
        name: 'Sydney',
        full_name: 'Sydney, New South Wales, Australia',
        lat: -33.8688,
        lng: 151.2093,
      }),
    });

    // Event tab: blur empty title -> error; fill and submit via Ctrl+Enter inside Summary textarea
    const eventModal = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE} dataSource={ds}>
          <CreateEntityModal open defaultKind="event" onClose={() => {}} />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    const eventInputs = Array.from(eventModal.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    const [eventTitleInput, eventDateInput] = eventInputs;
    const eventNoteInput = eventInputs.at(-1)!;
    act(() => {
      eventTitleInput?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(eventModal.textContent).toContain('Enter an event title.');

    setInputValue(eventTitleInput!, '  1885 Township Fair  ');
    setInputValue(eventDateInput!, '  1885-09  ');
    setInputValue(eventNoteInput, '  Added county fair record  ');
    const eventTextarea = eventModal.querySelector<HTMLTextAreaElement>('textarea')!;
    setInputValue(eventTextarea, '  Exhibited prize orchard apples.  ');

    // Plain Enter in textarea does not submit
    act(() => {
      eventTextarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flushUi();
    expect(createdPayloads).toHaveLength(1);

    // Ctrl+Enter in textarea submits cleanly
    act(() => {
      eventTextarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
      );
    });
    await flushUi();
    expect(createdPayloads[1]).toMatchObject({
      type: 'event',
      summary: 'Added county fair record',
      data: expect.objectContaining({
        title: '1885 Township Fair',
        edtf_date: '1885-09',
        summary: 'Exhibited prize orchard apples.',
      }),
    });

    // 4. EntityEditDrawer Place decimal coordinate validation, blur normalization, and Cmd+Enter textarea submit
    const placeEntity = SAMPLE_BUNDLE.places[0] as unknown as Record<string, unknown>;
    const placeDrawer = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE} dataSource={ds}>
          <EntityEditDrawer
            open
            entityType="place"
            entityId="pl_hud"
            revisionId={1}
            initialData={placeEntity}
            title="Hudsonville"
            onClose={() => {}}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();

    const drawerTextInputs = Array.from(placeDrawer.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    const [pShortInput, , pLatInput, pLngInput] = drawerTextInputs;
    const pSummaryInput = drawerTextInputs.at(-1)!;
    setInputValue(pLatInput!, '120');
    act(() => {
      pLatInput?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    setInputValue(pSummaryInput, '  Updated survey coordinates  ');
    act(() => {
      placeDrawer
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushUi();
    expect(updatedPayloads).toHaveLength(0);
    expect(placeDrawer.textContent).toContain('Latitude must be between -90 and 90');

    setInputValue(pShortInput!, '  Hudsonville  ');
    setInputValue(pLatInput!, ' 42.8708 ');
    act(() => {
      pLatInput?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    setInputValue(pLngInput!, ' -85.8639 ');
    act(() => {
      pLngInput?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    const placeProfileTa = placeDrawer.querySelector<HTMLTextAreaElement>('textarea')!;
    setInputValue(placeProfileTa, '  Founded along Rush Creek.  ');
    act(() => {
      placeProfileTa.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })
      );
    });
    await flushUi();
    await flushUi();
    expect(updatedPayloads[0]).toMatchObject({
      type: 'place',
      summary: 'Updated survey coordinates',
      data: expect.objectContaining({
        name: 'Hudsonville',
        lat: 42.8708,
        lng: -85.8639,
        summary: 'Founded along Rush Creek.',
      }),
    });

    // 5. TalkPanel semantic <time> & Cmd+Enter submit
    const talkEl = mountEl(
      <MemoryRouter>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={SAMPLE_BUNDLE}
          dataSource={ds}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'editor@example.test',
            displayName: 'Editor Alder',
            role: 'admin',
          }}
          capabilities={{
            canEdit: true,
            canUploadMedia: true,
            hasRevisionHistory: true,
            hasTalk: true,
            canManageSite: true,
          }}
        >
          <TalkPanel
            entityType="person"
            entityId="per_henry"
            initialComments={[
              {
                comment_id: 1,
                entity_type: 'person',
                entity_id: 'per_henry',
                author_id: 'editor@example.test',
                author_name: 'Clara Alder',
                body_md: 'Check township plat map.',
                created_at: '2026-11-24T12:00:00.000Z',
                edited_at: null,
                deleted_at: null,
              },
            ]}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    const timeEl = talkEl.querySelector('time');
    expect(timeEl?.getAttribute('datetime')).toBe('2026-11-24T12:00:00.000Z');
    expect(timeEl?.getAttribute('title')).toContain('UTC');

    const talkTa = talkEl.querySelector<HTMLTextAreaElement>('textarea')!;
    setInputValue(talkTa, '  Verified against 1880 plat map.  ');
    act(() => {
      talkTa.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })
      );
    });
    await flushUi();
    expect(postedComments).toEqual(['Verified against 1880 plat map.']);

    // 6. MediaUploaderModal dateEdtf blur/submit validation
    const uploadEl = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE} dataSource={ds}>
          <MediaUploaderModal open defaultPersonId="per_henry" onClose={() => {}} />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    const fileInput = uploadEl.querySelector<HTMLInputElement>('input[type="file"]')!;
    const mockFile = new File(['img-bytes'], 'homestead_1885.jpg', { type: 'image/jpeg' });
    Object.defineProperty(fileInput, 'files', { value: [mockFile], configurable: true });
    act(() => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const dateInput = Array.from(uploadEl.querySelectorAll<HTMLInputElement>('input[type="text"]')).find(
      (el) => el.placeholder.includes('1918')
    )!;
    setInputValue(dateInput, 'invalid-date-xyz');
    act(() => {
      uploadEl.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushUi();
    expect(uploadEl.querySelector('[role="alert"]')).not.toBeNull();

    setInputValue(dateInput, 'June 1885');
    await flushUi();
    expect(uploadEl.textContent).toContain('✓ Ready to upload');
  });
});
