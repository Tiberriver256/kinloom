/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebMcpHostAdapter, WebMcpRegisteredToolDefinition } from '../../browser/webMcpAdapter.js';
import { KinloomApp } from '../../KinloomApp.js';
import { createWebMcpPlugin } from '../webMcpPlugin.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic WebMCP Archive',
    familyName: 'Jones Family',
    gedcomSourceName: 'WEBMCP_TEST',
  },
});

const { bundle: testBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'public',
  people: [
    {
      id: 'p_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1842-03-14',
      death_edtf: '1912-10-08',
      portrait_url: null,
    },
    {
      id: 'p_zhang',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      given_name: 'Wei',
      surname: 'Zhang',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1870-06-12',
      death_edtf: '1948-11-03',
      portrait_url: null,
    },
    {
      id: 'p_alex',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      alt_names: [],
      sex: 'M',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1990-05-01',
      death_edtf: '',
      portrait_url: null,
    },
  ],
  places: [
    {
      id: 'pl_riverside',
      slug: 'riverside',
      name: 'Riverside',
      full_name: 'Riverside, Oak County, Oregon, USA',
      place_type: 'town',
      parent_id: null,
      lat: 44.05,
      lng: -123.09,
    },
  ],
  events: [
    {
      id: 'ev_birth_sidney',
      title: 'Birth of Sidney Jones',
      summary: 'Born in Riverside.',
      event_kind: 'point_event',
      scope: 'personal',
      edtf_date: '1842-03-14',
      place_id: 'pl_riverside',
      participants: [{ person_id: 'p_sidney', role: 'principal' }],
      sources: [],
    },
    {
      id: 'ev_birth_zhang',
      title: 'Birth of Zhang Wei',
      summary: 'Born in Riverside.',
      event_kind: 'point_event',
      scope: 'personal',
      edtf_date: '1870-06-12',
      place_id: 'pl_riverside',
      participants: [{ person_id: 'p_zhang', role: 'principal' }],
      sources: [],
    },
  ],
  sources: [],
  kinship: [
    {
      from: 'p_sidney',
      to: 'p_zhang',
      relation: 'parent',
    },
  ],
});

interface RecordedRegistration {
  readonly def: WebMcpRegisteredToolDefinition;
  readonly signal: AbortSignal;
}

function createFakeAdapter(supported: boolean): {
  adapter: WebMcpHostAdapter;
  isSupportedSpy: ReturnType<typeof vi.fn<() => boolean>>;
  registrations: RecordedRegistration[];
  waitForToolsCalls: Promise<unknown>[];
  activeRegistrations: () => RecordedRegistration[];
} {
  const registrations: RecordedRegistration[] = [];
  const waitForToolsCalls: Promise<unknown>[] = [];
  const isSupportedSpy = vi.fn(() => supported);

  const adapter: WebMcpHostAdapter = {
    isSecureContext: () => true,
    isSupported: isSupportedSpy,
    registerTool: (tool, signal) => {
      if (!supported) {
        return false;
      }
      registrations.push({ def: tool, signal });
      return true;
    },
    waitForToolsUntil: (promise) => {
      waitForToolsCalls.push(promise);
    },
  };

  return {
    adapter,
    isSupportedSpy,
    registrations,
    waitForToolsCalls,
    activeRegistrations: () => registrations.filter((entry) => !entry.signal.aborted),
  };
}

async function waitForCondition(predicate: () => boolean, message: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  expect(predicate(), message).toBe(true);
}

async function clickPrimaryNavLink(container: HTMLElement, label: string): Promise<void> {
  const nav = container.querySelector('nav[aria-label="Primary"]');
  expect(nav).not.toBeNull();
  const link = [...(nav?.querySelectorAll('a') ?? [])].find((anchor) => anchor.textContent === label);
  expect(link, `Primary nav link "${label}" must exist`).toBeDefined();
  await act(async () => {
    link?.click();
  });
}

describe('WebMcpShellBridge and WebMcpContext navigation stability', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
  });

  it('navigates cleanly across primary navbar routes without render loops when WebMCP is unsupported', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fake = createFakeAdapter(false);
    const plugin = createWebMcpPlugin({ enabled: true, adapter: fake.adapter });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <KinloomApp
          siteConfig={siteConfig}
          initialBundle={testBundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          plugins={[plugin]}
          initialEntries={['/']}
        />
      );
    });
    await waitForCondition(
      () => Boolean(container?.querySelector('h1')?.textContent?.includes('Jones Family')),
      'Index heading should render'
    );

    const rendersAfterMount = fake.isSupportedSpy.mock.calls.length;
    expect(rendersAfterMount).toBeLessThan(10);
    expect(fake.registrations).toHaveLength(0);

    await clickPrimaryNavLink(container, 'Places');
    await waitForCondition(
      () => container?.querySelector('h1')?.textContent === 'Places',
      'Places heading should render after navbar click'
    );
    expect(container.textContent).toContain('Riverside');

    await clickPrimaryNavLink(container, 'Tree');
    await waitForCondition(
      () => container?.querySelector('[role="group"][aria-label*="family tree"]') !== null,
      'Tree chart should render after navbar click'
    );

    await clickPrimaryNavLink(container, 'Time');
    await waitForCondition(
      () => /Historical Snapshot \d{4}/.test(container?.querySelector('h1')?.textContent ?? ''),
      'Time heading should render after navbar click'
    );

    await clickPrimaryNavLink(container, 'Map');
    await waitForCondition(
      () => container?.querySelector('[aria-label="Filter migration map by person"]') !== null,
      'Map filter should render after navbar click'
    );

    await clickPrimaryNavLink(container, 'People');
    await waitForCondition(
      () => Boolean(container?.querySelector('h1')?.textContent?.includes('Jones Family')),
      'People index heading should render after returning from Map'
    );

    expect(fake.registrations).toHaveLength(0);
    expect(fake.isSupportedSpy.mock.calls.length).toBeLessThan(20);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('registers tools once per route, survives tool invocation and pause toggle, and updates route tools across navbar clicks when WebMCP is supported', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fake = createFakeAdapter(true);
    const plugin = createWebMcpPlugin({ enabled: true, adapter: fake.adapter });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <KinloomApp
          siteConfig={siteConfig}
          initialBundle={testBundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          plugins={[plugin]}
          initialEntries={['/']}
        />
      );
    });
    await waitForCondition(
      () => fake.activeRegistrations().length === 5,
      'Base WebMCP tools should register on initial route'
    );

    expect(container.querySelector('h1')?.textContent).toContain('Jones Family');
    expect(fake.waitForToolsCalls).toHaveLength(1);
    expect(fake.registrations).toHaveLength(5);
    expect(fake.activeRegistrations().map((entry) => entry.def.name)).toEqual([
      'kinloom_get_archive_overview',
      'kinloom_search_people',
      'kinloom_get_person',
      'kinloom_search_places',
      'kinloom_navigate',
    ]);

    const overviewTool = fake
      .activeRegistrations()
      .find((e) => e.def.name === 'kinloom_get_archive_overview');
    expect(overviewTool).toBeDefined();
    let overviewResult: unknown;
    await act(async () => {
      overviewResult = await overviewTool?.def.execute({});
    });
    await waitForCondition(
      () => Boolean(container?.textContent?.includes('Agent read: kinloom_get_archive_overview')),
      'Footer pill should reflect last invoked tool'
    );

    expect(overviewResult).toEqual({
      ok: true,
      data: {
        siteTitle: 'Synthetic WebMCP Archive',
        currentRoute: '/',
        deceasedPeopleCount: 2,
        placesCount: 1,
        sourcesCount: 0,
      },
    });
    // Invoking a tool updates lastInvokedTool in context and must not tear down or re-register tools.
    expect(fake.waitForToolsCalls).toHaveLength(1);
    expect(fake.registrations).toHaveLength(5);
    expect(overviewTool?.signal.aborted).toBe(false);

    await clickPrimaryNavLink(container, 'Places');
    await waitForCondition(
      () => container?.querySelector('h1')?.textContent === 'Places' && fake.waitForToolsCalls.length === 2,
      'Places route and tool batch should settle'
    );
    expect(overviewTool?.signal.aborted).toBe(true);
    expect(fake.activeRegistrations().map((entry) => entry.def.name)).toEqual([
      'kinloom_get_archive_overview',
      'kinloom_search_people',
      'kinloom_get_person',
      'kinloom_search_places',
      'kinloom_navigate',
    ]);

    await clickPrimaryNavLink(container, 'Tree');
    await waitForCondition(
      () =>
        container?.querySelector('[role="group"][aria-label*="family tree"]') !== null &&
        fake.activeRegistrations().some((entry) => entry.def.name === 'kinloom_focus_tree_person'),
      'Tree route and kinloom_focus_tree_person tool should settle'
    );
    expect(fake.waitForToolsCalls).toHaveLength(3);

    await clickPrimaryNavLink(container, 'Time');
    await waitForCondition(
      () =>
        /Historical Snapshot \d{4}/.test(container?.querySelector('h1')?.textContent ?? '') &&
        fake.activeRegistrations().some((entry) => entry.def.name === 'kinloom_filter_timeline_year'),
      'Time route and kinloom_filter_timeline_year tool should settle'
    );
    expect(fake.waitForToolsCalls).toHaveLength(4);

    await clickPrimaryNavLink(container, 'Map');
    await waitForCondition(
      () =>
        container?.querySelector('[aria-label="Filter migration map by person"]') !== null &&
        fake.waitForToolsCalls.length === 5,
      'Map route and tool batch should settle'
    );

    await clickPrimaryNavLink(container, 'People');
    await waitForCondition(
      () =>
        Boolean(container?.querySelector('h1')?.textContent?.includes('Jones Family')) &&
        fake.waitForToolsCalls.length === 6,
      'People route and tool batch should settle'
    );
    expect(fake.activeRegistrations().map((entry) => entry.def.name)).toEqual([
      'kinloom_get_archive_overview',
      'kinloom_search_people',
      'kinloom_get_person',
      'kinloom_search_places',
      'kinloom_navigate',
    ]);

    // Pause and resume via footer status pill to prove setPaused aborts cleanly without looping.
    const pillButton = [...container.querySelectorAll<HTMLButtonElement>('footer button')].find((btn) =>
      btn.textContent?.includes('Agent')
    );
    expect(pillButton).toBeDefined();
    await act(async () => {
      pillButton?.click();
    });
    const pauseButton = [...container.querySelectorAll<HTMLButtonElement>('footer button')].find((btn) =>
      btn.textContent?.includes('Pause Agent Tools')
    );
    expect(pauseButton).toBeDefined();
    await act(async () => {
      pauseButton?.click();
    });
    await waitForCondition(
      () => fake.activeRegistrations().length === 0,
      'Pausing WebMCP must abort active tool registrations'
    );
    expect(container.textContent).toContain('Agent Tools Paused');

    const resumeButton = [...container.querySelectorAll<HTMLButtonElement>('footer button')].find((btn) =>
      btn.textContent?.includes('Resume Agent Tools')
    );
    expect(resumeButton).toBeDefined();
    await act(async () => {
      resumeButton?.click();
    });
    await waitForCondition(
      () => fake.activeRegistrations().length === 5,
      'Resuming WebMCP must re-register tools once'
    );
    expect(fake.waitForToolsCalls).toHaveLength(7);

    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });
});
