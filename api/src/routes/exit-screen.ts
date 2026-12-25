import { Router } from 'express';
import * as registry from '../registry/index.js';
import type { ConversationExitScreen } from '../contract/index.js';
import { sendError } from '../http/errors.js';
import { requireSession } from './session-request.js';
import { requireLogin } from './login-guard.js';

// The terminal as a conversation's CLI left it when it ended
// (sync/exitScreen.ts; capability exit_screen). A terminal can show
// anything, secrets included, so only the user's own login may ask, never
// the local tool token a CLI holds (as a turn's process, routes/turn-process.ts).
export const exitScreenRouter = Router();

exitScreenRouter.get('/:id/conversations/:conversationId/exit-screen', requireLogin, async (req, res) => {
  const session = await requireSession(res, req.params.id);
  if (!session) return;
  const conversation = await registry.getConversation(session.id, String(req.params.conversationId));
  if (!conversation) {
    sendError(res, 404, 'conversation_not_found', 'conversation not found');
    return;
  }
  if (!conversation.exitScreen) {
    sendError(res, 404, 'exit_screen_not_found', 'no screen was kept when this conversation ended');
    return;
  }
  const body: ConversationExitScreen = { at: conversation.exitScreen.at, text: conversation.exitScreen.text };
  res.json(body);
});
