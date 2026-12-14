import {
  doesBookSpecMatchForm,
  type UiBookBindingStyle,
  type UiBookCompileResponse,
  type UiBookEdition,
  type UiBookPaperStock,
  type UiBookShippingAddress,
  type UiBookShippingFieldKey,
  type UiBookShippingLevel,
  type UiBookStatusResponse,
  type UiBookTrimPresetId,
  validateUiShippingAddressFields,
} from '../../lib/bookPublishingModel.js';
import {
  type FieldErrorMap,
  getFirstFieldError,
  type MutableFieldErrorMap,
} from '../../lib/formValidation.js';

export type BookPublishingFieldKey =
  | 'confirmPrivateLiving'
  | 'confirmProductionOrder'
  | UiBookShippingFieldKey;

export type ActionFeedback =
  | { readonly kind: 'idle' }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

export interface BookSpecFormState {
  readonly title: string;
  readonly subtitle: string;
  readonly dedication: string;
  readonly trimPreset: UiBookTrimPresetId;
  readonly binding: UiBookBindingStyle;
  readonly paperStock: UiBookPaperStock;
  readonly branchId: string;
  readonly edition: UiBookEdition;
  readonly confirmPrivateLiving: boolean;
  readonly acknowledgeReviewFlags: boolean;
}

export interface ShippingFormState {
  readonly recipientName: string;
  readonly street1: string;
  readonly city: string;
  readonly stateCode: string;
  readonly postalCode: string;
  readonly countryCode: string;
  readonly phoneNumber: string;
  readonly quantity: number;
  readonly shippingLevel: UiBookShippingLevel;
  readonly confirmProductionOrder: boolean;
}

export const INITIAL_SPEC_FORM: BookSpecFormState = {
  title: '',
  subtitle: '',
  dedication: '',
  trimPreset: 'us-letter-landscape',
  binding: 'hardcover-casewrap-glossy',
  paperStock: '80lb-coated-white-color',
  branchId: '',
  edition: 'public',
  confirmPrivateLiving: false,
  acknowledgeReviewFlags: false,
};

export const INITIAL_SHIPPING_FORM: ShippingFormState = {
  recipientName: '',
  street1: '',
  city: '',
  stateCode: '',
  postalCode: '',
  countryCode: 'US',
  phoneNumber: '',
  quantity: 1,
  shippingLevel: 'ground',
  confirmProductionOrder: false,
};

export function hydrateFromStatusResponse(
  result: UiBookStatusResponse,
  prevSpec: BookSpecFormState
): {
  readonly nextSpec: BookSpecFormState;
  readonly nextCompiled: UiBookCompileResponse | null;
} {
  if (!result.cached_render) {
    return {
      nextSpec: {
        ...prevSpec,
        trimPreset: result.defaults.trim_preset,
        binding: result.defaults.binding,
        paperStock: result.defaults.paper_stock,
      },
      nextCompiled: null,
    };
  }
  const cachedSpec = result.cached_render.spec;
  return {
    nextSpec: {
      ...prevSpec,
      title: cachedSpec.title,
      subtitle: cachedSpec.subtitle,
      dedication: cachedSpec.dedication,
      trimPreset: cachedSpec.trimPreset,
      binding: cachedSpec.binding,
      paperStock: cachedSpec.paperStock,
      branchId: cachedSpec.branchId,
      edition: cachedSpec.edition,
      confirmPrivateLiving: cachedSpec.edition === 'private' && cachedSpec.includeLiving,
    },
    nextCompiled: {
      cached: true,
      content_hash: result.cached_render.content_hash,
      compiled_at: result.cached_render.compiled_at,
      spec: result.cached_render.spec,
      renderer: result.cached_render.renderer,
      report: result.cached_render.report,
      artifacts: result.cached_render.artifacts,
    },
  };
}

export function buildComparableFormSpec(specForm: BookSpecFormState) {
  return {
    title: specForm.title,
    subtitle: specForm.subtitle,
    dedication: specForm.dedication,
    trimPreset: specForm.trimPreset,
    binding: specForm.binding,
    paperStock: specForm.paperStock,
    edition: specForm.edition,
    includeLiving: specForm.edition === 'private' ? specForm.confirmPrivateLiving : false,
    branchId: specForm.branchId,
  };
}

export function computeSpecMatchesCompiled(
  compiled: UiBookCompileResponse | null,
  specForm: BookSpecFormState
): boolean {
  if (!compiled) {
    return false;
  }
  if (compiled.spec) {
    return doesBookSpecMatchForm(compiled.spec, buildComparableFormSpec(specForm));
  }
  return compiled.report.edition === specForm.edition;
}

export function buildCompilePayload(specForm: BookSpecFormState) {
  return {
    ...(specForm.title.trim() ? { title: specForm.title.trim() } : {}),
    ...(specForm.subtitle.trim() ? { subtitle: specForm.subtitle.trim() } : {}),
    ...(specForm.dedication.trim() ? { dedication: specForm.dedication.trim() } : {}),
    trimPreset: specForm.trimPreset,
    binding: specForm.binding,
    paperStock: specForm.paperStock,
    edition: specForm.edition,
    includeLiving: specForm.edition === 'private' ? specForm.confirmPrivateLiving : false,
    acknowledgeReviewFlags: specForm.acknowledgeReviewFlags,
    ...(specForm.branchId ? { branchId: specForm.branchId } : {}),
  };
}

export function applyCompileResultToStatus(
  prev: UiBookStatusResponse | null,
  result: UiBookCompileResponse,
  specForm: BookSpecFormState
): UiBookStatusResponse | null {
  if (!prev) {
    return prev;
  }
  const currentFormSpec = buildComparableFormSpec(specForm);
  return {
    ...prev,
    content_changed: false,
    ...(result.content_hash ? { current_content_hash: result.content_hash } : {}),
    cached_render: result.content_hash
      ? {
          content_hash: result.content_hash,
          compiled_at: result.compiled_at ?? '',
          renderer: result.renderer,
          up_to_date: true,
          spec: result.spec ?? {
            ...currentFormSpec,
            allowLivingPortraits: false,
            rootPersonId: '',
            proofMarks: false,
          },
          report: result.report,
          artifacts: result.artifacts,
        }
      : (prev.cached_render ?? null),
  };
}

export function buildShippingAddress(shipping: ShippingFormState): UiBookShippingAddress {
  return {
    name: shipping.recipientName.trim(),
    street1: shipping.street1.trim(),
    city: shipping.city.trim(),
    ...(shipping.stateCode.trim() ? { stateCode: shipping.stateCode.trim() } : {}),
    countryCode: shipping.countryCode.trim().toUpperCase(),
    postalCode: shipping.postalCode.trim(),
    phoneNumber: shipping.phoneNumber.trim(),
  };
}

export function validateCompilePreconditions(specForm: BookSpecFormState):
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly error: string;
      readonly fieldErrors: FieldErrorMap<BookPublishingFieldKey>;
    } {
  if (specForm.edition === 'private' && !specForm.confirmPrivateLiving) {
    const message = 'Confirm the Private Family Edition living-relatives notice before compiling.';
    return { ok: false, error: message, fieldErrors: { confirmPrivateLiving: message } };
  }
  return { ok: true };
}

export function validateEstimatePreconditions(shipping: ShippingFormState):
  | { readonly ok: true; readonly address: UiBookShippingAddress }
  | {
      readonly ok: false;
      readonly error: string;
      readonly fieldErrors: FieldErrorMap<BookPublishingFieldKey>;
    } {
  const address = buildShippingAddress(shipping);
  const fieldErrors = validateUiShippingAddressFields(address);
  const firstError = getFirstFieldError(fieldErrors);
  if (firstError) {
    return { ok: false, error: firstError, fieldErrors };
  }
  return { ok: true, address };
}

export function validateSubmitJobPreconditions(
  specForm: BookSpecFormState,
  shipping: ShippingFormState,
  isProductionMode: boolean
):
  | { readonly ok: true; readonly address: UiBookShippingAddress }
  | {
      readonly ok: false;
      readonly error: string;
      readonly fieldErrors: FieldErrorMap<BookPublishingFieldKey>;
    } {
  const fieldErrors: MutableFieldErrorMap<BookPublishingFieldKey> = {};
  if (specForm.edition === 'private' && !specForm.confirmPrivateLiving) {
    fieldErrors.confirmPrivateLiving = 'Confirm the Private Family Edition notice before submitting.';
  }
  if (isProductionMode && !shipping.confirmProductionOrder) {
    fieldErrors.confirmProductionOrder =
      'Confirm the paid production print order checkbox before submitting.';
  }
  const address = buildShippingAddress(shipping);
  Object.assign(fieldErrors, validateUiShippingAddressFields(address));
  const firstError = getFirstFieldError(fieldErrors);
  if (firstError) {
    return { ok: false, error: firstError, fieldErrors };
  }
  return { ok: true, address };
}
