/** @vitest-environment jsdom */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { test, vi } from 'vitest';
import { installGlobalErrorHandlers } from '../browser/clientTelemetry.js';
import { AppErrorBoundary } from './AppErrorBoundary.js';
import { BlankScreenWatchdog } from './BlankScreenWatchdog.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function BrokenChild(): React.ReactElement {
  throw new Error('render exploded');
}

const HealthyChild = (): React.ReactElement => <div data-testid="healthy">Recovered view</div>;

test('AppErrorBoundary shows site-branded recovery card with translate=no tech stack and resets when key changes', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  const origError = console.error;
  console.error = (): void => {};
  try {
    act(() => {
      root.render(
        <AppErrorBoundary key="/broken" siteTitle="Barton Historical Archive">
          <BrokenChild />
        </AppErrorBoundary>
      );
    });
  } finally {
    console.error = origError;
  }

  const alert = container.querySelector('[role="alert"]');
  assert.ok(alert);
  assert.match(alert?.textContent ?? '', /BARTON HISTORICAL ARCHIVE/);
  assert.match(alert?.textContent ?? '', /This page could not be displayed/);
  assert.ok(container.querySelector('.archive-recovery-btn.primary'));
  assert.equal(container.querySelector('pre')?.getAttribute('translate'), 'no');

  const cssPath = resolve(dirname(fileURLToPath(import.meta.url)), './ArchiveStatusShell.module.css');
  const css = readFileSync(cssPath, 'utf8');
  assert.match(css, /\.archive-recovery-btn\s*\{[^}]*font-family:\s*var\(--font-ui\);/);
  assert.match(css, /\.archive-recovery-btn\s*\{[^}]*min-height:\s*var\(--control-height-touch\);/);
  assert.match(css, /\.archive-recovery-btn:focus-visible[^{]*\{[^}]*var\(--action-focus\)/);

  act(() => {
    root.render(
      <AppErrorBoundary key="/recovered" siteTitle="Barton Historical Archive">
        <HealthyChild />
      </AppErrorBoundary>
    );
  });
  assert.equal(container.querySelector('[role="alert"]'), null);
  assert.equal(container.querySelector('[data-testid="healthy"]')?.textContent, 'Recovered view');

  act(() => {
    root.unmount();
  });
  container.remove();
});

test('BlankScreenWatchdog recognizes CSS-module hashed loading shells without false-positive blank_screen reports', () => {
  vi.useFakeTimers();
  const payloads: string[] = [];
  const uninstall = installGlobalErrorHandlers({
    transport: (body) => {
      payloads.push(body);
    },
  });

  document.body.innerHTML = '';
  const appRoot = document.createElement('div');
  appRoot.id = 'root';
  Object.defineProperty(appRoot, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ height: 240, width: 390, top: 0, left: 0, right: 390, bottom: 240 }),
  });
  document.body.append(appRoot);

  const reactRoot = createRoot(appRoot);
  try {
    act(() => {
      reactRoot.render(
        <MemoryRouter initialEntries={['/loading-shell']}>
          <div className="_archive-loading-shell_abc123" />
          <BlankScreenWatchdog />
        </MemoryRouter>
      );
    });

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    assert.equal(payloads.length, 0);

    act(() => {
      reactRoot.render(
        <MemoryRouter key="blank" initialEntries={['/truly-blank-watchdog-check']}>
          <BlankScreenWatchdog />
        </MemoryRouter>
      );
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    assert.equal(payloads.length, 1);
    assert.match(payloads[0] ?? '', /blank_screen/);
  } finally {
    act(() => {
      reactRoot.unmount();
    });
    appRoot.remove();
    uninstall();
    vi.useRealTimers();
  }
});
