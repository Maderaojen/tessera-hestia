import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agyRuntime } from '../src/runtimes/agy.js';
import { claudeCodeRuntime } from '../src/runtimes/claude-code.js';
import { codexCliRuntime, codexUpdatePrompt, readCodexCommandCenter, readCodexInputReady, readCodexUpdated } from '../src/runtimes/codex-cli.js';
import {
  answerLaunchScreen, isShownScreen, LAUNCH_SCREEN_KINDS, paneTail, readLaunchScreen, readScreenSpec, screenChoices, type LaunchScreen,
} from '../src/runtimes/launch-screen.js';
import { answerMenu, readMenu } from '../src/runtimes/startup-prompt-menu.js';
import type { RuntimeDriver } from '../src/runtimes/types.js';

// Every driver's launch-screen catalog against the captures (ADR 0046):
// test/fixtures/launch-screens/<runtime>/<expected>.<label>.txt, and the
// captures other readers keep, with what each is at launch.

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const RUNTIMES: Record<string, RuntimeDriver> = { claude: claudeCodeRuntime, codex: codexCliRuntime, agy: agyRuntime };

const own = Object.keys(RUNTIMES).flatMap((runtime) => readdirSync(path.join(FIXTURES, 'launch-screens', runtime))
  .filter((name) => name.endsWith('.txt'))
  .map((name) => ({ file: path.join('launch-screens', runtime, name), runtime, expected: name.split('.')[0]! })));
const shared = [
  { file: 'interaction-prompts/codex.idle-after.0.161.0.txt', runtime: 'codex', expected: 'input_ready' },
  { file: 'interaction-prompts/codex.perm-exec.0.161.0.txt', runtime: 'codex', expected: 'unknown' },
  { file: 'interaction-prompts/claude.idle-after.2.1.284.txt', runtime: 'claude', expected: 'input_ready' },
  { file: 'interaction-prompts/claude.perm-bash.2.1.284.txt', runtime: 'claude', expected: 'unknown' },
  { file: 'interaction-prompts/claude.q-single.2.1.284.txt', runtime: 'claude', expected: 'unknown' },
  { file: 'model-switch/agy.answers.1.2.12.txt', runtime: 'agy', expected: 'input_ready' },
];
const captures = [...own, ...shared].map((capture) => ({ ...capture, pane: readFileSync(path.join(FIXTURES, capture.file), 'utf8') }));

function expectedOf(screen: LaunchScreen): string {
  if (!isShownScreen(screen)) return screen.kind;
  return screen.options.length ? `${screen.kind}+${screen.selected ?? 'none'}` : screen.kind;
}

describe('launch-screen catalogs', () => {
  it('give every screen a <runtime>.<kind> id, once, and either a way to tell it or the flag that keeps it away', () => {
    const ids = Object.entries(RUNTIMES).flatMap(([runtime, driver]) => (driver.launchScreens ?? []).map((spec) => {
      expect(spec.id, spec.id).toBe(`${runtime}.${spec.kind}`);
      expect(LAUNCH_SCREEN_KINDS).toContain(spec.kind);
      expect(!!(spec.menu || spec.detect || spec.avoidedBy), spec.id).toBe(true);
      expect(spec.verified, spec.id).toMatch(/\d/);
      return spec.id;
    }));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('only answer with options their menu has', () => {
    for (const driver of Object.values(RUNTIMES)) {
      for (const spec of driver.launchScreens ?? []) {
        for (const [choice, how] of Object.entries(spec.answers ?? {})) {
          if (how === 'menu' || 'menu' in how) expect(spec.menu?.options.map((option) => option.choice), `${spec.id} ${choice}`).toContain(choice);
        }
      }
    }
  });

  it('have a capture for every screen they can tell', () => {
    for (const [runtime, driver] of Object.entries(RUNTIMES)) {
      for (const spec of driver.launchScreens ?? []) {
        if (!spec.menu && !spec.detect) continue;
        expect(own.some((capture) => capture.runtime === runtime && capture.expected.split('+')[0] === spec.kind), spec.id).toBe(true);
      }
    }
  });
});

describe('launch screens (test/fixtures/launch-screens and shared captures)', () => {
  it('are named <runtime>/<expected>.<label>.txt, for every runtime', () => {
    expect(new Set(own.map((capture) => capture.runtime))).toEqual(new Set(Object.keys(RUNTIMES)));
    for (const { file, expected } of own) {
      expect([...LAUNCH_SCREEN_KINDS, 'input_ready', 'unknown'], file).toContain(expected.split('+')[0]);
    }
  });

  it.each(captures)('$file', ({ runtime, expected, pane }) => {
    expect(expectedOf(readLaunchScreen(RUNTIMES[runtime]!, pane))).toBe(expected);
    // Only its own screen reads it: no other entry of the catalog, nor any
    // other runtime's screen or input box.
    for (const [other, driver] of Object.entries(RUNTIMES)) {
      for (const spec of driver.launchScreens ?? []) {
        if (other === runtime && expected.split('+')[0] === spec.kind) continue;
        expect(readScreenSpec(spec, pane), spec.id).toBeNull();
      }
      if (other !== runtime) expect(driver.readInputReady!(pane), `${other} input box`).toBe(false);
    }
  });
});

describe('Codex 0.163.0 update screens', () => {
  const read = (name: string) => readFileSync(path.join(FIXTURES, 'launch-screens', 'codex', name), 'utf8');

  it('reads the update menu, its cursor and its options in screen order', () => {
    expect(readMenu(read('update_prompt+update.0.163.0.txt'), codexUpdatePrompt)).toEqual({ selected: 'update', options: ['update', 'skip', 'skip_version'] });
    expect(readMenu(read('update_prompt+skip.0.163.0.txt'), codexUpdatePrompt)?.selected).toBe('skip');
    expect(readMenu(read('input_ready.0.163.0-update-notice.txt'), codexUpdatePrompt)).toBeNull();
  });

  it('the screen it leaves after updating itself, and not an input box', () => {
    const pane = read('cli_updated.0.163.0-cube-handoff.txt');
    expect(readCodexUpdated(pane)).toBe(true);
    expect(readCodexInputReady(pane)).toBe(false);
    expect(readCodexUpdated(read('input_ready.0.163.0-update-notice.txt'))).toBe(false);
  });

  it('is skipped with the menu\'s own Esc, never by moving through Update now', async () => {
    const keys: string[] = [];
    const answer = await answerLaunchScreen({
      capture: async () => read('update_prompt+update.0.163.0.txt'),
      sendKey: async (key) => { keys.push(key); },
    }, codexCliRuntime, 'update_prompt', 'skip');
    expect(answer).toBe('answered');
    expect(keys).toEqual(['Escape']);
  });

  it('offers only Skip, and nothing when the menu is gone', async () => {
    expect(screenChoices(codexCliRuntime, { id: 'codex.update_prompt', options: ['update', 'skip', 'skip_version'] })).toEqual(['skip']);
    const keys: string[] = [];
    const terminal = { capture: async () => read('input_ready.0.163.0-update-notice.txt'), sendKey: async (key: string) => { keys.push(key); } };
    expect(await answerLaunchScreen(terminal, codexCliRuntime, 'update_prompt', 'skip')).toBe('not_shown');
    expect(await answerLaunchScreen(terminal, codexCliRuntime, 'update_prompt', 'update')).toBe('unsure');
    expect(keys).toEqual([]);
  });

  it('a menu option is chosen only once the cursor is positively on it (one Down from Update now)', async () => {
    const screens = [read('update_prompt+update.0.163.0.txt'), read('update_prompt+skip.0.163.0.txt'), read('input_ready.0.163.0-update-check-off.txt')];
    const keys: string[] = [];
    let at = 0;
    const answer = await answerMenu({
      capture: async () => screens[at]!,
      sendKey: async (key) => { keys.push(key); at += 1; },
      sleep: async () => undefined,
    }, (pane) => readMenu(pane, codexUpdatePrompt), 'skip');
    expect(answer).toBe('answered');
    expect(keys).toEqual(['Down', 'Enter']);
  });
});

describe('Codex folder trust (0.157.1 and 0.169.0)', () => {
  const read = (name: string) => readFileSync(path.join(FIXTURES, 'launch-screens', 'codex', name), 'utf8');
  // A pane that shows each screen in turn, one per key pressed.
  function panes(...names: (string | null)[]) {
    const keys: string[] = [];
    let at = 0;
    const terminal = {
      capture: async () => {
        const name = names[Math.min(at, names.length - 1)];
        if (name === null) throw new Error('no pane');
        return name.includes('\n') ? name : read(name!);
      },
      sendKey: async (key: string) => { keys.push(key); at += 1; },
      sleep: async () => undefined,
    };
    return { terminal, keys };
  }

  it('offers trust and decline on both menus', () => {
    for (const name of ['workspace_trust+trust.0.157.1.txt', 'workspace_trust+trust.0.169.0.txt', 'workspace_trust+decline.0.169.0.txt']) {
      const screen = readLaunchScreen(codexCliRuntime, read(name));
      expect(isShownScreen(screen) && screenChoices(codexCliRuntime, screen), name).toEqual(['trust', 'decline']);
    }
  });

  it('trusts with Enter, the cursor starting on Trust', async () => {
    const { terminal, keys } = panes('workspace_trust+trust.0.169.0.txt', 'input_ready.0.169.0-after-trust.txt');
    expect(await answerLaunchScreen(terminal, codexCliRuntime, 'workspace_trust', 'trust')).toBe('answered');
    expect(keys).toEqual(['Enter']);
  });

  it('0.169.0: declines with Down, Enter, then quits the Command Center it lands on with C-c', async () => {
    const { terminal, keys } = panes('workspace_trust+trust.0.169.0.txt', 'workspace_trust+decline.0.169.0.txt', 'unknown.0.169.0-command-center.txt', '$ ');
    expect(await answerLaunchScreen(terminal, codexCliRuntime, 'workspace_trust', 'decline')).toBe('answered');
    expect(keys).toEqual(['Down', 'Enter', 'C-c']);
  });

  it('0.157.1: Quit already exits, so nothing follows it (pane gone or a shell)', async () => {
    const quit = read('workspace_trust+trust.0.157.1.txt').replace('› 1. Trust and continue\n  2. Quit', '  1. Trust and continue\n› 2. Quit');
    for (const after of [null, '$ \n']) {
      const { terminal, keys } = panes('workspace_trust+trust.0.157.1.txt', quit, after);
      expect(await answerLaunchScreen(terminal, codexCliRuntime, 'workspace_trust', 'decline')).toBe('answered');
      expect(keys).toEqual(['Down', 'Enter']);
    }
  });

  it('tells the Command Center only by its own header and footer', () => {
    expect(readCodexCommandCenter(read('unknown.0.169.0-command-center.txt'))).toBe(true);
    expect(readCodexCommandCenter(read('workspace_trust+decline.0.169.0.txt'))).toBe(false);
    expect(readCodexCommandCenter(read('input_ready.0.169.0-after-trust.txt'))).toBe(false);
  });
});

describe('Codex resume conflict', () => {
  it('ignores the sentence when it is only quoted in the conversation above', () => {
    const pane = [
      '› What does Codex say when a thread is busy?',
      '• It says "This conversation is open in another app" and offers r retry, f fork or exit.',
      '',
      '› Ask Codex to do anything',
      '  GPT-6-Luna high · /work · Workspace',
      '  ? for shortcuts',
    ].join('\n');
    expect(readLaunchScreen(codexCliRuntime, pane).kind).toBe('input_ready');
  });

  it('is left with Escape, never by typing', async () => {
    const pane = readFileSync(path.join(FIXTURES, 'launch-screens', 'codex', 'resume_conflict.0.160.0-second-pane.txt'), 'utf8');
    const keys: string[] = [];
    expect(await answerLaunchScreen({ capture: async () => pane, sendKey: async (key) => { keys.push(key); } }, codexCliRuntime, 'resume_conflict', 'leave')).toBe('answered');
    expect(keys).toEqual(['Escape']);
  });
});

describe('readLaunchScreen', () => {
  it('is unverified for a runtime with no input-box reading', () => {
    expect(readLaunchScreen({}, '> ')).toEqual({ kind: 'unverified' });
  });

  it('keeps the last few non-empty lines as the tail', () => {
    expect(paneTail('a\n\nb\nc\n  \nd\ne\n\n', 3)).toBe('c\nd\ne');
  });
});
