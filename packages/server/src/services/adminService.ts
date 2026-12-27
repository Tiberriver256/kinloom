import {
  type AccessControlStore,
  type AgentTokenScope,
  AgentTokenScopeSchema,
  type Clock,
  type EmailSender,
  type InviteRecord,
  isInviteActive,
  type KinloomSiteConfig,
  type PluginDatabaseFactory,
  type PublicAgentTokenRecord,
  type UserRecord,
  type UserRole,
  UserRoleSchema,
} from '@kinloom/core';
import { z } from 'zod';
import { randomBase64Url, sha256Hex } from '../crypto.js';
import { isValidBareEmailAddress } from '../email/archivalEmailPrimitives.js';
import {
  renderInviteEmail,
  renderWelcomeEmail,
  sanitizeOnboardingHeaderText,
} from '../email/onboardingEmails.js';
import { KinloomHttpError } from '../errors.js';
import type { ResolvedInvitePreviewDestination } from '../http/invitePreviewDestination.js';
import { appendOgPreviewKeyToUrl, OG_PREVIEW_QUERY_PARAM, signOgPreviewKey } from '../http/ogPreviewKey.js';
import { type KinloomServerPlugin, runPluginUserDeletedHooks } from '../http/pluginLifecycle.js';
import { sanitizeNextPath } from './authService.js';

function appendOgKeyPreservingHash(url: string, key: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete(OG_PREVIEW_QUERY_PARAM);
    parsed.searchParams.set(OG_PREVIEW_QUERY_PARAM, key);
    return parsed.toString();
  } catch {
    const hashIndex = url.indexOf('#');
    if (hashIndex === -1) {
      return appendOgPreviewKeyToUrl(url, key);
    }
    return `${appendOgPreviewKeyToUrl(url.slice(0, hashIndex), key)}${url.slice(hashIndex)}`;
  }
}

const SingleLineTextSchema = z.string().transform(sanitizeOnboardingHeaderText);

const CreateUserSchema = z.object({
  email: z.string().trim().pipe(z.email()),
  display_name: SingleLineTextSchema.pipe(z.string().min(1).max(200)),
  role: UserRoleSchema,
});

const UpdateUserSchema = z.object({
  role: UserRoleSchema,
  display_name: SingleLineTextSchema.pipe(z.string().min(1).max(200)).optional(),
});

const CreateInviteSchema = z.object({
  label: SingleLineTextSchema.pipe(z.string().min(1).max(200)),
  expires_in_days: z.number().int().min(1).max(3650).optional(),
  personal_note: z.string().trim().max(1000).optional(),
});

const SendInviteEmailSchema = z.object({
  recipient_email: z.string().trim(),
  personal_note: z.string().trim().max(1000).optional(),
});

const SendPersonalShareEmailSchema = z.object({
  recipient_email: z.string().trim(),
  personal_note: z.string().trim().max(1000).optional(),
  page_title: SingleLineTextSchema.pipe(z.string().max(200)).optional(),
  next: z.string().max(500).optional(),
  include_invite: z.boolean().optional(),
});

const DEFAULT_PERSONAL_EMAIL_MAX_PER_WINDOW = 10;
const DEFAULT_PERSONAL_EMAIL_WINDOW_MS = 60 * 60 * 1000;

const CreateAgentTokenSchema = z.object({
  label: z.string().trim().min(1).max(200),
  scope: AgentTokenScopeSchema,
});

export type { PublicAgentTokenRecord } from '@kinloom/core';

export interface AdminServiceDeps {
  repository: AccessControlStore;
  clock: Clock;
  emailSender?: EmailSender | undefined;
  siteConfig?: KinloomSiteConfig | undefined;
  mode?: 'private' | 'public' | undefined;
  sessionSecret?: string | undefined;
  resolveInviteDestination?:
    | ((nextPath: string, origin: string) => Promise<ResolvedInvitePreviewDestination | null>)
    | undefined;
  personalEmailMaxPerWindow?: number | undefined;
  personalEmailWindowMs?: number | undefined;
  plugins?: readonly KinloomServerPlugin[] | undefined;
  pluginDatabaseFactory?: PluginDatabaseFactory | undefined;
  onPluginError?: ((pluginId: string, error: unknown) => void) | undefined;
}

export class AdminService {
  private readonly repository: AccessControlStore;
  private readonly clock: Clock;
  private readonly emailSender?: EmailSender | undefined;
  private readonly siteConfig?: KinloomSiteConfig | undefined;
  private readonly mode: 'private' | 'public';
  private readonly sessionSecret?: string | undefined;
  private readonly resolveInviteDestination?:
    | ((nextPath: string, origin: string) => Promise<ResolvedInvitePreviewDestination | null>)
    | undefined;
  private readonly personalEmailMaxPerWindow: number;
  private readonly personalEmailWindowMs: number;
  private readonly fallbackPersonalEmailSendLog = new Map<string, number[]>();
  private readonly plugins: readonly KinloomServerPlugin[];
  private readonly pluginDatabaseFactory?: PluginDatabaseFactory | undefined;
  private readonly onPluginError?: ((pluginId: string, error: unknown) => void) | undefined;

  constructor(deps: AdminServiceDeps) {
    this.repository = deps.repository;
    this.clock = deps.clock;
    this.emailSender = deps.emailSender;
    this.siteConfig = deps.siteConfig;
    this.mode = deps.mode ?? 'private';
    this.sessionSecret = deps.sessionSecret;
    this.resolveInviteDestination = deps.resolveInviteDestination;
    this.personalEmailMaxPerWindow = deps.personalEmailMaxPerWindow ?? DEFAULT_PERSONAL_EMAIL_MAX_PER_WINDOW;
    this.personalEmailWindowMs = deps.personalEmailWindowMs ?? DEFAULT_PERSONAL_EMAIL_WINDOW_MS;
    this.plugins = deps.plugins ?? [];
    this.pluginDatabaseFactory = deps.pluginDatabaseFactory;
    this.onPluginError = deps.onPluginError;
  }

  private getSiteTitle(): string {
    return sanitizeOnboardingHeaderText(this.siteConfig?.site.title ?? '') || 'Family Archive';
  }

  private isTransactionalEmailConfigured(): boolean {
    return Boolean(
      this.emailSender &&
        this.emailSender.configured !== false &&
        typeof this.emailSender.sendEmail === 'function'
    );
  }

  private validateBareRecipientEmail(raw: string): string {
    const trimmed = raw.trim();
    if (!isValidBareEmailAddress(trimmed)) {
      throw new KinloomHttpError(400, 'INVALID_EMAIL', 'Please enter a valid recipient email address.');
    }
    return trimmed.toLowerCase();
  }

  private resolveValidReplyTo(raw?: string | undefined): string | undefined {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed || !isValidBareEmailAddress(trimmed)) {
      return undefined;
    }
    return trimmed.toLowerCase();
  }

  private async enforceAndRecordPersonalEmailRateLimit(senderEmail: string): Promise<void> {
    const key = senderEmail.trim().toLowerCase();
    const nowMs = this.clock.now().getTime();
    const sinceIso = new Date(nowMs - this.personalEmailWindowMs).toISOString();

    if (this.repository.countRecentPersonalShareEmails && this.repository.recordPersonalShareEmailSend) {
      const recentCount = await this.repository.countRecentPersonalShareEmails(key, sinceIso);
      if (recentCount >= this.personalEmailMaxPerWindow) {
        throw new KinloomHttpError(
          429,
          'RATE_LIMITED',
          'Hourly invite email limit reached. Copy the link directly or try again later.'
        );
      }
      await this.repository.recordPersonalShareEmailSend(key, this.clock.nowIso());
      return;
    }

    const cutoff = nowMs - this.personalEmailWindowMs;
    const recent = (this.fallbackPersonalEmailSendLog.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.personalEmailMaxPerWindow) {
      this.fallbackPersonalEmailSendLog.set(key, recent);
      throw new KinloomHttpError(
        429,
        'RATE_LIMITED',
        'Hourly invite email limit reached. Copy the link directly or try again later.'
      );
    }
    recent.push(nowMs);
    this.fallbackPersonalEmailSendLog.set(key, recent);
  }

  async listUsers(): Promise<readonly UserRecord[]> {
    return this.repository.listUsers();
  }

  async createUser(params: {
    email: string;
    display_name: string;
    role: UserRole;
    addedBy: string;
  }): Promise<UserRecord> {
    const parsed = CreateUserSchema.parse({
      email: params.email,
      display_name: params.display_name,
      role: params.role,
    });
    const normalizedEmail = parsed.email.toLowerCase();
    const existing = await this.repository.getUser(normalizedEmail);
    if (existing) {
      throw new KinloomHttpError(409, 'USER_EXISTS', `User '${normalizedEmail}' already exists.`);
    }

    return this.repository.upsertUser({
      email: normalizedEmail,
      display_name: parsed.display_name,
      role: parsed.role,
      added_by: params.addedBy,
      added_at: this.clock.nowIso(),
      last_login_at: null,
    });
  }

  async createUserWithDelivery(params: {
    email: string;
    display_name: string;
    role: UserRole;
    addedBy: string;
    addedByName?: string | undefined;
    origin?: string | undefined;
    send_welcome_email?: boolean | undefined;
  }): Promise<{ user: UserRecord; email_sent: boolean; email_error?: string }> {
    const user = await this.createUser({
      email: params.email,
      display_name: params.display_name,
      role: params.role,
      addedBy: params.addedBy,
    });

    if (!params.send_welcome_email) {
      return { user, email_sent: false };
    }

    if (!isValidBareEmailAddress(user.email)) {
      return {
        user,
        email_sent: false,
        email_error: 'Member was added, but the email address could not be used for delivery.',
      };
    }

    if (!this.isTransactionalEmailConfigured() || !this.emailSender?.sendEmail) {
      return {
        user,
        email_sent: false,
        email_error: 'Member was added, but transactional email delivery is not configured.',
      };
    }

    const cleanOrigin = (params.origin ?? '').replace(/\/$/, '');
    const signInUrl = cleanOrigin ? `${cleanOrigin}/` : '/';
    const rendered = renderWelcomeEmail({
      siteTitle: this.getSiteTitle(),
      recipientName: user.display_name,
      role: user.role,
      signInUrl,
      addedByName: params.addedByName,
    });

    try {
      await this.emailSender.sendEmail({
        to: user.email,
        from: '',
        fromName: this.getSiteTitle(),
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      });
      return { user, email_sent: true };
    } catch {
      return {
        user,
        email_sent: false,
        email_error:
          'Member was added, but the welcome email could not be delivered. Share the archive sign-in link directly.',
      };
    }
  }

  async updateUser(params: {
    email: string;
    role: UserRole;
    display_name?: string | undefined;
  }): Promise<UserRecord> {
    const parsed = UpdateUserSchema.parse({
      role: params.role,
      display_name: params.display_name,
    });
    const normalizedEmail = params.email.trim().toLowerCase();
    const existing = await this.repository.getUser(normalizedEmail);
    if (!existing) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `User '${normalizedEmail}' was not found.`);
    }

    if (existing.role === 'admin' && parsed.role !== 'admin') {
      await this.assertNotLastAdmin(normalizedEmail);
    }

    if (parsed.display_name !== undefined) {
      return this.repository.upsertUser({
        ...existing,
        role: parsed.role,
        display_name: parsed.display_name,
      });
    }

    const updated = await this.repository.updateUserRole(normalizedEmail, parsed.role);
    if (!updated) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `User '${normalizedEmail}' was not found.`);
    }
    return updated;
  }

  async deleteUser(params: { email: string }): Promise<void> {
    const normalizedEmail = params.email.trim().toLowerCase();
    const existing = await this.repository.getUser(normalizedEmail);
    if (!existing) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `User '${normalizedEmail}' was not found.`);
    }

    if (existing.role === 'admin') {
      await this.assertNotLastAdmin(normalizedEmail);
    }

    const deleted = await this.repository.deleteUser(normalizedEmail);
    if (!deleted) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `User '${normalizedEmail}' was not found.`);
    }

    if (this.plugins.length > 0) {
      await runPluginUserDeletedHooks(
        this.plugins,
        {
          email: normalizedEmail,
          deletedAt: this.clock.nowIso(),
        },
        {
          pluginDatabaseFactory: this.pluginDatabaseFactory,
          onPluginError: this.onPluginError,
        }
      );
    }
  }

  async listInvites(): Promise<readonly InviteRecord[]> {
    return this.repository.listInvites();
  }

  async createInvite(params: {
    label: string;
    expires_in_days?: number | undefined;
    createdBy: string;
    senderName?: string | undefined;
    origin: string;
    recipient_email?: string | undefined;
    personal_note?: string | undefined;
  }): Promise<{ invite: InviteRecord; invite_url: string; email_sent?: boolean; email_error?: string }> {
    const parsed = CreateInviteSchema.parse({
      label: params.label,
      expires_in_days: params.expires_in_days,
      personal_note: params.personal_note,
    });
    const trimmedRecipient = params.recipient_email?.trim() ?? '';
    const recipientEmail = trimmedRecipient ? this.validateBareRecipientEmail(trimmedRecipient) : null;

    const nowMs = this.clock.now().getTime();
    const token = `inv_${randomBase64Url(18)}`;
    const expiresAt =
      parsed.expires_in_days !== undefined
        ? new Date(nowMs + parsed.expires_in_days * 86_400_000).toISOString()
        : null;

    const invite = await this.repository.createInvite({
      token,
      label: parsed.label,
      created_by: params.createdBy,
      created_at: this.clock.nowIso(),
      expires_at: expiresAt,
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });

    const cleanOrigin = params.origin.replace(/\/$/, '');
    const inviteUrl = `${cleanOrigin}/api/auth/invite/${encodeURIComponent(token)}`;
    const landingUrl = `${cleanOrigin}/invite/${encodeURIComponent(token)}`;

    if (!recipientEmail) {
      return {
        invite,
        invite_url: inviteUrl,
      };
    }

    if (!this.isTransactionalEmailConfigured() || !this.emailSender?.sendEmail) {
      return {
        invite,
        invite_url: inviteUrl,
        email_sent: false,
        email_error:
          'Invite link was created, but transactional email delivery is not configured. Copy the link below to share it.',
      };
    }

    const rendered = renderInviteEmail({
      siteTitle: this.getSiteTitle(),
      inviteUrl: landingUrl,
      senderName: params.senderName,
      inviteLabel: invite.label,
      personalNote: parsed.personal_note,
      expiresAt: invite.expires_at,
    });

    const replyTo = this.resolveValidReplyTo(params.createdBy);

    try {
      await this.emailSender.sendEmail({
        to: recipientEmail,
        from: '',
        fromName: this.getSiteTitle(),
        ...(replyTo ? { replyTo } : {}),
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      });
      return {
        invite,
        invite_url: inviteUrl,
        email_sent: true,
      };
    } catch {
      return {
        invite,
        invite_url: inviteUrl,
        email_sent: false,
        email_error:
          'Invite link was created, but the invite email could not be delivered. Copy the link below or retry sending.',
      };
    }
  }

  async sendInviteEmail(params: {
    token: string;
    recipient_email: string;
    personal_note?: string | undefined;
    senderEmail?: string | undefined;
    senderName?: string | undefined;
    origin: string;
  }): Promise<{ email_sent: boolean; recipient_email: string }> {
    const parsed = SendInviteEmailSchema.parse({
      recipient_email: params.recipient_email,
      personal_note: params.personal_note,
    });
    const recipientEmail = this.validateBareRecipientEmail(parsed.recipient_email);
    const invite = await this.repository.getInvite(params.token);
    if (!invite) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `Invite '${params.token}' was not found.`);
    }
    if (!isInviteActive(invite, this.clock.nowIso())) {
      throw new KinloomHttpError(
        400,
        'INVITE_INACTIVE',
        'This invite link is expired or has been revoked and cannot be emailed.'
      );
    }
    if (!this.isTransactionalEmailConfigured() || !this.emailSender?.sendEmail) {
      throw new KinloomHttpError(
        503,
        'EMAIL_NOT_CONFIGURED',
        'Transactional email delivery is not configured for this archive.'
      );
    }

    const cleanOrigin = params.origin.replace(/\/$/, '');
    const landingUrl = `${cleanOrigin}/invite/${encodeURIComponent(invite.token)}`;
    const rendered = renderInviteEmail({
      siteTitle: this.getSiteTitle(),
      inviteUrl: landingUrl,
      senderName: params.senderName,
      inviteLabel: invite.label,
      personalNote: parsed.personal_note,
      expiresAt: invite.expires_at,
    });

    const replyTo =
      params.senderEmail !== undefined
        ? this.resolveValidReplyTo(params.senderEmail)
        : this.resolveValidReplyTo(invite.created_by);

    try {
      await this.emailSender.sendEmail({
        to: recipientEmail,
        from: '',
        fromName: this.getSiteTitle(),
        ...(replyTo ? { replyTo } : {}),
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      });
    } catch {
      throw new KinloomHttpError(
        502,
        'EMAIL_DELIVERY_FAILED',
        'We could not deliver the invite email right now. Copy the invite link or try again.'
      );
    }

    return {
      email_sent: true,
      recipient_email: recipientEmail,
    };
  }

  async sendPersonalShareInviteEmail(params: {
    senderEmail: string;
    senderDisplayName: string;
    isAdmin?: boolean | undefined;
    origin: string;
    recipient_email: string;
    personal_note?: string | undefined;
    nextPath?: string | undefined;
    pageTitle?: string | undefined;
    includeInvite?: boolean | undefined;
  }): Promise<{ email_sent: boolean; recipient_email: string; share_url: string }> {
    const parsed = SendPersonalShareEmailSchema.parse({
      recipient_email: params.recipient_email,
      personal_note: params.personal_note,
      page_title: params.pageTitle,
      next: params.nextPath,
      include_invite: params.includeInvite,
    });
    const recipientEmail = this.validateBareRecipientEmail(parsed.recipient_email);

    if (!this.isTransactionalEmailConfigured() || !this.emailSender?.sendEmail) {
      throw new KinloomHttpError(
        503,
        'EMAIL_NOT_CONFIGURED',
        'Transactional email delivery is not configured for this archive.'
      );
    }

    await this.enforceAndRecordPersonalEmailRateLimit(params.senderEmail);

    const includeInvite = this.mode === 'private' && parsed.include_invite !== false;
    const cleanOrigin = params.origin.replace(/\/$/, '');
    const safeNext = sanitizeNextPath(parsed.next);
    let shareUrl: string;
    let expiresAt: string | null = null;

    if (includeInvite) {
      const personalInvite = await this.getOrCreatePersonalShareInvite({
        createdBy: params.senderEmail,
        displayName: params.senderDisplayName,
        origin: params.origin,
        nextPath: safeNext,
        isAdmin: params.isAdmin,
      });
      shareUrl = personalInvite.share_url;
      expiresAt = personalInvite.invite.expires_at;
    } else {
      shareUrl = `${cleanOrigin}${safeNext}`;
    }

    // Living-person privacy invariant: never trust client-supplied page_title.
    // Derive pre-filtered destination metadata server-side and fail closed to undefined
    // for living people, living-linked records, or unknown paths.
    let destination: ResolvedInvitePreviewDestination | null = null;
    if (safeNext !== '/' && this.resolveInviteDestination) {
      destination = await this.resolveInviteDestination(safeNext, cleanOrigin);
    }

    const ogKey =
      destination?.ogTarget && this.sessionSecret
        ? await signOgPreviewKey(destination.ogTarget, this.sessionSecret)
        : undefined;

    if (!includeInvite && this.mode === 'private' && ogKey) {
      shareUrl = appendOgKeyPreservingHash(shareUrl, ogKey);
    }

    let previewImageUrl: string | undefined;
    if (destination) {
      const rawImagePath = destination.imagePath?.trim();
      if (rawImagePath?.startsWith('/og/')) {
        if (rawImagePath === '/og/site.png') {
          previewImageUrl = `${cleanOrigin}${rawImagePath}`;
        } else if (ogKey) {
          previewImageUrl = `${cleanOrigin}${appendOgPreviewKeyToUrl(rawImagePath, ogKey)}`;
        } else if (this.mode === 'public') {
          previewImageUrl = `${cleanOrigin}${rawImagePath}`;
        }
      } else if (destination.imageUrl?.trim().startsWith('/og/')) {
        previewImageUrl = `${cleanOrigin}${destination.imageUrl.trim()}`;
      }
    }

    const rendered = renderInviteEmail({
      siteTitle: this.getSiteTitle(),
      inviteUrl: shareUrl,
      senderName: params.senderDisplayName.trim() || params.senderEmail,
      pageTitle: destination?.title,
      previewImageUrl,
      previewKind: destination?.kind,
      previewDescription: destination?.description,
      personalNote: parsed.personal_note,
      expiresAt,
      isGuestInvite: includeInvite,
      archiveMode: this.mode,
    });

    const replyTo = this.resolveValidReplyTo(params.senderEmail);

    try {
      await this.emailSender.sendEmail({
        to: recipientEmail,
        from: '',
        fromName: this.getSiteTitle(),
        ...(replyTo ? { replyTo } : {}),
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      });
    } catch {
      throw new KinloomHttpError(
        502,
        'EMAIL_DELIVERY_FAILED',
        'We could not deliver the invite email right now. Copy the link or use your email app instead.'
      );
    }

    return {
      email_sent: true,
      recipient_email: recipientEmail,
      share_url: shareUrl,
    };
  }

  async getOrCreatePersonalShareInvite(params: {
    createdBy: string;
    displayName: string;
    origin: string;
    nextPath?: string | undefined;
    label?: string | undefined;
    isAdmin?: boolean | undefined;
  }): Promise<{
    invite: InviteRecord;
    invite_url: string;
    share_url: string;
    reused: boolean;
  }> {
    const nowMs = this.clock.now().getTime();
    const cleanOrigin = params.origin.replace(/\/$/, '');
    const safeNext = sanitizeNextPath(params.nextPath);
    const buildUrls = (token: string) => {
      const inviteUrl = `${cleanOrigin}/invite/${encodeURIComponent(token)}`;
      const shareUrl = safeNext !== '/' ? `${inviteUrl}?next=${encodeURIComponent(safeNext)}` : inviteUrl;
      return { invite_url: inviteUrl, share_url: shareUrl };
    };

    const normalizedCreator = params.createdBy.trim().toLowerCase();
    const allInvites = await this.repository.listInvites();
    const activeByCreator = allInvites.filter(
      (inv) =>
        inv.created_by.trim().toLowerCase() === normalizedCreator &&
        inv.revoked_at === null &&
        (inv.expires_at === null || Date.parse(inv.expires_at) > nowMs)
    );

    const customLabel = params.label?.trim();
    const reuseBufferMs = 7 * 86_400_000;
    if (!customLabel) {
      const reusable = activeByCreator.find(
        (inv) =>
          inv.label.startsWith('Shared by ') &&
          (inv.expires_at === null || Date.parse(inv.expires_at) > nowMs + reuseBufferMs)
      );
      if (reusable) {
        return {
          invite: reusable,
          ...buildUrls(reusable.token),
          reused: true,
        };
      }
    }

    if (!params.isAdmin && activeByCreator.length >= 25) {
      throw new KinloomHttpError(
        429,
        'RATE_LIMITED',
        'Active invite limit reached. Reuse an existing family link or ask a site administrator to revoke older links.'
      );
    }

    const fallbackName = params.displayName.trim() || normalizedCreator;
    const label = customLabel || `Shared by ${fallbackName}`.slice(0, 120);
    const created = await this.createInvite({
      label,
      expires_in_days: 30,
      createdBy: params.createdBy,
      origin: params.origin,
    });
    return {
      invite: created.invite,
      ...buildUrls(created.invite.token),
      reused: false,
    };
  }

  async revokeInvite(params: { token: string }): Promise<void> {
    const revoked = await this.repository.revokeInvite(params.token, this.clock.nowIso());
    if (!revoked) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `Invite '${params.token}' was not found.`);
    }
  }

  async listAgentTokens(): Promise<readonly PublicAgentTokenRecord[]> {
    const tokens = await this.repository.listAgentTokens();
    return tokens.map(({ token_hash: _hash, ...publicFields }) => publicFields);
  }

  async createAgentToken(params: { label: string; scope: AgentTokenScope; createdBy: string }): Promise<{
    token_id: string;
    label: string;
    scope: AgentTokenScope;
    plaintext_secret: string;
  }> {
    const parsed = CreateAgentTokenSchema.parse({
      label: params.label,
      scope: params.scope,
    });

    const tokenId = `tok_${randomBase64Url(12)}`;
    const plaintextSecret = `klm_${randomBase64Url(32)}`;
    const tokenHash = await sha256Hex(plaintextSecret);

    await this.repository.createAgentToken({
      token_id: tokenId,
      token_hash: tokenHash,
      label: parsed.label,
      scope: parsed.scope,
      created_by: params.createdBy,
      created_at: this.clock.nowIso(),
      revoked_at: null,
    });

    return {
      token_id: tokenId,
      label: parsed.label,
      scope: parsed.scope,
      plaintext_secret: plaintextSecret,
    };
  }

  async revokeAgentToken(params: { tokenId: string }): Promise<void> {
    const revoked = await this.repository.revokeAgentToken(params.tokenId, this.clock.nowIso());
    if (!revoked) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `Agent token '${params.tokenId}' was not found.`);
    }
  }

  private async assertNotLastAdmin(targetEmail: string): Promise<void> {
    const users = await this.repository.listUsers();
    const otherAdmins = users.filter((u) => u.role === 'admin' && u.email !== targetEmail);
    if (otherAdmins.length === 0) {
      throw new KinloomHttpError(
        409,
        'LAST_ADMIN_PROTECTED',
        'Cannot remove or demote the last remaining administrator.'
      );
    }
  }
}
