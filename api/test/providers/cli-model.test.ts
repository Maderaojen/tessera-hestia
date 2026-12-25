import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { claudeAdapter } from '../../src/providers/claude.js';
import { codexAdapter } from '../../src/providers/codex.js';
import { claudeModel, codexModel } from '../../src/providers/cli-model.js';

// Shapes copied from real records (scrubbed): Claude Code 2.1.322's
// assistant records, Codex 0.167.0's turn_context.
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/cli-model');

describe('the model a CLI answers with', () => {
  it('Claude Code: the latest reply of the conversation itself', async () => {
    expect(await claudeAdapter.readModel!(path.join(FIXTURES, 'claude.2.1.322.jsonl'))).toBe('claude-opus-5-5');
  });

  it('Claude Code: not a subagent, nor a reply the CLI wrote itself', () => {
    expect(claudeModel([
      { type: 'assistant', isSidechain: true, message: { model: 'claude-haiku-5-5' } },
      { type: 'assistant', message: { model: '<synthetic>' } },
      { type: 'user', message: { model: 'claude-opus-5-5' } },
    ])).toBeNull();
  });

  it('Codex: the latest turn', async () => {
    expect(await codexAdapter.readModel!(path.join(FIXTURES, 'codex.0.167.0.jsonl'))).toBe('gpt-6.1-sol');
  });

  it('nothing recorded yet', () => {
    expect(claudeModel([])).toBeNull();
    expect(codexModel([{ type: 'turn_context', payload: { model: '' } }])).toBeNull();
  });
});
