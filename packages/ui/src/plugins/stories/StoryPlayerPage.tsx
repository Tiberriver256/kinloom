import type { SpecialtyStory, StoryCitation } from '@kinloom/core';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArchivalEmptyState, ArchivalModal, ArchivalToast } from '../../components/ArchivalPrimitives.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { SharePageButton } from '../../components/SharePageButton.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { useManagedTimeout } from '../../hooks/useTransientFlag.js';
import { cx, joinClasses } from '../../lib/cx.js';
import {
  clearFieldError,
  type FieldErrorMap,
  focusFirstInvalidControl,
  getFirstFieldError,
} from '../../lib/formValidation.js';
import { formatStoryFormatLabel } from '../../lib/storiesModel.js';
import { DocumentaryPlayer } from './DocumentaryPlayer.js';
import { MapJourneyPlayer } from './MapJourneyPlayer.js';
import { ScrollStoryPlayer } from './ScrollStoryPlayer.js';
import styles from './Stories.module.css';
import { useStoriesPlugin } from './StoriesContext.js';
import { StoryDraftEditorPanel } from './StoryDraftEditorPanel.js';
import { StoryCitationsFooter } from './StoryPlayerShared.js';
import { StoryPrintBooklet } from './StoryPrintBooklet.js';
import {
  applyStoryEditorDraft,
  clearStoredStoryDraft,
  isStoryDraftDirty,
  loadStoredStoryDraft,
  type StoryDraftFieldKey,
  type StoryEditorDraft,
  saveStoredStoryDraft,
  storyToEditorDraft,
  validateStoryEditorDraftFields,
} from './storyDraftHelpers.js';

const EMPTY_STORY_FIELD_ERRORS: FieldErrorMap<StoryDraftFieldKey> = {};
const PRINT_IMAGE_WAIT_TIMEOUT_MS = 3000;

function waitForImages(
  images: readonly HTMLImageElement[],
  timeoutMs: number,
  signal: AbortSignal
): Promise<void> {
  if (images.length === 0 || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let remaining = images.length;
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(timerId);
      signal.removeEventListener('abort', finish);
      for (const img of images) {
        img.removeEventListener('load', onImageSettled);
        img.removeEventListener('error', onImageSettled);
      }
    };

    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve();
    };

    const onImageSettled = (): void => {
      remaining -= 1;
      if (remaining <= 0) {
        finish();
      }
    };

    const timerId = setTimeout(finish, timeoutMs);
    signal.addEventListener('abort', finish, { once: true });

    for (const img of images) {
      if (img.complete) {
        onImageSettled();
      } else {
        img.addEventListener('load', onImageSettled, { once: true });
        img.addEventListener('error', onImageSettled, { once: true });
      }
    }
  });
}

export const StoryPlayerPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { siteConfig } = useArchiveData();
  const { client, basePath } = useStoriesPlugin();
  const [publishedStory, setPublishedStory] = useState<SpecialtyStory | null>(null);
  const [story, setStory] = useState<SpecialtyStory | null>(null);
  const [loading, setLoading] = useState(true);

  const storyPageTitle = story?.title ?? (!loading ? 'Story Not Found' : undefined);
  useDocumentTitle(storyPageTitle, {
    siteTitle: siteConfig.site.title,
    enabled: !loading && Boolean(storyPageTitle),
  });

  const [editing, setEditing] = useState(false);
  const [draftBaseline, setDraftBaseline] = useState<StoryEditorDraft | null>(null);
  const [draft, setDraft] = useState<StoryEditorDraft | null>(null);
  const [hasSavedLocalDraft, setHasSavedLocalDraft] = useState(false);
  const [draftValidationError, setDraftValidationError] = useState<string | null>(null);
  const [draftFieldErrors, setDraftFieldErrors] =
    useState<FieldErrorMap<StoryDraftFieldKey>>(EMPTY_STORY_FIELD_ERRORS);
  const [draftToast, setDraftToast] = useState<string | null>(null);
  const [leaveTarget, setLeaveTarget] = useState<'index' | 'close_editor' | null>(null);
  const [printBookletMounted, setPrintBookletMounted] = useState(false);
  const mainRef = useRef<HTMLElement | null>(null);
  const editorFormRef = useRef<HTMLFormElement | null>(null);
  const printAbortControllerRef = useRef<AbortController | null>(null);
  const printingRef = useRef(false);
  const awaitingPrintImagesRef = useRef(false);
  const invalidFocusTimer = useManagedTimeout();

  useEffect(() => {
    printAbortControllerRef.current?.abort();
    printAbortControllerRef.current = null;
    printingRef.current = false;
    awaitingPrintImagesRef.current = false;
    setPrintBookletMounted(false);
    setEditing(false);
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setDraftToast(null);
    setLeaveTarget(null);
    if (!slug) {
      setPublishedStory(null);
      setStory(null);
      setDraftBaseline(null);
      setDraft(null);
      setHasSavedLocalDraft(false);
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    void client
      .getStory(slug, { signal: controller.signal })
      .then((res) => {
        if (cancelled) {
          return;
        }
        setPublishedStory(res);
        if (res) {
          const stored = loadStoredStoryDraft(slug);
          if (stored) {
            const hydrated = applyStoryEditorDraft(res, stored);
            setStory(hydrated);
            setDraftBaseline(stored);
            setDraft(stored);
            setHasSavedLocalDraft(true);
          } else {
            const initial = storyToEditorDraft(res);
            setStory(res);
            setDraftBaseline(initial);
            setDraft(initial);
            setHasSavedLocalDraft(false);
          }
        } else {
          setStory(null);
          setDraftBaseline(null);
          setDraft(null);
          setHasSavedLocalDraft(false);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setPublishedStory(null);
          setStory(null);
          setDraftBaseline(null);
          setDraft(null);
          setHasSavedLocalDraft(false);
          setLoading(false);
        }
      });
    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [client, slug]);

  const editorDirty = useMemo(
    () => Boolean(editing && draft && draftBaseline && isStoryDraftDirty(draft, draftBaseline)),
    [editing, draft, draftBaseline]
  );

  useEffect(() => {
    if (!editorDirty || typeof window === 'undefined') {
      return undefined;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return (): void => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [editorDirty]);

  const citationsById = useMemo(() => {
    const map = new Map<string, StoryCitation>();
    if (story) {
      for (const c of story.citations) {
        map.set(c.id, c);
      }
    }
    return map;
  }, [story]);

  const handleOpenEditor = (): void => {
    if (!story) return;
    const base = storyToEditorDraft(story);
    setDraftBaseline(base);
    setDraft(base);
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setEditing(true);
  };

  const handleSaveDraft = (): void => {
    if (!story || !publishedStory || !draft || !slug) {
      return;
    }
    const fieldErrors = validateStoryEditorDraftFields(draft);
    const firstError = getFirstFieldError(fieldErrors);
    if (firstError) {
      setDraftFieldErrors(fieldErrors);
      setDraftValidationError(firstError);
      invalidFocusTimer.schedule(() => {
        focusFirstInvalidControl(editorFormRef.current);
      }, 0);
      return;
    }
    const updatedStory = applyStoryEditorDraft(publishedStory, draft);
    const normalizedDraft = storyToEditorDraft(updatedStory);
    saveStoredStoryDraft(slug, normalizedDraft);
    setStory(updatedStory);
    setDraftBaseline(normalizedDraft);
    setDraft(normalizedDraft);
    setHasSavedLocalDraft(true);
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setEditing(false);
    setDraftToast('Story draft saved locally for preview.');
  };

  const handleResetToPublished = (): void => {
    if (!publishedStory || !slug) {
      return;
    }
    clearStoredStoryDraft(slug);
    const cleanDraft = storyToEditorDraft(publishedStory);
    setStory(publishedStory);
    setDraftBaseline(cleanDraft);
    setDraft(cleanDraft);
    setHasSavedLocalDraft(false);
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setEditing(false);
    setDraftToast('Restored published story.');
  };

  const handleRequestCloseEditor = (): void => {
    if (editorDirty) {
      setLeaveTarget('close_editor');
      return;
    }
    if (draftBaseline) {
      setDraft(draftBaseline);
    }
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setEditing(false);
  };

  const handleConfirmDiscard = (): void => {
    const target = leaveTarget;
    setLeaveTarget(null);
    if (draftBaseline) {
      setDraft(draftBaseline);
    }
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setEditing(false);
    if (target === 'index') {
      void navigate(basePath);
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const onBeforePrint = (): void => {
      flushSync(() => {
        setPrintBookletMounted(true);
      });
    };
    const onAfterPrint = (): void => {
      setPrintBookletMounted(false);
    };
    const onPrintMediaChange = (event: MediaQueryListEvent): void => {
      if (event.matches) {
        flushSync(() => {
          setPrintBookletMounted(true);
        });
      } else if (!awaitingPrintImagesRef.current) {
        setPrintBookletMounted(false);
      }
    };

    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    const mediaQuery = typeof window.matchMedia === 'function' ? window.matchMedia('print') : undefined;
    if (mediaQuery && typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', onPrintMediaChange);
    }

    return (): void => {
      printAbortControllerRef.current?.abort();
      printAbortControllerRef.current = null;
      printingRef.current = false;
      awaitingPrintImagesRef.current = false;
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      if (mediaQuery && typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', onPrintMediaChange);
      }
    };
  }, []);

  const handlePrint = (): void => {
    if (typeof window === 'undefined' || typeof window.print !== 'function' || printingRef.current) {
      return;
    }
    printingRef.current = true;
    flushSync(() => {
      setPrintBookletMounted(true);
    });
    const booklet = mainRef.current?.querySelector('[data-story-print-booklet]');
    const pendingImages = booklet
      ? Array.from(booklet.querySelectorAll('img')).filter((img) => !img.complete)
      : [];
    if (pendingImages.length === 0) {
      printingRef.current = false;
      window.print();
      return;
    }
    const controller = new AbortController();
    printAbortControllerRef.current = controller;
    awaitingPrintImagesRef.current = true;
    void waitForImages(pendingImages, PRINT_IMAGE_WAIT_TIMEOUT_MS, controller.signal).finally(() => {
      const aborted = controller.signal.aborted;
      if (printAbortControllerRef.current === controller) {
        printAbortControllerRef.current = null;
      }
      awaitingPrintImagesRef.current = false;
      printingRef.current = false;
      if (!aborted && typeof window !== 'undefined' && typeof window.print === 'function') {
        window.print();
      }
    });
  };

  return (
    <div>
      <ExplorerTopBar />
      <main ref={mainRef} id="main-content" tabIndex={-1} className={cx(styles, 'player-shell')}>
        <div className={cx(styles, 'player-topbar')}>
          <Link
            to={basePath}
            className={cx(styles, 'player-back-link')}
            onClick={(event) => {
              if (editorDirty) {
                event.preventDefault();
                setLeaveTarget('index');
              }
            }}
          >
            ← All Family Stories
          </Link>
          {story ? (
            <div className={cx(styles, 'player-topbar-actions')}>
              {hasSavedLocalDraft && <span className={cx(styles, 'story-draft-badge')}>Draft</span>}
              <span className={cx(styles, 'story-format-badge')}>{formatStoryFormatLabel(story.format)}</span>
              <SharePageButton
                pageTitle={story.title}
                className={joinClasses(cx(styles, 'player-btn'), 'print-hide')}
              />
              <button
                type="button"
                className={joinClasses(cx(styles, 'player-btn'), 'print-hide')}
                onClick={handlePrint}
              >
                Print Story
              </button>
              <button
                type="button"
                className={cx(styles, 'player-btn')}
                aria-expanded={editing}
                onClick={() => {
                  if (editing) {
                    handleRequestCloseEditor();
                  } else {
                    handleOpenEditor();
                  }
                }}
              >
                {editing ? 'Close Editor' : 'Edit Story'}
              </button>
            </div>
          ) : null}
        </div>

        {draftToast && (
          <ArchivalToast
            tone="success"
            message={draftToast}
            className="print-hide"
            onDismiss={() => {
              setDraftToast(null);
            }}
          />
        )}

        {loading ? (
          <p className={cx(styles, 'player-summary')}>Loading story…</p>
        ) : !story ? (
          <ArchivalEmptyState
            title="Story not found"
            description="We could not find this story in the archive."
          />
        ) : (
          <>
            <header className={cx(styles, 'player-header')}>
              <h1 className={cx(styles, 'player-title')}>{story.title}</h1>
              <p className={cx(styles, 'player-summary')}>{story.summary}</p>
            </header>

            {editing && draft ? (
              <StoryDraftEditorPanel
                formRef={editorFormRef}
                storyFormat={story.format}
                draft={draft}
                isDirty={editorDirty}
                hasSavedLocalDraft={hasSavedLocalDraft}
                validationError={draftValidationError}
                fieldErrors={draftFieldErrors}
                onChangeDraft={(next, clearedKey) => {
                  setDraft(next);
                  if (clearedKey) {
                    setDraftFieldErrors((prev) => clearFieldError(prev, clearedKey));
                  }
                  if (draftValidationError) {
                    setDraftValidationError(null);
                  }
                }}
                onSaveDraft={handleSaveDraft}
                onResetToPublished={handleResetToPublished}
                onRequestCancel={handleRequestCloseEditor}
              />
            ) : null}

            {story.format === 'documentary' ? (
              <DocumentaryPlayer key={story.id} story={story} citationsById={citationsById} />
            ) : story.format === 'scroll' ? (
              <ScrollStoryPlayer key={story.id} story={story} citationsById={citationsById} />
            ) : (
              <MapJourneyPlayer key={story.id} story={story} citationsById={citationsById} />
            )}

            {printBookletMounted ? <StoryPrintBooklet story={story} citationsById={citationsById} /> : null}

            <StoryCitationsFooter citations={story.citations} />
          </>
        )}

        <ArchivalModal
          open={leaveTarget !== null}
          title="Discard unsaved changes?"
          onClose={() => {
            setLeaveTarget(null);
          }}
        >
          <p className={cx(styles, 'player-summary')}>
            You have unsaved edits to this story draft. Leaving now will discard them.
          </p>
          <div className={cx(styles, 'story-editor-actions story-modal-actions')}>
            <button
              type="button"
              className={cx(styles, 'player-btn player-btn-danger')}
              onClick={handleConfirmDiscard}
            >
              Discard Changes
            </button>
            <button
              type="button"
              className={cx(styles, 'player-btn')}
              onClick={() => {
                setLeaveTarget(null);
              }}
            >
              Keep Editing
            </button>
          </div>
        </ArchivalModal>
      </main>
      <KinloomFooter />
    </div>
  );
};
