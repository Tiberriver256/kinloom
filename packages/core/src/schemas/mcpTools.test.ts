import { describe, expect, it } from 'vitest';
import {
  isValidAgentToolSlug,
  KINLOOM_MCP_SCOPES,
  McpGetPersonInputSchema,
  McpSearchPeopleInputSchema,
  namespaceAgentToolName,
} from './mcpTools.js';

describe('mcpTools core contribution seam', () => {
  it('excludes archive:admin from permitted MCP scopes', () => {
    expect(KINLOOM_MCP_SCOPES).toEqual(['archive:read', 'archive:propose', 'archive:write']);
    expect((KINLOOM_MCP_SCOPES as readonly string[]).includes('archive:admin')).toBe(false);
  });

  it('validates and namespaces sibling plugin tool names cleanly', () => {
    expect(isValidAgentToolSlug('search_recipes')).toBe(true);
    expect(isValidAgentToolSlug('SearchRecipes')).toBe(false);
    expect(isValidAgentToolSlug('123bad')).toBe(false);

    expect(namespaceAgentToolName('kinloom-recipes', 'search')).toBe('recipes_search');
    expect(namespaceAgentToolName('book-publishing', 'get_readiness')).toBe('book_publishing_get_readiness');
    expect(namespaceAgentToolName('___my---plugin___', 'search')).toBe('my_plugin_search');
    expect(namespaceAgentToolName(`a${'_'.repeat(50_000)}b`, 'search')).toBe('a_b_search');
    expect(() => namespaceAgentToolName('recipes', 'Bad Name')).toThrow(RangeError);
    expect(() => namespaceAgentToolName('---', 'search')).toThrow(RangeError);
    expect(() => namespaceAgentToolName('___', 'search')).toThrow(RangeError);
  });

  it('validates shared archival tool input schemas', () => {
    expect(McpSearchPeopleInputSchema.parse({ query: 'Stout', limit: 10 })).toEqual({
      query: 'Stout',
      limit: 10,
    });
    expect(() => McpSearchPeopleInputSchema.parse({ query: 'Stout', limit: 999 })).toThrow();
    expect(McpGetPersonInputSchema.parse({ id_or_slug: 'john-stout' })).toEqual({
      id_or_slug: 'john-stout',
    });
  });
});
