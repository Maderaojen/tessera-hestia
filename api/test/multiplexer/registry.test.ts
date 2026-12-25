import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as multiplexer from '../../src/multiplexer/index.js';
import { createMemoryMultiplexer } from '../../src/multiplexer/memory/index.js';
import { createMultiplexer, MULTIPLEXER_IDS } from '../../src/multiplexer/registry.js';

afterEach(() => multiplexer.useMultiplexer(null));

describe('multiplexer registry', () => {
  it('runs tmux unless HESTIA_MULTIPLEXER says otherwise', () => {
    expect(multiplexer.multiplexerId()).toBe('tmux');
    expect(multiplexer.multiplexerCapabilities()).toEqual({ externalSessions: true, shellContext: true, screenEvents: true });
  });

  it('runs the contract on every implementation it lists', () => {
    for (const id of MULTIPLEXER_IDS) {
      const file = path.join(import.meta.dirname, `${id}.test.ts`);
      expect(readFileSync(file, 'utf8'), id).toContain('multiplexerContract(');
      expect(createMultiplexer(id).id).toBe(id);
    }
  });

  it('refuses a name it does not have, with its code', () => {
    expect(() => createMultiplexer('screen')).toThrow(expect.objectContaining({ code: 'MULTIPLEXER_UNKNOWN' }));
  });

  it('hands every call to the implementation in use', async () => {
    multiplexer.useMultiplexer(createMemoryMultiplexer({ prefix: 'hestiact-' }));
    expect(multiplexer.multiplexerId()).toBe('memory');
    await multiplexer.openSession('s1', '/tmp');
    await multiplexer.submitText('s1', 'hello');
    expect(await multiplexer.readScreen('s1')).toContain('hello');
    expect(multiplexer.multiplexerCapabilities().externalSessions).toBe(false);
  });
});
