import type { KinloomUiPlugin } from '@kinloom/ui/app';
import { describe, expect, it } from 'vitest';
import { fetchRuntimeBootstrap, loadUiPlugins, resolveDesiredWorkerUiPluginKeys } from './main.js';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

const SAMPLE_SITE_CONFIG = {
  schemaVersion: 1,
  site: {
    title: 'Hawthorne Family Archive',
    familyName: 'Hawthorne',
    gedcomSourceName: 'HAWTHORNE_ARCHIVE',
    description: 'Private archival explorer.',
  },
};

describe('fetchRuntimeBootstrap', () => {
  it('falls back to /api/site-config when /api/bootstrap returns 5xx, preserving siteConfig, authenticated, and enabledServerPlugins', async () => {
    const requested: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requested.push(url);
      if (url === '/api/bootstrap') {
        return new Response('Internal Server Error', { status: 500 });
      }
      if (url === '/api/site-config') {
        return jsonRes({
          siteConfig: SAMPLE_SITE_CONFIG,
          authenticated: true,
          enabledServerPlugins: ['kinloom-open-finance'],
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const envelope = await fetchRuntimeBootstrap(fetchImpl);
    expect(requested).toEqual(['/api/bootstrap', '/api/site-config']);
    expect(envelope.siteConfig.site.title).toBe('Hawthorne Family Archive');
    expect(envelope.authenticated).toBe(true);
    expect(envelope.enabledServerPlugins).toEqual(['kinloom-open-finance']);
    expect(envelope.authState).toBeUndefined();
    expect(envelope.pronunciations).toBeUndefined();
    expect(envelope.onboarding).toBeUndefined();
  });

  it('falls back to /api/site-config when /api/bootstrap returns 404', async () => {
    const requested: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requested.push(url);
      if (url === '/api/bootstrap') {
        return new Response('Not Found', { status: 404 });
      }
      if (url === '/api/site-config') {
        return jsonRes({
          siteConfig: SAMPLE_SITE_CONFIG,
          authenticated: false,
          enabledServerPlugins: [],
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const envelope = await fetchRuntimeBootstrap(fetchImpl);
    expect(requested).toEqual(['/api/bootstrap', '/api/site-config']);
    expect(envelope.siteConfig.site.title).toBe('Hawthorne Family Archive');
    expect(envelope.authenticated).toBe(false);
    expect(envelope.enabledServerPlugins).toEqual([]);
  });

  it('degrades to fallback envelope when both /api/bootstrap and /api/site-config fail with 5xx', async () => {
    const requested: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requested.push(url);
      return new Response('Service Unavailable', { status: 503 });
    };

    const envelope = await fetchRuntimeBootstrap(fetchImpl);
    expect(requested).toEqual(['/api/bootstrap', '/api/site-config']);
    expect(envelope.siteConfig.site.title).toBe('Family Archive');
    expect(envelope.authenticated).toBe(false);
    expect(envelope.enabledServerPlugins).toBeNull();
  });

  it('reuses cached UI plugin instances across login refreshes while loading newly enabled plugins', async () => {
    const cache = new Map();
    const loads: string[] = [];
    const loader = async (key: string): Promise<KinloomUiPlugin> => {
      loads.push(key);
      return { id: `plugin:${key}`, name: key };
    };

    expect(resolveDesiredWorkerUiPluginKeys([])).toEqual(['narrative-audio', 'stories']);
    const initial = await loadUiPlugins(['kinloom-recipes'], cache, loader);
    expect(initial.map((p) => p.id)).toEqual(['plugin:narrative-audio', 'plugin:stories', 'plugin:recipes']);
    expect(loads).toEqual(['narrative-audio', 'stories', 'recipes']);

    const refreshed = await loadUiPlugins(['kinloom-recipes', 'kinloom-weekly-digest'], cache, loader);
    expect(refreshed.map((p) => p.id)).toEqual([
      'plugin:narrative-audio',
      'plugin:stories',
      'plugin:recipes',
      'plugin:weekly-digest',
    ]);
    expect(refreshed[0]).toBe(initial[0]);
    expect(refreshed[1]).toBe(initial[1]);
    expect(refreshed[2]).toBe(initial[2]);
    expect(loads).toEqual(['narrative-audio', 'stories', 'recipes', 'weekly-digest']);
  });
});
