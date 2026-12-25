import { Router } from 'express';
import { z } from 'zod';
import { TERMINAL_INPUT_MAX_CHARS, TERMINAL_KEYS } from '../contract/terminal.js';
import { endpointsOn } from '../http/endpoints.js';
import { sendError } from '../http/errors.js';
import { parseRequest } from '../http/parse.js';
import { requireSession } from './session-request.js';
import * as registry from '../registry/index.js';
import { recordRequestEvent, transitionOutcome } from './session-event.js';
import { reopenTerminal } from '../services/transitions.js';
import { sendTransitionResult } from './transition-response.js';
import { isTerminalSession } from '../terminal/session.js';
import { becomeChosenConversation, terminalCliCandidates, type TerminalCliRefusal } from '../terminal/cli-conversation.js';
import { sessionFor } from '../session-dto/index.js';
import type { TerminalBecomeConversationRequest, TerminalCliConversations } from '../contract/terminal.js';
import { terminalTransportFor, type TerminalInput } from '../terminal/transport.js';

// A terminal session's input (capability terminal_session;
// docs/specs/terminal-session.md): what the app's composer and key row
// type into its shell. Only a terminal session takes it: a conversation
// session's CLI is typed to through /messages and /respond, which track
// what was sent against the transcript; raw input there would go round
// that. What is typed is never kept or logged (a sudo password is input
// too): a typed line's request event records only its length.

export const terminalRouter = Router();
const on = endpointsOn(terminalRouter, '/sessions');

const inputSchema = z.union([
  z.object({ key: z.enum(TERMINAL_KEYS) }).strict(),
  z.object({
    text: z.string().min(1).max(TERMINAL_INPUT_MAX_CHARS).refine((text) => !text.includes('\0'), 'text holds a NUL'),
    enter: z.boolean().optional(),
  }).strict(),
]);

on('terminal.input', async (req, res) => {
  const parsed = parseRequest(res, inputSchema, req.body, 'invalid terminal input');
  if (!parsed) return;
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  if (!isTerminalSession(session)) {
    sendError(res, 409, 'not_terminal_session', 'not a terminal session; a conversation takes /messages and /respond');
    return;
  }
  if (session.status === 'dead') {
    sendError(res, 410, 'session_dead', 'session is dead');
    return;
  }
  const input: TerminalInput = 'key' in parsed
    ? { type: 'key', key: parsed.key }
    : { type: 'text', text: parsed.text, enter: parsed.enter !== false };
  try {
    await terminalTransportFor().input(session.tmuxName, input);
  } catch {
    sendError(res, 410, 'pane_gone', 'pane is no longer available');
    return;
  }
  // A typed line, not every key press (the arrows come in bursts).
  if (input.type === 'text') await recordRequestEvent(req, session.id, 'terminal_input', 'ok', { chars: Array.from(input.text).length, enter: input.enter });
  res.status(204).end();
});

// 重新開啟 (capability session_end): a terminal session whose tmux ended
// unexpectedly gets a new shell in the same folder, on the same record
// (services/transitions.ts reopenTerminal). No request data.
on('terminal.reopen', async (req, res) => {
  const result = await reopenTerminal(req.params.id);
  await recordRequestEvent(req, req.params.id, 'terminal_reopen', transitionOutcome(result));
  sendTransitionResult(res, result);
});

// The manual 變成對話 (capability terminal_cli_manual): a terminal session
// whose CLI began a conversation Hestia can't tell for sure lists what it
// may hold, and turns into the one the user picks — the same turn as the
// one by itself (terminal/cli-conversation.ts). One that fails stays a
// terminal session.
const REFUSAL_STATUS: Record<TerminalCliRefusal, number> = {
  not_terminal_session: 409, session_dead: 410, terminal_no_cli: 409, terminal_conversation_unknown: 409,
  terminal_conversation_empty: 409, terminal_cli_conversation_failed: 500,
};

on('terminal.conversations', async (req, res) => {
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  const found = await terminalCliCandidates(session);
  if ('refused' in found) {
    sendError(res, REFUSAL_STATUS[found.refused], found.refused, found.refused);
    return;
  }
  res.json(found satisfies TerminalCliConversations);
});

const becomeSchema = z.object({ providerSessionId: z.string().min(1).max(200) }).strict() satisfies z.ZodType<TerminalBecomeConversationRequest>;

on('terminal.becomeConversation', async (req, res) => {
  const parsed = parseRequest(res, becomeSchema, req.body, 'invalid conversation');
  if (!parsed) return;
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  const result = await becomeChosenConversation(session, parsed.providerSessionId);
  await recordRequestEvent(req, session.id, 'terminal_become_conversation', result.ok ? 'ok' : result.refused);
  if (!result.ok) {
    sendError(res, REFUSAL_STATUS[result.refused], result.refused, result.refused);
    return;
  }
  const turned = await registry.getSession(session.id);
  res.json(turned ? sessionFor(req, turned) : undefined);
});
