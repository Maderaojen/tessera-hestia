import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORKFLOW_STEPS, defaultWorkflow, parseWorkflow, resolveWorkflow, WORKFLOW_STEPS_MAX, WORKFLOW_TEXT_MAX, WORKFLOW_VERSION, workflowUrlAllowed,
} from '../../src/contract/workflow.js';

// A repo's own workflow file: read whole
// or not at all, the default when absent or unreadable, a newer version
// read for what is known.

const NONE = { landScript: false, landCommand: false };

describe('defaultWorkflow', () => {
  it('has no 上 dev, no preview and nothing on a confirm (the user, 2026-11-22: 「照建議」)', () => {
    const workflow = defaultWorkflow(NONE);
    expect(workflow.steps.map((step) => step.key)).toEqual(['checks', 'pr', 'merged', 'you']);
    expect(workflow.preview).toBeUndefined();
    expect(workflow.confirm).toBeUndefined();
    expect(workflow.land).toBeUndefined();
  });

  it('lands as the repo\'s tools say: its own land.sh first, then the shared land', () => {
    expect(defaultWorkflow({ landScript: true, landCommand: true }).land).toEqual({ run: 'scripts/land.sh', wait: 'scripts/land.sh --wait' });
    expect(defaultWorkflow({ landScript: false, landCommand: true }).land).toEqual({ run: 'land', wait: 'land --wait' });
  });

  it('hands out copies, not the shared steps', () => {
    defaultWorkflow(NONE).steps[0]!.key = 'changed';
    expect(DEFAULT_WORKFLOW_STEPS[0]!.key).toBe('checks');
  });
});

describe('parseWorkflow', () => {
  it('reads a full file', () => {
    const parsed = parseWorkflow({
      version: 1,
      preview: { kind: 'url', build: 'npm run preview', when: 'screens changed' },
      confirm: { run: 'npm run e2e -- <spec>', pick: 'only the changed screens', gate: 'preview-seen' },
      tests: { turn: 'npm test', areas: [{ paths: ['src/**'], run: 'npx vitest run <spec>' }] },
      land: { run: 'land' },
      steps: [
        { key: 'checks', from: 'turn-evidence' },
        { key: 'review', from: 'report', label: { 'zh-TW': '送審', 'en-US': 'Review' }, quietAfterMinutes: 60 },
        { key: 'dev', from: 'url', url: 'https://example.com/version.txt', skipWhenOnly: ['docs/**'] },
      ],
    });
    expect(parsed).toEqual({
      ok: true,
      newer: false,
      workflow: {
        version: 1,
        preview: { kind: 'url', build: 'npm run preview', when: 'screens changed' },
        confirm: { run: 'npm run e2e -- <spec>', pick: 'only the changed screens', gate: 'preview-seen' },
        tests: { turn: 'npm test', areas: [{ paths: ['src/**'], run: 'npx vitest run <spec>' }] },
        land: { run: 'land' },
        steps: [
          { key: 'checks', from: 'turn-evidence' },
          { key: 'review', from: 'report', label: { 'zh-TW': '送審', 'en-US': 'Review' } },
          { key: 'dev', from: 'url', url: 'https://example.com/version.txt', skipWhenOnly: ['docs/**'] },
        ],
      },
    });
  });

  it('takes the default steps when the file names none, and ignores fields it doesn\'t know', () => {
    const parsed = parseWorkflow({ version: 1, later: { anything: true } });
    expect(parsed.ok && parsed.workflow.steps).toEqual(DEFAULT_WORKFLOW_STEPS);
  });

  it('ignores an older file\'s quietAfterMinutes, even one out of range (no step is drawn quiet any more)', () => {
    const parsed = parseWorkflow({ version: 1, steps: [{ key: 'dev', from: 'report', quietAfterMinutes: 0.5 }] });
    expect(parsed).toEqual({ ok: true, newer: false, workflow: { version: 1, steps: [{ key: 'dev', from: 'report' }] } });
  });

  it('reads a newer version for what it knows, and says so', () => {
    const parsed = parseWorkflow({ version: WORKFLOW_VERSION + 1, land: { run: 'land' }, extra: 1 });
    expect(parsed).toMatchObject({ ok: true, newer: true, workflow: { land: { run: 'land' } } });
  });

  it.each([
    ['not an object', [], 'not a JSON object'],
    ['no version', {}, 'version'],
    ['a version 0', { version: 0 }, 'version'],
    ['an unknown preview kind', { version: 1, preview: { kind: 'tv', build: 'x' } }, 'preview.kind'],
    ['a preview without its build', { version: 1, preview: { kind: 'url' } }, 'preview.build'],
    ['a confirm with another gate', { version: 1, confirm: { run: 'x', gate: 'none' } }, 'confirm.gate'],
    ['a confirm run at another time', { version: 1, confirm: { run: 'x', order: 'whenever' } }, 'confirm.order'],
    ['a command of two lines', { version: 1, land: { run: 'land\nrm -rf /' } }, 'more than one line'],
    ['a command too long', { version: 1, land: { run: 'x'.repeat(WORKFLOW_TEXT_MAX + 1) } }, 'longer than'],
    ['an unknown source', { version: 1, steps: [{ key: 'dev', from: 'magic' }] }, 'steps[0].from'],
    ['a key of the project\'s own without its label', { version: 1, steps: [{ key: 'review', from: 'report' }] }, 'needs its label'],
    ['a bad key', { version: 1, steps: [{ key: 'Dev Step', from: 'report' }] }, 'steps[0].key'],
    ['a key twice', { version: 1, steps: [{ key: 'pr', from: 'pr-checks' }, { key: 'pr', from: 'report' }] }, 'twice'],
    ['no steps in a list', { version: 1, steps: [] }, 'steps'],
    ['too many steps', { version: 1, steps: Array.from({ length: WORKFLOW_STEPS_MAX + 1 }, (_, i) => ({ key: `s${i}`, from: 'report', label: { 'en-US': 'S' } })) }, 'more than'],
    ['a url step without https', { version: 1, steps: [{ key: 'dev', from: 'url', url: 'http://example.com/v' }] }, 'only https'],
    ['a url on another step', { version: 1, steps: [{ key: 'dev', from: 'report', url: 'https://example.com' }] }, 'only for from'],
    ['an empty label', { version: 1, steps: [{ key: 'review', from: 'report', label: {} }] }, 'no zh-TW or en-US'],
  ])('refuses %s, whole', (_, raw, problem) => {
    const parsed = parseWorkflow(raw);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.problems.join('\n')).toContain(problem);
  });
});

describe('confirm.order', () => {
  it('reads after-land (tests on main after the merge, ADR 0097); before-land is the default, so not kept', () => {
    const after = parseWorkflow({ version: 1, confirm: { run: 'x', order: 'after-land' } });
    expect(after.ok && after.workflow.confirm).toEqual({ run: 'x', order: 'after-land' });
    const before = parseWorkflow({ version: 1, confirm: { run: 'x', order: 'before-land' } });
    expect(before.ok && before.workflow.confirm).toEqual({ run: 'x' });
  });
});

describe('worktree.setup', () => {
  it('reads what to run first in a new worktree, beside afterRemove or alone', () => {
    expect(parseWorkflow({ version: 1, worktree: { setup: 'scripts/install-deps.sh' } })).toMatchObject({ ok: true, workflow: { worktree: { setup: 'scripts/install-deps.sh' } } });
    const both = parseWorkflow({ version: 1, worktree: { setup: 'make deps', afterRemove: 'make clean' } });
    expect(both.ok && both.workflow.worktree).toEqual({ setup: 'make deps', afterRemove: 'make clean' });
    expect(parseWorkflow({ version: 1, worktree: { setup: 'a\nb' } })).toEqual({ ok: false, problems: ['worktree.setup: more than one line'] });
    expect(parseWorkflow({ version: 1, worktree: {} })).toEqual({ ok: false, problems: ['worktree: neither setup nor afterRemove'] });
  });
});

describe('worktree.afterRemove', () => {
  it('reads the command run after a ticket worktree is removed (ADR 0098), and refuses one that is not one line', () => {
    expect(parseWorkflow({ version: 1, worktree: { afterRemove: 'tools/dev/clean-caches' } })).toMatchObject({ ok: true, workflow: { worktree: { afterRemove: 'tools/dev/clean-caches' } } });
    expect(parseWorkflow({ version: 1, worktree: { afterRemove: 'a\nb' } })).toEqual({ ok: false, problems: ['worktree.afterRemove: more than one line'] });
    expect(parseWorkflow({ version: 1, worktree: 'clean' })).toEqual({ ok: false, problems: ['worktree: not an object'] });
  });
});

describe('workflowUrlAllowed', () => {
  it('takes https anywhere and http only on this machine or the tailnet', () => {
    expect(workflowUrlAllowed('https://example.com/v')).toBe(true);
    expect(workflowUrlAllowed('http://localhost:4792/v')).toBe(true);
    expect(workflowUrlAllowed('http://127.0.0.1/v')).toBe(true);
    expect(workflowUrlAllowed('http://host.tail1.ts.net/v')).toBe(true);
    expect(workflowUrlAllowed('http://100.100.1.2/v')).toBe(true);
    expect(workflowUrlAllowed('http://100.128.1.2/v')).toBe(false);
    expect(workflowUrlAllowed('http://192.168.1.2/v')).toBe(false);
    expect(workflowUrlAllowed('file:///etc/passwd')).toBe(false);
    expect(workflowUrlAllowed('https://user:pw@example.com/')).toBe(false);
    expect(workflowUrlAllowed('not a url')).toBe(false);
  });
});

describe('resolveWorkflow', () => {
  const tools = { landScript: false, landCommand: true };

  it('is the default with no file, and the default with why for one it can\'t use', () => {
    expect(resolveWorkflow(null, tools)).toEqual({ source: 'default', workflow: defaultWorkflow(tools), problems: [], newer: false });
    expect(resolveWorkflow({ unreadable: 'not JSON' }, tools)).toMatchObject({ source: 'default', problems: ['not JSON'] });
    expect(resolveWorkflow({ json: { version: 1, steps: [] } }, tools)).toMatchObject({ source: 'default', problems: ['steps: not a list of steps'] });
  });

  it('takes the file, landing as the tools say when it doesn\'t name a way', () => {
    const resolved = resolveWorkflow({ json: { version: 1 } }, tools);
    expect(resolved).toMatchObject({ source: 'file', problems: [], workflow: { land: { run: 'land', wait: 'land --wait' } } });
    expect(resolveWorkflow({ json: { version: 1, land: { run: 'make ship' } } }, tools).workflow.land).toEqual({ run: 'make ship' });
  });
});
