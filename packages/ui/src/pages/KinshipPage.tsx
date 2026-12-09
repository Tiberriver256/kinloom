import type { Person } from '@kinloom/core';
import { buildPersonThumbMap } from '@kinloom/core';
import type React from 'react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { EmptyStateNotice } from '../components/Atoms.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { SharePageButton } from '../components/SharePageButton.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { isRedactedLivingPlaceholder } from '../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import layoutStyles from '../styles/Layout.module.css';
import kinshipStyles from './KinshipPage.module.css';
import { KinshipResultSection } from './kinship/KinshipResultSection.js';
import { KinshipExamplesBar, KinshipSelectorCard } from './kinship/KinshipSelectorCard.js';
import { computeKinshipPageView } from './kinship/kinshipPageHelpers.js';

const KinshipLoadingSkeleton: React.FC = () => (
  <div className={cx(layoutStyles, 'page-shell')}>
    <ExplorerTopBar />
    <main id="main-content" className={cx(layoutStyles, 'index-page')}>
      <div
        className={cx(kinshipStyles, 'kinship-loading-skeleton')}
        role="status"
        aria-label="Loading kinship archive"
      >
        <span className={cx(kinshipStyles, 'visually-hidden')}>Loading kinship archive…</span>
        <div className={cx(kinshipStyles, 'kinship-skeleton-line kinship-skeleton-line-lg')} />
        <div className={cx(kinshipStyles, 'kinship-skeleton-card')} />
        <div className={cx(kinshipStyles, 'kinship-skeleton-card kinship-skeleton-card-tall')} />
      </div>
    </main>
  </div>
);

function resolveKinshipShareMetadata(
  personA: Person | null | undefined,
  personB: Person | null | undefined
): { isLiving: boolean; pageTitle: string } {
  const isLiving = Boolean(
    personA?.is_living ||
      personB?.is_living ||
      (personA && isRedactedLivingPlaceholder(personA)) ||
      (personB && isRedactedLivingPlaceholder(personB))
  );
  const pageTitle =
    !isLiving && personA && personB
      ? `${personA.full_name} & ${personB.full_name} — ${KINLOOM_VOCABULARY.kinship.heading}`
      : KINLOOM_VOCABULARY.kinship.heading;
  return { isLiving, pageTitle };
}

export const KinshipPage: React.FC = () => {
  const { siteConfig, baseUrl, bundle, peopleById, peopleBySlug, placesById, loading } = useArchiveData();
  const [searchParams, setSearchParams] = useSearchParams();
  const [personFilter, setPersonFilter] = useState<string>('');
  const resultSectionRef = useRef<HTMLElement | null>(null);

  const personThumbMap = useMemo(
    () => (bundle ? buildPersonThumbMap(bundle) : new Map<string, string>()),
    [bundle]
  );

  const view = useMemo(
    () =>
      computeKinshipPageView({
        bundle,
        loading,
        siteConfig,
        searchParams,
        personFilter,
        peopleById,
        peopleBySlug,
        placesById,
      }),
    [bundle, loading, siteConfig, searchParams, personFilter, peopleById, peopleBySlug, placesById]
  );

  const syncPairToUrl = useCallback(
    (nextFromId: string, nextToId: string) => {
      const fromSlug = peopleById.get(nextFromId)?.slug || nextFromId;
      const toSlug = peopleById.get(nextToId)?.slug || nextToId;
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('from', fromSlug);
          next.set('to', toSlug);
          return next;
        },
        { replace: false }
      );
    },
    [peopleById, setSearchParams]
  );

  if (loading || !bundle) {
    return <KinshipLoadingSkeleton />;
  }

  const shareMeta = resolveKinshipShareMetadata(view.personA, view.personB);

  return (
    <div className={cx(layoutStyles, 'page-shell')}>
      <ExplorerTopBar />
      <main
        id="main-content"
        className={joinClasses(cx(layoutStyles, 'place-page'), cx(kinshipStyles, 'kinship-page'))}
      >
        <section
          className={joinClasses(cx(layoutStyles, 'wire-banner'), cx(kinshipStyles, 'kinship-banner'))}
        >
          <div>
            <h1>{KINLOOM_VOCABULARY.kinship.heading}</h1>
            <p>{KINLOOM_VOCABULARY.kinship.lead}</p>
          </div>
          <div className={cx(kinshipStyles, 'kinship-banner-links print-hide')}>
            <SharePageButton
              pageTitle={shareMeta.pageTitle}
              isLiving={shareMeta.isLiving}
              className={cx(controlStyles, 'pill-btn')}
            />
            <Link to="/tree" className={cx(controlStyles, 'pill-btn')} style={{ textDecoration: 'none' }}>
              {KINLOOM_VOCABULARY.kinship.familyTreeCta}
            </Link>
            <Link to="/map" className={cx(controlStyles, 'pill-btn')} style={{ textDecoration: 'none' }}>
              {KINLOOM_VOCABULARY.kinship.migrationMapCta}
            </Link>
          </div>
        </section>

        {view.selectablePeople.length < 2 ? (
          <EmptyStateNotice
            title="At least two people are needed to compare kinship."
            body="Add more family records to trace relationships, lifespan overlap, and shared places."
            action={
              <Link
                to="/"
                className={joinClasses(
                  cx(controlStyles, 'pill-btn'),
                  cx(kinshipStyles, 'kinship-empty-action-btn')
                )}
              >
                Return to People
              </Link>
            }
          />
        ) : (
          <>
            <KinshipSelectorCard
              selectableCount={view.selectablePeople.length}
              personFilter={personFilter}
              normalizedFilter={view.normalizedFilter}
              filteredCount={view.filteredPeople.length}
              effectiveFromId={view.effectiveFromId}
              effectiveToId={view.effectiveToId}
              fromOptions={view.fromOptions}
              toOptions={view.toOptions}
              onPersonFilterChange={setPersonFilter}
              onSyncPair={syncPairToUrl}
            />

            <div className={cx(kinshipStyles, 'kinship-results-flow')}>
              <KinshipExamplesBar
                visiblePresets={view.visiblePresets}
                visiblePresetsKey={view.visiblePresetsKey}
                effectiveFromId={view.effectiveFromId}
                effectiveToId={view.effectiveToId}
                resultSectionRef={resultSectionRef}
                onSelectPreset={syncPairToUrl}
              />

              {view.result && view.personA && view.personB && view.presentation && (
                <KinshipResultSection
                  resultSectionRef={resultSectionRef}
                  effectiveFromId={view.effectiveFromId}
                  effectiveToId={view.effectiveToId}
                  personA={view.personA}
                  personB={view.personB}
                  result={view.result}
                  presentation={view.presentation}
                  topology={view.topology}
                  sparkline={view.sparkline}
                  treePathUrl={view.treePathUrl}
                  peopleById={peopleById}
                  personThumbMap={personThumbMap}
                  baseUrl={baseUrl}
                />
              )}
            </div>
          </>
        )}
      </main>
      <KinloomFooter />
    </div>
  );
};
