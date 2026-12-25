import { describe, expect, it } from 'vitest';
import {
  applyWallPrintConfigToSearchParams,
  buildWallPrintDeepLinkPath,
  clearWallPrintSearchParams,
  isWallPrintOpenInSearchParams,
  openWallPrintSearchParams,
  parseWallPrintConfigFromSearchParams,
  WALL_PRINT_QUERY_PARAMS,
} from './wallPrintUrlSync.js';

describe('wallPrintUrlSync', () => {
  const eligibleFocalIds = new Set(['p_arthur', 'p_clara', 'p_ben']);

  it('detects open state only when print=1', () => {
    expect(isWallPrintOpenInSearchParams(new URLSearchParams('print=1'))).toBe(true);
    expect(isWallPrintOpenInSearchParams(new URLSearchParams('print=0'))).toBe(false);
    expect(isWallPrintOpenInSearchParams(new URLSearchParams('print=true'))).toBe(false);
    expect(isWallPrintOpenInSearchParams(new URLSearchParams(''))).toBe(false);
  });

  it('parses valid preset, palette, size, focal, portraits, and events parameters', () => {
    const params = new URLSearchParams(
      'print=1&preset=celestial-astrolabe&palette=blueprint&size=30x30&focal=p_ben&portraits=0&events=0'
    );
    expect(
      parseWallPrintConfigFromSearchParams({
        searchParams: params,
        eligibleFocalIds,
        initialFocalPersonId: 'p_arthur',
      })
    ).toEqual({
      preset: 'celestial-astrolabe',
      palette: 'blueprint',
      size: '30x30',
      focalPersonId: 'p_ben',
      includePortraits: false,
      includeEvents: false,
    });
  });

  it('falls back safely for invalid preset, palette, size, toggles, and living/unknown focal IDs', () => {
    const params = new URLSearchParams(
      'print=1&preset=not-a-preset&palette=neon&size=99x99&focal=p_living&portraits=maybe&events=nope'
    );
    expect(
      parseWallPrintConfigFromSearchParams({
        searchParams: params,
        eligibleFocalIds,
        initialFocalPersonId: 'p_arthur',
      })
    ).toEqual({
      preset: 'spacetime-tapestry',
      palette: 'parchment',
      size: '48x30',
      focalPersonId: '',
      includePortraits: true,
      includeEvents: true,
    });
  });

  it('uses initialFocalPersonId only when focal param is absent and person is eligible', () => {
    const params = new URLSearchParams('print=1&portraits=0&events=0');
    expect(
      parseWallPrintConfigFromSearchParams({
        searchParams: params,
        eligibleFocalIds,
        initialFocalPersonId: 'p_arthur',
      }).focalPersonId
    ).toBe('p_arthur');

    expect(
      parseWallPrintConfigFromSearchParams({
        searchParams: params,
        eligibleFocalIds,
        initialFocalPersonId: 'p_living',
      }).focalPersonId
    ).toBe('');
  });

  it('applies config to search params while preserving unrelated parameters and cleans up defaults', () => {
    const current = new URLSearchParams('surface=fan&branch=mercer');
    const opened = openWallPrintSearchParams(current);
    expect(opened.get('print')).toBe('1');
    expect(opened.get('surface')).toBe('fan');
    expect(opened.get('branch')).toBe('mercer');

    const configured = applyWallPrintConfigToSearchParams(opened, {
      preset: 'celestial-astrolabe',
      palette: 'parchment',
      size: '24x36',
      focalPersonId: 'p_clara',
      includePortraits: false,
      includeEvents: false,
    });
    expect(configured.get('surface')).toBe('fan');
    expect(configured.get('branch')).toBe('mercer');
    expect(configured.get('print')).toBe('1');
    expect(configured.get('preset')).toBe('celestial-astrolabe');
    expect(configured.get('palette')).toBe('parchment');
    expect(configured.get('size')).toBe('24x36');
    expect(configured.get('focal')).toBe('p_clara');
    expect(configured.get('portraits')).toBe('0');
    expect(configured.get('events')).toBe('0');

    const cleared = clearWallPrintSearchParams(configured);
    for (const key of WALL_PRINT_QUERY_PARAMS) {
      expect(cleared.has(key)).toBe(false);
    }
    expect(cleared.get('surface')).toBe('fan');
    expect(cleared.get('branch')).toBe('mercer');
  });

  it('builds clean token-free deep-link paths without leaking token or og query params', () => {
    const path = buildWallPrintDeepLinkPath('/tree', '?surface=fan&token=secret123&og=abc', {
      preset: 'spacetime-tapestry',
      palette: 'nocturne',
      size: '48x30',
      focalPersonId: 'p_arthur',
      includePortraits: true,
      includeEvents: false,
    });
    expect(path).toContain('/tree?');
    expect(path).toContain('surface=fan');
    expect(path).toContain('print=1');
    expect(path).toContain('palette=nocturne');
    expect(path).toContain('focal=p_arthur');
    expect(path).toContain('events=0');
    expect(path).not.toContain('token=');
    expect(path).not.toContain('og=');
  });
});
