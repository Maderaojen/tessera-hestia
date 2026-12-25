import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs script, no declarations
import { checkMultiplexerBoundary } from '../scripts/check-multiplexer-boundary.mjs';

const API = fileURLToPath(new URL('../', import.meta.url));
let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function tree(files: Record<string, string>): string {
  dir = mkdtempSync(path.join(tmpdir(), 'multiplexer-boundary-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

describe('the multiplexer boundary (scripts/check-multiplexer-boundary.mjs)', () => {
  it('holds for api/src and api/modules as they are, with the known exceptions', () => {
    const allow = JSON.parse(readFileSync(path.join(API, 'scripts/check-multiplexer-boundary.allow.json'), 'utf8'));
    expect(checkMultiplexerBoundary(path.join(API, 'src'), allow, path.join(API, 'modules')).problems).toEqual([]);
  });

  it('lets the rest import only the interface, and only the tmux implementation run tmux', () => {
    const src = tree({
      'multiplexer/index.ts': "import { r } from './registry.js';\n",
      'multiplexer/types.ts': 'export type T = 1;\n',
      'multiplexer/registry.ts': "import { t } from './tmux/index.js';\n",
      'multiplexer/tmux/run.ts': "execFileAsync('tmux', ['list-sessions']);\n",
      'sync/ok.ts': "import * as multiplexer from '../multiplexer/index.js';\nimport type { T } from '../multiplexer/types.js';\n",
      'sync/reach.ts': "import { createTmuxMultiplexer } from '../multiplexer/tmux/index.js';\nconst lazy = () => import('../multiplexer/registry.js');\n",
      'probe.ts': "spawnSync('tmux', ['display-message']);\n",
      'argv.ts': "run(['tmux', '-L', socket]);\n",
    });
    expect(checkMultiplexerBoundary(src).problems.sort()).toEqual([
      'multiplexer-internals sync/reach.ts → multiplexer/registry.ts',
      'multiplexer-internals sync/reach.ts → multiplexer/tmux/index.ts',
      'tmux-exec argv.ts → runs tmux',
      'tmux-exec probe.ts → runs tmux',
    ]);
  });

  it('takes a listed exception, and reports one that no longer matches', () => {
    const src = tree({ 'probe.ts': "spawnSync('tmux', []);\n" });
    expect(checkMultiplexerBoundary(src, [{ rule: 'tmux-exec', file: 'probe.ts' }]).problems).toEqual([]);
    expect(checkMultiplexerBoundary(src, [{ rule: 'tmux-exec', file: 'probe.ts' }, { rule: 'tmux-exec', file: 'gone.ts' }]).problems)
      .toEqual(['stale allow entry (remove it): tmux-exec gone.ts']);
  });
});
