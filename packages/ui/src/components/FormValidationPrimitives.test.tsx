/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  compileArchive,
  type DocumentaryStory,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookPublishingClient } from '../adapters/bookPublishingClient.js';
import type { StoriesClient } from '../adapters/storiesClient.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import type { UiBookStatusResponse } from '../lib/bookPublishingModel.js';
import { BookPublishingAdminPanel } from '../plugins/bookPublishing/BookPublishingAdminPanel.js';
import { BookPublishingProvider } from '../plugins/bookPublishing/BookPublishingContext.js';
import { KinloomPluginProvider } from '../plugins/PluginContext.js';
import { StoriesPluginProvider } from '../plugins/stories/StoriesContext.js';
import { StoryPlayerPage } from '../plugins/stories/StoryPlayerPage.js';
import { FieldError, RequiredMark } from './FormValidationPrimitives.js';
import { CreateEntityModal } from './wiki/CreateEntityModal.js';
import { CreateEntitySummaryField } from './wiki/entityForms/CreateEntityModalSections.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'FORM_VAL_TEST' },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'private',
  people: [
    {
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'core',
      birth_edtf: '1875',
      death_edtf: '1945',
      portrait_url: null,
      has_primary_source: true,
    },
    {
      id: 'per_zhang',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      given_name: 'Zhang',
      surname: 'Wei',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'core',
      birth_edtf: '1878',
      death_edtf: '1950',
      portrait_url: null,
      has_primary_source: true,
    },
  ],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [],
});

const PROD_BOOK_STATUS: UiBookStatusResponse = {
  plugin_id: 'kinloom-book-publishing',
  active_publisher: 'lulu-production',
  publisher_provider: 'lulu',
  environment: 'production',
  pdf_renderer: 'deterministic-pdf',
  lulu_credentials_configured: true,
  defaults: {
    trim_preset: 'us-letter-landscape',
    binding: 'hardcover-casewrap-glossy',
    paper_stock: '80lb-coated-white-color',
    shipping_level: 'ground',
    contact_email: 'steward@archive.example',
  },
  branches: [],
  readiness: {
    included_people: 2,
    excluded_living_people: 0,
    included_media: 0,
    excluded_living_media: 0,
    estimated_pages: 48,
    spine_width_in: 0.375,
    allow_spine_text: true,
    provider_sku: '1100X0850.FC.PRE.CW.080CW444.GXX',
    review_flags_detected: 0,
  },
  jobs: [],
};

const TEST_STORY: DocumentaryStory = {
  schemaVersion: 1,
  id: 'story_doc_1',
  slug: 'jones-mill-story',
  format: 'documentary',
  aspectRatio: '16:9',
  title: 'The Jones Mill',
  summary: 'How Sidney Jones built a river mill.',
  personId: 'per_sidney',
  citations: [],
  beats: [
    {
      id: 'beat-1',
      title: 'Arrival',
      startMs: 0,
      narration: 'Sidney Jones arrived in 1898.',
      caption: 'Riverbank lot',
      durationMs: 12000,
      citationIds: [],
    },
  ],
};

function setControlValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string
): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  descriptor?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function flushMicrotasksAndTimers(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
}

const activeMounts: Array<{ root: Root; container: HTMLDivElement }> = [];

function mountElement(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  activeMounts.push({ root, container });
  return container;
}

afterEach(() => {
  while (activeMounts.length > 0) {
    const mount = activeMounts.pop();
    if (mount) {
      act(() => {
        mount.root.unmount();
      });
      mount.container.remove();
    }
  }
});

describe('FormValidationPrimitives', () => {
  it('renders RequiredMark with aria-hidden and FieldError without role="alert"', () => {
    const container = mountElement(
      <div>
        <label htmlFor="demo-input">
          Name <RequiredMark />
        </label>
        <input id="demo-input" type="text" />
        <FieldError id="demo-error" message="Name is required." />
        <FieldError id="demo-empty" message={null} />
        <FieldError id="demo-span" as="span" message="Inline span error." />
      </div>
    );

    const mark = container.querySelector('span[aria-hidden="true"]');
    expect(mark?.textContent).toBe('*');

    const pError = container.querySelector('#demo-error');
    expect(pError?.tagName).toBe('P');
    expect(pError?.textContent).toBe('Name is required.');
    expect(pError?.getAttribute('role')).toBeNull();
    expect(pError?.getAttribute('aria-live')).toBeNull();

    expect(container.querySelector('#demo-empty')).toBeNull();

    const spanError = container.querySelector('#demo-span');
    expect(spanError?.tagName).toBe('SPAN');
    expect(spanError?.textContent).toBe('Inline span error.');
  });
});

describe('BookPublishingAdminPanel form validation accessibility', () => {
  it('exposes required state, inline errors, ARIA links, clears on edit, and focuses first invalid control', async () => {
    const client: BookPublishingClient = {
      getStatus: vi.fn(async () => PROD_BOOK_STATUS),
      compileBook: vi.fn(),
      estimateCost: vi.fn(),
      submitPrintJob: vi.fn(),
      getJobStatus: vi.fn(),
    };

    const container = mountElement(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
          <KinloomPluginProvider plugins={[]}>
            <BookPublishingProvider client={client}>
              <BookPublishingAdminPanel />
            </BookPublishingProvider>
          </KinloomPluginProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await flushMicrotasksAndTimers();
    });

    const recipientInput = container.querySelector<HTMLInputElement>('input[autocomplete="name"]');
    const streetInput = container.querySelector<HTMLInputElement>('input[autocomplete="street-address"]');
    const cityInput = container.querySelector<HTMLInputElement>('input[autocomplete="address-level2"]');
    const postalInput = container.querySelector<HTMLInputElement>('input[autocomplete="postal-code"]');
    const countryInput = container.querySelector<HTMLInputElement>('input[autocomplete="country"]');
    const phoneInput = container.querySelector<HTMLInputElement>('input[autocomplete="tel"]');
    const prodCheckbox = container.querySelector<HTMLInputElement>(
      '[data-testid="bp-confirm-production-checkbox"]'
    );

    expect(recipientInput?.required).toBe(true);
    expect(streetInput?.required).toBe(true);
    expect(cityInput?.required).toBe(true);
    expect(postalInput?.required).toBe(true);
    expect(countryInput?.required).toBe(true);
    expect(phoneInput?.required).toBe(true);
    expect(prodCheckbox?.required).toBe(true);
    const prodWarningId = prodCheckbox?.getAttribute('aria-describedby') ?? '';
    expect(prodWarningId).toBeTruthy();
    expect(prodWarningId.split(' ')).toHaveLength(1);
    expect(container.querySelector(`#${CSS.escape(prodWarningId)}`)?.textContent).toContain(
      'Production Mode Active'
    );

    // Switch edition to private to verify conditional private confirmation checkbox
    const editionSelect = Array.from(container.querySelectorAll<HTMLSelectElement>('select')).find((sel) =>
      Array.from(sel.options).some((opt) => opt.value === 'private')
    );
    expect(editionSelect).toBeDefined();
    act(() => {
      if (editionSelect) {
        setControlValue(editionSelect, 'private');
      }
    });
    const privateCheckbox = container.querySelector<HTMLInputElement>(
      '[data-testid="bp-confirm-private-checkbox"]'
    );
    expect(privateCheckbox?.required).toBe(true);
    const privateWarningId = privateCheckbox?.getAttribute('aria-describedby') ?? '';
    expect(privateWarningId).toBeTruthy();
    expect(privateWarningId.split(' ')).toHaveLength(1);
    expect(container.querySelector(`#${CSS.escape(privateWarningId)}`)?.textContent).toContain(
      'Private Family Edition Warning'
    );

    // Submit with everything incomplete
    const submitBtn = container.querySelector<HTMLButtonElement>('[data-testid="bp-submit-job-btn"]');
    await act(async () => {
      submitBtn?.click();
      await flushMicrotasksAndTimers();
    });

    expect(privateCheckbox?.getAttribute('aria-invalid')).toBe('true');
    expect(recipientInput?.getAttribute('aria-invalid')).toBe('true');
    expect(streetInput?.getAttribute('aria-invalid')).toBe('true');
    expect(cityInput?.getAttribute('aria-invalid')).toBe('true');
    expect(postalInput?.getAttribute('aria-invalid')).toBe('true');
    expect(phoneInput?.getAttribute('aria-invalid')).toBe('true');
    expect(prodCheckbox?.getAttribute('aria-invalid')).toBe('true');

    // Focus moves to first invalid control in DOM order (private checkbox)
    expect(document.activeElement).toBe(privateCheckbox);

    // Verify aria-describedby links to rendered inline FieldError elements
    const recipientErrId = recipientInput?.getAttribute('aria-describedby');
    expect(recipientErrId).toBeTruthy();
    expect(container.querySelector(`#${CSS.escape(recipientErrId ?? '')}`)?.textContent).toBe(
      'Recipient name is required.'
    );

    // Verify confirmation checkboxes preserve their warning ID alongside the validation error ID
    const privateDescribedBy = (privateCheckbox?.getAttribute('aria-describedby') ?? '').split(' ');
    expect(privateDescribedBy).toHaveLength(2);
    expect(privateDescribedBy[0]).toBe(privateWarningId);
    expect(container.querySelector(`#${CSS.escape(privateDescribedBy[1] ?? '')}`)?.textContent).toBe(
      'Confirm the Private Family Edition notice before submitting.'
    );

    const prodDescribedBy = (prodCheckbox?.getAttribute('aria-describedby') ?? '').split(' ');
    expect(prodDescribedBy).toHaveLength(2);
    expect(prodDescribedBy[0]).toBe(prodWarningId);
    expect(container.querySelector(`#${CSS.escape(prodDescribedBy[1] ?? '')}`)?.textContent).toBe(
      'Confirm the paid production print order checkbox before submitting.'
    );

    // Editing recipient clears only its own field error
    act(() => {
      if (recipientInput) {
        setControlValue(recipientInput, 'Sidney Jones');
      }
    });
    expect(recipientInput?.getAttribute('aria-invalid')).toBeNull();
    expect(streetInput?.getAttribute('aria-invalid')).toBe('true');

    // Estimate with invalid shipping focuses first invalid shipping input (street address)
    const estimateBtn = container.querySelector<HTMLButtonElement>('[data-testid="bp-estimate-btn"]');
    await act(async () => {
      estimateBtn?.click();
      await flushMicrotasksAndTimers();
    });
    expect(document.activeElement).toBe(streetInput);

    // Checking each confirmation checkbox clears its error and reverts aria-describedby to only the warning ID
    act(() => {
      privateCheckbox?.click();
      prodCheckbox?.click();
    });
    expect(privateCheckbox?.getAttribute('aria-invalid')).toBeNull();
    expect(privateCheckbox?.getAttribute('aria-describedby')).toBe(privateWarningId);
    expect(prodCheckbox?.getAttribute('aria-invalid')).toBeNull();
    expect(prodCheckbox?.getAttribute('aria-describedby')).toBe(prodWarningId);
  });
});

describe('StoryDraftEditorPanel form validation accessibility', () => {
  it('marks required story/chapter controls, renders inline errors, and focuses first invalid input', async () => {
    const storiesClient: StoriesClient = {
      listStories: vi.fn(async () => []),
      getStory: vi.fn(async () => TEST_STORY),
    };

    const container = mountElement(
      <MemoryRouter initialEntries={['/stories/jones-mill-story']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
          <KinloomPluginProvider plugins={[]}>
            <StoriesPluginProvider
              client={storiesClient}
              basePath="/stories"
              pageTitle="Stories"
              pageDescription="Specialty stories"
            >
              <Routes>
                <Route path="/stories/:slug" element={<StoryPlayerPage />} />
              </Routes>
            </StoriesPluginProvider>
          </KinloomPluginProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await flushMicrotasksAndTimers();
    });

    const editBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Preview Edits'
    );
    expect(editBtn).toBeDefined();
    act(() => {
      editBtn?.click();
    });

    const titleInput = container.querySelector<HTMLInputElement>('input[name="story_title"]');
    const summaryTextarea = container.querySelector<HTMLTextAreaElement>('textarea[name="story_summary"]');
    const beatInputs = container.querySelectorAll<HTMLInputElement>(
      'form[aria-label="Story draft editor"] input[required]'
    );
    const beatProseAreas = container.querySelectorAll<HTMLTextAreaElement>(
      'form[aria-label="Story draft editor"] textarea[required]'
    );

    expect(titleInput?.required).toBe(true);
    expect(summaryTextarea?.required).toBe(true);
    expect(beatInputs.length).toBe(2); // Story Title + Chapter 1 Heading
    expect(beatProseAreas.length).toBe(2); // Editorial Summary + Chapter 1 Prose

    // Clear all required fields
    const chapterHeadingInput = beatInputs[1];
    const chapterProseTextarea = beatProseAreas[1];
    act(() => {
      if (titleInput) setControlValue(titleInput, '');
      if (summaryTextarea) setControlValue(summaryTextarea, '');
      if (chapterHeadingInput) setControlValue(chapterHeadingInput, '');
      if (chapterProseTextarea) setControlValue(chapterProseTextarea, '');
    });

    const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Apply Tab Preview'
    );
    await act(async () => {
      saveBtn?.click();
      await flushMicrotasksAndTimers();
    });

    expect(titleInput?.getAttribute('aria-invalid')).toBe('true');
    expect(summaryTextarea?.getAttribute('aria-invalid')).toBe('true');
    expect(chapterHeadingInput?.getAttribute('aria-invalid')).toBe('true');
    expect(chapterProseTextarea?.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(titleInput);

    const titleErrorId = titleInput?.getAttribute('aria-describedby');
    expect(container.querySelector(`#${CSS.escape(titleErrorId ?? '')}`)?.textContent).toBe(
      'Enter a story title of at least 2 characters.'
    );

    // Editing title clears its error
    act(() => {
      if (titleInput) setControlValue(titleInput, 'Updated Mill Story');
    });
    expect(titleInput?.getAttribute('aria-invalid')).toBeNull();
    expect(summaryTextarea?.getAttribute('aria-invalid')).toBe('true');
  });
});

describe('Wiki Create modal validation accessibility', () => {
  it('exposes required state, inline errors, and focus transfer on KinshipCreateFields', async () => {
    const writableDataSource = {
      loadArchive: vi.fn(async () => ({ bundle: TEST_BUNDLE, etag: null, notModified: false })),
      loadReadings: vi.fn(async () => null),
      createEntity: vi.fn(),
    };
    const container = mountElement(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} dataSource={writableDataSource}>
          <KinloomPluginProvider plugins={[]}>
            <CreateEntityModal open defaultKind="kinship_edge" onClose={vi.fn()} />
          </KinloomPluginProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const selects = container.querySelectorAll<HTMLSelectElement>('select');
    const fromSelect = selects[0];
    const toSelect = selects[2];
    expect(fromSelect?.required).toBe(true);
    expect(toSelect?.required).toBe(true);

    const submitBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.type === 'submit'
    );
    await act(async () => {
      submitBtn?.click();
      await flushMicrotasksAndTimers();
    });

    expect(fromSelect?.getAttribute('aria-invalid')).toBe('true');
    expect(toSelect?.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(fromSelect);

    const fromErrorId = fromSelect?.getAttribute('aria-describedby');
    expect(fromErrorId).toBeTruthy();
    const fromErrorEl = container.querySelector(`#${CSS.escape(fromErrorId ?? '')}`);
    expect(fromErrorEl?.textContent).toContain('Choose the first person');
    expect(fromErrorEl?.closest('label')).toBeNull();
    const toErrorId = toSelect?.getAttribute('aria-describedby');
    expect(toErrorId).toBeTruthy();
    expect(container.querySelector(`#${CSS.escape(toErrorId ?? '')}`)?.closest('label')).toBeNull();
  });

  it('toggles required and minLength on CreateEntitySummaryField based on autoDefaultSummary', () => {
    const optionalContainer = mountElement(
      <CreateEntitySummaryField
        summary=""
        autoDefaultSummary="Add Sidney Jones"
        summarySuggestions={['Add Sidney Jones']}
        showSummaryError={false}
        onChangeSummary={vi.fn()}
        onBlurSummary={vi.fn()}
      />
    );
    const optionalInput = optionalContainer.querySelector<HTMLInputElement>('input[type="text"]');
    expect(optionalInput?.required).toBe(false);
    expect(optionalInput?.getAttribute('minlength')).toBeNull();

    const requiredContainer = mountElement(
      <CreateEntitySummaryField
        summary=""
        autoDefaultSummary=""
        summarySuggestions={[]}
        showSummaryError={true}
        onChangeSummary={vi.fn()}
        onBlurSummary={vi.fn()}
      />
    );
    const requiredInput = requiredContainer.querySelector<HTMLInputElement>('input[type="text"]');
    expect(requiredInput?.required).toBe(true);
    expect(requiredInput?.getAttribute('minlength')).toBe('3');
    expect(requiredInput?.getAttribute('aria-invalid')).toBe('true');
    const describedBy = requiredInput?.getAttribute('aria-describedby') ?? '';
    const describedIds = describedBy.split(' ');
    expect(describedIds.length).toBe(2);
    const summaryErrorEl = requiredContainer.querySelector(`#${CSS.escape(describedIds[1] ?? '')}`);
    expect(summaryErrorEl?.textContent).toContain('at least 3 characters');
    expect(summaryErrorEl?.closest('label')).toBeNull();
  });
});
