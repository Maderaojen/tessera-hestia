import type { ModuleConversationRecaps, ModuleConversationRef } from './types.js';

// What the core reads of the conversation recaps (HestiaModule
// .conversationRecaps): the recap extension answers; without it
// (turned off or taken out) a conversation has no recap and the briefs
// that would point at one leave it out (upstream/view.ts).

let recaps: ModuleConversationRecaps | null = null;

/** Makes `answers` the one the core reads recaps from, until the returned function is called. */
export function addConversationRecaps(answers: ModuleConversationRecaps): () => void {
  recaps = answers;
  return () => {
    if (recaps === answers) recaps = null;
  };
}

/** The file a conversation's recap is in, or null (none written, or no recaps on this host); never throws. */
export async function conversationRecapFile(conversation: ModuleConversationRef): Promise<string | null> {
  if (!recaps) return null;
  try {
    return await recaps.file(conversation);
  } catch (err) {
    console.error('[module-host] a conversation recap file could not be read', err);
    return null;
  }
}
