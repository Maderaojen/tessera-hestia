import { Router } from 'express';
import { SESSION_MENTION_MODES, type SessionMentionAnswer, type SessionMessageAnswer } from '../../contract/sessionMention.js';
import type { ModuleHost } from '../../module-host/types.js';
import { RelayError, type SessionMention } from './service.js';

const ERROR_STATUS: Record<RelayError['code'], number> = {
  relay_target_not_found: 404,
  relay_same_session: 400,
  relay_too_long: 413,
  relay_limit: 429,
};

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

export function createSessionMentionRouter(service: SessionMention, host: Pick<ModuleHost, 'auth' | 'http'>): Router {
  const { sendError } = host.http;
  const { requireLogin } = host.auth;
  const router = Router();
  const fail = (res: Parameters<typeof sendError>[0], error: unknown, next: (error: unknown) => void) => {
    if (error instanceof RelayError) sendError(res, ERROR_STATUS[error.code], error.code, error.message, error.params);
    else next(error);
  };

  // What an `@` card adds to the message the user is sending: theirs only.
  router.post('/mention', requireLogin, async (req, res, next) => {
    const from = text(req.body?.fromSessionId);
    const to = text(req.body?.toSessionId);
    const mode = req.body?.mode;
    if (!from || !to || !SESSION_MENTION_MODES.includes(mode)) {
      sendError(res, 400, 'invalid_request', 'fromSessionId, toSessionId and mode are required');
      return;
    }
    try {
      const body: SessionMentionAnswer = { inline: await service.mention({ from, to, mode }) };
      res.json(body);
    } catch (error) {
      fail(res, error, next);
    }
  });

  // A message for another session's CLI: from `hestia session send` (the tool token) or a login.
  router.post('/messages', async (req, res, next) => {
    const from = text(req.body?.fromSessionId);
    const to = text(req.body?.toSessionId);
    const message = text(req.body?.text);
    if (!from || !to || !message) {
      sendError(res, 400, 'invalid_request', 'fromSessionId, toSessionId and text are required');
      return;
    }
    try {
      const { id, already } = await service.queue({ from, to, text: message });
      const body: SessionMessageAnswer = { id, queued: true, ...(already ? { already } : {}) };
      res.status(202).json(body);
    } catch (error) {
      fail(res, error, next);
    }
  });

  return router;
}
