import { isAudioEpisodeOgRoutePath } from '@kinloom/core';
import {
  applyAudioTimestampToggle,
  middleTruncateUrl,
  parseAudioTimestampFromPath,
} from '../shareHelpers.js';
import { buildOgCardAltText, buildOgCardDownloadFilename, resolveOgCardImagePath } from './ogCardHelpers.js';
import type { ShareCardCaptionMode } from './ShareCardPreview.js';
import type { ShareEmailComposerProps, ShareEmailNotice } from './ShareEmailComposer.js';
import {
  appendOgPreviewKey,
  buildPlainUrl,
  isOgPreviewablePath,
  type ShareUrlLocation,
} from './shareUrlHelpers.js';

export type { ShareUrlLocation };

export interface ShareEmailComposerState {
  readonly emailComposerOpen: boolean;
  readonly emailRecipient: string;
  readonly emailPersonalNote: string;
  readonly isSendingEmail: boolean;
  readonly emailNotice: ShareEmailNotice | null;
  readonly toggleEmailComposer: () => void;
  readonly setEmailRecipient: (value: string) => void;
  readonly setEmailPersonalNote: (value: string) => void;
  readonly handleSendShareEmail: (params: {
    readonly includeInvite: boolean;
    readonly nativeShareAvailable: boolean;
    readonly pageTitle?: string | undefined;
    readonly isLiving: boolean;
  }) => Promise<void> | void;
}

export function deriveShareModalFlags(params: {
  readonly isPrivate: boolean;
  readonly isLiving?: boolean | undefined;
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly canMintInvite: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly plainLinkOnly: boolean;
  readonly inviteShareUrl: string | null;
  readonly loadingInvite: boolean;
  readonly inviteError: string | null;
  readonly ogPreviewKey: string | null;
  readonly ogKeySettled: boolean;
  readonly viewportWidth?: number | undefined;
  readonly nativeShareAvailable: boolean;
  readonly isCoarsePointerMobile: boolean;
  readonly location?: ShareUrlLocation | null | undefined;
}) {
  const includeInvite = params.canMintInvite && !params.plainLinkOnly;
  const plainUrl = buildPlainUrl(
    params.mode === 'archive' ? '/' : params.targetPath,
    params.baseUrl,
    params.location ?? null
  );
  const directUrl = appendOgPreviewKey(plainUrl, params.ogPreviewKey);
  const effectiveUrl = includeInvite ? (params.inviteShareUrl ?? directUrl) : directUrl;
  const urlPreviewMaxChars = params.viewportWidth !== undefined && params.viewportWidth < 480 ? 32 : 44;
  const nativeShareAvailable = params.nativeShareAvailable;
  const showSmsFallback = params.isCoarsePointerMobile && !nativeShareAvailable;
  const isPreparingInvite =
    includeInvite && (params.loadingInvite || (!params.inviteShareUrl && !params.inviteError));
  const isPreparingDirect = !includeInvite && params.canMintOgPreviewKey && !params.ogKeySettled;
  const linkReady = includeInvite ? Boolean(params.inviteShareUrl) : !isPreparingDirect;
  const isPreparing = isPreparingInvite || isPreparingDirect;
  const hasInviteError = Boolean(params.inviteError && includeInvite);
  const showPrivacyCue = params.isPrivate && includeInvite;
  const showAccountRequiredNotice = params.isPrivate && !params.canMintInvite;
  const showAccessToggle = params.canMintInvite && params.mode === 'page';
  const linkPreviewText = isPreparing
    ? 'Preparing link…'
    : middleTruncateUrl(effectiveUrl, urlPreviewMaxChars);
  return {
    includeInvite,
    effectiveUrl,
    nativeShareAvailable,
    showSmsFallback,
    linkReady,
    isPreparing,
    hasInviteError,
    showPrivacyCue,
    showAccountRequiredNotice,
    showAccessToggle,
    linkPreviewText,
  };
}

export function deriveShareInviteCapabilities(params: {
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly currentPathWithSearch?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly isLiving: boolean;
  readonly buildMode?: string | undefined;
  readonly session?:
    | { readonly authenticated?: boolean; readonly principal_kind?: string; readonly role?: string }
    | null
    | undefined;
  readonly canCreateInvites?: boolean | undefined;
  readonly emailConfigured: boolean;
  readonly hasGetOrCreatePersonalShareInvite: boolean;
  readonly hasMintOgPreviewKey: boolean;
  readonly hasSendPersonalShareInviteEmail: boolean;
}): {
  readonly isPrivate: boolean;
  readonly effectiveTargetPath: string | undefined;
  readonly canMintInvite: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly canSendShareEmail: boolean;
} {
  const isPrivate = params.buildMode === 'private';
  const effectiveTargetPath =
    params.mode === 'page' ? (params.targetPath ?? params.currentPathWithSearch) : undefined;
  const canCreate =
    params.canCreateInvites ??
    Boolean(params.session?.authenticated && params.session.principal_kind === 'user');
  const canMintInvite = Boolean(isPrivate && canCreate && params.hasGetOrCreatePersonalShareInvite);
  const canMintOgPreviewKey = Boolean(
    isPrivate &&
      !params.isLiving &&
      params.mode === 'page' &&
      params.session?.authenticated &&
      params.hasMintOgPreviewKey &&
      isOgPreviewablePath(effectiveTargetPath, params.baseUrl)
  );
  const canSendShareEmail = Boolean(
    params.emailConfigured &&
      params.session?.authenticated &&
      params.session.principal_kind === 'user' &&
      (params.session.role === 'admin' || params.session.role === 'editor') &&
      params.hasSendPersonalShareInviteEmail
  );
  return { isPrivate, effectiveTargetPath, canMintInvite, canMintOgPreviewKey, canSendShareEmail };
}

export function resolvePreviewCardMode(params: {
  readonly mode: 'archive' | 'page';
  readonly isPrivate: boolean;
  readonly canMintInvite: boolean;
  readonly plainLinkOnly: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly ogKeySettled: boolean;
  readonly ogPreviewKey: string | null;
}): 'archive' | 'page' {
  const includeInvite = params.canMintInvite && !params.plainLinkOnly;
  const recipientReceivesSiteCard =
    params.isPrivate &&
    !includeInvite &&
    (!params.canMintOgPreviewKey || (params.ogKeySettled && !params.ogPreviewKey));
  return recipientReceivesSiteCard ? 'archive' : params.mode;
}

export function resolvePreviewCaptionMode(params: {
  readonly mode: 'archive' | 'page';
  readonly isLiving: boolean;
  readonly isPrivate: boolean;
  readonly includeInvite: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly ogKeySettled: boolean;
  readonly ogPreviewKey: string | null;
}): ShareCardCaptionMode {
  if (params.isLiving) {
    return 'living';
  }
  if (params.isPrivate && params.includeInvite) {
    return 'private-invite';
  }
  if (
    params.isPrivate &&
    !params.includeInvite &&
    params.mode === 'page' &&
    (!params.canMintOgPreviewKey || (params.ogKeySettled && !params.ogPreviewKey))
  ) {
    return 'private-generic';
  }
  return 'default';
}

export function resolveAudioTimestampTarget(
  mode: 'archive' | 'page',
  targetPath: string | undefined,
  includeTimestamp: boolean,
  currentPathWithSearch?: string | undefined
): {
  readonly showTimestampToggle: boolean;
  readonly timestampSeconds: number;
  readonly toggledTargetPath: string | undefined;
} {
  const rawTargetPath = mode === 'page' ? (targetPath ?? currentPathWithSearch) : undefined;
  const audioTimestampInfo = parseAudioTimestampFromPath(rawTargetPath);
  const showTimestampToggle =
    mode === 'page' && audioTimestampInfo.hasAudio && audioTimestampInfo.timestampSeconds > 0;
  const toggledTargetPath = showTimestampToggle
    ? applyAudioTimestampToggle(rawTargetPath, includeTimestamp)
    : rawTargetPath;
  return {
    showTimestampToggle,
    timestampSeconds: audioTimestampInfo.timestampSeconds,
    toggledTargetPath,
  };
}

export function buildShareEmailComposerProps(params: {
  readonly canSendShareEmail: boolean;
  readonly state: ShareEmailComposerState;
  readonly linkReady: boolean;
  readonly isPreparing: boolean;
  readonly includeInvite: boolean;
  readonly nativeShareAvailable: boolean;
  readonly pageTitle?: string | undefined;
  readonly isLiving: boolean;
}): ShareEmailComposerProps | undefined {
  if (!params.canSendShareEmail) {
    return undefined;
  }
  return {
    open: params.state.emailComposerOpen,
    includeInvite: params.includeInvite,
    recipientEmail: params.state.emailRecipient,
    personalNote: params.state.emailPersonalNote,
    isSending: params.state.isSendingEmail,
    disabled: !params.linkReady || params.isPreparing,
    notice: params.state.emailNotice,
    onToggle: params.state.toggleEmailComposer,
    onRecipientEmailChange: params.state.setEmailRecipient,
    onPersonalNoteChange: params.state.setEmailPersonalNote,
    onSubmit: () => {
      void params.state.handleSendShareEmail({
        includeInvite: params.includeInvite,
        nativeShareAvailable: params.nativeShareAvailable,
        pageTitle: params.pageTitle,
        isLiving: params.isLiving,
      });
    },
  };
}

export function deriveShareCardMetadata(params: {
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly dynamicOg?: boolean | undefined;
  readonly prerenderedStaticOg?: boolean | undefined;
  readonly pageTitle?: string | undefined;
  readonly archiveTitle: string;
  readonly isLiving: boolean;
  readonly isPrivate: boolean;
  readonly canMintInvite: boolean;
  readonly plainLinkOnly: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly ogKeySettled: boolean;
  readonly ogPreviewKey: string | null;
}) {
  const previewCardMode = resolvePreviewCardMode({
    mode: params.mode,
    isPrivate: params.isPrivate,
    canMintInvite: params.canMintInvite,
    plainLinkOnly: params.plainLinkOnly,
    canMintOgPreviewKey: params.canMintOgPreviewKey,
    ogKeySettled: params.ogKeySettled,
    ogPreviewKey: params.ogPreviewKey,
  });
  const ogImagePath = resolveOgCardImagePath({
    mode: previewCardMode,
    targetPath: params.targetPath,
    baseUrl: params.baseUrl,
    dynamicOg: params.dynamicOg,
    prerenderedStaticOg: Boolean(params.prerenderedStaticOg),
    isLiving: params.isLiving,
  });
  const showEpisodePreviewCardHint = Boolean(
    !params.isLiving &&
      (params.canMintOgPreviewKey ||
        (Boolean(params.dynamicOg) &&
          ogImagePath !== null &&
          isAudioEpisodeOgRoutePath(params.targetPath, params.baseUrl)))
  );
  const downloadFilename = buildOgCardDownloadFilename({
    mode: previewCardMode,
    pageTitle: params.pageTitle,
    archiveTitle: params.archiveTitle,
    isLiving: params.isLiving,
  });
  const altText = buildOgCardAltText({
    mode: previewCardMode,
    pageTitle: params.pageTitle,
    archiveTitle: params.archiveTitle,
    isLiving: params.isLiving,
  });
  const includeInvite = params.canMintInvite && !params.plainLinkOnly;
  const captionMode = resolvePreviewCaptionMode({
    mode: params.mode,
    isLiving: params.isLiving,
    isPrivate: params.isPrivate,
    includeInvite,
    canMintOgPreviewKey: params.canMintOgPreviewKey,
    ogKeySettled: params.ogKeySettled,
    ogPreviewKey: params.ogPreviewKey,
  });
  const copyMessageFeedback = includeInvite ? 'Invite message copied.' : 'Message copied.';
  return {
    ogImagePath,
    showEpisodePreviewCardHint,
    downloadFilename,
    altText,
    captionMode,
    copyMessageFeedback,
  };
}
