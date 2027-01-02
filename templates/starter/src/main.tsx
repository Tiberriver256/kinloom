import '@kinloom/ui/styles/archival.css';
import { createHttpWikiDataSource, KinloomApp } from '@kinloom/ui/app';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { siteConfig } from './siteConfig.js';

const dataSource = createHttpWikiDataSource({ apiBaseUrl: '' });
const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

createRoot(rootEl).render(
  <StrictMode>
    <KinloomApp dataSource={dataSource} siteConfig={siteConfig} />
  </StrictMode>
);
