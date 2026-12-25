import { describe, expect, it } from 'vitest';
import { activityOf, finishedPlacesOf, finishedTurnsOf, identityOf, moduleSendOutcomeOf, moduleTurnOf, openingsOf, sessionFilesOf, transcriptCliVersion, turnEndOf, hookEndOf } from '../../src/module-host/sessions.js';
import path from 'node:path';
import { UPLOADS_DIR } from '../../src/config.js';
import { emptyCounts, type ProcessTurn } from '../../src/process/types.js';
import type { ManagedSession } from '../../src/records/types.js';

const turn = (index: number, text: string, at = '2026-11-06T08:00:00Z') => ({ index, user: { text, at }, assistant: { text: `re ${text}`, at } });

describe('a session\'s finished turns, as a module reads them', () => {
  it('runs across its conversations in order, without the reply still being written', () => {
    const session = {
      status: 'ready', turnPhase: 'replying', activeConversationId: 'c2',
      conversations: [
        { id: 'c2', sequence: 2, turns: [turn(0, 'third'), turn(1, 'fourth, being answered', '2026-11-06T09:00:00Z')], lastUserMessageAt: '2026-11-06T09:00:00Z' },
        { id: 'c1', sequence: 1, turns: [turn(0, 'first'), turn(1, 'second')], lastUserMessageAt: '2026-11-06T08:00:00Z' },
      ],
    } as unknown as ManagedSession;
    expect(finishedTurnsOf(session).map((t) => t.user.text)).toEqual(['first', 'second', 'third']);
    expect(finishedPlacesOf(session).map((p) => [p.conversationId, p.turn.index])).toEqual([['c1', 0], ['c1', 1], ['c2', 0]]);
  });

  it('says where a turn is when asked: its conversation and index there', () => {
    expect(moduleTurnOf(turn(3, 'go on'), 'c2')).toEqual({ user: 'go on', assistant: 're go on', at: '2026-11-06T08:00:00Z', conversationId: 'c2', turnIndex: 3 });
  });

  it('puts a turn\'s follow-ups with what the user said', () => {
    expect(moduleTurnOf({ ...turn(0, 'do it'), followUps: [{ text: 'and test it', at: null }] })).toEqual({ user: 'do it\nand test it', assistant: 're do it', at: '2026-11-06T08:00:00Z' });
  });
});

describe('how a session\'s conversations start, as a module reads it', () => {
  it('is each conversation\'s first message with words, in order, at its place', () => {
    const session = {
      conversations: [
        { id: 'c2', sequence: 2, turns: [turn(0, '  '), turn(1, 'carry on with the login page')] },
        { id: 'c1', sequence: 1, turns: [turn(0, 'fix the login page')] },
        { id: 'c3', sequence: 3, turns: [] },
      ],
    } as unknown as ManagedSession;
    expect(openingsOf(session)).toEqual([
      { conversationId: 'c1', turnIndex: 0, part: 'user', followUpIndex: null, at: '2026-11-06T08:00:00Z', text: 'fix the login page' },
      { conversationId: 'c2', turnIndex: 1, part: 'user', followUpIndex: null, at: '2026-11-06T08:00:00Z', text: 'carry on with the login page' },
    ]);
  });
});

describe('which session a tool-token request comes from (ModuleHost version 2)', () => {
  it('says the session, its project, turn and the worktree its CLI works in', () => {
    const session = {
      id: 's1', projectId: 'p1', sessionNumber: 7, status: 'ready', activeConversationId: 'c1',
      conversations: [{ id: 'c1', sequence: 1, turns: [turn(0, 'first'), turn(1, 'second')], lastUserMessageAt: null, providerSessionId: 'cli-1' }],
      workspace: { root: '/repo/.claude/worktrees/w', branch: 'feature/x', linkedWorktree: true, defaultBranch: false },
    } as unknown as ManagedSession;
    expect(identityOf(session)).toEqual({ sessionId: 's1', sessionNumber: 7, projectId: 'p1', conversationId: 'c1', turn: 2, branch: 'feature/x', onDefaultBranch: false, worktree: '/repo/.claude/worktrees/w', providerSessionId: 'cli-1', provider: null, launchedByApp: true });
    expect(identityOf({ ...session, workspace: { root: '/repo', branch: 'trunk', linkedWorktree: false, defaultBranch: true } } as ManagedSession)).toMatchObject({ worktree: null, branch: 'trunk', onDefaultBranch: true });
  });

  it('says the CLI\'s own id of its active conversation, null before the CLI has one (version 3, 2026-11-08)', () => {
    const session = {
      id: 's1', projectId: 'p1', status: 'ready', activeConversationId: 'c2',
      conversations: [
        { id: 'c1', sequence: 1, turns: [], lastUserMessageAt: null, providerSessionId: 'cli-old' },
        { id: 'c2', sequence: 2, turns: [], lastUserMessageAt: null, providerSessionId: null },
      ],
    } as unknown as ManagedSession;
    expect(identityOf(session).providerSessionId).toBeNull();
    expect(identityOf({ ...session, activeConversationId: 'c1' } as ManagedSession).providerSessionId).toBe('cli-old');
  });

  it('says the CLI of its active conversation and whether the app launched it (2026-11-08)', () => {
    const session = {
      id: 's1', projectId: 'p1', status: 'ready', activeConversationId: 'c1',
      conversations: [
        { id: 'c1', sequence: 1, turns: [], lastUserMessageAt: null, providerSessionId: 'cli-1', provider: 'claude', startReason: 'launch' },
        { id: 'c2', sequence: 2, turns: [], lastUserMessageAt: null, providerSessionId: 'cli-2', provider: 'codex', startReason: 'adopted' },
      ],
    } as unknown as ManagedSession;
    expect(identityOf(session)).toMatchObject({ provider: 'claude', launchedByApp: true });
    expect(identityOf({ ...session, activeConversationId: 'c2' } as ManagedSession)).toMatchObject({ provider: 'codex', launchedByApp: false });
    expect(identityOf({ ...session, activeConversationId: null, conversations: [] } as unknown as ManagedSession)).toMatchObject({ provider: null, launchedByApp: false });
  });
});

describe('a turn that ended, and what it did (ModuleHost version 3)', () => {
  const session = (patch: Record<string, unknown> = {}) => ({
    id: 's1', status: 'ready', turnPhase: 'idle', turnEndedBy: 'transcript', activeConversationId: 'c1',
    conversations: [{ id: 'c1', sequence: 1, provider: 'claude', providerSessionId: 'p-1', startReason: 'launch', turns: [turn(0, 'first'), turn(1, 'second')] }],
    ...patch,
  }) as unknown as ManagedSession;

  it('is the active conversation\'s last turn once the transcript ends the reply', () => {
    expect(turnEndOf('replying', session())).toEqual({ sessionId: 's1', conversationId: 'c1', turnIndex: 1, provider: 'claude', providerSessionId: 'p-1', launchedByApp: true });
  });

  it('is nothing while still replying, when it was idle already, or when the user stopped it', () => {
    expect(turnEndOf('replying', session({ turnPhase: 'replying' }))).toBeNull();
    expect(turnEndOf('idle', session())).toBeNull();
    expect(turnEndOf(undefined, session())).toBeNull();
    expect(turnEndOf('replying', session({ turnEndedBy: 'stop' }))).toBeNull();
    expect(turnEndOf('replying', session({ turnEndedBy: 'manual_resume' }))).toBeNull();
  });

  // 2026-11-11: a turn the pane ended (a CLI without a hook, or before its
  // hook confirmed) was never told, so its ticket changes were lost.
  it("is told whatever ended the reply: the CLI's hook, the transcript, or the pane's fallback", () => {
    for (const by of ['hook', 'transcript', 'quiescence', 'pane'] as const) {
      expect(turnEndOf('replying', session({ turnEndedBy: by }))?.turnIndex).toBe(1);
    }
  });

  it("a turn end the hook tells while idle is told again: once per new end", () => {
    const seen = (cliTurnEndedAt: string | null) => ({ phase: 'idle' as const, backgroundTurn: false, cliTurnEndedAt });
    expect(hookEndOf(seen(null), session({ cliTurnEndedAt: '2026-11-11T07:13:11.691Z' }))?.turnIndex).toBe(1);
    expect(hookEndOf(seen('2026-11-11T07:13:11.691Z'), session({ cliTurnEndedAt: '2026-11-11T07:13:11.691Z' }))).toBeNull();
    expect(hookEndOf(undefined, session({ cliTurnEndedAt: '2026-11-11T07:13:11.691Z' }))).toBeNull();
    // Still replying: the move to idle tells it (turnEndOf).
    expect(hookEndOf({ ...seen(null), phase: 'replying' }, session({ cliTurnEndedAt: '2026-11-11T07:13:11.691Z' }))).toBeNull();
  });

  it('says when the app didn\'t start the CLI (a conversation adopted from a tmux)', () => {
    const adopted = session();
    adopted.conversations![0]!.startReason = 'adopted';
    expect(turnEndOf('replying', adopted)?.launchedByApp).toBe(false);
  });

  it('reads the last text as the reply and each command in full with how it ended', () => {
    const processTurn: ProcessTurn = {
      userSrc: 0, endSrc: 9, user: { text: 'go', at: null }, assistantText: '', interrupted: false, parts: [], counts: emptyCounts(),
      events: [
        { type: 'text', src: 1, text: 'on my way', at: null },
        { type: 'tool', id: 't1', src: 2, name: 'Bash', kind: 'run', label: 'npm test', at: null, status: 'ok', interactive: false, resultSrc: 3 },
        { type: 'tool', id: 't2', src: 4, name: 'Bash', kind: 'run', label: 'npm run lint', at: null, status: 'error', interactive: false, resultSrc: 5 },
        { type: 'tool', id: 't3', src: 6, name: 'Read', kind: 'read', label: 'a.ts', at: null, status: 'ok', interactive: false, resultSrc: 7 },
        { type: 'text', src: 8, text: 'done\n\n```hestia-tickets v1\n{}\n```', at: null },
      ],
    };
    const details: Record<string, { input: string; exitCode?: number; truncated: false }> = {
      t1: { input: 'cd web && npm test', truncated: false },
      t2: { input: 'npm run lint', exitCode: 1, truncated: false },
    };
    expect(activityOf(processTurn, (id) => details[id] ?? null, 2, ['abc'])).toEqual({
      reply: 'done\n\n```hestia-tickets v1\n{}\n```',
      runs: [{ command: 'cd web && npm test', ok: true, exitCode: null }, { command: 'npm run lint', ok: false, exitCode: 1 }],
      editedFiles: 2,
      commits: ['abc'],
    });
  });
});

describe('the CLI version a transcript says wrote it', () => {
  it('is the latest record\'s that says: Claude Code\'s version, Codex\'s session_meta cli_version; null when none says', () => {
    expect(transcriptCliVersion('claude', [{ version: '2.1.300' }, { type: 'attachment' }, { version: '2.1.318' }, { type: 'last-prompt' }])).toBe('2.1.318');
    expect(transcriptCliVersion('codex', [{ type: 'session_meta', payload: { cli_version: '0.166.0' } }, { type: 'response_item', payload: {} }])).toBe('0.166.0');
    expect(transcriptCliVersion('claude', [{ type: 'user' }])).toBeNull();
  });
});

describe('what a message a module sent as the user\'s came to (sessions.send, ModuleHost version 3)', () => {
  it('sent, queued or not, as the app\'s send said', () => {
    expect(moduleSendOutcomeOf({ status: 'sent', queued: true })).toEqual({ status: 'sent', queued: true });
  });

  it('held while the CLI waits on its screen, a screen it can\'t tell is its box too', () => {
    expect(moduleSendOutcomeOf({ status: 'blocked', reason: 'interaction_pending' })).toEqual({ status: 'held', reason: 'interaction_pending' });
    expect(moduleSendOutcomeOf({ status: 'failed', code: 'launch_screen_unknown', reason: 'x' })).toEqual({ status: 'held', reason: 'launch_screen_unknown' });
  });

  it('not running only when no CLI runs there', () => {
    for (const code of ['not_found', 'session_dead', 'no_active_conversation'] as const) {
      expect(moduleSendOutcomeOf({ status: 'failed', code, reason: 'x' })).toEqual({ status: 'not_running', message: 'x' });
    }
  });
});

describe('a session\'s files, as a module reads them (sessions.files, 2026-12-16)', () => {
  it('names each conversation\'s transcript, the folder Claude Code keeps beside it, its uploads\' folder and its record\'s size', () => {
    const session = {
      id: 's1', projectId: 'p1', alias: null, autoTitle: 'fix login', sessionNumber: 3, cwd: '/w/app', status: 'ended', deletedAt: '2026-12-01T00:00:00Z',
      createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z',
      conversations: [
        { id: 'c1', provider: 'claude', transcript: { state: 'resolved', file: '/h/.claude/projects/-w-app/abc.jsonl', identity: 'pinned_id' }, turns: [] },
        { id: 'c2', provider: 'codex', transcript: { state: 'resolved', file: '/h/.codex/sessions/r.jsonl', identity: 'pinned_id' }, turns: [] },
        { id: 'c3', provider: 'claude', transcript: { state: 'pending', file: null, identity: null }, turns: [] },
      ],
    } as unknown as ManagedSession;
    const files = sessionFilesOf(session);
    expect(files).toMatchObject({
      id: 's1', projectId: 'p1', autoTitle: 'fix login', sessionNumber: 3, trashed: true, uploads: path.join(UPLOADS_DIR, 's1'),
      transcripts: [
        { provider: 'claude', file: '/h/.claude/projects/-w-app/abc.jsonl', folders: ['/h/.claude/projects/-w-app/abc'] },
        { provider: 'codex', file: '/h/.codex/sessions/r.jsonl', folders: [] },
      ],
    });
    expect(files.recordBytes).toBe(Buffer.byteLength(JSON.stringify(session)));
  });
});
