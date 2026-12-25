import type { Person, PersonCompletenessSummary, Place, Pronunciation, ResidenceSpan } from '@kinloom/core';
import { formatEdtfDisplay, resolvePersonPronunciation } from '@kinloom/core';
import type React from 'react';
import { useCallback, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import atomStyles from '../../components/Atoms.module.css';
import type { RelativeCreateContext } from '../../components/wiki/CreateEntityModal.js';
import { cx } from '../../lib/cx.js';
import { resolvePersonPortraitUrl } from '../../lib/personPortrait.js';
import { isRedactedLivingPlaceholder } from '../../lib/tree/types.js';
import personStyles from '../PersonPage.module.css';
import { PersonExploreSheet, PersonPronunciationPopover } from './PersonHeaderSheets.js';
import {
  hasFamilyStripContent,
  hasResidenceStripContent,
  PersonHeaderCompletenessAndCitation,
  PersonHeaderFamilyResidenceDisclosure,
  PersonHeaderPortrait,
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
  readonly pronunciations: Readonly<Record<string, Pronunciation>>;
  readonly immediateFamily: ImmediateFamilySummary;
  readonly residenceSpans: readonly ResidenceSpan[];
  readonly placesById: ReadonlyMap<string, Place>;
  readonly namesakes?: readonly Person[];
  readonly actionControls?: React.ReactNode;
  readonly onOpenPortraitLightbox: () => void;
  readonly onEditPronunciation: () => void;
  readonly onExportGedcom?: () => void;
  readonly onOpenWallPrint?: () => void;
  readonly onOpenRelativeModal: (ctx: RelativeCreateContext) => void;
}

function resolveQualifierPrefix(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) {
    return '';
  }
  const lastCode = trimmed.charCodeAt(trimmed.length - 1);
  if (lastCode === 126 || lastCode === 37) {
    return 'c. ';
  }
  if (lastCode === 63) {
    return 'est. ';
  }
  return '';
}

function formatLifespanEndpoint(raw?: string | null): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    return '?';
  }
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx !== -1 && trimmed.indexOf('/', slashIdx + 1) === -1) {
    const left = trimmed.slice(0, slashIdx).trim();
    const right = trimmed.slice(slashIdx + 1).trim();
    const leftOpen = !left || left === '..';
    const rightOpen = !right || right === '..';
    if (!leftOpen && !rightOpen && (left.includes('-') || right.includes('-'))) {
      const leftYear = /^(\d{4})/.exec(left)?.[1];
      const rightYear = /^(\d{4})/.exec(right)?.[1];
      if (leftYear && rightYear) {
        if (leftYear !== rightYear) {
          return `${resolveQualifierPrefix(left)}${leftYear}–${rightYear}`;
        }
        const leftDisplay = formatEdtfDisplay(left);
        const rightDisplay = formatEdtfDisplay(right);
        const compactLeft = leftDisplay.endsWith(`, ${leftYear}`)
          ? leftDisplay.slice(0, -(leftYear.length + 2))
          : leftDisplay.endsWith(` ${leftYear}`)
            ? leftDisplay.slice(0, -(leftYear.length + 1))
            : leftDisplay;
        return `${compactLeft}–${rightDisplay}`;
      }
    }
  }
  const formatted = formatEdtfDisplay(trimmed);
  return formatted === 'Undated' ? '?' : formatted;
}

export function formatPersonHeaderLifespan(birthEdtf?: string | null, deathEdtf?: string | null): string {
  const birth = formatLifespanEndpoint(birthEdtf);
  const death = formatLifespanEndpoint(deathEdtf);
  const hasCompoundToken =
    birth.includes('-') ||
    death.includes('-') ||
    birth.includes('–') ||
    death.includes('–') ||
    birth.includes(' ') ||
    death.includes(' ');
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
  readonly showWallPrint: boolean;
  readonly onOpenWallPrint?: (() => void) | undefined;
}> = ({ person, isRedactedPerson, routePlaceCount, showWallPrint, onOpenWallPrint }) => (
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
  </div>
);

interface PersonHeaderDatesMetaProps {
  readonly person: Person;
  readonly isRedactedPerson: boolean;
  readonly branchLabel: string | null;
  readonly completeness: PersonCompletenessSummary | null;
}

const PersonHeaderDatesMeta: React.FC<PersonHeaderDatesMetaProps> = ({
  person,
  isRedactedPerson,
  branchLabel,
  completeness,
}) => {
  const hasMetaBadge = Boolean(
    completeness || person.has_primary_source === false || person.has_primary_source !== undefined
  );
  return (
    <div className={cx(personStyles, 'person-header-dates')}>
      <span className={cx(personStyles, 'person-lifespan')}>
        {resolveHeaderLifespanText(person, isRedactedPerson)}
      </span>
      {(branchLabel || hasMetaBadge) && (
        <span className={cx(personStyles, 'person-header-meta-line')}>
          {branchLabel && <span className={cx(personStyles, 'person-branch-badge')}>{branchLabel}</span>}
          {branchLabel && hasMetaBadge && (
            <span className={cx(personStyles, 'person-header-meta-dot')} aria-hidden="true">
              ·
            </span>
          )}
          <PersonHeaderCompletenessAndCitation
            completeness={completeness}
            hasPrimarySource={person.has_primary_source}
          />
        </span>
      )}
    </div>
  );
};

interface PersonExploreTriggerProps {
  readonly fullName: string;
  readonly exploreOpen: boolean;
  readonly exploreSheetId: string;
  readonly exploreTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onToggleExplore: () => void;
}

const PersonExploreTrigger: React.FC<PersonExploreTriggerProps> = ({
  fullName,
  exploreOpen,
  exploreSheetId,
  exploreTriggerRef,
  onToggleExplore,
}) => (
  <button
    ref={exploreTriggerRef}
    type="button"
    className={cx(personStyles, 'person-explore-trigger')}
    aria-label={`Explore ${fullName}`}
    aria-expanded={exploreOpen}
    aria-controls={exploreSheetId}
    title="Explore"
    onClick={onToggleExplore}
  >
    <span className={cx(personStyles, 'person-explore-trigger-cap')}>
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9.5" />
        <polygon points="15.8 8.2 13.7 13.7 8.2 15.8 10.3 10.3 15.8 8.2" />
      </svg>
    </span>
  </button>
);

interface PersonSpeakerInlineButtonProps {
  readonly fullName: string;
  readonly hasPronunciation: boolean;
  readonly pronOpen: boolean;
  readonly pronPanelId: string;
  readonly pronTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onToggle: () => void;
}

const PersonSpeakerInlineButton: React.FC<PersonSpeakerInlineButtonProps> = ({
  fullName,
  hasPronunciation,
  pronOpen,
  pronPanelId,
  pronTriggerRef,
  onToggle,
}) => (
  <button
    ref={pronTriggerRef}
    type="button"
    className={cx(personStyles, 'person-speaker-inline-btn print-hide')}
    aria-label={hasPronunciation ? `Pronunciation for ${fullName}` : `Add pronunciation for ${fullName}`}
    aria-expanded={pronOpen}
    aria-controls={pronPanelId}
    onClick={onToggle}
  >
    <span className={cx(personStyles, 'person-speaker-ring')}>
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
        <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
        <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
      </svg>
    </span>
  </button>
);

interface DerivedPersonHeaderState {
  readonly isRedactedPerson: boolean;
  readonly effectivePortraitUrl: string | null;
  readonly effectivePronunciation: ReturnType<typeof resolvePersonPronunciation>;
  readonly printPronunciationText: string | null;
  readonly hasFamily: boolean;
  readonly hasResidences: boolean;
  readonly showDisclosure: boolean;
  readonly showWallPrint: boolean;
  readonly showExploreTrigger: boolean;
  readonly showPronTrigger: boolean;
}

function derivePersonHeaderState(props: PersonProfileHeaderProps): DerivedPersonHeaderState {
  const isRedactedPerson = isRedactedLivingPlaceholder(props.person);
  const effectivePortraitUrl =
    props.portraitUrl !== undefined
      ? props.portraitUrl
      : resolvePersonPortraitUrl(props.person, null, { preferFullResolution: true });
  const isPronunciationEligible = !props.person.is_living && props.person.full_name !== 'Living';
  const effectivePronunciation = isPronunciationEligible
    ? resolvePersonPronunciation(props.person, props.pronunciations)
    : null;
  const printPronunciationText = effectivePronunciation
    ? effectivePronunciation.phonetic || effectivePronunciation.ipa || null
    : null;
  const hasFamily = hasFamilyStripContent(props.canEdit, props.immediateFamily);
  const hasResidences = hasResidenceStripContent(props.residenceSpans, props.placesById);
  return {
    isRedactedPerson,
    effectivePortraitUrl,
    effectivePronunciation,
    printPronunciationText,
    hasFamily,
    hasResidences,
    showDisclosure: hasFamily || hasResidences,
    showWallPrint: !props.person.is_living && !isRedactedPerson && Boolean(props.onOpenWallPrint),
    showExploreTrigger: !isRedactedPerson,
    showPronTrigger: isPronunciationEligible && (Boolean(effectivePronunciation) || props.canEdit),
  };
}

const PersonHeaderNameFlow: React.FC<{
  readonly fullName: string;
  readonly showPronTrigger: boolean;
  readonly hasPronunciation: boolean;
  readonly printPronunciationText: string | null;
  readonly pronOpen: boolean;
  readonly pronPanelId: string;
  readonly pronTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onTogglePron: () => void;
}> = ({
  fullName,
  showPronTrigger,
  hasPronunciation,
  printPronunciationText,
  pronOpen,
  pronPanelId,
  pronTriggerRef,
  onTogglePron,
}) => (
  <div className={cx(personStyles, 'person-header-name-flow')}>
    <h1 className={cx(personStyles, 'person-header-title')}>{fullName}</h1>
    {showPronTrigger && (
      <PersonSpeakerInlineButton
        fullName={fullName}
        hasPronunciation={hasPronunciation}
        pronOpen={pronOpen}
        pronPanelId={pronPanelId}
        pronTriggerRef={pronTriggerRef}
        onToggle={onTogglePron}
      />
    )}
    {printPronunciationText && (
      <span
        className={cx(personStyles, 'person-print-pronunciation')}
        data-testid="person-print-pronunciation"
      >
        ({printPronunciationText})
      </span>
    )}
  </div>
);

export const PersonProfileHeader: React.FC<PersonProfileHeaderProps> = (props) => {
  const {
    person,
    baseUrl,
    branchLabel,
    completeness = null,
    routePlaceCount,
    canEdit,
    immediateFamily,
    residenceSpans,
    placesById,
    namesakes = EMPTY_NAMESAKES,
    actionControls,
    onOpenPortraitLightbox,
    onEditPronunciation,
    onOpenWallPrint,
    onOpenRelativeModal,
  } = props;

  const derived = derivePersonHeaderState(props);

  const [exploreState, setExploreState] = useState<{
    readonly personId: string;
    readonly open: boolean;
  }>({ personId: person.id, open: false });
  const [pronState, setPronState] = useState<{
    readonly personId: string;
    readonly open: boolean;
  }>({ personId: person.id, open: false });

  const exploreOpen = exploreState.personId === person.id ? exploreState.open : false;
  const pronOpen = pronState.personId === person.id ? pronState.open : false;

  const exploreSheetId = useId();
  const pronPanelId = useId();
  const exploreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const pronTriggerRef = useRef<HTMLButtonElement | null>(null);

  const handleCloseExplore = useCallback(() => {
    setExploreState({ personId: person.id, open: false });
  }, [person.id]);

  const handleClosePron = useCallback(() => {
    setPronState({ personId: person.id, open: false });
  }, [person.id]);

  const hasControls = Boolean(
    !derived.isRedactedPerson ||
      routePlaceCount > 1 ||
      derived.showWallPrint ||
      derived.showExploreTrigger ||
      actionControls
  );

  return (
    <header className={cx(personStyles, 'person-header')}>
      <div className={cx(personStyles, 'person-header-top')}>
        <div className={cx(personStyles, 'person-header-identity has-portrait')}>
          <PersonHeaderPortrait
            fullName={person.full_name}
            effectivePortraitUrl={derived.effectivePortraitUrl}
            baseUrl={baseUrl}
            onOpenPortraitLightbox={onOpenPortraitLightbox}
          />
          <PersonHeaderNameFlow
            fullName={person.full_name}
            showPronTrigger={derived.showPronTrigger}
            hasPronunciation={Boolean(derived.effectivePronunciation)}
            printPronunciationText={derived.printPronunciationText}
            pronOpen={pronOpen}
            pronPanelId={pronPanelId}
            pronTriggerRef={pronTriggerRef}
            onTogglePron={() => {
              setPronState({ personId: person.id, open: !pronOpen });
            }}
          />
          {hasControls && (
            <div className={cx(personStyles, 'person-header-controls print-hide')}>
              <PersonHeaderActions
                person={person}
                isRedactedPerson={derived.isRedactedPerson}
                routePlaceCount={routePlaceCount}
                showWallPrint={derived.showWallPrint}
                onOpenWallPrint={onOpenWallPrint}
              />
              {derived.showExploreTrigger && (
                <PersonExploreTrigger
                  fullName={person.full_name}
                  exploreOpen={exploreOpen}
                  exploreSheetId={exploreSheetId}
                  exploreTriggerRef={exploreTriggerRef}
                  onToggleExplore={() => {
                    setExploreState({ personId: person.id, open: !exploreOpen });
                  }}
                />
              )}
              {actionControls}
            </div>
          )}
          <PersonHeaderDatesMeta
            person={person}
            isRedactedPerson={derived.isRedactedPerson}
            branchLabel={branchLabel}
            completeness={completeness}
          />
          {!derived.showDisclosure && (
            <PersonHeaderSecondaryNotes altNames={person.alt_names} namesakes={namesakes} />
          )}
        </div>
      </div>

      {derived.showPronTrigger && (
        <PersonPronunciationPopover
          id={pronPanelId}
          open={pronOpen}
          person={person}
          effectivePronunciation={derived.effectivePronunciation}
          canEdit={canEdit}
          baseUrl={baseUrl}
          triggerRef={pronTriggerRef}
          onClose={handleClosePron}
          onEditPronunciation={onEditPronunciation}
        />
      )}

      {derived.showDisclosure && (
        <PersonHeaderFamilyResidenceDisclosure
          person={person}
          canEdit={canEdit}
          immediateFamily={immediateFamily}
          residenceSpans={residenceSpans}
          placesById={placesById}
          namesakes={namesakes}
          hasBothStrips={derived.hasFamily && derived.hasResidences}
          onOpenRelativeModal={onOpenRelativeModal}
        />
      )}

      {derived.showExploreTrigger && (
        <PersonExploreSheet
          id={exploreSheetId}
          open={exploreOpen}
          person={person}
          routePlaceCount={routePlaceCount}
          showWallPrint={derived.showWallPrint}
          returnFocusRef={exploreTriggerRef}
          onClose={handleCloseExplore}
          onOpenWallPrint={onOpenWallPrint}
        />
      )}
    </header>
  );
};
