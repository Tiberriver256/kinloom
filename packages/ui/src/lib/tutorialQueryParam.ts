const CHAPTER_ID_ALIASES: Readonly<Record<string, string>> = {
  'core-getting-started': 'core-navigation-search',
};

export function resolveTutorialChapterIdAlias(chapterId: string | null | undefined): string | null {
  if (!chapterId) {
    return null;
  }
  const trimmed = chapterId.trim();
  if (!trimmed) {
    return null;
  }
  return CHAPTER_ID_ALIASES[trimmed] ?? trimmed;
}

export function readTutorialQueryParam(search: string): string | null {
  if (!search) {
    return null;
  }
  const params = new URLSearchParams(search);
  const raw = params.get('tutorial');
  return resolveTutorialChapterIdAlias(raw);
}

export function stripTutorialQueryParam(search: string): string {
  if (!search) {
    return '';
  }
  const params = new URLSearchParams(search);
  if (!params.has('tutorial')) {
    return search;
  }
  params.delete('tutorial');
  const next = params.toString();
  return next ? `?${next}` : '';
}
