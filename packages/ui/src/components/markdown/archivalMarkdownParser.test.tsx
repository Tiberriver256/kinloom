// @vitest-environment jsdom
import type { Person, Place } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ArchivalMarkdown } from '../ArchivalMarkdown.js';
import {
  buildEntityRenderContext,
  createInlineMarkdownTokenRegex,
  extractArchivalMarkdownPlainText,
} from './archivalMarkdownParser.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderMarkdown(node: React.ReactElement): { container: HTMLElement; unmount: () => void } {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(<MemoryRouter>{node}</MemoryRouter>);
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('archivalMarkdownParser lookbehind-free Safari compatibility', () => {
  it('parses underscore italics and ignores word-internal underscores identically without regex lookbehind', () => {
    expect(createInlineMarkdownTokenRegex().source).not.toMatch(/\(\?<[=!]/);

    expect(extractArchivalMarkdownPlainText('_lead_ and (_paren_) and _tail_')).toBe(
      'lead and (paren) and tail'
    );
    expect(extractArchivalMarkdownPlainText('foo_bar_baz and foo_bar_ baz')).toBe(
      'foo_bar_baz and foo_bar_ baz'
    );
    expect(extractArchivalMarkdownPlainText('foo_bar_ _italic_ and **bold**_emph_')).toBe(
      'foo_bar_ italic and boldemph'
    );
    expect(extractArchivalMarkdownPlainText('foo_bar**bold** _baz_ and a_b *star* d_')).toBe(
      'foo_barbold baz and a_b star d_'
    );

    const { container, unmount } = renderMarkdown(
      <ArchivalMarkdown markdown="_lead_ foo_bar_baz foo_bar_ _baz_ **bold**_emph_ (_paren_) _a_ _b_" />
    );
    try {
      const emTexts = [...container.querySelectorAll('em')].map((el) => el.textContent);
      expect(emTexts).toEqual(['lead', 'baz', 'emph', 'paren', 'a', 'b']);
      expect(container.textContent).toBe('lead foo_bar_baz foo_bar_ baz boldemph (paren) a b');
    } finally {
      unmount();
    }
  });

  it('auto-links entities at boundaries, adjacent punctuation, consecutive mentions, and Unicode words without lookbehind', () => {
    const person: Person = {
      id: 'p_jan',
      slug: 'jan',
      full_name: 'Jan',
      given_name: 'Jan',
      surname: '',
      alt_names: [],
      sex: 'M',
      lineage_group: 'paternal',
      birth_edtf: '1850',
      death_edtf: '1920',
      birth_year: 1850,
      death_year: 1920,
      is_living: false,
      portrait_url: null,
      thumb_url: null,
      media_count: 0,
      event_count: 0,
      primary_place_id: null,
    };
    const place: Place = {
      id: 'pl_goettingen',
      slug: 'goettingen',
      name: 'Göttingen',
      full_name: 'Göttingen, Hanover',
      place_type: 'town',
      parent_id: null,
      lat: 51.53,
      lng: 9.93,
      summary: '',
    };
    const peopleById = new Map<string, Person>([[person.id, person]]);
    const placesById = new Map<string, Place>([[place.id, place]]);

    const ctx = buildEntityRenderContext({
      peopleById,
      placesById,
      linkedPersonIds: ['p_jan'],
      linkedPlaceIds: ['pl_goettingen'],
      hasPronunciation: () => false,
    });
    expect(ctx?.autoRegex).not.toBeNull();
    expect(ctx?.autoRegex?.source).not.toMatch(/\(\?<[=!]/);

    const md = 'Trojan foo_Jan ÉJan Göttingeners. Jan Jan visited (Göttingen) and Göttingen.';
    const { container, unmount } = renderMarkdown(
      <ArchivalMarkdown
        markdown={md}
        peopleById={peopleById}
        placesById={placesById}
        linkedPersonIds={['p_jan']}
        linkedPlaceIds={['pl_goettingen']}
      />
    );
    try {
      expect(container.textContent).toBe(md);
      const links = [...container.querySelectorAll('a')].map((el) => el.textContent);
      expect(links).toEqual(['Jan', 'Göttingen']);
    } finally {
      unmount();
    }

    const nestedMd = '**Jan** visited *Göttingen* and **bold _italic_ Jan** in Göttingen.';
    const first = renderMarkdown(
      <ArchivalMarkdown
        markdown={nestedMd}
        peopleById={peopleById}
        placesById={placesById}
        linkedPersonIds={['p_jan']}
        linkedPlaceIds={['pl_goettingen']}
      />
    );
    const second = renderMarkdown(
      <ArchivalMarkdown
        markdown={nestedMd}
        peopleById={peopleById}
        placesById={placesById}
        linkedPersonIds={['p_jan']}
        linkedPlaceIds={['pl_goettingen']}
      />
    );
    try {
      expect(first.container.innerHTML).toBe(second.container.innerHTML);
      expect([...first.container.querySelectorAll('a')].map((el) => el.textContent)).toEqual([
        'Jan',
        'Göttingen',
      ]);
      expect(ctx?.autoRegex?.lastIndex).toBe(0);
    } finally {
      first.unmount();
      second.unmount();
    }
  });
});
