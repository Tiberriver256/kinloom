import {
  type AccessControlStore,
  type AgentTokenScope,
  AgentTokenScopeSchema,
  type Clock,
  type InviteRecord,
  type PluginDatabaseFactory,
  type PublicAgentTokenRecord,
  type UserRecord,
  type UserRole,
  UserRoleSchema,
} from '@kinloom/core';
import { z } from 'zod';
import { randomBase64Url, sha256Hex } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import { type KinloomServerPlugin, runPluginUserDeletedHooks } from '../http/pluginLifecycle.js';
import { sanitizeNextPath } from './authService.js';

const CreateUserSchema = z.object({
  email: z.string().trim().pipe(z.email()),
  display_name: z.string().trim().min(1).max(200),
  role: UserRoleSchema,
});

const UpdateUserSchema = z.object({
  role: UserRoleSchema,
  display_name: z.string().trim().min(1).max(200).optional(),
});

const CreateInviteSchema = z.object({
  label: z.string().trim().min(1).max(200),
  expires_in_days: z.number().int().min(1).max(3650).optional(),
});

const CreateAgentTokenSchema = z.object({
  label: z.string().trim().min(1).max(200),
  scope: AgentTokenScopeSchema,
});

export type { PublicAgentTokenRecord } from '@kinloom/core';

export interface AdminServiceDeps {
  repository: AccessControlStore;
  clock: Clock;
  plugins?: readonly KinloomServerPlugin[] | undefined;
  pluginDatabaseFactory?: PluginDatabaseFactory | undefined;
  onPluginError?: ((pluginId: string, error: unknown) => void) | undefined;
}

export class AdminService {
  private readonly repository: AccessControlStore;
  private readonly clock: Clock;
  private readonly plugins: readonly KinloomServerPlugin[];
  private readonly pluginDatabaseFactory?: PluginDatabaseFactory | undefined;
  private readonly onPluginError?: ((pluginId: string, error: unknown) => void) | undefined;

  constructor(deps: AdminServiceDeps) {
    this.repository = deps.repository;
    this.clock = deps.clock;
    this.plugins = deps.plugins ?? [];
    this.pluginDatabaseFactory = deps.pluginDatabaseFactory;
    this.onPluginError = deps.onPluginError;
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
    origin: string;
  }): Promise<{ invite: InviteRecord; invite_url: string }> {
    const parsed = CreateInviteSchema.parse({
      label: params.label,
      expires_in_days: params.expires_in_days,
    });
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

    return {
      invite,
      invite_url: `${params.origin.replace(/\/$/, '')}/api/auth/invite/${encodeURIComponent(token)}`,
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
        this.recordInvitePreviewNext(reusable.token, safeNext);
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
    this.recordInvitePreviewNext(created.invite.token, safeNext);
    return {
      invite: created.invite,
      ...buildUrls(created.invite.token),
      reused: false,
    };
  }

  private readonly invitePreviewNextPaths = new Map<string, Set<string>>();

  private recordInvitePreviewNext(token: string, safeNext: string): void {
    if (safeNext === '/') {
      return;
    }
    const trimmed = token.trim();
    if (!trimmed) {
      return;
    }
    let allowed = this.invitePreviewNextPaths.get(trimmed);
    if (!allowed) {
      if (this.invitePreviewNextPaths.size >= 500) {
        const oldestKey = this.invitePreviewNextPaths.keys().next().value;
        if (oldestKey !== undefined) {
          this.invitePreviewNextPaths.delete(oldestKey);
        }
      }
      allowed = new Set<string>();
      this.invitePreviewNextPaths.set(trimmed, allowed);
    }
    if (allowed.size < 50) {
      allowed.add(safeNext);
    }
  }

  isInvitePreviewNextAllowed(token: string, nextPath: string): boolean {
    const trimmed = token.trim();
    if (!trimmed) {
      return false;
    }
    const allowed = this.invitePreviewNextPaths.get(trimmed);
    return Boolean(allowed?.has(sanitizeNextPath(nextPath)));
  }

  async revokeInvite(params: { token: string }): Promise<void> {
    const revoked = await this.repository.revokeInvite(params.token, this.clock.nowIso());
    this.invitePreviewNextPaths.delete(params.token.trim());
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
