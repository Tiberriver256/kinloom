import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../../runtime/types.js';
import type { BrowserSessionRunner } from './browserSession.js';
import { attachPersonRedirectMetadata, createBrowserTreeHandlers } from './browserTreeHandlers.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  type FsPersonResult,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
} from './types.js';

function makeJsonResponse(
  body: unknown,
  url: string,
  options: {
    readonly status?: number;
    readonly location?: string | null;
    readonly xEntityForwardedId?: string | null;
  } = {}
): HeadedBrowserFetchResponse {
  return {
    status: options.status ?? 200,
    url,
    contentType: 'application/json',
    bodyBase64: Buffer.from(JSON.stringify(body), 'utf8').toString('base64'),
    location: options.location,
    xEntityForwardedId: options.xEntityForwardedId,
  };
}

function makeSession(fetchImpl: HeadedBrowserHandle['fetchInContext']): BrowserSessionRunner {
  const ctx = createRecordContext({
    io: { stdout: () => undefined, stderr: () => undefined },
    env: {},
    cwd: process.cwd(),
    sleepFn: async () => undefined,
    nowMs: () => 1_750_000_000_000,
  });
  const handle: HeadedBrowserHandle = {
    kind: 'persistent',
    goto: async (url) => ({ url, html: '<html><body>Tree</body></html>' }),
    currentState: async () => ({
      url: 'https://www.familysearch.org/tree/overview',
      html: '<html><body>Tree</body></html>',
    }),
    fetchInContext: fetchImpl,
    close: async () => undefined,
  };
  return {
    env: 'production',
    endpoints: FAMILYSEARCH_ENDPOINTS.production,
    timeoutMs: 5_000,
    retryOpts: { sleepFn: ctx.sleepFn, nowMs: ctx.nowMs },
    ctx,
    overrides: undefined,
    withSession: async (fn) => fn(),
    withAuthenticatedPage: async (fn) => fn(handle),
    fetchJsonViaBrowser: async () => ({}),
  };
}

describe('browserTreeHandlers', () => {
  it('attachPersonRedirectMetadata returns original person when PID matches and adds redirect fields when merged', () => {
    const basePerson: FsPersonResult = {
      ok: true,
      id: 'KWQS-BBQ',
      pid: 'KWQS-BBQ',
      name: 'Sidney Jones',
      gender: 'Unknown',
      living: false,
      living_warning: null,
      lifespan: null,
      birth: { date: null, place: null },
      death: { date: null, place: null },
      facts: [],
      parents: [],
      spouses: [],
      children: [],
      url: 'https://www.familysearch.org/tree/person/details/KWQS-BBQ',
      transport: 'browser',
    };

    expect(attachPersonRedirectMetadata(basePerson, 'KWQS-BBQ')).toBe(basePerson);
    expect(attachPersonRedirectMetadata(basePerson, 'L111-222')).toMatchObject({
      pid: 'KWQS-BBQ',
      requested_pid: 'L111-222',
      redirected_from: 'L111-222',
    });
  });

  it('verifyStatus returns verified user and throws SESSION_EXPIRED on signed-out payload', async () => {
    const authedHandlers = createBrowserTreeHandlers(
      makeSession(async (url) => makeJsonResponse({ users: [{ id: 'U1', contactName: 'Alex Garcia' }] }, url))
    );
    const status = await authedHandlers.verifyStatus();
    expect(status.verified).toBe(true);
    expect(status.user?.contact_name).toBe('Alex Garcia');

    const signedOutHandlers = createBrowserTreeHandlers(
      makeSession(async (url) => makeJsonResponse({ loggedIn: false }, url))
    );
    await expect(signedOutHandlers.verifyStatus()).rejects.toMatchObject({
      errorCode: 'SESSION_EXPIRED',
    });
  });

  it('getPerson follows merged-PID redirect header and attaches redirect metadata', async () => {
    const seenUrls: string[] = [];
    const handlers = createBrowserTreeHandlers(
      makeSession(async (url) => {
        seenUrls.push(url);
        if (url.includes('/platform/tree/persons/L111-222?relatives=true')) {
          return makeJsonResponse({}, url, {
            status: 301,
            xEntityForwardedId: 'KWQS-BBQ',
          });
        }
        return makeJsonResponse(
          {
            persons: [
              {
                id: 'KWQS-BBQ',
                living: false,
                display: { name: 'Sidney Jones', gender: 'Female' },
              },
            ],
          },
          url
        );
      })
    );

    const person = await handlers.getPerson('L111-222');
    expect(person.pid).toBe('KWQS-BBQ');
    expect(person.requested_pid).toBe('L111-222');
    expect(person.redirected_from).toBe('L111-222');
    expect(seenUrls).toHaveLength(2);
  });

  it('getSources, getAncestry, and getMemories normalize platform responses', async () => {
    const handlers = createBrowserTreeHandlers(
      makeSession(async (url) => {
        if (url.includes('/sources')) {
          return makeJsonResponse(
            {
              sourceDescriptions: [
                {
                  id: 'SD-1',
                  titles: [{ value: '1900 Census Record' }],
                  about: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-123',
                },
              ],
            },
            url
          );
        }
        if (url.includes('/ancestry')) {
          return makeJsonResponse(
            {
              persons: [
                {
                  id: 'KWQS-BBQ',
                  display: { ascendancyNumber: '1', name: 'Sidney Jones' },
                },
              ],
            },
            url
          );
        }
        return makeJsonResponse(
          {
            sourceDescriptions: [
              {
                id: 'M-1',
                mediaType: 'image/jpeg',
                titles: [{ value: 'Portrait' }],
                about: 'https://www.familysearch.org/memories/memory/12345',
              },
            ],
          },
          url
        );
      })
    );

    const sources = await handlers.getSources('KWQS-BBQ', 10);
    expect(sources.sources).toHaveLength(1);
    expect(sources.sources[0]?.title).toBe('1900 Census Record');

    const ancestry = await handlers.getAncestry('KWQS-BBQ', 2);
    expect(ancestry.ancestors).toHaveLength(1);
    expect(ancestry.ancestors[0]?.pid).toBe('KWQS-BBQ');

    const memories = await handlers.getMemories('KWQS-BBQ', 'all', 10);
    expect(memories.memories).toHaveLength(1);
    expect(memories.memories[0]?.title).toBe('Portrait');
  });
});
