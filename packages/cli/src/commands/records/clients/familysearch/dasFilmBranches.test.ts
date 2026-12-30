import { describe, expect, it } from 'vitest';
import {
  assertDasFilmFramesAvailable,
  assertDasFilmNodeAccessible,
  buildDasApidUnresolvableError,
  buildDasFilmErrorHint,
  classifyDasApidNode,
  classifyDasErrorPayload,
  extractDgsNumberFromDasChildren,
  parseDownloadImageSpec,
  parseFilmTarget,
  parseMemoryDownloadTarget,
  resolveRecordImageDownload,
} from './dasFilm.js';
import { FamilySearchError } from './types.js';

describe('dasFilm branch coverage', () => {
  it('classifies DAS APID nodes, extracts DGS from children, and builds tailored error hints', () => {
    expect(classifyDasApidNode(null, 'TH-1-2-3')).toEqual({
      kind: 'needs_parent_lookup',
      currentImageArk: null,
    });
    expect(classifyDasApidNode({}, 'TH-1-2-3')).toEqual({
      kind: 'needs_parent_lookup',
      currentImageArk: null,
    });

    const filmContainer = classifyDasApidNode(
      { name: '7621645', apid: 'TH-1-2-3', childCount: 120 },
      'TH-1-2-3'
    );
    expect(filmContainer.kind).toBe('film_container');

    const apidContainer = classifyDasApidNode(
      {
        name: 'NonNumericContainer',
        apid: 'TH-9-8-7',
        childCount: 45,
        accessControl: { permission: 'ThemisPrmAffiliate' },
      },
      'TH-9-8-7'
    );
    expect(apidContainer.kind).toBe('apid_container');

    const frameWithDgs = classifyDasApidNode(
      { name: '007621645_00012', apid: 'TH-1-2-3', ark: 'ark:/61903/3:1:3QSQ-G9' },
      'TH-1-2-3'
    );
    expect(frameWithDgs.kind).toBe('frame_with_dgs');

    const needsParent = classifyDasApidNode({ name: 'plain_frame.jpg' }, 'TH-1-2-3');
    expect(needsParent.kind).toBe('needs_parent_lookup');

    expect(extractDgsNumberFromDasChildren(null)).toBeNull();
    expect(
      extractDgsNumberFromDasChildren({
        children: [{ name: '007621645_00001' }],
      })
    ).toBe('007621645');
    expect(
      extractDgsNumberFromDasChildren({
        children: [{ name: 'frame1', locator: 'dgs:005123456:1' }],
      })
    ).toBe('005123456');

    expect(buildDasApidUnresolvableError('TH-1-2-3-4').errorCode).toBe('IMAGE_UNAVAILABLE');
    expect(buildDasFilmErrorHint('IMAGE_RESTRICTED', 'DGS 007621645', 'ThemisPrmAffiliate')).toContain(
      'affiliate library'
    );
    expect(buildDasFilmErrorHint('IMAGE_RESTRICTED', 'unknown label')).toContain('Open the viewer URL');
    expect(buildDasFilmErrorHint('NOT_FOUND', '007621645', 'exceeds total images')).toContain('--start');
    expect(buildDasFilmErrorHint('NOT_FOUND', 'TH-1-2-3-4')).toContain('download TH-1-2-3-4');
    expect(buildDasFilmErrorHint('NOT_FOUND', '007621645')).toContain('catalog --id');
    expect(buildDasFilmErrorHint('IMAGE_UNAVAILABLE', '007621645')).toContain('--dgs 007621645');
    expect(buildDasFilmErrorHint('IMAGE_UNAVAILABLE', 'other')).toContain("for 'other'");
  });

  it('classifies DAS error payloads and enforces film node and frame accessibility assertions', () => {
    expect(classifyDasErrorPayload('ThemisPrmAnyone', 'DGS 007621645')).toBeNull();
    expect(classifyDasErrorPayload('   ', 'DGS 007621645')).toBeNull();
    expect(classifyDasErrorPayload('ThemisPrmAffiliate:ThemisPrmFhlc', 'DGS 007621645')?.errorCode).toBe(
      'IMAGE_RESTRICTED'
    );
    expect(classifyDasErrorPayload('ThemisPrmAffiliate', 'DGS 007621645')?.message).toContain(
      'affiliate library'
    );
    expect(classifyDasErrorPayload('ThemisPrmFhlc', 'DGS 007621645')?.message).toContain(
      'FamilySearch Center'
    );
    expect(classifyDasErrorPayload('ThemisPrmNoAccess', 'DGS 007621645')?.message).toContain(
      'partner access'
    );
    expect(classifyDasErrorPayload({ permissions: ['CdsPrmNoAccess'] }, 'DGS 007621645')?.errorCode).toBe(
      'IMAGE_RESTRICTED'
    );
    expect(classifyDasErrorPayload({ status: 403, error: 'Forbidden' }, 'DGS 007621645')?.errorCode).toBe(
      'IMAGE_RESTRICTED'
    );
    expect(classifyDasErrorPayload({ statusCode: 410, message: 'Gone' }, 'DGS 007621645')?.errorCode).toBe(
      'NOT_FOUND'
    );
    expect(classifyDasErrorPayload({ status: 500, errorCode: 'INTERNAL' }, 'DGS 007621645')?.errorCode).toBe(
      'IMAGE_UNAVAILABLE'
    );
    expect(classifyDasErrorPayload({ ok: true }, 'DGS 007621645')).toBeNull();

    expect(() => assertDasFilmNodeAccessible({}, '007621645')).toThrow(FamilySearchError);
    expect(() => assertDasFilmNodeAccessible({ status: 403 }, '007621645')).toThrow(FamilySearchError);
    expect(() => assertDasFilmNodeAccessible({ childCount: 10 }, '007621645')).not.toThrow();

    expect(() =>
      assertDasFilmFramesAvailable({
        dgsNumber: '007621645',
        totalImages: 10,
        start: 1,
        fetchedFrames: [
          {
            image_number: 1,
            name: 'frame-1',
            ark: 'ark:/61903/3:1:3QSQ-G9',
            apid: 'TH-1-2-3-4',
            locator: 'https://www.familysearch.org/ark:/61903/3:1:3QSQ-G9',
            viewer_url: 'https://www.familysearch.org/',
            restricted: false,
          },
        ],
        childrenData: {},
      })
    ).not.toThrow();
    expect(() =>
      assertDasFilmFramesAvailable({
        dgsNumber: '007621645',
        totalImages: 10,
        start: 20,
        fetchedFrames: [],
        childrenData: {},
      })
    ).toThrow(FamilySearchError);
    expect(() =>
      assertDasFilmFramesAvailable({
        dgsNumber: '007621645',
        totalImages: 10,
        start: 1,
        fetchedFrames: [],
        childrenData: {},
      })
    ).toThrow(FamilySearchError);
    expect(() =>
      assertDasFilmFramesAvailable({
        dgsNumber: null,
        filmApid: 'TH-1-2-3',
        totalImages: 0,
        start: 1,
        fetchedFrames: [],
        childrenData: {},
      })
    ).toThrow(FamilySearchError);
    expect(() =>
      assertDasFilmFramesAvailable({
        dgsNumber: '007621645',
        totalImages: 0,
        start: 1,
        fetchedFrames: [],
        childrenData: { status: 404 },
      })
    ).toThrow(FamilySearchError);

    expect(resolveRecordImageDownload(null, 'ark:/61903/3:1:3QSQ-G9').status).toBe('unavailable');
    expect(parseDownloadImageSpec('1,3-5,7..8')).toEqual([1, 3, 4, 5, 7, 8]);
    expect(parseMemoryDownloadTarget('dgs:007621645:5').kind).toBe('das_frame_locator');
    expect(parseFilmTarget('007621645').kind).toBe('dgs');
    expect(parseFilmTarget('TH-1-2-3-4').kind).toBe('das_apid');
  });
});
