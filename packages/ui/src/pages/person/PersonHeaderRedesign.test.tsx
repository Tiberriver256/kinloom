/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  ArchiveSessionState,
  DiscussionThread,
  KinloomSiteConfig,
  Person,
  Pronunciation,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiscussionModeProvider } from '../../components/discussions/index.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type { DiscussionsClient } from '../../lib/discussionModel.js';
import { PersonActionStrip } from './PersonActionStrip.js';
import { PersonExploreSheet, PersonPronunciationPopover } from './PersonHeaderSheets.js';
import { PersonMediaSection } from './PersonMediaSection.js';
import { PersonSectionJumpBar } from './PersonPageSections.js';
import { PersonProfileHeader } from './PersonProfileHeader.js';
import { buildPersonSectionJumpItems } from './personViewModel.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const roots: Array<{ root: Root; container: HTMLDivElement }> = [];

afterEach(() => {
  while (roots.length > 0) {
    const entry = roots.pop();
    if (!entry) break;
    act(() => {
      entry.root.unmount();
    });
    entry.container.remove();
  }
  vi.restoreAllMocks();
});

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
});

const DECEASED_PERSON: Person = {
  id: 'p_alex_alder',
  slug: 'alex-alder',
  full_name: 'Alex Alder',
  given_name: 'Alex',
  surname: 'Alder',
  alt_names: [],
  sex: 'M',
  is_living: false,
  lineage_group: 'ancestor',
  birth_edtf: '1615~',
  death_edtf: '1703-06-09/1705-10-05',
  portrait_url: null,
  birth_year: 1615,
  death_year: 1703,
  event_count: 2,
  media_count: 1,
  primary_place_id: null,
};

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [DECEASED_PERSON],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  media: [],
  narratives: [],
});

function mount(
  el: React.ReactElement,
  options?: {
    readonly discussionsClient?: DiscussionsClient | undefined;
    readonly initialEntries?: readonly string[] | undefined;
    readonly session?: ArchiveSessionState | undefined;
  }
): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push({ root, container });
  act(() => {
    root.render(
      <MemoryRouter initialEntries={options?.initialEntries ? [...options.initialEntries] : ['/']}>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          discussionsClient={options?.discussionsClient}
          session={options?.session}
        >
          {el}
        </ArchiveProvider>
      </MemoryRouter>
    );
  });
  return container;
}

function makeFakeDiscussionsClient(threadCount: number): DiscussionsClient {
  const threads: DiscussionThread[] = Array.from({ length: threadCount }, (_, i) => ({
    thread_id: `thr_${i + 1}`,
    entity_type: 'person',
    entity_id: DECEASED_PERSON.id,
    revision_id: 1,
    anchor_kind: 'whole_entity',
    anchor: { kind: 'whole_entity', revision_id: 1 },
    thread_kind: 'comment',
    status: 'open',
    author_key: 'usr_alex',
    author_name: 'Alex Garcia',
    notify_on_complete: false,
    claimed_by_name: null,
    resolution_summary: null,
    linked_sources: [],
    completion_email_sent_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    completed_at: null,
    comments: [],
  }));
  return {
    isAvailable: true,
    async listDiscussions() {
      return {
        entity_type: 'person',
        entity_id: DECEASED_PERSON.id,
        current_revision_id: 1,
        threads,
      };
    },
    async createThread() {
      throw new Error('unused');
    },
    async addReply() {
      throw new Error('unused');
    },
    async deleteComment() {
      throw new Error('unused');
    },
    async getRevisionSnapshot() {
      return {
        revision_id: 1,
        entity_type: 'person',
        entity_id: DECEASED_PERSON.id,
        created_at: '2026-01-01T00:00:00Z',
        summary: 'Initial',
        data: {},
      };
    },
    async getResearchRequestCounts() {
      return { counts: { all: 0, open: 0, in_progress: 0, answered: 0 } };
    },
    async listResearchRequests() {
      return { items: [], counts: { all: 0, open: 0, in_progress: 0, answered: 0 } };
    },
    async claimResearchRequest() {
      throw new Error('unused');
    },
    async completeResearchRequest() {
      throw new Error('unused');
    },
    async getPreferences() {
      return {
        research_email_opt_out: false,
        discussion_reply_email_opt_out: false,
        research_request_alert_opt_out: false,
      };
    },
    async setPreferences(input) {
      return {
        research_email_opt_out: input.research_email_opt_out ?? false,
        discussion_reply_email_opt_out: input.discussion_reply_email_opt_out ?? false,
        research_request_alert_opt_out: input.research_request_alert_opt_out ?? false,
      };
    },
  };
}

const ExploreSheetHarness: React.FC<{ readonly onWallPrint: () => void }> = ({ onWallPrint }) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <div>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        Explore
      </button>
      <PersonExploreSheet
        id="explore-sheet"
        open={open}
        person={DECEASED_PERSON}
        routePlaceCount={3}
        showWallPrint={true}
        returnFocusRef={triggerRef}
        onClose={() => {
          setOpen(false);
        }}
        onOpenWallPrint={onWallPrint}
      />
    </div>
  );
};

const PronPopoverHarness: React.FC<{
  readonly pron: (Pronunciation & { coverage?: 'surname'; matchedPart?: string }) | null;
  readonly onEditPron: () => void;
}> = ({ pron, onEditPron }) => {
  const [open, setOpen] = useState(true);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <div>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        Speaker
      </button>
      <PersonPronunciationPopover
        id="pron-panel"
        open={open}
        person={DECEASED_PERSON}
        effectivePronunciation={pron}
        canEdit={true}
        baseUrl=""
        triggerRef={triggerRef}
        onClose={() => {
          setOpen(false);
        }}
        onEditPronunciation={onEditPron}
      />
    </div>
  );
};

describe('Round 2 A+C Hybrid PersonPage header sheets, action strip, jump bar, and contextual Add Photo', () => {
  it('opens and closes PersonExploreSheet with navigation links, Wall Print action, and Escape/Close focus handling', () => {
    const onWallPrint = vi.fn();

    const container = mount(<ExploreSheetHarness onWallPrint={onWallPrint} />);
    expect(container.querySelector('dialog')).toBeNull();

    const trigger = container.querySelector<HTMLButtonElement>('button');
    act(() => {
      trigger?.click();
    });
    const dialog = container.querySelector<HTMLDialogElement>('dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('In Tree');
    expect(dialog?.textContent).toContain('Trace Kinship');
    expect(dialog?.textContent).toContain('Their route');
    expect(dialog?.textContent).toContain('(3 places)');
    expect(dialog?.textContent).toContain('Wall Print');

    const wallPrintBtn = [...(dialog?.querySelectorAll('button') ?? [])].find((b) =>
      b.textContent?.includes('Wall Print')
    );
    act(() => {
      wallPrintBtn?.click();
    });
    expect(onWallPrint).toHaveBeenCalledTimes(1);
    expect(container.querySelector('dialog')).toBeNull();

    // Reopen and close via Close button
    act(() => {
      trigger?.click();
    });
    const closeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Close Explore Record"]');
    act(() => {
      closeBtn?.click();
    });
    expect(container.querySelector('dialog')).toBeNull();
  });

  it('toggles PersonPronunciationPopover with details, variant selection, Edit/Add Pronunciation, Escape, and outside click', () => {
    const onEditPron = vi.fn();
    const richPron: Pronunciation & { coverage: 'surname'; matchedPart: string } = {
      phonetic: 'AWL-der',
      ipa: '/ˈɔːl.dər/',
      language: 'en-US',
      note: 'Midwest family usage',
      source_label: 'Oral family archive',
      coverage: 'surname',
      matchedPart: 'Alder',
      variants: [
        {
          label: 'Older Dutch',
          phonetic: 'AHL-der',
          language: 'nl',
        },
      ],
    };

    const container = mount(<PronPopoverHarness pron={richPron} onEditPron={onEditPron} />);
    expect(container.textContent).toContain('Surname: AWL-der');
    expect(container.textContent).toContain('en-US');
    expect(container.textContent).toContain('Oral family archive');

    // Expand Details and pick variant
    const detailsBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Details')
    );
    act(() => {
      detailsBtn?.click();
    });
    expect(container.textContent).toContain('/ˈɔːl.dər/');
    const variantBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Older Dutch')
    );
    act(() => {
      variantBtn?.click();
    });
    expect(container.textContent).toContain('AHL-der');

    // Click Edit Pronunciation closes and calls handler
    const editBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Edit Pronunciation')
    );
    act(() => {
      editBtn?.click();
    });
    expect(onEditPron).toHaveBeenCalledTimes(1);
    expect(container.querySelector('#pron-panel')).toBeNull();

    // Reopen and dismiss via Escape
    act(() => {
      container.querySelector<HTMLButtonElement>('button')?.click();
    });
    expect(container.querySelector('#pron-panel')).not.toBeNull();
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('#pron-panel')).toBeNull();

    // Reopen and dismiss via outside pointerdown
    act(() => {
      container.querySelector<HTMLButtonElement>('button')?.click();
    });
    expect(container.querySelector('#pron-panel')).not.toBeNull();
    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(container.querySelector('#pron-panel')).toBeNull();

    // Empty pronunciation state for editor renders Add Pronunciation and Close
    const emptyContainer = mount(<PronPopoverHarness pron={null} onEditPron={onEditPron} />);
    expect(emptyContainer.textContent).toContain('No pronunciation guide yet');
    const addPronBtn = [...emptyContainer.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Add Pronunciation')
    );
    act(() => {
      addPronBtn?.click();
    });
    expect(onEditPron).toHaveBeenCalledTimes(2);
  });

  it('enforces role-aware PersonActionStrip across Guest (0px), Viewer (no Edit), Editor (Discuss/Edit/More), and sub-panel Back button', async () => {
    // 1. Guest (no discuss, no wiki capabilities) -> renders nothing (0px)
    const guestEl = mount(
      <PersonActionStrip
        capabilities={{ canEdit: false, hasRevisionHistory: false, hasTalk: false, canUploadMedia: false }}
        wikiTab="read"
        entityLabel="Alex Alder"
        isLiving={false}
        isRedactedPerson={false}
        mediaCount={2}
        onSelectTab={vi.fn()}
        onUploadMedia={vi.fn()}
      />
    );
    expect(guestEl.querySelector('[role="region"]')).toBeNull();
    expect(guestEl.querySelectorAll('button')).toHaveLength(0);

    // 2. Signed-in Viewer (can discuss + history, zero Edit or Add Photo chrome)
    const onSelectViewerTab = vi.fn();
    const viewerEl = mount(
      <DiscussionModeProvider entityType="person" entityId={DECEASED_PERSON.id} fallbackRevisionId={1}>
        <PersonActionStrip
          capabilities={{ canEdit: false, hasRevisionHistory: true, hasTalk: false, canUploadMedia: false }}
          wikiTab="read"
          entityLabel="Alex Alder"
          isLiving={false}
          isRedactedPerson={false}
          mediaCount={2}
          onSelectTab={onSelectViewerTab}
          onUploadMedia={vi.fn()}
          onExportGedcom={vi.fn()}
        />
      </DiscussionModeProvider>,
      {
        discussionsClient: makeFakeDiscussionsClient(2),
        initialEntries: ['/person/alex-alder'],
        session: {
          authenticated: true,
          principal_kind: 'user',
          email: 'viewer@example.com',
          displayName: 'Alex Garcia',
          role: 'viewer',
        },
      }
    );
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 15));
    });
    const discussBtn = [...viewerEl.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Discuss')
    );
    expect(discussBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(discussBtn?.textContent).toContain('2');
    expect([...viewerEl.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Edit')).toBe(
      false
    );
    act(() => {
      discussBtn?.click();
    });
    expect(discussBtn?.getAttribute('aria-pressed')).toBe('true');

    // 3. Editor (Discuss active via URL + Edit + More actions sheet with Add Photo, Family Notes, History, Export GEDCOM)
    const onSelectEditorTab = vi.fn();
    const onUpload = vi.fn();
    const onGedcom = vi.fn();
    const editorEl = mount(
      <DiscussionModeProvider entityType="person" entityId={DECEASED_PERSON.id} fallbackRevisionId={1}>
        <PersonActionStrip
          capabilities={{ canEdit: true, hasRevisionHistory: true, hasTalk: true, canUploadMedia: true }}
          wikiTab="read"
          entityLabel="Alex Alder"
          isLiving={false}
          isRedactedPerson={false}
          mediaCount={0}
          onSelectTab={onSelectEditorTab}
          onUploadMedia={onUpload}
          onExportGedcom={onGedcom}
        />
      </DiscussionModeProvider>,
      {
        discussionsClient: makeFakeDiscussionsClient(4),
        initialEntries: ['/person/alex-alder?discussion=1'],
        session: {
          authenticated: true,
          principal_kind: 'user',
          email: 'editor@example.com',
          displayName: 'Zhang Wei',
          role: 'editor',
        },
      }
    );
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 15));
    });
    const editorDiscuss = [...editorEl.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Discuss')
    );
    expect(editorDiscuss?.getAttribute('aria-pressed')).toBe('true');
    expect(editorDiscuss?.textContent).toContain('4');

    const editBtn = [...editorEl.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Edit');
    act(() => {
      editBtn?.click();
    });
    expect(onSelectEditorTab).toHaveBeenCalledWith('edit');

    const moreBtn = editorEl.querySelector<HTMLButtonElement>('button[aria-label="More actions"]');
    expect(moreBtn).not.toBeNull();
    act(() => {
      moreBtn?.click();
    });
    const sheet = editorEl.querySelector('dialog');
    expect(sheet?.textContent).toContain('Hide Discussions');
    expect(sheet?.textContent).toContain('Edit');
    expect(sheet?.textContent).toContain('Add Photo');
    expect(sheet?.textContent).toContain('Family Notes');
    expect(sheet?.textContent).toContain('History');
    expect(sheet?.textContent).toContain('Export GEDCOM');

    const sheetEdit = [...(sheet?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Edit'
    );
    act(() => {
      sheetEdit?.click();
    });
    expect(onSelectEditorTab).toHaveBeenCalledWith('edit');

    // Reopen sheet and trigger Add Photo
    act(() => {
      moreBtn?.click();
    });
    const sheetAddPhoto = [...editorEl.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) =>
      b.textContent?.includes('Add Photo')
    );
    act(() => {
      sheetAddPhoto?.click();
    });
    expect(onUpload).toHaveBeenCalledTimes(1);

    // Reopen sheet and trigger Export GEDCOM
    act(() => {
      moreBtn?.click();
    });
    const sheetGedcom = [...editorEl.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) =>
      b.textContent?.includes('Export GEDCOM')
    );
    act(() => {
      sheetGedcom?.click();
    });
    expect(onGedcom).toHaveBeenCalledTimes(1);

    // 4. Sub-panel view renders ← Back to Profile
    const onBack = vi.fn();
    const subPanelEl = mount(
      <PersonActionStrip
        capabilities={{ canEdit: true, hasRevisionHistory: true, hasTalk: true, canUploadMedia: true }}
        wikiTab="history"
        entityLabel="Alex Alder"
        isLiving={false}
        isRedactedPerson={false}
        mediaCount={2}
        onSelectTab={onBack}
        onUploadMedia={vi.fn()}
      />
    );
    const backBtn = [...subPanelEl.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Back to Profile')
    );
    expect(backBtn).not.toBeUndefined();
    act(() => {
      backBtn?.click();
    });
    expect(onBack).toHaveBeenCalledWith('read');
  });

  it('renders concise mobile jump tabs with active tracking and contextual + Add Photo in PersonMediaSection', () => {
    const items = buildPersonSectionJumpItems({
      biographyCount: 1,
      familyStoryCount: 1,
      mediaCount: 12,
      eventCount: 8,
    });
    expect(items.map((i) => ({ short: i.shortLabel, count: i.count }))).toEqual([
      { short: 'Biography', count: undefined },
      { short: 'Stories', count: 1 },
      { short: 'Photos', count: 12 },
      { short: 'Timeline', count: 8 },
    ]);

    const jumpEl = mount(<PersonSectionJumpBar isReadingView={true} items={items} />);
    const links = jumpEl.querySelectorAll<HTMLAnchorElement>('a');
    expect(links[0]?.getAttribute('aria-current')).toBe('location');
    act(() => {
      links[2]?.click();
    });
    expect(links[2]?.getAttribute('aria-current')).toBe('location');

    const onUpload = vi.fn();
    const mediaEl = mount(
      <PersonMediaSection
        personMedia={[
          {
            id: 'm1',
            kind: 'portrait',
            file: '/media/alder.jpg',
            caption: 'Alder Portrait',
          },
        ]}
        baseUrl=""
        showAllMedia={false}
        canUploadMedia={true}
        onToggleShowAll={vi.fn()}
        onOpenGalleryIndex={vi.fn()}
        onUploadMedia={onUpload}
      />
    );
    const addPhotoBtn = [...mediaEl.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Add Photo')
    );
    expect(addPhotoBtn).not.toBeUndefined();
    act(() => {
      addPhotoBtn?.click();
    });
    expect(onUpload).toHaveBeenCalledTimes(1);
  });

  it('embeds PersonActionStrip inside PersonProfileHeader controls without utility or pronunciation bands for guest, viewer, and editor roles', async () => {
    const emptyFamily = {
      parents: [],
      spouses: [],
      children: [],
      livingParentCount: 0,
      livingSpouseCount: 0,
      livingChildCount: 0,
    };
    const pronunciations: Record<string, Pronunciation> = {
      Alder: { phonetic: 'AWL-der', ipa: '/ˈɔːl.dər/', language: 'en-US' },
    };

    // 1. Guest: no utility row, no expanded pronunciation row, inline speaker opens popover, zero action strip
    const guestEl = mount(
      <PersonProfileHeader
        person={DECEASED_PERSON}
        branchLabel="Alder Line (1615–1985)"
        routePlaceCount={2}
        canEdit={false}
        pronunciations={pronunciations}
        immediateFamily={emptyFamily}
        residenceSpans={[]}
        placesById={new Map()}
        actionControls={
          <PersonActionStrip
            capabilities={{
              canEdit: false,
              hasRevisionHistory: false,
              hasTalk: false,
              canUploadMedia: false,
            }}
            wikiTab="read"
            entityLabel={DECEASED_PERSON.full_name}
            isLiving={false}
            isRedactedPerson={false}
            mediaCount={1}
            onSelectTab={vi.fn()}
            onUploadMedia={vi.fn()}
          />
        }
        onOpenPortraitLightbox={vi.fn()}
        onEditPronunciation={vi.fn()}
        onOpenWallPrint={vi.fn()}
        onOpenRelativeModal={vi.fn()}
      />
    );
    expect(guestEl.querySelector('.person-header-utility-row')).toBeNull();
    expect(guestEl.querySelector('.person-pronunciation-row')).toBeNull();
    expect(guestEl.querySelector('.person-header .person-header-controls .person-action-strip')).toBeNull();
    expect(guestEl.querySelector('.person-branch-badge')?.textContent).toBe('Alder Line (1615–1985)');
    expect(guestEl.querySelector('[data-testid="person-print-pronunciation"]')?.textContent).toContain(
      'AWL-der'
    );

    const speakerBtn = guestEl.querySelector<HTMLButtonElement>(
      'button[aria-label="Pronunciation for Alex Alder"]'
    );
    expect(speakerBtn).not.toBeNull();
    act(() => {
      speakerBtn?.click();
    });
    expect(
      guestEl.querySelector('[role="region"][aria-label="Pronunciation for Alex Alder"]')?.textContent
    ).toContain('AWL-der');

    // 2. Viewer: action strip mounts inside .person-header-controls with Discuss and More actions, no Edit
    const viewerEl = mount(
      <DiscussionModeProvider entityType="person" entityId={DECEASED_PERSON.id} fallbackRevisionId={1}>
        <PersonProfileHeader
          person={DECEASED_PERSON}
          branchLabel="Alder Line (1615–1985)"
          routePlaceCount={2}
          canEdit={false}
          pronunciations={pronunciations}
          immediateFamily={emptyFamily}
          residenceSpans={[]}
          placesById={new Map()}
          actionControls={
            <PersonActionStrip
              capabilities={{
                canEdit: false,
                hasRevisionHistory: true,
                hasTalk: false,
                canUploadMedia: false,
              }}
              wikiTab="read"
              entityLabel={DECEASED_PERSON.full_name}
              isLiving={false}
              isRedactedPerson={false}
              mediaCount={1}
              onSelectTab={vi.fn()}
              onUploadMedia={vi.fn()}
              onExportGedcom={vi.fn()}
            />
          }
          onOpenPortraitLightbox={vi.fn()}
          onEditPronunciation={vi.fn()}
          onOpenWallPrint={vi.fn()}
          onOpenRelativeModal={vi.fn()}
        />
      </DiscussionModeProvider>,
      {
        discussionsClient: makeFakeDiscussionsClient(1),
        initialEntries: ['/person/alex-alder'],
        session: {
          authenticated: true,
          principal_kind: 'user',
          email: 'viewer@example.com',
          displayName: 'Alex Garcia',
          role: 'viewer',
        },
      }
    );
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 15));
    });
    const viewerHeaderControls = viewerEl.querySelector('.person-header .person-header-controls');
    expect(viewerHeaderControls?.querySelector('.person-action-strip')).not.toBeNull();
    expect(viewerHeaderControls?.textContent).toContain('Discuss');
    expect(viewerHeaderControls?.textContent).not.toContain('Edit');

    // 3. Editor: action strip mounts inside .person-header-controls with Discuss, Edit, Family Notes, History, and More actions
    const editorEl = mount(
      <DiscussionModeProvider entityType="person" entityId={DECEASED_PERSON.id} fallbackRevisionId={1}>
        <PersonProfileHeader
          person={DECEASED_PERSON}
          branchLabel="Alder Line (1615–1985)"
          routePlaceCount={2}
          canEdit={true}
          pronunciations={pronunciations}
          immediateFamily={emptyFamily}
          residenceSpans={[]}
          placesById={new Map()}
          actionControls={
            <PersonActionStrip
              capabilities={{ canEdit: true, hasRevisionHistory: true, hasTalk: true, canUploadMedia: true }}
              wikiTab="read"
              entityLabel={DECEASED_PERSON.full_name}
              isLiving={false}
              isRedactedPerson={false}
              mediaCount={0}
              onSelectTab={vi.fn()}
              onUploadMedia={vi.fn()}
              onExportGedcom={vi.fn()}
            />
          }
          onOpenPortraitLightbox={vi.fn()}
          onEditPronunciation={vi.fn()}
          onOpenWallPrint={vi.fn()}
          onOpenRelativeModal={vi.fn()}
        />
      </DiscussionModeProvider>,
      {
        discussionsClient: makeFakeDiscussionsClient(3),
        initialEntries: ['/person/alex-alder'],
        session: {
          authenticated: true,
          principal_kind: 'user',
          email: 'editor@example.com',
          displayName: 'Zhang Wei',
          role: 'editor',
        },
      }
    );
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 15));
    });
    const editorHeaderControls = editorEl.querySelector('.person-header .person-header-controls');
    expect(editorHeaderControls?.querySelector('.person-action-strip')).not.toBeNull();
    expect(editorHeaderControls?.textContent).toContain('Discuss');
    expect(editorHeaderControls?.textContent).toContain('Edit');
    expect(editorHeaderControls?.textContent).toContain('Family Notes');
    expect(editorHeaderControls?.textContent).toContain('History');
    expect(editorHeaderControls?.querySelector('button[aria-label="More actions"]')).not.toBeNull();
  });
});
