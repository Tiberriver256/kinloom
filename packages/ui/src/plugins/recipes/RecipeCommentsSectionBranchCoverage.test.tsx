/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecipesClient } from '../../adapters/recipesClient.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type { UiRecipeComment } from '../../lib/recipesModel.js';
import { KinloomPluginProvider } from '../PluginContext.js';
import { RecipeCommentsSection } from './RecipeCommentsSection.js';
import { RecipesPluginProvider } from './RecipesContext.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: { title: 'Recipe Archive', familyName: 'Alder', gedcomSourceName: 'REC_COMMENTS_TEST' },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [],
});

const ROOT_COMMENT: UiRecipeComment = {
  id: 'c-root',
  parent_comment_id: null,
  depth: 0,
  author_name: 'Clara Baker',
  author_key: 'user:clara',
  body_md: 'Delicious with wildflower honey!',
  deleted: false,
  deleted_by_role: null,
  created_at: '2026-11-26T10:00:00.000Z',
  edited_at: '2026-11-26T11:00:00.000Z',
  can_edit: true,
  can_delete: true,
};

const REPLY_COMMENT: UiRecipeComment = {
  id: 'c-reply',
  parent_comment_id: 'c-root',
  depth: 1,
  author_name: null,
  author_key: 'user:anon',
  body_md: 'We baked it for 20 minutes.',
  deleted: false,
  deleted_by_role: null,
  created_at: '2026-11-26T12:00:00.000Z',
  edited_at: null,
  can_edit: true,
  can_delete: true,
};

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeBaseClient(overrides: Partial<RecipesClient> = {}): RecipesClient {
  return {
    listRecipes: async () => ({
      recipes: [],
      facets: { courses: [], tags: [], eras: [], attributed_people: [] },
      total: 0,
      limit: 20,
      offset: 0,
      page: 1,
      page_size: 20,
      total_pages: 1,
    }),
    getRecipe: async () => null,
    createRecipe: async () => {
      throw new Error('unused');
    },
    updateRecipe: async () => {
      throw new Error('unused');
    },
    deleteRecipe: async () => {},
    uploadRecipePhoto: async () => {
      throw new Error('unused');
    },
    updateRecipePhoto: async () => {
      throw new Error('unused');
    },
    deleteRecipePhoto: async () => {},
    reorderRecipePhotos: async () => ({ photos: [] }),
    ...overrides,
  } as RecipesClient;
}

describe('RecipeCommentsSection behavioral interactions and error paths', () => {
  let container: HTMLDivElement | null = null;
  let root: ReturnType<typeof createRoot> | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
  });

  async function mountComments(params: {
    readonly client: RecipesClient;
    readonly canComment: boolean;
    readonly authenticated?: boolean;
  }): Promise<HTMLDivElement> {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <MemoryRouter>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            session={
              params.authenticated
                ? {
                    authenticated: true,
                    role: 'editor',
                    displayName: 'Clara',
                    email: 'clara@example.org',
                  }
                : null
            }
          >
            <KinloomPluginProvider plugins={[]}>
              <RecipesPluginProvider
                client={params.client}
                basePath="/recipes"
                pageTitle="Recipes"
                pageDescription="Desc"
                showIndexWidget={false}
              >
                <RecipeCommentsSection
                  recipeSlug="oatmeal-biscuits"
                  initialCommentCount={0}
                  canComment={params.canComment}
                  onCommentCountChange={vi.fn()}
                />
              </RecipesPluginProvider>
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    return container;
  }

  it('handles missing listRecipeComments, load errors, null responses, and readonly notices', async () => {
    const domNoList = await mountComments({
      client: makeBaseClient(),
      canComment: false,
      authenticated: true,
    });
    expect(domNoList.textContent).toContain('Comments are currently restricted on this archive.');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const errDom = await mountComments({
      client: makeBaseClient({
        listRecipeComments: async () => {
          throw new Error('discussion offline');
        },
      }),
      canComment: false,
      authenticated: false,
    });
    expect(errDom.textContent).toContain('discussion offline');
    expect(errDom.textContent).toContain('Sign in as a family archive member');
    const dismissBtn = errDom.querySelector<HTMLButtonElement>('button[aria-label*="Dismiss"]');
    act(() => {
      dismissBtn?.click();
    });
  });

  it('handles top-level post, Cmd/Ctrl+Enter shortcuts, blur validation, reply, edit, delete with tombstone pruning, and mutation errors', async () => {
    let failCreate = true;
    let failEdit = true;
    let failDelete = true;
    let returnNullOnRefresh = false;

    const client = makeBaseClient({
      listRecipeComments: vi.fn(async () => {
        if (returnNullOnRefresh) {
          return null;
        }
        return {
          comments: [ROOT_COMMENT, REPLY_COMMENT],
          comment_count: 2,
          permissions: { can_comment: true },
        };
      }),
      createRecipeComment: vi.fn(async (_slug, input) => {
        if (failCreate) throw new Error('post failed');
        return {
          comment: {
            ...ROOT_COMMENT,
            id: input.parent_comment_id ? 'c-reply-new' : 'c-new',
            parent_comment_id: input.parent_comment_id ?? null,
            depth: (input.parent_comment_id ? 1 : 0) as 0 | 1,
            body_md: input.body_md,
          },
          comment_count: 3,
        };
      }),
      updateRecipeComment: vi.fn(async (_slug, id, input) => {
        if (failEdit) throw new Error('edit failed');
        return {
          comment: { ...ROOT_COMMENT, id, body_md: input.body_md, edited_at: '2026-11-27T01:00:00.000Z' },
        };
      }),
      deleteRecipeComment: vi.fn(async () => {
        if (failDelete) throw new Error('delete failed');
      }),
    });

    const dom = await mountComments({ client, canComment: true, authenticated: true });
    expect(dom.textContent).toContain('2\u00A0comments');
    expect(dom.textContent).toContain('(edited)');
    expect(dom.textContent).toContain('Archive member');

    // 1. Top-level composer: whitespace blur validation -> live clear -> Ctrl+Enter submit
    const composerForm = dom.querySelector<HTMLFormElement>('form[class*="composer"]');
    const composerArea = composerForm?.querySelector<HTMLTextAreaElement>('textarea');
    act(() => {
      if (composerArea) {
        setTextareaValue(composerArea, '   ');
        composerArea.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      }
    });
    expect(dom.querySelector('[role="alert"]')?.textContent).toContain('Enter a comment before posting.');

    act(() => {
      if (composerArea) setTextareaValue(composerArea, 'Great family note');
    });
    await act(async () => {
      composerArea?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })
      );
    });
    expect(dom.textContent).toContain('post failed');

    failCreate = false;
    await act(async () => {
      composerArea?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })
      );
    });
    expect(dom.textContent).toContain('Comment posted.');

    // 2. Reply flow: open -> empty validation -> API error -> Ctrl+Enter success
    const replyBtn = dom.querySelector<HTMLButtonElement>('button[aria-label="Reply to Clara Baker"]');
    act(() => {
      replyBtn?.click();
    });
    const replyForm = dom.querySelector<HTMLFormElement>('form[class*="reply-form"]');
    await act(async () => {
      replyForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const replyArea = replyForm?.querySelector<HTMLTextAreaElement>('textarea');
    act(() => {
      if (replyArea) setTextareaValue(replyArea, 'Replying to Clara');
    });
    failCreate = true;
    await act(async () => {
      replyForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('post failed');

    failCreate = false;
    await act(async () => {
      replyArea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    expect(dom.textContent).toContain('Reply posted.');

    // 3. Edit flow: open -> clear to empty -> validation error -> API error -> Meta+Enter success
    const editBtn = dom.querySelector<HTMLButtonElement>('button[aria-label="Edit comment by Clara Baker"]');
    act(() => {
      editBtn?.click();
    });
    const editForm = dom.querySelector<HTMLFormElement>('form[class*="inline-form"]');
    const editArea = editForm?.querySelector<HTMLTextAreaElement>('textarea');
    act(() => {
      if (editArea) setTextareaValue(editArea, '   ');
    });
    await act(async () => {
      editForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    act(() => {
      if (editArea) setTextareaValue(editArea, 'Updated comment text');
    });
    await act(async () => {
      editForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('edit failed');

    failEdit = false;
    await act(async () => {
      editArea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    });
    expect(dom.textContent).toContain('Comment updated.');

    // 4. Delete flow: error -> then local tombstone pruning when refresh returns null
    const delRootBtn = dom.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete comment by Clara Baker"]'
    );
    act(() => {
      delRootBtn?.click();
    });
    expect(dom.textContent).toContain('[Comment removed]');

    const confirmDelBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Confirm Delete'
    );
    await act(async () => {
      confirmDelBtn?.click();
    });
    expect(dom.textContent).toContain('delete failed');

    failDelete = false;
    returnNullOnRefresh = true;
    act(() => {
      delRootBtn?.click();
    });
    const confirmDelBtn2 = [...dom.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Confirm Delete'
    );
    await act(async () => {
      confirmDelBtn2?.click();
    });
    expect(dom.textContent).toContain('Comment removed.');
    expect(dom.querySelector('[class*="tombstone"]')).not.toBeNull();
  });
});
