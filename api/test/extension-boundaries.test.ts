import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs script, no declarations
import { checkExtensionBoundaries } from '../scripts/check-extension-boundaries.mjs';

const API = fileURLToPath(new URL('../', import.meta.url));
let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function tree(files: Record<string, string>): string {
  dir = mkdtempSync(path.join(tmpdir(), 'extension-boundaries-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

describe('the backend extension boundaries (scripts/check-extension-boundaries.mjs)', () => {
  it("holds for api/src and api/modules as they are, with the known exceptions", () => {
    const allow = JSON.parse(readFileSync(path.join(API, 'scripts/check-extension-boundaries.allow.json'), 'utf8'));
    expect(checkExtensionBoundaries(path.join(API, 'src'), allow, path.join(API, 'modules')).problems).toEqual([]);
  });

  it('nothing outside cli/ imports cli/ (core-no-cli)', () => {
    const src = tree({
      'cli/main.ts': "import { s } from './session.js';\nimport { a } from '../ssh-access/authorize.js';\n",
      'cli/session.ts': 'export const s = 1;\n',
      'ssh-access/authorize.ts': 'export const a = 1;\n',
      'device-invite/router.ts': "import { s } from '../cli/session.js';\nimport type { T } from '../cli/session.js';\n",
      'module-host/types.ts': 'export type ModuleHost = object;\n',
      'extensions/colors/index.ts': "const lazy = () => import('../../cli/session.js');\n",
    });
    expect(checkExtensionBoundaries(src).problems.sort()).toEqual([
      'core-no-cli device-invite/router.ts → cli/session',
      'core-no-cli extensions/colors/index.ts → cli/session',
    ]);
  });

  it('an add-on module (api/modules/<id>/) is held to the ports too; its tests are not', () => {
    const root = tree({
      'src/module-host/types.ts': 'export type ModuleHost = object;\n',
      'src/registry.ts': 'export const r = 1;\n',
      'src/cli/session.ts': 'export const s = 1;\n',
      'src/extensions/colors/index.ts': 'export const c = 1;\n',
      'modules/tasks/index.ts': [
        "import type { ModuleHost } from '../../src/module-host/types.js';",
        "import type { X } from '../../src/contract/processor.js';",
        "import { own } from './core/index.js';",
        "import { r } from '../../src/registry.js';",
        "import { s } from '../../src/cli/session.js';",
        "import { c } from '../../src/extensions/colors/index.js';",
        "import { o } from '../board/index.js';",
        '',
      ].join('\n'),
      'modules/tasks/core/index.ts': "import { t } from '../i18n/index.js';\nexport const own = 1;\n",
      'modules/tasks/test/a.test.ts': "import { r } from '../../../src/registry.js';\n",
      'modules/board/index.ts': 'export const o = 1;\n',
    });
    expect(checkExtensionBoundaries(path.join(root, 'src'), undefined, path.join(root, 'modules')).problems.sort()).toEqual([
      'core-no-cli modules/tasks/index.ts → cli/session',
      'extensions-isolated modules/tasks/index.ts → extensions/colors/index',
      'extensions-isolated modules/tasks/index.ts → modules/board/index',
      'ports-only modules/tasks/index.ts → registry',
    ]);
  });

  it('names each rule a change breaks', () => {
    const src = tree({
      'main.ts': "import { x } from './extensions/janus/index.js'; // extension:janus\n",
      'core.ts': "import { x } from './extensions/janus/source.js';\nexport const id = 'janus';\n",
      'extensions/janus/index.ts': "export const x = 'janus';\n",
      'extensions/other/index.ts': "import type { y } from '../janus/source.js';\n",
      'i18n/locales/en-US/a.json': '{ "a": "Janus" }\n',
    });
    expect(checkExtensionBoundaries(src).problems.sort()).toEqual([
      'core-no-extensions core.ts → extensions/janus/source',
      'extension-name core.ts (janus)',
      'extension-name extensions/other/index.ts (janus)',
      'extension-name i18n/locales/en-US/a.json (janus)',
      'extensions-isolated extensions/other/index.ts → extensions/janus/source',
    ]);
  });

  it('a built-in module reaches the core only through the ports: the host types, the contract and its text (ports-only)', () => {
    const src = tree({
      'registry.ts': 'export const r = 1;\n',
      'module-host/types.ts': 'export type ModuleHost = object;\n',
      'module-host/ports.ts': 'export const p = 1;\n',
      'extensions/colors/index.ts': [
        "import type { ModuleHost } from '../../module-host/types.js';",
        "import { COLORS } from '../../contract/sessionColors.js';",
        "import { t } from '../../i18n/index.js';",
        "import { own } from './store.js';",
        "import { getSession } from '../../registry.js';",
        "import type { X } from '../../registry.js';",
        "export { p } from '../../module-host/ports.js';",
        "const lazy = () => import('../../tmux.js');",
        '',
      ].join('\n'),
      'extensions/colors/store.ts': 'export const own = 1;\n',
      // The core itself may import the core.
      'routes/x.ts': "import { r } from '../registry.js';\n",
    });
    expect(checkExtensionBoundaries(src).problems.sort()).toEqual([
      'ports-only extensions/colors/index.ts → module-host/ports',
      'ports-only extensions/colors/index.ts → registry',
      'ports-only extensions/colors/index.ts → tmux',
    ]);
  });

  it('lets an allowed exception through and reports one that no longer matches', () => {
    const src = tree({ 'core.ts': "// janus\n" });
    const allow = { text: [{ file: 'core.ts', rule: 'extension-name', name: 'janus' }, { file: 'gone.ts', rule: 'extension-name', name: 'janus' }] };
    expect(checkExtensionBoundaries(src, allow).problems).toEqual(['stale allow entry (remove it): extension-name gone.ts (janus)']);
  });

  it("an entry about an extension that isn't there (taken out) isn't stale; one about a file still there is", () => {
    const src = tree({ 'core.ts': 'export const c = 1;\n', 'extensions/present/index.ts': 'export const p = 1;\n' });
    const allow = { text: [
      { file: 'extensions/gone/service.ts', rule: 'extension-name', name: 'janus' },
      { file: 'extensions/present/index.ts', rule: 'extension-name', name: 'janus' },
    ] };
    expect(checkExtensionBoundaries(src, allow).problems).toEqual(['stale allow entry (remove it): extension-name extensions/present/index.ts (janus)']);
  });

  it("doesn't count a word that only starts with the name", () => {
    expect(checkExtensionBoundaries(tree({ 'core.ts': 'const janusAvailable = HESTIA_JANUS_BIN;\n' })).problems).toEqual([]);
  });
});
