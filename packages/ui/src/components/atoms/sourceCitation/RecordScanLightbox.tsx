import type React from 'react';
import { useMemo } from 'react';
import { ArchivalLightbox, type ArchivalLightboxItem } from '../../ArchivalLightbox.js';
import type { ActiveScanPreview } from './citationFormatters.js';

interface RecordScanLightboxProps {
  readonly activeScan: ActiveScanPreview | null;
  readonly onClose: () => void;
}

export const RecordScanLightbox: React.FC<RecordScanLightboxProps> = ({ activeScan, onClose }) => {
  const items = useMemo<readonly ArchivalLightboxItem[]>(() => {
    if (!activeScan) {
      return [];
    }
    return [
      {
        id: `record-scan-${activeScan.url}`,
        url: activeScan.url,
        alt: activeScan.title,
        caption: `RECORD SCAN · ${activeScan.title}`,
        kind: 'record_scan',
        kindLabel: 'Record Scan',
        citation: activeScan.citation || undefined,
        downloadUrl: activeScan.url,
        zoomable: true,
      },
    ];
  }, [activeScan]);

  return (
    <ArchivalLightbox
      items={items}
      activeIndex={activeScan ? 0 : null}
      onClose={onClose}
      onChangeIndex={() => {}}
      dialogAriaLabel="Record scan lightbox"
      thumbnailsAriaLabel="Record scan preview"
    />
  );
};
