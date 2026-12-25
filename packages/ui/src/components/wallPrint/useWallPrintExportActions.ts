import type { ArchivalWallPrintPresetMeta } from '@kinloom/core';
import { useCallback, useState } from 'react';
import {
  openWallPrintPdfWindow,
  rasterizeSvgToPng,
  shareOrDownloadWallPrintPng,
  triggerBlobDownload,
  type WallPrintRenderResult,
  withWallPrintEmbeddedSvg,
} from './wallPrintExport.js';

export function useWallPrintExportActions(params: {
  readonly printResult: WallPrintRenderResult | null;
  readonly activePresetMeta: ArchivalWallPrintPresetMeta;
  readonly familyName?: string | undefined;
}) {
  const { printResult, activePresetMeta, familyName } = params;
  const [exportStatus, setExportStatus] = useState<string>('');
  const [exportingPng, setExportingPng] = useState<boolean>(false);
  const [sharingPng, setSharingPng] = useState<boolean>(false);

  const buildExportFilename = useCallback(
    (ext: 'svg' | 'png'): string => {
      if (!printResult) {
        return `kinloom-wall-print.${ext}`;
      }
      const paletteSuffix =
        printResult.palette === activePresetMeta.defaultPalette ? '' : `-${printResult.palette}`;
      return `kinloom-${printResult.preset}${paletteSuffix}-${printResult.physicalSize}.${ext}`;
    },
    [printResult, activePresetMeta.defaultPalette]
  );

  const handleDownloadSvg = useCallback((): void => {
    if (!printResult) {
      return;
    }
    const filename = buildExportFilename('svg');
    const physicalSizeLabel = printResult.physicalSizeLabel;
    withWallPrintEmbeddedSvg(printResult.svg, (embeddedSvg) => {
      triggerBlobDownload(new Blob([embeddedSvg], { type: 'image/svg+xml;charset=utf-8' }), filename);
      setExportStatus(`Downloaded ${filename} (${physicalSizeLabel}).`);
    });
  }, [printResult, buildExportFilename]);

  const handleDownloadPng = useCallback((): void => {
    if (!printResult || exportingPng || sharingPng) {
      return;
    }
    setExportingPng(true);
    setExportStatus('Rendering high-resolution PNG…');
    const { widthPx, heightPx } = printResult;
    const filename = buildExportFilename('png');
    withWallPrintEmbeddedSvg(printResult.svg, (embeddedSvg) => {
      rasterizeSvgToPng({
        svg: embeddedSvg,
        widthPx,
        heightPx,
        filename,
        onFinish: (status) => {
          setExportingPng(false);
          setExportStatus(status);
        },
      });
    });
  }, [printResult, exportingPng, sharingPng, buildExportFilename]);

  const handleSharePosterImage = useCallback((): void => {
    if (!printResult || exportingPng || sharingPng) {
      return;
    }
    setSharingPng(true);
    setExportStatus('Preparing poster image to share…');
    const { widthPx, heightPx } = printResult;
    const filename = buildExportFilename('png');
    const shareTitle = familyName
      ? `${activePresetMeta.title} — ${familyName} Archive`
      : activePresetMeta.title;
    withWallPrintEmbeddedSvg(printResult.svg, (embeddedSvg) => {
      shareOrDownloadWallPrintPng({
        svg: embeddedSvg,
        widthPx,
        heightPx,
        filename,
        title: shareTitle,
        onFinish: (status) => {
          setSharingPng(false);
          setExportStatus(status);
        },
      });
    });
  }, [printResult, exportingPng, sharingPng, buildExportFilename, familyName, activePresetMeta.title]);

  const handlePrintPdf = useCallback((): void => {
    if (printResult) {
      setExportStatus(openWallPrintPdfWindow(printResult));
    }
  }, [printResult]);

  return {
    exportStatus,
    setExportStatus,
    exportingPng,
    sharingPng,
    handleDownloadSvg,
    handleDownloadPng,
    handleSharePosterImage,
    handlePrintPdf,
  };
}
