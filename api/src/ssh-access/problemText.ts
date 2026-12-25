// An SshProblem (authorize.ts) in the person's words: what `hestia
// ssh-authorize`／`hestia connect` print, and device-invite's `sshProblem`
// text kept for apps older than its `sshProblemCode`
// (contract/deviceInvite.ts).
import type { KeyFileErrorCode } from './authorizedKeys.js';
import type { SshProblem } from './authorize.js';
import { t, type MessageKey } from '../i18n/index.js';

const KEY_FILE_TEXT: Record<KeyFileErrorCode, MessageKey> = {
  ssh_dir_symlink: 'cli.sshAuthorize.file.dirSymlink',
  ssh_dir_not_dir: 'cli.sshAuthorize.file.dirNotDir',
  ssh_dir_owner: 'cli.sshAuthorize.file.dirOwner',
  ssh_dir_mode: 'cli.sshAuthorize.file.dirMode',
  file_symlink: 'cli.sshAuthorize.file.symlink',
  file_not_regular: 'cli.sshAuthorize.file.notRegular',
  file_owner: 'cli.sshAuthorize.file.owner',
  file_mode: 'cli.sshAuthorize.file.mode',
  not_utf8: 'cli.sshAuthorize.file.notUtf8',
  locked: 'cli.sshAuthorize.file.locked',
  changed_while_writing: 'cli.sshAuthorize.file.changed',
  verify_failed: 'cli.sshAuthorize.file.verifyFailed',
};

/** The problem's words; `commandName` is this install's command (hestia-dev for dev). */
export function sshProblemText(problem: SshProblem, commandName: string): string {
  switch (problem.code) {
    case 'needs_terminal': return t('cli.sshAuthorize.needsTerminal', { command: commandName });
    case 'root': return t('cli.sshAuthorize.root');
    case 'other_keys_file': return t('cli.sshAuthorize.otherKeysFile', { path: problem.path });
    case 'sshd_unreachable': {
      const hint = problem.remoteLoginSetting ? `\n  ${t('cli.sshAuthorize.remoteLoginHint')}` : '';
      return t('cli.sshAuthorize.sshdUnreachable', { port: problem.port }) + hint;
    }
    case 'sshd_too_old': return t('cli.sshAuthorize.sshdTooOld', { banner: problem.banner, command: commandName });
    case 'no_host_keys': return t('cli.sshAuthorize.noHostKeys', { dir: problem.dir });
    case 'no_address': return t('cli.sshAuthorize.noAddress');
    case 'key_file': {
      // With the chmod that fixes it, when there is one.
      const text = t(KEY_FILE_TEXT[problem.file], { path: problem.path });
      return problem.chmod ? `${text}\n  ${problem.chmod}` : text;
    }
  }
}
