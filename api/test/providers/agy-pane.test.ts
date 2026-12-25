import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agyPaneBusy, agyPaneIdle, readAgyInteraction } from '../../src/providers/agy-pane.js';
import { agyAdapter } from '../../src/providers/agy.js';
import { readLaunchScreen } from '../../src/runtimes/launch-screen.js';
import { agyRuntime } from '../../src/runtimes/agy.js';
import { answerInteraction, interactionId } from '../../src/sync/interaction.js';

// Agy 1.5.3 captured in an isolated tmux (2026-11-13), e-mail and paths
// replaced: test/fixtures/launch-screens/agy/*.1.5.3* and
// test/fixtures/interaction-prompts/agy.*.
const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures');
const screen = (file: string) => readFileSync(path.join(FIXTURES, 'launch-screens', 'agy', file), 'utf8');
const prompt = (name: string) => readFileSync(path.join(FIXTURES, 'interaction-prompts', `agy.${name}.1.5.3.txt`), 'utf8');
const launchCaptures = readdirSync(path.join(FIXTURES, 'launch-screens', 'agy')).filter((name) => name.includes('1.5.3'));

describe('Agy 1.5.3 at work, at rest, or neither', () => {
  it('reads the box with "esc to cancel" under it as busy, never idle', () => {
    for (const file of ['unknown.1.5.3-busy-start.txt', 'unknown.1.5.3-busy-streaming.txt']) {
      expect(agyPaneBusy(screen(file)), file).toBe(true);
      expect(agyPaneIdle(screen(file)), file).toBe(false);
      expect(readLaunchScreen(agyRuntime, screen(file)).kind, file).not.toBe('input_ready');
    }
    expect(agyPaneBusy(prompt('busy-after-approved'))).toBe(true);
  });

  it('reads every resting box as idle: fresh, after a reply, an interrupt, a Ctrl-C, a resume, text in it, either mode', () => {
    const idle = launchCaptures.filter((name) => name.startsWith('input_ready.'));
    expect(idle.length).toBeGreaterThanOrEqual(8);
    for (const file of idle) {
      expect(agyPaneIdle(screen(file)), file).toBe(true);
      expect(agyPaneBusy(screen(file)), file).toBe(false);
    }
    for (const name of ['idle-after-approved', 'idle-after-denied']) expect(agyPaneIdle(prompt(name)), name).toBe(true);
  });

  it('reads neither on menus, panels, the slash list, or after it exited', () => {
    for (const file of launchCaptures.filter((name) => !name.startsWith('input_ready.') && !name.includes('busy'))) {
      expect(agyPaneIdle(screen(file)), file).toBe(false);
      expect(agyPaneBusy(screen(file)), file).toBe(false);
    }
  });

  it('keeps a footer a narrow pane wrapped, but not the completion list', () => {
    const box = screen('input_ready.1.5.3.txt');
    const wrapped = box.replace(/^\? for shortcuts\s+(.+)$/m, '? for shortcuts\n$1');
    expect(agyPaneIdle(wrapped)).toBe(true);
    expect(agyPaneIdle(screen('unknown.1.5.3-slash-completion.txt'))).toBe(false);
  });

  // 1.5.20 (a live session, 2026-11-29, its own text replaced): a command
  // run in the background draws its row under the box, over a rule.
  it('reads past the background tasks panel: busy at work, idle at rest', () => {
    const busy = screen('unknown.1.5.20-busy-background-task.txt');
    expect([agyPaneBusy(busy), agyPaneIdle(busy)]).toEqual([true, false]);
    const idle = screen('input_ready.1.5.20-background-task-sample.txt');
    expect([agyPaneBusy(idle), agyPaneIdle(idle)]).toEqual([false, true]);
    // Only task rows go above that rule: anything else under the box still reads as neither.
    const other = busy.replace(/^ {2}● \[08:57:22\].*$/m, '  something else');
    expect([agyPaneBusy(other), agyPaneIdle(other)]).toEqual([false, false]);
  });

  // 1.5.20 (a live session, 2026-12-01, its own text replaced): a message
  // sent while it works waits in Agy's queue, drawn above the box, and the
  // footer says so instead of "esc to cancel" until the queue empties.
  it('reads a footer about queued messages as busy, never idle', () => {
    const queued = screen('unknown.1.5.20-busy-queued-message.txt');
    expect([agyPaneBusy(queued), agyPaneIdle(queued)]).toEqual([true, false]);
  });

  it('is what the adapter and driver use', () => {
    expect(agyAdapter.paneShowsBusy).toBe(agyPaneBusy);
    expect(agyAdapter.paneShowsIdle).toBe(agyPaneIdle);
    expect(agyAdapter.readPaneInteraction).toBe(readAgyInteraction);
    expect(agyRuntime.readInputReady).toBe(agyPaneIdle);
  });
});

describe('Agy 1.5.3 tool approvals', () => {
  it('reads a command approval: the command, the question and its four rows', () => {
    const read = readAgyInteraction(prompt('perm-command'))!;
    expect(read).toMatchObject({ toolName: 'run_command', cursor: 0 });
    expect(read.screen).toMatchObject({ kind: 'permission', title: 'Run this command?', detail: 'Requesting permission for:\ntouch made-by-agy.txt', multiSelect: false, steps: null });
    expect(read.screen.options.map((option) => [option.number, option.label])).toEqual([
      [1, 'Yes, run command'],
      [2, "Yes, and always allow in this conversation for commands that start with 'touch'"],
      [3, "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)"],
      [4, 'No, cancel'],
    ]);
    expect(agyAdapter.paneShowsPermissionPrompt!(prompt('perm-command'))).toBe(true);
    expect(agyPaneIdle(prompt('perm-command'))).toBe(false);
    expect(agyPaneBusy(prompt('perm-command'))).toBe(false);
  });

  it('reads curl, an accept-edits session and a file write the same way', () => {
    expect(readAgyInteraction(prompt('perm-curl'))!.screen.detail).toBe('Requesting permission for:\ncurl -sI https://example.com');
    expect(readAgyInteraction(prompt('perm-command-accept-edits'))).toMatchObject({ toolName: 'run_command', cursor: 0 });
    const write = readAgyInteraction(prompt('perm-file-write'))!;
    expect(write).toMatchObject({ toolName: 'write_file', cursor: 0, screen: { title: 'Allow creation of this file?' } });
    expect(write.screen.options.map((option) => option.label)).toEqual(['Yes, allow creation', 'No, deny creation']);
    expect(write.screen.detail).toContain('+  hi');
  });

  // 1.5.20 (a live session, 2026-11-29): rows of a long command wrap to the
  // pane's left edge, not indented.
  it('reads a long command whose rows wrap to the left edge', () => {
    const text = readFileSync(path.join(FIXTURES, 'interaction-prompts', 'agy.perm-curl-long.1.5.20.txt'), 'utf8');
    const read = readAgyInteraction(text)!;
    expect(read).toMatchObject({ toolName: 'run_command', cursor: 0, screen: { title: 'Run this command?' } });
    expect(read.screen.options.map((option) => option.number)).toEqual([1, 2, 3, 4]);
    expect(read.screen.options[1]!.label).toBe(`Yes, and always allow in this conversation for commands that start with 'curl -s "http://localhost:5173/api/pipeline/models?live=1&provider=claude"'`);
    expect(read.screen.options[2]!.label).toMatch(/ \(Persist to settings\.json\)$/);
    expect(read.screen.detail).toMatch(/^Requesting permission for:\ncurl -s "http:\/\/localhost:5173/);
  });

  it('finds none once answered, on the box, or on start-up menus', () => {
    for (const name of ['idle-after-approved', 'idle-after-denied', 'busy-after-approved']) expect(readAgyInteraction(prompt(name)), name).toBeNull();
    for (const file of launchCaptures) expect(readAgyInteraction(screen(file)), file).toBeNull();
  });

  it('follows the cursor and rejoins a row a narrow pane wrapped', () => {
    const moved = prompt('perm-command').replace('> 1. Yes, run command', '  1. Yes, run command').replace('  4. No, cancel', '> 4. No, cancel');
    expect(readAgyInteraction(moved)!.cursor).toBe(3);
    const narrow = prompt('perm-command').replace(
      "  2. Yes, and always allow in this conversation for commands that start with 'touch'",
      "  2. Yes, and always allow in this conversation for commands that\n     start with 'touch'",
    );
    expect(readAgyInteraction(narrow)!.screen.options[1]!.label).toBe("Yes, and always allow in this conversation for commands that start with 'touch'");
  });

  it('is answered by moving the cursor and pressing Enter, as Agy takes it', async () => {
    // A terminal where Up/Down move the "> " marker over the rows (wrapping), as Agy 1.5.3 does.
    let current = prompt('perm-command');
    const keys: string[] = [];
    const move = (step: number) => {
      const rows = current.split('\n');
      const at = rows.map((row, index) => (/^(?:>| ) {1,2}\d\. /.test(row) ? index : -1)).filter((index) => index >= 0);
      const now = at.findIndex((index) => rows[index]!.startsWith('>'));
      const next = (now + step + at.length) % at.length;
      rows[at[now]!] = rows[at[now]!]!.replace(/^> /, '  ');
      rows[at[next]!] = rows[at[next]!]!.replace(/^ {2}/, '> ');
      current = rows.join('\n');
    };
    const outcome = await answerInteraction({
      capture: async () => current,
      sendKey: async (key) => {
        keys.push(key);
        if (key === 'Down') move(1);
        if (key === 'Up') move(-1);
        if (key === 'Enter') current = prompt('idle-after-denied');
      },
      type: async () => { throw new Error('nothing is typed into an approval'); },
      sleep: async () => {},
    }, readAgyInteraction, { promptId: interactionId(readAgyInteraction(prompt('perm-command'))!.screen), option: 4 });
    expect(outcome).toBe('answered');
    expect(keys).toEqual(['Down', 'Down', 'Down', 'Enter']);
  });
});
