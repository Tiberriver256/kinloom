import { describe, expect, it } from 'vitest';
import {
  type BrowserRenderBinding,
  extractPluginSettingsDefaults,
  isPrivateOrReservedIpv4Octets,
  isSafeSameOriginRelativePath,
  type KinloomServerPorts,
  namespaceAgentToolName,
  parseIpv4Octets,
  resolveEffectiveLiving,
  validatePluginSettingsSchemaDefinition,
} from './plugin-sdk.js';

describe('@kinloom/core/plugin-sdk', () => {
  it('exports stable plugin contracts, neutral BrowserRenderBinding, and runtime helpers', () => {
    expect(namespaceAgentToolName('kinloom-recipes', 'search_recipes')).toBe('recipes_search_recipes');
    expect(isSafeSameOriginRelativePath('/media/scans/doc.pdf')).toBe(true);
    expect(isSafeSameOriginRelativePath('https://evil.example/a.pdf')).toBe(false);

    const octets = parseIpv4Octets('127.0.0.1');
    expect(octets).toEqual([127, 0, 0, 1]);
    expect(octets ? isPrivateOrReservedIpv4Octets(octets) : false).toBe(true);

    const schema = {
      version: 1 as const,
      sections: [
        {
          id: 'general',
          title: 'General',
          fields: [
            {
              key: 'enabled',
              label: 'Enabled',
              type: 'boolean' as const,
              defaultValue: false,
            },
          ],
        },
      ],
    };
    expect(() => validatePluginSettingsSchemaDefinition(schema, 'kinloom-sample')).not.toThrow();
    expect(extractPluginSettingsDefaults(schema).values).toEqual({ enabled: false });

    expect(
      resolveEffectiveLiving(
        {
          is_living: false,
          birth_edtf: '2000',
          death_edtf: '',
        },
        { livingCutoffYears: 110, referenceYear: 2026 }
      )
    ).toBe(true);

    // Type-level verification of neutral BrowserRenderBinding and generic runtimeBindings bag
    const binding: BrowserRenderBinding = {
      quickAction: async () => new Response('ok'),
    };
    const partialPorts: Partial<KinloomServerPorts> = {
      browserBinding: binding,
      runtimeBindings: { customQueue: 'bound' },
    };
    expect(partialPorts.runtimeBindings?.['customQueue']).toBe('bound');
  });
});
