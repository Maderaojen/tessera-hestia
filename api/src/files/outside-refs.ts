// Who answers for a chat's file link outside every folder its session reads
// ("主機的檔案"): the modules that serve
// such paths (a module's `fileRefs`, module-host/types.ts) — today the
// host-files extension, whose own rules (the denied list, likely secrets,
// its 允許查看專案以外的檔案 setting) decide. None registered, or none
// answering: the link stays text, as before.

/**
 * What a module says of such a path: a file (with its size) it serves,
 * missing, not a file, or blocked (likely secrets, the denied list). Never
 * read from the file's bytes. Owned here so files/ needn't import the
 * module host; module-host/types.ts names it ModuleFileRef.
 */
export type OutsideFileRef = { status: 'file'; size: number } | { status: 'missing' | 'not_file' | 'blocked' };

import { answerRegistry } from '../answer-registry/index.js';

type Answer = (absolute: string) => Promise<OutsideFileRef | null>;
const answers = answerRegistry<Answer>();

/** Adds `answer` until the returned function is called. */
export const addOutsideFileRefs = answers.add;

/** The first non-null answer for `absolute`; a module that throws counts as no answer. */
export async function outsideFileRef(absolute: string): Promise<OutsideFileRef | null> {
  for (const answer of answers.all()) {
    try {
      const found = await answer(absolute);
      if (found) return found;
    } catch {
      // Not this module's; the next one, or plain text.
    }
  }
  return null;
}
