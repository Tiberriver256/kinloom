import { describe, expect, it } from 'vitest';
import {
  normalizeText,
  runLabelInNameAudit,
  scanSourceForLabelInNameViolations,
  visibleLabelMatchesAriaName,
} from './check-label-in-name.mjs';

describe('check-label-in-name static guard', () => {
  it('flags interactive buttons whose static aria-label omits visible text', () => {
    const src = `
      export const View = () => (
        <button type="button" aria-label="Close map filters">Done</button>
      );
    `;
    const violations = scanSourceForLabelInNameViolations(src, 'Sample.tsx');
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      file: 'Sample.tsx',
      tag: 'button',
      visibleText: 'Done',
      ariaLabel: 'Close map filters',
      kind: 'interactive-aria-label-mismatch',
    });
  });

  it('flags form controls inside wrapping <label> with conflicting static aria-label', () => {
    const src = `
      export const View = () => (
        <label>
          <span>Permission scope</span>
          <select aria-label="Agent token scope">
            <option value="a">A</option>
          </select>
        </label>
      );
    `;
    const violations = scanSourceForLabelInNameViolations(src, 'Form.tsx');
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      file: 'Form.tsx',
      tag: 'select',
      visibleText: 'Permission scope',
      ariaLabel: 'Agent token scope',
      kind: 'labeled-control-aria-label-mismatch',
    });
  });

  it('allows matching prefixed aria-label and ignores aria-hidden decorative children', () => {
    const src = `
      export const View = () => (
        <>
          <button type="button" aria-label="Details — toggle archival details">Details</button>
          <button type="button" aria-label="Close search">
            <kbd aria-hidden="true">Esc</kbd>
            <span>Close</span>
          </button>
          <button type="button" aria-label="Clear focus">
            <span aria-hidden="true">×</span>
          </button>
        </>
      );
    `;
    expect(scanSourceForLabelInNameViolations(src, 'Compliant.tsx')).toEqual([]);
  });

  it('allows trailing colon on wrapping label text when aria-label starts with the label word', () => {
    expect(visibleLabelMatchesAriaName('Trace:', 'Trace — filter migration map by person')).toBe(true);
    expect(visibleLabelMatchesAriaName('Stage:', 'Filter migration map by era')).toBe(false);
  });

  it('decodes HTML entities in a single pass without double-unescaping', () => {
    expect(normalizeText('A &amp; B &lt;tag&gt; &quot;quoted&quot; &#39;s&apos;&nbsp;end')).toBe(
      'A & B <tag> "quoted" \'s\' end'
    );
    expect(normalizeText('&amp;lt;')).toBe('&lt;');
    expect(normalizeText('&amp;gt;')).toBe('&gt;');
    expect(normalizeText('&amp;quot;')).toBe('&quot;');
    expect(normalizeText('&amp;#39;')).toBe('&#39;');
    expect(normalizeText('&amp;apos;')).toBe('&apos;');
    expect(normalizeText('a&amp;nbsp;b')).toBe('a&nbsp;b');

    const src = `
      export const View = () => (
        <button type="button" aria-label="Show &lt;tag&gt;">Show &amp;lt;tag&amp;gt;</button>
      );
    `;
    const violations = scanSourceForLabelInNameViolations(src, 'Entity.tsx');
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      visibleText: 'Show &lt;tag&gt;',
      ariaLabel: 'Show &lt;tag&gt;',
    });
  });

  it('passes cleanly across the Kinloom UI source tree', () => {
    const audit = runLabelInNameAudit();
    expect(audit.ok).toBe(true);
    expect(audit.violations).toEqual([]);
    expect(audit.filesScanned).toBeGreaterThan(20);
  });
});
