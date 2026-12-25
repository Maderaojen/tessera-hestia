import { Router } from 'express';
import { z } from 'zod';
import { watching, type PaneUpdate } from '../streams/pane-stream.js';
import { terminalTransportFor } from '../terminal/transport.js';
import { PANE_HISTORY_MAX_LINES } from '../config.js';
import * as registry from '../registry/index.js';
import { recordedRuntime } from '../runtimes/resolve.js';
import { canScroll, composeView, harvestHistory, viewClosed } from '../sync/paneScroll.js';
import * as multiplexer from '../multiplexer/index.js';
import { activeTurnPhase, findActiveConversation, type ManagedSession } from '../records/types.js';
import { streamRoute } from '../streams/sse.js';
import type { StreamProducer } from '../streams/types.js';
import { sendError } from '../http/errors.js';
import { parseRequest } from '../http/parse.js';
import { requireRunning, requireSession } from './session-request.js';

export const paneRouter = Router();

// "Watch the terminal" surface — it never types into the CLI. Separate
// from /respond and /messages by design, so the viewing boundary stays
// crisp (see conversation notes / docs/reference/human-in-the-loop.md on why this
// complements, rather than replaces, structured pending-interaction
// detection: the human can just look at whatever's actually on screen).
// The only keys it sends page a full-screen CLI's own view back to collect
// its history and bring it straight back down (POST …/pane/history,
// sync/paneScroll.ts): never into the conversation, only while the CLI sits
// idle at its input box.

function runtimeOf(session: ManagedSession) {
  return recordedRuntime(session, findActiveConversation(session));
}

function parsePaneQuery(req: { query: Record<string, unknown> }): { history?: number; ansi: boolean; status: boolean } | null {
  const linesParam = req.query.lines;
  let history: number | undefined;
  if (typeof linesParam === 'string' && linesParam.length > 0) {
    const n = Number(linesParam);
    if (!Number.isFinite(n) || n <= 0) return null;
    history = Math.floor(n);
  }
  const ansiParam = req.query.ansi;
  const ansi = ansiParam !== '0' && ansiParam !== 'false';
  // `status=1` (the stream only): the client takes the stream's word on
  // its pace (contract/terminal.ts PaneStreamStatus); an older one, which
  // would read it as a screen, doesn't ask and hears none.
  const status = req.query.status === '1';
  return { history, ansi, status };
}

// Deprecated (contract v1): the terminal view uses /pane/stream. Kept only
// for older clients; see docs/reference/api-contract-v1.md.
paneRouter.get('/:id/pane', async (req, res) => {
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  if (session.status === 'dead') {
    sendError(res, 410, 'session_dead', 'session is dead');
    return;
  }

  const parsed = parsePaneQuery(req);
  if (!parsed) {
    sendError(res, 400, 'invalid_request', 'lines must be a positive number');
    return;
  }

  try {
    const [content, size] = await Promise.all([
      multiplexer.readScreen(session.tmuxName, parsed),
      multiplexer.screenSize(session.tmuxName),
    ]);
    res.json({
      content,
      cols: size?.cols ?? 0,
      rows: size?.rows ?? 0,
      ansi: parsed.ansi,
      history: parsed.history ?? null,
      capturedAt: new Date().toISOString(),
    });
  } catch {
    sendError(res, 410, 'pane_gone', 'pane is no longer available');
  }
});

// SSE: an update event fires immediately with the current snapshot, then
// again only when the captured pane content actually changes. Several
// clients watching the same session/params share one underlying poll loop
// (see streams/pane-stream.ts) — this endpoint starts/stops its subscription with
// the HTTP connection's own lifetime.
export const paneStream: StreamProducer = async (req, open) => {
  const session = await registry.getSession(req.params.id!);
  if (!session) return { status: 404, code: 'not_found', message: 'not found' };
  if (session.status === 'dead') return { status: 410, code: 'session_dead', message: 'session is dead' };

  const parsed = parsePaneQuery(req);
  if (!parsed) return { status: 400, code: 'invalid_request', message: 'lines must be a positive number' };

  const sink = open();
  const runtime = runtimeOf(session);
  // A full-screen CLI whose history is collected (ADR 0055 決策 3): the
  // history goes above the screen, and `cliHistory` says how many of
  // `content`'s lines it is and whether more can be collected now.
  // Through the terminal transport (terminal/transport.ts): the snapshot one.
  const unsubscribe = terminalTransportFor().output(session.tmuxName, parsed, (update: PaneUpdate) => {
    if ('status' in update) {
      if (parsed.status) sink.send(update);
      return;
    }
    if ('error' in update || !canScroll(runtime, update.alternate)) {
      sink.send(update);
      return;
    }
    const view = composeView(session.tmuxName, runtime, update.content, { lines: parsed.history, ansi: parsed.ansi });
    sink.send({
      ...update,
      content: view.content,
      cliHistory: { lines: view.historyLines, complete: view.complete, ready: view.ready, lost: view.lost },
    });
  });
  sink.onClose(() => {
    unsubscribe();
    if (!watching(session.tmuxName)) viewClosed(session.tmuxName);
  });
};
paneRouter.get('/:id/pane/stream', streamRoute(paneStream));

// Collects a full-screen CLI's history (ADR 0055 決策 3, capability
// pane_history): at least `lines` lines of it, or all of it, which the
// pane's streams then send above the screen. Pages the CLI's own view back
// and always brings it back down; only while it sits idle at its input box.
const historySchema = z.object({ lines: z.number().int().min(1).max(PANE_HISTORY_MAX_LINES) });

const UNAVAILABLE_BECAUSE = {
  busy: 'the CLI is working, or a menu or a question is on screen',
  scrolled_back: 'the CLI is scrolled back from another terminal',
  unsupported: 'this CLI has no verified way to page its view',
} as const;

paneRouter.post('/:id/pane/history', async (req, res) => {
  const parsed = parseRequest(res, historySchema, req.body);
  if (!parsed) return;
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  if (!requireRunning(res, session, 'read')) return;
  const phase = activeTurnPhase(session);
  const busy = !!session.pendingInteraction || phase === 'replying' || phase === 'awaiting_approval';
  let result;
  try {
    result = await harvestHistory(session.tmuxName, runtimeOf(session), { lines: parsed.lines, busy });
  } catch (error) {
    console.warn(`[pane] collecting the history of ${session.tmuxName} failed:`, error);
    sendError(res, 410, 'pane_gone', 'pane is no longer available');
    return;
  }
  if (result.status === 'unavailable') {
    sendError(res, 409, 'pane_history_unavailable', UNAVAILABLE_BECAUSE[result.reason], { reason: result.reason });
    return;
  }
  res.json({ lines: result.lines, complete: result.complete, pages: result.pages, ms: result.ms });
});

