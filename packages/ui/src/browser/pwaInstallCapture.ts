export interface CapturedBeforeInstallPromptEvent extends Event {
  readonly platforms?: readonly string[];
  readonly userChoice: Promise<{
    readonly outcome: 'accepted' | 'dismissed';
    readonly platform: string;
  }>;
  prompt(): Promise<void>;
}

let capturedPrompt: CapturedBeforeInstallPromptEvent | null = null;
let capturedInstalled = false;
let captureInstalled = false;

export function ensurePwaInstallCapture(): void {
  if (captureInstalled || typeof window === 'undefined') {
    return;
  }
  captureInstalled = true;
  window.addEventListener('beforeinstallprompt', (event) => {
    const promptEvent = event as CapturedBeforeInstallPromptEvent;
    if (typeof promptEvent.prompt === 'function') {
      promptEvent.preventDefault();
      capturedPrompt = promptEvent;
    }
  });
  window.addEventListener('appinstalled', () => {
    capturedPrompt = null;
    capturedInstalled = true;
  });
}

export function getCapturedInstallPrompt(): CapturedBeforeInstallPromptEvent | null {
  return capturedPrompt;
}

export function clearCapturedInstallPrompt(): void {
  capturedPrompt = null;
}

export function isCapturedAppInstalled(): boolean {
  return capturedInstalled;
}

export function resetCapturedInstallState(): void {
  capturedPrompt = null;
  capturedInstalled = false;
}
