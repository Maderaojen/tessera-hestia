import { createMemoryMultiplexer } from '../../src/multiplexer/memory/index.js';
import { multiplexerContract } from './contract.js';

// The in-memory multiplexer keeps the same promises as tmux.
multiplexerContract('memory', () => ({ multiplexer: createMemoryMultiplexer({ prefix: 'hestiact-' }), prefix: 'hestiact-', settleMs: 0 }));
