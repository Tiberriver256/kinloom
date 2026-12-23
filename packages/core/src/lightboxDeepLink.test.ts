import { describe, expect, it } from 'vitest';
import { resolveRouteOgMetadata } from './brandkit.js';
import { type MediaCallout, parseKinloomConfig } from './index.js';
import {
  buildLightboxDeepLinkPath,
  findMediaCalloutByKey,
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  resolveMediaCalloutKey,
  sanitizeLightboxQueryParam,
} from './lightboxDeepLink.js';

const SAMPLE_CALLOUTS: readonly MediaCallout[] = [
  { id: 'sig-top', label: 'Signature in top margin', bbox: [0.1, 0.1, 0.4, 0.2] },
  { label: 'Postmark stamp', bbox: [0.6, 0.1, 0.9, 0.3] },
];

const SITE_CONFIG = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    footerCredit: 'Built with Kinloom',
  },
  theme: { accent: '#2F5245' },
  brand: { dynamicOg: true },
});

describe('lightboxDeepLink helpers', () => {
  it('sanitizes lightbox query params safely', () => {
    expect(sanitizeLightboxQueryParam('  media-123  ')).toBe('media-123');
    expect(sanitizeLightboxQueryParam('')).toBeUndefined();
    expect(sanitizeLightboxQueryParam('   ')).toBeUndefined();
    expect(sanitizeLightboxQueryParam(null)).toBeUndefined();
    expect(sanitizeLightboxQueryParam('bad\nparam')).toBe('badparam');
    expect(sanitizeLightboxQueryParam('a'.repeat(201))).toBeUndefined();
  });

  it('resolves callout keys preferring stable id and falling back to 0-based index', () => {
    expect(resolveMediaCalloutKey(SAMPLE_CALLOUTS[0]!, 0)).toBe('sig-top');
    expect(resolveMediaCalloutKey(SAMPLE_CALLOUTS[1]!, 1)).toBe('1');
    expect(findMediaCalloutByKey(SAMPLE_CALLOUTS, 'sig-top')?.index).toBe(0);
    expect(findMediaCalloutByKey(SAMPLE_CALLOUTS, '1')?.callout.label).toBe('Postmark stamp');
    expect(findMediaCalloutByKey(SAMPLE_CALLOUTS, '0')?.callout.id).toBe('sig-top');
    expect(findMediaCalloutByKey(SAMPLE_CALLOUTS, '99')).toBeNull();
    expect(findMediaCalloutByKey(SAMPLE_CALLOUTS, 'missing')).toBeNull();
  });

  it('builds deep-link paths while preserving unrelated query parameters such as ?media=', () => {
    expect(
      buildLightboxDeepLinkPath('/evidence', '?tab=media&media=homestead', 'm-homestead-1', 'sig-top')
    ).toBe(
      `/evidence?tab=media&media=homestead&${LIGHTBOX_ITEM_QUERY_PARAM}=m-homestead-1&${LIGHTBOX_CALLOUT_QUERY_PARAM}=sig-top`
    );

    expect(
      buildLightboxDeepLinkPath('/evidence', '?tab=media&media=homestead&item=m-1&callout=0', null)
    ).toBe('/evidence?tab=media&media=homestead');

    expect(buildLightboxDeepLinkPath('/person/clara-alder', '', 'm-portrait-1')).toBe(
      '/person/clara-alder?item=m-portrait-1'
    );
  });
});

describe('resolveRouteOgMetadata for media items and callouts', () => {
  it('emits artifact-specific OG metadata and dynamic media OG image URL with callout', () => {
    const meta = resolveRouteOgMetadata({
      siteConfig: SITE_CONFIG,
      route: { kind: 'person', id: 'clara-alder', item: 'm-letter-1', callout: 'sig-top' },
      media: {
        id: 'm-letter-1',
        kind: 'document_scan',
        caption: 'Letter from Portland Harbor',
        dateEdtf: '1892',
        calloutKey: 'sig-top',
        calloutLabel: 'Signature in top margin',
      },
    });

    expect(meta.title).toContain('Letter from Portland Harbor');
    expect(meta.title).toContain('Signature in top margin');
    expect(meta.imagePath).toBe('/og/media/m-letter-1.png?callout=sig-top');
    expect(meta.redacted).toBe(false);
  });

  it('fails closed to generic site metadata when mediaRedacted is true', () => {
    const meta = resolveRouteOgMetadata({
      siteConfig: SITE_CONFIG,
      route: { kind: 'person', id: 'clara-alder', item: 'm-living-1', callout: '0' },
      mediaRedacted: true,
      media: {
        id: 'm-living-1',
        kind: 'portrait',
        caption: 'Should Never Appear',
        calloutKey: '0',
        calloutLabel: 'Secret Callout',
      },
    });

    expect(meta.title).toBe('Alder Family Archive');
    expect(meta.description).not.toContain('Should Never Appear');
    expect(meta.description).not.toContain('Secret Callout');
    expect(meta.imagePath).toBe('/og/site.png');
    expect(meta.redacted).toBe(true);
  });
});
