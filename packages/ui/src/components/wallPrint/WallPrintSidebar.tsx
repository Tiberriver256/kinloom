import type {
  ArchivalWallPrintPalette,
  ArchivalWallPrintPreset,
  ArchivalWallPrintSize,
  Person,
} from '@kinloom/core';
import {
  ARCHIVAL_WALL_PRINT_PALETTES,
  ARCHIVAL_WALL_PRINT_PRESETS,
  ARCHIVAL_WALL_PRINT_SIZES,
  getArchivalWallPrintPaletteTheme,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useId, useRef } from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ArchivalWallPrintModal.module.css';
import { Select } from '../Select.js';

const SIZE_OPTIONS: readonly ArchivalWallPrintSize[] = ['48x30', '18x24', '24x36', '36x24', '30x30', 'a2'];

function formatWallPrintPresetSubtitle(id: ArchivalWallPrintPreset, subtitle: string): string {
  if (id === 'celestial-astrolabe') {
    const stripped = subtitle.replace(/^Nocturnal indigo & brass\s+/i, '');
    return stripped.length > 0 ? stripped.charAt(0).toUpperCase() + stripped.slice(1) : subtitle;
  }
  return subtitle;
}

function resolveNextPresetIndex(key: string, currentIdx: number, count: number): number {
  if (key === 'ArrowDown' || key === 'ArrowRight') {
    return (currentIdx + 1) % count;
  }
  if (key === 'ArrowUp' || key === 'ArrowLeft') {
    return (currentIdx - 1 + count) % count;
  }
  if (key === 'Home') {
    return 0;
  }
  if (key === 'End') {
    return count - 1;
  }
  return -1;
}

export interface WallPrintSidebarProps {
  readonly preset: ArchivalWallPrintPreset;
  readonly palette: ArchivalWallPrintPalette;
  readonly size: ArchivalWallPrintSize;
  readonly focalPersonId: string;
  readonly eligibleFocalOptions: readonly Person[];
  readonly includePortraits: boolean;
  readonly includeEvents: boolean;
  readonly onSelectPreset: (nextPreset: ArchivalWallPrintPreset) => void;
  readonly onSelectPalette: (nextPalette: ArchivalWallPrintPalette) => void;
  readonly onSelectSize: (nextSize: ArchivalWallPrintSize) => void;
  readonly onSelectFocalPerson: (nextId: string) => void;
  readonly onTogglePortraits: (checked: boolean) => void;
  readonly onToggleEvents: (checked: boolean) => void;
}

export const WallPrintSidebar: React.FC<WallPrintSidebarProps> = ({
  preset,
  palette,
  size,
  focalPersonId,
  eligibleFocalOptions,
  includePortraits,
  includeEvents,
  onSelectPreset,
  onSelectPalette,
  onSelectSize,
  onSelectFocalPerson,
  onTogglePortraits,
  onToggleEvents,
}) => {
  const sizeSelectId = useId();
  const focalSelectId = useId();
  const presetBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handlePresetKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>): void => {
      const currentIdx = ARCHIVAL_WALL_PRINT_PRESETS.findIndex((p) => p.id === preset);
      if (currentIdx < 0) {
        return;
      }
      const nextIdx = resolveNextPresetIndex(e.key, currentIdx, ARCHIVAL_WALL_PRINT_PRESETS.length);
      if (nextIdx < 0) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const target = ARCHIVAL_WALL_PRINT_PRESETS[nextIdx];
      if (target) {
        onSelectPreset(target.id);
        presetBtnRefs.current[nextIdx]?.focus();
      }
    },
    [preset, onSelectPreset]
  );

  return (
    <aside className={cx(styles, 'wall-print-sidebar')} aria-label="Wall print options">
      <div>
        <p className={cx(styles, 'wall-print-section-label')}>Exhibition Plate</p>
        <div
          className={cx(styles, 'wall-print-presets')}
          role="radiogroup"
          aria-label="Archival wall print presets"
          onKeyDown={handlePresetKeyDown}
        >
          {ARCHIVAL_WALL_PRINT_PRESETS.map((item, idx) => {
            const isActive = item.id === preset;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  presetBtnRefs.current[idx] = el;
                }}
                type="button"
                role="radio"
                aria-checked={isActive}
                tabIndex={isActive ? 0 : -1}
                className={cx(styles, `wall-print-preset-btn${isActive ? ' is-active' : ''}`)}
                onClick={() => {
                  onSelectPreset(item.id);
                }}
              >
                <span className={cx(styles, 'wall-print-preset-top')}>
                  <span className={cx(styles, 'wall-print-preset-name')}>{item.title}</span>
                  <span className={cx(styles, 'wall-print-preset-plate')}>Plate {item.plateNumber}</span>
                </span>
                <span className={cx(styles, 'wall-print-preset-sub')}>
                  {formatWallPrintPresetSubtitle(item.id, item.subtitle)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <fieldset className={cx(styles, 'wall-print-palette-fieldset')}>
        <legend className={cx(styles, 'wall-print-field-label')}>Edition Palette</legend>
        <div className={cx(styles, 'wall-print-palette-grid')}>
          {ARCHIVAL_WALL_PRINT_PALETTES.map((pal) => {
            const isActive = pal.id === palette;
            const palTheme = getArchivalWallPrintPaletteTheme(pal.id);
            return (
              <button
                key={pal.id}
                type="button"
                aria-pressed={isActive}
                title={pal.description}
                className={cx(styles, `wall-print-palette-btn${isActive ? ' is-active' : ''}`)}
                onClick={() => {
                  onSelectPalette(pal.id);
                }}
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 14 14"
                  aria-hidden="true"
                  className={cx(styles, 'wall-print-palette-swatch')}
                >
                  <circle
                    cx="7"
                    cy="7"
                    r="6"
                    fill={palTheme.plotBg}
                    stroke={palTheme.ruleStrong}
                    strokeWidth="1.2"
                  />
                  <circle cx="7" cy="7" r="2.6" fill={palTheme.accent} />
                </svg>
                <span>{pal.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </fieldset>

      <div className={cx(styles, 'wall-print-field')}>
        <label htmlFor={sizeSelectId} className={cx(styles, 'wall-print-field-label')}>
          Physical Poster Size
        </label>
        <Select
          id={sizeSelectId}
          className={cx(styles, 'wall-print-select')}
          value={size}
          onChange={(e) => {
            onSelectSize(e.target.value as ArchivalWallPrintSize);
          }}
        >
          {SIZE_OPTIONS.map((key) => {
            const spec = ARCHIVAL_WALL_PRINT_SIZES[key];
            return (
              <option key={key} value={key}>
                {spec.label}
              </option>
            );
          })}
        </Select>
      </div>

      <div className={cx(styles, 'wall-print-field')}>
        <label htmlFor={focalSelectId} className={cx(styles, 'wall-print-field-label')}>
          Focal Person
        </label>
        <Select
          id={focalSelectId}
          className={cx(styles, 'wall-print-select')}
          value={focalPersonId}
          onChange={(e) => {
            onSelectFocalPerson(e.target.value);
          }}
        >
          <option value="">Auto (Central Lineage Figure)</option>
          {eligibleFocalOptions.map((person) => (
            <option key={person.id} value={person.id}>
              {person.full_name}
              {person.birth_year ? ` (${person.birth_year})` : ''}
            </option>
          ))}
        </Select>
        <span className={cx(styles, 'wall-print-preset-sub')}>
          Highlights and centers this person within all documented non-living relatives in the archive.
        </span>
      </div>

      <div className={cx(styles, 'wall-print-toggles')}>
        <label className={cx(styles, 'wall-print-toggle-row')}>
          <input
            type="checkbox"
            checked={includePortraits}
            onChange={(e) => {
              onTogglePortraits(e.target.checked);
            }}
          />
          <span>
            {preset === 'spacetime-tapestry'
              ? 'Include archival portraits & place views'
              : 'Include archival portraits'}
          </span>
        </label>
        {(preset === 'spacetime-tapestry' || preset === 'canterbury-roll') && (
          <label className={cx(styles, 'wall-print-toggle-row')}>
            <input
              type="checkbox"
              checked={includeEvents}
              onChange={(e) => {
                onToggleEvents(e.target.checked);
              }}
            />
            <span>Include milestone event annotations</span>
          </label>
        )}
      </div>
    </aside>
  );
};
