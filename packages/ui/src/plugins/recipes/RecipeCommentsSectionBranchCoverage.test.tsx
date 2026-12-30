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
import type { UiRecipeComment } from '../../lib/recipes/comments.js';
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
    expect(domNoList.textContent).toContain('Comments are read-only in this archive.');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const domRestricted = await mountComments({
      client: makeBaseClient({
        createRecipeComment: vi.fn(),
      }),
      canComment: false,
      authenticated: true,
    });
    expect(domRestricted.textContent).toContain('Comments are currently restricted on this archive.');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const errDom = await mountComments({
      client: makeBaseClient({
        createRecipeComment: vi.fn(),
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
        composerArea.focus();
        setTextareaValue(composerArea, '   ');
        composerArea.blur();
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

  it('resets scope cleanly on recipeSlug changes without effect setState and shows admin tombstone preview when deleting another member comment', async () => {
    const otherRoot: UiRecipeComment = {
      ...ROOT_COMMENT,
      id: 'c-other',
      can_edit: false,
      can_delete: true,
    };
    const otherReply: UiRecipeComment = {
      ...REPLY_COMMENT,
      id: 'c-other-reply',
      parent_comment_id: 'c-other',
    };
    const listSpy = vi.fn(async (slug: string) =>
      slug === 'slug-a'
        ? { comments: [otherRoot, otherReply], comment_count: 2, permissions: { can_comment: true } }
        : { comments: [], comment_count: 0, permissions: { can_comment: false } }
    );
    const client = makeBaseClient({
      listRecipeComments: listSpy,
      createRecipeComment: vi.fn(),
      deleteRecipeComment: vi.fn(async () => {}),
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const renderSlug = async (recipeSlug: string, canComment: boolean) => {
      await act(async () => {
        root?.render(
          <MemoryRouter>
            <ArchiveProvider
              siteConfig={SITE_CONFIG}
              initialBundle={TEST_BUNDLE}
              session={{
                authenticated: true,
                role: 'admin',
                displayName: 'Admin Steward',
                email: 'admin@example.org',
              }}
            >
              <KinloomPluginProvider plugins={[]}>
                <RecipesPluginProvider
                  client={client}
                  basePath="/recipes"
                  pageTitle="Recipes"
                  pageDescription="Desc"
                  showIndexWidget={false}
                >
                  <RecipeCommentsSection
                    recipeSlug={recipeSlug}
                    initialCommentCount={0}
                    canComment={canComment}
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
    };

    await renderSlug('slug-a', true);
    const delBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete comment by Clara Baker"]'
    );
    act(() => {
      delBtn?.click();
    });
    expect(container.textContent).toContain('[Comment removed by an archive administrator]');

    // Switching recipeSlug immediately resets interaction & comments cleanly
    await renderSlug('slug-b', false);
    expect(container.textContent).toContain('No comments on this recipe yet.');
    expect(container.textContent).toContain('Comments are currently restricted on this archive.');

    // Delete fallback when listRecipeComments returns null prunes locally + static client without listRecipeComments
    const pruneClient: RecipesClient = {
      listRecipes: vi.fn(async () => ({
        recipes: [],
        total: 0,
        limit: 24,
        offset: 0,
        facets: { courses: [], eras: [], tags: [], ancestors: [] },
      })),
      getRecipe: vi.fn(async () => null),
      listRecipesByPerson: vi.fn(async () => null),
      listRecipeComments: vi
        .fn()
        .mockResolvedValueOnce({
          comments: [
            {
              ...ROOT_COMMENT,
              id: 'c_prune',
              body_md: 'Prune me locally',
              can_delete: true,
              can_edit: true,
            },
          ],
          comment_count: 1,
          permissions: { can_comment: true },
        })
        .mockResolvedValueOnce(null),
      createRecipeComment: vi.fn(async () => {
        throw 'non-error reply fail';
      }),
      updateRecipeComment: vi.fn(async () => {
        throw new Error('update failed');
      }),
      deleteRecipeComment: vi.fn(async () => undefined),
    };
    const renderWithClient = async (customClient: RecipesClient, slug: string): Promise<void> => {
      await act(async () => {
        root?.render(
          <MemoryRouter initialEntries={['/recipes']}>
            <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
              <KinloomPluginProvider plugins={[]}>
                <RecipesPluginProvider
                  client={customClient}
                  basePath="/recipes"
                  pageTitle="Recipes"
                  pageDescription="Desc"
                  showIndexWidget={false}
                >
                  <RecipeCommentsSection recipeSlug={slug} initialCommentCount={0} canComment />
                </RecipesPluginProvider>
              </KinloomPluginProvider>
            </ArchiveProvider>
          </MemoryRouter>
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
    };

    await renderWithClient(pruneClient, 'slug-prune');
    const delPruneBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete comment by Clara Baker"]'
    );
    act(() => {
      delPruneBtn?.click();
    });
    const confirmDel = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Confirm Delete'
    );
    await act(async () => {
      confirmDel?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Comment removed.');

    // Client with no listRecipeComments (read-only static archive)
    const noCommentsClient: RecipesClient = {
      listRecipes: vi.fn(async () => ({
        recipes: [],
        total: 0,
        limit: 24,
        offset: 0,
        facets: { courses: [], eras: [], tags: [], ancestors: [] },
      })),
      getRecipe: vi.fn(async () => null),
      listRecipesByPerson: vi.fn(async () => null),
    };
    await renderWithClient(noCommentsClient, 'slug-static');
    expect(container.textContent).toContain('No comments on this recipe yet.');
  });
});
