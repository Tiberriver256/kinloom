/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';
import {
  INITIAL_SHIPPING_FORM,
  INITIAL_SPEC_FORM,
  validateCompilePreconditions,
  validateEstimatePreconditions,
  validateSubmitJobPreconditions,
} from '../plugins/bookPublishing/bookPublishingAdminState.js';
import {
  type UiBookShippingAddress,
  validateUiShippingAddress,
  validateUiShippingAddressFields,
} from './bookPublishingModel.js';
import {
  buildFieldAriaProps,
  clearFieldError,
  clearFieldErrors,
  focusFirstInvalidControl,
  getFirstFieldError,
  hasFieldErrors,
} from './formValidation.js';

describe('formValidation helpers', () => {
  it('detects, retrieves, and clears field errors without mutating input maps', () => {
    const empty = {};
    expect(hasFieldErrors(empty)).toBe(false);
    expect(getFirstFieldError(empty)).toBeNull();
    expect(clearFieldError(empty, 'name')).toBe(empty);
    expect(clearFieldErrors(empty, ['name'])).toBe(empty);

    const errors = {
      name: 'Recipient name is required.',
      city: 'City is required.',
      postalCode: 'Postal code is required.',
    };
    expect(hasFieldErrors(errors)).toBe(true);
    expect(getFirstFieldError(errors)).toBe('Recipient name is required.');

    const afterSingle = clearFieldError(errors, 'name');
    expect(afterSingle).toEqual({
      city: 'City is required.',
      postalCode: 'Postal code is required.',
    });
    expect(errors.name).toBe('Recipient name is required.');

    const afterMulti = clearFieldErrors(errors, ['name', 'postalCode']);
    expect(afterMulti).toEqual({ city: 'City is required.' });
  });

  it('builds WCAG aria-invalid and aria-describedby props omitting undefined keys', () => {
    const validProps = buildFieldAriaProps({ errorId: 'field-error', hasError: false });
    expect(validProps).toEqual({});
    expect('aria-invalid' in validProps).toBe(false);
    expect('aria-describedby' in validProps).toBe(false);

    const validWithHint = buildFieldAriaProps({
      errorId: 'field-error',
      hasError: false,
      describedBy: ['field-hint', null, undefined, false],
    });
    expect(validWithHint).toEqual({ 'aria-describedby': 'field-hint' });
    expect('aria-invalid' in validWithHint).toBe(false);

    const invalidWithHint = buildFieldAriaProps({
      errorId: 'field-error',
      hasError: true,
      describedBy: ['field-hint'],
    });
    expect(invalidWithHint).toEqual({
      'aria-invalid': 'true',
      'aria-describedby': 'field-hint field-error',
    });
  });

  it('focuses and scrolls to the first descendant marked aria-invalid="true"', () => {
    expect(focusFirstInvalidControl(null)).toBeNull();

    const container = document.createElement('div');
    const validInput = document.createElement('input');
    const firstInvalid = document.createElement('input');
    firstInvalid.setAttribute('aria-invalid', 'true');
    const secondInvalid = document.createElement('input');
    secondInvalid.setAttribute('aria-invalid', 'true');
    const scrollSpy = vi.fn();
    firstInvalid.scrollIntoView = scrollSpy;

    container.append(validInput, firstInvalid, secondInvalid);
    document.body.append(container);
    try {
      const focused = focusFirstInvalidControl(container);
      expect(focused).toBe(firstInvalid);
      expect(document.activeElement).toBe(firstInvalid);
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
    } finally {
      container.remove();
    }
  });
});

describe('Book Publishing field-map validators', () => {
  const BLANK_ADDRESS: UiBookShippingAddress = {
    name: ' ',
    street1: '',
    city: '',
    countryCode: 'USA',
    postalCode: '',
    phoneNumber: '123',
  };

  it('returns every invalid shipping field while preserving legacy string validator', () => {
    const fieldErrors = validateUiShippingAddressFields(BLANK_ADDRESS);
    expect(fieldErrors).toEqual({
      recipientName: 'Recipient name is required.',
      street1: 'Street address is required.',
      city: 'City is required.',
      countryCode: 'Country must be a 2-letter ISO code (for example, US).',
      postalCode: 'Postal code is required.',
      phoneNumber: 'Phone number is required for carrier delivery.',
    });
    expect(validateUiShippingAddress(BLANK_ADDRESS)).toBe('Recipient name is required.');

    const validAddress: UiBookShippingAddress = {
      name: 'Sidney Jones',
      street1: '100 Main St',
      city: 'Springfield',
      countryCode: 'US',
      postalCode: '62701',
      phoneNumber: '555-0199',
    };
    expect(validateUiShippingAddressFields(validAddress)).toEqual({});
    expect(validateUiShippingAddress(validAddress)).toBeNull();
  });

  it('collects checkbox and shipping errors across compile, estimate, and submit preconditions', () => {
    const compileFail = validateCompilePreconditions({
      ...INITIAL_SPEC_FORM,
      edition: 'private',
      confirmPrivateLiving: false,
    });
    expect(compileFail.ok).toBe(false);
    if (!compileFail.ok) {
      expect(compileFail.fieldErrors.confirmPrivateLiving).toContain('Private Family Edition');
    }
    expect(validateCompilePreconditions(INITIAL_SPEC_FORM)).toEqual({ ok: true });

    const estimateFail = validateEstimatePreconditions({
      ...INITIAL_SHIPPING_FORM,
      countryCode: 'USA',
    });
    expect(estimateFail.ok).toBe(false);
    if (!estimateFail.ok) {
      expect(Object.keys(estimateFail.fieldErrors)).toEqual([
        'recipientName',
        'street1',
        'city',
        'countryCode',
        'postalCode',
        'phoneNumber',
      ]);
    }

    const submitFail = validateSubmitJobPreconditions(
      { ...INITIAL_SPEC_FORM, edition: 'private', confirmPrivateLiving: false },
      { ...INITIAL_SHIPPING_FORM, countryCode: 'USA', confirmProductionOrder: false },
      true
    );
    expect(submitFail.ok).toBe(false);
    if (!submitFail.ok) {
      expect(submitFail.error).toContain('Private Family Edition');
      expect(submitFail.fieldErrors.confirmPrivateLiving).toBeDefined();
      expect(submitFail.fieldErrors.confirmProductionOrder).toBeDefined();
      expect(submitFail.fieldErrors.recipientName).toBeDefined();
      expect(submitFail.fieldErrors.countryCode).toBeDefined();
    }
  });
});
