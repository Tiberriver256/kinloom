import { describe, expect, it } from 'vitest';
import { STATIC_AUTO_UPDATE_WORKFLOW_FILENAME, STATIC_AUTO_UPDATE_WORKFLOW_YAML } from './update.js';

describe('static GitHub Pages auto-update workflow template', () => {
  it('targets .github/workflows/kinloom-auto-update.yml', () => {
    expect(STATIC_AUTO_UPDATE_WORKFLOW_FILENAME).toBe('.github/workflows/kinloom-auto-update.yml');
  });

  it('pins GitHub Action SHAs, grants pull-requests: write, and opens PRs via gh pr create', () => {
    expect(STATIC_AUTO_UPDATE_WORKFLOW_YAML).toContain(
      'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'
    );
    expect(STATIC_AUTO_UPDATE_WORKFLOW_YAML).toContain(
      'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1'
    );
    expect(STATIC_AUTO_UPDATE_WORKFLOW_YAML).toContain('pull-requests: write');
    expect(STATIC_AUTO_UPDATE_WORKFLOW_YAML).toContain('gh pr create');
  });
});
