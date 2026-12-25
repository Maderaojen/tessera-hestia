import { answerMenu, readMenu, type MenuSpec, type MenuTerminal, type StartupAnswer } from './startup-prompt-menu.js';
import type { LaunchScreenKind } from '../contract/launch-screens.js';
import type { RuntimeDriver } from './types.js';
import { readUnlistedMenu } from './unlisted-menu.js';

/**
 * The screens a CLI may show between its launch and its input box (ADR
 * 0046): one ordered catalog per driver (RuntimeDriver.launchScreens), read
 * by readLaunchScreen and answered by answerLaunchScreen, whoever asks.
 * What each flow does about a screen is runtimes/launch-screen-policy.ts's.
 */
export { LAUNCH_SCREEN_KINDS, type LaunchScreenKind } from '../contract/launch-screens.js';

/**
 * How the app gives one answer: moved to and confirmed with Enter
 * (answerMenu), or the screen's own key. `then`: a screen the CLI may land
 * on after the menu answer instead of doing what the answer promises,
 * left with its own key once it is up (Codex 0.169.0's trust menu goes
 * back to its Agent Command Center instead of quitting). When it doesn't
 * show within `withinMs` (older versions quit straight away), nothing more
 * is sent.
 */
export type ScreenAnswer = 'menu' | { key: 'Escape' } | { menu: true; then: ScreenFollowUp };
export type ScreenFollowUp = { detect(paneText: string): boolean; key: 'C-c'; withinMs: number };

export type LaunchScreenSpec = {
  // `<runtime>.<kind>`: the same id in captures, events and docs.
  id: string;
  kind: LaunchScreenKind;
  // How it is told on screen, only ever as what the screen ends with: a
  // menu, or a test of the screen's last lines. Neither: kept away by
  // `avoidedBy` alone, with no capture to tell it by.
  menu?: MenuSpec<string>;
  detect?(paneText: string): boolean;
  // The answers the app may give, and how each is given.
  answers?: Readonly<Record<string, ScreenAnswer>>;
  // CLI versions it was verified on (docs/reference/cli-version-alignment.md).
  verified: string;
  // The launch flag or setting that keeps it from showing, if any.
  avoidedBy?: string;
};

/**
 * A catalog screen on the pane: the option under the cursor (null when it
 * can't be placed, or it has none) and its options in screen order. An
 * unlisted menu (unlisted-menu.ts) also has its question, and its options
 * are the CLI's own labels.
 */
export type ShownScreen = { kind: LaunchScreenKind; id: string; selected: string | null; options: string[]; question?: string };

export const UNLISTED_MENU_ID = 'unlisted_menu';

/**
 * One pane capture, read against the runtime's catalog: a screen in it,
 * the CLI's own input box, or anything else (`unknown`: nothing may be
 * typed into it). `unverified`: no screen of the catalog, and the runtime
 * has no input-box reading, so the screen can't be told either way.
 */
export type LaunchScreen = ShownScreen | { kind: 'input_ready' } | { kind: 'unknown' } | { kind: 'unverified' };

export function isShownScreen(screen: LaunchScreen | null | undefined): screen is ShownScreen {
  return !!screen && screen.kind !== 'input_ready' && screen.kind !== 'unknown' && screen.kind !== 'unverified';
}

/** The spec's screen, when the pane currently ends with it. */
export function readScreenSpec(spec: LaunchScreenSpec, paneText: string): ShownScreen | null {
  if (spec.menu) {
    const reading = readMenu(paneText, spec.menu);
    return reading ? { kind: spec.kind, id: spec.id, selected: reading.selected, options: reading.options } : null;
  }
  if (spec.detect?.(paneText)) return { kind: spec.kind, id: spec.id, selected: null, options: [] };
  return null;
}

/**
 * `unlisted`: a menu no catalog entry knows is read by its shape
 * (`unlisted_menu`, unlisted-menu.ts) rather than as `unknown`. Only for
 * the flows that show it to the user, and never while the pane shows a
 * prompt the CLI asks during its work (readPaneInteraction).
 */
export function readLaunchScreen(
  runtime: Pick<RuntimeDriver, 'launchScreens' | 'readInputReady' | 'readPaneInteraction'>,
  paneText: string,
  options: { unlisted?: boolean } = {},
): LaunchScreen {
  for (const spec of runtime.launchScreens ?? []) {
    const shown = readScreenSpec(spec, paneText);
    if (shown) return shown;
  }
  if (!runtime.readInputReady) return { kind: 'unverified' };
  if (runtime.readInputReady(paneText)) return { kind: 'input_ready' };
  const unlisted = options.unlisted && !runtime.readPaneInteraction?.(paneText) ? readUnlistedMenu(paneText) : null;
  return unlisted ? { kind: 'unlisted_menu', id: UNLISTED_MENU_ID, ...unlisted } : { kind: 'unknown' };
}

/** The runtime's catalog entry of this kind that can be told on screen. */
export function launchScreenSpec(runtime: Pick<RuntimeDriver, 'launchScreens'> | undefined, kind: LaunchScreenKind): LaunchScreenSpec | undefined {
  return runtime?.launchScreens?.find((spec) => spec.kind === kind && (spec.menu || spec.detect));
}

/** The screen of this kind, when the pane currently ends with it. */
export function findLaunchScreen(runtime: Pick<RuntimeDriver, 'launchScreens'> | undefined, paneText: string, kind: LaunchScreenKind): ShownScreen | null {
  const spec = launchScreenSpec(runtime, kind);
  return spec ? readScreenSpec(spec, paneText) : null;
}

/** The answers the app may give a screen, in the order shown. */
export function screenChoices(runtime: Pick<RuntimeDriver, 'launchScreens'> | undefined, screen: Pick<ShownScreen, 'id' | 'options'>): string[] {
  // An unlisted menu's are its own options, as labelled on screen.
  if (screen.id === UNLISTED_MENU_ID) return screen.options;
  const answers = runtime?.launchScreens?.find((spec) => spec.id === screen.id)?.answers ?? {};
  const shown = screen.options.filter((option) => option in answers);
  return [...shown, ...Object.keys(answers).filter((choice) => !shown.includes(choice))];
}

/**
 * The answers the app can give a screen recorded on a session (kind, and
 * its catalog id when recorded since ADR 0046), in the catalog's order.
 * None: it is the user's to answer in the terminal.
 */
export function recordedScreenChoices(
  runtime: Pick<RuntimeDriver, 'launchScreens'> | undefined,
  recorded: { kind: LaunchScreenKind; screenId?: string; options?: string[] },
): string[] {
  if (recorded.kind === 'unlisted_menu') return recorded.options ?? [];
  const id = recorded.screenId ?? launchScreenSpec(runtime, recorded.kind)?.id;
  return id ? screenChoices(runtime, { id, options: [] }) : [];
}

export type ScreenTerminal = Omit<MenuTerminal, 'sendKey'> & { sendKey(key: 'Up' | 'Down' | 'Enter' | 'Escape' | 'C-c'): Promise<void> };

// How often a follow-up screen is looked for after a menu answer.
const FOLLOW_UP_POLL_MS = 150;

/**
 * Gives `choice` to the runtime's screen of this kind, the way its spec
 * says: a menu option only once it is positively under the cursor
 * (answerMenu), a key only while the screen is up. 'not_shown': it isn't
 * on screen; 'unsure': nothing was confirmed (or the choice isn't one the
 * app may give).
 */
export async function answerLaunchScreen(
  terminal: ScreenTerminal,
  runtime: Pick<RuntimeDriver, 'launchScreens'> | undefined,
  kind: LaunchScreenKind,
  choice: string,
): Promise<StartupAnswer> {
  // An unlisted menu: its option, by its label, the same way as a catalog
  // menu's; a menu on screen without that option is not the one answered.
  if (kind === 'unlisted_menu') {
    return answerMenu(terminal, (pane) => {
      const menu = readUnlistedMenu(pane);
      return menu?.options.includes(choice) ? menu : null;
    }, choice);
  }
  const spec = launchScreenSpec(runtime, kind);
  const how = spec?.answers?.[choice];
  if (!spec || !how) return 'unsure';
  const read = (pane: string) => readScreenSpec(spec, pane);
  if (how === 'menu') return answerMenu(terminal, read, choice);
  if ('menu' in how) {
    const answer = await answerMenu(terminal, read, choice);
    if (answer === 'answered') await leaveFollowUp(terminal, how.then);
    return answer;
  }
  if (!read(await terminal.capture())) return 'not_shown';
  await terminal.sendKey(how.key);
  return 'answered';
}

async function leaveFollowUp(terminal: ScreenTerminal, then: ScreenFollowUp): Promise<void> {
  const sleep = terminal.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let waited = 0; waited <= then.withinMs; waited += FOLLOW_UP_POLL_MS) {
    // A pane that is gone (the CLI quit) has nothing more to answer.
    const pane = await terminal.capture().catch(() => null);
    if (pane === null) return;
    if (then.detect(pane)) {
      await terminal.sendKey(then.key);
      return;
    }
    await sleep(FOLLOW_UP_POLL_MS);
  }
}

/**
 * The screen's last `lines` non-empty lines, trimmed, leaving out a
 * right-aligned status bar (Agy draws one under its menus): what a
 * `detect` looks at, so a screen only counts while the pane ends with it.
 */
export function screenEnd(paneText: string, lines: number): string[] {
  return paneText.split('\n').filter((line) => line.trim() !== '' && !/^ {10,}\S/.test(line)).slice(-lines).map((line) => line.trim());
}

/** The pane's last `lines` non-empty lines, right-trimmed: what the user is shown of a screen. */
export function paneTail(paneText: string, lines = 8): string {
  return paneText.split('\n').map((line) => line.replace(/\s+$/, '')).filter((line) => line.length > 0).slice(-lines).join('\n');
}
