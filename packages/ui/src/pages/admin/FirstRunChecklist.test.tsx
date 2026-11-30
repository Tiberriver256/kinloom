/** @vitest-environment jsdom */
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FirstRunChecklist } from './FirstRunChecklist.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];

function mountEl(el: React.ReactElement): HTMLDivElement {
  const c = document.createElement('div');
  document.body.append(c);
  const root = createRoot(c);
  act(() => {
    root.render(el);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    c.remove();
  });
  return c;
}

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('FirstRunChecklist', () => {
  it('renders onboarding steps for fresh archives, switches to Updates tab via callback, persists dismissal, and hides once invites and members exist', () => {
    const onSelectTab = vi.fn();
    const c = mountEl(
      <FirstRunChecklist hasInvites={false} hasAdditionalMembers={false} onSelectTab={onSelectTab} />
    );
    expect(c.textContent).toContain('Your Archive Is Live');

    const updatesBtn = [...c.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Updates & Rollback')
    )!;
    act(() => {
      updatesBtn.click();
    });
    expect(onSelectTab).toHaveBeenCalledWith('updates');

    const dismissBtn = [...c.querySelectorAll('button')].find((b) => b.textContent === 'Dismiss')!;
    act(() => {
      dismissBtn.click();
    });
    expect(c.textContent).toBe('');

    // Persisted in localStorage
    const remounted = mountEl(<FirstRunChecklist hasInvites={false} hasAdditionalMembers={false} />);
    expect(remounted.textContent).toBe('');

    // Hides automatically once archive has invites & additional members
    window.localStorage.clear();
    const mature = mountEl(<FirstRunChecklist hasInvites hasAdditionalMembers />);
    expect(mature.textContent).toBe('');
  });

  it('marks step 1 complete when invites exist, renders fallback anchor without onSelectTab, and handles restricted localStorage gracefully', () => {
    const withInvite = mountEl(<FirstRunChecklist hasInvites hasAdditionalMembers={false} />);
    expect(withInvite.textContent).toContain('✓');
    const updatesLink = [...withInvite.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('Updates & Rollback')
    );
    expect(updatesLink?.getAttribute('href')).toBe('/admin?tab=updates');

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });

    const restricted = mountEl(<FirstRunChecklist hasInvites={false} hasAdditionalMembers={false} />);
    expect(restricted.textContent).toContain('Your Archive Is Live');
    const dismissBtn = restricted.querySelector('button')!;
    act(() => {
      dismissBtn.click();
    });
    expect(restricted.textContent).toBe('');
  });
});
