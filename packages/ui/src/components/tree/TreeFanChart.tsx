import type { KinshipEdge, Person } from '@kinloom/core';
import type React from 'react';
import { useMemo, useState } from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import { buildFanChartModel, FAN_DEFAULT_GENERATIONS, type FanWedge } from '../../lib/tree/fanChartLayout.js';
import { formatCardLifespan } from '../../lib/tree/types.js';
import fanStyles from './TreeFanChart.module.css';

const DEPTH_CHOICES = [3, 4, 5] as const;

export interface TreeFanChartProps {
  readonly people: readonly Person[];
  readonly kinship: readonly KinshipEdge[];
  readonly focalPersonId: string | null;
  readonly selectedPersonId: string | null;
  readonly kinshipPathIds?: ReadonlySet<string> | null | undefined;
  readonly familyLabel: string;
  readonly onSelectPerson: (person: Person, fromKeyboard?: boolean) => void;
  readonly onChangeFocalPerson: (person: Person) => void;
}

function splitHubNameLines(fullName: string): readonly [string, string | null] {
  const trimmed = fullName.trim();
  if (trimmed.length <= 16) {
    return [trimmed, null];
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length < 2) {
    return [`${trimmed.slice(0, 15)}…`, null];
  }
  const mid = Math.ceil(parts.length / 2);
  const first = parts.slice(0, mid).join(' ');
  const second = parts.slice(mid).join(' ');
  return [
    first.length > 17 ? `${first.slice(0, 16)}…` : first,
    second.length > 17 ? `${second.slice(0, 16)}…` : second,
  ];
}

export const TreeFanChart: React.FC<TreeFanChartProps> = ({
  people,
  kinship,
  focalPersonId,
  selectedPersonId,
  kinshipPathIds = null,
  familyLabel,
  onSelectPerson,
  onChangeFocalPerson,
}) => {
  const [maxGenerations, setMaxGenerations] = useState<number>(() =>
    typeof window !== 'undefined' && window.innerWidth <= 767 ? 3 : FAN_DEFAULT_GENERATIONS
  );
  const [hoveredPathIds, setHoveredPathIds] = useState<ReadonlySet<string> | null>(null);

  const fanModel = useMemo(
    () =>
      buildFanChartModel({
        people,
        kinship,
        focalPersonId,
        maxGenerations,
      }),
    [people, kinship, focalPersonId, maxGenerations]
  );

  const focalPerson = fanModel.focalPerson;
  if (!focalPerson) {
    return null;
  }

  const [hubLine1, hubLine2] = splitHubNameLines(focalPerson.full_name);
  const hubDates = formatCardLifespan(focalPerson);
  const { minX, minY, width, height } = fanModel.viewBox;

  const handleWedgeKeyDown = (e: React.KeyboardEvent<SVGGElement>, wedge: FanWedge): void => {
    if (!wedge.person) {
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectPerson(wedge.person, true);
    }
  };

  const subtitle =
    fanModel.documentedAncestorCount > 0
      ? `${fanModel.documentedAncestorCount} documented ${fanModel.documentedAncestorCount === 1 ? 'ancestor' : 'ancestors'} across ${fanModel.populatedDepth} ${fanModel.populatedDepth === 1 ? 'generation' : 'generations'}`
      : 'No parents recorded yet for this person. Pick another relative above or choose a spouse or child below.';

  return (
    <section
      className={cx(fanStyles, 'fan-chart-shell')}
      aria-label={`${familyLabel} ancestor fan chart centered on ${focalPerson.full_name}`}
    >
      <div className={cx(fanStyles, 'fan-chart-header')}>
        <div className={cx(fanStyles, 'fan-chart-heading-group')}>
          <h2 className={cx(fanStyles, 'fan-chart-title')}>Ancestors of {focalPerson.full_name}</h2>
          <p className={cx(fanStyles, 'fan-chart-subtitle')}>{subtitle}</p>
        </div>

        <div
          className={cx(fanStyles, 'fan-chart-depth-group')}
          role="group"
          aria-label="Fan chart generations"
        >
          <span className={cx(fanStyles, 'fan-chart-depth-label')}>Rings</span>
          {DEPTH_CHOICES.map((depth) => (
            <button
              key={depth}
              type="button"
              className={cx(fanStyles, `fan-chart-depth-btn${maxGenerations === depth ? ' active' : ''}`)}
              aria-pressed={maxGenerations === depth}
              onClick={() => {
                setMaxGenerations(depth);
              }}
            >
              {depth}
            </button>
          ))}
        </div>
      </div>

      <div className={cx(fanStyles, 'fan-chart-stage')}>
        <svg
          className={cx(fanStyles, 'fan-chart-svg')}
          viewBox={`${minX} ${minY} ${width} ${height}`}
          role="group"
          aria-label={`Fan chart radiating from ${focalPerson.full_name}`}
        >
          <g>
            {fanModel.wedges.map((wedge) => {
              const person = wedge.person;
              const isSelected = Boolean(person && selectedPersonId === person.id);
              const activePathIds = hoveredPathIds ?? kinshipPathIds;
              const isLit = Boolean(person && activePathIds?.has(person.id));
              const isDimmed = Boolean(activePathIds && (!person || !activePathIds.has(person.id)));
              const wedgeClass = [
                'fan-wedge',
                person ? `fan-wedge-${wedge.quadrant}` : 'fan-wedge-empty',
                isSelected ? 'is-selected' : '',
                isLit ? 'is-path-lit' : '',
                isDimmed ? 'is-dimmed' : '',
              ]
                .filter(Boolean)
                .join(' ');

              if (!person) {
                return (
                  <g key={wedge.ahnentafel} className={cx(fanStyles, wedgeClass)}>
                    <path d={wedge.pathD} className={cx(fanStyles, 'fan-wedge-path')} />
                  </g>
                );
              }

              const hasSecondLine = Boolean(wedge.secondaryName);
              const hasDates = wedge.lifespanLabel.length > 0;
              const nameDy = hasSecondLine ? -7 : hasDates ? -4 : 3;

              return (
                <g
                  key={wedge.ahnentafel}
                  className={cx(fanStyles, wedgeClass)}
                  role="button"
                  tabIndex={0}
                  aria-label={`${person.full_name}, ${formatCardLifespan(person)}, generation ${wedge.gen} ancestor`}
                  onClick={() => {
                    onSelectPerson(person, false);
                  }}
                  onDoubleClick={() => {
                    onChangeFocalPerson(person);
                  }}
                  onKeyDown={(e) => {
                    handleWedgeKeyDown(e, wedge);
                  }}
                  onMouseEnter={() => {
                    setHoveredPathIds(new Set(wedge.ancestorPathIds));
                  }}
                  onMouseLeave={() => {
                    setHoveredPathIds(null);
                  }}
                >
                  <title>
                    {person.full_name} ({formatCardLifespan(person)})
                  </title>
                  <path d={wedge.pathD} className={cx(fanStyles, 'fan-wedge-path')} />
                  <g
                    transform={`translate(${wedge.labelX}, ${wedge.labelY}) rotate(${wedge.labelRotationDeg})`}
                  >
                    <text
                      className={cx(fanStyles, 'fan-wedge-name')}
                      textAnchor="middle"
                      fontSize={wedge.fontSize}
                      y={nameDy}
                    >
                      {wedge.displayName}
                    </text>
                    {wedge.secondaryName && (
                      <text
                        className={cx(fanStyles, 'fan-wedge-name')}
                        textAnchor="middle"
                        fontSize={wedge.fontSize}
                        y={5}
                      >
                        {wedge.secondaryName}
                      </text>
                    )}
                    {hasDates && (
                      <text
                        className={cx(fanStyles, 'fan-wedge-dates')}
                        textAnchor="middle"
                        fontSize={Math.max(8.5, wedge.fontSize - 2.5)}
                        y={hasSecondLine ? 17 : 10}
                      >
                        {wedge.lifespanLabel}
                      </text>
                    )}
                  </g>
                </g>
              );
            })}
          </g>

          <g
            className={cx(fanStyles, 'fan-hub-group')}
            role="button"
            tabIndex={0}
            aria-label={buildAccessibleName('Center', `Focal person: ${focalPerson.full_name}, ${hubDates}`)}
            onClick={() => {
              onSelectPerson(focalPerson, false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectPerson(focalPerson, true);
              }
            }}
          >
            <title>
              {focalPerson.full_name} ({hubDates})
            </title>
            <circle cx={0} cy={0} r={82} className={cx(fanStyles, 'fan-hub-circle')} />
            <text className={cx(fanStyles, 'fan-hub-eyebrow')} textAnchor="middle" y={-24}>
              Center
            </text>
            <text className={cx(fanStyles, 'fan-hub-name')} textAnchor="middle" y={hubLine2 ? -4 : 2}>
              {hubLine1}
            </text>
            {hubLine2 && (
              <text className={cx(fanStyles, 'fan-hub-name')} textAnchor="middle" y={13}>
                {hubLine2}
              </text>
            )}
            <text className={cx(fanStyles, 'fan-hub-dates')} textAnchor="middle" y={hubLine2 ? 31 : 22}>
              {hubDates}
            </text>
          </g>
        </svg>
      </div>

      {(fanModel.spouses.length > 0 || fanModel.children.length > 0) && (
        <div className={cx(fanStyles, 'fan-family-strip')}>
          {fanModel.spouses.length > 0 && (
            <div className={cx(fanStyles, 'fan-family-row')}>
              <span className={cx(fanStyles, 'fan-family-label')}>
                {fanModel.spouses.length === 1 ? 'Spouse' : 'Spouses'}
              </span>
              <div className={cx(fanStyles, 'fan-family-chips')}>
                {fanModel.spouses.map((spouse) => (
                  <button
                    key={spouse.id}
                    type="button"
                    className={cx(fanStyles, 'fan-family-chip')}
                    onClick={() => {
                      onChangeFocalPerson(spouse);
                    }}
                  >
                    <span className={cx(fanStyles, 'fan-family-chip-name')}>{spouse.full_name}</span>
                    <span className={cx(fanStyles, 'fan-family-chip-dates')}>
                      {formatCardLifespan(spouse)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {fanModel.children.length > 0 && (
            <div className={cx(fanStyles, 'fan-family-row')}>
              <span className={cx(fanStyles, 'fan-family-label')}>Children ({fanModel.children.length})</span>
              <div className={cx(fanStyles, 'fan-family-chips')}>
                {fanModel.children.map((child) => (
                  <button
                    key={child.id}
                    type="button"
                    className={cx(fanStyles, 'fan-family-chip')}
                    onClick={() => {
                      onChangeFocalPerson(child);
                    }}
                  >
                    <span className={cx(fanStyles, 'fan-family-chip-name')}>{child.full_name}</span>
                    <span className={cx(fanStyles, 'fan-family-chip-dates')}>
                      {formatCardLifespan(child)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <p className={cx(fanStyles, 'fan-chart-hint')}>
        Select any ancestor to inspect details, then choose Center fan here in the details drawer.
      </p>
    </section>
  );
};
