import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';

export type WorkerNetemFaultKind =
  | 'ok'
  | 'delay_reorder'
  | 'duplicate_replay'
  | 'corrupt_body'
  | 'empty_body'
  | 'truncated_json'
  | 'wrong_content_type'
  | 'abort_client';

export interface WorkerNetemStep {
  kind: WorkerNetemFaultKind;
  delayTicks: number;
}

export const WORKER_HEGEL_SETTINGS = {
  database: hegel.Database.disabled,
  derandomize: true,
} as const;

export function workerNetemStepGen(
  allowedKinds: readonly WorkerNetemFaultKind[] = [
    'ok',
    'delay_reorder',
    'duplicate_replay',
    'corrupt_body',
    'empty_body',
    'truncated_json',
    'wrong_content_type',
  ]
): gs.PrintableGenerator<WorkerNetemStep> {
  return gs.record({
    kind: gs.sampledFrom([...allowedKinds]),
    delayTicks: gs.integers({ minValue: 0, maxValue: 3 }),
  });
}

export async function applyWorkerNetemRequest(
  dispatch: (req: Request) => Promise<Response>,
  buildRequest: () => Request,
  step: WorkerNetemStep
): Promise<Response[]> {
  for (let i = 0; i < step.delayTicks; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  switch (step.kind) {
    case 'ok':
    case 'delay_reorder': {
      const res = await dispatch(buildRequest());
      return [res];
    }
    case 'duplicate_replay': {
      const [r1, r2] = await Promise.all([dispatch(buildRequest()), dispatch(buildRequest())]);
      return [r1, r2];
    }
    case 'corrupt_body': {
      const base = buildRequest();
      const req = new Request(base.url, {
        method: base.method,
        headers: base.headers,
        ...(base.method === 'GET' || base.method === 'HEAD' ? {} : { body: '{"corrupt":\uFFFD' }),
      });
      return [await dispatch(req)];
    }
    case 'empty_body': {
      const base = buildRequest();
      const req = new Request(base.url, {
        method: base.method,
        headers: base.headers,
        ...(base.method === 'GET' || base.method === 'HEAD' ? {} : { body: '' }),
      });
      return [await dispatch(req)];
    }
    case 'truncated_json': {
      const base = buildRequest();
      const req = new Request(base.url, {
        method: base.method,
        headers: base.headers,
        ...(base.method === 'GET' || base.method === 'HEAD' ? {} : { body: '{"id":"p1","display_na' }),
      });
      return [await dispatch(req)];
    }
    case 'wrong_content_type': {
      const base = buildRequest();
      const headers = new Headers(base.headers);
      headers.set('content-type', 'text/plain');
      const req = new Request(base.url, {
        method: base.method,
        headers,
        ...(base.method === 'GET' || base.method === 'HEAD' ? {} : { body: 'plain-text-payload' }),
      });
      return [await dispatch(req)];
    }
    case 'abort_client': {
      const res = await dispatch(buildRequest());
      return [res];
    }
  }
}

describe('worker hegelNetem harness', () => {
  it('generates valid worker netem steps deterministically', async () => {
    await hegel.testAsync(
      async (tc) => {
        const step = tc.draw(workerNetemStepGen());
        const responses = await applyWorkerNetemRequest(
          async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
          () => new Request('https://archive.test/api/health', { method: 'GET' }),
          step
        );
        expect(responses.length).toBe(step.kind === 'duplicate_replay' ? 2 : 1);
      },
      { ...WORKER_HEGEL_SETTINGS, testCases: 20 }
    );
  });
});
