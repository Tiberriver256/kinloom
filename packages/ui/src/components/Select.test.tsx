/** @vitest-environment jsdom */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Select } from './Select.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const UI_SRC_DIR = resolve(THIS_DIR, '..');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function collectTsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsxFiles(fullPath, out);
    } else if (entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx')) {
      out.push(fullPath);
    }
  }
  return out.sort();
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(node: React.ReactElement): HTMLSelectElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(node);
  });
  const select = container.querySelector('select');
  if (!select) {
    throw new Error('Expected <select> element to mount');
  }
  return select;
}

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
});

describe('Select primitive', () => {
  it('renders default field variant, merges custom className, and forwards ref', () => {
    const ref = createRef<HTMLSelectElement>();
    const select = mount(
      <Select ref={ref} aria-label="Role" className="custom-layout" defaultValue="editor">
        <option value="viewer">Viewer</option>
        <option value="editor">Editor</option>
      </Select>
    );

    expect(ref.current).toBe(select);
    expect(select.dataset['variant']).toBe('field');
    expect(select.className).toContain('kl-select');
    expect(select.className).toContain('custom-layout');
    expect(select.getAttribute('aria-label')).toBe('Role');
    expect(select.value).toBe('editor');
  });

  it('renders compact variant with disabled, aria-invalid, and onChange behavior', () => {
    const onChange = vi.fn();
    const select = mount(
      <Select
        variant="compact"
        aria-label="Branch"
        aria-invalid="true"
        disabled
        value="all"
        onChange={onChange}
      >
        <option value="all">All Branches</option>
        <option value="north">North Branch</option>
      </Select>
    );

    expect(select.dataset['variant']).toBe('compact');
    expect(select.disabled).toBe(true);
    expect(select.getAttribute('aria-invalid')).toBe('true');

    select.disabled = false;
    act(() => {
      select.value = 'north';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('enforces zero raw <select> JSX elements outside Select.tsx across packages/ui/src', () => {
    const files = collectTsxFiles(UI_SRC_DIR);
    expect(files.length).toBeGreaterThan(0);

    const allowedPath = resolve(UI_SRC_DIR, 'components/Select.tsx');
    const violations: string[] = [];

    for (const file of files) {
      if (file === allowedPath) {
        continue;
      }
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (/<select(?:\s|>|\/|$)/.test(line)) {
          violations.push(`${relative(UI_SRC_DIR, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    expect(violations, 'Raw <select> JSX elements found outside Select.tsx').toEqual([]);
  });
});
