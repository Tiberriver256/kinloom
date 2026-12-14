export type AudioScrubUnit = 'seconds' | 'milliseconds';

export interface FormatAudioScrubValueTextOptions {
  readonly value: number;
  readonly total: number;
  readonly unit?: AudioScrubUnit | undefined;
  readonly sectionContext?: string | null | undefined;
}

export function formatDurationSeconds(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatSpokenDurationSeconds(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts: string[] = [];

  if (hours > 0) {
    parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
  }
  if (mins > 0) {
    parts.push(`${mins} ${mins === 1 ? 'minute' : 'minutes'}`);
  }
  if (secs > 0 || parts.length === 0) {
    parts.push(`${secs} ${secs === 1 ? 'second' : 'seconds'}`);
  }

  return parts.join(' ');
}

export function formatAudioScrubValueText({
  value,
  total,
  unit = 'seconds',
  sectionContext,
}: FormatAudioScrubValueTextOptions): string {
  if (!Number.isFinite(total) || total <= 0) {
    return 'Duration unavailable';
  }

  const clampedValue = Number.isFinite(value) ? Math.max(0, Math.min(total, value)) : 0;
  const currentSeconds = unit === 'milliseconds' ? Math.floor(clampedValue / 1000) : Math.round(clampedValue);
  const totalSeconds = unit === 'milliseconds' ? Math.floor(total / 1000) : Math.round(total);

  const spokenCurrent = formatSpokenDurationSeconds(currentSeconds) ?? '0 seconds';
  const spokenTotal = formatSpokenDurationSeconds(totalSeconds) ?? '0 seconds';
  const baseText = `${spokenCurrent} of ${spokenTotal}`;
  const trimmedContext = sectionContext?.trim();

  return trimmedContext ? `${baseText}, ${trimmedContext}` : baseText;
}
