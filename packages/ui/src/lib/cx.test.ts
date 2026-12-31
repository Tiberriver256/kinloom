import { describe, expect, it } from 'vitest';
import { cx, joinClasses } from './cx.js';

describe('cx and joinClasses', () => {
  it('composes single, multi-token, and variadic CSS Module classes while skipping falsy inputs', () => {
    const styles = {
      card: '_card_abc',
      active: '_active_def',
      unchanged: 'unchanged',
    };

    expect(cx(styles, 'card')).toBe('_card_abc card');
    expect(cx(styles, 'card active missing')).toBe('_card_abc card _active_def active missing');
    expect(cx(styles, 'unchanged')).toBe('unchanged');
    expect(cx(styles, false)).toBe('');
    expect(cx(styles, 'card', null, undefined, false, 'active')).toBe('_card_abc card _active_def active');
    expect(cx(styles, '  card   active  ')).toBe('_card_abc card _active_def active');
    expect(joinClasses('a', false, null, undefined, 'b')).toBe('a b');
  });

  it('evicts the oldest cache entry instead of freezing past 256 unique inputs', () => {
    const styles: Record<string, string> = {};
    for (let i = 0; i < 300; i += 1) {
      styles[`k${i}`] = `_k${i}_hash`;
    }

    for (let i = 0; i < 300; i += 1) {
      expect(cx(styles, `k${i}`)).toBe(`_k${i}_hash k${i}`);
    }

    // Mutate styles for evicted oldest key k0 vs retained newest key k299 to observe FIFO eviction
    styles['k0'] = '_k0_mutated';
    styles['k299'] = '_k299_mutated';

    // k0 was evicted when size exceeded 256, so it recomputes against updated styles
    expect(cx(styles, 'k0')).toBe('_k0_mutated k0');
    // k299 remains cached in the active window
    expect(cx(styles, 'k299')).toBe('_k299_hash k299');
  });
});
