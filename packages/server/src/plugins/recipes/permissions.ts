import type { CallerPrincipal, KinloomServerPluginContext } from '@kinloom/core';
import { KinloomHttpError } from '../../errors.js';
import { hasSecurityEventEmitter } from '../../http/pluginLifecycle.js';
import type { RecipesRuntimeSettings } from './pluginSettings.js';
import type { PublicRecipePermissions } from './presenters.js';
import { deriveRecipeActorKey, type RecipeCommentDeletedByRole, type RecipeRecord } from './schemas.js';

export function canCreateOrEditRecipe(principal: CallerPrincipal, settings: RecipesRuntimeSettings): boolean {
  if (principal.kind !== 'user') {
    return false;
  }
  if (settings.create_edit_min_role === 'admin') {
    return principal.role === 'admin';
  }
  return principal.role === 'editor' || principal.role === 'admin';
}

export function canStarRecipe(principal: CallerPrincipal, settings: RecipesRuntimeSettings): boolean {
  if (principal.kind === 'user') {
    return true;
  }
  if (principal.kind === 'invite_viewer') {
    return settings.star_min_role === 'viewer';
  }
  return false;
}

export function canCommentOnRecipe(principal: CallerPrincipal, settings: RecipesRuntimeSettings): boolean {
  if (principal.kind !== 'user') {
    return false;
  }
  if (settings.comment_min_role === 'disabled') {
    return false;
  }
  if (settings.comment_min_role === 'admin') {
    return principal.role === 'admin';
  }
  return true;
}

export function computeRecipePermissions(
  principal: CallerPrincipal,
  recipe: Pick<RecipeRecord, 'created_by_id'>,
  settings: RecipesRuntimeSettings
): PublicRecipePermissions {
  if (principal.kind === 'anonymous' || principal.kind === 'agent') {
    return {
      can_edit: false,
      can_delete: false,
      can_upload: false,
      can_star: false,
      can_comment: false,
    };
  }
  if (principal.kind === 'invite_viewer') {
    return {
      can_edit: false,
      can_delete: false,
      can_upload: false,
      can_star: canStarRecipe(principal, settings),
      can_comment: false,
    };
  }

  const isAdmin = principal.role === 'admin';
  const isEditorOrAdmin = principal.role === 'editor' || isAdmin;
  const isOwner = principal.email.trim().toLowerCase() === recipe.created_by_id.trim().toLowerCase();

  return {
    can_edit: settings.create_edit_min_role === 'admin' ? isAdmin : isEditorOrAdmin,
    can_delete: isAdmin || (isEditorOrAdmin && isOwner),
    can_upload: settings.upload_min_role === 'admin' ? isAdmin : isEditorOrAdmin,
    can_star: canStarRecipe(principal, settings),
    can_comment: canCommentOnRecipe(principal, settings),
  };
}

export function requireAuthenticatedMutationPrincipal(ctx: KinloomServerPluginContext): void {
  if (ctx.principal.kind !== 'anonymous') {
    return;
  }
  const authHeader = ctx.request.headers.get('authorization')?.trim().toLowerCase() ?? '';
  const bearerAttempted = authHeader === 'bearer' || authHeader.startsWith('bearer ');
  if (!bearerAttempted && hasSecurityEventEmitter(ctx)) {
    ctx.emitSecurityEvent({
      type: 'auth.write.forbidden',
      status: 401,
      reason: 'unauthenticated',
      requiredRole: 'editor',
      actorKind: 'anonymous',
    });
  }
  throw new KinloomHttpError(401, 'UNAUTHORIZED', 'Authentication is required.');
}

export async function requireRecipeStarActorKey(
  ctx: KinloomServerPluginContext,
  settings: RecipesRuntimeSettings
): Promise<string> {
  const { principal } = ctx;
  if (principal.kind === 'invite_viewer' && settings.star_min_role !== 'viewer') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: 'invite_read_only',
        requiredRole: 'editor',
        actorKind: 'invite_viewer',
      });
    }
    throw new KinloomHttpError(403, 'FORBIDDEN', 'Sign in as a family archive member to star recipes.');
  }
  const actorKey = await deriveRecipeActorKey(principal);
  if (!actorKey) {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: 'member_required',
        requiredRole: 'editor',
        actorKind: principal.kind,
      });
    }
    throw new KinloomHttpError(403, 'FORBIDDEN', 'Only human archive members may star recipes.');
  }
  return actorKey;
}

export function requireRecipeWriteActor(
  ctx: KinloomServerPluginContext,
  settings: RecipesRuntimeSettings
): { readonly id: string; readonly name: string } {
  const { principal } = ctx;
  if (principal.kind !== 'user') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: 'member_required',
        requiredRole: settings.create_edit_min_role,
        actorKind: principal.kind,
      });
    }
    throw new KinloomHttpError(
      403,
      'FORBIDDEN',
      'Only signed-in family archive members may create or edit recipes.'
    );
  }
  if (settings.create_edit_min_role === 'admin' && principal.role !== 'admin') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: 'insufficient_role',
        requiredRole: 'admin',
        actorKind: 'user',
      });
    }
    throw new KinloomHttpError(403, 'FORBIDDEN', 'Administrator role is required to create or edit recipes.');
  }
  if (principal.role === 'viewer') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: 'insufficient_role',
        requiredRole: 'editor',
        actorKind: 'user',
      });
    }
    throw new KinloomHttpError(403, 'FORBIDDEN', 'Editor role is required to create or edit recipes.');
  }
  return {
    id: principal.email,
    name: principal.display_name,
  };
}

export function requireSignedInRecipeUser(
  ctx: KinloomServerPluginContext,
  message: string
): { readonly id: string; readonly name: string; readonly role: 'admin' | 'editor' | 'viewer' } {
  const { principal } = ctx;
  if (principal.kind !== 'user') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: principal.kind === 'invite_viewer' ? 'invite_read_only' : 'member_required',
        requiredRole: 'editor',
        actorKind: principal.kind,
      });
    }
    throw new KinloomHttpError(403, 'FORBIDDEN', message);
  }
  return {
    id: principal.email,
    name: principal.display_name,
    role: principal.role,
  };
}

export function requireSignedInRecipeMember(
  ctx: KinloomServerPluginContext,
  message: string
): { readonly id: string; readonly name: string; readonly role: 'admin' | 'editor' } {
  const { principal } = ctx;
  if (principal.kind !== 'user' || principal.role === 'viewer') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason:
          principal.kind === 'invite_viewer'
            ? 'invite_read_only'
            : principal.kind === 'user'
              ? 'insufficient_role'
              : 'member_required',
        requiredRole: 'editor',
        actorKind: principal.kind,
      });
    }
    throw new KinloomHttpError(403, 'FORBIDDEN', message);
  }
  return {
    id: principal.email,
    name: principal.display_name,
    role: principal.role,
  };
}

export async function requireRecipeCommentActor(
  ctx: KinloomServerPluginContext,
  settings: RecipesRuntimeSettings
): Promise<{ readonly id: string; readonly key: string; readonly name: string }> {
  const { principal } = ctx;
  if (principal.kind !== 'user') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: principal.kind === 'invite_viewer' ? 'invite_read_only' : 'member_required',
        requiredRole: settings.comment_min_role === 'admin' ? 'admin' : 'editor',
        actorKind: principal.kind,
      });
    }
    throw new KinloomHttpError(
      403,
      'FORBIDDEN',
      'Only signed-in family archive members may post recipe comments.'
    );
  }
  if (settings.comment_min_role === 'disabled') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: 'talk_disabled',
        requiredRole: 'editor',
        actorKind: 'user',
      });
    }
    throw new KinloomHttpError(403, 'COMMENTS_DISABLED', 'Recipe comments are disabled on this archive.');
  }
  if (settings.comment_min_role === 'admin' && principal.role !== 'admin') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: 'insufficient_role',
        requiredRole: 'admin',
        actorKind: 'user',
      });
    }
    throw new KinloomHttpError(403, 'FORBIDDEN', 'Administrator role is required to post recipe comments.');
  }
  const actorKey = await deriveRecipeActorKey(principal);
  if (!actorKey) {
    throw new KinloomHttpError(
      403,
      'FORBIDDEN',
      'Only signed-in family archive members may post recipe comments.'
    );
  }
  return {
    id: principal.email,
    key: actorKey,
    name: principal.display_name,
  };
}

export function assertCanEditRecipeComment(
  ctx: KinloomServerPluginContext,
  actor: { readonly id: string },
  comment: { readonly author_id: string }
): void {
  const isOwner = actor.id.trim().toLowerCase() === comment.author_id.trim().toLowerCase();
  if (isOwner) {
    return;
  }
  if (hasSecurityEventEmitter(ctx)) {
    ctx.emitSecurityEvent({
      type: 'auth.write.forbidden',
      status: 403,
      reason: 'not_owner',
      requiredRole: 'editor',
      actorKind: 'user',
    });
  }
  throw new KinloomHttpError(403, 'FORBIDDEN', 'Only the comment author may edit this comment.');
}

export function resolveCommentDeleteRole(
  ctx: KinloomServerPluginContext,
  actor: { readonly id: string; readonly role: 'admin' | 'editor' | 'viewer' },
  comment: { readonly author_id: string }
): RecipeCommentDeletedByRole {
  const isOwner = actor.id.trim().toLowerCase() === comment.author_id.trim().toLowerCase();
  if (isOwner) {
    return 'author';
  }
  if (actor.role === 'admin') {
    return 'admin';
  }
  if (hasSecurityEventEmitter(ctx)) {
    ctx.emitSecurityEvent({
      type: 'auth.write.forbidden',
      status: 403,
      reason: 'not_owner',
      requiredRole: 'admin',
      actorKind: 'user',
    });
  }
  throw new KinloomHttpError(
    403,
    'FORBIDDEN',
    'Only the comment author or an archive administrator may delete this comment.'
  );
}

export function assertCanDeleteRecipe(
  ctx: KinloomServerPluginContext,
  actor: { readonly id: string; readonly role: 'admin' | 'editor' },
  recipe: Pick<RecipeRecord, 'created_by_id'>
): void {
  const isOwner = actor.id.trim().toLowerCase() === recipe.created_by_id.trim().toLowerCase();
  if (actor.role === 'admin' || isOwner) {
    return;
  }
  if (hasSecurityEventEmitter(ctx)) {
    ctx.emitSecurityEvent({
      type: 'auth.write.forbidden',
      status: 403,
      reason: 'not_owner',
      requiredRole: 'admin',
      actorKind: 'user',
    });
  }
  throw new KinloomHttpError(
    403,
    'FORBIDDEN',
    'Only the recipe creator or an archive administrator may delete this recipe.'
  );
}

export function requirePhotoUploadActor(
  ctx: KinloomServerPluginContext,
  settings: RecipesRuntimeSettings
): { readonly id: string; readonly name: string } {
  const { principal } = ctx;
  if (principal.kind !== 'user') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: 'member_required',
        requiredRole: settings.upload_min_role,
        actorKind: principal.kind,
      });
    }
    throw new KinloomHttpError(
      403,
      'FORBIDDEN',
      'Only signed-in family archive members may manage recipe card photos.'
    );
  }
  if (settings.upload_min_role === 'admin' && principal.role !== 'admin') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: 'insufficient_role',
        requiredRole: 'admin',
        actorKind: 'user',
      });
    }
    throw new KinloomHttpError(
      403,
      'FORBIDDEN',
      'Administrator role is required to upload or modify recipe card photos.'
    );
  }
  if (principal.role === 'viewer') {
    if (hasSecurityEventEmitter(ctx)) {
      ctx.emitSecurityEvent({
        type: 'auth.write.forbidden',
        status: 403,
        reason: 'insufficient_role',
        requiredRole: 'editor',
        actorKind: 'user',
      });
    }
    throw new KinloomHttpError(
      403,
      'FORBIDDEN',
      'Editor role is required to upload or modify recipe card photos.'
    );
  }
  return {
    id: principal.email,
    name: principal.display_name,
  };
}
