import type React from 'react';
import { createContext } from 'react';
import { cx } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';

export const ShellSkipLinkContext = createContext(false);

export const SkipToContentLink: React.FC = () => (
  // biome-ignore lint/a11y/useValidAnchor: skip-to-content landmark anchor
  <a
    href="#main-content"
    className={cx(controlStyles, 'skip-to-content')}
    onClick={() => {
      const target = document.getElementById('main-content');
      if (target) {
        if (!target.hasAttribute('tabindex')) {
          target.setAttribute('tabindex', '-1');
        }
        target.focus();
      }
    }}
  >
    Skip to content
  </a>
);
