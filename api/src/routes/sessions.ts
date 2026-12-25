import { withTurnProcess } from '../process/service.js';
import { turnPage } from '../http/turnPages.js';
import { Router, type RequestHandler } from 'express';
import path from 'node:path';
import { z } from 'zod';
import * as projectStore from '../project-store/index.js';
import * as registry from '../registry/index.js';
import * as sessionService from '../services/sessions.js';
import * as transitions from '../services/transitions.js';
import { discardDraftLaunch, discardedDraft } from '../sync/draftLaunch.js';
import { afterSessionEnd } from '../session-end/policy.js';
import { profileLimitedUntil } from '../account-status/limits.js';
import { sendTransitionResult } from './transition-response.js';
import { recordRequestEvent, transitionOutcome } from './session-event.js';
import { sessionFor, toPublicConversation, toTrashedSessionDto } from '../session-dto/index.js';
import type { TrashedSessionList } from '../contract/index.js';
import { sendError } from '../http/errors.js';
import { parseRequest } from '../http/parse.js';
import { requireSession } from './session-request.js';
import { PERMISSION_MODES } from '../contract/permissions.js';
import { permissionModeAllowed } from './permission-modes.js';
import { InvalidSearchCursorError, searchPersistedSessions } from '../services/session-search.js';
import { endpointsOn } from '../http/endpoints.js';
import { SESSION_ID_MAX_CHARS } from '../contract/sessionId.js';

export const sessionsRouter = Router();
const on = endpointsOn(sessionsRouter, '/sessions');

// Into a project by name (joined if one has it, else created — the
// new-session flow), or straight into an existing one by id (opening a tmux
// from a project). With `launch` (capability session_create_launch), its
// CLI is started in it at once — the app's new-session page, a draft until
// 啟動 (sync/draftLaunch.ts): a launch refused here discards the
// session again, and so does one cancelled or failed afterwards.
const launchSchema = z.object({
  profileId: z.string().min(1).max(512),
  name: z.string().min(1).optional(),
  permissionMode: z.enum(PERMISSION_MODES).optional(),
});
// `terminal: true` (capability terminal_session): 只開終端機's, a terminal
// session — a shell, never a CLI of the app's (terminal/session.ts); not
// with `launch`.
const createLaunch = { launch: launchSchema.optional(), terminal: z.boolean().optional() };
// A folder on this host: an absolute path (an address the iOS app encoded
// twice once sent `%252FUsers%252F…`, and a session was made there).
const folderSchema = z.string().min(1).refine((cwd) => path.isAbsolute(cwd), { message: 'cwd must be an absolute path' });
const createSchema = z.union([
  z.object({ cwd: folderSchema, projectName: z.string().trim().min(1), ...createLaunch }),
  z.object({ cwd: folderSchema, projectId: z.string().min(1), ...createLaunch }),
]).refine((body) => !(body.terminal && body.launch), { message: 'a terminal session takes no launch' });

on('sessions.create', async (req, res) => {
  const parsed = parseRequest(res, createSchema, req.body);
  if (!parsed) return;
  const launch = parsed.launch;
  // Only the user picks how much a CLI may do unasked (ADR 0027).
  if (launch && !permissionModeAllowed(req, launch.permissionMode, res)) return;
  let project: projectStore.Project | undefined;
  let createdProject = false;
  if ('projectId' in parsed) {
    // The inbox (capability session_inbox): a session in no project, as a
    // ticket in no project is — a folder outside every project needn't
    // become one to start in it (docs/plans/files-and-start.md 設計 17).
    project = await projectStore.getProject(parsed.projectId);
    if (!project) {
      sendError(res, 404, 'project_not_found', 'project not found');
      return;
    }
  } else if (!launch) {
    project = await projectStore.resolveOrCreateProjectByName(parsed.projectName);
  } else {
    // Made here, it is the draft's own: it goes with the session if that is discarded.
    project = await projectStore.findActiveProjectByName(parsed.projectName);
    if (!project) {
      project = await projectStore.createProject(parsed.projectName);
      createdProject = true;
    }
  }
  const session = launch
    ? await sessionService.createSession(parsed.cwd, project.id, { draftLaunch: { createdProject } })
    : parsed.terminal
      ? await sessionService.createSession(parsed.cwd, project.id, { kind: 'terminal' })
      : await sessionService.createSession(parsed.cwd, project.id);
  await recordRequestEvent(req, session.id, 'create', 'ok', { cwd: parsed.cwd, ...(launch ? { draft: true } : {}), ...(parsed.terminal ? { terminal: true } : {}) });
  if (!launch) {
    res.status(201).json(sessionFor(req, session));
    return;
  }
  const result = await transitions.launch(session.id, launch);
  await recordRequestEvent(req, session.id, 'launch', transitionOutcome(result), {
    profileId: launch.profileId, permissionMode: result.ok ? result.permissionMode : launch.permissionMode ?? null,
    ...(result.ok && result.permissionFallbackFrom ? { permissionFallbackFrom: result.permissionFallbackFrom } : {}),
  });
  if (result.ok) {
    res.status(201).json(sessionFor(req, result.session ?? session));
    return;
  }
  // The keys may have reached the pane: the session waits on its startup
  // like any launch (and is discarded if that fails).
  if (result.code === 'launch_delivery_uncertain') {
    const pending = await registry.getSession(session.id);
    if (pending) {
      res.status(201).json(sessionFor(req, pending));
      return;
    }
  }
  if (afterSessionEnd(session, { what: 'first_launch' }) === 'discard') await discardDraftLaunch(session.id, { reason: 'failed', message: result.error });
  sendTransitionResult(res, result);
});

on('sessions.list', async (req, res) => {
  await sessionService.reconcileWithTmux();
  res.json((await registry.listSessions()).map((session) => sessionFor(req, session)));
});

const searchSchema = z.object({
  q: z.string().transform((value) => value.trim().normalize('NFC')).pipe(z.string().min(1).refine((value) => Array.from(value).length <= 128)),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(1024).optional(),
  sessionId: z.string().min(1).max(SESSION_ID_MAX_CHARS).optional(),
});

on('sessions.search', async (req, res) => {
  const parsed = parseRequest(res, searchSchema, req.query, 'invalid search parameters');
  if (!parsed) return;
  try {
    const sessions = await registry.listSessions();
    const scoped = parsed.sessionId ? sessions.filter((session) => session.id === parsed.sessionId) : sessions;
    res.json(searchPersistedSessions(scoped, parsed.q, parsed.limit, parsed.cursor));
  } catch (error) {
    if (!(error instanceof InvalidSearchCursorError)) throw error;
    sendError(res, 400, 'invalid_request', error.message);
  }
});

// The trash: the sessions deleted from one project (`projectId`), or from
// every project — including ones since deleted — without it. Newest
// deletion first. Before GET /:id, which would otherwise read "trash" as a
// session id.
const trashSchema = z.object({ projectId: z.string().min(1).optional() });

on('sessions.trash', async (req, res) => {
  const parsed = parseRequest(res, trashSchema, req.query, 'invalid projectId');
  if (!parsed) return;
  const { projectId } = parsed;
  const sessions = (await registry.listTrashedSessions())
    .filter((session) => projectId === undefined || session.projectId === projectId)
    .map(toTrashedSessionDto)
    .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  res.json({ sessions } satisfies TrashedSessionList);
});

on('sessions.get', async (req, res) => {
  const session = await registry.getSession(req.params.id);
  if (!session) {
    // A create-and-launch's, discarded a moment ago: why, for a client that
    // didn't hear it on the stream.
    const discarded = discardedDraft(req.params.id);
    if (discarded) {
      sendError(res, 404, 'launch_discarded', discarded.message ?? 'the launch was cancelled; the session was not kept', {
        reason: discarded.reason, ...(discarded.message ? { message: discarded.message } : {}),
      });
      return;
    }
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  res.json(sessionFor(req, session));
});

on('sessions.conversation', async (req, res) => {
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  const conversation = await registry.getConversation(session.id, req.params.conversationId);
  if (!conversation) {
    sendError(res, 404, 'conversation_not_found', 'conversation not found');
    return;
  }
  // Each latest turn's process, read from the transcript for this request
  // only (capability turn_process; process/service.ts).
  // A page of the turns when asked for one (http/turnPages.ts).
  res.json(turnPage(await withTurnProcess(session, conversation, toPublicConversation(conversation)), req.query));
});

// The app's "關閉此 tmux": the CLI is asked to exit first, then the tmux
// ends; the record stays, listed as ended (services/sessions.ts
// closeSession). When the CLI can't be asked, or didn't exit in time, the
// user decides whether to `force` it.
const closeSchema = z.object({ force: z.boolean().optional() });

on('sessions.close', async (req, res) => {
  const parsed = parseRequest(res, closeSchema, req.body ?? {});
  if (!parsed) return;
  const result = await sessionService.closeSession(req.params.id, { force: parsed.force });
  await recordRequestEvent(req, req.params.id, parsed.force ? 'close_force' : 'close', result.status);
  switch (result.status) {
    case 'closed':
      res.json(sessionFor(req, result.session));
      return;
    case 'not_found':
      sendError(res, 404, 'not_found', 'not found');
      return;
    case 'in_transition':
      sendError(res, 409, 'transition_in_progress', 'another launch, restart, switch or close is in progress');
      return;
    case 'cli_busy':
      sendError(res, 409, 'close_cli_busy', 'the CLI is replying and cannot be interrupted safely; close it by force, or wait');
      return;
    case 'exit_unverified':
      sendError(res, 409, 'close_exit_unverified', 'the CLI did not exit in time; close it by force, or cancel');
      return;
    case 'background_work':
      sendError(res, 409, 'close_background_work', 'the CLI runs background work its exit would stop; close it by force (stopping it), or cancel');
      return;
  }
});

// Moves the session to its project's trash (its tmux ends). Idempotent: an
// unknown or already-deleted id answers the same.
on('sessions.delete', async (req, res) => {
  const removed = await sessionService.removeSession(req.params.id);
  if (removed) await recordRequestEvent(req, req.params.id, 'delete', 'ok');
  res.status(204).end();
});

// Takes a session back out of the trash, as an ended tmux: nothing is
// relaunched; the user recovers it from there like any other dead session.
on('sessions.restore', async (req, res) => {
  const restored = await registry.restoreSession(req.params.id);
  await recordRequestEvent(req, req.params.id, 'restore', restored === undefined ? 'not_found' : restored === null ? 'session_not_trashed' : 'ok');
  if (restored === undefined) {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  // Out of the trash already (pressed twice, ADR 0123): the session as it is.
  const out = restored === null ? await registry.getSession(req.params.id) : restored;
  if (!out) {
    sendError(res, 409, 'session_not_trashed', 'the session is not in the trash');
    return;
  }
  res.json(sessionFor(req, out));
});

// Deletes a trashed session's record for good. The dialogue archive and
// the CLI's own transcripts on disk are left alone.
on('sessions.purge', async (req, res) => {
  const purged = await registry.purgeSession(req.params.id);
  await recordRequestEvent(req, req.params.id, 'purge', purged === undefined ? 'not_found' : purged === null ? 'session_not_trashed' : 'ok');
  if (purged === undefined) {
    sendError(res, 404, 'not_found', 'not found');
    return;
  }
  if (purged === null) {
    sendError(res, 409, 'session_not_trashed', 'the session is not in the trash');
    return;
  }
  res.status(204).end();
});

// Only the user-facing alias, deliberately — nothing else about a session
// is meant to be edited after the fact through this route.
const renameSchema = z.object({ alias: z.string().trim().min(1).max(200).nullable() });

on('sessions.update', async (req, res) => {
  const parsed = parseRequest(res, renameSchema, req.body);
  if (!parsed) return;
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  const updated = await registry.updateSession(session.id, { alias: parsed.alias });
  res.json(updated ? sessionFor(req, updated) : undefined);
});

on('sessions.launch', async (req, res) => {
  const parsed = launchSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'launch_profile_invalid', 'invalid launch profile');
    return;
  }
  // Only the user picks how much a CLI may do unasked (ADR 0027).
  if (!permissionModeAllowed(req, parsed.data.permissionMode, res)) return;
  const result = await transitions.launch(req.params.id, parsed.data);
  await recordRequestEvent(req, req.params.id, 'launch', transitionOutcome(result), {
    profileId: parsed.data.profileId, permissionMode: result.ok ? result.permissionMode : parsed.data.permissionMode ?? null,
    ...(result.ok && result.permissionFallbackFrom ? { permissionFallbackFrom: result.permissionFallbackFrom } : {}),
  });
  sendTransitionResult(res, result);
});

// Give up on a launch still waiting for its startup to be confirmed.
on('sessions.cancelLaunch', async (req, res) => {
  const result = await transitions.cancelLaunch(req.params.id);
  await recordRequestEvent(req, req.params.id, 'launch_cancel', transitionOutcome(result));
  sendTransitionResult(res, result);
});

// 繼續 on an ended session: continues its active conversation, the same
// service as …/conversations/:conversationId/resume
// (transitions.continueConversation; offered as the DTO's
// `offers.continueActive`). Kept as an alias for clients that call it, with
// the same answer as the resume. Request data intentionally carries no
// provider id, executable, profile, or path: those are private registry
// snapshots.
//
// /recover-claude is the path from when only Claude could be recovered,
// still called by frontends cached before contract v1 (deprecated in batch
// 8c; see docs/reference/api-contract-v1.md).
const recover: RequestHandler<{ id: string }> = async (req, res) => {
  if (Object.keys(req.body ?? {}).length !== 0) {
    sendError(res, 400, 'recovery_params_forbidden', 'recovery request must not include launch parameters');
    return;
  }
  const result = await transitions.continueConversation(String(req.params.id), undefined, { accountLimitedUntil: profileLimitedUntil });
  await recordRequestEvent(req, String(req.params.id), 'recover', transitionOutcome(result));
  sendTransitionResult(res, result);
};
on('sessions.recover', recover);
on('sessions.recoverClaude', recover);

// A CLI started in a terminal session that became this conversation, still
// without Hestia's hook: ended between turns and the same conversation
// resumed with it (capability terminal_cli_restart, terminal/cli-restart.ts).
on('sessions.restartCli', async (req, res) => {
  const result = await transitions.restartCliForFullState(req.params.id, { accountLimitedUntil: profileLimitedUntil });
  await recordRequestEvent(req, req.params.id, 'restart_cli', transitionOutcome(result));
  sendTransitionResult(res, result);
});

on('sessions.resumeConversation', async (req, res) => {
  const result = await transitions.continueConversation(req.params.id, req.params.conversationId, { accountLimitedUntil: profileLimitedUntil });
  await recordRequestEvent(req, req.params.id, 'switch', transitionOutcome(result), { conversationId: req.params.conversationId });
  sendTransitionResult(res, result);
});

on('sessions.forceSwitch', async (req, res) => {
  const result = await transitions.forceConversationSwitch(req.params.id);
  await recordRequestEvent(req, req.params.id, 'switch_force', transitionOutcome(result));
  sendTransitionResult(res, result);
});

on('sessions.cancelSwitch', async (req, res) => {
  const result = await transitions.cancelConversationSwitch(req.params.id);
  await recordRequestEvent(req, req.params.id, 'switch_cancel', transitionOutcome(result));
  sendTransitionResult(res, result);
});
