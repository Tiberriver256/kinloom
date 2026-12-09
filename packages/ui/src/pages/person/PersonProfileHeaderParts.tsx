import type { Person, PersonCompletenessSummary, Place, Pronunciation, ResidenceSpan } from '@kinloom/core';
import type React from 'react';
import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { PersonPortrait } from '../../components/Atoms.js';
import { PronunciationBadge } from '../../components/PronunciationBadge.js';
import type { RelativeCreateContext } from '../../components/wiki/CreateEntityModal.js';
import { CitationBadge } from '../../components/wiki/WikiBadges.js';
import { cx } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import personStyles from '../PersonPage.module.css';
import type { ImmediateFamilyEntry, ImmediateFamilySummary } from './personViewModel.js';

const COMPACT_HEADER_MEDIA_QUERY = '(max-width: 768px)';

function isCompactHeaderViewport(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(COMPACT_HEADER_MEDIA_QUERY).matches;
  }
  return window.innerWidth <= 768;
}

function formatCompactYearRange(birthEdtf?: string | null, deathEdtf?: string | null): string {
  const b = birthEdtf?.match(/\d{4}/)?.[0] ?? '?';
  const d = deathEdtf?.match(/\d{4}/)?.[0] ?? '?';
  return `${b}–${d}`;
}

function formatNamesakeLabel(other: Person): string {
  const cleanName = other.full_name
    .trim()
    .replace(/\(\d{4}(?:[–-]\d{4})?\)$/, '')
    .trimEnd();
  return `${cleanName} (${formatCompactYearRange(other.birth_edtf, other.death_edtf)})`;
}

const COMPLETENESS_PIPS = [
  { id: 'pip-0', cx: 4, threshold: 0 },
  { id: 'pip-1', cx: 12, threshold: 1 },
  { id: 'pip-2', cx: 20, threshold: 2 },
] as const;

export function hasFamilyStripContent(canEdit: boolean, immediateFamily: ImmediateFamilySummary): boolean {
  return (
    canEdit ||
    immediateFamily.parents.length > 0 ||
    immediateFamily.spouses.length > 0 ||
    immediateFamily.children.length > 0 ||
    (immediateFamily.livingParentCount ?? 0) > 0 ||
    immediateFamily.livingSpouseCount > 0 ||
    immediateFamily.livingChildCount > 0
  );
}

export function hasResidenceStripContent(
  residenceSpans: readonly ResidenceSpan[],
  placesById: ReadonlyMap<string, Place>
): boolean {
  return residenceSpans.some((span) => placesById.has(span.place_id));
}

export function computeFamilyResidenceCounts(
  immediateFamily: ImmediateFamilySummary,
  residenceSpans: readonly ResidenceSpan[],
  placesById: ReadonlyMap<string, Place>
): { readonly relativeCount: number; readonly placeCount: number } {
  const relativeCount =
    immediateFamily.parents.length +
    immediateFamily.spouses.length +
    immediateFamily.children.length +
    (immediateFamily.livingParentCount ?? 0) +
    immediateFamily.livingSpouseCount +
    immediateFamily.livingChildCount;
  let placeCount = 0;
  for (const span of residenceSpans) {
    if (placesById.has(span.place_id)) {
      placeCount += 1;
    }
  }
  return { relativeCount, placeCount };
}

export function formatFamilyResidenceSummary(relativeCount: number, placeCount: number): string {
  const parts: string[] = [];
  if (relativeCount > 0) {
    parts.push(`${relativeCount} ${relativeCount === 1 ? 'relative' : 'relatives'}`);
  }
  if (placeCount > 0) {
    parts.push(`${placeCount} ${placeCount === 1 ? 'place' : 'places'}`);
  }
  return parts.join(' · ');
}

function formatImmediateFamilyYears(rel: ImmediateFamilyEntry): string {
  if (rel.isLiving && rel.years !== 'Living') {
    return `${rel.years}, living`;
  }
  return rel.years;
}

function formatResidenceSpanRange(span: ResidenceSpan): string {
  if (!span.start_year || !span.end_year) {
    return 'Undated';
  }
  return span.start_year === span.end_year ? String(span.start_year) : `${span.start_year}–${span.end_year}`;
}

export const PersonHeaderPortrait: React.FC<{
  readonly fullName: string;
  readonly effectivePortraitUrl: string | null;
  readonly baseUrl?: string | undefined;
  readonly onOpenPortraitLightbox: () => void;
}> = ({ fullName, effectivePortraitUrl, baseUrl, onOpenPortraitLightbox }) => {
  if (!effectivePortraitUrl) {
    return (
      <span className={cx(personStyles, 'person-portrait-slot')}>
        <PersonPortrait name={fullName} src={null} variant="print" size="lg" />
      </span>
    );
  }
  return (
    <button
      type="button"
      className={cx(personStyles, 'person-portrait-btn')}
      onClick={onOpenPortraitLightbox}
      title="Click to zoom archival portrait"
    >
      <PersonPortrait
        name={fullName}
        src={effectivePortraitUrl}
        baseUrl={baseUrl}
        alt={`Archival portrait of ${fullName}`}
        variant="print"
        size="lg"
        loading="eager"
        fetchPriority="high"
        decorative={false}
      />
    </button>
  );
};

interface ResolvedPronunciation extends Pronunciation {
  readonly coverage?: 'full' | 'partial' | 'surname';
  readonly matchedPart?: string;
}

export const PersonHeaderPronunciation: React.FC<{
  readonly person: Person;
  readonly effectivePronunciation: ResolvedPronunciation | null;
  readonly canEdit: boolean;
  readonly baseUrl?: string | undefined;
  readonly onEditPronunciation: () => void;
}> = ({ person, effectivePronunciation, canEdit, baseUrl, onEditPronunciation }) => {
  if (person.is_living || person.full_name === 'Living') {
    return null;
  }
  if (!effectivePronunciation && !canEdit) {
    return null;
  }
  const badgeLabel = effectivePronunciation
    ? effectivePronunciation.coverage === 'full'
      ? person.full_name
      : effectivePronunciation.matchedPart || person.surname || person.full_name
    : person.full_name;

  return (
    <div className={'person-pronunciation-row'}>
      {effectivePronunciation ? (
        <>
          <PronunciationBadge
            pronunciation={effectivePronunciation}
            label={badgeLabel}
            coverage={effectivePronunciation.coverage}
            matchedPart={effectivePronunciation.matchedPart}
            baseUrl={baseUrl}
          />
          {canEdit && (
            <button
              type="button"
              className={'pronunciation-edit-link print-hide'}
              onClick={onEditPronunciation}
              aria-label={`Edit pronunciation for ${person.full_name}`}
            >
              {KINLOOM_VOCABULARY.person.editPronunciation}
            </button>
          )}
        </>
      ) : (
        <button type="button" className={'pronunciation-edit-link print-hide'} onClick={onEditPronunciation}>
          {KINLOOM_VOCABULARY.person.addPronunciation}
        </button>
      )}
    </div>
  );
};

export const PersonHeaderCompletenessAndCitation: React.FC<{
  readonly completeness: PersonCompletenessSummary | null;
  readonly hasPrimarySource?: boolean | undefined;
}> = ({ completeness, hasPrimarySource }) => {
  const showUnverifiedCitation = hasPrimarySource === false;
  const showFallbackCitation = !completeness && hasPrimarySource !== undefined && !showUnverifiedCitation;

  return (
    <>
      {completeness ? (
        <span
          className={cx(personStyles, `person-completeness-chip tier-${completeness.tier}`)}
          title={completeness.inviteCopy ?? 'Well-documented archival profile'}
        >
          <svg
            width="24"
            height="8"
            viewBox="0 0 24 8"
            fill="none"
            aria-hidden="true"
            className={cx(personStyles, 'person-completeness-pips')}
          >
            {COMPLETENESS_PIPS.map((pip) => (
              <circle
                key={pip.id}
                cx={pip.cx}
                cy="4"
                r="2.5"
                fill={pip.threshold < completeness.pipCount ? 'currentColor' : 'none'}
                stroke="currentColor"
                strokeWidth="1.2"
              />
            ))}
          </svg>
          <span className={cx(personStyles, 'visually-hidden')}>
            {KINLOOM_VOCABULARY.stewardship.completenessPrefix}:{' '}
          </span>
          <span>{completeness.label}</span>
        </span>
      ) : null}
      {showUnverifiedCitation ? <CitationBadge hasPrimarySource={false} /> : null}
      {showFallbackCitation ? <CitationBadge hasPrimarySource={hasPrimarySource} /> : null}
    </>
  );
};

interface PersonHeaderFamilyRowProps {
  readonly label: string;
  readonly entries: readonly ImmediateFamilyEntry[];
  readonly livingCount: number;
  readonly livingSingular: string;
  readonly livingPlural: string;
  readonly livingPrefix?: string;
  readonly canEdit: boolean;
  readonly addLabel: string;
  readonly onAdd: () => void;
}

const PersonHeaderFamilyRow: React.FC<PersonHeaderFamilyRowProps> = ({
  label,
  entries,
  livingCount,
  livingSingular,
  livingPlural,
  livingPrefix = '',
  canEdit,
  addLabel,
  onAdd,
}) => {
  if (entries.length === 0 && livingCount === 0 && !canEdit) {
    return null;
  }
  return (
    <div className={cx(personStyles, 'person-family-row')}>
      <span className={cx(personStyles, 'person-family-label')}>{label}</span>
      <div className={cx(personStyles, 'person-family-chips')}>
        {entries.map((rel) => (
          <Link
            key={rel.id}
            to={`/person/${rel.slug}`}
            className={cx(personStyles, rel.isLiving ? 'person-family-chip is-living' : 'person-family-chip')}
          >
            {rel.name} <span>({formatImmediateFamilyYears(rel)})</span>
          </Link>
        ))}
        {livingCount > 0 && (
          <span className={cx(personStyles, 'person-family-chip is-redacted')}>
            {livingPrefix}
            {livingCount} living {livingCount === 1 ? livingSingular : livingPlural} (redacted)
          </span>
        )}
        {canEdit && (
          <button
            type="button"
            className={cx(personStyles, 'person-family-add-btn print-hide')}
            onClick={onAdd}
          >
            {addLabel}
          </button>
        )}
      </div>
    </div>
  );
};

export const PersonHeaderFamilyStrip: React.FC<{
  readonly person: Person;
  readonly canEdit: boolean;
  readonly immediateFamily: ImmediateFamilySummary;
  readonly onOpenRelativeModal: (ctx: RelativeCreateContext) => void;
}> = ({ person, canEdit, immediateFamily, onOpenRelativeModal }) => {
  if (!hasFamilyStripContent(canEdit, immediateFamily)) {
    return null;
  }
  const spouseLabel =
    immediateFamily.spouses.length + immediateFamily.livingSpouseCount > 1 ? 'Spouses' : 'Spouse';

  return (
    <div
      className={cx(personStyles, 'person-family-strip')}
      role="region"
      aria-label="Immediate family connections"
    >
      <PersonHeaderFamilyRow
        label="Parents"
        entries={immediateFamily.parents}
        livingCount={immediateFamily.livingParentCount ?? 0}
        livingSingular="parent"
        livingPlural="parents"
        canEdit={canEdit}
        addLabel="+ Add parent"
        onAdd={() => {
          onOpenRelativeModal({
            anchorPersonId: person.id,
            anchorPersonName: person.full_name,
            relation: 'parent',
          });
        }}
      />
      <PersonHeaderFamilyRow
        label={spouseLabel}
        entries={immediateFamily.spouses}
        livingCount={immediateFamily.livingSpouseCount}
        livingSingular="spouse"
        livingPlural="spouses"
        canEdit={canEdit}
        addLabel="+ Add spouse"
        onAdd={() => {
          onOpenRelativeModal({
            anchorPersonId: person.id,
            anchorPersonName: person.full_name,
            relation: 'spouse',
          });
        }}
      />
      <PersonHeaderFamilyRow
        label="Children"
        entries={immediateFamily.children}
        livingCount={immediateFamily.livingChildCount}
        livingSingular="child"
        livingPlural="children"
        livingPrefix="+"
        canEdit={canEdit}
        addLabel="+ Add child"
        onAdd={() => {
          onOpenRelativeModal({
            anchorPersonId: person.id,
            anchorPersonName: person.full_name,
            relation: 'child',
          });
        }}
      />
    </div>
  );
};

export const PersonHeaderResidenceStrip: React.FC<{
  readonly residenceSpans: readonly ResidenceSpan[];
  readonly placesById: ReadonlyMap<string, Place>;
}> = ({ residenceSpans, placesById }) => {
  if (!hasResidenceStripContent(residenceSpans, placesById)) {
    return null;
  }
  return (
    <div
      className={cx(personStyles, 'person-family-strip')}
      role="region"
      aria-label="Documented residence spans"
    >
      <div className={cx(personStyles, 'person-family-row')}>
        <span className={cx(personStyles, 'person-family-label')}>Residences</span>
        <div className={cx(personStyles, 'person-family-chips')}>
          {residenceSpans.map((span) => {
            const pl = placesById.get(span.place_id);
            if (!pl) {
              return null;
            }
            const range = formatResidenceSpanRange(span);
            return (
              <Link
                key={span.id}
                to={`/place/${pl.slug}`}
                className={cx(personStyles, 'person-family-chip')}
                title={`${pl.full_name} (${range} · ${span.confidence_tier})`}
              >
                {pl.name}{' '}
                <span>
                  ({range}
                  {span.confidence_tier === 'Possible' ? ' · approx.' : ''})
                </span>
              </Link>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export const PersonHeaderSecondaryNotes: React.FC<{
  readonly altNames: readonly string[];
  readonly namesakes: readonly Person[];
}> = ({ altNames, namesakes }) => {
  if (altNames.length === 0 && namesakes.length === 0) {
    return null;
  }
  return (
    <div className={cx(personStyles, 'person-secondary-notes')}>
      {altNames.length > 0 && (
        <div className={cx(personStyles, 'person-alt-names')}>
          {KINLOOM_VOCABULARY.person.alsoRecordedAs} {altNames.join(', ')}
        </div>
      )}
      {namesakes.length > 0 && (
        <div className={cx(personStyles, 'person-alt-names')} data-testid="person-namesakes-strip">
          Same name in archive:{' '}
          {namesakes.map((other, idx) => (
            <span key={other.id}>
              {idx > 0 ? ' · ' : ''}
              <Link to={`/person/${other.slug}`} className={cx(personStyles, 'person-namesake-link')}>
                {formatNamesakeLabel(other)}
              </Link>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export const PersonHeaderFamilyResidenceDisclosure: React.FC<{
  readonly person: Person;
  readonly canEdit: boolean;
  readonly immediateFamily: ImmediateFamilySummary;
  readonly residenceSpans: readonly ResidenceSpan[];
  readonly placesById: ReadonlyMap<string, Place>;
  readonly namesakes: readonly Person[];
  readonly hasBothStrips: boolean;
  readonly onOpenRelativeModal: (ctx: RelativeCreateContext) => void;
}> = ({
  person,
  canEdit,
  immediateFamily,
  residenceSpans,
  placesById,
  namesakes,
  hasBothStrips,
  onOpenRelativeModal,
}) => {
  const { relativeCount, placeCount } = computeFamilyResidenceCounts(
    immediateFamily,
    residenceSpans,
    placesById
  );
  const summaryText = formatFamilyResidenceSummary(relativeCount, placeCount);
  const disclosurePanelId = useId();

  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() => isCompactHeaderViewport());
  const [toggleState, setToggleState] = useState<{
    readonly personId: string;
    readonly expanded: boolean | null;
  }>({ personId: person.id, expanded: null });

  if (toggleState.personId !== person.id) {
    setToggleState({ personId: person.id, expanded: null });
  }

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(COMPACT_HEADER_MEDIA_QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      setIsCompactViewport(event.matches);
    };
    mql.addEventListener('change', handleChange);
    return () => {
      mql.removeEventListener('change', handleChange);
    };
  }, []);

  const isExpanded =
    toggleState.personId === person.id && toggleState.expanded !== null
      ? toggleState.expanded
      : !isCompactViewport;

  return (
    <div className={cx(personStyles, 'person-family-disclosure')}>
      <button
        type="button"
        className={cx(
          personStyles,
          `person-family-disclosure-toggle print-hide${isExpanded ? ' is-open' : ''}`
        )}
        aria-expanded={isExpanded}
        aria-controls={disclosurePanelId}
        onClick={() => {
          setToggleState({ personId: person.id, expanded: !isExpanded });
        }}
      >
        <span className={cx(personStyles, 'person-family-disclosure-title')}>Family &amp; Residences</span>
        <span className={cx(personStyles, 'person-family-disclosure-meta')}>
          {summaryText && (
            <>
              <span className={cx(personStyles, 'visually-hidden')}> · </span>
              <span className={cx(personStyles, 'person-family-disclosure-summary')}>{summaryText}</span>
            </>
          )}
          <span className={cx(personStyles, 'person-family-disclosure-chevron')} aria-hidden="true">
            {isExpanded ? '▾' : '▸'}
          </span>
        </span>
      </button>

      <div
        id={disclosurePanelId}
        className={cx(
          personStyles,
          `person-family-disclosure-panel${isExpanded ? '' : ' is-collapsed-screen'}${hasBothStrips ? ' has-two-columns' : ''}`
        )}
      >
        <PersonHeaderFamilyStrip
          person={person}
          canEdit={canEdit}
          immediateFamily={immediateFamily}
          onOpenRelativeModal={onOpenRelativeModal}
        />

        <PersonHeaderResidenceStrip residenceSpans={residenceSpans} placesById={placesById} />

        <PersonHeaderSecondaryNotes altNames={person.alt_names} namesakes={namesakes} />
      </div>
    </div>
  );
};
