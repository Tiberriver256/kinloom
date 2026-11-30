/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { ObservabilityStatsClient } from '../../adapters/observabilityStatsClient.js';
import type { UiAdminObservabilityStats } from '../../lib/observabilityStatsModel.js';
import { KinloomPluginProvider } from '../PluginContext.js';
import { ObservabilityStatsProvider } from './ObservabilityStatsContext.js';
import { ObservabilityStatsPanel } from './ObservabilityStatsPanel.js';
import { PageVisitBadge } from './PageVisitBadge.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];

function makeStats(overrides: Partial<UiAdminObservabilityStats> = {}): UiAdminObservabilityStats {
  return {
    generated_at: '2026-11-28T12:00:00.000Z',
    window: '30d',
    privacy_mode: 'aggregate-cookie-free',
    public_badges_enabled: true,
    bundle_revision: 5,
    workers_observability_paired: false,
    totals: { views_7d: 10, views_30d: 25, views_all_time: 80 },
    cache: { hits: 0, misses: 0, not_modified: 0, total_requests: 0, hit_ratio: null },
    daily_trend: [
      { day_utc: '2026-11-27', views: 0 },
      { day_utc: '2026-11-28', views: 10 },
    ],
    top_pages: [
      {
        route_key: '/place/oakridge',
        entity_kind: 'place',
        entity_slug: 'oakridge',
        title: 'Oakridge',
        views: 10,
      },
    ],
    top_by_kind: {
      people: [],
      places: [
        {
          route_key: '/place/oakridge',
          entity_kind: 'place',
          entity_slug: 'oakridge',
          title: 'Oakridge',
          views: 10,
        },
      ],
      narratives: [],
    },
    ...overrides,
  };
}

const SearchProbe: React.FC = () => {
  const loc = useLocation();
  return <output data-testid="obs-search-probe">{loc.search}</output>;
};

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('ObservabilityStatsPanel URL sync, standalone mode, and PageVisitBadge edge states', () => {
  it('syncs obsWin and obsCat with router URL, strips defaults, handles non-Error failures, and works outside a router', async () => {
    let failToggle = true;
    let throwRawLoad = false;
    const client: ObservabilityStatsClient = {
      async getAdminStats(win) {
        if (throwRawLoad) {
          throw 'raw stats failure';
        }
        return makeStats({ window: win ?? '30d' });
      },
      async setPublicBadgesEnabled(enabled) {
        if (failToggle) {
          throw 'Toggle save blocked';
        }
        return enabled;
      },
      async getPublicPageVisitCount() {
        return null;
      },
    };

    const c = document.createElement('div');
    document.body.append(c);
    const root = createRoot(c);
    cleanups.push(() => {
      act(() => root.unmount());
      c.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin?tab=plugins&obsWin=7d&obsCat=places']}>
          <KinloomPluginProvider plugins={[]}>
            <ObservabilityStatsProvider client={client} defaultWindow="30d" initialShowPublicBadges={true}>
              <SearchProbe />
              <ObservabilityStatsPanel />
            </ObservabilityStatsProvider>
          </KinloomPluginProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const probe = () => c.querySelector('[data-testid="obs-search-probe"]')?.textContent ?? '';
    expect(probe()).toContain('obsWin=7d');
    expect(probe()).toContain('obsCat=places');
    expect(c.textContent).toContain('Standalone server counter');

    await act(async () => {
      [...c.querySelectorAll('button')].find((b) => b.textContent === 'Ancestors')?.click();
      await Promise.resolve();
    });
    expect(probe()).toContain('obsCat=people');
    expect(c.textContent).toContain('No recorded visits for this category in the selected window yet.');

    await act(async () => {
      [...c.querySelectorAll('button')].find((b) => b.textContent === '30 Days')?.click();
      await Promise.resolve();
    });
    await act(async () => {
      [...c.querySelectorAll('button')].find((b) => b.textContent === 'All Pages')?.click();
      await Promise.resolve();
    });
    expect(probe()).toBe('?tab=plugins');

    const sw = c.querySelector<HTMLInputElement>('[data-testid="obs-public-badges-switch"]')!;
    await act(async () => {
      sw.click();
      await Promise.resolve();
    });
    expect(c.textContent).toContain('Toggle save blocked');

    failToggle = false;
    await act(async () => {
      sw.click();
      await Promise.resolve();
    });
    expect(c.textContent).toContain('Public visit counts hidden.');

    // Non-Error string failure on Refresh Stats
    throwRawLoad = true;
    await act(async () => {
      [...c.querySelectorAll('button')].find((b) => b.textContent?.includes('Refresh Stats'))?.click();
      await Promise.resolve();
    });
    expect(c.textContent).toContain('raw stats failure');
    throwRawLoad = false;

    // Standalone mount WITHOUT MemoryRouter (inRouter === false)
    await act(async () => {
      root.render(
        <KinloomPluginProvider plugins={[]}>
          <ObservabilityStatsProvider client={client} defaultWindow="30d" initialShowPublicBadges={false}>
            <ObservabilityStatsPanel />
          </ObservabilityStatsProvider>
        </KinloomPluginProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(c.querySelector('[data-testid="admin-observability-stats"]')).not.toBeNull();
  });

  it('handles empty slug, null count, rejected fetch, and unmount-before-resolve in PageVisitBadge cleanly', async () => {
    let resolveDeferred: ((val: null) => void) | null = null;
    const rejectingClient: ObservabilityStatsClient = {
      async getAdminStats() {
        return null;
      },
      async setPublicBadgesEnabled(next) {
        return next;
      },
      async getPublicPageVisitCount(params) {
        if (params.slug === 'throw-err') {
          throw new Error('network error');
        }
        if (params.slug === 'deferred-slug') {
          return new Promise((res) => {
            resolveDeferred = res;
          });
        }
        return null;
      },
    };

    const c = document.createElement('div');
    document.body.append(c);
    const root = createRoot(c);
    cleanups.push(() => {
      act(() => root.unmount());
      c.remove();
    });

    await act(async () => {
      root.render(
        <ObservabilityStatsProvider
          client={rejectingClient}
          defaultWindow="30d"
          initialShowPublicBadges={true}
        >
          <PageVisitBadge entityKind="person" entitySlug="" />
          <PageVisitBadge entityKind="person" entitySlug="throw-err" />
          <PageVisitBadge entityKind="place" entitySlug="null-count" />
          <PageVisitBadge entityKind="place" entitySlug="deferred-slug" />
        </ObservabilityStatsProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(c.innerHTML).toBe('');

    // Unmount before deferred fetch resolves -> exercises !active guard
    act(() => {
      root.unmount();
    });
    await act(async () => {
      resolveDeferred?.(null);
      await Promise.resolve();
    });
  });
});

describe('ObservabilityStatsPanel comparative KPIs, direct chart labels, contextualized tooltips, and route share bars', () => {
  it('renders unified Visits terminology, comparative 7d/30d daily pace, contextualized UTC bar tooltips, and right-aligned route share column', async () => {
    const client: ObservabilityStatsClient = {
      async getAdminStats() {
        return makeStats({
          totals: { views_7d: 21, views_30d: 60, views_all_time: 120 },
          daily_trend: [
            { day_utc: '2026-11-27', views: 7 },
            { day_utc: '2026-11-28', views: 14 },
          ],
          top_pages: [
            {
              route_key: '/place/oakridge',
              entity_kind: 'place',
              entity_slug: 'oakridge',
              title: 'Oakridge',
              views: 15,
            },
          ],
        });
      },
      async setPublicBadgesEnabled(enabled) {
        return enabled;
      },
      async getPublicPageVisitCount() {
        return null;
      },
    };

    const c = document.createElement('div');
    document.body.append(c);
    const root = createRoot(c);
    cleanups.push(() => {
      act(() => root.unmount());
      c.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin?tab=plugins']}>
          <KinloomPluginProvider plugins={[]}>
            <ObservabilityStatsProvider client={client} defaultWindow="30d" initialShowPublicBadges={true}>
              <ObservabilityStatsPanel />
            </ObservabilityStatsProvider>
          </KinloomPluginProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(c.textContent).toContain('Visits (7d)');
    expect(c.textContent).toContain('Visits (30d)');
    expect(c.textContent).toContain('All-Time Visits');
    expect(c.textContent).toContain('3.0 visits/day · +50% vs 30d pace');
    expect(c.textContent).toContain('2.0 visits/day · 50.0% of all-time');
    expect(c.textContent).toContain('Cookie-free aggregate');

    const svg = c.querySelector('[data-testid="obs-daily-trend-chart"]');
    expect(svg?.textContent).toContain('14 visits');
    expect(svg?.textContent).toContain('2026-11-28 (UTC): 14 visits');

    const table = c.querySelector('[data-testid="obs-top-pages-table"]');
    expect(table?.textContent).toContain('Window Share');
    expect(table?.textContent).toContain('25.0%');
  });
});
