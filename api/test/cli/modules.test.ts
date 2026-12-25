import { describe, expect, it } from 'vitest';
import { callModuleCli, moduleCommand, type ModuleCliDeps } from '../../src/cli/modules.js';

// `hestia <command> …` for a module's command:
// forwarded to POST /api/<command>/cli with the tmux it runs in; with no such
// module, said so and 2.

function deps(answer: { status: number; body: unknown }) {
  const out: string[] = [];
  const err: string[] = [];
  const posted: { route: string; body: unknown; headers: Record<string, string> }[] = [];
  const given: ModuleCliDeps = {
    post: async (route, body, headers) => { posted.push({ route, body, headers }); return answer; },
    tmuxName: () => 'hestia-s1',
    cwd: '/repo',
    log: (text) => out.push(text),
    error: (text) => err.push(text),
    noSuchFeature: 'no such feature',
  };
  return { given, out, err, posted };
}

describe('hestia <module command>', () => {
  it('forwards the arguments, the folder and the tmux, and prints what the module answers', async () => {
    const { given, out, posted } = deps({ status: 200, body: { stdout: 'ready\n', exitCode: 0 } });
    expect(await moduleCommand('ledger', ['worktree', 'abc'], given)).toBe(0);
    expect(posted).toEqual([{ route: '/ledger/cli', body: { argv: ['worktree', 'abc'], cwd: '/repo' }, headers: { 'X-Hestia-Tmux': 'hestia-s1' } }]);
    expect(out).toEqual(['ready']);
  });

  it('ends with the module\'s exit code, its words on stderr', async () => {
    const { given, err } = deps({ status: 200, body: { stdout: 'full', exitCode: 1 } });
    expect(await moduleCommand('ledger', ['worktree', 'abc'], given)).toBe(1);
    expect(err).toEqual(['full']);
  });

  it('says there is no such feature, with 2, when no module answers', async () => {
    const { given, err } = deps({ status: 404, body: null });
    expect(await moduleCommand('ledger', [], given)).toBe(2);
    expect(err).toEqual(['no such feature']);
    const { given: path, posted } = deps({ status: 200, body: {} });
    expect(await moduleCommand('../x', [], path)).toBe(2);
    expect(posted).toEqual([]);
  });

  it('gives another refusal\'s code and words', async () => {
    const { given, err } = deps({ status: 409, body: { code: 'example_unavailable', error: 'no git' } });
    expect(await moduleCommand('ledger', ['worktree', 'x'], given)).toBe(1);
    expect(err).toEqual(['example_unavailable: no git']);
  });

  it('reads the answer once, for the command and for agent --ticket alike', async () => {
    expect(await callModuleCli('ledger', ['x'], deps({ status: 200, body: { stdout: 'ok', exitCode: 0 } }).given)).toEqual({ kind: 'answer', stdout: 'ok', exitCode: 0 });
    expect(await callModuleCli('ledger', [], deps({ status: 404, body: null }).given)).toEqual({ kind: 'missing' });
    expect(await callModuleCli('ledger', [], deps({ status: 404, body: { code: 'not_found', error: 'no ticket' } }).given)).toEqual({ kind: 'refused', code: 'not_found', error: 'no ticket' });
    expect(await callModuleCli('ledger', [], deps({ status: 502, body: null }).given)).toEqual({ kind: 'refused', code: '502', error: null });
  });
});
