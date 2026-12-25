// Which multiplexer runs (ADR 0079): every implementation is listed here
// once, and HESTIA_MULTIPLEXER (default tmux) picks one. A name not listed
// stops the backend at start-up (main.ts) with MULTIPLEXER_UNKNOWN rather
// than falling back. Adding one: its folder beside tmux/, a line below, and
// a test file that runs test/multiplexer/contract.ts on it
// (test/multiplexer/registry.test.ts checks that each has one).
import { MULTIPLEXER_ID } from '../config.js';
import { createMemoryMultiplexer } from './memory/index.js';
import { createTmuxMultiplexer } from './tmux/index.js';
import type { Multiplexer } from './types.js';

// memory runs nothing, so it is offered only under the test runner: a real
// backend set to it would open sessions with no CLI in them.
const UNDER_TEST = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';

const IMPLEMENTATIONS: Readonly<Record<string, () => Multiplexer>> = {
  tmux: createTmuxMultiplexer,
  ...(UNDER_TEST ? { memory: () => createMemoryMultiplexer() } : {}),
};

export const MULTIPLEXER_IDS = Object.keys(IMPLEMENTATIONS);

export class MultiplexerError extends Error {
  constructor(readonly code: 'MULTIPLEXER_UNKNOWN', message: string) { super(message); }
}

export function createMultiplexer(id: string): Multiplexer {
  const create = IMPLEMENTATIONS[id];
  if (!create) throw new MultiplexerError('MULTIPLEXER_UNKNOWN', `HESTIA_MULTIPLEXER=${id} is not one this backend has (${MULTIPLEXER_IDS.join(', ')})`);
  return create();
}

let active: Multiplexer | null = null;

/** The multiplexer this run uses, made on first use from HESTIA_MULTIPLEXER. */
export function activeMultiplexer(): Multiplexer {
  active ??= createMultiplexer(MULTIPLEXER_ID);
  return active;
}

/** Use another implementation from now on (tests); null goes back to the configured one. */
export function useMultiplexer(multiplexer: Multiplexer | null): void {
  active = multiplexer;
}
