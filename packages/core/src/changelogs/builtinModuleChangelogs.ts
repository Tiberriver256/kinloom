import type { ChangelogEntry, ModuleChangelog } from '../schemas/changelogs.js';
import { KINLOOM_CORE_VERSION } from '../version.js';

export interface BuiltinModuleChangelogRecord {
  readonly id:
    | '@kinloom/core'
    | '@kinloom/server'
    | '@kinloom/worker'
    | '@kinloom/ui'
    | '@kinloom/cli'
    | '@kinloom/tokens';
  readonly name: string;
  readonly entries: readonly ChangelogEntry[];
}

export const BUILTIN_MODULE_CHANGELOGS: readonly BuiltinModuleChangelogRecord[] = [
  {
    id: '@kinloom/core',
    name: 'Kinloom Core',
    entries: [
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.2.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.1.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.0.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.1.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.0.',
          },
        ],
      },
      {
        version: '0.112.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.2.',
          },
        ],
      },
      {
        version: '0.112.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.1.',
          },
        ],
      },
      {
        version: '0.112.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.0.',
          },
        ],
      },
      {
        version: '0.111.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.1.',
          },
        ],
      },
      {
        version: '0.111.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.0.',
          },
        ],
      },
      {
        version: '0.110.8',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.8.',
          },
        ],
      },
      {
        version: '0.110.7',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.7.',
          },
        ],
      },
      {
        version: '0.110.6',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.6.',
          },
        ],
      },
      {
        version: '0.110.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.5.',
          },
        ],
      },
      {
        version: '0.110.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.4.',
          },
        ],
      },
      {
        version: '0.110.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.3.',
          },
        ],
      },
      {
        version: '0.110.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.2.',
          },
        ],
      },
      {
        version: '0.110.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.1.',
          },
        ],
      },
      {
        version: '0.110.0',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.0.',
          },
        ],
      },
      {
        version: '0.109.6',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.6.',
          },
        ],
      },
      {
        version: '0.109.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.5.',
          },
        ],
      },
      {
        version: '0.109.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.4.',
          },
        ],
      },
      {
        version: '0.109.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.3.',
          },
        ],
      },
      {
        version: '0.109.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.2.',
          },
        ],
      },
      {
        version: '0.109.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.1.',
          },
        ],
      },
      {
        version: '0.109.0',
        date: '2026-12-02',
        summary: 'Kinloom v0.109.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.0.',
          },
        ],
      },
      {
        version: '0.108.4',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.4.',
          },
        ],
      },
      {
        version: '0.108.3',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.3.',
          },
        ],
      },
      {
        version: '0.108.2',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.2.',
          },
        ],
      },
      {
        version: '0.108.1',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.1.',
          },
        ],
      },
      {
        version: '0.108.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.108.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.0.',
          },
        ],
      },
      {
        version: '0.107.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.107.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.107.0.',
          },
        ],
      },
      {
        version: '0.106.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.106.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.106.0.',
          },
        ],
      },
      {
        version: '0.105.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.105.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.105.0.',
          },
        ],
      },
      {
        version: '0.104.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.104.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.104.0.',
          },
        ],
      },
      {
        version: '0.103.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.103.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.103.0.',
          },
        ],
      },
      {
        version: '0.102.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.102.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.102.0.',
          },
        ],
      },
      {
        version: '0.101.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.101.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.101.0.',
          },
        ],
      },
      {
        version: '0.100.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.2.',
          },
        ],
      },
      {
        version: '0.100.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.1.',
          },
        ],
      },
      {
        version: '0.100.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.0.',
          },
        ],
      },
      {
        version: '0.99.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.1.',
          },
        ],
      },
      {
        version: '0.99.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.0.',
          },
        ],
      },
      {
        version: '0.98.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.98.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.98.0.',
          },
        ],
      },
      {
        version: '0.97.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.97.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.97.0.',
          },
        ],
      },
      {
        version: '0.96.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.2.',
          },
        ],
      },
      {
        version: '0.96.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.1.',
          },
        ],
      },
      {
        version: '0.96.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.0.',
          },
        ],
      },
      {
        version: '0.95.2',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.2.',
          },
        ],
      },
      {
        version: '0.95.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.1.',
          },
        ],
      },
      {
        version: '0.95.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.0.',
          },
        ],
      },
      {
        version: '0.94.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.94.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.94.0.',
          },
        ],
      },
      {
        version: '0.93.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.1.',
          },
        ],
      },
      {
        version: '0.93.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.0.',
          },
        ],
      },
      {
        version: '0.92.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.92.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.92.0.',
          },
        ],
      },
      {
        version: '0.91.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.91.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.91.0.',
          },
        ],
      },
      {
        version: '0.90.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.1.',
          },
        ],
      },
      {
        version: '0.90.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.0.',
          },
        ],
      },
      {
        version: '0.89.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.89.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.89.0.',
          },
        ],
      },
      {
        version: '0.88.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.88.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.88.0.',
          },
        ],
      },
      {
        version: '0.87.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.87.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.87.0.',
          },
        ],
      },
      {
        version: '0.86.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.86.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.86.0.',
          },
        ],
      },
      {
        version: '0.85.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.1.',
          },
        ],
      },
      {
        version: '0.85.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.0.',
          },
        ],
      },
      {
        version: '0.84.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.2.',
          },
        ],
      },
      {
        version: '0.84.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.1.',
          },
        ],
      },
      {
        version: '0.84.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.0.',
          },
        ],
      },
      {
        version: '0.83.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.1.',
          },
        ],
      },
      {
        version: '0.83.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.0.',
          },
        ],
      },
      {
        version: '0.82.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.82.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.82.0.',
          },
        ],
      },
      {
        version: '0.81.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.2.',
          },
        ],
      },
      {
        version: '0.81.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.1.',
          },
        ],
      },
      {
        version: '0.81.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.0.',
          },
        ],
      },
      {
        version: '0.80.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.80.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.80.0.',
          },
        ],
      },
      {
        version: '0.79.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.79.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.79.0.',
          },
        ],
      },
      {
        version: '0.78.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.78.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.78.0.',
          },
        ],
      },
      {
        version: '0.77.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.77.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.77.0.',
          },
        ],
      },
      {
        version: '0.76.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.1.',
          },
        ],
      },
      {
        version: '0.76.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.0.',
          },
        ],
      },
      {
        version: '0.75.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.1.',
          },
        ],
      },
      {
        version: '0.75.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.0.',
          },
        ],
      },
      {
        version: '0.74.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.74.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.74.0.',
          },
        ],
      },
      {
        version: '0.73.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.1.',
          },
        ],
      },
      {
        version: '0.73.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.0.',
          },
        ],
      },
      {
        version: '0.72.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.72.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.72.0.',
          },
        ],
      },
      {
        version: '0.71.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.71.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.71.0.',
          },
        ],
      },
      {
        version: '0.70.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.70.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.70.0.',
          },
        ],
      },
      {
        version: '0.69.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.1.',
          },
        ],
      },
      {
        version: '0.69.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.0.',
          },
        ],
      },
      {
        version: '0.68.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.1.',
          },
        ],
      },
      {
        version: '0.68.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.0.',
          },
        ],
      },
      {
        version: '0.67.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.67.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.67.0.',
          },
        ],
      },
      {
        version: '0.66.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.1.',
          },
        ],
      },
      {
        version: '0.66.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.0.',
          },
        ],
      },
      {
        version: '0.65.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.2.',
          },
        ],
      },
      {
        version: '0.65.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.1.',
          },
        ],
      },
      {
        version: '0.65.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.0.',
          },
        ],
      },
      {
        version: '0.64.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.64.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.64.0.',
          },
        ],
      },
      {
        version: '0.61.0',
        date: '2026-11-28',
        summary:
          'Structured module/plugin changelog schemas, plugin settings contracts, and archival search.',
        changes: [
          {
            category: 'added',
            text: 'Typed ChangelogEntry and AdminChangelogsResponse schemas for module and plugin release histories.',
          },
          {
            category: 'changed',
            text: 'Expanded plugin settings validation contracts and archive read-role helpers.',
          },
        ],
      },
      {
        version: '0.57.0',
        date: '2026-11-27',
        summary: 'Cross-object navigation contracts and dynamic Direct Line focal anchor support.',
        changes: [
          {
            category: 'added',
            text: 'Archive search indexing across people, places, events, and primary source transcriptions.',
          },
        ],
      },
    ],
  },
  {
    id: '@kinloom/server',
    name: 'Kinloom Server',
    entries: [
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.2.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.1.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.0.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.1.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.0.',
          },
        ],
      },
      {
        version: '0.112.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.2.',
          },
        ],
      },
      {
        version: '0.112.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.1.',
          },
        ],
      },
      {
        version: '0.112.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.0.',
          },
        ],
      },
      {
        version: '0.111.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.1.',
          },
        ],
      },
      {
        version: '0.111.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.0.',
          },
        ],
      },
      {
        version: '0.110.8',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.8.',
          },
        ],
      },
      {
        version: '0.110.7',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.7.',
          },
        ],
      },
      {
        version: '0.110.6',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.6.',
          },
        ],
      },
      {
        version: '0.110.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.5.',
          },
        ],
      },
      {
        version: '0.110.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.4.',
          },
        ],
      },
      {
        version: '0.110.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.3.',
          },
        ],
      },
      {
        version: '0.110.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.2.',
          },
        ],
      },
      {
        version: '0.110.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.1.',
          },
        ],
      },
      {
        version: '0.110.0',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.0.',
          },
        ],
      },
      {
        version: '0.109.6',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.6.',
          },
        ],
      },
      {
        version: '0.109.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.5.',
          },
        ],
      },
      {
        version: '0.109.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.4.',
          },
        ],
      },
      {
        version: '0.109.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.3.',
          },
        ],
      },
      {
        version: '0.109.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.2.',
          },
        ],
      },
      {
        version: '0.109.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.1.',
          },
        ],
      },
      {
        version: '0.109.0',
        date: '2026-12-02',
        summary: 'Kinloom v0.109.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.0.',
          },
        ],
      },
      {
        version: '0.108.4',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.4.',
          },
        ],
      },
      {
        version: '0.108.3',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.3.',
          },
        ],
      },
      {
        version: '0.108.2',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.2.',
          },
        ],
      },
      {
        version: '0.108.1',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.1.',
          },
        ],
      },
      {
        version: '0.108.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.108.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.0.',
          },
        ],
      },
      {
        version: '0.107.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.107.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.107.0.',
          },
        ],
      },
      {
        version: '0.106.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.106.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.106.0.',
          },
        ],
      },
      {
        version: '0.105.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.105.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.105.0.',
          },
        ],
      },
      {
        version: '0.104.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.104.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.104.0.',
          },
        ],
      },
      {
        version: '0.103.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.103.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.103.0.',
          },
        ],
      },
      {
        version: '0.102.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.102.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.102.0.',
          },
        ],
      },
      {
        version: '0.101.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.101.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.101.0.',
          },
        ],
      },
      {
        version: '0.100.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.2.',
          },
        ],
      },
      {
        version: '0.100.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.1.',
          },
        ],
      },
      {
        version: '0.100.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.0.',
          },
        ],
      },
      {
        version: '0.99.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.1.',
          },
        ],
      },
      {
        version: '0.99.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.0.',
          },
        ],
      },
      {
        version: '0.98.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.98.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.98.0.',
          },
        ],
      },
      {
        version: '0.97.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.97.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.97.0.',
          },
        ],
      },
      {
        version: '0.96.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.2.',
          },
        ],
      },
      {
        version: '0.96.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.1.',
          },
        ],
      },
      {
        version: '0.96.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.0.',
          },
        ],
      },
      {
        version: '0.95.2',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.2.',
          },
        ],
      },
      {
        version: '0.95.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.1.',
          },
        ],
      },
      {
        version: '0.95.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.0.',
          },
        ],
      },
      {
        version: '0.94.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.94.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.94.0.',
          },
        ],
      },
      {
        version: '0.93.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.1.',
          },
        ],
      },
      {
        version: '0.93.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.0.',
          },
        ],
      },
      {
        version: '0.92.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.92.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.92.0.',
          },
        ],
      },
      {
        version: '0.91.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.91.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.91.0.',
          },
        ],
      },
      {
        version: '0.90.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.1.',
          },
        ],
      },
      {
        version: '0.90.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.0.',
          },
        ],
      },
      {
        version: '0.89.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.89.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.89.0.',
          },
        ],
      },
      {
        version: '0.88.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.88.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.88.0.',
          },
        ],
      },
      {
        version: '0.87.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.87.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.87.0.',
          },
        ],
      },
      {
        version: '0.86.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.86.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.86.0.',
          },
        ],
      },
      {
        version: '0.85.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.1.',
          },
        ],
      },
      {
        version: '0.85.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.0.',
          },
        ],
      },
      {
        version: '0.84.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.2.',
          },
        ],
      },
      {
        version: '0.84.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.1.',
          },
        ],
      },
      {
        version: '0.84.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.0.',
          },
        ],
      },
      {
        version: '0.83.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.1.',
          },
        ],
      },
      {
        version: '0.83.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.0.',
          },
        ],
      },
      {
        version: '0.82.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.82.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.82.0.',
          },
        ],
      },
      {
        version: '0.81.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.2.',
          },
        ],
      },
      {
        version: '0.81.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.1.',
          },
        ],
      },
      {
        version: '0.81.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.0.',
          },
        ],
      },
      {
        version: '0.80.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.80.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.80.0.',
          },
        ],
      },
      {
        version: '0.79.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.79.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.79.0.',
          },
        ],
      },
      {
        version: '0.78.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.78.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.78.0.',
          },
        ],
      },
      {
        version: '0.77.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.77.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.77.0.',
          },
        ],
      },
      {
        version: '0.76.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.1.',
          },
        ],
      },
      {
        version: '0.76.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.0.',
          },
        ],
      },
      {
        version: '0.75.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.1.',
          },
        ],
      },
      {
        version: '0.75.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.0.',
          },
        ],
      },
      {
        version: '0.74.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.74.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.74.0.',
          },
        ],
      },
      {
        version: '0.73.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.1.',
          },
        ],
      },
      {
        version: '0.73.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.0.',
          },
        ],
      },
      {
        version: '0.72.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.72.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.72.0.',
          },
        ],
      },
      {
        version: '0.71.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.71.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.71.0.',
          },
        ],
      },
      {
        version: '0.70.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.70.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.70.0.',
          },
        ],
      },
      {
        version: '0.69.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.1.',
          },
        ],
      },
      {
        version: '0.69.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.0.',
          },
        ],
      },
      {
        version: '0.68.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.1.',
          },
        ],
      },
      {
        version: '0.68.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.0.',
          },
        ],
      },
      {
        version: '0.67.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.67.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.67.0.',
          },
        ],
      },
      {
        version: '0.66.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.1.',
          },
        ],
      },
      {
        version: '0.66.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.0.',
          },
        ],
      },
      {
        version: '0.65.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.2.',
          },
        ],
      },
      {
        version: '0.65.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.1.',
          },
        ],
      },
      {
        version: '0.65.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.0.',
          },
        ],
      },
      {
        version: '0.64.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.64.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.64.0.',
          },
        ],
      },
      {
        version: '0.61.0',
        date: '2026-11-28',
        summary: 'Admin changelogs endpoint, plugin lifecycle sync, and RBAC hardening.',
        changes: [
          {
            category: 'added',
            text: 'Admin-only GET /api/admin/changelogs endpoint returning module and registered server plugin release histories.',
          },
          {
            category: 'fixed',
            text: 'Synchronized plugin runtime settings and SPA page-visit beacons across public and private archives.',
          },
          {
            category: 'security',
            text: 'Enforced CSRF origin and admin role guards across all admin changelog and settings endpoints.',
          },
        ],
      },
      {
        version: '0.55.0',
        date: '2026-11-27',
        summary: 'System diagnostics, redacted bug-report bundles, and declarative plugin settings.',
        changes: [
          {
            category: 'added',
            text: 'GET /api/admin/system diagnostics report and write-only secret masking for plugin settings.',
          },
        ],
      },
    ],
  },
  {
    id: '@kinloom/worker',
    name: 'Kinloom Cloudflare Worker',
    entries: [
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.2.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.1.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.0.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.1.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.0.',
          },
        ],
      },
      {
        version: '0.112.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.2.',
          },
        ],
      },
      {
        version: '0.112.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.1.',
          },
        ],
      },
      {
        version: '0.112.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.0.',
          },
        ],
      },
      {
        version: '0.111.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.1.',
          },
        ],
      },
      {
        version: '0.111.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.0.',
          },
        ],
      },
      {
        version: '0.110.8',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.8.',
          },
        ],
      },
      {
        version: '0.110.7',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.7.',
          },
        ],
      },
      {
        version: '0.110.6',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.6.',
          },
        ],
      },
      {
        version: '0.110.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.5.',
          },
        ],
      },
      {
        version: '0.110.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.4.',
          },
        ],
      },
      {
        version: '0.110.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.3.',
          },
        ],
      },
      {
        version: '0.110.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.2.',
          },
        ],
      },
      {
        version: '0.110.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.1.',
          },
        ],
      },
      {
        version: '0.110.0',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.0.',
          },
        ],
      },
      {
        version: '0.109.6',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.6.',
          },
        ],
      },
      {
        version: '0.109.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.5.',
          },
        ],
      },
      {
        version: '0.109.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.4.',
          },
        ],
      },
      {
        version: '0.109.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.3.',
          },
        ],
      },
      {
        version: '0.109.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.2.',
          },
        ],
      },
      {
        version: '0.109.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.1.',
          },
        ],
      },
      {
        version: '0.109.0',
        date: '2026-12-02',
        summary: 'Kinloom v0.109.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.0.',
          },
        ],
      },
      {
        version: '0.108.4',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.4.',
          },
        ],
      },
      {
        version: '0.108.3',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.3.',
          },
        ],
      },
      {
        version: '0.108.2',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.2.',
          },
        ],
      },
      {
        version: '0.108.1',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.1.',
          },
        ],
      },
      {
        version: '0.108.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.108.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.0.',
          },
        ],
      },
      {
        version: '0.107.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.107.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.107.0.',
          },
        ],
      },
      {
        version: '0.106.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.106.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.106.0.',
          },
        ],
      },
      {
        version: '0.105.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.105.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.105.0.',
          },
        ],
      },
      {
        version: '0.104.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.104.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.104.0.',
          },
        ],
      },
      {
        version: '0.103.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.103.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.103.0.',
          },
        ],
      },
      {
        version: '0.102.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.102.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.102.0.',
          },
        ],
      },
      {
        version: '0.101.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.101.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.101.0.',
          },
        ],
      },
      {
        version: '0.100.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.2.',
          },
        ],
      },
      {
        version: '0.100.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.1.',
          },
        ],
      },
      {
        version: '0.100.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.0.',
          },
        ],
      },
      {
        version: '0.99.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.1.',
          },
        ],
      },
      {
        version: '0.99.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.0.',
          },
        ],
      },
      {
        version: '0.98.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.98.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.98.0.',
          },
        ],
      },
      {
        version: '0.97.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.97.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.97.0.',
          },
        ],
      },
      {
        version: '0.96.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.2.',
          },
        ],
      },
      {
        version: '0.96.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.1.',
          },
        ],
      },
      {
        version: '0.96.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.0.',
          },
        ],
      },
      {
        version: '0.95.2',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.2.',
          },
        ],
      },
      {
        version: '0.95.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.1.',
          },
        ],
      },
      {
        version: '0.95.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.0.',
          },
        ],
      },
      {
        version: '0.94.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.94.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.94.0.',
          },
        ],
      },
      {
        version: '0.93.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.1.',
          },
        ],
      },
      {
        version: '0.93.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.0.',
          },
        ],
      },
      {
        version: '0.92.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.92.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.92.0.',
          },
        ],
      },
      {
        version: '0.91.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.91.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.91.0.',
          },
        ],
      },
      {
        version: '0.90.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.1.',
          },
        ],
      },
      {
        version: '0.90.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.0.',
          },
        ],
      },
      {
        version: '0.89.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.89.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.89.0.',
          },
        ],
      },
      {
        version: '0.88.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.88.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.88.0.',
          },
        ],
      },
      {
        version: '0.87.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.87.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.87.0.',
          },
        ],
      },
      {
        version: '0.86.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.86.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.86.0.',
          },
        ],
      },
      {
        version: '0.85.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.1.',
          },
        ],
      },
      {
        version: '0.85.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.0.',
          },
        ],
      },
      {
        version: '0.84.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.2.',
          },
        ],
      },
      {
        version: '0.84.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.1.',
          },
        ],
      },
      {
        version: '0.84.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.0.',
          },
        ],
      },
      {
        version: '0.83.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.1.',
          },
        ],
      },
      {
        version: '0.83.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.0.',
          },
        ],
      },
      {
        version: '0.82.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.82.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.82.0.',
          },
        ],
      },
      {
        version: '0.81.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.2.',
          },
        ],
      },
      {
        version: '0.81.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.1.',
          },
        ],
      },
      {
        version: '0.81.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.0.',
          },
        ],
      },
      {
        version: '0.80.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.80.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.80.0.',
          },
        ],
      },
      {
        version: '0.79.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.79.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.79.0.',
          },
        ],
      },
      {
        version: '0.78.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.78.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.78.0.',
          },
        ],
      },
      {
        version: '0.77.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.77.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.77.0.',
          },
        ],
      },
      {
        version: '0.76.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.1.',
          },
        ],
      },
      {
        version: '0.76.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.0.',
          },
        ],
      },
      {
        version: '0.75.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.1.',
          },
        ],
      },
      {
        version: '0.75.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.0.',
          },
        ],
      },
      {
        version: '0.74.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.74.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.74.0.',
          },
        ],
      },
      {
        version: '0.73.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.1.',
          },
        ],
      },
      {
        version: '0.73.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.0.',
          },
        ],
      },
      {
        version: '0.72.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.72.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.72.0.',
          },
        ],
      },
      {
        version: '0.71.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.71.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.71.0.',
          },
        ],
      },
      {
        version: '0.70.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.70.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.70.0.',
          },
        ],
      },
      {
        version: '0.69.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.1.',
          },
        ],
      },
      {
        version: '0.69.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.0.',
          },
        ],
      },
      {
        version: '0.68.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.1.',
          },
        ],
      },
      {
        version: '0.68.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.0.',
          },
        ],
      },
      {
        version: '0.67.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.67.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.67.0.',
          },
        ],
      },
      {
        version: '0.66.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.1.',
          },
        ],
      },
      {
        version: '0.66.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.0.',
          },
        ],
      },
      {
        version: '0.65.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.2.',
          },
        ],
      },
      {
        version: '0.65.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.1.',
          },
        ],
      },
      {
        version: '0.65.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.0.',
          },
        ],
      },
      {
        version: '0.64.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.64.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.64.0.',
          },
        ],
      },
      {
        version: '0.61.0',
        date: '2026-11-28',
        summary: 'Cloudflare Workers D1/R2 adapter updates and built-in plugin re-exports.',
        changes: [
          {
            category: 'added',
            text: 'Wired D1 plugin migrations and live SPA beacon support for Cloudflare Workers deployments.',
          },
          {
            category: 'fixed',
            text: 'Aligned archive read permissions on public and private Cloudflare Worker routes.',
          },
        ],
      },
      {
        version: '0.54.0',
        date: '2026-11-26',
        summary: 'Streaming R2 media range requests and D1 optimistic concurrency.',
        changes: [
          {
            category: 'added',
            text: 'HTTP 206 partial-content streaming for archival audio/video stored in Cloudflare R2.',
          },
        ],
      },
    ],
  },
  {
    id: '@kinloom/ui',
    name: 'Kinloom UI',
    entries: [
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.2.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.1.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.0.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.1.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.0.',
          },
        ],
      },
      {
        version: '0.112.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.2.',
          },
        ],
      },
      {
        version: '0.112.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.1.',
          },
        ],
      },
      {
        version: '0.112.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.0.',
          },
        ],
      },
      {
        version: '0.111.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.1.',
          },
        ],
      },
      {
        version: '0.111.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.0.',
          },
        ],
      },
      {
        version: '0.110.8',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.8.',
          },
        ],
      },
      {
        version: '0.110.7',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.7.',
          },
        ],
      },
      {
        version: '0.110.6',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.6.',
          },
        ],
      },
      {
        version: '0.110.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.5.',
          },
        ],
      },
      {
        version: '0.110.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.4.',
          },
        ],
      },
      {
        version: '0.110.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.3.',
          },
        ],
      },
      {
        version: '0.110.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.2.',
          },
        ],
      },
      {
        version: '0.110.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.1.',
          },
        ],
      },
      {
        version: '0.110.0',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.0.',
          },
        ],
      },
      {
        version: '0.109.6',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.6.',
          },
        ],
      },
      {
        version: '0.109.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.5.',
          },
        ],
      },
      {
        version: '0.109.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.4.',
          },
        ],
      },
      {
        version: '0.109.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.3.',
          },
        ],
      },
      {
        version: '0.109.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.2.',
          },
        ],
      },
      {
        version: '0.109.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.1.',
          },
        ],
      },
      {
        version: '0.109.0',
        date: '2026-12-02',
        summary: 'Kinloom v0.109.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.0.',
          },
        ],
      },
      {
        version: '0.108.4',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.4.',
          },
        ],
      },
      {
        version: '0.108.3',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.3.',
          },
        ],
      },
      {
        version: '0.108.2',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.2.',
          },
        ],
      },
      {
        version: '0.108.1',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.1.',
          },
        ],
      },
      {
        version: '0.108.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.108.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.0.',
          },
        ],
      },
      {
        version: '0.107.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.107.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.107.0.',
          },
        ],
      },
      {
        version: '0.106.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.106.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.106.0.',
          },
        ],
      },
      {
        version: '0.105.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.105.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.105.0.',
          },
        ],
      },
      {
        version: '0.104.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.104.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.104.0.',
          },
        ],
      },
      {
        version: '0.103.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.103.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.103.0.',
          },
        ],
      },
      {
        version: '0.102.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.102.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.102.0.',
          },
        ],
      },
      {
        version: '0.101.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.101.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.101.0.',
          },
        ],
      },
      {
        version: '0.100.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.2.',
          },
        ],
      },
      {
        version: '0.100.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.1.',
          },
        ],
      },
      {
        version: '0.100.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.0.',
          },
        ],
      },
      {
        version: '0.99.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.1.',
          },
        ],
      },
      {
        version: '0.99.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.0.',
          },
        ],
      },
      {
        version: '0.98.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.98.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.98.0.',
          },
        ],
      },
      {
        version: '0.97.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.97.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.97.0.',
          },
        ],
      },
      {
        version: '0.96.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.2.',
          },
        ],
      },
      {
        version: '0.96.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.1.',
          },
        ],
      },
      {
        version: '0.96.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.0.',
          },
        ],
      },
      {
        version: '0.95.2',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.2.',
          },
        ],
      },
      {
        version: '0.95.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.1.',
          },
        ],
      },
      {
        version: '0.95.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.0.',
          },
        ],
      },
      {
        version: '0.94.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.94.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.94.0.',
          },
        ],
      },
      {
        version: '0.93.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.1.',
          },
        ],
      },
      {
        version: '0.93.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.0.',
          },
        ],
      },
      {
        version: '0.92.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.92.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.92.0.',
          },
        ],
      },
      {
        version: '0.91.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.91.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.91.0.',
          },
        ],
      },
      {
        version: '0.90.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.1.',
          },
        ],
      },
      {
        version: '0.90.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.0.',
          },
        ],
      },
      {
        version: '0.89.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.89.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.89.0.',
          },
        ],
      },
      {
        version: '0.88.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.88.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.88.0.',
          },
        ],
      },
      {
        version: '0.87.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.87.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.87.0.',
          },
        ],
      },
      {
        version: '0.86.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.86.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.86.0.',
          },
        ],
      },
      {
        version: '0.85.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.1.',
          },
        ],
      },
      {
        version: '0.85.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.0.',
          },
        ],
      },
      {
        version: '0.84.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.2.',
          },
        ],
      },
      {
        version: '0.84.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.1.',
          },
        ],
      },
      {
        version: '0.84.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.0.',
          },
        ],
      },
      {
        version: '0.83.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.1.',
          },
        ],
      },
      {
        version: '0.83.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.0.',
          },
        ],
      },
      {
        version: '0.82.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.82.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.82.0.',
          },
        ],
      },
      {
        version: '0.81.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.2.',
          },
        ],
      },
      {
        version: '0.81.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.1.',
          },
        ],
      },
      {
        version: '0.81.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.0.',
          },
        ],
      },
      {
        version: '0.80.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.80.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.80.0.',
          },
        ],
      },
      {
        version: '0.79.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.79.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.79.0.',
          },
        ],
      },
      {
        version: '0.78.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.78.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.78.0.',
          },
        ],
      },
      {
        version: '0.77.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.77.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.77.0.',
          },
        ],
      },
      {
        version: '0.76.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.1.',
          },
        ],
      },
      {
        version: '0.76.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.0.',
          },
        ],
      },
      {
        version: '0.75.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.1.',
          },
        ],
      },
      {
        version: '0.75.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.0.',
          },
        ],
      },
      {
        version: '0.74.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.74.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.74.0.',
          },
        ],
      },
      {
        version: '0.73.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.1.',
          },
        ],
      },
      {
        version: '0.73.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.0.',
          },
        ],
      },
      {
        version: '0.72.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.72.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.72.0.',
          },
        ],
      },
      {
        version: '0.71.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.71.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.71.0.',
          },
        ],
      },
      {
        version: '0.70.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.70.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.70.0.',
          },
        ],
      },
      {
        version: '0.69.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.1.',
          },
        ],
      },
      {
        version: '0.69.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.0.',
          },
        ],
      },
      {
        version: '0.68.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.1.',
          },
        ],
      },
      {
        version: '0.68.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.0.',
          },
        ],
      },
      {
        version: '0.67.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.67.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.67.0.',
          },
        ],
      },
      {
        version: '0.66.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.1.',
          },
        ],
      },
      {
        version: '0.66.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.0.',
          },
        ],
      },
      {
        version: '0.65.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.2.',
          },
        ],
      },
      {
        version: '0.65.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.1.',
          },
        ],
      },
      {
        version: '0.65.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.0.',
          },
        ],
      },
      {
        version: '0.64.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.64.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.64.0.',
          },
        ],
      },
      {
        version: '0.61.0',
        date: '2026-11-28',
        summary:
          'Archival Command Bar, Places Directory IA redesign, Kinship Loom constellation, and Admin Changelogs.',
        changes: [
          {
            category: 'added',
            text: 'In-app Admin Changelogs & What’s New viewer with module/plugin and category filters.',
          },
          {
            category: 'added',
            text: 'Macro Kinship Loom birth-year river constellation tier (< 45% zoom) with Trace My Thread spotlight.',
          },
          {
            category: 'added',
            text: 'Redesigned Places Directory (/places) with By Region | By Era | A–Z views, sticky Jump Strip, growth guard, and URL sync.',
          },
          {
            category: 'changed',
            text: 'Upgraded Global Search into an Archival Command Bar (/ and Cmd/Ctrl+K) with zero-query Quick Actions and desktop two-pane preview slip.',
          },
        ],
      },
      {
        version: '0.57.0',
        date: '2026-11-27',
        summary: 'Objects vs. Lenses topbar IA, Reading Room rename, and AAA Dark Mode.',
        changes: [
          {
            category: 'changed',
            text: 'Grouped topbar Object Directories separately from Lenses and connected cross-object front doors.',
          },
        ],
      },
    ],
  },
  {
    id: '@kinloom/cli',
    name: 'Kinloom CLI',
    entries: [
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.2.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.1.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.0.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.1.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.0.',
          },
        ],
      },
      {
        version: '0.112.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.2.',
          },
        ],
      },
      {
        version: '0.112.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.1.',
          },
        ],
      },
      {
        version: '0.112.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.0.',
          },
        ],
      },
      {
        version: '0.111.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.1.',
          },
        ],
      },
      {
        version: '0.111.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.0.',
          },
        ],
      },
      {
        version: '0.110.8',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.8.',
          },
        ],
      },
      {
        version: '0.110.7',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.7.',
          },
        ],
      },
      {
        version: '0.110.6',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.6.',
          },
        ],
      },
      {
        version: '0.110.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.5.',
          },
        ],
      },
      {
        version: '0.110.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.4.',
          },
        ],
      },
      {
        version: '0.110.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.3.',
          },
        ],
      },
      {
        version: '0.110.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.2.',
          },
        ],
      },
      {
        version: '0.110.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.1.',
          },
        ],
      },
      {
        version: '0.110.0',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.0.',
          },
        ],
      },
      {
        version: '0.109.6',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.6.',
          },
        ],
      },
      {
        version: '0.109.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.5.',
          },
        ],
      },
      {
        version: '0.109.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.4.',
          },
        ],
      },
      {
        version: '0.109.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.3.',
          },
        ],
      },
      {
        version: '0.109.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.2.',
          },
        ],
      },
      {
        version: '0.109.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.1.',
          },
        ],
      },
      {
        version: '0.109.0',
        date: '2026-12-02',
        summary: 'Kinloom v0.109.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.0.',
          },
        ],
      },
      {
        version: '0.108.4',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.4.',
          },
        ],
      },
      {
        version: '0.108.3',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.3.',
          },
        ],
      },
      {
        version: '0.108.2',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.2.',
          },
        ],
      },
      {
        version: '0.108.1',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.1.',
          },
        ],
      },
      {
        version: '0.108.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.108.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.0.',
          },
        ],
      },
      {
        version: '0.107.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.107.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.107.0.',
          },
        ],
      },
      {
        version: '0.106.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.106.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.106.0.',
          },
        ],
      },
      {
        version: '0.105.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.105.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.105.0.',
          },
        ],
      },
      {
        version: '0.104.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.104.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.104.0.',
          },
        ],
      },
      {
        version: '0.103.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.103.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.103.0.',
          },
        ],
      },
      {
        version: '0.102.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.102.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.102.0.',
          },
        ],
      },
      {
        version: '0.101.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.101.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.101.0.',
          },
        ],
      },
      {
        version: '0.100.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.2.',
          },
        ],
      },
      {
        version: '0.100.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.1.',
          },
        ],
      },
      {
        version: '0.100.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.0.',
          },
        ],
      },
      {
        version: '0.99.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.1.',
          },
        ],
      },
      {
        version: '0.99.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.0.',
          },
        ],
      },
      {
        version: '0.98.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.98.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.98.0.',
          },
        ],
      },
      {
        version: '0.97.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.97.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.97.0.',
          },
        ],
      },
      {
        version: '0.96.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.2.',
          },
        ],
      },
      {
        version: '0.96.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.1.',
          },
        ],
      },
      {
        version: '0.96.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.0.',
          },
        ],
      },
      {
        version: '0.95.2',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.2.',
          },
        ],
      },
      {
        version: '0.95.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.1.',
          },
        ],
      },
      {
        version: '0.95.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.0.',
          },
        ],
      },
      {
        version: '0.94.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.94.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.94.0.',
          },
        ],
      },
      {
        version: '0.93.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.1.',
          },
        ],
      },
      {
        version: '0.93.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.0.',
          },
        ],
      },
      {
        version: '0.92.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.92.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.92.0.',
          },
        ],
      },
      {
        version: '0.91.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.91.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.91.0.',
          },
        ],
      },
      {
        version: '0.90.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.1.',
          },
        ],
      },
      {
        version: '0.90.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.0.',
          },
        ],
      },
      {
        version: '0.89.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.89.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.89.0.',
          },
        ],
      },
      {
        version: '0.88.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.88.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.88.0.',
          },
        ],
      },
      {
        version: '0.87.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.87.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.87.0.',
          },
        ],
      },
      {
        version: '0.86.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.86.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.86.0.',
          },
        ],
      },
      {
        version: '0.85.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.1.',
          },
        ],
      },
      {
        version: '0.85.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.0.',
          },
        ],
      },
      {
        version: '0.84.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.2.',
          },
        ],
      },
      {
        version: '0.84.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.1.',
          },
        ],
      },
      {
        version: '0.84.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.0.',
          },
        ],
      },
      {
        version: '0.83.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.1.',
          },
        ],
      },
      {
        version: '0.83.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.0.',
          },
        ],
      },
      {
        version: '0.82.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.82.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.82.0.',
          },
        ],
      },
      {
        version: '0.81.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.2.',
          },
        ],
      },
      {
        version: '0.81.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.1.',
          },
        ],
      },
      {
        version: '0.81.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.0.',
          },
        ],
      },
      {
        version: '0.80.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.80.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.80.0.',
          },
        ],
      },
      {
        version: '0.79.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.79.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.79.0.',
          },
        ],
      },
      {
        version: '0.78.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.78.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.78.0.',
          },
        ],
      },
      {
        version: '0.77.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.77.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.77.0.',
          },
        ],
      },
      {
        version: '0.76.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.1.',
          },
        ],
      },
      {
        version: '0.76.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.0.',
          },
        ],
      },
      {
        version: '0.75.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.1.',
          },
        ],
      },
      {
        version: '0.75.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.0.',
          },
        ],
      },
      {
        version: '0.74.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.74.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.74.0.',
          },
        ],
      },
      {
        version: '0.73.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.1.',
          },
        ],
      },
      {
        version: '0.73.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.0.',
          },
        ],
      },
      {
        version: '0.72.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.72.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.72.0.',
          },
        ],
      },
      {
        version: '0.71.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.71.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.71.0.',
          },
        ],
      },
      {
        version: '0.70.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.70.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.70.0.',
          },
        ],
      },
      {
        version: '0.69.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.1.',
          },
        ],
      },
      {
        version: '0.69.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.0.',
          },
        ],
      },
      {
        version: '0.68.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.1.',
          },
        ],
      },
      {
        version: '0.68.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.0.',
          },
        ],
      },
      {
        version: '0.67.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.67.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.67.0.',
          },
        ],
      },
      {
        version: '0.66.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.1.',
          },
        ],
      },
      {
        version: '0.66.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.0.',
          },
        ],
      },
      {
        version: '0.65.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.2.',
          },
        ],
      },
      {
        version: '0.65.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.1.',
          },
        ],
      },
      {
        version: '0.65.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.0.',
          },
        ],
      },
      {
        version: '0.64.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.64.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.64.0.',
          },
        ],
      },
      {
        version: '0.61.0',
        date: '2026-11-28',
        summary: 'CLI build/compile tooling and release version synchronization.',
        changes: [
          {
            category: 'changed',
            text: 'Synchronized CLI user-agent and release tooling with structured workspace changelogs.',
          },
        ],
      },
      {
        version: '0.54.0',
        date: '2026-11-26',
        summary: 'Archival screenshot capture CLI and GEDCOM 7 pipeline.',
        changes: [
          {
            category: 'added',
            text: 'kinloom screenshots command capturing real Chromium PNGs with secret redaction.',
          },
        ],
      },
    ],
  },
  {
    id: '@kinloom/tokens',
    name: 'Kinloom Design Tokens',
    entries: [
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.2.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.1.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.114.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.0.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.1.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.113.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.113.0.',
          },
        ],
      },
      {
        version: '0.112.2',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.2.',
          },
        ],
      },
      {
        version: '0.112.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.1.',
          },
        ],
      },
      {
        version: '0.112.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.112.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.112.0.',
          },
        ],
      },
      {
        version: '0.111.1',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.1.',
          },
        ],
      },
      {
        version: '0.111.0',
        date: '2026-12-04',
        summary: 'Kinloom v0.111.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.111.0.',
          },
        ],
      },
      {
        version: '0.110.8',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.8.',
          },
        ],
      },
      {
        version: '0.110.7',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.7.',
          },
        ],
      },
      {
        version: '0.110.6',
        date: '2026-12-04',
        summary: 'Kinloom v0.110.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.6.',
          },
        ],
      },
      {
        version: '0.110.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.5.',
          },
        ],
      },
      {
        version: '0.110.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.4.',
          },
        ],
      },
      {
        version: '0.110.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.3.',
          },
        ],
      },
      {
        version: '0.110.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.2.',
          },
        ],
      },
      {
        version: '0.110.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.1.',
          },
        ],
      },
      {
        version: '0.110.0',
        date: '2026-12-03',
        summary: 'Kinloom v0.110.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.110.0.',
          },
        ],
      },
      {
        version: '0.109.6',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.6.',
          },
        ],
      },
      {
        version: '0.109.5',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.5.',
          },
        ],
      },
      {
        version: '0.109.4',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.4.',
          },
        ],
      },
      {
        version: '0.109.3',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.3.',
          },
        ],
      },
      {
        version: '0.109.2',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.2.',
          },
        ],
      },
      {
        version: '0.109.1',
        date: '2026-12-03',
        summary: 'Kinloom v0.109.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.1.',
          },
        ],
      },
      {
        version: '0.109.0',
        date: '2026-12-02',
        summary: 'Kinloom v0.109.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.109.0.',
          },
        ],
      },
      {
        version: '0.108.4',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.4.',
          },
        ],
      },
      {
        version: '0.108.3',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.3.',
          },
        ],
      },
      {
        version: '0.108.2',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.2.',
          },
        ],
      },
      {
        version: '0.108.1',
        date: '2026-12-02',
        summary: 'Kinloom v0.108.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.1.',
          },
        ],
      },
      {
        version: '0.108.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.108.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.108.0.',
          },
        ],
      },
      {
        version: '0.107.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.107.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.107.0.',
          },
        ],
      },
      {
        version: '0.106.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.106.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.106.0.',
          },
        ],
      },
      {
        version: '0.105.0',
        date: '2026-12-01',
        summary: 'Kinloom v0.105.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.105.0.',
          },
        ],
      },
      {
        version: '0.104.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.104.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.104.0.',
          },
        ],
      },
      {
        version: '0.103.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.103.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.103.0.',
          },
        ],
      },
      {
        version: '0.102.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.102.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.102.0.',
          },
        ],
      },
      {
        version: '0.101.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.101.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.101.0.',
          },
        ],
      },
      {
        version: '0.100.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.2.',
          },
        ],
      },
      {
        version: '0.100.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.1.',
          },
        ],
      },
      {
        version: '0.100.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.100.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.100.0.',
          },
        ],
      },
      {
        version: '0.99.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.1.',
          },
        ],
      },
      {
        version: '0.99.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.99.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.99.0.',
          },
        ],
      },
      {
        version: '0.98.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.98.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.98.0.',
          },
        ],
      },
      {
        version: '0.97.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.97.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.97.0.',
          },
        ],
      },
      {
        version: '0.96.2',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.2.',
          },
        ],
      },
      {
        version: '0.96.1',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.1.',
          },
        ],
      },
      {
        version: '0.96.0',
        date: '2026-11-30',
        summary: 'Kinloom v0.96.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.96.0.',
          },
        ],
      },
      {
        version: '0.95.2',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.2.',
          },
        ],
      },
      {
        version: '0.95.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.1.',
          },
        ],
      },
      {
        version: '0.95.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.95.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.95.0.',
          },
        ],
      },
      {
        version: '0.94.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.94.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.94.0.',
          },
        ],
      },
      {
        version: '0.93.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.1.',
          },
        ],
      },
      {
        version: '0.93.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.93.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.93.0.',
          },
        ],
      },
      {
        version: '0.92.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.92.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.92.0.',
          },
        ],
      },
      {
        version: '0.91.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.91.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.91.0.',
          },
        ],
      },
      {
        version: '0.90.1',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.1.',
          },
        ],
      },
      {
        version: '0.90.0',
        date: '2026-11-29',
        summary: 'Kinloom v0.90.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.90.0.',
          },
        ],
      },
      {
        version: '0.89.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.89.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.89.0.',
          },
        ],
      },
      {
        version: '0.88.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.88.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.88.0.',
          },
        ],
      },
      {
        version: '0.87.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.87.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.87.0.',
          },
        ],
      },
      {
        version: '0.86.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.86.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.86.0.',
          },
        ],
      },
      {
        version: '0.85.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.1.',
          },
        ],
      },
      {
        version: '0.85.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.85.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.85.0.',
          },
        ],
      },
      {
        version: '0.84.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.2.',
          },
        ],
      },
      {
        version: '0.84.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.1.',
          },
        ],
      },
      {
        version: '0.84.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.84.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.84.0.',
          },
        ],
      },
      {
        version: '0.83.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.1.',
          },
        ],
      },
      {
        version: '0.83.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.83.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.83.0.',
          },
        ],
      },
      {
        version: '0.82.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.82.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.82.0.',
          },
        ],
      },
      {
        version: '0.81.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.2.',
          },
        ],
      },
      {
        version: '0.81.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.1.',
          },
        ],
      },
      {
        version: '0.81.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.81.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.81.0.',
          },
        ],
      },
      {
        version: '0.80.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.80.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.80.0.',
          },
        ],
      },
      {
        version: '0.79.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.79.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.79.0.',
          },
        ],
      },
      {
        version: '0.78.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.78.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.78.0.',
          },
        ],
      },
      {
        version: '0.77.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.77.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.77.0.',
          },
        ],
      },
      {
        version: '0.76.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.1.',
          },
        ],
      },
      {
        version: '0.76.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.76.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.76.0.',
          },
        ],
      },
      {
        version: '0.75.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.1.',
          },
        ],
      },
      {
        version: '0.75.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.75.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.75.0.',
          },
        ],
      },
      {
        version: '0.74.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.74.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.74.0.',
          },
        ],
      },
      {
        version: '0.73.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.1.',
          },
        ],
      },
      {
        version: '0.73.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.73.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.73.0.',
          },
        ],
      },
      {
        version: '0.72.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.72.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.72.0.',
          },
        ],
      },
      {
        version: '0.71.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.71.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.71.0.',
          },
        ],
      },
      {
        version: '0.70.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.70.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.70.0.',
          },
        ],
      },
      {
        version: '0.69.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.1.',
          },
        ],
      },
      {
        version: '0.69.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.69.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.69.0.',
          },
        ],
      },
      {
        version: '0.68.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.1.',
          },
        ],
      },
      {
        version: '0.68.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.68.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.68.0.',
          },
        ],
      },
      {
        version: '0.67.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.67.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.67.0.',
          },
        ],
      },
      {
        version: '0.66.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.1.',
          },
        ],
      },
      {
        version: '0.66.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.66.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.66.0.',
          },
        ],
      },
      {
        version: '0.65.2',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.2.',
          },
        ],
      },
      {
        version: '0.65.1',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.1.',
          },
        ],
      },
      {
        version: '0.65.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.65.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.65.0.',
          },
        ],
      },
      {
        version: '0.64.0',
        date: '2026-11-28',
        summary: 'Kinloom v0.64.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.64.0.',
          },
        ],
      },
      {
        version: '0.61.0',
        date: '2026-11-28',
        summary: 'Paper & Ink and Archival Dark Mode AAA-verified design tokens.',
        changes: [
          {
            category: 'added',
            text: 'WCAG AAA-verified light and dark archival color palettes with automated contrast gates.',
          },
        ],
      },
    ],
  },
];

export function getBuiltinModuleChangelogs(options?: {
  readonly coreVersion?: string;
  readonly serverVersion?: string;
  readonly workerVersion?: string | null;
  readonly uiVersion?: string;
  readonly cliVersion?: string;
  readonly tokensVersion?: string;
}): ModuleChangelog[] {
  const coreVer = options?.coreVersion ?? KINLOOM_CORE_VERSION;
  const versionsById: Record<BuiltinModuleChangelogRecord['id'], string> = {
    '@kinloom/core': coreVer,
    '@kinloom/server': options?.serverVersion ?? coreVer,
    '@kinloom/worker': options?.workerVersion ?? coreVer,
    '@kinloom/ui': options?.uiVersion ?? coreVer,
    '@kinloom/cli': options?.cliVersion ?? coreVer,
    '@kinloom/tokens': options?.tokensVersion ?? coreVer,
  };

  return BUILTIN_MODULE_CHANGELOGS.map((mod) => ({
    id: mod.id,
    name: mod.name,
    kind: 'module',
    current_version: versionsById[mod.id],
    entries: [...mod.entries],
  }));
}
