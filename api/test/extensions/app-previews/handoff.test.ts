import { describe, expect, it } from 'vitest';
import type { ModuleSendOutcome } from '../../../src/module-host/types.js';
import { readHestiaNotice } from '../../../src/contract/hestiaNotice.js';
import { defaultWorkflow, resolveWorkflow } from '../../../src/contract/workflow.js';
import { seenMessage, tellSeen } from '../../../src/extensions/app-previews/handoff.js';
import { hasHestiaWorkflow, hestiaWorkflow } from '../../support/workflows.js';

// 沒問題，開始測試 told to the ticket's conversation:
// sent, queued behind a reply, or — nobody to tell, no CLI running, a prompt
// pending, a failed send — left for the next turn (the gate is open all the same).
// What it is asked to run is the repo's workflow's.

const record = { ticket: 'T1', label: '卡片不被裁切', branch: 'ticket/t1', builtAt: '2026-11-22T10:00:00.000Z', worktree: '/w/t1' };
const workflow = async () => hestiaWorkflow();
const sendAs = (outcome: ModuleSendOutcome) => async () => outcome;

describe.skipIf(!hasHestiaWorkflow)('tellSeen', () => {
  it('sends to the ticket\'s conversation: sent or queued', async () => {
    expect(await tellSeen(record, { workflow, session: async () => 's-1', send: sendAs({ status: 'sent', queued: false }) })).toBe('sent');
    expect(await tellSeen(record, { workflow, session: async () => 's-1', send: sendAs({ status: 'sent', queued: true }) })).toBe('queued');
  });

  it('falls back to the next turn when the conversation can\'t take it, and tells nobody without a ticket or a conversation', async () => {
    expect(await tellSeen(record, { workflow, session: async () => 's-1', send: sendAs({ status: 'not_running' }) })).toBe('later');
    expect(await tellSeen(record, { workflow, session: async () => 's-1', send: sendAs({ status: 'held', reason: 'interaction_pending' }) })).toBe('later');
    expect(await tellSeen(record, { workflow, session: async () => 's-1', send: async () => { throw new Error('down'); } })).toBe('later');
    expect(await tellSeen(record, { workflow, session: async () => null, send: sendAs({ status: 'sent', queued: false }) })).toBe('none');
    expect(await tellSeen({ ...record, ticket: undefined }, { workflow, session: async () => 's-1', send: sendAs({ status: 'sent', queued: false }) })).toBe('none');
    expect(await tellSeen(record, {})).toBe('none');
  });

  it('tells every ticket\'s conversation of a group, each conversation once (no primary ticket)', async () => {
    const sent: string[] = [];
    const sessions: Record<string, string> = { review: 's-review', copy: 's-copy', copy2: 's-copy' };
    const group = { ...record, ticket: 'review', tickets: ['review', 'copy', 'copy2'] };
    const told = await tellSeen(group, { workflow, session: async (id) => sessions[id] ?? null, send: async (id) => { sent.push(id); return { status: 'sent', queued: false }; } });
    expect(told).toBe('sent');
    expect(sent).toEqual(['s-review', 's-copy']);
  });

  it('a group one of whose conversations isn\'t known still tells the others', async () => {
    const sent: string[] = [];
    const group = { ...record, ticket: 'review', tickets: ['review', 'copy'] };
    expect(await tellSeen(group, { workflow, session: async (id) => (id === 'copy' ? 's-copy' : null), send: async (id) => { sent.push(id); return { status: 'sent', queued: true }; } })).toBe('queued');
    expect(sent).toEqual(['s-copy']);
  });

  it('sends it as Hestia\'s notice, the instruction whole under it', async () => {
    let sent = '';
    await tellSeen(record, { workflow, session: async () => 's-1', send: async (_id, text) => { sent = text; return { status: 'sent', queued: false }; } });
    expect(sent).toBe(seenMessage(record, hestiaWorkflow().workflow));
    const notice = readHestiaNotice(sent);
    expect(notice?.kind).toBe('preview.confirmed');
    expect(notice?.params).toEqual({});
    expect(notice?.body).toContain('卡片不被裁切');
    expect(notice?.body).toContain('ticket/t1');
  });

  it('tells nobody when the repo\'s workflow asks for nothing on a look', async () => {
    let sent = 0;
    const send = async () => { sent += 1; return { status: 'sent', queued: false } as const; };
    expect(await tellSeen(record, { workflow: async () => resolveWorkflow(null, { landScript: false, landCommand: true }), session: async () => 's-1', send })).toBe('none');
    expect(await tellSeen(record, { session: async () => 's-1', send })).toBe('none');
    expect(sent).toBe(0);
  });
});

describe.skipIf(!hasHestiaWorkflow)('seenMessage', () => {
  // A describe's body runs even when it is skipped.
  const hestia = hasHestiaWorkflow ? hestiaWorkflow().workflow : defaultWorkflow({ landScript: true, landCommand: true });

  it('asks Hestia\'s conversation to land at once: its taps run on main after the merge (confirm.order after-land, ADR 0097)', () => {
    expect(hestia.confirm?.order).toBe('after-land');
    const body = readHestiaNotice(seenMessage(record, hestia)!)?.body ?? '';
    expect(body).toContain('請現在就在這個工作區跑 `scripts/land.sh`，不用先跑點擊測試');
    expect(body).toContain('合併、上 dev 之後，主機會在 main 上跑');
    expect(body).toContain('`scripts/fixtures/tap-targets/run.sh --only …` 那一套');
    expect(body).toContain('沒過的話這張工單會回到進行中');
    expect(body).toContain('`npm --prefix web run preview:app`');
    expect(body).not.toContain('都過了就');
  });

  it('names the ticket by its number first (ADR 0100), a group\'s numbers together', () => {
    const body = readHestiaNotice(seenMessage({ ...record, label: '卡片的版面', refs: ['Q-T128', 'Q-T131'] }, hestia)!)?.body ?? '';
    expect(body).toContain('工單「Q-T128 ＋ Q-T131 卡片的版面」');
  });

  it('a confirm run before landing (no order, the default) asks for the taps first, then land, as before', () => {
    const before = { ...hestia, confirm: { run: 'scripts/fixtures/tap-targets/run.sh --only …', pick: '只跑相關的情境' } };
    const body = readHestiaNotice(seenMessage(record, before)!)?.body ?? '';
    expect(body).toContain('`scripts/fixtures/tap-targets/run.sh --only …`，只跑相關的情境');
    expect(body).toContain('都過了就在這個工作區跑 `scripts/land.sh`');
    expect(body).not.toContain('不用先跑點擊測試');
  });

  it('runs another project\'s own commands', () => {
    const other = { ...hestia, confirm: { run: 'npm run e2e -- <spec>' }, land: { run: 'make ship' }, preview: { kind: 'app-bundle' as const, build: 'npm run preview' } };
    const body = readHestiaNotice(seenMessage(record, other)!)?.body ?? '';
    expect(body).toContain('`npm run e2e -- <spec>`，只跑相關的');
    expect(body).toContain('`make ship`');
    expect(body).toContain('`npm run preview`');
    expect(body).not.toContain('scripts/');
  });

  it('only lands without tests on a confirm (通過 sends it, ADR 0099), its README\'s way without a land; nothing without a preview', () => {
    const landOnly = { ...hestia, confirm: undefined };
    const body = readHestiaNotice(seenMessage(record, landOnly)!)?.body ?? '';
    expect(body).toContain('「通過」');
    expect(body).toContain('`scripts/land.sh`');
    expect(body).not.toContain('run.sh');
    const ownRules = readHestiaNotice(seenMessage(record, { ...hestia, land: undefined })!)?.body ?? '';
    expect(ownRules).toContain('README');
    expect(seenMessage(record, { ...hestia, preview: undefined })).toBeNull();
    expect(seenMessage(record, { ...defaultWorkflow({ landScript: false, landCommand: false }), preview: hestia.preview })).toBeNull();
  });

  // Its whole text as sent today (until 2026-12-06 a snapshot in the ledger's
  // tests, which imported this extension).
  it("sends this, word for word, for Hestia's own workflow", () => {
    expect(readHestiaNotice(seenMessage({ label: 'T', branch: 'ticket/x', builtAt: '14:00' }, hestiaWorkflow().workflow)!)?.body).toMatchInlineSnapshot(`"使用者在 Hestia 看過工單「T」的 App 預覽（分支 \`ticket/x\`，14:00 建的那一版），按了「通過」。請現在就在這個工作區跑 \`scripts/land.sh\`，不用先跑點擊測試：合併、上 dev 之後，主機會在 main 上跑這次改到的那些畫面的點擊測試（\`scripts/fixtures/tap-targets/run.sh --only …\` 那一套，只跑相關的情境），沒過的話這張工單會回到進行中，並告訴你是哪一項。送出前只跑這一輪的快檢查。畫面又改了的話，先重建預覽（\`npm --prefix web run preview:app\`）請使用者再看一次。"`);
  });
});
