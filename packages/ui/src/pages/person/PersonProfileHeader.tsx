import type { Person, PersonCompletenessSummary, Place, Pronunciation, ResidenceSpan } from '@kinloom/core';
import { resolvePersonPronunciation } from '@kinloom/core';
import type React from 'react';
import { Link } from 'react-router-dom';
import atomStyles from '../../components/Atoms.module.css';
import type { RelativeCreateContext } from '../../components/wiki/CreateEntityModal.js';
import { cx } from '../../lib/cx.js';
import { resolvePersonPortraitUrl } from '../../lib/personPortrait.js';
import { isRedactedLivingPlaceholder } from '../../lib/tree/types.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import personStyles from '../PersonPage.module.css';
import {
  PersonHeaderCompletenessAndCitation,
  PersonHeaderFamilyStrip,
  PersonHeaderPortrait,
  PersonHeaderPronunciation,
  PersonHeaderResidenceStrip,
} from './PersonProfileHeaderParts.js';
import { extractBirthYearForLiving, type ImmediateFamilySummary } from './personViewModel.js';

export interface PersonProfileHeaderProps {
  readonly person: Person;
  readonly portraitUrl?: string | null;
  readonly baseUrl?: string;
  readonly branchLabel: string | null;
  readonly completeness?: PersonCompletenessSummary | null;
  readonly routePlaceCount: number;
  readonly canEdit: boolean;
  readonly pronunciations: Readonly<Record<string, Pronunciation>>;
  readonly immediateFamily: ImmediateFamilySummary;
  readonly residenceSpans: readonly ResidenceSpan[];
  readonly placesById: ReadonlyMap<string, Place>;
  readonly namesakes?: readonly Person[];
  readonly onOpenPortraitLightbox: () => void;
  readonly onEditPronunciation: () => void;
  readonly onExportGedcom?: () => void;
  readonly onOpenRelativeModal: (ctx: RelativeCreateContext) => void;
}

function formatCompactYearRange(birthEdtf?: string | null, deathEdtf?: string | null): string {
  const b = birthEdtf?.match(/\d{4}/)?.[0] ?? '?';
  const d = deathEdtf?.match(/\d{4}/)?.[0] ?? '?';
  return `${b}–${d}`;
}

function formatNamesakeLabel(other: Person): string {
  const cleanName = other.full_name.replace(/\s*\(\d{4}(?:[–-]\d{4})?\)\s*$/, '').trim();
  return `${cleanName} (${formatCompactYearRange(other.birth_edtf, other.death_edtf)})`;
}

export function formatPersonHeaderLifespan(birthEdtf?: string | null, deathEdtf?: string | null): string {
  const birth = birthEdtf?.trim() || '?';
  const death = deathEdtf?.trim() || '?';
  const hasCompoundToken =
    birth.includes('-') || death.includes('-') || birth.includes(' ') || death.includes(' ');
  return hasCompoundToken ? `${birth} – ${death}` : `${birth}–${death}`;
}

function resolveHeaderLifespanText(person: Person, isRedactedPerson: boolean): string {
  if (person.is_living) {
    const livingBirthYear = !isRedactedPerson ? extractBirthYearForLiving(person) : null;
    return livingBirthYear !== null ? `b. ${livingBirthYear}, living` : 'Living';
  }
  return formatPersonHeaderLifespan(person.birth_edtf, person.death_edtf);
}

export const PersonProfileHeader: React.FC<PersonProfileHeaderProps> = ({
  person,
  portraitUrl,
  baseUrl,
  branchLabel,
  completeness = null,
  routePlaceCount,
  canEdit,
  pronunciations,
  immediateFamily,
  residenceSpans,
  placesById,
  namesakes = [],
  onOpenPortraitLightbox,
  onEditPronunciation,
  onOpenRelativeModal,
}) => {
  const isRedactedPerson = isRedactedLivingPlaceholder(person);
  const effectivePortraitUrl =
    portraitUrl !== undefined
      ? portraitUrl
      : resolvePersonPortraitUrl(person, null, { preferFullResolution: true });
  const effectivePronunciation =
    !person.is_living && person.full_name !== 'Living'
      ? resolvePersonPronunciation(person, pronunciations)
      : null;

  return (
    <header className={cx(personStyles, 'person-header')}>
      <div className={cx(personStyles, 'person-header-top')}>
        <div className={cx(personStyles, 'person-header-identity has-portrait')}>
          <PersonHeaderPortrait
            fullName={person.full_name}
            effectivePortraitUrl={effectivePortraitUrl}
            baseUrl={baseUrl}
            onOpenPortraitLightbox={onOpenPortraitLightbox}
          />
          <h1 className={cx(personStyles, 'person-header-title')}>{person.full_name}</h1>
          <PersonHeaderPronunciation
            person={person}
            effectivePronunciation={effectivePronunciation}
            canEdit={canEdit}
            baseUrl={baseUrl}
            onEditPronunciation={onEditPronunciation}
          />
          <div className={cx(personStyles, 'person-header-dates')}>
            <span className={cx(personStyles, 'person-lifespan')}>
              {resolveHeaderLifespanText(person, isRedactedPerson)}
            </span>
            {branchLabel && <span className={cx(personStyles, 'person-branch-badge')}>{branchLabel}</span>}
            <PersonHeaderCompletenessAndCitation
              completeness={completeness}
              hasPrimarySource={person.has_primary_source}
            />
          </div>
          {person.alt_names.length > 0 && (
            <div className={cx(personStyles, 'person-alt-names')}>
              {KINLOOM_VOCABULARY.person.alsoRecordedAs} {person.alt_names.join(', ')}
            </div>
          )}
          {namesakes.length > 0 && (
            <div className={cx(personStyles, 'person-alt-names')} data-testid="person-namesakes-strip">
              Same name in archive:{' '}
              {namesakes.map((other, idx) => (
                <span key={other.id}>
                  {idx > 0 ? ' · ' : ''}
                  <Link to={`/person/${other.slug}`}>{formatNamesakeLabel(other)}</Link>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className={cx(personStyles, 'person-header-actions print-hide')}>
          {!isRedactedPerson && (
            <>
              <Link to={`/tree?focus=${person.slug}`} className={cx(atomStyles, 'ink-link-btn')}>
                In Tree
              </Link>
              <Link to={`/kinship?from=${person.slug}`} className={cx(atomStyles, 'ink-link-btn')}>
                Trace Kinship
              </Link>
            </>
          )}
          {routePlaceCount > 1 && (
            <Link to={`/map?person=${person.slug}`} className={cx(atomStyles, 'ink-link-btn')}>
              Their route
            </Link>
          )}
        </div>
      </div>

      <PersonHeaderFamilyStrip
        person={person}
        canEdit={canEdit}
        immediateFamily={immediateFamily}
        onOpenRelativeModal={onOpenRelativeModal}
      />

      <PersonHeaderResidenceStrip residenceSpans={residenceSpans} placesById={placesById} />
    </header>
  );
};
