import type { ArchiveBundle, Place } from '@kinloom/core';
import { triggerTextDownload } from '../../browser/download.js';
import type { ArchiveDataContextValue } from '../../context/ArchiveDataContext.js';
import type { PeopleDirectoryModel, PeopleDirectoryView } from '../../lib/peopleDirectoryModel.js';
import { trackedImport } from '../../lib/trackedImport.js';

function formatGedcomExportStatus(
  relativeCount: number,
  narrativeCount: number,
  livingCount: number
): string {
  const relativeLabel = `${relativeCount} relative${relativeCount === 1 ? '' : 's'}`;
  const livingSuffix = livingCount > 0 ? ` (including ${livingCount} living, marked confidential)` : '';
  if (narrativeCount > 0) {
    const narrativeLabel = `${narrativeCount} narrative${narrativeCount === 1 ? '' : 's'}`;
    return `Exported ${relativeLabel}${livingSuffix} and ${narrativeLabel} to GEDCOM 7.0`;
  }
  return `Exported ${relativeLabel}${livingSuffix} to GEDCOM 7.0`;
}

export interface RawDirectoryParams {
  readonly urlQuery: string;
  readonly rawView: PeopleDirectoryView;
  readonly rawBranch: string;
  readonly onlyWithPhotos: boolean;
}

export function parseRawDirectoryParams(searchParams: URLSearchParams): RawDirectoryParams {
  const rawPhotos = searchParams.get('photos');
  return {
    urlQuery: searchParams.get('q') ?? '',
    rawView: searchParams.get('view') === 'az' ? 'az' : 'generation',
    rawBranch: searchParams.get('branch') ?? 'all',
    onlyWithPhotos: rawPhotos === '1' || rawPhotos === 'true',
  };
}

export interface ExportFilteredGedcomInput {
  readonly bundle: ArchiveBundle;
  readonly model: PeopleDirectoryModel;
  readonly siteConfig: ArchiveDataContextValue['siteConfig'];
  readonly placesById: ReadonlyMap<string, Place>;
  readonly sourcesById: ArchiveDataContextValue['sourcesById'];
  readonly branch: string;
  readonly activeBranchLabel: string | null;
  readonly onlyWithPhotos: boolean;
  readonly query: string;
  readonly view: PeopleDirectoryView;
  readonly onStatus?: ((status: string) => void) | undefined;
}

export async function exportFilteredGedcom(input: ExportFilteredGedcomInput): Promise<string | null> {
  const {
    bundle,
    model,
    siteConfig,
    placesById,
    sourcesById,
    branch,
    activeBranchLabel,
    onlyWithPhotos,
    query,
    onStatus,
  } = input;

  if (model.filteredPeople.length === 0) {
    return null;
  }

  const filterParts: string[] = [
    activeBranchLabel ? `${activeBranchLabel} Branch` : `All ${siteConfig.site.familyName} Relatives`,
  ];
  if (onlyWithPhotos) {
    filterParts.push('With Photos');
  }
  if (query.trim()) {
    filterParts.push(`Search: "${query.trim()}"`);
  }

  const peopleToExport = [...model.filteredPeople];
  const livingCount = peopleToExport.filter((person) => person.is_living).length;
  const filterDescription = filterParts.join(' · ');

  const { buildFilteredGedcom7, buildGedcomExportFilename, selectGedcomExportNarratives } =
    await trackedImport(() => import('@kinloom/core/gedcom-export'));

  const { orderedNarratives } = selectGedcomExportNarratives({
    people: peopleToExport,
    bundle,
    siteConfig,
  });
  const gedcomText = buildFilteredGedcom7({
    people: peopleToExport,
    bundle,
    placesById,
    sourcesById,
    siteConfig,
    filterDescription,
  });
  const filename = buildGedcomExportFilename({
    familySlug: siteConfig.site.familyName,
    lineageFilter: branch,
    selectedEra: 'all',
    onlyWithMedia: onlyWithPhotos,
    query,
    sortBy: 'name_asc',
    count: peopleToExport.length,
  });

  triggerTextDownload(filename, gedcomText, 'text/vnd.familysearch.gedcom;charset=utf-8');

  const status = formatGedcomExportStatus(peopleToExport.length, orderedNarratives.length, livingCount);
  onStatus?.(status);
  return status;
}
