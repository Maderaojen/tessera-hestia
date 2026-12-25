// Files Hestia writes into a project's .hestia/ for the CLIs to read —
// a delegation's or branch line's brief, a report, feedback, a handoff
// brief: what the work is about, often quoting the conversation. Only this
// user reads them, whatever the umask: folders made 0700, files 0600 (an
// existing file too, by its open descriptor), and never through a symbolic
// link at the file's own name (O_NOFOLLOW), so a link committed into a repo
// can't send the text somewhere else.
import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';

/** `dir` and any missing parents, made 0700; an existing folder is left as it is. */
export async function mkdirPrivate(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
}

/** Writes `content` to `file` (made or replaced), readable by this user only. */
export async function writePrivateFile(file: string, content: string): Promise<void> {
  const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.chmod(0o600);
    await handle.writeFile(content, 'utf-8');
  } finally {
    await handle.close();
  }
}
