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
        version: '1.7.4',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.4.',
          },
        ],
      },
      {
        version: '1.7.3',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.3.',
          },
        ],
      },
      {
        version: '1.7.2',
        date: '2027-01-01',
        summary: 'Kinloom v1.7.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.2.',
          },
        ],
      },
      {
        version: '1.7.1',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.1.',
          },
        ],
      },
      {
        version: '1.7.0',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.0.',
          },
        ],
      },
      {
        version: '1.6.10',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.10.',
          },
        ],
      },
      {
        version: '1.6.9',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.9.',
          },
        ],
      },
      {
        version: '1.6.8',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.8.',
          },
        ],
      },
      {
        version: '1.6.7',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.7.',
          },
        ],
      },
      {
        version: '1.6.6',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.6.',
          },
        ],
      },
      {
        version: '1.6.5',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.5.',
          },
        ],
      },
      {
        version: '1.6.4',
        date: '2026-12-29',
        summary: 'Kinloom v1.6.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.4.',
          },
        ],
      },
      {
        version: '1.6.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.3.',
          },
        ],
      },
      {
        version: '1.6.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.2.',
          },
        ],
      },
      {
        version: '1.6.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.1.',
          },
        ],
      },
      {
        version: '1.6.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.0.',
          },
        ],
      },
      {
        version: '1.5.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.3.',
          },
        ],
      },
      {
        version: '1.5.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.2.',
          },
        ],
      },
      {
        version: '1.5.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.1.',
          },
        ],
      },
      {
        version: '1.5.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.0.',
          },
        ],
      },
      {
        version: '1.4.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.4.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.4.0.',
          },
        ],
      },
      {
        version: '1.3.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.3.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.3.0.',
          },
        ],
      },
      {
        version: '1.2.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.3.',
          },
        ],
      },
      {
        version: '1.2.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.2.',
          },
        ],
      },
      {
        version: '1.2.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.1.',
          },
        ],
      },
      {
        version: '1.2.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.0.',
          },
        ],
      },
      {
        version: '1.1.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.1.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.1.0.',
          },
        ],
      },
      {
        version: '1.0.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.0.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.0.0.',
          },
        ],
      },
      {
        version: '0.189.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.189.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.189.0.',
          },
        ],
      },
      {
        version: '0.188.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.188.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.188.0.',
          },
        ],
      },
      {
        version: '0.187.2',
        date: '2026-12-27',
        summary: 'Kinloom v0.187.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.2.',
          },
        ],
      },
      {
        version: '0.187.1',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.1.',
          },
        ],
      },
      {
        version: '0.187.0',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.0.',
          },
        ],
      },
      {
        version: '0.186.3',
        date: '2026-12-26',
        summary: 'Kinloom v0.186.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.3.',
          },
        ],
      },
      {
        version: '0.186.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.2.',
          },
        ],
      },
      {
        version: '0.186.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.1.',
          },
        ],
      },
      {
        version: '0.186.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.0.',
          },
        ],
      },
      {
        version: '0.185.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.2.',
          },
        ],
      },
      {
        version: '0.185.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.1.',
          },
        ],
      },
      {
        version: '0.185.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.0.',
          },
        ],
      },
      {
        version: '0.184.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.184.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.184.0.',
          },
        ],
      },
      {
        version: '0.183.3',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.3.',
          },
        ],
      },
      {
        version: '0.183.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.2.',
          },
        ],
      },
      {
        version: '0.183.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.1.',
          },
        ],
      },
      {
        version: '0.183.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.183.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.0.',
          },
        ],
      },
      {
        version: '0.182.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.182.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.182.0.',
          },
        ],
      },
      {
        version: '0.181.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.181.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.181.0.',
          },
        ],
      },
      {
        version: '0.180.1',
        date: '2026-12-24',
        summary: 'Kinloom v0.180.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.1.',
          },
        ],
      },
      {
        version: '0.180.0',
        date: '2026-12-23',
        summary: 'Kinloom v0.180.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.0.',
          },
        ],
      },
      {
        version: '0.179.2',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.2.',
          },
        ],
      },
      {
        version: '0.179.1',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.1.',
          },
        ],
      },
      {
        version: '0.179.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.0.',
          },
        ],
      },
      {
        version: '0.178.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.178.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.178.0.',
          },
        ],
      },
      {
        version: '0.177.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.177.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.177.0.',
          },
        ],
      },
      {
        version: '0.176.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.176.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.176.0.',
          },
        ],
      },
      {
        version: '0.175.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.3.',
          },
        ],
      },
      {
        version: '0.175.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.2.',
          },
        ],
      },
      {
        version: '0.175.1',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.1.',
          },
        ],
      },
      {
        version: '0.175.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.0.',
          },
        ],
      },
      {
        version: '0.174.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.174.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.174.0.',
          },
        ],
      },
      {
        version: '0.173.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.173.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.173.0.',
          },
        ],
      },
      {
        version: '0.172.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.3.',
          },
        ],
      },
      {
        version: '0.172.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.2.',
          },
        ],
      },
      {
        version: '0.172.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.1.',
          },
        ],
      },
      {
        version: '0.172.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.0.',
          },
        ],
      },
      {
        version: '0.171.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.1.',
          },
        ],
      },
      {
        version: '0.171.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.0.',
          },
        ],
      },
      {
        version: '0.170.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.170.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.170.0.',
          },
        ],
      },
      {
        version: '0.169.3',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.3.',
          },
        ],
      },
      {
        version: '0.169.2',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.2.',
          },
        ],
      },
      {
        version: '0.169.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.1.',
          },
        ],
      },
      {
        version: '0.169.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.0.',
          },
        ],
      },
      {
        version: '0.168.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.168.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.168.0.',
          },
        ],
      },
      {
        version: '0.167.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.167.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.167.0.',
          },
        ],
      },
      {
        version: '0.166.2',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.2.',
          },
        ],
      },
      {
        version: '0.166.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.1.',
          },
        ],
      },
      {
        version: '0.166.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.0.',
          },
        ],
      },
      {
        version: '0.165.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.165.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.165.0.',
          },
        ],
      },
      {
        version: '0.164.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.1.',
          },
        ],
      },
      {
        version: '0.164.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.0.',
          },
        ],
      },
      {
        version: '0.163.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.163.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.163.0.',
          },
        ],
      },
      {
        version: '0.162.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.162.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.162.0.',
          },
        ],
      },
      {
        version: '0.161.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.161.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.161.0.',
          },
        ],
      },
      {
        version: '0.160.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.160.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.160.0.',
          },
        ],
      },
      {
        version: '0.159.12',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.12 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.12.',
          },
        ],
      },
      {
        version: '0.159.11',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.11 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.11.',
          },
        ],
      },
      {
        version: '0.159.10',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.10.',
          },
        ],
      },
      {
        version: '0.159.9',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.9.',
          },
        ],
      },
      {
        version: '0.159.8',
        date: '2026-12-19',
        summary:
          'Added suffix byte-range resolution, media range error types, and discussion store claim/not-found contracts.',
        changes: [
          {
            category: 'added',
            text: 'Added suffix ranges to MediaByteRange, resolveMediaByteRange, MediaRangeNotSatisfiableError, and optional sha256 and etag fields on MediaStore.head.',
          },
          {
            category: 'added',
            text: 'Added DiscussionThreadNotFoundError, ClaimCompletionEmailDispatchInput, and ReleaseCompletionEmailClaimInput to the discussion store contract.',
          },
        ],
      },
      {
        version: '0.159.7',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.7.',
          },
        ],
      },
      {
        version: '0.159.6',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.6.',
          },
        ],
      },
      {
        version: '0.159.5',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.5.',
          },
        ],
      },
      {
        version: '0.159.4',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.4.',
          },
        ],
      },
      {
        version: '0.159.3',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.3.',
          },
        ],
      },
      {
        version: '0.159.2',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.2.',
          },
        ],
      },
      {
        version: '0.159.1',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.1.',
          },
        ],
      },
      {
        version: '0.159.0',
        date: '2026-12-18',
        summary:
          'Added Discussion Mode schemas, W3C TextQuoteSelector re-anchoring engine, first-class viewer role guards, and shared SSRF IP policy.',
        changes: [
          {
            category: 'added',
            text: 'Added discussion schemas, store contracts, and the W3C TextQuoteSelector re-anchoring engine under discussions/.',
          },
          {
            category: 'added',
            text: 'Added the first-class viewer role to authGuards.ts and access contracts.',
          },
          {
            category: 'changed',
            text: 'Extracted the pure SSRF IP classifier (ssrfIpPolicy.ts) for shared use across server, CLI, and book backend containers.',
          },
        ],
      },
      {
        version: '0.158.2',
        date: '2026-12-17',
        summary: 'Kinloom v0.158.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.158.2.',
          },
        ],
      },
      {
        version: '0.158.1',
        date: '2026-12-17',
        summary: 'Updated Kinloom Core version metadata and built-in module changelogs for Kinloom v0.158.1.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.158.1 and added v0.158.1 built-in module changelog entries.',
          },
        ],
      },
      {
        version: '0.158.0',
        date: '2026-12-17',
        summary: 'Updated Kinloom Core version metadata and built-in module changelogs for Kinloom v0.158.0.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.158.0 and added v0.158.0 built-in module changelog entries.',
          },
        ],
      },
      {
        version: '0.157.6',
        date: '2026-12-17',
        summary:
          'Bumped BOOK_TYPST_ENGINE_VERSION to 2.3.3 for balanced-parenthesis plate title formatting and linting.',
        changes: [
          {
            category: 'changed',
            text: 'Bumped BOOK_TYPST_ENGINE_VERSION to 2.3.3 in bookPublishing/contracts.ts and updated package version to 0.157.6.',
          },
        ],
      },
      {
        version: '0.157.5',
        date: '2026-12-16',
        summary:
          'Bumped BOOK_TYPST_ENGINE_VERSION to 2.3.2 and added streaming and multipart upload contracts to MediaStore.',
        changes: [
          {
            category: 'changed',
            text: 'Bumped BOOK_TYPST_ENGINE_VERSION to 2.3.2 in bookPublishing/contracts.ts and updated package version to 0.157.5.',
          },
          {
            category: 'added',
            text: 'Added MediaMultipartUploadHandle, MediaMultipartUploadedPart, Uint8Array body support, and optional multipart upload methods to MediaStore in contracts.ts.',
          },
        ],
      },
      {
        version: '0.157.4',
        date: '2026-12-16',
        summary: 'Added optional frontispiece metadata to the BookIrVolume contract for Kinloom v0.157.4.',
        changes: [
          {
            category: 'added',
            text: 'Added optional frontispiece metadata to BookIrVolume in bookPublishing/contracts.ts and updated package version to 0.157.4.',
          },
        ],
      },
      {
        version: '0.157.3',
        date: '2026-12-15',
        summary: 'Upgraded the Typst book publishing engine contract to 2.3.1 for Kinloom v0.157.3.',
        changes: [
          {
            category: 'changed',
            text: 'Bumped BOOK_TYPST_ENGINE_VERSION to 2.3.1 to match the upgraded Typst book layout engine and updated package version to 0.157.3.',
          },
        ],
      },
      {
        version: '0.157.2',
        date: '2026-12-15',
        summary:
          'Increased Open Graph card kicker and metadata typography for phone chat previews and upgraded test tooling.',
        changes: [
          {
            category: 'changed',
            text: 'Increased Open Graph card top kicker sizing (28px, 24px, 20px, 18px) and metadata line sizing (22px, 20px, 18px) so archive titles stay legible inside phone chat preview bubbles.',
          },
          {
            category: 'changed',
            text: 'Upgraded development and CI tooling to jsdom 31.3, Playwright 1.66, and CodeQL Actions v4.39.6.',
          },
        ],
      },
      {
        version: '0.157.1',
        date: '2026-12-15',
        summary:
          'Redesigned 1200x630 Open Graph cards, removed default Kinloom footer credit, and added portrait media lookup contracts.',
        changes: [
          {
            category: 'changed',
            text: 'Set brand.showFooterCredit default to false and removed the default "Built with Kinloom" footer credit when footerCredit is unset.',
          },
          {
            category: 'fixed',
            text: 'Fixed TrueType embedded font family mapping (Newsreader Medium, IBM Plex Mono SemiBold), proportional word-boundary wrapping with generous right-panel gutter, and face-safe top-aligned portrait framing (xMidYMin slice).',
          },
          {
            category: 'added',
            text: 'Added optional listPortraitMediaForPerson to EntityReadStore and raised the Open Graph vignette image byte cap to 2 MiB.',
          },
        ],
      },
      {
        version: '0.157.0',
        date: '2026-12-14',
        summary:
          'Added podcast RSS serialization, canonical-slug sitemap and JSON-LD helpers, fast book content hashing, calendar ICS fixes, self-hosted wall-print fonts, and event-media living privacy checks.',
        changes: [
          {
            category: 'added',
            text: 'Added podcast episode extraction and RSS feed serialization (podcast/extractEpisodes.ts, podcast/serializeRss.ts) with reference-year living-person privacy checks.',
          },
          {
            category: 'added',
            text: 'Added canonical-slug /sitemap.xml generation, living-only place filtering, /books route inclusion, and XSS-safe JSON-LD helpers in seo.ts.',
          },
          {
            category: 'added',
            text: 'Added fast canonical book content hashing (bookPublishing/contentHash.ts) and O(E+P+Y) archive year density computation with finite-integer guards in domain/timeSnapshot.ts.',
          },
          {
            category: 'added',
            text: 'Embedded self-hosted WOFF2 wall-print fonts with SIL OFL-1.1 notices and XML sanitization in prints/.',
          },
          {
            category: 'fixed',
            text: 'Anchored pre-1972 calendar ICS dates, added static export support, and blocked private tokens from third-party calendar links.',
          },
          {
            category: 'security',
            text: 'Inspected event media and source URLs in living-person privacy checks, delegated book source privacy redaction to filterSourcesForPrivacy, and fixed normalizePwaBaseUrl regular-expression backtracking.',
          },
        ],
      },
      {
        version: '0.156.0',
        date: '2026-12-13',
        summary:
          'Added NGSQ Modified Register multi-volume schemas, book-ledger.json v2 continuation contracts, and Tier 2 private-book minimal living member options.',
        changes: [
          {
            category: 'added',
            text: 'Added book-ledger.json v2 schemas (bookLedger.ts) and 60-year continuation engine contracts for multi-volume NGSQ Modified Register editions.',
          },
          {
            category: 'added',
            text: 'Added Tier 2 private-book minimal living member contracts (allowLivingPortraits: false) and hourglass/progenitor multi-volume sequencing options in schemas/config.ts and bookPublishing/contracts.ts.',
          },
        ],
      },
      {
        version: '0.155.0',
        date: '2026-12-13',
        summary:
          'Aligned module version with v0.155.0 native Typst book layout, rendered-PDF linter, and memory optimizations.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/core with Kinloom v0.155.0 book layout, rendered-PDF layout linting, and Typst memory optimizations.',
          },
        ],
      },
      {
        version: '0.154.1',
        date: '2026-12-12',
        summary: 'Kinloom v0.154.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.1.',
          },
        ],
      },
      {
        version: '0.154.0',
        date: '2026-12-10',
        summary: 'Kinloom v0.154.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.0.',
          },
        ],
      },
      {
        version: '0.153.2',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.2.',
          },
        ],
      },
      {
        version: '0.153.1',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.1.',
          },
        ],
      },
      {
        version: '0.153.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.153.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.0.',
          },
        ],
      },
      {
        version: '0.152.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.1.',
          },
        ],
      },
      {
        version: '0.152.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.0.',
          },
        ],
      },
      {
        version: '0.151.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.151.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.151.0.',
          },
        ],
      },
      {
        version: '0.150.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.150.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.150.0.',
          },
        ],
      },
      {
        version: '0.149.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.1.',
          },
        ],
      },
      {
        version: '0.149.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.0.',
          },
        ],
      },
      {
        version: '0.148.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.148.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.148.0.',
          },
        ],
      },
      {
        version: '0.147.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.147.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.147.0.',
          },
        ],
      },
      {
        version: '0.146.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.146.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.146.0.',
          },
        ],
      },
      {
        version: '0.145.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.145.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.145.0.',
          },
        ],
      },
      {
        version: '0.144.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.144.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.144.0.',
          },
        ],
      },
      {
        version: '0.143.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.1.',
          },
        ],
      },
      {
        version: '0.143.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.0.',
          },
        ],
      },
      {
        version: '0.142.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.2.',
          },
        ],
      },
      {
        version: '0.142.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.1.',
          },
        ],
      },
      {
        version: '0.142.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.0.',
          },
        ],
      },
      {
        version: '0.141.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.3.',
          },
        ],
      },
      {
        version: '0.141.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.2.',
          },
        ],
      },
      {
        version: '0.141.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.1.',
          },
        ],
      },
      {
        version: '0.141.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.0.',
          },
        ],
      },
      {
        version: '0.140.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.1.',
          },
        ],
      },
      {
        version: '0.140.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.0.',
          },
        ],
      },
      {
        version: '0.139.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.2.',
          },
        ],
      },
      {
        version: '0.139.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.1.',
          },
        ],
      },
      {
        version: '0.139.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.0.',
          },
        ],
      },
      {
        version: '0.138.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.138.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.138.0.',
          },
        ],
      },
      {
        version: '0.137.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.137.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.137.0.',
          },
        ],
      },
      {
        version: '0.136.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.1.',
          },
        ],
      },
      {
        version: '0.136.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.0.',
          },
        ],
      },
      {
        version: '0.135.9',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.9.',
          },
        ],
      },
      {
        version: '0.135.8',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.8.',
          },
        ],
      },
      {
        version: '0.135.7',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.7.',
          },
        ],
      },
      {
        version: '0.135.6',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.6.',
          },
        ],
      },
      {
        version: '0.135.5',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.5.',
          },
        ],
      },
      {
        version: '0.135.4',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.4.',
          },
        ],
      },
      {
        version: '0.135.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.3.',
          },
        ],
      },
      {
        version: '0.135.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.2.',
          },
        ],
      },
      {
        version: '0.135.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.1.',
          },
        ],
      },
      {
        version: '0.135.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.0.',
          },
        ],
      },
      {
        version: '0.134.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.1.',
          },
        ],
      },
      {
        version: '0.134.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.0.',
          },
        ],
      },
      {
        version: '0.133.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.133.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.1.',
          },
        ],
      },
      {
        version: '0.133.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.133.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.0.',
          },
        ],
      },
      {
        version: '0.132.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.1.',
          },
        ],
      },
      {
        version: '0.132.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.0.',
          },
        ],
      },
      {
        version: '0.131.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.131.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.131.0.',
          },
        ],
      },
      {
        version: '0.130.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.2.',
          },
        ],
      },
      {
        version: '0.130.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.1.',
          },
        ],
      },
      {
        version: '0.130.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.0.',
          },
        ],
      },
      {
        version: '0.129.3',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.3.',
          },
        ],
      },
      {
        version: '0.129.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.2.',
          },
        ],
      },
      {
        version: '0.129.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.1.',
          },
        ],
      },
      {
        version: '0.129.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.129.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.0.',
          },
        ],
      },
      {
        version: '0.128.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.6.',
          },
        ],
      },
      {
        version: '0.128.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.5.',
          },
        ],
      },
      {
        version: '0.128.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.4.',
          },
        ],
      },
      {
        version: '0.128.3',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.3.',
          },
        ],
      },
      {
        version: '0.128.2',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.2.',
          },
        ],
      },
      {
        version: '0.128.1',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.1.',
          },
        ],
      },
      {
        version: '0.128.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.0.',
          },
        ],
      },
      {
        version: '0.127.9',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.9.',
          },
        ],
      },
      {
        version: '0.127.8',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.8.',
          },
        ],
      },
      {
        version: '0.127.7',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.7.',
          },
        ],
      },
      {
        version: '0.127.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.6.',
          },
        ],
      },
      {
        version: '0.127.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.5.',
          },
        ],
      },
      {
        version: '0.127.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.4.',
          },
        ],
      },
      {
        version: '0.127.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.3.',
          },
        ],
      },
      {
        version: '0.127.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.2.',
          },
        ],
      },
      {
        version: '0.127.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.1.',
          },
        ],
      },
      {
        version: '0.127.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.0.',
          },
        ],
      },
      {
        version: '0.126.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.126.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.126.0.',
          },
        ],
      },
      {
        version: '0.125.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.2.',
          },
        ],
      },
      {
        version: '0.125.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.1.',
          },
        ],
      },
      {
        version: '0.125.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.0.',
          },
        ],
      },
      {
        version: '0.124.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.124.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.124.0.',
          },
        ],
      },
      {
        version: '0.123.10',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.10.',
          },
        ],
      },
      {
        version: '0.123.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.9.',
          },
        ],
      },
      {
        version: '0.123.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.8.',
          },
        ],
      },
      {
        version: '0.123.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.7.',
          },
        ],
      },
      {
        version: '0.123.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.6.',
          },
        ],
      },
      {
        version: '0.123.5',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.5.',
          },
        ],
      },
      {
        version: '0.123.4',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.4.',
          },
        ],
      },
      {
        version: '0.123.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.3.',
          },
        ],
      },
      {
        version: '0.123.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.2.',
          },
        ],
      },
      {
        version: '0.123.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.1.',
          },
        ],
      },
      {
        version: '0.123.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.0.',
          },
        ],
      },
      {
        version: '0.122.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.9.',
          },
        ],
      },
      {
        version: '0.122.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.8.',
          },
        ],
      },
      {
        version: '0.122.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.7.',
          },
        ],
      },
      {
        version: '0.122.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.6.',
          },
        ],
      },
      {
        version: '0.122.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.5.',
          },
        ],
      },
      {
        version: '0.122.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.4.',
          },
        ],
      },
      {
        version: '0.122.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.3.',
          },
        ],
      },
      {
        version: '0.122.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.2.',
          },
        ],
      },
      {
        version: '0.122.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.1.',
          },
        ],
      },
      {
        version: '0.122.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.0.',
          },
        ],
      },
      {
        version: '0.121.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.121.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.121.0.',
          },
        ],
      },
      {
        version: '0.120.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.120.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.120.0.',
          },
        ],
      },
      {
        version: '0.119.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.119.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.119.0.',
          },
        ],
      },
      {
        version: '0.118.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.118.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.118.0.',
          },
        ],
      },
      {
        version: '0.117.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.2.',
          },
        ],
      },
      {
        version: '0.117.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.1.',
          },
        ],
      },
      {
        version: '0.117.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.0.',
          },
        ],
      },
      {
        version: '0.116.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.116.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.116.0.',
          },
        ],
      },
      {
        version: '0.115.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.2.',
          },
        ],
      },
      {
        version: '0.115.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.1.',
          },
        ],
      },
      {
        version: '0.115.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.0.',
          },
        ],
      },
      {
        version: '0.114.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.5.',
          },
        ],
      },
      {
        version: '0.114.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.4.',
          },
        ],
      },
      {
        version: '0.114.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.3.',
          },
        ],
      },
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Hardened OAuth consent CSP and AI Assistants onboarding guidance.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned module version with v0.114.2 MCP OAuth consent CSP fix and Meta Muse onboarding updates.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Aligned module version with v0.114.1 WebMCP navigation fix.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned module version with v0.114.1 WebMcpShellBridge render-loop fix.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Aligned module version with built-in stateless OAuth 2.1 support for Remote MCP.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned module version with v0.114.0 built-in stateless OAuth 2.1 + PKCE (S256) + CIMD/DCR release.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Exported ArchiveMcpAuthMode contract for live AI Assistants auth-mode adaptation.',
        changes: [
          {
            category: 'added',
            text: 'Exported ArchiveMcpAuthMode and capabilities.mcpAuthMode contract from @kinloom/core.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary: 'Added runtime-agnostic AI assistant tool contribution seam for MCP and WebMCP plugins.',
        changes: [
          {
            category: 'added',
            text: 'Added KinloomMcpToolContribution, KinloomMcpResourceContribution, KinloomMcpPromptContribution, and KinloomWebMcpToolContribution contracts plus shared Zod schemas.',
          },
          {
            category: 'added',
            text: "Added namespaceAgentToolName and privacy guarantee types ('deceased_only' and 'respects_archive_mode') with archive:admin structurally excluded.",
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
        version: '1.7.4',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.4.',
          },
        ],
      },
      {
        version: '1.7.3',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.3.',
          },
        ],
      },
      {
        version: '1.7.2',
        date: '2027-01-01',
        summary: 'Kinloom v1.7.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.2.',
          },
        ],
      },
      {
        version: '1.7.1',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.1.',
          },
        ],
      },
      {
        version: '1.7.0',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.0.',
          },
        ],
      },
      {
        version: '1.6.10',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.10.',
          },
        ],
      },
      {
        version: '1.6.9',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.9.',
          },
        ],
      },
      {
        version: '1.6.8',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.8.',
          },
        ],
      },
      {
        version: '1.6.7',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.7.',
          },
        ],
      },
      {
        version: '1.6.6',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.6.',
          },
        ],
      },
      {
        version: '1.6.5',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.5.',
          },
        ],
      },
      {
        version: '1.6.4',
        date: '2026-12-29',
        summary: 'Kinloom v1.6.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.4.',
          },
        ],
      },
      {
        version: '1.6.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.3.',
          },
        ],
      },
      {
        version: '1.6.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.2.',
          },
        ],
      },
      {
        version: '1.6.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.1.',
          },
        ],
      },
      {
        version: '1.6.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.0.',
          },
        ],
      },
      {
        version: '1.5.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.3.',
          },
        ],
      },
      {
        version: '1.5.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.2.',
          },
        ],
      },
      {
        version: '1.5.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.1.',
          },
        ],
      },
      {
        version: '1.5.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.0.',
          },
        ],
      },
      {
        version: '1.4.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.4.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.4.0.',
          },
        ],
      },
      {
        version: '1.3.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.3.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.3.0.',
          },
        ],
      },
      {
        version: '1.2.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.3.',
          },
        ],
      },
      {
        version: '1.2.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.2.',
          },
        ],
      },
      {
        version: '1.2.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.1.',
          },
        ],
      },
      {
        version: '1.2.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.0.',
          },
        ],
      },
      {
        version: '1.1.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.1.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.1.0.',
          },
        ],
      },
      {
        version: '1.0.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.0.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.0.0.',
          },
        ],
      },
      {
        version: '0.189.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.189.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.189.0.',
          },
        ],
      },
      {
        version: '0.188.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.188.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.188.0.',
          },
        ],
      },
      {
        version: '0.187.2',
        date: '2026-12-27',
        summary: 'Kinloom v0.187.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.2.',
          },
        ],
      },
      {
        version: '0.187.1',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.1.',
          },
        ],
      },
      {
        version: '0.187.0',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.0.',
          },
        ],
      },
      {
        version: '0.186.3',
        date: '2026-12-26',
        summary: 'Kinloom v0.186.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.3.',
          },
        ],
      },
      {
        version: '0.186.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.2.',
          },
        ],
      },
      {
        version: '0.186.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.1.',
          },
        ],
      },
      {
        version: '0.186.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.0.',
          },
        ],
      },
      {
        version: '0.185.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.2.',
          },
        ],
      },
      {
        version: '0.185.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.1.',
          },
        ],
      },
      {
        version: '0.185.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.0.',
          },
        ],
      },
      {
        version: '0.184.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.184.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.184.0.',
          },
        ],
      },
      {
        version: '0.183.3',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.3.',
          },
        ],
      },
      {
        version: '0.183.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.2.',
          },
        ],
      },
      {
        version: '0.183.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.1.',
          },
        ],
      },
      {
        version: '0.183.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.183.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.0.',
          },
        ],
      },
      {
        version: '0.182.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.182.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.182.0.',
          },
        ],
      },
      {
        version: '0.181.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.181.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.181.0.',
          },
        ],
      },
      {
        version: '0.180.1',
        date: '2026-12-24',
        summary: 'Kinloom v0.180.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.1.',
          },
        ],
      },
      {
        version: '0.180.0',
        date: '2026-12-23',
        summary: 'Kinloom v0.180.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.0.',
          },
        ],
      },
      {
        version: '0.179.2',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.2.',
          },
        ],
      },
      {
        version: '0.179.1',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.1.',
          },
        ],
      },
      {
        version: '0.179.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.0.',
          },
        ],
      },
      {
        version: '0.178.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.178.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.178.0.',
          },
        ],
      },
      {
        version: '0.177.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.177.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.177.0.',
          },
        ],
      },
      {
        version: '0.176.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.176.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.176.0.',
          },
        ],
      },
      {
        version: '0.175.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.3.',
          },
        ],
      },
      {
        version: '0.175.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.2.',
          },
        ],
      },
      {
        version: '0.175.1',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.1.',
          },
        ],
      },
      {
        version: '0.175.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.0.',
          },
        ],
      },
      {
        version: '0.174.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.174.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.174.0.',
          },
        ],
      },
      {
        version: '0.173.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.173.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.173.0.',
          },
        ],
      },
      {
        version: '0.172.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.3.',
          },
        ],
      },
      {
        version: '0.172.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.2.',
          },
        ],
      },
      {
        version: '0.172.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.1.',
          },
        ],
      },
      {
        version: '0.172.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.0.',
          },
        ],
      },
      {
        version: '0.171.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.1.',
          },
        ],
      },
      {
        version: '0.171.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.0.',
          },
        ],
      },
      {
        version: '0.170.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.170.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.170.0.',
          },
        ],
      },
      {
        version: '0.169.3',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.3.',
          },
        ],
      },
      {
        version: '0.169.2',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.2.',
          },
        ],
      },
      {
        version: '0.169.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.1.',
          },
        ],
      },
      {
        version: '0.169.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.0.',
          },
        ],
      },
      {
        version: '0.168.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.168.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.168.0.',
          },
        ],
      },
      {
        version: '0.167.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.167.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.167.0.',
          },
        ],
      },
      {
        version: '0.166.2',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.2.',
          },
        ],
      },
      {
        version: '0.166.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.1.',
          },
        ],
      },
      {
        version: '0.166.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.0.',
          },
        ],
      },
      {
        version: '0.165.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.165.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.165.0.',
          },
        ],
      },
      {
        version: '0.164.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.1.',
          },
        ],
      },
      {
        version: '0.164.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.0.',
          },
        ],
      },
      {
        version: '0.163.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.163.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.163.0.',
          },
        ],
      },
      {
        version: '0.162.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.162.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.162.0.',
          },
        ],
      },
      {
        version: '0.161.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.161.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.161.0.',
          },
        ],
      },
      {
        version: '0.160.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.160.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.160.0.',
          },
        ],
      },
      {
        version: '0.159.12',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.12 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.12.',
          },
        ],
      },
      {
        version: '0.159.11',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.11 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.11.',
          },
        ],
      },
      {
        version: '0.159.10',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.10.',
          },
        ],
      },
      {
        version: '0.159.9',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.9.',
          },
        ],
      },
      {
        version: '0.159.8',
        date: '2026-12-19',
        summary:
          'Hardened discussion privacy checks, completion email dispatch locks, and media HEAD/304/Server-Timing handling.',
        changes: [
          {
            category: 'security',
            text: 'Hardened DiscussionService living-person privacy checks, author comment rate limiting via countRecentCommentsByAuthor, and completion email claim/release handling.',
          },
          {
            category: 'added',
            text: 'Added HTTP HEAD, If-None-Match 304 Not Modified responses with canonical ETags, single-read byte-range resolution, and split d1/r2 Server-Timing spans on media routes.',
          },
          {
            category: 'fixed',
            text: 'Normalized discussion thread deep links to fall back to entity ID for living-linked entities.',
          },
        ],
      },
      {
        version: '0.159.7',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.7.',
          },
        ],
      },
      {
        version: '0.159.6',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.6.',
          },
        ],
      },
      {
        version: '0.159.5',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.5.',
          },
        ],
      },
      {
        version: '0.159.4',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.4.',
          },
        ],
      },
      {
        version: '0.159.3',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.3.',
          },
        ],
      },
      {
        version: '0.159.2',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.2.',
          },
        ],
      },
      {
        version: '0.159.1',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.1.',
          },
        ],
      },
      {
        version: '0.159.0',
        date: '2026-12-18',
        summary:
          'Added Discussion Mode service and routes, Researcher Queue APIs, first-class viewer role enforcement, and Resend completion emails.',
        changes: [
          {
            category: 'added',
            text: 'Added DiscussionService, discussion HTTP routes, and the in-memory discussion store adapter for narrative and photo region annotations.',
          },
          {
            category: 'added',
            text: 'Added Resend research completion email notifications (researchCompletionEmail.ts) and Researcher Queue workflows.',
          },
          {
            category: 'changed',
            text: 'Enforced the first-class viewer role across auth middleware, access stores, admin routes, and wiki routes.',
          },
        ],
      },
      {
        version: '0.158.2',
        date: '2026-12-17',
        summary: 'Kinloom v0.158.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.158.2.',
          },
        ],
      },
      {
        version: '0.158.1',
        date: '2026-12-17',
        summary:
          'Clarified the magic-link Continue confirmation page copy and exported buildMagicLinkConfirmationHtml for Kinloom v0.158.1.',
        changes: [
          {
            category: 'changed',
            text: 'Clarified the magic-link confirmation page instructions in authRoutes.ts to guide visitors to select Continue and finish signing in.',
          },
          {
            category: 'added',
            text: 'Exported buildMagicLinkConfirmationHtml from @kinloom/server so welcome-guide capture renders the exact server confirmation page.',
          },
        ],
      },
      {
        version: '0.158.0',
        date: '2026-12-17',
        summary: 'Updated Kinloom Server version metadata for Kinloom v0.158.0.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.158.0 to stay synchronized with the Kinloom v0.158.0 release.',
          },
        ],
      },
      {
        version: '0.157.6',
        date: '2026-12-17',
        summary: 'Updated Kinloom Server version metadata for Kinloom v0.157.6.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.6 to stay synchronized with the Kinloom v0.157.6 release.',
          },
        ],
      },
      {
        version: '0.157.5',
        date: '2026-12-16',
        summary:
          'Added private-archive CI media authentication with living-person privacy redaction, O(1) streaming and multipart book artifact uploads, and embedded PDF image counts.',
        changes: [
          {
            category: 'security',
            text: 'Added authenticated CI media reads with living-person privacy redaction on the book backend control plane so private archives keep living portraits and restricted media protected during remote builds.',
          },
          {
            category: 'added',
            text: 'Added O(1) streaming and multipart artifact upload endpoints in backendControlPlane.ts alongside in-memory multipart MediaStore support for large book builds.',
          },
          {
            category: 'added',
            text: 'Added embeddedImageCount inspection to inspectPdfPrepress in pdfEngine.ts to support fail-closed picture-embedding publish gates.',
          },
        ],
      },
      {
        version: '0.157.4',
        date: '2026-12-16',
        summary:
          'Hardened Typst book publishing for large archives with pure human-name headings, O(1) batched layout queries, balanced two-column continuations and A-Z indexes, full-width trailing exhibit cards, cleaner provenance punctuation, and a 27-rule layout linter.',
        changes: [
          {
            category: 'changed',
            text: 'Removed "#" register prefixes from printed headings and cross-references so dossier headings display pure human names, and promoted trailing single exhibit cards to full width.',
          },
          {
            category: 'fixed',
            text: 'Replaced per-block Typst layout queries with O(1) batched queries to eliminate 3 GiB out-of-memory failures on large archives, balanced two-column continuations and strict A-Z name/place indexes, hardened widow and cross-volume guards, and cleaned archival provenance punctuation.',
          },
          {
            category: 'added',
            text: 'Expanded layoutLinter.ts to 27 automated PDF layout rules with per-rule ruleCoverage reporting (evaluated versus skipped counts) alongside the book:preview verification workbench.',
          },
        ],
      },
      {
        version: '0.157.3',
        date: '2026-12-15',
        summary: 'Updated Kinloom Server version metadata for Kinloom v0.157.3.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.3 to stay synchronized with the Kinloom v0.157.3 release.',
          },
        ],
      },
      {
        version: '0.157.2',
        date: '2026-12-15',
        summary:
          'Fixed Family Guest Pass Open Graph link previews for Android, Google Messages, and Accept: */* unfurlers.',
        changes: [
          {
            category: 'fixed',
            text: 'Served rewritten HTML with custom Open Graph metadata and signed preview image URLs by default for /invite/:token?next=... requests from Accept: */* unfurlers without consuming guest pass uses.',
          },
          {
            category: 'fixed',
            text: 'Preserved JSON responses for explicit Accept: application/json requests and guarded /api/auth/invite/:token against mobile link-preview user agents redeeming guest passes.',
          },
        ],
      },
      {
        version: '0.157.1',
        date: '2026-12-15',
        summary:
          'Fixed dynamic Open Graph portrait failover and SQLite missing-column detection for book publishing hash caches.',
        changes: [
          {
            category: 'fixed',
            text: 'Added thumb_url to portrait_url to linked portrait media failover for dynamic Open Graph cards, excluded resvg-unsupported WebP vignette candidates, and raised the input vignette cap to 2 MiB.',
          },
          {
            category: 'fixed',
            text: 'Updated isMissingHashCacheColumnError in the book publishing state store to recognize SQLite INSERT missing-column wording.',
          },
          {
            category: 'added',
            text: 'Implemented listPortraitMediaForPerson in the in-memory entity store.',
          },
        ],
      },
      {
        version: '0.157.0',
        date: '2026-12-14',
        summary:
          'Added signed social preview keys, built-in podcast RSS and audio range support, book showcase caching and Aho-Corasick mention matching, and security and living-person privacy hardening.',
        changes: [
          {
            category: 'added',
            text: 'Added signed ?og=v1.<hmac> social preview keys for private direct and guest share links, full-route Open Graph metadata rewriting, and dynamic 1200x630 PNG preview cards with living-name scrubbing and deleted-entity filtering.',
          },
          {
            category: 'added',
            text: 'Added built-in RSS podcast feed routes with tokenized audio enclosures, HEAD support, and 206 partial-content range responses.',
          },
          {
            category: 'added',
            text: 'Added revision-plus-config hash caching (migration 0003) and strict migration validation for book publishing, and replaced mention alternation regexes with an Aho-Corasick matcher.',
          },
          {
            category: 'added',
            text: 'Added CSP-safe iframe PDF framing opt-in (SAMEORIGIN) for book showcase editions and enriched invite preview cards with redacted destination metadata.',
          },
          {
            category: 'security',
            text: 'Removed CSRF exemptions on book control-plane routes, hardened book artifact publish validation, scoped book media tokens, enforced living-portrait policy, validated Cloudflare Container URLs, hardened GitHub Actions workflow YAML rendering, and enforced full FROM-clause and CTAS scoping in the plugin SQL guard.',
          },
          {
            category: 'security',
            text: 'Enforced living-person redaction across MCP tools, sibling plugins, and pageVisitStats, and reused parsedBundle in the MCP server plugin with an immutability guard.',
          },
          {
            category: 'changed',
            text: 'Batched observability slug lookups with narrative subject filtering and InMemory/D1 precedence parity.',
          },
        ],
      },
      {
        version: '0.156.0',
        date: '2026-12-13',
        summary:
          'Added NGSQ Modified Register multi-volume sequencing, Prototype v2 margin rail, Tier 2 private-book minimal living members, and numeric EDTF chronological sorting.',
        changes: [
          {
            category: 'added',
            text: 'Added NGSQ Modified Register multi-volume sequencing (hourglass and progenitor modes), book-ledger.json v2 60-year continuation engine, 2-page Modern Family Quick Finder, inline partner dossiers, shared-spread compact living units, and register-number running headers.',
          },
          {
            category: 'added',
            text: 'Added Prototype v2 first-page margin rail with gold-rule orientation callout, two-line vital ledger, and tabular-numeral kinship ledger with right-aligned folios.',
          },
          {
            category: 'added',
            text: 'Added Tier 2 private-book minimal living member rendering (name, birth year, and kinship links only, with allowLivingPortraits: false) and aligned server edition hashing with the CLI.',
          },
          {
            category: 'fixed',
            text: 'Sorted EDTF dates numerically during book compilation and preserved adjacent married-couple boundaries across volume splits.',
          },
        ],
      },
      {
        version: '0.155.0',
        date: '2026-12-13',
        summary:
          'Replaced manual Typst chunking with native column flow, added rendered-PDF layout linting, and optimized Typst compile memory.',
        changes: [
          {
            category: 'fixed',
            text: 'Replaced manual Typst chunking with native #columns(...) and #kin-flow-cols continuation flow, state-driven continuation banners, Pass-1 opener-spill self-healing, breakable hanging-indent endnotes, token-wrap guards, and Pass-2 final-column balancing.',
          },
          {
            category: 'added',
            text: 'Added rendered-PDF layout linter (layoutLinter.ts and scripts/lint-book-layout.mjs) with property-based and differential layout tests (bookLayoutLinter.test.ts) wired into CI with Typst 0.15.1 and Poppler pdftotext.',
          },
          {
            category: 'changed',
            text: 'Optimized Typst memory usage via #kin-flow-cols >24 bypass, coordinate-identical --input kinloom-stub-images=true geometry stubs, and a serialized typst-pdf Vitest project.',
          },
        ],
      },
      {
        version: '0.154.1',
        date: '2026-12-12',
        summary: 'Kinloom v0.154.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.1.',
          },
        ],
      },
      {
        version: '0.154.0',
        date: '2026-12-10',
        summary: 'Kinloom v0.154.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.0.',
          },
        ],
      },
      {
        version: '0.153.2',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.2.',
          },
        ],
      },
      {
        version: '0.153.1',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.1.',
          },
        ],
      },
      {
        version: '0.153.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.153.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.0.',
          },
        ],
      },
      {
        version: '0.152.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.1.',
          },
        ],
      },
      {
        version: '0.152.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.0.',
          },
        ],
      },
      {
        version: '0.151.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.151.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.151.0.',
          },
        ],
      },
      {
        version: '0.150.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.150.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.150.0.',
          },
        ],
      },
      {
        version: '0.149.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.1.',
          },
        ],
      },
      {
        version: '0.149.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.0.',
          },
        ],
      },
      {
        version: '0.148.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.148.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.148.0.',
          },
        ],
      },
      {
        version: '0.147.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.147.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.147.0.',
          },
        ],
      },
      {
        version: '0.146.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.146.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.146.0.',
          },
        ],
      },
      {
        version: '0.145.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.145.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.145.0.',
          },
        ],
      },
      {
        version: '0.144.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.144.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.144.0.',
          },
        ],
      },
      {
        version: '0.143.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.1.',
          },
        ],
      },
      {
        version: '0.143.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.0.',
          },
        ],
      },
      {
        version: '0.142.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.2.',
          },
        ],
      },
      {
        version: '0.142.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.1.',
          },
        ],
      },
      {
        version: '0.142.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.0.',
          },
        ],
      },
      {
        version: '0.141.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.3.',
          },
        ],
      },
      {
        version: '0.141.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.2.',
          },
        ],
      },
      {
        version: '0.141.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.1.',
          },
        ],
      },
      {
        version: '0.141.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.0.',
          },
        ],
      },
      {
        version: '0.140.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.1.',
          },
        ],
      },
      {
        version: '0.140.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.0.',
          },
        ],
      },
      {
        version: '0.139.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.2.',
          },
        ],
      },
      {
        version: '0.139.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.1.',
          },
        ],
      },
      {
        version: '0.139.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.0.',
          },
        ],
      },
      {
        version: '0.138.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.138.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.138.0.',
          },
        ],
      },
      {
        version: '0.137.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.137.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.137.0.',
          },
        ],
      },
      {
        version: '0.136.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.1.',
          },
        ],
      },
      {
        version: '0.136.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.0.',
          },
        ],
      },
      {
        version: '0.135.9',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.9.',
          },
        ],
      },
      {
        version: '0.135.8',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.8.',
          },
        ],
      },
      {
        version: '0.135.7',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.7.',
          },
        ],
      },
      {
        version: '0.135.6',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.6.',
          },
        ],
      },
      {
        version: '0.135.5',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.5.',
          },
        ],
      },
      {
        version: '0.135.4',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.4.',
          },
        ],
      },
      {
        version: '0.135.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.3.',
          },
        ],
      },
      {
        version: '0.135.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.2.',
          },
        ],
      },
      {
        version: '0.135.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.1.',
          },
        ],
      },
      {
        version: '0.135.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.0.',
          },
        ],
      },
      {
        version: '0.134.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.1.',
          },
        ],
      },
      {
        version: '0.134.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.0.',
          },
        ],
      },
      {
        version: '0.133.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.133.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.1.',
          },
        ],
      },
      {
        version: '0.133.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.133.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.0.',
          },
        ],
      },
      {
        version: '0.132.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.1.',
          },
        ],
      },
      {
        version: '0.132.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.0.',
          },
        ],
      },
      {
        version: '0.131.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.131.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.131.0.',
          },
        ],
      },
      {
        version: '0.130.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.2.',
          },
        ],
      },
      {
        version: '0.130.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.1.',
          },
        ],
      },
      {
        version: '0.130.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.0.',
          },
        ],
      },
      {
        version: '0.129.3',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.3.',
          },
        ],
      },
      {
        version: '0.129.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.2.',
          },
        ],
      },
      {
        version: '0.129.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.1.',
          },
        ],
      },
      {
        version: '0.129.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.129.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.0.',
          },
        ],
      },
      {
        version: '0.128.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.6.',
          },
        ],
      },
      {
        version: '0.128.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.5.',
          },
        ],
      },
      {
        version: '0.128.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.4.',
          },
        ],
      },
      {
        version: '0.128.3',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.3.',
          },
        ],
      },
      {
        version: '0.128.2',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.2.',
          },
        ],
      },
      {
        version: '0.128.1',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.1.',
          },
        ],
      },
      {
        version: '0.128.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.0.',
          },
        ],
      },
      {
        version: '0.127.9',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.9.',
          },
        ],
      },
      {
        version: '0.127.8',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.8.',
          },
        ],
      },
      {
        version: '0.127.7',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.7.',
          },
        ],
      },
      {
        version: '0.127.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.6.',
          },
        ],
      },
      {
        version: '0.127.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.5.',
          },
        ],
      },
      {
        version: '0.127.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.4.',
          },
        ],
      },
      {
        version: '0.127.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.3.',
          },
        ],
      },
      {
        version: '0.127.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.2.',
          },
        ],
      },
      {
        version: '0.127.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.1.',
          },
        ],
      },
      {
        version: '0.127.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.0.',
          },
        ],
      },
      {
        version: '0.126.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.126.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.126.0.',
          },
        ],
      },
      {
        version: '0.125.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.2.',
          },
        ],
      },
      {
        version: '0.125.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.1.',
          },
        ],
      },
      {
        version: '0.125.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.0.',
          },
        ],
      },
      {
        version: '0.124.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.124.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.124.0.',
          },
        ],
      },
      {
        version: '0.123.10',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.10.',
          },
        ],
      },
      {
        version: '0.123.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.9.',
          },
        ],
      },
      {
        version: '0.123.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.8.',
          },
        ],
      },
      {
        version: '0.123.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.7.',
          },
        ],
      },
      {
        version: '0.123.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.6.',
          },
        ],
      },
      {
        version: '0.123.5',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.5.',
          },
        ],
      },
      {
        version: '0.123.4',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.4.',
          },
        ],
      },
      {
        version: '0.123.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.3.',
          },
        ],
      },
      {
        version: '0.123.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.2.',
          },
        ],
      },
      {
        version: '0.123.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.1.',
          },
        ],
      },
      {
        version: '0.123.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.0.',
          },
        ],
      },
      {
        version: '0.122.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.9.',
          },
        ],
      },
      {
        version: '0.122.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.8.',
          },
        ],
      },
      {
        version: '0.122.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.7.',
          },
        ],
      },
      {
        version: '0.122.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.6.',
          },
        ],
      },
      {
        version: '0.122.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.5.',
          },
        ],
      },
      {
        version: '0.122.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.4.',
          },
        ],
      },
      {
        version: '0.122.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.3.',
          },
        ],
      },
      {
        version: '0.122.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.2.',
          },
        ],
      },
      {
        version: '0.122.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.1.',
          },
        ],
      },
      {
        version: '0.122.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.0.',
          },
        ],
      },
      {
        version: '0.121.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.121.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.121.0.',
          },
        ],
      },
      {
        version: '0.120.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.120.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.120.0.',
          },
        ],
      },
      {
        version: '0.119.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.119.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.119.0.',
          },
        ],
      },
      {
        version: '0.118.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.118.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.118.0.',
          },
        ],
      },
      {
        version: '0.117.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.2.',
          },
        ],
      },
      {
        version: '0.117.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.1.',
          },
        ],
      },
      {
        version: '0.117.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.0.',
          },
        ],
      },
      {
        version: '0.116.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.116.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.116.0.',
          },
        ],
      },
      {
        version: '0.115.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.2.',
          },
        ],
      },
      {
        version: '0.115.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.1.',
          },
        ],
      },
      {
        version: '0.115.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.0.',
          },
        ],
      },
      {
        version: '0.114.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.5.',
          },
        ],
      },
      {
        version: '0.114.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.4.',
          },
        ],
      },
      {
        version: '0.114.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.3.',
          },
        ],
      },
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Fixed OAuth consent page CSP blocking redirects to external AI assistant callbacks.',
        changes: [
          {
            category: 'fixed',
            text: 'Removed restrictive form-action CSP directive on /oauth/authorize consent responses so external AI client redirects succeed.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Aligned module version with v0.114.1 WebMCP navigation fix.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned module version with v0.114.1 WebMcpShellBridge render-loop fix.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Added built-in stateless OAuth 2.1 + PKCE (S256) + CIMD/DCR sign-in for Remote MCP.',
        changes: [
          {
            category: 'added',
            text: 'Added built-in stateless OAuth 2.1 endpoints (/.well-known/oauth-authorization-server, /oauth/register, /oauth/authorize, /oauth/token) enabled by default (builtin_oauth_enabled: true) with zero extra D1 tables.',
          },
          {
            category: 'security',
            text: 'Signed klm_oauth_ access tokens, short-lived authorization codes, and consent CSRF tokens with HMAC-SHA256 derived from SESSION_SECRET.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Exposed live capabilities.mcpAuthMode from server session capabilities.',
        changes: [
          {
            category: 'fixed',
            text: "Computed and returned live capabilities.mcpAuthMode ('oauth', 'bearer', or 'public_anonymous') so /ai-assistants matches active archive settings.",
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary: 'Added off-by-default Remote MCP 2026-07-28 server plugin (kinloom-mcp-server).',
        changes: [
          {
            category: 'added',
            text: 'Added createMcpServerPlugin serving stateless POST /mcp with 11 read-only archival tools, 2 core kinloom:// resources, 4 research prompts, and sibling plugin aggregation.',
          },
          {
            category: 'security',
            text: 'Enforced living-person redaction via BundleReadService, Origin DNS-rebinding checks, browser-cookie rejection, sliding-window rate limits, and 64 KB payload caps.',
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
        version: '1.7.4',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.4.',
          },
        ],
      },
      {
        version: '1.7.3',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.3.',
          },
        ],
      },
      {
        version: '1.7.2',
        date: '2027-01-01',
        summary: 'Kinloom v1.7.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.2.',
          },
        ],
      },
      {
        version: '1.7.1',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.1.',
          },
        ],
      },
      {
        version: '1.7.0',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.0.',
          },
        ],
      },
      {
        version: '1.6.10',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.10.',
          },
        ],
      },
      {
        version: '1.6.9',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.9.',
          },
        ],
      },
      {
        version: '1.6.8',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.8.',
          },
        ],
      },
      {
        version: '1.6.7',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.7.',
          },
        ],
      },
      {
        version: '1.6.6',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.6.',
          },
        ],
      },
      {
        version: '1.6.5',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.5.',
          },
        ],
      },
      {
        version: '1.6.4',
        date: '2026-12-29',
        summary: 'Kinloom v1.6.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.4.',
          },
        ],
      },
      {
        version: '1.6.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.3.',
          },
        ],
      },
      {
        version: '1.6.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.2.',
          },
        ],
      },
      {
        version: '1.6.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.1.',
          },
        ],
      },
      {
        version: '1.6.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.0.',
          },
        ],
      },
      {
        version: '1.5.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.3.',
          },
        ],
      },
      {
        version: '1.5.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.2.',
          },
        ],
      },
      {
        version: '1.5.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.1.',
          },
        ],
      },
      {
        version: '1.5.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.0.',
          },
        ],
      },
      {
        version: '1.4.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.4.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.4.0.',
          },
        ],
      },
      {
        version: '1.3.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.3.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.3.0.',
          },
        ],
      },
      {
        version: '1.2.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.3.',
          },
        ],
      },
      {
        version: '1.2.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.2.',
          },
        ],
      },
      {
        version: '1.2.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.1.',
          },
        ],
      },
      {
        version: '1.2.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.0.',
          },
        ],
      },
      {
        version: '1.1.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.1.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.1.0.',
          },
        ],
      },
      {
        version: '1.0.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.0.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.0.0.',
          },
        ],
      },
      {
        version: '0.189.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.189.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.189.0.',
          },
        ],
      },
      {
        version: '0.188.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.188.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.188.0.',
          },
        ],
      },
      {
        version: '0.187.2',
        date: '2026-12-27',
        summary: 'Kinloom v0.187.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.2.',
          },
        ],
      },
      {
        version: '0.187.1',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.1.',
          },
        ],
      },
      {
        version: '0.187.0',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.0.',
          },
        ],
      },
      {
        version: '0.186.3',
        date: '2026-12-26',
        summary: 'Kinloom v0.186.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.3.',
          },
        ],
      },
      {
        version: '0.186.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.2.',
          },
        ],
      },
      {
        version: '0.186.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.1.',
          },
        ],
      },
      {
        version: '0.186.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.0.',
          },
        ],
      },
      {
        version: '0.185.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.2.',
          },
        ],
      },
      {
        version: '0.185.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.1.',
          },
        ],
      },
      {
        version: '0.185.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.0.',
          },
        ],
      },
      {
        version: '0.184.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.184.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.184.0.',
          },
        ],
      },
      {
        version: '0.183.3',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.3.',
          },
        ],
      },
      {
        version: '0.183.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.2.',
          },
        ],
      },
      {
        version: '0.183.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.1.',
          },
        ],
      },
      {
        version: '0.183.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.183.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.0.',
          },
        ],
      },
      {
        version: '0.182.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.182.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.182.0.',
          },
        ],
      },
      {
        version: '0.181.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.181.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.181.0.',
          },
        ],
      },
      {
        version: '0.180.1',
        date: '2026-12-24',
        summary: 'Kinloom v0.180.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.1.',
          },
        ],
      },
      {
        version: '0.180.0',
        date: '2026-12-23',
        summary: 'Kinloom v0.180.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.0.',
          },
        ],
      },
      {
        version: '0.179.2',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.2.',
          },
        ],
      },
      {
        version: '0.179.1',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.1.',
          },
        ],
      },
      {
        version: '0.179.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.0.',
          },
        ],
      },
      {
        version: '0.178.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.178.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.178.0.',
          },
        ],
      },
      {
        version: '0.177.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.177.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.177.0.',
          },
        ],
      },
      {
        version: '0.176.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.176.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.176.0.',
          },
        ],
      },
      {
        version: '0.175.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.3.',
          },
        ],
      },
      {
        version: '0.175.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.2.',
          },
        ],
      },
      {
        version: '0.175.1',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.1.',
          },
        ],
      },
      {
        version: '0.175.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.0.',
          },
        ],
      },
      {
        version: '0.174.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.174.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.174.0.',
          },
        ],
      },
      {
        version: '0.173.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.173.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.173.0.',
          },
        ],
      },
      {
        version: '0.172.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.3.',
          },
        ],
      },
      {
        version: '0.172.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.2.',
          },
        ],
      },
      {
        version: '0.172.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.1.',
          },
        ],
      },
      {
        version: '0.172.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.0.',
          },
        ],
      },
      {
        version: '0.171.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.1.',
          },
        ],
      },
      {
        version: '0.171.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.0.',
          },
        ],
      },
      {
        version: '0.170.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.170.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.170.0.',
          },
        ],
      },
      {
        version: '0.169.3',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.3.',
          },
        ],
      },
      {
        version: '0.169.2',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.2.',
          },
        ],
      },
      {
        version: '0.169.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.1.',
          },
        ],
      },
      {
        version: '0.169.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.0.',
          },
        ],
      },
      {
        version: '0.168.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.168.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.168.0.',
          },
        ],
      },
      {
        version: '0.167.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.167.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.167.0.',
          },
        ],
      },
      {
        version: '0.166.2',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.2.',
          },
        ],
      },
      {
        version: '0.166.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.1.',
          },
        ],
      },
      {
        version: '0.166.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.0.',
          },
        ],
      },
      {
        version: '0.165.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.165.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.165.0.',
          },
        ],
      },
      {
        version: '0.164.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.1.',
          },
        ],
      },
      {
        version: '0.164.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.0.',
          },
        ],
      },
      {
        version: '0.163.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.163.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.163.0.',
          },
        ],
      },
      {
        version: '0.162.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.162.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.162.0.',
          },
        ],
      },
      {
        version: '0.161.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.161.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.161.0.',
          },
        ],
      },
      {
        version: '0.160.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.160.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.160.0.',
          },
        ],
      },
      {
        version: '0.159.12',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.12 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.12.',
          },
        ],
      },
      {
        version: '0.159.11',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.11 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.11.',
          },
        ],
      },
      {
        version: '0.159.10',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.10.',
          },
        ],
      },
      {
        version: '0.159.9',
        date: '2026-12-19',
        summary:
          'Persisted entity-phase D1 backfill cursors and added bounded once-per-isolate background catch-up.',
        changes: [
          {
            category: 'fixed',
            text: 'Added migration 0019_backfill_entity_cursors.sql to store entity_cursor_type and entity_cursor_id on media_url_references_meta and entity_cursor_id on portrait_media_links_meta so multi-batch backfills resume across ticks.',
          },
          {
            category: 'changed',
            text: 'Updated D1 auto-bootstrap to add 0019 cursor columns idempotently on existing archives and kept backfill queries compatible with pre-0019 schemas.',
          },
          {
            category: 'changed',
            text: 'Scheduled once-per-isolate ctx.waitUntil catch-up backfills (batchSize 500, maxBatches 20) in the Worker fetch handler and raised scheduled cron backfills to the same bound.',
          },
        ],
      },
      {
        version: '0.159.8',
        date: '2026-12-19',
        summary:
          'Made D1 discussion writes atomic, switched R2 byte ranges to single-RPC reads, and memoized D1PluginSettingsStore per isolate.',
        changes: [
          {
            category: 'fixed',
            text: 'Guarded D1 discussion comment inserts and research request completion atomically inside D1 batches, and added countRecentCommentsByAuthor.',
          },
          {
            category: 'changed',
            text: 'Updated R2MediaStore to issue single-RPC bucket.get range reads with head-based 416 disambiguation only on failure, and return sha256 and etag from head.',
          },
          {
            category: 'changed',
            text: 'Memoized D1PluginSettingsStore per D1Database binding via WeakMap so isolate-level plugin settings caches persist across warm requests.',
          },
        ],
      },
      {
        version: '0.159.7',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.7.',
          },
        ],
      },
      {
        version: '0.159.6',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.6.',
          },
        ],
      },
      {
        version: '0.159.5',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.5.',
          },
        ],
      },
      {
        version: '0.159.4',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.4.',
          },
        ],
      },
      {
        version: '0.159.3',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.3.',
          },
        ],
      },
      {
        version: '0.159.2',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.2.',
          },
        ],
      },
      {
        version: '0.159.1',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.1.',
          },
        ],
      },
      {
        version: '0.159.0',
        date: '2026-12-18',
        summary:
          'Added D1 migration 0017 for discussion threads and the viewer role, plus the D1 discussion store adapter.',
        changes: [
          {
            category: 'added',
            text: 'Added D1 migration 0017_discussion_threads_and_viewer_role.sql and the D1 discussionStore adapter.',
          },
          {
            category: 'changed',
            text: 'Updated D1 access stores, row mappers, and auto-bootstrap to support discussion tables and the viewer role.',
          },
        ],
      },
      {
        version: '0.158.2',
        date: '2026-12-17',
        summary: 'Kinloom v0.158.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.158.2.',
          },
        ],
      },
      {
        version: '0.158.1',
        date: '2026-12-17',
        summary: 'Updated Kinloom Cloudflare Worker version metadata for Kinloom v0.158.1.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.158.1 to stay synchronized with the Kinloom v0.158.1 release.',
          },
        ],
      },
      {
        version: '0.158.0',
        date: '2026-12-17',
        summary: 'Updated Kinloom Cloudflare Worker version metadata for Kinloom v0.158.0.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.158.0 to stay synchronized with the Kinloom v0.158.0 release.',
          },
        ],
      },
      {
        version: '0.157.6',
        date: '2026-12-17',
        summary: 'Updated Kinloom Cloudflare Worker version metadata for Kinloom v0.157.6.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.6 to stay synchronized with the Kinloom v0.157.6 release.',
          },
        ],
      },
      {
        version: '0.157.5',
        date: '2026-12-16',
        summary: 'Added native Cloudflare R2 multipart upload support for streaming large book artifacts.',
        changes: [
          {
            category: 'added',
            text: 'Implemented createMultipartUpload, uploadMultipartPart, completeMultipartUpload, and abortMultipartUpload on R2MediaStore and R2Bucket types for native R2 multipart artifact uploads.',
          },
        ],
      },
      {
        version: '0.157.4',
        date: '2026-12-16',
        summary: 'Updated Kinloom Cloudflare Worker version metadata for Kinloom v0.157.4.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.4 to stay synchronized with the Kinloom v0.157.4 release.',
          },
        ],
      },
      {
        version: '0.157.3',
        date: '2026-12-15',
        summary: 'Updated Kinloom Cloudflare Worker version metadata for Kinloom v0.157.3.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.3 to stay synchronized with the Kinloom v0.157.3 release.',
          },
        ],
      },
      {
        version: '0.157.2',
        date: '2026-12-15',
        summary:
          'Upgraded Worker development and test dependencies to Miniflare v5 native configs and Wrangler 4.173.1.',
        changes: [
          {
            category: 'changed',
            text: 'Upgraded miniflare to v5 (5.20261208.1) with native Worker test configurations and updated wrangler to 4.173.1.',
          },
        ],
      },
      {
        version: '0.157.1',
        date: '2026-12-15',
        summary:
          'Aligned resvg monospace font mapping and added D1 portrait media lookup for Open Graph cards.',
        changes: [
          {
            category: 'fixed',
            text: 'Mapped resvgOgRasterizer monospaceFamily to IBM Plex Mono SemiBold to match the embedded TrueType font family.',
          },
          {
            category: 'added',
            text: 'Added D1EntityReadStore.listPortraitMediaForPerson to query active portrait media linked via person_id or person_ids.',
          },
        ],
      },
      {
        version: '0.157.0',
        date: '2026-12-14',
        summary:
          'Added dynamic-og Worker release variant, D1 revision/media/podcast migrations (0014 to 0016), R2 block-chunk bundle encoding, Resend email adapter hardening, and Sigstore/DSSE verification.',
        changes: [
          {
            category: 'added',
            text: 'Added the dynamic-og Worker release variant with full-route Open Graph metadata rewriting, 1200x630 PNG social preview cards, signed ?og= preview key alignment, and removal of the one-way rasterizer latch.',
          },
          {
            category: 'added',
            text: 'Added D1 migrations 0014_revisions_type_rev_index.sql (covering revision index), 0015_media_url_references.sql (living-media URL index with soft-delete protection and bounded backfill), and 0016_user_podcast_token_nonce.sql (tokenized podcast feeds).',
          },
          {
            category: 'changed',
            text: 'Encoded mutated R2 collections as reusable UTF-8 block chunks and optimized hot D1 queries.',
          },
          {
            category: 'security',
            text: 'Verified DSSE signatures and hardened Sigstore provenance bundle checks, and added the Resend email adapter with capability gating, request timeouts, and hashed secret cache keys.',
          },
        ],
      },
      {
        version: '0.156.0',
        date: '2026-12-13',
        summary:
          'Bundled v0.156.0 NGSQ Modified Register multi-volume sequencing, Prototype v2 margin rail, Tier 2 minimal living member privacy rules, and numeric EDTF book sorting.',
        changes: [
          {
            category: 'changed',
            text: 'Updated @kinloom/worker dependencies to Kinloom v0.156.0.',
          },
        ],
      },
      {
        version: '0.155.0',
        date: '2026-12-13',
        summary:
          'Bundled v0.155.0 book layout flow, rendered-PDF linter exports, and Typst compile optimizations.',
        changes: [
          {
            category: 'changed',
            text: 'Updated @kinloom/worker dependencies to Kinloom v0.155.0.',
          },
        ],
      },
      {
        version: '0.154.1',
        date: '2026-12-12',
        summary: 'Kinloom v0.154.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.1.',
          },
        ],
      },
      {
        version: '0.154.0',
        date: '2026-12-10',
        summary: 'Kinloom v0.154.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.0.',
          },
        ],
      },
      {
        version: '0.153.2',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.2.',
          },
        ],
      },
      {
        version: '0.153.1',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.1.',
          },
        ],
      },
      {
        version: '0.153.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.153.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.0.',
          },
        ],
      },
      {
        version: '0.152.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.1.',
          },
        ],
      },
      {
        version: '0.152.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.0.',
          },
        ],
      },
      {
        version: '0.151.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.151.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.151.0.',
          },
        ],
      },
      {
        version: '0.150.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.150.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.150.0.',
          },
        ],
      },
      {
        version: '0.149.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.1.',
          },
        ],
      },
      {
        version: '0.149.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.0.',
          },
        ],
      },
      {
        version: '0.148.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.148.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.148.0.',
          },
        ],
      },
      {
        version: '0.147.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.147.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.147.0.',
          },
        ],
      },
      {
        version: '0.146.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.146.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.146.0.',
          },
        ],
      },
      {
        version: '0.145.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.145.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.145.0.',
          },
        ],
      },
      {
        version: '0.144.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.144.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.144.0.',
          },
        ],
      },
      {
        version: '0.143.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.1.',
          },
        ],
      },
      {
        version: '0.143.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.0.',
          },
        ],
      },
      {
        version: '0.142.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.2.',
          },
        ],
      },
      {
        version: '0.142.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.1.',
          },
        ],
      },
      {
        version: '0.142.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.0.',
          },
        ],
      },
      {
        version: '0.141.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.3.',
          },
        ],
      },
      {
        version: '0.141.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.2.',
          },
        ],
      },
      {
        version: '0.141.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.1.',
          },
        ],
      },
      {
        version: '0.141.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.0.',
          },
        ],
      },
      {
        version: '0.140.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.1.',
          },
        ],
      },
      {
        version: '0.140.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.0.',
          },
        ],
      },
      {
        version: '0.139.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.2.',
          },
        ],
      },
      {
        version: '0.139.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.1.',
          },
        ],
      },
      {
        version: '0.139.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.0.',
          },
        ],
      },
      {
        version: '0.138.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.138.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.138.0.',
          },
        ],
      },
      {
        version: '0.137.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.137.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.137.0.',
          },
        ],
      },
      {
        version: '0.136.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.1.',
          },
        ],
      },
      {
        version: '0.136.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.0.',
          },
        ],
      },
      {
        version: '0.135.9',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.9.',
          },
        ],
      },
      {
        version: '0.135.8',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.8.',
          },
        ],
      },
      {
        version: '0.135.7',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.7.',
          },
        ],
      },
      {
        version: '0.135.6',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.6.',
          },
        ],
      },
      {
        version: '0.135.5',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.5.',
          },
        ],
      },
      {
        version: '0.135.4',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.4.',
          },
        ],
      },
      {
        version: '0.135.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.3.',
          },
        ],
      },
      {
        version: '0.135.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.2.',
          },
        ],
      },
      {
        version: '0.135.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.1.',
          },
        ],
      },
      {
        version: '0.135.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.0.',
          },
        ],
      },
      {
        version: '0.134.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.1.',
          },
        ],
      },
      {
        version: '0.134.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.0.',
          },
        ],
      },
      {
        version: '0.133.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.133.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.1.',
          },
        ],
      },
      {
        version: '0.133.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.133.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.0.',
          },
        ],
      },
      {
        version: '0.132.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.1.',
          },
        ],
      },
      {
        version: '0.132.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.0.',
          },
        ],
      },
      {
        version: '0.131.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.131.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.131.0.',
          },
        ],
      },
      {
        version: '0.130.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.2.',
          },
        ],
      },
      {
        version: '0.130.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.1.',
          },
        ],
      },
      {
        version: '0.130.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.0.',
          },
        ],
      },
      {
        version: '0.129.3',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.3.',
          },
        ],
      },
      {
        version: '0.129.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.2.',
          },
        ],
      },
      {
        version: '0.129.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.1.',
          },
        ],
      },
      {
        version: '0.129.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.129.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.0.',
          },
        ],
      },
      {
        version: '0.128.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.6.',
          },
        ],
      },
      {
        version: '0.128.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.5.',
          },
        ],
      },
      {
        version: '0.128.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.4.',
          },
        ],
      },
      {
        version: '0.128.3',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.3.',
          },
        ],
      },
      {
        version: '0.128.2',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.2.',
          },
        ],
      },
      {
        version: '0.128.1',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.1.',
          },
        ],
      },
      {
        version: '0.128.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.0.',
          },
        ],
      },
      {
        version: '0.127.9',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.9.',
          },
        ],
      },
      {
        version: '0.127.8',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.8.',
          },
        ],
      },
      {
        version: '0.127.7',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.7.',
          },
        ],
      },
      {
        version: '0.127.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.6.',
          },
        ],
      },
      {
        version: '0.127.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.5.',
          },
        ],
      },
      {
        version: '0.127.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.4.',
          },
        ],
      },
      {
        version: '0.127.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.3.',
          },
        ],
      },
      {
        version: '0.127.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.2.',
          },
        ],
      },
      {
        version: '0.127.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.1.',
          },
        ],
      },
      {
        version: '0.127.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.0.',
          },
        ],
      },
      {
        version: '0.126.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.126.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.126.0.',
          },
        ],
      },
      {
        version: '0.125.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.2.',
          },
        ],
      },
      {
        version: '0.125.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.1.',
          },
        ],
      },
      {
        version: '0.125.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.0.',
          },
        ],
      },
      {
        version: '0.124.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.124.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.124.0.',
          },
        ],
      },
      {
        version: '0.123.10',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.10.',
          },
        ],
      },
      {
        version: '0.123.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.9.',
          },
        ],
      },
      {
        version: '0.123.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.8.',
          },
        ],
      },
      {
        version: '0.123.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.7.',
          },
        ],
      },
      {
        version: '0.123.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.6.',
          },
        ],
      },
      {
        version: '0.123.5',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.5.',
          },
        ],
      },
      {
        version: '0.123.4',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.4.',
          },
        ],
      },
      {
        version: '0.123.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.3.',
          },
        ],
      },
      {
        version: '0.123.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.2.',
          },
        ],
      },
      {
        version: '0.123.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.1.',
          },
        ],
      },
      {
        version: '0.123.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.0.',
          },
        ],
      },
      {
        version: '0.122.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.9.',
          },
        ],
      },
      {
        version: '0.122.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.8.',
          },
        ],
      },
      {
        version: '0.122.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.7.',
          },
        ],
      },
      {
        version: '0.122.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.6.',
          },
        ],
      },
      {
        version: '0.122.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.5.',
          },
        ],
      },
      {
        version: '0.122.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.4.',
          },
        ],
      },
      {
        version: '0.122.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.3.',
          },
        ],
      },
      {
        version: '0.122.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.2.',
          },
        ],
      },
      {
        version: '0.122.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.1.',
          },
        ],
      },
      {
        version: '0.122.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.0.',
          },
        ],
      },
      {
        version: '0.121.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.121.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.121.0.',
          },
        ],
      },
      {
        version: '0.120.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.120.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.120.0.',
          },
        ],
      },
      {
        version: '0.119.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.119.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.119.0.',
          },
        ],
      },
      {
        version: '0.118.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.118.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.118.0.',
          },
        ],
      },
      {
        version: '0.117.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.2.',
          },
        ],
      },
      {
        version: '0.117.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.1.',
          },
        ],
      },
      {
        version: '0.117.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.0.',
          },
        ],
      },
      {
        version: '0.116.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.116.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.116.0.',
          },
        ],
      },
      {
        version: '0.115.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.2.',
          },
        ],
      },
      {
        version: '0.115.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.1.',
          },
        ],
      },
      {
        version: '0.115.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.0.',
          },
        ],
      },
      {
        version: '0.114.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.5.',
          },
        ],
      },
      {
        version: '0.114.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.4.',
          },
        ],
      },
      {
        version: '0.114.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.3.',
          },
        ],
      },
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Included v0.114.2 OAuth consent CSP fix in Cloudflare Worker runtime.',
        changes: [
          {
            category: 'fixed',
            text: 'Bundled v0.114.2 MCP OAuth consent CSP fix and updated Worker dependencies.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Aligned Cloudflare Worker bundle with v0.114.1 WebMCP navigation fix.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned Worker package with v0.114.1 UI fix.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Wired built-in stateless OAuth 2.1 MCP routes for Cloudflare Workers isolates.',
        changes: [
          {
            category: 'added',
            text: 'Enabled zero-Durable-Object stateless OAuth 2.1 + PKCE (S256) + CIMD/DCR MCP sign-in on Cloudflare Workers.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Propagated live capabilities.mcpAuthMode through Cloudflare Worker responses.',
        changes: [
          {
            category: 'fixed',
            text: 'Surfaced live capabilities.mcpAuthMode for Remote MCP archives deployed on Cloudflare Workers.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary:
          'Registered built-in kinloom-mcp-server plugin (off by default) in Cloudflare Worker entrypoints.',
        changes: [
          {
            category: 'added',
            text: 'Added kinloom-mcp-server to BUILTIN_SERVER_PLUGIN_IDS and self-hosted Worker plugin aliases with off-by-default isolation.',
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
        version: '1.7.4',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.4.',
          },
        ],
      },
      {
        version: '1.7.3',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.3.',
          },
        ],
      },
      {
        version: '1.7.2',
        date: '2027-01-01',
        summary: 'Kinloom v1.7.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.2.',
          },
        ],
      },
      {
        version: '1.7.1',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.1.',
          },
        ],
      },
      {
        version: '1.7.0',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.0.',
          },
        ],
      },
      {
        version: '1.6.10',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.10.',
          },
        ],
      },
      {
        version: '1.6.9',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.9.',
          },
        ],
      },
      {
        version: '1.6.8',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.8.',
          },
        ],
      },
      {
        version: '1.6.7',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.7.',
          },
        ],
      },
      {
        version: '1.6.6',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.6.',
          },
        ],
      },
      {
        version: '1.6.5',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.5.',
          },
        ],
      },
      {
        version: '1.6.4',
        date: '2026-12-29',
        summary: 'Kinloom v1.6.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.4.',
          },
        ],
      },
      {
        version: '1.6.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.3.',
          },
        ],
      },
      {
        version: '1.6.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.2.',
          },
        ],
      },
      {
        version: '1.6.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.1.',
          },
        ],
      },
      {
        version: '1.6.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.0.',
          },
        ],
      },
      {
        version: '1.5.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.3.',
          },
        ],
      },
      {
        version: '1.5.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.2.',
          },
        ],
      },
      {
        version: '1.5.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.1.',
          },
        ],
      },
      {
        version: '1.5.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.0.',
          },
        ],
      },
      {
        version: '1.4.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.4.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.4.0.',
          },
        ],
      },
      {
        version: '1.3.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.3.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.3.0.',
          },
        ],
      },
      {
        version: '1.2.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.3.',
          },
        ],
      },
      {
        version: '1.2.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.2.',
          },
        ],
      },
      {
        version: '1.2.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.1.',
          },
        ],
      },
      {
        version: '1.2.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.0.',
          },
        ],
      },
      {
        version: '1.1.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.1.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.1.0.',
          },
        ],
      },
      {
        version: '1.0.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.0.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.0.0.',
          },
        ],
      },
      {
        version: '0.189.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.189.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.189.0.',
          },
        ],
      },
      {
        version: '0.188.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.188.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.188.0.',
          },
        ],
      },
      {
        version: '0.187.2',
        date: '2026-12-27',
        summary: 'Kinloom v0.187.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.2.',
          },
        ],
      },
      {
        version: '0.187.1',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.1.',
          },
        ],
      },
      {
        version: '0.187.0',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.0.',
          },
        ],
      },
      {
        version: '0.186.3',
        date: '2026-12-26',
        summary: 'Kinloom v0.186.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.3.',
          },
        ],
      },
      {
        version: '0.186.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.2.',
          },
        ],
      },
      {
        version: '0.186.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.1.',
          },
        ],
      },
      {
        version: '0.186.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.0.',
          },
        ],
      },
      {
        version: '0.185.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.2.',
          },
        ],
      },
      {
        version: '0.185.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.1.',
          },
        ],
      },
      {
        version: '0.185.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.0.',
          },
        ],
      },
      {
        version: '0.184.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.184.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.184.0.',
          },
        ],
      },
      {
        version: '0.183.3',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.3.',
          },
        ],
      },
      {
        version: '0.183.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.2.',
          },
        ],
      },
      {
        version: '0.183.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.1.',
          },
        ],
      },
      {
        version: '0.183.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.183.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.0.',
          },
        ],
      },
      {
        version: '0.182.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.182.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.182.0.',
          },
        ],
      },
      {
        version: '0.181.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.181.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.181.0.',
          },
        ],
      },
      {
        version: '0.180.1',
        date: '2026-12-24',
        summary: 'Kinloom v0.180.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.1.',
          },
        ],
      },
      {
        version: '0.180.0',
        date: '2026-12-23',
        summary: 'Kinloom v0.180.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.0.',
          },
        ],
      },
      {
        version: '0.179.2',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.2.',
          },
        ],
      },
      {
        version: '0.179.1',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.1.',
          },
        ],
      },
      {
        version: '0.179.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.0.',
          },
        ],
      },
      {
        version: '0.178.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.178.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.178.0.',
          },
        ],
      },
      {
        version: '0.177.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.177.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.177.0.',
          },
        ],
      },
      {
        version: '0.176.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.176.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.176.0.',
          },
        ],
      },
      {
        version: '0.175.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.3.',
          },
        ],
      },
      {
        version: '0.175.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.2.',
          },
        ],
      },
      {
        version: '0.175.1',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.1.',
          },
        ],
      },
      {
        version: '0.175.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.0.',
          },
        ],
      },
      {
        version: '0.174.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.174.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.174.0.',
          },
        ],
      },
      {
        version: '0.173.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.173.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.173.0.',
          },
        ],
      },
      {
        version: '0.172.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.3.',
          },
        ],
      },
      {
        version: '0.172.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.2.',
          },
        ],
      },
      {
        version: '0.172.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.1.',
          },
        ],
      },
      {
        version: '0.172.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.0.',
          },
        ],
      },
      {
        version: '0.171.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.1.',
          },
        ],
      },
      {
        version: '0.171.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.0.',
          },
        ],
      },
      {
        version: '0.170.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.170.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.170.0.',
          },
        ],
      },
      {
        version: '0.169.3',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.3.',
          },
        ],
      },
      {
        version: '0.169.2',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.2.',
          },
        ],
      },
      {
        version: '0.169.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.1.',
          },
        ],
      },
      {
        version: '0.169.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.0.',
          },
        ],
      },
      {
        version: '0.168.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.168.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.168.0.',
          },
        ],
      },
      {
        version: '0.167.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.167.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.167.0.',
          },
        ],
      },
      {
        version: '0.166.2',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.2.',
          },
        ],
      },
      {
        version: '0.166.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.1.',
          },
        ],
      },
      {
        version: '0.166.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.0.',
          },
        ],
      },
      {
        version: '0.165.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.165.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.165.0.',
          },
        ],
      },
      {
        version: '0.164.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.1.',
          },
        ],
      },
      {
        version: '0.164.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.0.',
          },
        ],
      },
      {
        version: '0.163.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.163.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.163.0.',
          },
        ],
      },
      {
        version: '0.162.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.162.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.162.0.',
          },
        ],
      },
      {
        version: '0.161.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.161.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.161.0.',
          },
        ],
      },
      {
        version: '0.160.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.160.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.160.0.',
          },
        ],
      },
      {
        version: '0.159.12',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.12 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.12.',
          },
        ],
      },
      {
        version: '0.159.11',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.11 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.11.',
          },
        ],
      },
      {
        version: '0.159.10',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.10.',
          },
        ],
      },
      {
        version: '0.159.9',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.9.',
          },
        ],
      },
      {
        version: '0.159.8',
        date: '2026-12-19',
        summary: 'Added entity ID route fallback for person and place pages.',
        changes: [
          {
            category: 'fixed',
            text: 'Updated PersonPage and PlacePage to resolve route parameters by entity ID when slug lookup misses so discussion deep links open reliably.',
          },
        ],
      },
      {
        version: '0.159.7',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.7.',
          },
        ],
      },
      {
        version: '0.159.6',
        date: '2026-12-18',
        summary:
          'Fixed mobile and touch interactions across Discussion Mode, ArchivalLightbox, and PersonPage controls.',
        changes: [
          {
            category: 'fixed',
            text: 'Added DiscussionMobileSheet and touch-friendly TextSelectionPopover positioning for Discussion Mode on narrow touch viewports.',
          },
          {
            category: 'fixed',
            text: 'Fixed ArchivalLightbox drawer open signaling, header actions, and touch region annotation ergonomics on mobile viewports.',
          },
          {
            category: 'fixed',
            text: 'Fixed mobile hit-target minimum dimensions, ExplorerTopBar canvas backing, and seamless image loading transitions in ArchivalImage.',
          },
        ],
      },
      {
        version: '0.159.5',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.5.',
          },
        ],
      },
      {
        version: '0.159.4',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.4.',
          },
        ],
      },
      {
        version: '0.159.3',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.3.',
          },
        ],
      },
      {
        version: '0.159.2',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.2.',
          },
        ],
      },
      {
        version: '0.159.1',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.1.',
          },
        ],
      },
      {
        version: '0.159.0',
        date: '2026-12-18',
        summary:
          'Added Discussion Mode, Photo Region Annotator, Researcher Queue page, viewer role controls, and research completion email preferences.',
        changes: [
          {
            category: 'added',
            text: 'Added Discussion Mode margin rail, text selection popover, annotated text regions, and revision snapshot comparison dialog.',
          },
          {
            category: 'added',
            text: 'Added LightboxRegionAnnotator for photo region discussions and the Researcher Queue triage page.',
          },
          {
            category: 'added',
            text: 'Added viewer role management in Admin Members and research completion email toggle controls in the account menu.',
          },
        ],
      },
      {
        version: '0.158.2',
        date: '2026-12-17',
        summary: 'Kinloom v0.158.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.158.2.',
          },
        ],
      },
      {
        version: '0.158.1',
        date: '2026-12-17',
        summary:
          'Clarified first-time family account sign-up copy across PrivateArchiveGate, AuthMagicLinkSentPanel, and InviteViewerBanner.',
        changes: [
          {
            category: 'changed',
            text: 'Updated PrivateArchiveGate sign-up copy to "Want lasting access?" and "Create or sign in to your family account" with a subtitle noting Google or any email address without a password.',
          },
          {
            category: 'changed',
            text: 'Added invite-aware confirmation messaging to AuthMagicLinkSentPanel (via hasActiveInvite from AuthSignInFlow) so invited visitors see direct next steps after requesting a sign-in link.',
          },
          {
            category: 'changed',
            text: 'Updated the InviteViewerBanner call to action from "Sign in to edit" to "Sign in for lasting access".',
          },
        ],
      },
      {
        version: '0.158.0',
        date: '2026-12-17',
        summary: 'Updated Kinloom UI version metadata for Kinloom v0.158.0.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.158.0 to stay synchronized with the Kinloom v0.158.0 release.',
          },
        ],
      },
      {
        version: '0.157.6',
        date: '2026-12-17',
        summary:
          'Aligned mobile /book action-link widths and improved full family tree layout across dummy corridors, ancestor towers, multi-marriage ports, and mobile Fit-to-View zoom.',
        changes: [
          {
            category: 'fixed',
            text: 'Aligned mobile /book action-link and download-link width, touch target height, and centered alignment in BookPublishing.module.css.',
          },
          {
            category: 'fixed',
            text: 'Straightened multi-generation dummy corridors, compacted layered ancestor towers, and minimized multi-marriage port crossings in brandesKopf.ts, layeredChannels.ts, and diagramLayout.ts.',
          },
          {
            category: 'fixed',
            text: 'Lowered the full family tree Fit-to-View zoom floor (MIN_FIT_ZOOM) and minimap zoom clamp from 0.05 to 0.02 in useTreeViewportTransform.ts and TreeMinimap.tsx so wide family trees fit mobile viewports.',
          },
        ],
      },
      {
        version: '0.157.5',
        date: '2026-12-16',
        summary: 'Updated Kinloom UI version metadata for Kinloom v0.157.5.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.5 to stay synchronized with the Kinloom v0.157.5 release.',
          },
        ],
      },
      {
        version: '0.157.4',
        date: '2026-12-16',
        summary: 'Updated Kinloom UI version metadata for Kinloom v0.157.4.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.4 to stay synchronized with the Kinloom v0.157.4 release.',
          },
        ],
      },
      {
        version: '0.157.3',
        date: '2026-12-15',
        summary: 'Updated Kinloom UI version metadata for Kinloom v0.157.3.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.3 to stay synchronized with the Kinloom v0.157.3 release.',
          },
        ],
      },
      {
        version: '0.157.2',
        date: '2026-12-15',
        summary:
          'Hardened pointer-capture drag controls against strict NotFoundError exceptions and updated UI test tooling.',
        changes: [
          {
            category: 'fixed',
            text: 'Guarded pointer-capture drag controls in the lightbox, wall-print modal, and audio scrub bar against strict NotFoundError exceptions.',
          },
          {
            category: 'changed',
            text: 'Upgraded UI test environment compatibility for jsdom 31.3.',
          },
        ],
      },
      {
        version: '0.157.1',
        date: '2026-12-15',
        summary: 'Updated Kinloom UI version metadata for Kinloom v0.157.1.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.1 to stay synchronized with the Kinloom v0.157.1 release.',
          },
        ],
      },
      {
        version: '0.157.0',
        date: '2026-12-14',
        summary:
          'Added Family Book showcase UI, accessible audio and form primitives, safe-viewport Tree Chart camera and SVG viewport culling, mobile layout polish, and automated UI prose linting.',
        changes: [
          {
            category: 'added',
            text: 'Added the Family Book showcase UI with Private Family Edition labels, a CSP-safe iframe PDF reader, and same-origin cover previews.',
          },
          {
            category: 'added',
            text: 'Added shared AudioScrubBar with spoken aria-valuetext, ArchivalPrimitives, FormValidationPrimitives, usePopoverFocusBridge, shared StatusAnnouncer with debounced live regions, and safe-viewport Tree Chart focus camera with two-color :focus-visible rings.',
          },
          {
            category: 'changed',
            text: 'Enforced a single-row desktop top bar, inline Place Share with map-docked controls, collapsed default family disclosures, mobile pronunciation visibility, 24px desktop pointer target tokens, unified filter control borders, and quantized SVG viewport culling with mobile zoom hysteresis on /tree.',
          },
          {
            category: 'fixed',
            text: 'Contained long EDTF date ranges in mobile Photos & Documents cards, aligned two-tier /privacy policy copy, removed dead-end OTP UI, fixed dark-mode focus contrast, reused useDialogFocusTrap for mobile archive drawers, and rewrote plugin copy in plain archive language backed by automated UI prose linting.',
          },
        ],
      },
      {
        version: '0.156.0',
        date: '2026-12-13',
        summary:
          'Fixed mobile Tree Chart touch panning and removed mobile D-pad pan arrows on /tree and /map.',
        changes: [
          {
            category: 'fixed',
            text: 'Fixed mobile Tree Chart touch panning with pointer-events: none hit-box handling, drag-threshold pointer capture, and a ResizeObserver guard.',
          },
          {
            category: 'changed',
            text: 'Removed mobile D-pad pan arrows on /tree and /map.',
          },
        ],
      },
      {
        version: '0.155.0',
        date: '2026-12-13',
        summary: 'Kinloom v0.155.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.155.0.',
          },
        ],
      },
      {
        version: '0.154.1',
        date: '2026-12-12',
        summary: 'Kinloom v0.154.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.1.',
          },
        ],
      },
      {
        version: '0.154.0',
        date: '2026-12-10',
        summary: 'Kinloom v0.154.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.0.',
          },
        ],
      },
      {
        version: '0.153.2',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.2.',
          },
        ],
      },
      {
        version: '0.153.1',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.1.',
          },
        ],
      },
      {
        version: '0.153.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.153.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.0.',
          },
        ],
      },
      {
        version: '0.152.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.1.',
          },
        ],
      },
      {
        version: '0.152.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.0.',
          },
        ],
      },
      {
        version: '0.151.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.151.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.151.0.',
          },
        ],
      },
      {
        version: '0.150.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.150.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.150.0.',
          },
        ],
      },
      {
        version: '0.149.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.1.',
          },
        ],
      },
      {
        version: '0.149.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.0.',
          },
        ],
      },
      {
        version: '0.148.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.148.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.148.0.',
          },
        ],
      },
      {
        version: '0.147.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.147.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.147.0.',
          },
        ],
      },
      {
        version: '0.146.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.146.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.146.0.',
          },
        ],
      },
      {
        version: '0.145.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.145.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.145.0.',
          },
        ],
      },
      {
        version: '0.144.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.144.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.144.0.',
          },
        ],
      },
      {
        version: '0.143.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.1.',
          },
        ],
      },
      {
        version: '0.143.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.0.',
          },
        ],
      },
      {
        version: '0.142.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.2.',
          },
        ],
      },
      {
        version: '0.142.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.1.',
          },
        ],
      },
      {
        version: '0.142.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.0.',
          },
        ],
      },
      {
        version: '0.141.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.3.',
          },
        ],
      },
      {
        version: '0.141.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.2.',
          },
        ],
      },
      {
        version: '0.141.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.1.',
          },
        ],
      },
      {
        version: '0.141.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.0.',
          },
        ],
      },
      {
        version: '0.140.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.1.',
          },
        ],
      },
      {
        version: '0.140.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.0.',
          },
        ],
      },
      {
        version: '0.139.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.2.',
          },
        ],
      },
      {
        version: '0.139.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.1.',
          },
        ],
      },
      {
        version: '0.139.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.0.',
          },
        ],
      },
      {
        version: '0.138.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.138.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.138.0.',
          },
        ],
      },
      {
        version: '0.137.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.137.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.137.0.',
          },
        ],
      },
      {
        version: '0.136.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.1.',
          },
        ],
      },
      {
        version: '0.136.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.0.',
          },
        ],
      },
      {
        version: '0.135.9',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.9.',
          },
        ],
      },
      {
        version: '0.135.8',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.8.',
          },
        ],
      },
      {
        version: '0.135.7',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.7.',
          },
        ],
      },
      {
        version: '0.135.6',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.6.',
          },
        ],
      },
      {
        version: '0.135.5',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.5.',
          },
        ],
      },
      {
        version: '0.135.4',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.4.',
          },
        ],
      },
      {
        version: '0.135.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.3.',
          },
        ],
      },
      {
        version: '0.135.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.2.',
          },
        ],
      },
      {
        version: '0.135.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.1.',
          },
        ],
      },
      {
        version: '0.135.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.0.',
          },
        ],
      },
      {
        version: '0.134.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.1.',
          },
        ],
      },
      {
        version: '0.134.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.0.',
          },
        ],
      },
      {
        version: '0.133.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.133.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.1.',
          },
        ],
      },
      {
        version: '0.133.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.133.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.0.',
          },
        ],
      },
      {
        version: '0.132.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.1.',
          },
        ],
      },
      {
        version: '0.132.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.0.',
          },
        ],
      },
      {
        version: '0.131.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.131.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.131.0.',
          },
        ],
      },
      {
        version: '0.130.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.2.',
          },
        ],
      },
      {
        version: '0.130.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.1.',
          },
        ],
      },
      {
        version: '0.130.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.0.',
          },
        ],
      },
      {
        version: '0.129.3',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.3.',
          },
        ],
      },
      {
        version: '0.129.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.2.',
          },
        ],
      },
      {
        version: '0.129.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.1.',
          },
        ],
      },
      {
        version: '0.129.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.129.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.0.',
          },
        ],
      },
      {
        version: '0.128.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.6.',
          },
        ],
      },
      {
        version: '0.128.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.5.',
          },
        ],
      },
      {
        version: '0.128.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.4.',
          },
        ],
      },
      {
        version: '0.128.3',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.3.',
          },
        ],
      },
      {
        version: '0.128.2',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.2.',
          },
        ],
      },
      {
        version: '0.128.1',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.1.',
          },
        ],
      },
      {
        version: '0.128.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.0.',
          },
        ],
      },
      {
        version: '0.127.9',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.9.',
          },
        ],
      },
      {
        version: '0.127.8',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.8.',
          },
        ],
      },
      {
        version: '0.127.7',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.7.',
          },
        ],
      },
      {
        version: '0.127.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.6.',
          },
        ],
      },
      {
        version: '0.127.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.5.',
          },
        ],
      },
      {
        version: '0.127.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.4.',
          },
        ],
      },
      {
        version: '0.127.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.3.',
          },
        ],
      },
      {
        version: '0.127.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.2.',
          },
        ],
      },
      {
        version: '0.127.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.1.',
          },
        ],
      },
      {
        version: '0.127.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.0.',
          },
        ],
      },
      {
        version: '0.126.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.126.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.126.0.',
          },
        ],
      },
      {
        version: '0.125.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.2.',
          },
        ],
      },
      {
        version: '0.125.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.1.',
          },
        ],
      },
      {
        version: '0.125.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.0.',
          },
        ],
      },
      {
        version: '0.124.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.124.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.124.0.',
          },
        ],
      },
      {
        version: '0.123.10',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.10.',
          },
        ],
      },
      {
        version: '0.123.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.9.',
          },
        ],
      },
      {
        version: '0.123.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.8.',
          },
        ],
      },
      {
        version: '0.123.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.7.',
          },
        ],
      },
      {
        version: '0.123.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.6.',
          },
        ],
      },
      {
        version: '0.123.5',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.5.',
          },
        ],
      },
      {
        version: '0.123.4',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.4.',
          },
        ],
      },
      {
        version: '0.123.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.3.',
          },
        ],
      },
      {
        version: '0.123.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.2.',
          },
        ],
      },
      {
        version: '0.123.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.1.',
          },
        ],
      },
      {
        version: '0.123.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.0.',
          },
        ],
      },
      {
        version: '0.122.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.9.',
          },
        ],
      },
      {
        version: '0.122.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.8.',
          },
        ],
      },
      {
        version: '0.122.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.7.',
          },
        ],
      },
      {
        version: '0.122.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.6.',
          },
        ],
      },
      {
        version: '0.122.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.5.',
          },
        ],
      },
      {
        version: '0.122.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.4.',
          },
        ],
      },
      {
        version: '0.122.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.3.',
          },
        ],
      },
      {
        version: '0.122.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.2.',
          },
        ],
      },
      {
        version: '0.122.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.1.',
          },
        ],
      },
      {
        version: '0.122.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.0.',
          },
        ],
      },
      {
        version: '0.121.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.121.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.121.0.',
          },
        ],
      },
      {
        version: '0.120.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.120.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.120.0.',
          },
        ],
      },
      {
        version: '0.119.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.119.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.119.0.',
          },
        ],
      },
      {
        version: '0.118.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.118.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.118.0.',
          },
        ],
      },
      {
        version: '0.117.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.2.',
          },
        ],
      },
      {
        version: '0.117.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.1.',
          },
        ],
      },
      {
        version: '0.117.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.0.',
          },
        ],
      },
      {
        version: '0.116.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.116.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.116.0.',
          },
        ],
      },
      {
        version: '0.115.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.2.',
          },
        ],
      },
      {
        version: '0.115.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.1.',
          },
        ],
      },
      {
        version: '0.115.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.0.',
          },
        ],
      },
      {
        version: '0.114.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.5.',
          },
        ],
      },
      {
        version: '0.114.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.4.',
          },
        ],
      },
      {
        version: '0.114.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.3.',
          },
        ],
      },
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Added Meta Muse Client ID setup hint to /ai-assistants and expanded UI test coverage.',
        changes: [
          {
            category: 'added',
            text: 'Added Meta Muse Client ID onboarding hint to AiAssistantsPage alongside model-based and E2E OAuth tests.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Fixed WebMcpShellBridge infinite render loop blocking SPA navigation.',
        changes: [
          {
            category: 'fixed',
            text: 'Eliminated a WebMcpShellBridge infinite render loop that could freeze SPA route navigation when WebMCP was enabled.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Updated /ai-assistants onboarding guides for built-in OAuth 2.1 sign-in.',
        changes: [
          {
            category: 'added',
            text: 'Updated Claude, ChatGPT, Grok, and Meta Muse setup guides on /ai-assistants to default to one-click OAuth 2.1 sign-in.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Adapted /ai-assistants setup instructions dynamically to capabilities.mcpAuthMode.',
        changes: [
          {
            category: 'fixed',
            text: 'Wired AiAssistantsPage to live capabilities.mcpAuthMode so visitors see accurate OAuth, bearer token, or anonymous public setup steps.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary:
          'Added browser WebMCP UI plugin (kinloom-webmcp-ui) and /ai-assistants visitor onboarding page.',
        changes: [
          {
            category: 'added',
            text: 'Added off-by-default createWebMcpPlugin exposing 11 deceased-only read and navigation tools (5 global + 6 route-scoped) via document.modelContext with footer status pill and tab pause control.',
          },
          {
            category: 'added',
            text: 'Added /ai-assistants onboarding page with copyable endpoint URL and client guides for Claude, ChatGPT, Grok, Meta Muse, and Gemini CLI.',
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
        version: '1.7.4',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.4.',
          },
        ],
      },
      {
        version: '1.7.3',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.3.',
          },
        ],
      },
      {
        version: '1.7.2',
        date: '2027-01-01',
        summary: 'Kinloom v1.7.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.2.',
          },
        ],
      },
      {
        version: '1.7.1',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.1.',
          },
        ],
      },
      {
        version: '1.7.0',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.0.',
          },
        ],
      },
      {
        version: '1.6.10',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.10.',
          },
        ],
      },
      {
        version: '1.6.9',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.9.',
          },
        ],
      },
      {
        version: '1.6.8',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.8.',
          },
        ],
      },
      {
        version: '1.6.7',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.7.',
          },
        ],
      },
      {
        version: '1.6.6',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.6.',
          },
        ],
      },
      {
        version: '1.6.5',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.5.',
          },
        ],
      },
      {
        version: '1.6.4',
        date: '2026-12-29',
        summary: 'Kinloom v1.6.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.4.',
          },
        ],
      },
      {
        version: '1.6.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.3.',
          },
        ],
      },
      {
        version: '1.6.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.2.',
          },
        ],
      },
      {
        version: '1.6.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.1.',
          },
        ],
      },
      {
        version: '1.6.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.0.',
          },
        ],
      },
      {
        version: '1.5.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.3.',
          },
        ],
      },
      {
        version: '1.5.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.2.',
          },
        ],
      },
      {
        version: '1.5.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.1.',
          },
        ],
      },
      {
        version: '1.5.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.0.',
          },
        ],
      },
      {
        version: '1.4.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.4.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.4.0.',
          },
        ],
      },
      {
        version: '1.3.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.3.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.3.0.',
          },
        ],
      },
      {
        version: '1.2.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.3.',
          },
        ],
      },
      {
        version: '1.2.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.2.',
          },
        ],
      },
      {
        version: '1.2.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.1.',
          },
        ],
      },
      {
        version: '1.2.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.0.',
          },
        ],
      },
      {
        version: '1.1.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.1.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.1.0.',
          },
        ],
      },
      {
        version: '1.0.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.0.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.0.0.',
          },
        ],
      },
      {
        version: '0.189.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.189.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.189.0.',
          },
        ],
      },
      {
        version: '0.188.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.188.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.188.0.',
          },
        ],
      },
      {
        version: '0.187.2',
        date: '2026-12-27',
        summary: 'Kinloom v0.187.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.2.',
          },
        ],
      },
      {
        version: '0.187.1',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.1.',
          },
        ],
      },
      {
        version: '0.187.0',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.0.',
          },
        ],
      },
      {
        version: '0.186.3',
        date: '2026-12-26',
        summary: 'Kinloom v0.186.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.3.',
          },
        ],
      },
      {
        version: '0.186.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.2.',
          },
        ],
      },
      {
        version: '0.186.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.1.',
          },
        ],
      },
      {
        version: '0.186.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.0.',
          },
        ],
      },
      {
        version: '0.185.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.2.',
          },
        ],
      },
      {
        version: '0.185.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.1.',
          },
        ],
      },
      {
        version: '0.185.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.0.',
          },
        ],
      },
      {
        version: '0.184.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.184.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.184.0.',
          },
        ],
      },
      {
        version: '0.183.3',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.3.',
          },
        ],
      },
      {
        version: '0.183.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.2.',
          },
        ],
      },
      {
        version: '0.183.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.1.',
          },
        ],
      },
      {
        version: '0.183.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.183.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.0.',
          },
        ],
      },
      {
        version: '0.182.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.182.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.182.0.',
          },
        ],
      },
      {
        version: '0.181.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.181.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.181.0.',
          },
        ],
      },
      {
        version: '0.180.1',
        date: '2026-12-24',
        summary: 'Kinloom v0.180.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.1.',
          },
        ],
      },
      {
        version: '0.180.0',
        date: '2026-12-23',
        summary: 'Kinloom v0.180.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.0.',
          },
        ],
      },
      {
        version: '0.179.2',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.2.',
          },
        ],
      },
      {
        version: '0.179.1',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.1.',
          },
        ],
      },
      {
        version: '0.179.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.0.',
          },
        ],
      },
      {
        version: '0.178.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.178.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.178.0.',
          },
        ],
      },
      {
        version: '0.177.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.177.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.177.0.',
          },
        ],
      },
      {
        version: '0.176.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.176.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.176.0.',
          },
        ],
      },
      {
        version: '0.175.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.3.',
          },
        ],
      },
      {
        version: '0.175.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.2.',
          },
        ],
      },
      {
        version: '0.175.1',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.1.',
          },
        ],
      },
      {
        version: '0.175.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.0.',
          },
        ],
      },
      {
        version: '0.174.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.174.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.174.0.',
          },
        ],
      },
      {
        version: '0.173.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.173.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.173.0.',
          },
        ],
      },
      {
        version: '0.172.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.3.',
          },
        ],
      },
      {
        version: '0.172.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.2.',
          },
        ],
      },
      {
        version: '0.172.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.1.',
          },
        ],
      },
      {
        version: '0.172.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.0.',
          },
        ],
      },
      {
        version: '0.171.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.1.',
          },
        ],
      },
      {
        version: '0.171.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.0.',
          },
        ],
      },
      {
        version: '0.170.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.170.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.170.0.',
          },
        ],
      },
      {
        version: '0.169.3',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.3.',
          },
        ],
      },
      {
        version: '0.169.2',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.2.',
          },
        ],
      },
      {
        version: '0.169.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.1.',
          },
        ],
      },
      {
        version: '0.169.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.0.',
          },
        ],
      },
      {
        version: '0.168.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.168.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.168.0.',
          },
        ],
      },
      {
        version: '0.167.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.167.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.167.0.',
          },
        ],
      },
      {
        version: '0.166.2',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.2.',
          },
        ],
      },
      {
        version: '0.166.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.1.',
          },
        ],
      },
      {
        version: '0.166.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.0.',
          },
        ],
      },
      {
        version: '0.165.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.165.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.165.0.',
          },
        ],
      },
      {
        version: '0.164.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.1.',
          },
        ],
      },
      {
        version: '0.164.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.0.',
          },
        ],
      },
      {
        version: '0.163.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.163.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.163.0.',
          },
        ],
      },
      {
        version: '0.162.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.162.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.162.0.',
          },
        ],
      },
      {
        version: '0.161.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.161.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.161.0.',
          },
        ],
      },
      {
        version: '0.160.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.160.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.160.0.',
          },
        ],
      },
      {
        version: '0.159.12',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.12 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.12.',
          },
        ],
      },
      {
        version: '0.159.11',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.11 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.11.',
          },
        ],
      },
      {
        version: '0.159.10',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.10.',
          },
        ],
      },
      {
        version: '0.159.9',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.9.',
          },
        ],
      },
      {
        version: '0.159.8',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.8.',
          },
        ],
      },
      {
        version: '0.159.7',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.7.',
          },
        ],
      },
      {
        version: '0.159.6',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.6.',
          },
        ],
      },
      {
        version: '0.159.5',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.5.',
          },
        ],
      },
      {
        version: '0.159.4',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.4.',
          },
        ],
      },
      {
        version: '0.159.3',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.3.',
          },
        ],
      },
      {
        version: '0.159.2',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.2.',
          },
        ],
      },
      {
        version: '0.159.1',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.1.',
          },
        ],
      },
      {
        version: '0.159.0',
        date: '2026-12-18',
        summary:
          'Updated D1 SQL migration parsing for migration 0017 and adopted the shared SSRF IP policy in HTTP URL validation.',
        changes: [
          {
            category: 'changed',
            text: 'Updated sqlParser.ts to support D1 migration 0017 statements and wired urlPolicy.ts to the shared @kinloom/core SSRF IP classifier.',
          },
        ],
      },
      {
        version: '0.158.2',
        date: '2026-12-17',
        summary: 'Kinloom v0.158.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.158.2.',
          },
        ],
      },
      {
        version: '0.158.1',
        date: '2026-12-17',
        summary:
          'Refocused kinloom welcome-guide into a 2-page Account Sign-Up Guide comparing Option A (Google) and Option B (Email) with live sign-up screen captures.',
        changes: [
          {
            category: 'changed',
            text: 'Refocused welcomeGuideSpec.ts, renderWelcomeGuide.ts, and loopbackServer.ts into a focused 2-page Account Sign-Up Guide covering opening an invitation link, Option A (Google), and Option B (Email) including the server Continue confirmation page.',
          },
          {
            category: 'changed',
            text: 'Simplified welcome-guide loopback capture to render sign-up flows without person-page mocks and verified 2-page Letter PDF output in kinloom welcome-guide --check.',
          },
        ],
      },
      {
        version: '0.158.0',
        date: '2026-12-17',
        summary:
          'Added the offline-shareable, self-verifying kinloom welcome-guide generator with annotated retina screenshots, single-file HTML and Letter PDF output, deceased-only privacy enforcement, and automated drift verification.',
        changes: [
          {
            category: 'added',
            text: 'Added the kinloom welcome-guide command (welcomeGuideCommand.ts, renderWelcomeGuide.ts, annotateScreenshot.ts, welcomeGuideSpec.ts) generating single-file offline HTML and printable Letter PDF guides with annotated retina screenshots and SVG arrows.',
          },
          {
            category: 'security',
            text: 'Enforced a deceased-only privacy fence across loopback media serving (loopbackServer.ts), local deceased thumbnail fallbacks, archive-media asset lookup, and optional --person <slug> selection that rejects living people.',
          },
          {
            category: 'added',
            text: 'Added automated fail-on-drift verification via kinloom welcome-guide --check and npm run check:welcome-guide across local checks and CI workflows.',
          },
        ],
      },
      {
        version: '0.157.6',
        date: '2026-12-17',
        summary:
          'Scaled CI Typst cgroup memory limits dynamically with OOM diagnostics and preserved balanced parentheses in book plate titles with automated layout linting.',
        changes: [
          {
            category: 'fixed',
            text: 'Scaled Typst systemd cgroup MemoryMax to 75% of host RAM clamped to 3G-12G on CI runners while preserving the local 3G default, KINLOOM_TYPST_MEMORY_MAX override, and OOM diagnostic hints in typstRunner.ts.',
          },
          {
            category: 'fixed',
            text: 'Preserved balanced parentheses in book plate titles across bookFormatting.ts and bookBackMatter.ts and added automated unbalanced-parenthesis checks in layoutLinter.ts for BOOK_TYPST_ENGINE_VERSION 2.3.3.',
          },
        ],
      },
      {
        version: '0.157.5',
        date: '2026-12-16',
        summary:
          'Added private-archive CI media auth, O(1) streaming and multipart R2 artifact uploads, fail-closed picture-embedding publish gates, and live book verification checks.',
        changes: [
          {
            category: 'security',
            text: 'Passed authenticated CI media credentials with living-person privacy redaction when staging private-archive book assets in bookPublishingPublish.ts.',
          },
          {
            category: 'added',
            text: 'Added O(1) streaming and native R2 multipart book artifact uploads plus fail-closed picture-embedding publish gates in bookPublishingPublish.ts and live verification checks in verify-live.ts.',
          },
        ],
      },
      {
        version: '0.157.4',
        date: '2026-12-16',
        summary:
          'Added print-DPI image downscaling during book media staging and delivered v0.157.4 Typst layout, memory, index, and 27-rule linter improvements.',
        changes: [
          {
            category: 'added',
            text: 'Added print-DPI sharp downscaling when staging book media in bookPublishingPublish.ts so high-resolution portraits and exhibit images compile within print memory budgets.',
          },
          {
            category: 'changed',
            text: 'Updated book publishing output to use pure human-name headings without "#" register prefixes, full-width trailing exhibit cards, balanced two-column continuations and strict A-Z indexes, cleaned archival provenance punctuation, and O(1) batched Typst queries that eliminate 3 GiB out-of-memory failures on large archives.',
          },
          {
            category: 'added',
            text: 'Integrated the 27-rule book layout linter with per-rule ruleCoverage diagnostics and the book:preview verification workbench.',
          },
        ],
      },
      {
        version: '0.157.3',
        date: '2026-12-15',
        summary:
          'Upgraded the Typst book engine to 2.3.1, hardened EPUB 3.0 accessibility layouts, and expanded book layout linting to 25 automated checks.',
        changes: [
          {
            category: 'changed',
            text: 'Upgraded the Typst book engine to 2.3.1: separated multi-volume display titles and italic volume subtitles without leading dashes or descender collisions, balanced two-column continuations to prevent orphaned Column-1 subheadings and tail imbalances, added sentence-boundary opener packing that preserves initials and abbreviations, tuned native Typst 0.15 widow, orphan, and hyphenation costs, prevented 1-row Chronological Life Events table splits, enforced visual-order FIG. 1..N numbering synchronized with inline (See Fig. N) citations, and ensured even interior page counts after Pass-2 folio resolution.',
          },
          {
            category: 'fixed',
            text: 'Hardened EPUB 3.0 layout (epubFromIr.ts) for mobile viewports and 175% accessibility font scale with fixed-layout responsive tables, wrappable badges, bounded images, and CSS fragmentation guards.',
          },
          {
            category: 'added',
            text: 'Expanded layoutLinter.ts to 25 automated checks covering line composition, micro-pagination, figure ordering, split tables, and title collisions, and added npm run book:preview -- --check for a 6-trim PDF sweep and Playwright EPUB 3.0 multi-viewport fragmentation checks.',
          },
        ],
      },
      {
        version: '0.157.2',
        date: '2026-12-15',
        summary:
          'Updated CLI test suites for Miniflare v5 native configurations and synchronized version metadata for Kinloom v0.157.2.',
        changes: [
          {
            category: 'changed',
            text: 'Migrated CLI migration tests to Miniflare v5 native Worker configs and updated package version to 0.157.2.',
          },
        ],
      },
      {
        version: '0.157.1',
        date: '2026-12-15',
        summary:
          'Fixed static Open Graph portrait loading and added the OG card preview workbench and layout linter.',
        changes: [
          {
            category: 'fixed',
            text: 'Raised the static Open Graph lossless PNG threshold to 1.5 MiB (0 vignette fallbacks), added thumb_url to portrait_url to linked portrait media failover, and excluded resvg-unsupported WebP vignette candidates in prerenderStatic.',
          },
          {
            category: 'added',
            text: 'Added the npm run og:preview visual workbench, automated --check layout linter, and contact-sheet exporter for 1200x630 Open Graph cards.',
          },
        ],
      },
      {
        version: '0.157.0',
        date: '2026-12-14',
        summary: 'Added kinloom prerender-static command with canonical slugs and stale-output cleanup.',
        changes: [
          {
            category: 'added',
            text: 'Added kinloom prerender-static with canonical-slug output, stale-output cleanup, and VITE_BASE_PATH fallback support.',
          },
          {
            category: 'changed',
            text: 'Updated CLI setup and init flows for Kinloom v0.157.0.',
          },
        ],
      },
      {
        version: '0.156.0',
        date: '2026-12-13',
        summary:
          'Aligned CLI book edition hashing with Tier 2 private-book minimal living member rules and added live ops verification.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned edition hashing in bookPublishingPublish.ts with @kinloom/server Tier 2 private-book minimal living member rules (allowLivingPortraits: false).',
          },
          {
            category: 'added',
            text: 'Added ops verify-live command support for post-deploy verification checks.',
          },
        ],
      },
      {
        version: '0.155.0',
        date: '2026-12-13',
        summary:
          'Added Pass-1 opener-spill self-healing, host-wide Typst runner lockfile serialization, and a 3G systemd cgroup memory cap.',
        changes: [
          {
            category: 'fixed',
            text: 'Wired Pass-1 opener-spill self-healing and Pass-2 final-column balancing into bookPublishingPublish.ts.',
          },
          {
            category: 'changed',
            text: 'Added host-wide lockfile serialization and a 3G systemd cgroup memory cap in typstRunner.ts to bound Typst memory during concurrent builds.',
          },
        ],
      },
      {
        version: '0.154.1',
        date: '2026-12-12',
        summary: 'Kinloom v0.154.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.1.',
          },
        ],
      },
      {
        version: '0.154.0',
        date: '2026-12-10',
        summary: 'Kinloom v0.154.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.0.',
          },
        ],
      },
      {
        version: '0.153.2',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.2.',
          },
        ],
      },
      {
        version: '0.153.1',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.1.',
          },
        ],
      },
      {
        version: '0.153.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.153.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.0.',
          },
        ],
      },
      {
        version: '0.152.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.1.',
          },
        ],
      },
      {
        version: '0.152.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.0.',
          },
        ],
      },
      {
        version: '0.151.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.151.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.151.0.',
          },
        ],
      },
      {
        version: '0.150.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.150.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.150.0.',
          },
        ],
      },
      {
        version: '0.149.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.1.',
          },
        ],
      },
      {
        version: '0.149.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.0.',
          },
        ],
      },
      {
        version: '0.148.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.148.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.148.0.',
          },
        ],
      },
      {
        version: '0.147.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.147.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.147.0.',
          },
        ],
      },
      {
        version: '0.146.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.146.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.146.0.',
          },
        ],
      },
      {
        version: '0.145.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.145.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.145.0.',
          },
        ],
      },
      {
        version: '0.144.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.144.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.144.0.',
          },
        ],
      },
      {
        version: '0.143.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.1.',
          },
        ],
      },
      {
        version: '0.143.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.0.',
          },
        ],
      },
      {
        version: '0.142.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.2.',
          },
        ],
      },
      {
        version: '0.142.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.1.',
          },
        ],
      },
      {
        version: '0.142.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.0.',
          },
        ],
      },
      {
        version: '0.141.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.3.',
          },
        ],
      },
      {
        version: '0.141.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.2.',
          },
        ],
      },
      {
        version: '0.141.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.1.',
          },
        ],
      },
      {
        version: '0.141.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.0.',
          },
        ],
      },
      {
        version: '0.140.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.1.',
          },
        ],
      },
      {
        version: '0.140.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.0.',
          },
        ],
      },
      {
        version: '0.139.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.2.',
          },
        ],
      },
      {
        version: '0.139.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.1.',
          },
        ],
      },
      {
        version: '0.139.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.0.',
          },
        ],
      },
      {
        version: '0.138.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.138.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.138.0.',
          },
        ],
      },
      {
        version: '0.137.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.137.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.137.0.',
          },
        ],
      },
      {
        version: '0.136.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.1.',
          },
        ],
      },
      {
        version: '0.136.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.0.',
          },
        ],
      },
      {
        version: '0.135.9',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.9.',
          },
        ],
      },
      {
        version: '0.135.8',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.8.',
          },
        ],
      },
      {
        version: '0.135.7',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.7.',
          },
        ],
      },
      {
        version: '0.135.6',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.6.',
          },
        ],
      },
      {
        version: '0.135.5',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.5.',
          },
        ],
      },
      {
        version: '0.135.4',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.4.',
          },
        ],
      },
      {
        version: '0.135.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.3.',
          },
        ],
      },
      {
        version: '0.135.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.2.',
          },
        ],
      },
      {
        version: '0.135.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.1.',
          },
        ],
      },
      {
        version: '0.135.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.0.',
          },
        ],
      },
      {
        version: '0.134.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.1.',
          },
        ],
      },
      {
        version: '0.134.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.0.',
          },
        ],
      },
      {
        version: '0.133.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.133.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.1.',
          },
        ],
      },
      {
        version: '0.133.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.133.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.0.',
          },
        ],
      },
      {
        version: '0.132.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.1.',
          },
        ],
      },
      {
        version: '0.132.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.0.',
          },
        ],
      },
      {
        version: '0.131.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.131.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.131.0.',
          },
        ],
      },
      {
        version: '0.130.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.2.',
          },
        ],
      },
      {
        version: '0.130.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.1.',
          },
        ],
      },
      {
        version: '0.130.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.0.',
          },
        ],
      },
      {
        version: '0.129.3',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.3.',
          },
        ],
      },
      {
        version: '0.129.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.2.',
          },
        ],
      },
      {
        version: '0.129.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.1.',
          },
        ],
      },
      {
        version: '0.129.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.129.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.0.',
          },
        ],
      },
      {
        version: '0.128.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.6.',
          },
        ],
      },
      {
        version: '0.128.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.5.',
          },
        ],
      },
      {
        version: '0.128.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.4.',
          },
        ],
      },
      {
        version: '0.128.3',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.3.',
          },
        ],
      },
      {
        version: '0.128.2',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.2.',
          },
        ],
      },
      {
        version: '0.128.1',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.1.',
          },
        ],
      },
      {
        version: '0.128.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.0.',
          },
        ],
      },
      {
        version: '0.127.9',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.9.',
          },
        ],
      },
      {
        version: '0.127.8',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.8.',
          },
        ],
      },
      {
        version: '0.127.7',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.7.',
          },
        ],
      },
      {
        version: '0.127.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.6.',
          },
        ],
      },
      {
        version: '0.127.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.5.',
          },
        ],
      },
      {
        version: '0.127.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.4.',
          },
        ],
      },
      {
        version: '0.127.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.3.',
          },
        ],
      },
      {
        version: '0.127.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.2.',
          },
        ],
      },
      {
        version: '0.127.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.1.',
          },
        ],
      },
      {
        version: '0.127.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.0.',
          },
        ],
      },
      {
        version: '0.126.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.126.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.126.0.',
          },
        ],
      },
      {
        version: '0.125.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.2.',
          },
        ],
      },
      {
        version: '0.125.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.1.',
          },
        ],
      },
      {
        version: '0.125.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.0.',
          },
        ],
      },
      {
        version: '0.124.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.124.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.124.0.',
          },
        ],
      },
      {
        version: '0.123.10',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.10.',
          },
        ],
      },
      {
        version: '0.123.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.9.',
          },
        ],
      },
      {
        version: '0.123.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.8.',
          },
        ],
      },
      {
        version: '0.123.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.7.',
          },
        ],
      },
      {
        version: '0.123.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.6.',
          },
        ],
      },
      {
        version: '0.123.5',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.5.',
          },
        ],
      },
      {
        version: '0.123.4',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.4.',
          },
        ],
      },
      {
        version: '0.123.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.3.',
          },
        ],
      },
      {
        version: '0.123.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.2.',
          },
        ],
      },
      {
        version: '0.123.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.1.',
          },
        ],
      },
      {
        version: '0.123.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.0.',
          },
        ],
      },
      {
        version: '0.122.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.9.',
          },
        ],
      },
      {
        version: '0.122.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.8.',
          },
        ],
      },
      {
        version: '0.122.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.7.',
          },
        ],
      },
      {
        version: '0.122.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.6.',
          },
        ],
      },
      {
        version: '0.122.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.5.',
          },
        ],
      },
      {
        version: '0.122.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.4.',
          },
        ],
      },
      {
        version: '0.122.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.3.',
          },
        ],
      },
      {
        version: '0.122.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.2.',
          },
        ],
      },
      {
        version: '0.122.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.1.',
          },
        ],
      },
      {
        version: '0.122.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.0.',
          },
        ],
      },
      {
        version: '0.121.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.121.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.121.0.',
          },
        ],
      },
      {
        version: '0.120.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.120.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.120.0.',
          },
        ],
      },
      {
        version: '0.119.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.119.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.119.0.',
          },
        ],
      },
      {
        version: '0.118.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.118.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.118.0.',
          },
        ],
      },
      {
        version: '0.117.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.2.',
          },
        ],
      },
      {
        version: '0.117.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.1.',
          },
        ],
      },
      {
        version: '0.117.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.0.',
          },
        ],
      },
      {
        version: '0.116.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.116.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.116.0.',
          },
        ],
      },
      {
        version: '0.115.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.2.',
          },
        ],
      },
      {
        version: '0.115.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.1.',
          },
        ],
      },
      {
        version: '0.115.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.0.',
          },
        ],
      },
      {
        version: '0.114.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.5.',
          },
        ],
      },
      {
        version: '0.114.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.4.',
          },
        ],
      },
      {
        version: '0.114.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.3.',
          },
        ],
      },
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Aligned CLI release with v0.114.2 OAuth consent CSP fix.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/cli version with v0.114.2 release.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Aligned CLI release with v0.114.1 WebMCP navigation fix.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/cli version with v0.114.1 release.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Aligned CLI release with v0.114.0 built-in stateless OAuth 2.1 for Remote MCP.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/cli version with v0.114.0 built-in OAuth 2.1 MCP release.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Aligned CLI release with v0.113.1 capabilities.mcpAuthMode update.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/cli version with v0.113.1 capabilities.mcpAuthMode fix.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary: 'Aligned CLI release with v0.113.0 MCP and WebMCP AI assistants release.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/cli version with v0.113.0 Remote MCP, WebMCP, and /ai-assistants release.',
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
        version: '1.7.4',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.4.',
          },
        ],
      },
      {
        version: '1.7.3',
        date: '2027-01-02',
        summary: 'Kinloom v1.7.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.3.',
          },
        ],
      },
      {
        version: '1.7.2',
        date: '2027-01-01',
        summary: 'Kinloom v1.7.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.2.',
          },
        ],
      },
      {
        version: '1.7.1',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.1.',
          },
        ],
      },
      {
        version: '1.7.0',
        date: '2026-12-31',
        summary: 'Kinloom v1.7.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.7.0.',
          },
        ],
      },
      {
        version: '1.6.10',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.10.',
          },
        ],
      },
      {
        version: '1.6.9',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.9.',
          },
        ],
      },
      {
        version: '1.6.8',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.8.',
          },
        ],
      },
      {
        version: '1.6.7',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.7.',
          },
        ],
      },
      {
        version: '1.6.6',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.6.',
          },
        ],
      },
      {
        version: '1.6.5',
        date: '2026-12-30',
        summary: 'Kinloom v1.6.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.5.',
          },
        ],
      },
      {
        version: '1.6.4',
        date: '2026-12-29',
        summary: 'Kinloom v1.6.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.4.',
          },
        ],
      },
      {
        version: '1.6.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.3.',
          },
        ],
      },
      {
        version: '1.6.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.2.',
          },
        ],
      },
      {
        version: '1.6.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.1.',
          },
        ],
      },
      {
        version: '1.6.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.6.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.6.0.',
          },
        ],
      },
      {
        version: '1.5.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.3.',
          },
        ],
      },
      {
        version: '1.5.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.2.',
          },
        ],
      },
      {
        version: '1.5.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.1.',
          },
        ],
      },
      {
        version: '1.5.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.5.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.5.0.',
          },
        ],
      },
      {
        version: '1.4.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.4.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.4.0.',
          },
        ],
      },
      {
        version: '1.3.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.3.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.3.0.',
          },
        ],
      },
      {
        version: '1.2.3',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.3.',
          },
        ],
      },
      {
        version: '1.2.2',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.2.',
          },
        ],
      },
      {
        version: '1.2.1',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.1.',
          },
        ],
      },
      {
        version: '1.2.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.2.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.2.0.',
          },
        ],
      },
      {
        version: '1.1.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.1.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.1.0.',
          },
        ],
      },
      {
        version: '1.0.0',
        date: '2026-12-27',
        summary: 'Kinloom v1.0.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v1.0.0.',
          },
        ],
      },
      {
        version: '0.189.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.189.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.189.0.',
          },
        ],
      },
      {
        version: '0.188.0',
        date: '2026-12-27',
        summary: 'Kinloom v0.188.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.188.0.',
          },
        ],
      },
      {
        version: '0.187.2',
        date: '2026-12-27',
        summary: 'Kinloom v0.187.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.2.',
          },
        ],
      },
      {
        version: '0.187.1',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.1.',
          },
        ],
      },
      {
        version: '0.187.0',
        date: '2026-12-26',
        summary: 'Kinloom v0.187.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.187.0.',
          },
        ],
      },
      {
        version: '0.186.3',
        date: '2026-12-26',
        summary: 'Kinloom v0.186.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.3.',
          },
        ],
      },
      {
        version: '0.186.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.2.',
          },
        ],
      },
      {
        version: '0.186.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.1.',
          },
        ],
      },
      {
        version: '0.186.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.186.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.186.0.',
          },
        ],
      },
      {
        version: '0.185.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.2.',
          },
        ],
      },
      {
        version: '0.185.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.1.',
          },
        ],
      },
      {
        version: '0.185.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.185.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.185.0.',
          },
        ],
      },
      {
        version: '0.184.0',
        date: '2026-12-25',
        summary: 'Kinloom v0.184.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.184.0.',
          },
        ],
      },
      {
        version: '0.183.3',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.3.',
          },
        ],
      },
      {
        version: '0.183.2',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.2.',
          },
        ],
      },
      {
        version: '0.183.1',
        date: '2026-12-25',
        summary: 'Kinloom v0.183.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.1.',
          },
        ],
      },
      {
        version: '0.183.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.183.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.183.0.',
          },
        ],
      },
      {
        version: '0.182.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.182.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.182.0.',
          },
        ],
      },
      {
        version: '0.181.0',
        date: '2026-12-24',
        summary: 'Kinloom v0.181.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.181.0.',
          },
        ],
      },
      {
        version: '0.180.1',
        date: '2026-12-24',
        summary: 'Kinloom v0.180.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.1.',
          },
        ],
      },
      {
        version: '0.180.0',
        date: '2026-12-23',
        summary: 'Kinloom v0.180.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.180.0.',
          },
        ],
      },
      {
        version: '0.179.2',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.2.',
          },
        ],
      },
      {
        version: '0.179.1',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.1.',
          },
        ],
      },
      {
        version: '0.179.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.179.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.179.0.',
          },
        ],
      },
      {
        version: '0.178.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.178.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.178.0.',
          },
        ],
      },
      {
        version: '0.177.0',
        date: '2026-12-22',
        summary: 'Kinloom v0.177.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.177.0.',
          },
        ],
      },
      {
        version: '0.176.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.176.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.176.0.',
          },
        ],
      },
      {
        version: '0.175.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.3.',
          },
        ],
      },
      {
        version: '0.175.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.2.',
          },
        ],
      },
      {
        version: '0.175.1',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.1.',
          },
        ],
      },
      {
        version: '0.175.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.175.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.175.0.',
          },
        ],
      },
      {
        version: '0.174.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.174.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.174.0.',
          },
        ],
      },
      {
        version: '0.173.0',
        date: '2026-12-21',
        summary: 'Kinloom v0.173.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.173.0.',
          },
        ],
      },
      {
        version: '0.172.3',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.3.',
          },
        ],
      },
      {
        version: '0.172.2',
        date: '2026-12-21',
        summary: 'Kinloom v0.172.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.2.',
          },
        ],
      },
      {
        version: '0.172.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.1.',
          },
        ],
      },
      {
        version: '0.172.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.172.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.172.0.',
          },
        ],
      },
      {
        version: '0.171.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.1.',
          },
        ],
      },
      {
        version: '0.171.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.171.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.171.0.',
          },
        ],
      },
      {
        version: '0.170.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.170.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.170.0.',
          },
        ],
      },
      {
        version: '0.169.3',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.3.',
          },
        ],
      },
      {
        version: '0.169.2',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.2.',
          },
        ],
      },
      {
        version: '0.169.1',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.1.',
          },
        ],
      },
      {
        version: '0.169.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.169.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.169.0.',
          },
        ],
      },
      {
        version: '0.168.0',
        date: '2026-12-20',
        summary: 'Kinloom v0.168.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.168.0.',
          },
        ],
      },
      {
        version: '0.167.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.167.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.167.0.',
          },
        ],
      },
      {
        version: '0.166.2',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.2.',
          },
        ],
      },
      {
        version: '0.166.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.1.',
          },
        ],
      },
      {
        version: '0.166.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.166.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.166.0.',
          },
        ],
      },
      {
        version: '0.165.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.165.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.165.0.',
          },
        ],
      },
      {
        version: '0.164.1',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.1.',
          },
        ],
      },
      {
        version: '0.164.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.164.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.164.0.',
          },
        ],
      },
      {
        version: '0.163.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.163.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.163.0.',
          },
        ],
      },
      {
        version: '0.162.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.162.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.162.0.',
          },
        ],
      },
      {
        version: '0.161.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.161.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.161.0.',
          },
        ],
      },
      {
        version: '0.160.0',
        date: '2026-12-19',
        summary: 'Kinloom v0.160.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.160.0.',
          },
        ],
      },
      {
        version: '0.159.12',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.12 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.12.',
          },
        ],
      },
      {
        version: '0.159.11',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.11 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.11.',
          },
        ],
      },
      {
        version: '0.159.10',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.10.',
          },
        ],
      },
      {
        version: '0.159.9',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.9.',
          },
        ],
      },
      {
        version: '0.159.8',
        date: '2026-12-19',
        summary: 'Kinloom v0.159.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.8.',
          },
        ],
      },
      {
        version: '0.159.7',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.7.',
          },
        ],
      },
      {
        version: '0.159.6',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.6.',
          },
        ],
      },
      {
        version: '0.159.5',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.5.',
          },
        ],
      },
      {
        version: '0.159.4',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.4.',
          },
        ],
      },
      {
        version: '0.159.3',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.3.',
          },
        ],
      },
      {
        version: '0.159.2',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.2.',
          },
        ],
      },
      {
        version: '0.159.1',
        date: '2026-12-18',
        summary: 'Kinloom v0.159.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.159.1.',
          },
        ],
      },
      {
        version: '0.159.0',
        date: '2026-12-18',
        summary: 'Aligned package version metadata for Kinloom v0.159.0.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.159.0.',
          },
        ],
      },
      {
        version: '0.158.2',
        date: '2026-12-17',
        summary: 'Kinloom v0.158.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.158.2.',
          },
        ],
      },
      {
        version: '0.158.1',
        date: '2026-12-17',
        summary: 'Updated Kinloom Design Tokens version metadata for Kinloom v0.158.1.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.158.1 to stay synchronized with the Kinloom v0.158.1 release.',
          },
        ],
      },
      {
        version: '0.158.0',
        date: '2026-12-17',
        summary: 'Updated Kinloom Design Tokens version metadata for Kinloom v0.158.0.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.158.0 to stay synchronized with the Kinloom v0.158.0 release.',
          },
        ],
      },
      {
        version: '0.157.6',
        date: '2026-12-17',
        summary: 'Updated Kinloom Design Tokens version metadata for Kinloom v0.157.6.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.6 to stay synchronized with the Kinloom v0.157.6 release.',
          },
        ],
      },
      {
        version: '0.157.5',
        date: '2026-12-16',
        summary: 'Updated Kinloom Design Tokens version metadata for Kinloom v0.157.5.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.5 to stay synchronized with the Kinloom v0.157.5 release.',
          },
        ],
      },
      {
        version: '0.157.4',
        date: '2026-12-16',
        summary: 'Updated Kinloom Design Tokens version metadata for Kinloom v0.157.4.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.4 to stay synchronized with the Kinloom v0.157.4 release.',
          },
        ],
      },
      {
        version: '0.157.3',
        date: '2026-12-15',
        summary: 'Updated Kinloom Design Tokens version metadata for Kinloom v0.157.3.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.3 to stay synchronized with the Kinloom v0.157.3 release.',
          },
        ],
      },
      {
        version: '0.157.2',
        date: '2026-12-15',
        summary: 'Updated Kinloom Design Tokens version metadata for Kinloom v0.157.2.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.2 to stay synchronized with the Kinloom v0.157.2 release.',
          },
        ],
      },
      {
        version: '0.157.1',
        date: '2026-12-15',
        summary: 'Updated Kinloom Design Tokens version metadata for Kinloom v0.157.1.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.1 to stay synchronized with the Kinloom v0.157.1 release.',
          },
        ],
      },
      {
        version: '0.157.0',
        date: '2026-12-14',
        summary: 'Updated Kinloom Design Tokens version metadata for Kinloom v0.157.0.',
        changes: [
          {
            category: 'changed',
            text: 'Updated package version to 0.157.0 to stay synchronized with the Kinloom v0.157.0 release.',
          },
        ],
      },
      {
        version: '0.156.0',
        date: '2026-12-13',
        summary: 'Kinloom v0.156.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.156.0.',
          },
        ],
      },
      {
        version: '0.155.0',
        date: '2026-12-13',
        summary: 'Kinloom v0.155.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.155.0.',
          },
        ],
      },
      {
        version: '0.154.1',
        date: '2026-12-12',
        summary: 'Kinloom v0.154.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.1.',
          },
        ],
      },
      {
        version: '0.154.0',
        date: '2026-12-10',
        summary: 'Kinloom v0.154.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.154.0.',
          },
        ],
      },
      {
        version: '0.153.2',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.2.',
          },
        ],
      },
      {
        version: '0.153.1',
        date: '2026-12-10',
        summary: 'Kinloom v0.153.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.1.',
          },
        ],
      },
      {
        version: '0.153.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.153.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.153.0.',
          },
        ],
      },
      {
        version: '0.152.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.1.',
          },
        ],
      },
      {
        version: '0.152.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.152.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.152.0.',
          },
        ],
      },
      {
        version: '0.151.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.151.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.151.0.',
          },
        ],
      },
      {
        version: '0.150.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.150.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.150.0.',
          },
        ],
      },
      {
        version: '0.149.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.1.',
          },
        ],
      },
      {
        version: '0.149.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.149.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.149.0.',
          },
        ],
      },
      {
        version: '0.148.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.148.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.148.0.',
          },
        ],
      },
      {
        version: '0.147.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.147.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.147.0.',
          },
        ],
      },
      {
        version: '0.146.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.146.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.146.0.',
          },
        ],
      },
      {
        version: '0.145.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.145.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.145.0.',
          },
        ],
      },
      {
        version: '0.144.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.144.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.144.0.',
          },
        ],
      },
      {
        version: '0.143.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.1.',
          },
        ],
      },
      {
        version: '0.143.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.143.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.143.0.',
          },
        ],
      },
      {
        version: '0.142.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.2.',
          },
        ],
      },
      {
        version: '0.142.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.1.',
          },
        ],
      },
      {
        version: '0.142.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.142.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.142.0.',
          },
        ],
      },
      {
        version: '0.141.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.3.',
          },
        ],
      },
      {
        version: '0.141.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.2.',
          },
        ],
      },
      {
        version: '0.141.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.1.',
          },
        ],
      },
      {
        version: '0.141.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.141.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.141.0.',
          },
        ],
      },
      {
        version: '0.140.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.1.',
          },
        ],
      },
      {
        version: '0.140.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.140.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.140.0.',
          },
        ],
      },
      {
        version: '0.139.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.2.',
          },
        ],
      },
      {
        version: '0.139.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.1.',
          },
        ],
      },
      {
        version: '0.139.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.139.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.139.0.',
          },
        ],
      },
      {
        version: '0.138.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.138.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.138.0.',
          },
        ],
      },
      {
        version: '0.137.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.137.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.137.0.',
          },
        ],
      },
      {
        version: '0.136.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.1.',
          },
        ],
      },
      {
        version: '0.136.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.136.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.136.0.',
          },
        ],
      },
      {
        version: '0.135.9',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.9.',
          },
        ],
      },
      {
        version: '0.135.8',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.8.',
          },
        ],
      },
      {
        version: '0.135.7',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.7.',
          },
        ],
      },
      {
        version: '0.135.6',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.6.',
          },
        ],
      },
      {
        version: '0.135.5',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.5.',
          },
        ],
      },
      {
        version: '0.135.4',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.4.',
          },
        ],
      },
      {
        version: '0.135.3',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.3.',
          },
        ],
      },
      {
        version: '0.135.2',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.2.',
          },
        ],
      },
      {
        version: '0.135.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.1.',
          },
        ],
      },
      {
        version: '0.135.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.135.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.135.0.',
          },
        ],
      },
      {
        version: '0.134.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.1.',
          },
        ],
      },
      {
        version: '0.134.0',
        date: '2026-12-09',
        summary: 'Kinloom v0.134.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.134.0.',
          },
        ],
      },
      {
        version: '0.133.1',
        date: '2026-12-09',
        summary: 'Kinloom v0.133.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.1.',
          },
        ],
      },
      {
        version: '0.133.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.133.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.133.0.',
          },
        ],
      },
      {
        version: '0.132.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.1.',
          },
        ],
      },
      {
        version: '0.132.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.132.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.132.0.',
          },
        ],
      },
      {
        version: '0.131.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.131.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.131.0.',
          },
        ],
      },
      {
        version: '0.130.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.2.',
          },
        ],
      },
      {
        version: '0.130.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.1.',
          },
        ],
      },
      {
        version: '0.130.0',
        date: '2026-12-08',
        summary: 'Kinloom v0.130.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.130.0.',
          },
        ],
      },
      {
        version: '0.129.3',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.3.',
          },
        ],
      },
      {
        version: '0.129.2',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.2.',
          },
        ],
      },
      {
        version: '0.129.1',
        date: '2026-12-08',
        summary: 'Kinloom v0.129.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.1.',
          },
        ],
      },
      {
        version: '0.129.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.129.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.129.0.',
          },
        ],
      },
      {
        version: '0.128.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.6.',
          },
        ],
      },
      {
        version: '0.128.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.5.',
          },
        ],
      },
      {
        version: '0.128.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.4.',
          },
        ],
      },
      {
        version: '0.128.3',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.3.',
          },
        ],
      },
      {
        version: '0.128.2',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.2.',
          },
        ],
      },
      {
        version: '0.128.1',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.1.',
          },
        ],
      },
      {
        version: '0.128.0',
        date: '2026-12-07',
        summary: 'Kinloom v0.128.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.128.0.',
          },
        ],
      },
      {
        version: '0.127.9',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.9.',
          },
        ],
      },
      {
        version: '0.127.8',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.8.',
          },
        ],
      },
      {
        version: '0.127.7',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.7.',
          },
        ],
      },
      {
        version: '0.127.6',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.6.',
          },
        ],
      },
      {
        version: '0.127.5',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.5.',
          },
        ],
      },
      {
        version: '0.127.4',
        date: '2026-12-07',
        summary: 'Kinloom v0.127.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.4.',
          },
        ],
      },
      {
        version: '0.127.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.3.',
          },
        ],
      },
      {
        version: '0.127.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.2.',
          },
        ],
      },
      {
        version: '0.127.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.1.',
          },
        ],
      },
      {
        version: '0.127.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.127.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.127.0.',
          },
        ],
      },
      {
        version: '0.126.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.126.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.126.0.',
          },
        ],
      },
      {
        version: '0.125.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.2.',
          },
        ],
      },
      {
        version: '0.125.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.1.',
          },
        ],
      },
      {
        version: '0.125.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.125.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.125.0.',
          },
        ],
      },
      {
        version: '0.124.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.124.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.124.0.',
          },
        ],
      },
      {
        version: '0.123.10',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.10 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.10.',
          },
        ],
      },
      {
        version: '0.123.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.9.',
          },
        ],
      },
      {
        version: '0.123.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.8.',
          },
        ],
      },
      {
        version: '0.123.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.7.',
          },
        ],
      },
      {
        version: '0.123.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.6.',
          },
        ],
      },
      {
        version: '0.123.5',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.5.',
          },
        ],
      },
      {
        version: '0.123.4',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.4.',
          },
        ],
      },
      {
        version: '0.123.3',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.3.',
          },
        ],
      },
      {
        version: '0.123.2',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.2.',
          },
        ],
      },
      {
        version: '0.123.1',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.1.',
          },
        ],
      },
      {
        version: '0.123.0',
        date: '2026-12-06',
        summary: 'Kinloom v0.123.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.123.0.',
          },
        ],
      },
      {
        version: '0.122.9',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.9 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.9.',
          },
        ],
      },
      {
        version: '0.122.8',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.8 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.8.',
          },
        ],
      },
      {
        version: '0.122.7',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.7 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.7.',
          },
        ],
      },
      {
        version: '0.122.6',
        date: '2026-12-06',
        summary: 'Kinloom v0.122.6 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.6.',
          },
        ],
      },
      {
        version: '0.122.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.5.',
          },
        ],
      },
      {
        version: '0.122.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.4.',
          },
        ],
      },
      {
        version: '0.122.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.3.',
          },
        ],
      },
      {
        version: '0.122.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.2.',
          },
        ],
      },
      {
        version: '0.122.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.1.',
          },
        ],
      },
      {
        version: '0.122.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.122.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.122.0.',
          },
        ],
      },
      {
        version: '0.121.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.121.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.121.0.',
          },
        ],
      },
      {
        version: '0.120.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.120.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.120.0.',
          },
        ],
      },
      {
        version: '0.119.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.119.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.119.0.',
          },
        ],
      },
      {
        version: '0.118.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.118.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.118.0.',
          },
        ],
      },
      {
        version: '0.117.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.2.',
          },
        ],
      },
      {
        version: '0.117.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.1.',
          },
        ],
      },
      {
        version: '0.117.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.117.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.117.0.',
          },
        ],
      },
      {
        version: '0.116.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.116.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.116.0.',
          },
        ],
      },
      {
        version: '0.115.2',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.2 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.2.',
          },
        ],
      },
      {
        version: '0.115.1',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.1 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.1.',
          },
        ],
      },
      {
        version: '0.115.0',
        date: '2026-12-05',
        summary: 'Kinloom v0.115.0 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.115.0.',
          },
        ],
      },
      {
        version: '0.114.5',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.5 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.5.',
          },
        ],
      },
      {
        version: '0.114.4',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.4 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.4.',
          },
        ],
      },
      {
        version: '0.114.3',
        date: '2026-12-05',
        summary: 'Kinloom v0.114.3 release.',
        changes: [
          {
            category: 'changed',
            text: 'Updated module for Kinloom v0.114.3.',
          },
        ],
      },
      {
        version: '0.114.2',
        date: '2026-12-04',
        summary: 'Aligned tokens release with v0.114.2 OAuth consent CSP fix.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/tokens version with v0.114.2 release.',
          },
        ],
      },
      {
        version: '0.114.1',
        date: '2026-12-04',
        summary: 'Aligned tokens release with v0.114.1 WebMCP navigation fix.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/tokens version with v0.114.1 release.',
          },
        ],
      },
      {
        version: '0.114.0',
        date: '2026-12-04',
        summary: 'Aligned tokens release with v0.114.0 built-in stateless OAuth 2.1 for Remote MCP.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/tokens version with v0.114.0 release.',
          },
        ],
      },
      {
        version: '0.113.1',
        date: '2026-12-04',
        summary: 'Aligned tokens release with v0.113.1 capabilities.mcpAuthMode update.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/tokens version with v0.113.1 release.',
          },
        ],
      },
      {
        version: '0.113.0',
        date: '2026-12-04',
        summary: 'Aligned tokens release with v0.113.0 MCP and WebMCP AI assistants release.',
        changes: [
          {
            category: 'changed',
            text: 'Aligned @kinloom/tokens version with v0.113.0 release.',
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
