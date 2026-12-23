import type { ArchiveBundle, Place } from '@kinloom/core';
import { scheduleObjectUrlRevocation } from '../../browser/download.js';
import type { ArchiveDataContextValue } from '../../context/ArchiveDataContext.js';
import type { PeopleDirectoryModel, PeopleDirectoryView } from '../../lib/peopleDirectoryModel.js';
import { trackedImport } from '../../lib/trackedImport.js';

function formatGedcomExportStatus(relativeCount: number, narrativeCount: number): string {
  const relativeLabel = `${relativeCount} relative${relativeCount === 1 ? '' : 's'}`;
  if (narrativeCount > 0) {
    const narrativeLabel = `${narrativeCount} narrative${narrativeCount === 1 ? '' : 's'}`;
    return `Exported ${relativeLabel} and ${narrativeLabel} to GEDCOM`;
  }
  return `Exported ${relativeLabel} to GEDCOM`;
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
    rawView: searchParams.get('view') === 'az' ? 'az' : 'era',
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

export function exportFilteredGedcom(input: ExportFilteredGedcomInput): string | null {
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
    view,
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
  const filterDescription = filterParts.join(' · ');

  void trackedImport(() => import('@kinloom/core/gedcom-export')).then(
    ({ buildFilteredGedcom7, buildGedcomExportFilename, selectGedcomExportNarratives }) => {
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
        sortBy: view === 'az' ? 'name_asc' : 'birth_asc',
        count: peopleToExport.length,
      });

      const blob = new Blob([gedcomText], { type: 'text/vnd.familysearch.gedcom;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      scheduleObjectUrlRevocation(url);

      if (orderedNarratives.length > 0 && onStatus) {
        onStatus(formatGedcomExportStatus(peopleToExport.length, orderedNarratives.length));
      }
    }
  );

  return formatGedcomExportStatus(peopleToExport.length, 0);
}
