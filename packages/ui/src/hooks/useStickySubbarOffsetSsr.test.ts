import { createElement, useRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  measureStickySubbarHeight,
  syncStickySubbarHeightVar,
  useStickySubbarOffset,
} from './useStickySubbarOffset.js';

function SsrStickySubbarProbe(): ReturnType<typeof createElement> {
  const ref = useRef<HTMLDivElement | null>(null);
  useStickySubbarOffset(ref);
  return createElement('div', { ref }, 'Sticky subbar');
}

describe('useStickySubbarOffset SSR safety in Node environment', () => {
  it('renders cleanly and no-ops helpers when window and document are undefined', () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');

    expect(measureStickySubbarHeight(null)).toBe(0);
    expect(syncStickySubbarHeightVar()).toBeUndefined();

    const html = renderToStaticMarkup(createElement(SsrStickySubbarProbe));
    expect(html).toBe('<div>Sticky subbar</div>');
  });
});
