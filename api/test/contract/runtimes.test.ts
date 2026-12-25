import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLANNED_PROVIDERS, PROVIDERS, PROVIDER_DEFAULT_RUNTIME, PROVIDER_LABELS, RUNTIME_IDS, RUNTIME_SHORT_LABELS, ruleRuntime } from '../../src/contract/runtimes.js';

// The CLI names and pairings both sides read.
describe('contract runtimes', () => {
  it('names every provider and planned provider, and none twice', () => {
    expect(Object.keys(PROVIDER_LABELS).sort()).toEqual([...PROVIDERS, ...PLANNED_PROVIDERS].sort());
    expect(PLANNED_PROVIDERS.some((planned) => (PROVIDERS as readonly string[]).includes(planned))).toBe(false);
  });

  it('gives each provider a default runtime the API drives', () => {
    for (const provider of PROVIDERS) expect(RUNTIME_IDS).toContain(PROVIDER_DEFAULT_RUNTIME[provider]);
    expect(Object.values(PROVIDER_DEFAULT_RUNTIME)).not.toContain('legacy-unknown');
  });

  it('reads the runtime of every limit rule the API emits', () => {
    const dir = path.resolve(import.meta.dirname, '../../src/providers');
    const ruleIds = readdirSync(dir).filter((file) => file.endsWith('.ts'))
      .flatMap((file) => [...readFileSync(path.join(dir, file), 'utf8').matchAll(/ruleId: '([^']+)'/g)].map((match) => match[1]!));
    expect(ruleIds.length).toBeGreaterThan(0);
    for (const ruleId of ruleIds) expect(ruleRuntime(ruleId), ruleId).not.toBeNull();
    expect(ruleRuntime('codex-cli/rate-limits')).toBe('codex-cli');
    expect(ruleRuntime('someone-else/rule')).toBeNull();
    expect(RUNTIME_SHORT_LABELS[ruleRuntime('agy/individual-quota')!]).toBe('Agy');
  });
});
