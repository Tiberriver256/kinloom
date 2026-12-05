/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserWebMcpAdapter, type WebMcpRegisteredToolDefinition } from './webMcpAdapter.js';

const originalIsSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
const originalDocModelContext = Object.getOwnPropertyDescriptor(document, 'modelContext');
const originalNavModelContext = Object.getOwnPropertyDescriptor(navigator, 'modelContext');

function restoreDescriptor(target: object, key: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor);
  } else {
    Reflect.deleteProperty(target, key);
  }
}

function setSecureContext(secure: boolean): void {
  Object.defineProperty(window, 'isSecureContext', {
    configurable: true,
    value: secure,
  });
}

function makeTool(name = 'kinloom_test_tool'): WebMcpRegisteredToolDefinition {
  return {
    name,
    description: 'Test tool',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => ({ ok: true }),
  };
}

afterEach(() => {
  restoreDescriptor(window, 'isSecureContext', originalIsSecureContext);
  restoreDescriptor(document, 'modelContext', originalDocModelContext);
  restoreDescriptor(navigator, 'modelContext', originalNavModelContext);
  vi.restoreAllMocks();
});

describe('createBrowserWebMcpAdapter', () => {
  it('reports unsupported and refuses registration in an insecure context even when modelContext exists', () => {
    setSecureContext(false);
    const registerTool = vi.fn();
    Object.defineProperty(document, 'modelContext', {
      configurable: true,
      value: { registerTool },
    });

    const adapter = createBrowserWebMcpAdapter();
    const controller = new AbortController();

    expect(adapter.isSecureContext()).toBe(false);
    expect(adapter.isSupported()).toBe(false);
    expect(adapter.registerTool(makeTool(), controller.signal)).toBe(false);
    expect(registerTool).not.toHaveBeenCalled();
  });

  it('reports unsupported in a secure context when neither document nor navigator exposes modelContext', () => {
    setSecureContext(true);
    Reflect.deleteProperty(document, 'modelContext');
    Reflect.deleteProperty(navigator, 'modelContext');

    const adapter = createBrowserWebMcpAdapter();
    const controller = new AbortController();

    expect(adapter.isSecureContext()).toBe(true);
    expect(adapter.isSupported()).toBe(false);
    expect(adapter.registerTool(makeTool(), controller.signal)).toBe(false);
  });

  it('registers tools and forwards waitForToolsUntil on document.modelContext in a secure context', () => {
    setSecureContext(true);
    const registerTool = vi.fn();
    const waitForToolsUntil = vi.fn();
    Object.defineProperty(document, 'modelContext', {
      configurable: true,
      value: { registerTool, waitForToolsUntil },
    });
    Reflect.deleteProperty(navigator, 'modelContext');

    const adapter = createBrowserWebMcpAdapter();
    const controller = new AbortController();
    const tool = makeTool('kinloom_doc_tool');
    const readyPromise = Promise.resolve();

    expect(adapter.isSecureContext()).toBe(true);
    expect(adapter.isSupported()).toBe(true);
    expect(adapter.registerTool(tool, controller.signal)).toBe(true);
    expect(registerTool).toHaveBeenCalledWith(tool, { signal: controller.signal });

    adapter.waitForToolsUntil(readyPromise);
    expect(waitForToolsUntil).toHaveBeenCalledWith(readyPromise);
  });

  it('falls back to navigator.modelContext when document.modelContext is absent', () => {
    setSecureContext(true);
    Reflect.deleteProperty(document, 'modelContext');
    const registerTool = vi.fn();
    const waitForToolsUntil = vi.fn();
    Object.defineProperty(navigator, 'modelContext', {
      configurable: true,
      value: { registerTool, waitForToolsUntil },
    });

    const adapter = createBrowserWebMcpAdapter();
    const controller = new AbortController();
    const tool = makeTool('kinloom_nav_tool');
    const readyPromise = Promise.resolve();

    expect(adapter.isSupported()).toBe(true);
    expect(adapter.registerTool(tool, controller.signal)).toBe(true);
    expect(registerTool).toHaveBeenCalledWith(tool, { signal: controller.signal });

    adapter.waitForToolsUntil(readyPromise);
    expect(waitForToolsUntil).toHaveBeenCalledWith(readyPromise);
  });

  it('prefers document.modelContext over navigator.modelContext when both exist', () => {
    setSecureContext(true);
    const docRegisterTool = vi.fn();
    const navRegisterTool = vi.fn();
    Object.defineProperty(document, 'modelContext', {
      configurable: true,
      value: { registerTool: docRegisterTool },
    });
    Object.defineProperty(navigator, 'modelContext', {
      configurable: true,
      value: { registerTool: navRegisterTool },
    });

    const adapter = createBrowserWebMcpAdapter();
    const controller = new AbortController();
    const tool = makeTool('kinloom_pref_tool');

    expect(adapter.registerTool(tool, controller.signal)).toBe(true);
    expect(docRegisterTool).toHaveBeenCalledTimes(1);
    expect(navRegisterTool).not.toHaveBeenCalled();
  });

  it('ignores malformed modelContext objects that do not expose a registerTool function', () => {
    setSecureContext(true);
    Object.defineProperty(document, 'modelContext', {
      configurable: true,
      value: { registerTool: 'not-a-function' },
    });
    Reflect.deleteProperty(navigator, 'modelContext');

    const adapter = createBrowserWebMcpAdapter();
    expect(adapter.isSupported()).toBe(false);
  });
});
