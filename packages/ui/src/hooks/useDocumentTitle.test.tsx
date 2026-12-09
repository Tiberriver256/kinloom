/** @vitest-environment jsdom */
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { formatDocumentTitle, useDocumentTitle } from './useDocumentTitle.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TitleHarness: React.FC<{
  readonly pageTitle?: string | null | undefined;
  readonly siteTitle?: string | undefined;
  readonly enabled?: boolean | undefined;
}> = ({ pageTitle, siteTitle, enabled }) => {
  useDocumentTitle(pageTitle, { siteTitle, enabled });
  return <div>Title Harness</div>;
};

describe('formatDocumentTitle', () => {
  it('formats pageTitle and siteTitle with an em-dash separator', () => {
    expect(formatDocumentTitle('Migration Map', 'Alder Family Archive')).toBe(
      'Migration Map — Alder Family Archive'
    );
  });

  it('trims surrounding whitespace on both segments', () => {
    expect(formatDocumentTitle('  Places  ', '  Alder Family Archive  ')).toBe(
      'Places — Alder Family Archive'
    );
  });

  it('omits separator when siteTitle is blank or missing', () => {
    expect(formatDocumentTitle('Page Not Found', '   ')).toBe('Page Not Found');
    expect(formatDocumentTitle('Page Not Found', '')).toBe('Page Not Found');
    expect(formatDocumentTitle('Page Not Found', undefined)).toBe('Page Not Found');
    expect(formatDocumentTitle('Page Not Found', null)).toBe('Page Not Found');
  });

  it('returns siteTitle alone when pageTitle is blank or null', () => {
    expect(formatDocumentTitle(null, 'Alder Family Archive')).toBe('Alder Family Archive');
    expect(formatDocumentTitle('', 'Alder Family Archive')).toBe('Alder Family Archive');
    expect(formatDocumentTitle('   ', 'Alder Family Archive')).toBe('Alder Family Archive');
  });

  it('returns an empty string when both segments are blank', () => {
    expect(formatDocumentTitle('  ', '  ')).toBe('');
    expect(formatDocumentTitle(undefined, undefined)).toBe('');
  });
});

describe('useDocumentTitle', () => {
  afterEach(() => {
    document.title = '';
  });

  it('sets document.title on mount, updates on prop change, and restores siteTitle on unmount', () => {
    document.title = 'Initial Shell Title';
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(<TitleHarness pageTitle="Evidence & Sources" siteTitle="Alder Family Archive" />);
      });
      expect(document.title).toBe('Evidence & Sources — Alder Family Archive');

      act(() => {
        root.render(<TitleHarness pageTitle="Kinship Finder" siteTitle="Alder Family Archive" />);
      });
      expect(document.title).toBe('Kinship Finder — Alder Family Archive');

      act(() => {
        root.unmount();
      });
      expect(document.title).toBe('Alder Family Archive');
    } finally {
      container.remove();
    }
  });

  it('handles blank siteTitle without a dangling separator and clears stale title on unmount', () => {
    document.title = 'Static Shell';
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(<TitleHarness pageTitle="Page Not Found" siteTitle="   " />);
      });
      expect(document.title).toBe('Page Not Found');

      act(() => {
        root.unmount();
      });
      expect(document.title).toBe('');
    } finally {
      container.remove();
    }
  });

  it('does not modify document.title when enabled is false', () => {
    document.title = 'Sign In — Alder Family Archive';
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(<TitleHarness pageTitle="Places" siteTitle="Alder Family Archive" enabled={false} />);
      });
      expect(document.title).toBe('Sign In — Alder Family Archive');

      act(() => {
        root.unmount();
      });
      expect(document.title).toBe('Sign In — Alder Family Archive');
    } finally {
      container.remove();
    }
  });

  it('is safe during SSR when document is undefined', () => {
    const originalDocument = globalThis.document;
    Object.defineProperty(globalThis, 'document', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      const html = renderToStaticMarkup(
        <TitleHarness pageTitle="Family Tree" siteTitle="Alder Family Archive" />
      );
      expect(html).toContain('Title Harness');
    } finally {
      Object.defineProperty(globalThis, 'document', {
        value: originalDocument,
        configurable: true,
        writable: true,
      });
    }
  });
});
