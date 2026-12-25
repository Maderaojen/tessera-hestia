import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agyRuntime } from '../src/runtimes/agy.js';
import { claudeCodeRuntime } from '../src/runtimes/claude-code.js';
import { codexCliRuntime } from '../src/runtimes/codex-cli.js';
import { answerLaunchScreen, readLaunchScreen, recordedScreenChoices, screenChoices, UNLISTED_MENU_ID } from '../src/runtimes/launch-screen.js';
import type { RuntimeDriver } from '../src/runtimes/types.js';
import { readUnlistedMenu } from '../src/runtimes/unlisted-menu.js';

// A launch menu no catalog lists, read by its shape (ADR 0046 決策 8).
// Claude Code 2.1.314's external-imports question stands for "a screen a
// new version brings": it was one, until it went into the catalog.

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const read = (file: string) => readFileSync(path.join(FIXTURES, file), 'utf8');
const IMPORTS = 'launch-screens/claude/external_imports+disallow.2.1.314.txt';
const RUNTIMES: Record<string, RuntimeDriver> = { claude: claudeCodeRuntime, codex: codexCliRuntime, agy: agyRuntime };
// The same driver without the screen in its catalog.
const withoutImports: RuntimeDriver = { ...claudeCodeRuntime, launchScreens: claudeCodeRuntime.launchScreens?.filter((spec) => spec.kind !== 'external_imports') };

describe('readUnlistedMenu', () => {
  it('reads a menu by its shape: its question, its options as labelled and the one under the cursor', () => {
    const menu = readUnlistedMenu(read(IMPORTS));
    expect(menu?.options).toEqual(['No, disable external imports', 'Yes, allow external imports']);
    expect(menu?.selected).toBe('No, disable external imports');
    expect(menu?.question).toMatch(/^Allow external CLAUDE\.md file imports\?/);
    expect(menu?.question).toContain('/Users/me/work/shared/scripts/common/claude/CLAUDE.md');
  });

  it('reads the catalog\'s menus too, so their shape is the one every CLI draws', () => {
    expect(readUnlistedMenu(read('launch-screens/codex/update_prompt+skip.0.163.0.txt'))?.selected).toMatch(/^Skip\b/);
    expect(readUnlistedMenu(read('launch-screens/claude/workspace_trust+decline.2.1.312.txt'))?.selected).toBe('No, exit');
  });

  it('reads numbered options that stand apart, each with its own line below, and picks out only the options', () => {
    for (const file of ['launch-screens/codex/sign_in.0.163.0.txt', 'launch-screens/codex/sign_in.0.180.0.txt']) {
      const menu = readUnlistedMenu(read(file));
      expect(menu?.options.slice(0, 2), file).toEqual(['Sign in with ChatGPT', 'Sign in with Device Code']);
      expect(menu?.options, file).toHaveLength(3);
      expect(menu?.selected, file).toBe('Sign in with ChatGPT');
    }
    expect(readUnlistedMenu(read('launch-screens/codex/sign_in.0.180.0.txt'))?.question).toMatch(/Choose how you want to use Codex\.$/);
  });

  it('a list in the text above isn\'t its options: they count down to 1, with nothing out from their labels between', () => {
    expect(readUnlistedMenu('Do this:\n1. Read it\nthen\n\n> 2. Go on\n\nEnter to confirm')).toBeNull();
    expect(readUnlistedMenu('> 2. Go on\n     more\n\n  4. Stop\n     now\n\nEnter to confirm')).toBeNull();
  });

  it('is not an input box, a busy or idle CLI, or a screen that ended in something else', () => {
    const notMenus = Object.keys(RUNTIMES).flatMap((runtime) => readdirSync(path.join(FIXTURES, 'launch-screens', runtime))
      .filter((name) => /^(?:input_ready|unknown|cli_updated)\./.test(name)).map((name) => `launch-screens/${runtime}/${name}`));
    const idle = readdirSync(path.join(FIXTURES, 'interaction-prompts')).filter((name) => /\.(?:idle|busy)-/.test(name)).map((name) => `interaction-prompts/${name}`);
    for (const file of [...notMenus, ...idle]) expect(readUnlistedMenu(read(file)), file).toBeNull();
  });
});

describe('readLaunchScreen with unlisted menus', () => {
  it('reads one only when asked, and only when the catalog has nothing for it', () => {
    expect(readLaunchScreen(withoutImports, read(IMPORTS)).kind).toBe('unknown');
    const shown = readLaunchScreen(withoutImports, read(IMPORTS), { unlisted: true });
    expect(shown).toMatchObject({ kind: 'unlisted_menu', id: UNLISTED_MENU_ID, selected: 'No, disable external imports' });
    expect(readLaunchScreen(claudeCodeRuntime, read(IMPORTS), { unlisted: true })).toMatchObject({ kind: 'external_imports', selected: 'disallow' });
  });

  it('leaves a prompt the CLI asks during its work to the interaction reading', () => {
    const prompts = readdirSync(path.join(FIXTURES, 'interaction-prompts')).filter((name) => /\.(?:perm|q|plan)-/.test(name));
    for (const name of prompts) {
      const runtime = RUNTIMES[name.split('.')[0]!]!;
      expect(readLaunchScreen(runtime, read(`interaction-prompts/${name}`), { unlisted: true }).kind, name).not.toBe('unlisted_menu');
    }
  });

  it('offers the menu\'s own labels, and answers one only once it is under the cursor', async () => {
    const options = ['No, disable external imports', 'Yes, allow external imports'];
    expect(screenChoices(withoutImports, { id: UNLISTED_MENU_ID, options })).toEqual(options);
    expect(recordedScreenChoices(withoutImports, { kind: 'unlisted_menu', screenId: UNLISTED_MENU_ID, options })).toEqual(options);
    const screens = [read(IMPORTS), read('launch-screens/claude/external_imports+allow.2.1.314-cursor-moved.txt')];
    const keys: string[] = [];
    const answer = await answerLaunchScreen({
      capture: async () => screens[Math.min(keys.length, 1)]!,
      sendKey: async (key) => { keys.push(key); },
      sleep: async () => {},
    }, withoutImports, 'unlisted_menu', 'Yes, allow external imports');
    expect(answer).toBe('answered');
    expect(keys).toEqual(['Down', 'Enter']);
  });

  it('answers nothing on a menu without that option', async () => {
    const keys: string[] = [];
    const answer = await answerLaunchScreen({ capture: async () => read(IMPORTS), sendKey: async (key) => { keys.push(key); } }, withoutImports, 'unlisted_menu', 'Yes, I trust this folder');
    expect(answer).toBe('not_shown');
    expect(keys).toEqual([]);
  });
});
