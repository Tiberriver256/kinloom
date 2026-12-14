import type { Person, PersonCompletenessSummary, Place, Pronunciation, ResidenceSpan } from '@kinloom/core';
import { resolvePersonPronunciation } from '@kinloom/core';
import type React from 'react';
import { Link } from 'react-router-dom';
import atomStyles from '../../components/Atoms.module.css';
import { SharePageButton } from '../../components/SharePageButton.js';
import type { RelativeCreateContext } from '../../components/wiki/CreateEntityModal.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { resolvePersonPortraitUrl } from '../../lib/personPortrait.js';
import { isRedactedLivingPlaceholder } from '../../lib/tree/types.js';
import controlStyles from '../../styles/Controls.module.css';
import personStyles from '../PersonPage.module.css';
import {
  hasFamilyStripContent,
  hasResidenceStripContent,
  PersonHeaderCompletenessAndCitation,
  PersonHeaderFamilyResidenceDisclosure,
  PersonHeaderPortrait,
  PersonHeaderPronunciation,
  PersonHeaderSecondaryNotes,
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
  readonly showShareButton?: boolean;
  readonly shareButtonMobileOnly?: boolean;
  readonly pronunciations: Readonly<Record<string, Pronunciation>>;
  readonly immediateFamily: ImmediateFamilySummary;
  readonly residenceSpans: readonly ResidenceSpan[];
  readonly placesById: ReadonlyMap<string, Place>;
  readonly namesakes?: readonly Person[];
  readonly onOpenPortraitLightbox: () => void;
  readonly onEditPronunciation: () => void;
  readonly onExportGedcom?: () => void;
  readonly onOpenWallPrint?: () => void;
  readonly onOpenRelativeModal: (ctx: RelativeCreateContext) => void;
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

const EMPTY_NAMESAKES: readonly Person[] = [];

const PersonHeaderActions: React.FC<{
  readonly person: Person;
  readonly isRedactedPerson: boolean;
  readonly routePlaceCount: number;
  readonly showShareButton: boolean;
  readonly shareButtonMobileOnly: boolean;
  readonly onOpenWallPrint?: (() => void) | undefined;
}> = ({
  person,
  isRedactedPerson,
  routePlaceCount,
  showShareButton,
  shareButtonMobileOnly,
  onOpenWallPrint,
}) => {
  const showWallPrint = !person.is_living && !isRedactedPerson && Boolean(onOpenWallPrint);

  return (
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
      {showWallPrint && (
        <button type="button" className={cx(atomStyles, 'ink-link-btn')} onClick={onOpenWallPrint}>
          Wall Print
        </button>
      )}
      {showShareButton && (
        <SharePageButton
          pageTitle={person.full_name}
          isLiving={person.is_living || isRedactedPerson}
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            shareButtonMobileOnly ? cx(personStyles, 'person-header-share-mobile-only') : ''
          )}
        />
      )}
    </div>
  );
};

export const PersonProfileHeader: React.FC<PersonProfileHeaderProps> = ({
  person,
  portraitUrl,
  baseUrl,
  branchLabel,
  completeness = null,
  routePlaceCount,
  canEdit,
  showShareButton = false,
  shareButtonMobileOnly = false,
  pronunciations,
  immediateFamily,
  residenceSpans,
  placesById,
  namesakes = EMPTY_NAMESAKES,
  onOpenPortraitLightbox,
  onEditPronunciation,
  onOpenWallPrint,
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

  const hasFamily = hasFamilyStripContent(canEdit, immediateFamily);
  const hasResidences = hasResidenceStripContent(residenceSpans, placesById);
  const showDisclosure = hasFamily || hasResidences;

  return (
    <header className={cx(personStyles, 'person-header')}>
      <div className={cx(personStyles, 'person-header-utility-row print-hide')}>
        <nav className={cx(personStyles, 'person-breadcrumb')} aria-label="Breadcrumb">
          <Link to="/">People</Link>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{person.full_name}</span>
        </nav>
        <PersonHeaderActions
          person={person}
          isRedactedPerson={isRedactedPerson}
          routePlaceCount={routePlaceCount}
          showShareButton={showShareButton}
          shareButtonMobileOnly={shareButtonMobileOnly}
          onOpenWallPrint={onOpenWallPrint}
        />
      </div>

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
          {!showDisclosure && (
            <PersonHeaderSecondaryNotes altNames={person.alt_names} namesakes={namesakes} />
          )}
        </div>
      </div>

      {showDisclosure && (
        <PersonHeaderFamilyResidenceDisclosure
          person={person}
          canEdit={canEdit}
          immediateFamily={immediateFamily}
          residenceSpans={residenceSpans}
          placesById={placesById}
          namesakes={namesakes}
          hasBothStrips={hasFamily && hasResidences}
          onOpenRelativeModal={onOpenRelativeModal}
        />
      )}
    </header>
  );
};
