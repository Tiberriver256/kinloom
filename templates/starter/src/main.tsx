import '@kinloom/tokens/css';
import { createHttpWikiDataSource, KinloomApp } from '@kinloom/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { siteConfig } from './siteConfig.js';

const dataSource = createHttpWikiDataSource({ baseUrl: '' });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <KinloomApp dataSource={dataSource} siteConfig={siteConfig} />
  </StrictMode>
);
