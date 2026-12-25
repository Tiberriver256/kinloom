import { describe, expect, it } from 'vitest';
import { runLiveRegionsAudit, scanSourceForLiveRegionViolations } from './check-live-regions.mjs';

describe('check-live-regions WCAG 2.2 SC 4.1.3 static guard', () => {
  it('flags conditionally mounted live regions rendered via logical-and', () => {
    const violations = scanSourceForLiveRegionViolations(
      `
      export function Example({ error }: { error: string | null }) {
        return (
          <div>
            {error && <p role="alert">{error}</p>}
          </div>
        );
      }
      `,
      'packages/ui/src/Example.tsx'
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]?.kind).toBe('conditional-live-region');
    expect(violations[0]?.tag).toBe('p');
  });

  it('flags conditionally mounted live regions rendered via ternary and if-return', () => {
    const violations = scanSourceForLiveRegionViolations(
      `
      export function TernaryExample({ loading }: { loading: boolean }) {
        if (loading) {
          return <div role="status">Loading…</div>;
        }
        return (
          <section>
            {loading ? <span aria-live="polite">Busy</span> : null}
          </section>
        );
      }
      `,
      'packages/ui/src/TernaryExample.tsx'
    );

    expect(violations.filter((v) => v.kind === 'conditional-live-region')).toHaveLength(2);
  });

  it('flags mismatched role="alert" paired with aria-live="polite"', () => {
    const violations = scanSourceForLiveRegionViolations(
      `
      export function Mismatch({ kind, msg }: { kind: 'ok' | 'error'; msg: string }) {
        return (
          <div role={kind === 'error' ? 'alert' : 'status'} aria-live="polite">
            {msg}
          </div>
        );
      }
      `,
      'packages/ui/src/Mismatch.tsx'
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]?.kind).toBe('mismatched-alert-politeness');
  });

  it('allows persistently mounted live regions and StatusAnnouncer', () => {
    const violations = scanSourceForLiveRegionViolations(
      `
      export function Persistent({ message }: { message: string }) {
        return (
          <div>
            <div role="status" aria-live="polite">{message}</div>
            <StatusAnnouncer politeness="assertive" message={message} />
          </div>
        );
      }
      `,
      'packages/ui/src/Persistent.tsx'
    );

    expect(violations).toHaveLength(0);
  });

  it('respects inline live-region-allow comments for conditional regions but not mismatched alert/polite', () => {
    const violations = scanSourceForLiveRegionViolations(
      `
      export function Allowlisted({ error }: { error: string | null }) {
        return (
          <div>
            {/* live-region-allow: verified static wrapper */}
            {error && <p role="status">{error}</p>}
            {/* live-region-allow: cannot suppress mismatched alert/polite */}
            <p role="alert" aria-live="polite">{error}</p>
          </div>
        );
      }
      `,
      'packages/ui/src/Allowlisted.tsx'
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]?.kind).toBe('mismatched-alert-politeness');
  });

  it('passes cleanly across the Kinloom UI codebase', () => {
    const audit = runLiveRegionsAudit();
    expect(audit.filesScanned).toBeGreaterThan(0);
    expect(audit.violations).toEqual([]);
    expect(audit.ok).toBe(true);
  });
});
