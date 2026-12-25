import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readClaudeInteraction } from '../../src/providers/claude-interaction.js';
import { claudeAdapter } from '../../src/providers/claude.js';
import { interactionId } from '../../src/sync/interaction.js';

const capture = (screen: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'interaction-prompts', `claude.${screen}.2.1.284.txt`), 'utf8');
const read = (screen: string) => readClaudeInteraction(capture(screen));
const labels = (screen: string) => read(screen)!.screen.options.map((option) => option.label);

describe('readClaudeInteraction (Claude Code 2.1.284 captures)', () => {
  it('finds no prompt once it was answered', () => {
    expect(read('idle-after')).toBeNull();
    expect(read('idle-after-question')).toBeNull();
  });

  it('reads a permission: its tool, what it is about, and which rows take a note', () => {
    const write = read('perm-write')!;
    expect(write).toMatchObject({ toolName: 'Write', cursor: 0 });
    expect(write.screen).toMatchObject({ kind: 'permission', title: 'Do you want to create a.txt?', detail: 'Create file\na.txt\n1 hi', steps: null });
    expect(write.screen.options.map((option) => [option.number, option.amendable])).toEqual([[1, true], [2, false], [3, true]]);

    const bash = read('perm-bash')!;
    expect(bash.toolName).toBe('Bash');
    // The tip over the prompt is left out; the command and its purpose stay.
    expect(bash.screen.detail).toBe('Bash command\ntouch /tmp/aqt/b.txt && mv /tmp/aqt/b.txt /tmp/aqt/c.txt\nCreate b.txt and rename it to c.txt');
    expect(bash.screen.options.map((option) => option.amendable)).toEqual([true, false, false, true]);
  });

  it('rejoins permission rows a narrow pane wrapped', () => {
    expect(labels('perm-bash-narrow')).toEqual(labels('perm-bash').map((label) => label.replaceAll('b.txt', 'd.txt').replaceAll('c.txt', 'e.txt')));
  });

  it('follows the cursor, and offers no note once a row is already open for one', () => {
    expect(read('perm-bash-cursor-no')!.cursor).toBe(3);
    expect(read('perm-write-tab')!.screen.options.some((option) => option.amendable)).toBe(false);
    expect(labels('perm-write-amend')[0]).toBe('Yes, 好');
    expect(labels('perm-bash-no-amend')[3]).toBe('No, 不要搬，停');
  });

  it('reads a question with its steps, descriptions and free-text row', () => {
    const q1 = read('q-multi-q1')!;
    expect(q1).toMatchObject({ toolName: 'AskUserQuestion', cursor: 0 });
    expect(q1.screen).toMatchObject({ kind: 'question', title: '你喜歡哪種水果？', multiSelect: false });
    expect(q1.screen.steps).toEqual([{ label: '水果', answered: false }, { label: '顏色', answered: false }, { label: '動物', answered: false }]);
    expect(q1.screen.options).toEqual([
      { number: 1, label: '蘋果', description: '清脆香甜', freeText: false, amendable: false, checked: null },
      { number: 2, label: '香蕉', description: '軟綿香甜', freeText: false, amendable: false, checked: null },
      { number: 3, label: '', description: null, freeText: true, amendable: false, checked: null },
    ]);
    // "Chat about this", under the options' rule, is not offered.
    expect(read('q-multi-q1-typed')!).toMatchObject({ cursor: 2 });
    expect(labels('q-multi-q1-typed')).toEqual(['蘋果', '香蕉', '芭樂']);
    expect(read('q-multi-q3')!.screen.steps!.map((step) => step.answered)).toEqual([true, true, false]);
  });

  it('reads a single question, rejoining wrapped CJK descriptions without spaces', () => {
    expect(read('q-single')!.screen).toMatchObject({ title: '你喜歡早上還是晚上？', steps: null });
    const narrow = read('q-single-narrow')!.screen;
    expect(narrow.options[0]!.description).toBe('喜歡沿著蜿蜒的步道慢慢往上爬，感受林間清涼的空氣與蟲鳴鳥叫，登頂後俯瞰層層疊疊的山巒與雲海，在寧靜之中享受遠離塵囂的平靜與成就感。');
  });

  it('reads a multi-select question: its boxes and its Next row', () => {
    const q2 = read('q-multi-q2')!.screen;
    expect(q2.multiSelect).toBe(true);
    expect(q2.options.map((option) => [option.number, option.label, option.checked])).toEqual([[1, '紅色', false], [2, '藍色', false], [3, '', false], [null, 'Next', null]]);
    expect(read('q-ms-toggled')!.screen.options[0]!.checked).toBe(true);
    expect(read('q-ms-typed')!.screen.options[2]).toMatchObject({ label: '紫', checked: true, freeText: true });
    expect(read('q-ms-next')!.cursor).toBe(3);
  });

  it('reads the review of the answers before they are submitted', () => {
    const review = read('q-review')!;
    expect(review.screen).toMatchObject({
      kind: 'review',
      title: 'Ready to submit your answers?',
      detail: '● 你喜歡哪種水果？\n→ 芭樂\n● 你喜歡哪些顏色？\n→ 紅色, 紫\n● 你喜歡哪種動物？\n→ 貓',
    });
    expect(labels('q-review')).toEqual(['Submit answers', 'Cancel']);
  });

  it('reads a question whose key hints wrap on a narrow pane', () => {
    // On the free-text row the hints grow ("ctrl+g to edit in Vim") and wrap.
    expect(read('q-narrow-wrapped-footer')).toMatchObject({ cursor: 2, screen: { kind: 'question', title: '晚餐吃什麼？' } });
    expect(labels('q-narrow-wrapped-typed')[2]).toBe('我想吃熱炒配白飯，再來一盤炒青菜跟一碗湯，for dinner.');
  });

  it('only takes the prompt the screen ends with', () => {
    // Anything under it means it was answered and the CLI moved on.
    expect(readClaudeInteraction(`${capture('perm-write')}\n● Done.\n`)).toBeNull();
    expect(readClaudeInteraction(`${capture('q-single')}\n❯ \n`)).toBeNull();
  });
});

const capture312 = (screen: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'interaction-prompts', `claude.${screen}.2.1.312.txt`), 'utf8');
const read312 = (screen: string) => readClaudeInteraction(capture312(screen));
const labels312 = (screen: string) => read312(screen)!.screen.options.map((option) => option.label);

describe('readClaudeInteraction (Claude Code 2.1.312 captures, macOS)', () => {
  it('finds no prompt at the input box or while the CLI works', () => {
    expect(read312('idle-after')).toBeNull();
    expect(read312('idle-after-question')).toBeNull();
    expect(read312('busy-running')).toBeNull();
  });

  it('reads a Bash permission: the tool, its purpose and the command in its box, without the tip', () => {
    const bash = read312('perm-bash')!;
    // The tool line above the prompt is now its purpose ("⏺ Creating b.txt…"),
    // not "Bash(…)"; the prompt's own header names it.
    expect(bash).toMatchObject({ toolName: 'Bash', cursor: 0 });
    expect(bash.screen).toMatchObject({ kind: 'permission', title: 'Do you want to proceed?' });
    expect(bash.screen.detail).toBe([
      'Bash command',
      'Create b.txt and rename it to c.txt',
      'touch /private/tmp/claude-501/hcap/b.txt && mv /private/tmp/claude-501/hcap/b.txt /private/tmp/claude-501/hcap/c.txt',
    ].join('\n'));
    expect(bash.screen.options.map((option) => [option.number, option.amendable])).toEqual([[1, true], [2, false], [3, false], [4, true]]);
  });

  it('reads a narrow Bash permission: the wrapped tip is left out, its purpose kept', () => {
    const narrow = read312('perm-bash-narrow')!;
    expect(narrow.toolName).toBe('Bash');
    expect(narrow.screen.options.map((option) => option.label)).toEqual(labels312('perm-bash'));
    expect(narrow.screen.detail).toBe([
      'Bash command',
      'Create b.txt and rename it to c.txt',
      'touch /private/tmp/claude-501/hcap/b.txt && mv',
      '/private/tmp/claude-501/hcap/b.txt',
      '/private/tmp/claude-501/hcap/c.txt',
    ].join('\n'));
  });

  it('follows the cursor and a note typed on No', () => {
    expect(read312('perm-bash-cursor-no')!.cursor).toBe(3);
    expect(labels312('perm-bash-no-amend')[3]).toBe('No, 不要搬，停');
    expect(read312('perm-bash-no-amend')!.screen.options.some((option) => option.amendable)).toBe(false);
  });

  it('reads Write, Edit and Read permissions, the tool from the ⏺ line or the box', () => {
    const write = read312('perm-write')!;
    expect(write).toMatchObject({ toolName: 'Write', cursor: 0 });
    expect(write.screen).toMatchObject({ title: 'Do you want to create a.txt?', detail: 'Create file\na.txt\n1 hi' });
    expect(write.screen.options.map((option) => [option.number, option.amendable])).toEqual([[1, true], [2, false], [3, true]]);
    expect(read312('perm-write-tab')!.screen.options.some((option) => option.amendable)).toBe(false);
    expect(labels312('perm-write-amend')[0]).toBe('Yes, 好');

    const edit = read312('perm-edit')!;
    expect(edit).toMatchObject({ toolName: 'Update', screen: { title: 'Do you want to make this edit to a.txt?' } });
    expect(edit.screen.detail).toContain('2 +hello');

    const readFile = read312('perm-read')!;
    expect(readFile).toMatchObject({ toolName: 'Read', screen: { title: 'Do you want to proceed?', detail: 'Read file\nRead(/etc/hosts)' } });
    expect(labels312('perm-read')).toEqual(['Yes', 'Yes, allow reading from /etc and /private/etc during this session', 'No']);
  });

  it('reads a fetch permission, which has no key hints under it', () => {
    const fetch = read312('perm-fetch')!;
    expect(fetch).toMatchObject({ toolName: 'Fetch', cursor: 0 });
    expect(fetch.screen).toMatchObject({
      kind: 'permission',
      title: 'Do you want to allow Claude to fetch this content?',
      detail: 'Fetch\nClaude wants to fetch content from example.com\nurl: https://example.com/\nprompt: What is the title of this page? Answer in exactly 3 words.',
    });
    // "(esc)" is the row's own key, not what it says.
    expect(fetch.screen.options.map((option) => [option.label, option.amendable])).toEqual([
      ['Yes', false], ["Yes, and don't ask again for example.com", false], ['No, and tell Claude what to do differently', false],
    ]);
    expect(read312('perm-fetch-cursor-no')!.cursor).toBe(2);
  });

  it('reads the plan approval: the plan, its options and the feedback row', () => {
    const plan = read312('plan-approve')!;
    expect(plan).toMatchObject({ toolName: 'ExitPlanMode', cursor: 0 });
    expect(plan.screen).toMatchObject({
      kind: 'permission',
      title: 'Claude has written up a plan and is ready to execute. Would you like to proceed?',
      detail: 'Create an empty file named p.txt in /private/tmp/claude-501/hcap (e.g. touch p.txt).',
      multiSelect: false,
      steps: null,
    });
    expect(plan.screen.options).toEqual([
      { number: 1, label: 'Yes, and use auto mode', description: null, freeText: false, amendable: false, checked: null },
      { number: 2, label: 'Yes, manually approve edits', description: null, freeText: false, amendable: false, checked: null },
      { number: 3, label: '', description: null, freeText: true, amendable: false, checked: null },
    ]);

    const row = read312('plan-approve-feedback-row')!;
    const typed = read312('plan-approve-feedback-typed')!;
    expect(row.cursor).toBe(2);
    expect(typed.cursor).toBe(2);
    expect(typed.screen.options[2]!.label).toBe('name it q.txt instead');
    // Typing on the row is still the same prompt.
    expect(interactionId(typed.screen)).toBe(interactionId(row.screen));
  });

  it('reads a narrow plan approval whose title and key hints wrap', () => {
    const narrow = read312('plan-approve-narrow')!;
    expect(narrow.screen.title).toBe('Claude has written up a plan and is ready to execute. Would you like to proceed?');
    expect(narrow.screen.options.map((option) => [option.label, option.freeText])).toEqual([
      ['Yes, and use auto mode', false], ['Yes, manually approve edits', false], ['', true],
    ]);
  });

  it('reads questions as 2.1.284 drew them', () => {
    const q1 = read312('q-multi-q1')!;
    expect(q1.screen).toMatchObject({ kind: 'question', title: '你喜歡哪種水果？', multiSelect: false });
    expect(q1.screen.options.map((option) => [option.label, option.description, option.freeText])).toEqual([
      ['蘋果', '清脆香甜', false], ['香蕉', '軟綿香甜', false], ['', null, true],
    ]);
    expect(labels312('q-multi-q1-typed')).toEqual(['蘋果', '香蕉', '芭樂']);
    expect(read312('q-multi-q2')!.screen.options.map((option) => [option.number, option.label, option.checked])).toEqual([[1, '紅色', false], [2, '藍色', false], [3, '', false], [null, 'Next', null]]);
    expect(read312('q-ms-toggled')!.screen.options[0]!.checked).toBe(true);
    expect(read312('q-ms-typed')!.screen.options[2]).toMatchObject({ label: '紫', checked: true, freeText: true });
    expect(read312('q-ms-next')!.cursor).toBe(3);
    expect(read312('q-multi-q3')!.screen.steps!.map((step) => step.answered)).toEqual([true, true, false]);
    expect(read312('q-review')!.screen).toMatchObject({ kind: 'review', detail: '● 你喜歡哪種水果？\n→ 芭樂\n● 你喜歡哪些顏色？\n→ 紅色, 紫\n● 你喜歡哪種動物？\n→ 貓' });
    expect(read312('q-single-narrow')!.screen.options[0]!.description).toBe('喜歡沿著蜿蜒的步道慢慢往上爬，感受林間清涼的空氣與蟲鳴鳥叫，登頂後俯瞰層層疊疊的山巒與雲海');
    expect(read312('q-narrow-wrapped-footer')!.cursor).toBe(2);
    expect(labels312('q-narrow-wrapped-typed')[2]).toBe('我想去海邊走走再找一間咖啡店坐下來看書，for the whole afternoon.');
  });

  it('answers the plan approval with feedback typed on its row', async () => {
    let screen = capture312('plan-approve');
    const keys: string[] = [];
    const rows = () => screen.split('\n');
    const terminal = {
      capture: async () => screen,
      sendKey: async (key: string) => {
        keys.push(key);
        if (key === 'Down') {
          const lines = rows();
          const at = lines.findIndex((line) => /^ {3}❯ \d\./.test(line));
          lines[at] = lines[at]!.replace('❯ ', '  ');
          lines[at + 1] = lines[at + 1]!.replace(/^ {5}/, '   ❯ ');
          screen = lines.join('\n');
        }
      },
      type: async (text: string) => { screen = screen.replace('❯ 3. Tell Claude what to change', `❯ 3. ${text}`); },
      sleep: async () => {},
    };
    const promptId = interactionId(readClaudeInteraction(screen)!.screen);
    const answer = await import('../../src/sync/interaction.js').then((module) => module.answerInteraction(terminal, readClaudeInteraction, { promptId, option: 3, text: 'name it q.txt instead' }));
    expect(answer).toBe('answered');
    expect(keys).toEqual(['Down', 'Down', 'Enter']);
  });
});

describe('Claude pane readings (2.1.312)', () => {
  it('counts the plan approval as a prompt the CLI waits on', () => {
    expect(claudeAdapter.paneShowsPermissionPrompt!(capture312('plan-approve'))).toBe(true);
    expect(claudeAdapter.paneShowsPermissionPrompt!(capture312('perm-fetch'))).toBe(true);
    expect(claudeAdapter.paneShowsPermissionPrompt!(capture312('idle-after'))).toBe(false);
  });

  it('tells a menu it cannot read apart from the input box, work, and prompts it reads', () => {
    const unrecognized = (text: string) => claudeAdapter.paneShowsUnrecognizedPrompt!(text);
    // A menu waiting on a choice that no reading knows (here: the folder trust
    // screen, standing in for whatever a new version adds).
    const trust = readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'launch-screens', 'claude', 'workspace_trust+decline.2.1.312.txt'), 'utf8');
    expect(unrecognized(trust)).toBe(true);
    // A numbered menu whose title isn't one we know.
    const renamed = capture312('perm-bash').replace('Do you want to proceed?', 'Shall Claude go ahead?').replace('Esc to cancel · Tab to amend', '');
    expect(readClaudeInteraction(renamed)).toBeNull();
    expect(unrecognized(renamed)).toBe(true);
    for (const screen of ['idle-after', 'idle-after-question', 'busy-running', 'perm-bash', 'plan-approve', 'q-multi-q1']) {
      expect(unrecognized(capture312(screen)), screen).toBe(false);
    }
  });
});
