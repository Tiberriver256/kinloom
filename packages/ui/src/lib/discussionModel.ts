import type {
  CompleteResearchRequestInput,
  CreateDiscussionReplyInput,
  CreateDiscussionThreadInput,
  DiscussionAuthorRole,
  DiscussionComment,
  DiscussionEntityType,
  DiscussionThread,
  DiscussionThreadStatus,
  EntityType,
  ResearchQueueItem,
  TextQuoteAnchorResolution,
} from '@kinloom/core';

export interface DiscussionEntityListResponse {
  readonly entity_type: DiscussionEntityType;
  readonly entity_id: string;
  readonly current_revision_id: number;
  readonly entity_revisions?: Readonly<Record<string, number>> | undefined;
  readonly threads: readonly DiscussionThread[];
}

export interface CreateDiscussionThreadResponse {
  readonly thread: DiscussionThread;
}

export interface AddDiscussionReplyResponse {
  readonly comment: DiscussionComment;
}

export interface DeleteDiscussionCommentResponse {
  readonly deleted: true;
  readonly thread_deleted: boolean;
}

export interface RevisionSnapshotResponse {
  readonly revision_id: number;
  readonly entity_type: EntityType;
  readonly entity_id: string;
  readonly created_at: string;
  readonly summary: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface ResearchQueueCounts {
  readonly all: number;
  readonly open: number;
  readonly in_progress: number;
  readonly answered: number;
}

export interface ResearchQueueCountsResponse {
  readonly counts: ResearchQueueCounts;
}

export interface ResearchQueueListResponse {
  readonly items: readonly ResearchQueueItem[];
  readonly counts: ResearchQueueCounts;
}

export interface ClaimResearchRequestResponse {
  readonly thread: DiscussionThread;
}

export interface CompleteResearchRequestResponse {
  readonly thread: DiscussionThread;
  readonly email_sent: boolean;
  readonly email_skipped_reason?: string | undefined;
}

export interface DiscussionPreferencesResponse {
  readonly research_email_opt_out: boolean;
}

export interface DiscussionRequestOptions {
  readonly signal?: AbortSignal | undefined;
}

/**
 * Transport-agnostic port for Kinloom Discussion Mode, Revision Snapshots,
 * and Researcher Queue operations. Implemented by HTTP and static-unavailable adapters.
 */
export interface DiscussionsClient {
  readonly isAvailable: boolean;
  listDiscussions(
    entityType: DiscussionEntityType,
    entityId: string,
    options?: DiscussionRequestOptions
  ): Promise<DiscussionEntityListResponse | null>;
  createThread(
    entityType: DiscussionEntityType,
    entityId: string,
    input: CreateDiscussionThreadInput,
    options?: DiscussionRequestOptions
  ): Promise<CreateDiscussionThreadResponse>;
  addReply(
    threadId: string,
    input: CreateDiscussionReplyInput,
    options?: DiscussionRequestOptions
  ): Promise<AddDiscussionReplyResponse>;
  deleteComment(
    commentId: string,
    options?: DiscussionRequestOptions
  ): Promise<DeleteDiscussionCommentResponse>;
  getRevisionSnapshot(
    revisionId: number,
    options?: DiscussionRequestOptions
  ): Promise<RevisionSnapshotResponse>;
  getResearchRequestCounts(options?: DiscussionRequestOptions): Promise<ResearchQueueCountsResponse | null>;
  listResearchRequests(
    status?: DiscussionThreadStatus,
    options?: DiscussionRequestOptions
  ): Promise<ResearchQueueListResponse | null>;
  claimResearchRequest(
    threadId: string,
    options?: DiscussionRequestOptions
  ): Promise<ClaimResearchRequestResponse>;
  completeResearchRequest(
    threadId: string,
    input: CompleteResearchRequestInput,
    options?: DiscussionRequestOptions
  ): Promise<CompleteResearchRequestResponse>;
  getPreferences(options?: DiscussionRequestOptions): Promise<DiscussionPreferencesResponse | null>;
  setPreferences(
    input: { readonly research_email_opt_out: boolean },
    options?: DiscussionRequestOptions
  ): Promise<DiscussionPreferencesResponse>;
}

export interface DiscussionUrlState {
  readonly isDiscussionMode: boolean;
  readonly threadId: string | null;
}

export function parseDiscussionUrlParams(search: string): DiscussionUrlState {
  const params = new URLSearchParams(search);
  const rawThread = params.get('thread')?.trim() ?? '';
  const threadId = rawThread.length > 0 ? rawThread : null;
  const rawMode = params.get('discussion')?.trim().toLowerCase() ?? '';
  const modeOn = rawMode === '1' || rawMode === 'true' || rawMode === 'on' || threadId !== null;
  return {
    isDiscussionMode: modeOn,
    threadId,
  };
}

export function buildDiscussionUrlSearch(
  currentSearch: string,
  next: { readonly isDiscussionMode: boolean; readonly threadId?: string | null | undefined }
): string {
  const params = new URLSearchParams(currentSearch);
  if (next.isDiscussionMode) {
    params.set('discussion', '1');
    if (next.threadId) {
      params.set('thread', next.threadId);
    } else if (next.threadId === null) {
      params.delete('thread');
    }
  } else {
    params.delete('discussion');
    params.delete('thread');
  }
  const serialized = params.toString();
  return serialized ? `?${serialized}` : '';
}

const SENSITIVE_SHARE_QUERY_PARAM_PATTERN =
  /^(?:og|code|magic|next)$|(?:token|secret|password|auth|session|invite|sig|key)/i;

function stripOuterSlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 47) {
    start += 1;
  }
  while (end > start && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(start, end);
}

function normalizeBaseUrlPrefix(rawBaseUrl: string | undefined): string {
  let candidate = rawBaseUrl?.trim() ?? '';
  if (!candidate) {
    return '';
  }
  if (/^https?:\/\//i.test(candidate)) {
    try {
      candidate = new URL(candidate).pathname;
    } catch {
      return '';
    }
  }
  while (candidate.startsWith('./')) {
    candidate = candidate.slice(2);
  }
  const stripped = stripOuterSlashes(candidate);
  if (!stripped || stripped === '.') {
    return '';
  }
  const segments = stripped.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (segments.length === 0 || segments.some((seg) => seg === '..')) {
    return '';
  }
  return `/${segments.join('/')}`;
}

function sanitizeShareSearch(rawSearch: string): string {
  const params = new URLSearchParams(rawSearch);
  for (const key of [...params.keys()]) {
    if (SENSITIVE_SHARE_QUERY_PARAM_PATTERN.test(key)) {
      params.delete(key);
    }
  }
  const serialized = params.toString();
  return serialized ? `?${serialized}` : '';
}

function canonicalizeSharePathname(pathname: string, opaquePersonId?: string): string {
  const cleanPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const safeOpaqueId = opaquePersonId?.trim();
  if (!safeOpaqueId) {
    return cleanPath;
  }
  const segments = cleanPath.split('/');
  const personSegIdx = segments.lastIndexOf('person');
  if (personSegIdx !== -1 && personSegIdx + 1 < segments.length && segments[personSegIdx + 1]) {
    segments[personSegIdx + 1] = encodeURIComponent(safeOpaqueId);
    return segments.join('/');
  }
  return cleanPath;
}

export function buildDiscussionThreadUrl(params: {
  readonly pathname: string;
  readonly search: string;
  readonly threadId: string;
  readonly baseUrl?: string | undefined;
  readonly origin?: string | undefined;
  readonly opaquePersonId?: string | undefined;
}): string {
  const safeSearch = sanitizeShareSearch(params.search);
  const nextSearch = buildDiscussionUrlSearch(safeSearch, {
    isDiscussionMode: true,
    threadId: params.threadId,
  });
  const basePrefix = normalizeBaseUrlPrefix(params.baseUrl);
  const cleanPath = canonicalizeSharePathname(params.pathname, params.opaquePersonId);
  const fullPath =
    basePrefix && cleanPath !== basePrefix && !cleanPath.startsWith(`${basePrefix}/`)
      ? `${basePrefix}${cleanPath}`
      : cleanPath;
  const origin = params.origin?.trim() ?? '';
  return `${origin}${fullPath}${nextSearch}`;
}

export interface DiscussionPermissions {
  readonly isAvailable: boolean;
  readonly canView: boolean;
  readonly canContribute: boolean;
  readonly canManageResearch: boolean;
  readonly isGuestPass: boolean;
  readonly isAdmin: boolean;
  readonly currentUserName: string | null;
}

export interface DiscussionSessionLike {
  readonly authenticated: boolean;
  readonly principal_kind: 'anonymous' | 'invite_viewer' | 'user';
  readonly role?: 'admin' | 'editor' | 'viewer' | undefined;
  readonly displayName?: string | undefined;
  readonly email?: string | undefined;
}

export function resolveDiscussionPermissions(
  session: DiscussionSessionLike | null | undefined,
  isAvailable: boolean
): DiscussionPermissions {
  if (!isAvailable) {
    return {
      isAvailable: false,
      canView: false,
      canContribute: false,
      canManageResearch: false,
      isGuestPass: false,
      isAdmin: false,
      currentUserName: null,
    };
  }
  const isSignedInUser = Boolean(session?.authenticated && session.principal_kind === 'user');
  const isGuestPass = Boolean(session && session.principal_kind === 'invite_viewer');
  const role = session?.role;
  const isAdmin = isSignedInUser && role === 'admin';
  const canManageResearch = isSignedInUser && (role === 'editor' || role === 'admin');
  return {
    isAvailable: true,
    canView: true,
    canContribute: isSignedInUser,
    canManageResearch,
    isGuestPass,
    isAdmin,
    currentUserName: session?.displayName ?? session?.email ?? null,
  };
}

export type ThreadRevisionBadge =
  | { readonly kind: 'current'; readonly label: string }
  | { readonly kind: 'reanchored'; readonly label: string }
  | { readonly kind: 'outdated'; readonly label: string };

export function computeThreadRevisionBadge(
  matched: boolean,
  originRevisionId: number,
  currentRevisionId: number
): ThreadRevisionBadge {
  if (!matched) {
    return {
      kind: 'outdated',
      label: `Outdated · from Rev #${originRevisionId}`,
    };
  }
  if (originRevisionId < currentRevisionId) {
    return {
      kind: 'reanchored',
      label: `Anchored · added on Rev #${originRevisionId}`,
    };
  }
  return {
    kind: 'current',
    label: `Rev #${originRevisionId}`,
  };
}

export function computeTextQuoteRevisionBadge(
  resolution: TextQuoteAnchorResolution,
  currentRevisionId: number
): ThreadRevisionBadge {
  return computeThreadRevisionBadge(
    resolution.status === 'anchored',
    resolution.originRevisionId,
    currentRevisionId
  );
}

export function formatDiscussionAuthorRoleLabel(role: DiscussionAuthorRole): string {
  if (role === 'admin') {
    return 'Steward';
  }
  if (role === 'editor') {
    return 'Researcher';
  }
  return 'Family';
}

export function formatDiscussionStatusLabel(status: DiscussionThreadStatus): string {
  switch (status) {
    case 'open':
      return 'Open';
    case 'in_progress':
      return 'In Progress';
    case 'answered':
      return 'Answered';
    case 'resolved':
      return 'Resolved';
    case 'declined':
      return 'Declined';
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export interface DiscussionSummaryCounts {
  readonly totalThreads: number;
  readonly commentCount: number;
  readonly openResearchCount: number;
  readonly answeredResearchCount: number;
}

export function summarizeDiscussionCounts(threads: readonly DiscussionThread[]): DiscussionSummaryCounts {
  let commentCount = 0;
  let openResearchCount = 0;
  let answeredResearchCount = 0;
  for (const thread of threads) {
    if (thread.thread_kind === 'research_request') {
      if (thread.status === 'open' || thread.status === 'in_progress') {
        openResearchCount += 1;
      } else if (thread.status === 'answered') {
        answeredResearchCount += 1;
      }
    } else {
      commentCount += Math.max(1, thread.comments.filter((c) => c.deleted_at === null).length);
    }
  }
  return {
    totalThreads: threads.length,
    commentCount,
    openResearchCount,
    answeredResearchCount,
  };
}

export function formatCalloutSummaryText(counts: DiscussionSummaryCounts): string {
  const parts: string[] = [];
  if (counts.commentCount > 0) {
    parts.push(`${counts.commentCount} family ${counts.commentCount === 1 ? 'comment' : 'comments'}`);
  }
  if (counts.openResearchCount > 0) {
    parts.push(
      `${counts.openResearchCount} open research ${counts.openResearchCount === 1 ? 'request' : 'requests'}`
    );
  }
  if (parts.length === 0 && counts.answeredResearchCount > 0) {
    parts.push(
      `${counts.answeredResearchCount} answered research ${counts.answeredResearchCount === 1 ? 'request' : 'requests'}`
    );
  }
  if (parts.length === 0) {
    return 'Have a memory or question about this record?';
  }
  return parts.join(' · ');
}

export function buildDiscussionEntityHref(
  item: Pick<ResearchQueueItem, 'entity_type' | 'entity_slug' | 'entity_id' | 'thread_id'>
): string {
  const qs = `?discussion=1&thread=${encodeURIComponent(item.thread_id)}`;
  const slugOrId = encodeURIComponent(item.entity_slug || item.entity_id);
  switch (item.entity_type) {
    case 'person':
      return `/person/${slugOrId}${qs}`;
    case 'place':
      return `/place/${slugOrId}${qs}`;
    case 'event':
      return `/time${qs}`;
    case 'source':
      return `/evidence${qs}`;
    case 'media':
      return `/evidence${qs}`;
    case 'narrative': {
      const entitySlug = item.entity_slug.trim();
      const entityId = item.entity_id.trim();
      if (entitySlug.length > 0 && entitySlug !== entityId) {
        return `/person/${encodeURIComponent(entitySlug)}${qs}`;
      }
      return `/${qs}`;
    }
    default: {
      const _exhaustive: never = item.entity_type;
      return _exhaustive;
    }
  }
}

export interface PopoverRectLike {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface DiscussionViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface ClampedPopoverCoords {
  readonly left: number;
  readonly top: number;
  readonly placement: 'above' | 'below';
}

export function clampSelectionPopoverPosition(
  selectionRect: PopoverRectLike,
  viewport: DiscussionViewportSize,
  popoverSize: { readonly width: number; readonly height: number },
  margin = 10,
  topInset = margin
): ClampedPopoverCoords {
  const effectiveTopInset = Math.max(margin, topInset);
  const centerX = selectionRect.left + selectionRect.width / 2;
  const maxLeft = Math.max(margin, viewport.width - popoverSize.width - margin);
  const left = Math.round(Math.max(margin, Math.min(maxLeft, centerX - popoverSize.width / 2)));

  const aboveTop = selectionRect.top - popoverSize.height - 8;
  if (aboveTop >= effectiveTopInset) {
    return { left, top: Math.round(aboveTop), placement: 'above' };
  }

  const belowTop = selectionRect.top + selectionRect.height + 8;
  const maxTop = Math.max(effectiveTopInset, viewport.height - popoverSize.height - margin);
  return {
    left,
    top: Math.round(Math.max(effectiveTopInset, Math.min(maxTop, belowTop))),
    placement: 'below',
  };
}

export interface MobileDockedPlacement {
  readonly dock: 'top' | 'bottom';
  readonly topPx: number | null;
  readonly bottomPx: number | null;
}

const OS_CALLOUT_CLEARANCE_ABOVE_PX = 76;
const OS_HANDLES_CLEARANCE_BELOW_PX = 40;
const MOBILE_BOTTOM_CHROME_SAFE_PX = 84;

/**
 * Picks a full-width mobile docked position for the text-selection action bar that is
 * disjoint from Android/iOS OS floating selection callouts (above selection),
 * touch teardrop handles (below selection), Chrome Touch-to-Search (bottom 76px),
 * and the sticky top header. Prefers top-docked directly below the sticky header.
 */
export function resolveMobileDockedSelectionPlacement(
  selectionRect: PopoverRectLike,
  viewport: DiscussionViewportSize,
  stickyHeaderBottom: number,
  barHeight = 96
): MobileDockedPlacement {
  const topDockTop = Math.max(4, Math.ceil(stickyHeaderBottom) + 4);
  const topDockBottom = topDockTop + barHeight;
  const selTop = selectionRect.top;
  const selBottom = selectionRect.top + selectionRect.height;

  // Prefer top dock directly below the sticky header whenever OS callout above selection stays clear.
  if (selTop - OS_CALLOUT_CLEARANCE_ABOVE_PX >= topDockBottom) {
    return { dock: 'top', topPx: topDockTop, bottomPx: null };
  }

  // When selection is high in the viewport, dock cleanly above the 76px mobile bottom browser bar.
  const bottomDockBottom = viewport.height - MOBILE_BOTTOM_CHROME_SAFE_PX;
  const bottomDockTop = bottomDockBottom - barHeight;
  if (selBottom + OS_HANDLES_CLEARANCE_BELOW_PX <= bottomDockTop) {
    return { dock: 'bottom', topPx: null, bottomPx: MOBILE_BOTTOM_CHROME_SAFE_PX };
  }

  // Fallback for tall multi-line selections spanning most of the viewport: dock where clearance is larger.
  const topSpace = selTop - topDockTop;
  const bottomSpace = bottomDockBottom - selBottom;
  if (bottomSpace >= topSpace) {
    return { dock: 'bottom', topPx: null, bottomPx: MOBILE_BOTTOM_CHROME_SAFE_PX };
  }
  return { dock: 'top', topPx: topDockTop, bottomPx: null };
}

export function extractSnapshotFieldText(
  data: Readonly<Record<string, unknown>>,
  field: string,
  fallbackQuote?: string
): string {
  const direct = data[field];
  if (typeof direct === 'string' && direct.trim().length > 0) {
    return direct;
  }

  if (field.startsWith('narrative.')) {
    const bodyMd = data['body_md'];
    if (typeof bodyMd === 'string' && bodyMd.trim().length > 0) {
      return bodyMd;
    }
  }

  const candidateKeys = ['body_md', 'biography', 'summary', 'notes', 'description', 'caption', 'full_name'];
  const collected: string[] = [];
  for (const key of candidateKeys) {
    const val = data[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      collected.push(val.trim());
    }
  }
  if (collected.length > 0) {
    return collected.join('\n\n');
  }

  const stringEntries: string[] = [];
  for (const [key, val] of Object.entries(data)) {
    if (typeof val === 'string' && val.trim().length > 0) {
      stringEntries.push(`${key}: ${val.trim()}`);
    }
  }
  if (stringEntries.length > 0) {
    return stringEntries.join('\n');
  }
  return fallbackQuote ?? '';
}

export function formatDiscussionTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export const ROLE_DESCRIPTIONS: Readonly<Record<DiscussionAuthorRole, string>> = {
  viewer: 'Viewer — Read, comment & request research',
  editor: 'Editor — Edit records & answer research requests',
  admin: 'Admin — Full archive stewardship',
};

export function formatUserRoleShortLabel(role: DiscussionAuthorRole): string {
  if (role === 'admin') {
    return 'Admin';
  }
  if (role === 'editor') {
    return 'Editor';
  }
  return 'Viewer';
}
