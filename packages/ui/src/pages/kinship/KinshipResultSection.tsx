import {
  formatMultiKinshipPathsLabel,
  type KinshipPathResult,
  type MultiKinshipPathResult,
  type Person,
  TIME_MAX_YEAR,
  TIME_MIN_YEAR,
} from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { PersonPortrait } from '../../components/Atoms.js';
import { SharePageButton } from '../../components/SharePageButton.js';
import { StatusAnnouncer, useStatusAnnouncement } from '../../components/StatusAnnouncer.js';
import { formatKinshipShareSubject } from '../../components/shareHelpers.js';
import { focusTargetElement, scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { isRedactedLivingPlaceholder } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import type {
  KinshipSummaryPresentation,
  KinshipTopology,
  KinshipTopologyNode,
  LifespanOverlapSparkline,
} from '../../lib/kinshipPresentation.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import kinshipStyles from '../KinshipPage.module.css';
import { KinshipOverlapSparklineSvg } from './KinshipOverlapSparklineSvg.js';
import {
  type KinshipAlternativePathItem,
  resolveKinshipEdgeDisplay,
  resolveKinshipStepLayout,
} from './kinshipPageHelpers.js';

interface KinshipStatsRowProps {
  readonly result: KinshipPathResult;
  readonly presentation: KinshipSummaryPresentation;
  readonly sparkline: LifespanOverlapSparkline | null;
  readonly personA: Person;
  readonly personB: Person;
}

const KinshipStatsRow: React.FC<KinshipStatsRowProps> = ({
  result,
  presentation,
  sparkline,
  personA,
  personB,
}) => {
  const missingBirthYear = personA.birth_year === null || personB.birth_year === null;
  const canLinkOverlapToTime = Boolean(
    result.overlapYears &&
      result.overlapYears.start >= TIME_MIN_YEAR &&
      result.overlapYears.start <= TIME_MAX_YEAR
  );

  return (
    <div className={cx(kinshipStyles, 'kinship-stats-row')}>
      <div className={cx(kinshipStyles, 'kinship-stat-box')}>
        <div className={cx(kinshipStyles, 'kinship-stat-label')}>Kinship distance</div>
        <div className={cx(kinshipStyles, 'kinship-stat-value')}>{presentation.hopsValue}</div>
      </div>

      <div className={cx(kinshipStyles, 'kinship-stat-box')}>
        <div className={cx(kinshipStyles, 'kinship-stat-label')}>Overlapping years alive</div>
        {result.overlapYears ? (
          canLinkOverlapToTime ? (
            <Link
              to={`/time?year=${result.overlapYears.start}`}
              className={cx(kinshipStyles, 'kinship-overlap-link')}
              aria-label={buildAccessibleName(
                `${result.overlapYears.start}–${result.overlapYears.end} (${result.overlapYears.durationYears} yrs)`,
                `inspect family snapshot in ${result.overlapYears.start}`
              )}
            >
              <div className={cx(kinshipStyles, 'kinship-stat-value')}>
                {result.overlapYears.start}–{result.overlapYears.end} (
                {`${result.overlapYears.durationYears}\u00A0yrs`}) <span aria-hidden="true">→</span>
              </div>
              {sparkline && (
                <KinshipOverlapSparklineSvg
                  sparkline={sparkline}
                  personAName={personA.full_name}
                  personBName={personB.full_name}
                  personA={personA}
                  personB={personB}
                />
              )}
            </Link>
          ) : (
            <>
              <div className={cx(kinshipStyles, 'kinship-stat-value')}>
                {result.overlapYears.start}–{result.overlapYears.end} (
                {`${result.overlapYears.durationYears}\u00A0yrs`})
              </div>
              {sparkline && (
                <KinshipOverlapSparklineSvg
                  sparkline={sparkline}
                  personAName={personA.full_name}
                  personBName={personB.full_name}
                  personA={personA}
                  personB={personB}
                />
              )}
            </>
          )
        ) : (
          <>
            <div className={cx(kinshipStyles, 'kinship-stat-value')}>
              {missingBirthYear ? 'Birth year needed' : 'No lifespan overlap'}
            </div>
            {sparkline && (
              <KinshipOverlapSparklineSvg
                sparkline={sparkline}
                personAName={personA.full_name}
                personBName={personB.full_name}
                personA={personA}
                personB={personB}
              />
            )}
          </>
        )}
      </div>

      <div className={cx(kinshipStyles, 'kinship-stat-box')}>
        <div className={cx(kinshipStyles, 'kinship-stat-label')}>Shared places</div>
        {result.sharedPlaces.length > 0 ? (
          // biome-ignore lint/a11y/useValidAnchor: in-page section anchor to #kinship-shared-places with smooth-scroll enhancement
          <a
            href="#kinship-shared-places"
            className={cx(kinshipStyles, 'kinship-shared-places-anchor')}
            onClick={(e) => {
              const target = document.getElementById('kinship-shared-places');
              if (target) {
                e.preventDefault();
                if (typeof target.scrollIntoView === 'function') {
                  target.scrollIntoView({ behavior: scrollBehaviorForMotion(), block: 'start' });
                }
                focusTargetElement(target);
              }
            }}
          >
            <div className={cx(kinshipStyles, 'kinship-stat-value')}>
              {`${result.sharedPlaces.length} shared place${result.sharedPlaces.length === 1 ? '' : 's'}\u00A0`}
              <span className={cx(kinshipStyles, 'kinship-stat-anchor-cue')} aria-hidden="true">
                ↓
              </span>
            </div>
          </a>
        ) : (
          <div className={cx(kinshipStyles, 'kinship-stat-value')}>{presentation.sharedPlacesEmptyText}</div>
        )}
      </div>
    </div>
  );
};

interface KinshipPathStepItemProps {
  readonly node: KinshipTopologyNode;
  readonly person: Person;
  readonly topology: KinshipTopology;
  readonly thumbUrl: string | null;
  readonly baseUrl: string;
}

const KinshipPathStepItem: React.FC<KinshipPathStepItemProps> = ({
  node,
  person,
  topology,
  thumbUrl,
  baseUrl,
}) => {
  const isV = topology.topology === 'v';
  const { relText, desktopArrow, mobileArrow } = resolveKinshipEdgeDisplay(node.edgeFromPrev, isV);
  const layout = resolveKinshipStepLayout(node, topology);
  const gridStyle: React.CSSProperties | undefined =
    layout.gridColumn !== undefined && layout.gridRow !== undefined
      ? { gridColumn: layout.gridColumn, gridRow: layout.gridRow }
      : undefined;
  const yearsText =
    person.birth_year === null && person.death_year === null
      ? 'Dates unknown'
      : person.death_year === null && person.is_living
        ? `${person.birth_year || '?'}–Living`
        : `${person.birth_year || '?'}–${person.death_year || '?'}`;

  return (
    <li className={cx(kinshipStyles, layout.itemRoleClass)} style={gridStyle}>
      {node.edgeFromPrev && (
        <span className={cx(kinshipStyles, 'kinship-edge-badge')}>
          <span>{relText}</span>{' '}
          <span className={cx(kinshipStyles, 'kinship-arrow-desktop')} aria-hidden="true">
            {desktopArrow}
          </span>
          <span className={cx(kinshipStyles, 'kinship-arrow-mobile')} aria-hidden="true">
            {mobileArrow}
          </span>
        </span>
      )}
      <Link to={`/person/${person.slug}`} className={cx(kinshipStyles, layout.pillClass)}>
        <PersonPortrait
          name={person.full_name}
          src={thumbUrl}
          baseUrl={baseUrl}
          variant="circle"
          size="sm"
          loading="eager"
        />
        <span className={cx(kinshipStyles, 'kinship-node-body')}>
          {node.role === 'apex' && (
            <span className={cx(kinshipStyles, 'kinship-mrca-badge')}>Most Recent Common Ancestor</span>
          )}
          <strong>{person.full_name}</strong>
          <span className={cx(kinshipStyles, 'kinship-node-years')}>{yearsText}</span>
        </span>
      </Link>
    </li>
  );
};

interface KinshipPathBlockProps {
  readonly topology: KinshipTopology;
  readonly treePathUrl: string | null;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly baseUrl: string;
}

const KinshipPathBlock: React.FC<KinshipPathBlockProps> = ({
  topology,
  treePathUrl,
  peopleById,
  personThumbMap,
  baseUrl,
}) => (
  <div className={cx(kinshipStyles, 'kinship-path-block')}>
    <div className={cx(kinshipStyles, 'kinship-path-header')}>
      <div className={cx(kinshipStyles, 'kinship-path-hint')}>
        {KINLOOM_VOCABULARY.kinship.shortestPathHint}
      </div>
      {treePathUrl && (
        <Link
          to={treePathUrl}
          className={joinClasses(
            cx(controlStyles, 'pill-btn print-hide'),
            cx(kinshipStyles, 'kinship-tree-highlight-link')
          )}
        >
          {'Highlight Path in Tree\u00A0→'}
        </Link>
      )}
    </div>

    <ol
      className={cx(
        kinshipStyles,
        topology.topology === 'v' ? 'kinship-chain kinship-chain--v' : 'kinship-chain kinship-chain--linear'
      )}
      aria-label="Kinship lineage path"
    >
      {topology.orderedNodes.map((node) => {
        const p = peopleById.get(node.personId);
        if (!p) {
          return null;
        }
        return (
          <KinshipPathStepItem
            key={node.personId}
            node={node}
            person={p}
            topology={topology}
            thumbUrl={personThumbMap.get(p.id) || p.portrait_url}
            baseUrl={baseUrl}
          />
        );
      })}
    </ol>
  </div>
);

interface KinshipMultiPathsDisclosureProps {
  readonly multiPathResult: MultiKinshipPathResult;
  readonly alternativePaths: readonly KinshipAlternativePathItem[];
}

const KinshipMultiPathsDisclosure: React.FC<KinshipMultiPathsDisclosureProps> = ({
  multiPathResult,
  alternativePaths,
}) => {
  const disclosureLabel = formatMultiKinshipPathsLabel(multiPathResult);

  return (
    <details className={cx(kinshipStyles, 'kinship-multipath-disclosure')}>
      <summary className={cx(kinshipStyles, 'kinship-multipath-summary')}>
        <span className={cx(kinshipStyles, 'kinship-multipath-summary-label')}>{disclosureLabel}</span>
        <span className={cx(kinshipStyles, 'kinship-multipath-summary-hint')}>
          Pedigree collapse · inspect every documented connection
        </span>
      </summary>
      <ol className={cx(kinshipStyles, 'kinship-multipath-list')} aria-label="Documented kinship paths">
        {alternativePaths.map((item) => (
          <li key={item.key} className={cx(kinshipStyles, 'kinship-multipath-item')}>
            <div className={cx(kinshipStyles, 'kinship-multipath-item-main')}>
              <div className={cx(kinshipStyles, 'kinship-multipath-item-head')}>
                <span className={cx(kinshipStyles, 'kinship-multipath-index')}>
                  {item.isShortest && item.index === 1 ? 'Path 1 · Shortest' : `Path ${item.index}`}
                </span>
                <strong className={cx(kinshipStyles, 'kinship-multipath-relation')}>
                  {item.relationshipLabel}
                </strong>
                <span className={cx(kinshipStyles, 'kinship-multipath-steps')}>
                  {item.stepCount} {item.stepCount === 1 ? 'step' : 'steps'}
                </span>
              </div>
              <p className={cx(kinshipStyles, 'kinship-multipath-chain')}>{item.summary}</p>
            </div>
            {item.treePathUrl && (
              <Link
                to={item.treePathUrl}
                className={joinClasses(
                  cx(controlStyles, 'pill-btn print-hide'),
                  cx(kinshipStyles, 'kinship-tree-highlight-link kinship-multipath-tree-link')
                )}
                aria-label={buildAccessibleName('Highlight Path in Tree', `path ${item.index}`)}
              >
                {'Highlight Path in Tree\u00A0→'}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
};

function resolveKinshipShareTitle(params: {
  readonly isLivingPair: boolean;
  readonly isDistinctPair: boolean;
  readonly connected: boolean;
  readonly personAName: string;
  readonly personBName: string;
  readonly relationshipLabel: string;
}): string {
  const { isLivingPair, isDistinctPair, connected, personAName, personBName, relationshipLabel } = params;
  if (isLivingPair || !isDistinctPair) {
    return KINLOOM_VOCABULARY.kinship.heading;
  }
  return connected
    ? formatKinshipShareSubject(personAName, personBName, relationshipLabel)
    : formatKinshipShareSubject(personAName, personBName);
}

const KinshipSharedPlacesSection: React.FC<{
  readonly sharedPlaces: KinshipPathResult['sharedPlaces'];
}> = ({ sharedPlaces }) => (
  <div id="kinship-shared-places" tabIndex={-1} className={cx(kinshipStyles, 'kinship-shared-places')}>
    <div className={cx(kinshipStyles, 'kinship-shared-places-heading')}>
      {KINLOOM_VOCABULARY.kinship.sharedPlacesHeading}
    </div>
    <div className={cx(kinshipStyles, 'kinship-shared-places-list')}>
      {sharedPlaces.map(({ place }) => (
        <Link
          key={place.id}
          to={`/place/${place.slug}`}
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            cx(kinshipStyles, 'kinship-shared-place-chip')
          )}
        >
          {`${place.full_name}\u00A0→`}
        </Link>
      ))}
    </div>
  </div>
);

export interface KinshipResultSectionProps {
  readonly resultSectionRef: React.RefObject<HTMLElement | null>;
  readonly effectiveFromId: string;
  readonly effectiveToId: string;
  readonly personA: Person;
  readonly personB: Person;
  readonly result: KinshipPathResult;
  readonly multiPathResult?: MultiKinshipPathResult | null;
  readonly alternativePaths?: readonly KinshipAlternativePathItem[];
  readonly presentation: KinshipSummaryPresentation;
  readonly topology: KinshipTopology | null;
  readonly sparkline: LifespanOverlapSparkline | null;
  readonly treePathUrl: string | null;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly baseUrl: string;
}

function useKinshipResultAnnouncement(params: {
  readonly effectiveFromId: string;
  readonly effectiveToId: string;
  readonly presentation: KinshipSummaryPresentation;
}): string {
  const { effectiveFromId, effectiveToId, presentation } = params;
  const { message, announce } = useStatusAnnouncement();
  const prevPairRef = useRef<{ readonly fromId: string; readonly toId: string }>({
    fromId: effectiveFromId,
    toId: effectiveToId,
  });

  useEffect(() => {
    const prev = prevPairRef.current;
    prevPairRef.current = { fromId: effectiveFromId, toId: effectiveToId };
    if (prev.fromId === effectiveFromId && prev.toId === effectiveToId) {
      return;
    }
    const heading =
      `${presentation.headingPrefix}${presentation.highlight}${presentation.headingSuffix}`.trim();
    const summary = presentation.subtitle ? `${heading}. ${presentation.subtitle}` : heading;
    announce(summary);
  }, [
    effectiveFromId,
    effectiveToId,
    presentation.headingPrefix,
    presentation.highlight,
    presentation.headingSuffix,
    presentation.subtitle,
    announce,
  ]);

  return message;
}

const KinshipResultHeader: React.FC<{
  readonly presentation: KinshipSummaryPresentation;
  readonly isDistinctPair: boolean;
  readonly connected: boolean;
  readonly sharePageTitle: string;
  readonly isLivingPair: boolean;
}> = ({ presentation, isDistinctPair, connected, sharePageTitle, isLivingPair }) => (
  <div className={cx(kinshipStyles, 'kinship-result-header')}>
    <div className={cx(kinshipStyles, 'kinship-result-header-copy')}>
      <h2 className={cx(kinshipStyles, 'kinship-result-heading')}>
        {presentation.headingPrefix}
        <span className={cx(kinshipStyles, 'kinship-result-highlight')}>{presentation.highlight}</span>
        {presentation.headingSuffix}
      </h2>
      <p className={cx(kinshipStyles, 'kinship-result-subtitle')}>{presentation.subtitle}</p>
    </div>
    {isDistinctPair && (
      <SharePageButton
        label={connected ? 'Share Discovery' : 'Share'}
        shareKind="kinship"
        pageTitle={sharePageTitle}
        isLiving={isLivingPair}
        className={joinClasses(
          cx(controlStyles, 'pill-btn print-hide'),
          cx(kinshipStyles, 'kinship-share-btn')
        )}
      />
    )}
  </div>
);

const EMPTY_ALTERNATIVE_PATHS: readonly KinshipAlternativePathItem[] = [];

export const KinshipResultSection: React.FC<KinshipResultSectionProps> = ({
  resultSectionRef,
  effectiveFromId,
  effectiveToId,
  personA,
  personB,
  result,
  multiPathResult = null,
  alternativePaths = EMPTY_ALTERNATIVE_PATHS,
  presentation,
  topology,
  sparkline,
  treePathUrl,
  peopleById,
  personThumbMap,
  baseUrl,
}) => {
  const isDistinctPair = effectiveFromId !== effectiveToId;
  const isLivingPair =
    personA.is_living ||
    personB.is_living ||
    isRedactedLivingPlaceholder(personA) ||
    isRedactedLivingPlaceholder(personB);
  const sharePageTitle = resolveKinshipShareTitle({
    isLivingPair,
    isDistinctPair,
    connected: result.connected,
    personAName: personA.full_name,
    personBName: personB.full_name,
    relationshipLabel: result.relationshipLabel,
  });
  const resultAnnouncement = useKinshipResultAnnouncement({
    effectiveFromId,
    effectiveToId,
    presentation,
  });
  const showPathBlock = result.connected && result.steps.length > 0 && topology !== null;
  const showMultiPaths = result.connected && multiPathResult !== null && alternativePaths.length > 1;

  return (
    <section
      ref={resultSectionRef}
      className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(kinshipStyles, 'kinship-result-section'))}
    >
      <StatusAnnouncer message={resultAnnouncement} />
      <KinshipResultHeader
        presentation={presentation}
        isDistinctPair={isDistinctPair}
        connected={result.connected}
        sharePageTitle={sharePageTitle}
        isLivingPair={isLivingPair}
      />

      {isDistinctPair && (
        <KinshipStatsRow
          result={result}
          presentation={presentation}
          sparkline={sparkline}
          personA={personA}
          personB={personB}
        />
      )}

      {showPathBlock && topology && (
        <KinshipPathBlock
          topology={topology}
          treePathUrl={treePathUrl}
          peopleById={peopleById}
          personThumbMap={personThumbMap}
          baseUrl={baseUrl}
        />
      )}

      {showMultiPaths && multiPathResult && (
        <KinshipMultiPathsDisclosure multiPathResult={multiPathResult} alternativePaths={alternativePaths} />
      )}

      {isDistinctPair && result.sharedPlaces.length > 0 && (
        <KinshipSharedPlacesSection sharedPlaces={result.sharedPlaces} />
      )}
    </section>
  );
};
