import { describe, expect, it } from 'vitest';
import { createJanusModule } from '../../../src/extensions/janus/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { apiMeta } from '../../../src/routes/meta.js';

describe('the Janus module', () => {
  it('adds an account source and nothing else to what a client sees', () => {
    const module = createJanusModule(createModuleHost());
    expect(module).toMatchObject({ id: 'janus', capabilities: [], routes: [] });
    expect(module.accountSources?.map((source) => source.id)).toEqual(['janus']);
    const { modules: withModules, ...withJanus } = apiMeta([module]);
    const { modules: without, ...withoutJanus } = apiMeta();
    expect(withModules).toEqual(['janus']);
    expect(without).toEqual([]);
    expect(withJanus).toEqual(withoutJanus);
  });
});
