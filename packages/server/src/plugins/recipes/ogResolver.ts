import {
  isOgPersonRedacted,
  parseEntityPayload,
  type RawPerson,
  type SeoRecipeJsonLdInput,
  scrubLivingNames,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import type { PluginOgResolveContext, ResolvedPluginOgContent } from '../../http/pluginLifecycle.js';
import { compileLivingNamePatternFromStore } from '../../services/livingPrivacy.js';
import { isMissingRecipesTableError, type RecipesRuntimeContext } from './runtimeContext.js';
import { type RecipeRecord, redactLivingRecipeAttribution } from './schemas.js';

/**
 * Resolves Open Graph metadata for recipe routes.
 * Living-person privacy filter: receives raw repository records and pre-filters living
 * attributions via `redactLivingRecipeAttribution`, enforces `isOgPersonRedacted` on
 * resolved ancestor entities, scrubs living names from title and summary, and suppresses
 * cover media keys whenever living-person redaction is triggered.
 */
export async function resolveRecipesOgContent(
  runtime: RecipesRuntimeContext,
  ctx: PluginOgResolveContext
): Promise<ResolvedPluginOgContent | null> {
  if (ctx.kind !== 'recipe' && ctx.kind !== 'media') {
    return null;
  }
  const slugOrId = ctx.slug.trim();
  if (!slugOrId) {
    return null;
  }
  const repo = runtime.resolveOgRepository(ctx);
  const refYear =
    ctx.siteConfig.privacy.referenceYear ?? ctx.clock?.currentYear() ?? new Date().getUTCFullYear();
  let rawRecipe: RecipeRecord | null;
  let livingIds: ReadonlySet<string>;
  let requestedPhoto: Awaited<ReturnType<typeof repo.getPhotoById>> = null;
  try {
    if (ctx.kind === 'media') {
      [requestedPhoto, livingIds] = await Promise.all([
        repo.getPhotoById(slugOrId),
        ctx.livingPersonIds !== undefined
          ? Promise.resolve(ctx.livingPersonIds)
          : ctx.ports.repository.getLivingPersonIds(),
      ]);
      if (!requestedPhoto) {
        return null;
      }
      rawRecipe = await repo.getRecipeBySlugOrId(requestedPhoto.recipe_id);
    } else {
      [rawRecipe, livingIds] = await Promise.all([
        repo.getRecipeBySlugOrId(slugOrId),
        ctx.livingPersonIds !== undefined
          ? Promise.resolve(ctx.livingPersonIds)
          : ctx.ports.repository.getLivingPersonIds(),
      ]);
    }
  } catch (err) {
    if (isMissingRecipesTableError(err)) {
      return null;
    }
    throw err;
  }
  if (!rawRecipe || rawRecipe.deleted_at) {
    return null;
  }

  const recipe = redactLivingRecipeAttribution(rawRecipe, livingIds);
  let attributedPersonRedacted =
    rawRecipe.attributed_person_id !== null && recipe.attributed_person_id === null;
  let attributedPersonId: string | null = null;
  let attributedPersonName: string | null = null;
  let attributedPerson: RawPerson | null = null;

  const [entity, livingPattern, coverPhoto] = await Promise.all([
    recipe.attributed_person_id !== null
      ? ctx.ports.repository.getEntity('person', recipe.attributed_person_id)
      : Promise.resolve(null),
    ctx.livingNamePattern !== undefined
      ? Promise.resolve(ctx.livingNamePattern)
      : compileLivingNamePatternFromStore(ctx.ports.repository, ctx.siteConfig, refYear, livingIds),
    ctx.kind === 'recipe' && !attributedPersonRedacted && recipe.cover_photo_id
      ? repo.getPhotoById(recipe.cover_photo_id).catch(() => null)
      : Promise.resolve(null),
  ]);
  const photo = ctx.kind === 'media' ? requestedPhoto : coverPhoto;

  if (recipe.attributed_person_id !== null) {
    if (!entity || entity.deleted_at !== null) {
      // Fail closed when an attributed person record is missing or soft-deleted.
      attributedPersonRedacted = true;
    } else {
      const person = parseEntityPayload('person', storedRecordToEntityPayload(entity));
      if (isOgPersonRedacted(person, ctx.siteConfig.privacy, refYear)) {
        attributedPersonRedacted = true;
      } else {
        attributedPersonId = person.id;
        attributedPersonName = person.full_name.trim() || null;
        attributedPerson = person;
      }
    }
  }

  const caseInsensitiveLivingPattern = livingPattern ? new RegExp(livingPattern.source, 'giu') : null;
  const scrubbedTitle = scrubLivingNames(recipe.title, caseInsensitiveLivingPattern).trim();
  if (!scrubbedTitle) {
    return null;
  }
  const scrubbedSummary = recipe.summary
    ? scrubLivingNames(recipe.summary, caseInsensitiveLivingPattern).trim()
    : null;
  const titleContainedLivingName = scrubbedTitle !== recipe.title.trim();
  const summaryContainedLivingName = Boolean(recipe.summary && scrubbedSummary !== recipe.summary.trim());

  if (ctx.kind === 'media' && requestedPhoto) {
    const rawCaption = requestedPhoto.caption.trim();
    const scrubbedCaption = rawCaption
      ? scrubLivingNames(rawCaption, caseInsensitiveLivingPattern).trim()
      : '';
    const captionContainedLivingName = Boolean(rawCaption) && scrubbedCaption !== rawCaption;
    const finalMediaRedacted =
      attributedPersonRedacted ||
      titleContainedLivingName ||
      summaryContainedLivingName ||
      captionContainedLivingName;
    const mediaTitle = scrubbedCaption || scrubbedTitle;
    return {
      title: mediaTitle,
      summary: scrubbedTitle !== mediaTitle ? scrubbedTitle : scrubbedSummary,
      attributedPersonId: finalMediaRedacted ? null : attributedPersonId,
      attributedPersonName: finalMediaRedacted ? null : attributedPersonName,
      attributedPerson: finalMediaRedacted ? null : attributedPerson,
      attributedPersonRedacted: finalMediaRedacted,
      sourceEra: recipe.source_era,
      course: recipe.course,
      coverMediaKey: finalMediaRedacted ? null : requestedPhoto.r2_key,
    };
  }

  const finalRedacted = attributedPersonRedacted || titleContainedLivingName;
  const coverMediaKey = !finalRedacted ? (photo?.r2_key ?? null) : null;

  const scrubField = (value: string): string =>
    livingPattern ? scrubLivingNames(value, livingPattern).trim() : value.trim();
  const scrubbedIngredients = recipe.ingredients
    .map((ing) => {
      const item = scrubField(ing.item);
      if (!item) {
        return null;
      }
      return {
        quantity: scrubField(ing.quantity),
        unit: scrubField(ing.unit),
        item,
        note: scrubField(ing.note),
        group: scrubField(ing.group),
      };
    })
    .filter((ing): ing is NonNullable<typeof ing> => ing !== null);
  const scrubbedSteps = recipe.steps
    .map((step) => {
      const instruction = scrubField(step.instruction);
      if (!instruction) {
        return null;
      }
      return {
        instruction,
        note: scrubField(step.note),
      };
    })
    .filter((step): step is NonNullable<typeof step> => step !== null);
  const scrubbedServings = recipe.servings ? scrubField(recipe.servings) : null;
  const scrubbedTags = recipe.tags.map((tag) => scrubField(tag)).filter((tag) => tag.length > 0);
  const recipeJsonLd: SeoRecipeJsonLdInput = {
    title: scrubbedTitle,
    description: scrubbedSummary,
    ingredients: scrubbedIngredients,
    steps: scrubbedSteps,
    prepMinutes: recipe.prep_minutes,
    cookMinutes: recipe.cook_minutes,
    servings: scrubbedServings,
    course: recipe.course,
    tags: scrubbedTags,
    authorPerson: finalRedacted ? null : attributedPerson,
    authorName: finalRedacted ? null : attributedPersonName,
    authorRedacted: finalRedacted,
  };

  return {
    title: scrubbedTitle,
    summary: scrubbedSummary,
    attributedPersonId: finalRedacted ? null : attributedPersonId,
    attributedPersonName: finalRedacted ? null : attributedPersonName,
    attributedPerson: finalRedacted ? null : attributedPerson,
    attributedPersonRedacted: finalRedacted,
    sourceEra: recipe.source_era,
    course: recipe.course,
    coverMediaKey,
    recipeJsonLd,
  };
}
