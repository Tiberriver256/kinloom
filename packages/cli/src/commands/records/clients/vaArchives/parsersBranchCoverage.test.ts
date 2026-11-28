import { describe, expect, it } from 'vitest';
import {
  mapPnxsRecord,
  parseCasePage,
  parseDunmoreDrawer,
  parseImagesPage,
  parseLocalitiesPage,
  parseRosettaDelivery,
  parseRosettaViewer,
  parseSearchPage,
} from './parsers.js';

describe('vaArchives parsers behavioral branch coverage', () => {
  it('parses Dunmore drawer pages including current page, labeled pages, and malformed URLs', () => {
    const html = `
      <h1>Dunmore's War - Page 12</h1>
      <a href="/Microfilm/12345.jpg">Current Image</a>
      <a href="/Microfilm/12346.jpg">Page 13</a>
      <a href="/Microfilm/bad\x00url">Invalid</a>
    `;
    const parsed = parseDunmoreDrawer(html);
    expect(parsed.current_page).toBe(12);
    expect(parsed.images.length).toBeGreaterThanOrEqual(2);
    expect(parsed.images[0]?.current).toBe(true);
    expect(parsed.images[0]?.page).toBe(12);
    expect(parsed.images[1]?.current).toBe(false);
    expect(parsed.images[1]?.page).toBe(13);

    const empty = parseDunmoreDrawer('<html>No drawer here</html>');
    expect(empty.current_page).toBeNull();
    expect(empty.images).toEqual([]);
  });

  it('parses Rosetta delivery and viewer pages including deduplicated items and malformed JSONObject', () => {
    const delivery = parseRosettaDelivery(
      `<iframe src="https://rosetta.example/ieViewer.do?dps_dvs=12345~67890&amp;foo=1"></iframe>`
    );
    expect(delivery.viewer_url).toContain('ieViewer.do');
    expect(delivery.dps_dvs).toBe('12345~67890');

    const emptyDelivery = parseRosettaDelivery('<html></html>');
    expect(emptyDelivery).toEqual({ viewer_url: null, dps_dvs: null });

    const viewer = parseRosettaViewer(`
      <item id='FL100' title='Page &amp; Cover' />
      <item id='FL100' title='Duplicate' />
      <script>
        var JSONObject = '{"a":"FL100","b":"FL200 FL300"}';
        var JSONObject = '{not-valid-json}';
        var JSONObject = '["array-not-record"]';
        var initialSelect = "FL200";
      </script>
    `);
    expect(viewer.files).toEqual([
      { fl: 'FL100', title: 'Page & Cover' },
      { fl: 'FL200', title: '' },
      { fl: 'FL300', title: '' },
    ]);
    expect(viewer.initial).toBe('FL200');

    const viewerFallback = parseRosettaViewer(`<item id='FL999' title='Only' />`);
    expect(viewerFallback.initial).toBe('FL999');

    const viewerEmpty = parseRosettaViewer('<html></html>');
    expect(viewerEmpty).toEqual({ files: [], initial: null });
  });

  it('parses Chancery search pages, case detail pages, images pages, and localities pages', () => {
    const searchHtml = `
      Your search returned 2 record(s). You are now viewing records 1 through 2
      <span><strong>Index Number:</strong> 1842-001</span>
      <a href="case_detail.asp?CFN=001-1842-001">View</a>
      <td><strong>Locality:</strong> Augusta County</td>
      <td valign="top">John Smith<br/>Mary Smith</td>
      <td valign="top">Jane Doe</td>
    `;
    const search = parseSearchPage(searchHtml);
    expect(search.total).toBe(2);
    expect(search.records).toHaveLength(1);
    expect(search.records[0]?.plaintiffs).toEqual(['John Smith', 'Mary Smith']);

    const emptySearch = parseSearchPage('No matches');
    expect(emptySearch).toEqual({ total: 0, first: 0, last: 0, records: [] });

    const caseHtml = `
      <table>
        <tr><td><strong>Locality</strong></td><td><strong>Index Number</strong></td><td><strong>Original Case Number</strong></td></tr>
        <tr><td>Augusta</td><td>1842-001</td><td>42</td></tr>
        <tr><td><strong>Plaintiff(s)</strong></td><td><strong>Defendant(s)</strong></td></tr>
        <tr><td>John Smith</td><td>Jane Doe</td></tr>
        <tr><td><strong>Surname(s)</strong></td></tr>
        <tr><td>Smith<br>Doe</td></tr>
        <tr><td><strong>Wills</strong></td><td><strong>Plat?</strong></td></tr>
        <tr><td>William Smith (1830)</td><td>Yes</td></tr>
        <tr><td><strong>Format</strong></td></tr>
        <tr><td>Microfilm Reel 12</td></tr>
      </table>
    `;
    const detail = parseCasePage(caseHtml);
    expect(detail.locality).toBe('Augusta');
    expect(detail.surnames).toEqual(['Smith', 'Doe']);
    expect(detail.wills).toBe('William Smith (1830)');
    expect(detail.plat).toBe('Yes');
    expect(detail.format).toBe('Microfilm Reel 12');

    const emptyCase = parseCasePage('<html></html>');
    expect(emptyCase.locality).toBe('');
    expect(emptyCase.plaintiffs).toEqual([]);

    const images = parseImagesPage(`
      myImages[0] = "/chancery/p1.pdf";
      myImages[1] = "https://cdn.example/p2.pdf";
      <div>Page 1 of 5 prev next</div>
      <a href="/chancery/download.php?cfn=001-1842-001">ZIP</a>
    `);
    expect(images.total_pages).toBe(5);
    expect(images.page_pdfs).toEqual([
      'https://old.lva.virginia.gov/chancery/p1.pdf',
      'https://cdn.example/p2.pdf',
    ]);
    expect(images.zip_url).toBe('https://old.lva.virginia.gov/chancery/download.php?cfn=001-1842-001');

    const emptyImages = parseImagesPage('<html></html>');
    expect(emptyImages.total_pages).toBe(0);
    expect(emptyImages.zip_url).toContain('cfn=');

    const localities = parseLocalitiesPage(
      `<TR><TD>Augusta&nbsp;County</td><TD>Valley</td><TD>1745-1912</td><TD>Digital</td><TD>Indexed &amp; scanned</td></TR>`
    );
    expect(localities).toHaveLength(1);
    expect(localities[0]?.locality).toBe('Augusta County');
    expect(localities[0]?.notes).toBe('Indexed & scanned');
  });

  it('maps Primo PNX records with complete and missing fields', () => {
    const mapped = mapPnxsRecord({
      pnx: {
        control: { recordid: ['LVA-123'] },
        display: {
          title: ['  Virginia Land Patents  '],
          creator: ['State Land Office'],
          creationdate: ['1785'],
          type: ['Manuscript'],
          source: ['LVA Catalog'],
        },
      },
    });
    expect(mapped.recordid).toBe('LVA-123');
    expect(mapped.title).toBe('Virginia Land Patents');
    expect(mapped.record_url).toContain('docid=LVA-123');

    const empty = mapPnxsRecord(null);
    expect(empty.recordid).toBe('');
    expect(empty.record_url).toBe('');
  });
});
