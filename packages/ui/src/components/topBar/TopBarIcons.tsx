import type React from 'react';

const SVG_BASE = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

export const ShareIcon: React.FC<{ size?: number; strokeWidth?: number }> = ({
  size = 16,
  strokeWidth = 1.65,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    strokeWidth={strokeWidth}
    aria-hidden="true"
    {...SVG_BASE}
  >
    <path d="M8 2v8.5M4.75 5.25L8 2l3.25 3.25M3 9.5v3.25A1.25 1.25 0 0 0 4.25 14h7.5A1.25 1.25 0 0 0 13 12.75V9.5" />
  </svg>
);

export const CalendarIcon: React.FC<{ size?: number; strokeWidth?: number }> = ({
  size = 15,
  strokeWidth = 1.6,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    strokeWidth={strokeWidth}
    aria-hidden="true"
    {...SVG_BASE}
  >
    <rect x="2" y="3.25" width="12" height="10.75" rx="1.5" />
    <path d="M5.25 1.75v2.5M10.75 1.75v2.5M2 6.75h12" />
  </svg>
);

export const PodcastIcon: React.FC<{ size?: number; strokeWidth?: number }> = ({
  size = 15,
  strokeWidth = 1.6,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    strokeWidth={strokeWidth}
    aria-hidden="true"
    {...SVG_BASE}
  >
    <circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" />
    <path d="M5.1 10.9a4.1 4.1 0 0 1 0-5.8M10.9 5.1a4.1 4.1 0 0 1 0 5.8M2.9 13.1a7.2 7.2 0 0 1 0-10.2M13.1 2.9a7.2 7.2 0 0 1 0 10.2" />
  </svg>
);

export const InstallAppIcon: React.FC<{ size?: number; strokeWidth?: number }> = ({
  size = 15,
  strokeWidth = 1.6,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    strokeWidth={strokeWidth}
    aria-hidden="true"
    {...SVG_BASE}
  >
    <path d="M8 2.25v7.5M5.25 7.25L8 10l2.75-2.75M2.75 11.25v1.5A1.25 1.25 0 0 0 4 14h8a1.25 1.25 0 0 0 1.25-1.25v-1.5" />
  </svg>
);

export const CaretDownIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    width="10"
    height="10"
    viewBox="0 0 12 12"
    strokeWidth="1.8"
    aria-hidden="true"
    {...SVG_BASE}
  >
    <path d="M3 4.5L6 7.5L9 4.5" />
  </svg>
);

export const ThemeToggleIcon: React.FC<{ isDark: boolean }> = ({ isDark }) => (
  <svg width="17" height="17" viewBox="0 0 20 20" strokeWidth="1.65" aria-hidden="true" {...SVG_BASE}>
    {isDark ? (
      <>
        <circle cx="10" cy="10" r="3.5" />
        <path d="M10 2.5V4.2M10 15.8V17.5M2.5 10H4.2M15.8 10H17.5M4.7 4.7L5.9 5.9M14.1 14.1L15.3 15.3M15.3 4.7L14.1 5.9M5.9 14.1L4.7 15.3" />
      </>
    ) : (
      <path d="M16.2 12.6A6.5 6.5 0 0 1 7.4 3.8a6.5 6.5 0 1 0 8.8 8.8Z" />
    )}
  </svg>
);

export const SearchIcon: React.FC = () => (
  <svg width="17" height="17" viewBox="0 0 18 18" strokeWidth="1.75" aria-hidden="true" {...SVG_BASE}>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M12.2 12.2L16 16" />
  </svg>
);

export const MenuToggleIcon: React.FC<{ open: boolean }> = ({ open }) => (
  <svg width="17" height="17" viewBox="0 0 18 18" strokeWidth="1.75" aria-hidden="true" {...SVG_BASE}>
    <path d={open ? 'M4.5 4.5l9 9M13.5 4.5l-9 9' : 'M3 5h12M3 9h12M3 13h12'} />
  </svg>
);

export const CanvasRevealIcon: React.FC = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" strokeWidth="1.8" aria-hidden="true" {...SVG_BASE}>
    <path d="M3 5h12M3 9h12M5.5 12.5L9 15.5l3.5-3" />
  </svg>
);
