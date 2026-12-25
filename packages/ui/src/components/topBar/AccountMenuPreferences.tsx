import type React from 'react';
import { Suspense } from 'react';
import type { useThemePreference } from '../../hooks/useThemePreference.js';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import { lazyImport } from '../lazyImport.js';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';

const LazyTopBarResearchEmailSwitch = lazyImport(async () => {
  const mod = await import('./TopBarResearchEmailSwitch.js');
  return { default: mod.TopBarResearchEmailSwitch };
});

export type TopBarThemePreference = ReturnType<typeof useThemePreference>['preference'];

export const AppearanceRadioGroup: React.FC<{
  readonly preference: TopBarThemePreference;
  readonly systemTheme: 'light' | 'dark';
  readonly setPreference: (pref: TopBarThemePreference) => void;
}> = ({ preference, systemTheme, setPreference }) => {
  const options = [
    {
      value: 'light',
      label: 'Light',
      hint: null,
      ariaLabel: buildAccessibleName('Light', 'theme', { separator: ' ' }),
    },
    {
      value: 'dark',
      label: 'Dark',
      hint: null,
      ariaLabel: buildAccessibleName('Dark', 'theme', { separator: ' ' }),
    },
    {
      value: 'system',
      label: 'System',
      hint: ` (${systemTheme})`,
      ariaLabel: buildAccessibleName(`System (${systemTheme})`, 'theme', { separator: ' ' }),
    },
  ] as const;

  return (
    <li>
      <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
      <div className={cx(wikiChromeStyles, 'topbar-theme-group')} role="radiogroup" aria-label="Appearance">
        <div className={cx(wikiChromeStyles, 'topbar-theme-group-label')} aria-hidden="true">
          Appearance
        </div>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={preference === option.value}
            aria-label={option.ariaLabel}
            className={cx(
              wikiChromeStyles,
              `topbar-account-item topbar-theme-option ${preference === option.value ? 'active' : ''}`
            )}
            onClick={() => {
              setPreference(option.value);
            }}
          >
            <span className={cx(wikiChromeStyles, 'topbar-theme-check')} aria-hidden="true">
              {preference === option.value ? '●' : '○'}
            </span>
            <span>
              {option.label}
              {option.hint && (
                <span className={cx(wikiChromeStyles, 'topbar-theme-system-hint')}>{option.hint}</span>
              )}
            </span>
          </button>
        ))}
      </div>
    </li>
  );
};

export const KeyboardPreferencesGroup: React.FC<{
  readonly singleKeyShortcutsEnabled?: boolean | undefined;
  readonly setSingleKeyShortcutsEnabled?: ((enabled: boolean) => void) | undefined;
}> = ({ singleKeyShortcutsEnabled = true, setSingleKeyShortcutsEnabled }) => {
  if (!setSingleKeyShortcutsEnabled) {
    return null;
  }

  return (
    <li className={cx(topBarStyles, 'topbar-shortcuts-item')}>
      <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
      <div
        className={cx(wikiChromeStyles, 'topbar-menu-group')}
        role="group"
        aria-label="Keyboard preferences"
      >
        <div className={cx(wikiChromeStyles, 'topbar-theme-group-label')} aria-hidden="true">
          Keyboard
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={singleKeyShortcutsEnabled}
          className={cx(
            wikiChromeStyles,
            `topbar-account-item topbar-shortcut-switch ${singleKeyShortcutsEnabled ? 'active' : ''}`
          )}
          onClick={() => {
            setSingleKeyShortcutsEnabled(!singleKeyShortcutsEnabled);
          }}
        >
          <span>Single-key shortcuts</span>
          <span className={cx(wikiChromeStyles, 'topbar-shortcut-switch-state')} aria-hidden="true">
            {singleKeyShortcutsEnabled ? 'On' : 'Off'}
          </span>
        </button>
      </div>
    </li>
  );
};

export const ResearchEmailPreferencesGroup: React.FC<{
  readonly isSignedInMember: boolean;
  readonly discussionsAvailable: boolean;
  readonly canManageResearchAlerts?: boolean | undefined;
  readonly researchEmailOptOut: boolean | null;
  readonly discussionReplyEmailOptOut?: boolean | null | undefined;
  readonly researchRequestAlertOptOut?: boolean | null | undefined;
  readonly loading: boolean;
  readonly onToggle: (() => void) | undefined;
  readonly onToggleReplyAlerts?: (() => void) | undefined;
  readonly onToggleResearchRequestAlerts?: (() => void) | undefined;
}> = ({
  isSignedInMember,
  discussionsAvailable,
  canManageResearchAlerts = false,
  researchEmailOptOut,
  discussionReplyEmailOptOut = null,
  researchRequestAlertOptOut = null,
  loading,
  onToggle,
  onToggleReplyAlerts,
  onToggleResearchRequestAlerts,
}) => {
  if (!isSignedInMember || !discussionsAvailable || !onToggle) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <LazyTopBarResearchEmailSwitch
        researchEmailOptOut={researchEmailOptOut}
        discussionReplyEmailOptOut={discussionReplyEmailOptOut}
        researchRequestAlertOptOut={researchRequestAlertOptOut}
        canManageResearchAlerts={canManageResearchAlerts}
        loading={loading}
        onToggle={onToggle}
        onToggleReplyAlerts={onToggleReplyAlerts}
        onToggleResearchRequestAlerts={onToggleResearchRequestAlerts}
      />
    </Suspense>
  );
};
