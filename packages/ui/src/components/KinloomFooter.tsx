import { joinPwaBasePath } from '@kinloom/core';
import type React from 'react';
import { memo } from 'react';
import { Link, NavLink, useInRouterContext } from 'react-router-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { cx } from '../lib/cx.js';
import { isPluginNavRouteVisible } from '../lib/pluginNav.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { PluginSlot, useKinloomPlugins } from '../plugins/PluginContext.js';
import footerStyles from './KinloomFooter.module.css';

export const KinloomMark: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    role="img"
    aria-label="Kinloom mark"
  >
    <path
      d="M8 2.5V13.5M8 18.5V21.5"
      stroke="var(--surface-header)"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
    <path
      d="M16 2.5V5.5M16 10.5V21.5"
      stroke="var(--surface-header)"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
    <path d="M2.5 8H5.5M10.5 8H21.5" stroke="var(--accent-primary)" strokeWidth="2.5" strokeLinecap="round" />
    <path
      d="M2.5 16H13.5M18.5 16H21.5"
      stroke="var(--surface-header)"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
  </svg>
);

function findFeaturedStoryPerson(bundle: ReturnType<typeof useArchiveData>['bundle']) {
  if (!bundle?.narratives?.length) return null;
  const counts = new Map<string, number>();
  for (const n of bundle.narratives) {
    // Mirrors partitionPersonNarratives familyStories rule without pulling that module into initial JS.
    if (n.subject_person_id || n.kind === 'biography') continue;
    const ids = n.person_ids;
    if (n.kind === undefined && ids.length === 1) continue;
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  let best: (typeof bundle.people)[number] | null = null;
  let max = 0;
  for (const p of bundle.people) {
    const c = p.is_living ? 0 : (counts.get(p.id) ?? 0);
    if (c > max) {
      max = c;
      best = p;
    }
  }
  return best;
}

export const KinloomFooter = memo<{ hideNav?: boolean; isPrivacyPage?: boolean }>(function KinloomFooter({
  hideNav = false,
  isPrivacyPage = false,
}) {
  const { siteConfig, baseUrl, capabilities, session, bundle } = useArchiveData();
  const { routes: pluginRoutes } = useKinloomPlugins();
  const isSignedInMember = Boolean(session?.authenticated && session.principal_kind === 'user');
  const footerPluginRoutes = pluginRoutes.filter(
    (r) =>
      !r.path.includes(':') &&
      r.footerLink !== undefined &&
      isPluginNavRouteVisible(r.navMinRole, session, capabilities)
  );
  const suppressesFeaturedStories = footerPluginRoutes.some(
    (r) => r.footerLink?.replacesFeaturedStoriesFallback
  );
  const featuredStoryPerson = suppressesFeaturedStories ? null : findFeaturedStoryPerson(bundle);
  const inRouter = useInRouterContext();
  const credit = siteConfig.site.footerCredit || 'Built with Kinloom';
  const linkClass = cx(footerStyles, 'kinloom-footer-link');
  const privacyHref = joinPwaBasePath(baseUrl, 'privacy');

  return (
    <footer className={cx(footerStyles, 'kinloom-footer print-hide')}>
      {inRouter && !hideNav && (
        <nav className={cx(footerStyles, 'kinloom-footer-nav')} aria-label="Archive tools">
          <NavLink to="/kinship" end className={linkClass}>
            {KINLOOM_VOCABULARY.nav.kinshipFull}
          </NavLink>
          <NavLink to="/evidence" end className={linkClass}>
            {KINLOOM_VOCABULARY.nav.evidenceFull}
          </NavLink>
          {footerPluginRoutes.map((route) => (
            <NavLink key={route.path} to={route.path} end className={linkClass}>
              {route.footerLink?.label}
            </NavLink>
          ))}
          {!suppressesFeaturedStories && featuredStoryPerson && (
            <Link to={`/person/${featuredStoryPerson.slug}#person-family-stories`} className={linkClass}>
              Stories: {featuredStoryPerson.full_name}
            </Link>
          )}
          {isSignedInMember && (
            <NavLink to="/changes" end className={linkClass}>
              {KINLOOM_VOCABULARY.nav.recentChanges}
            </NavLink>
          )}
          {capabilities.hasMcp === true && (
            <NavLink to="/ai-assistants" end className={linkClass}>
              Use with an AI assistant
            </NavLink>
          )}
          <PluginSlot name="footer" className={cx(footerStyles, 'kinloom-footer-plugin-slot')} />
        </nav>
      )}
      <div className={cx(footerStyles, 'kinloom-footer-meta')}>
        <a href={privacyHref} aria-current={isPrivacyPage ? 'page' : undefined} className={linkClass}>
          Privacy Policy
        </a>
        <span className={cx(footerStyles, 'kinloom-footer-credit')}>
          <KinloomMark size={16} />
          <span>{credit}</span>
        </span>
      </div>
    </footer>
  );
});
