// The one description of `hestia agent` (ADR 0078 §2「agent 指揮 agent 一組
// 指令」): each subcommand's usage, what it is
// for in one sentence (cli.agent.help.*, both languages) and the old name
// it replaces. `hestia agent --help` prints it in the terminal's language;
// the SessionStart hook (runtimes/claude-session-start-hook.ts) gives every
// Claude Code Hestia launches the same text in Chinese, the LLM's language
// (ADR 0034), so the help and what the LLM is told never drift apart.
import { tIn, type Locale, type MessageKey } from '../i18n/index.js';
import { usageNamed } from './command-text.js';

export type AgentCommand = {
  name: string;
  /** Its usage, under the name `hestia`. */
  usage: string;
  summary: MessageKey;
  /** The command it replaces, kept as an alias until docs/internal/watch-list.md W22. */
  old: string;
};

export const AGENT_COMMANDS: readonly AgentCommand[] = [
  { name: 'find', usage: 'hestia agent find <words…>', summary: 'cli.agent.help.find', old: 'hestia session find' },
  { name: 'new', usage: 'hestia agent new (--task <text> | --task-file <file>) [--ticket <ticket id>] [--profile <id>] [--title <t>]', summary: 'cli.agent.help.new', old: 'hestia delegate start' },
  { name: 'tell', usage: 'hestia agent tell <id> (--text <words> | --file <file>)', summary: 'cli.agent.help.tell', old: 'hestia session send' },
  { name: 'read', usage: 'hestia agent read [<id> [--conversation <cid>] | --upstream] [--last N | --turns a..b]', summary: 'cli.agent.help.read', old: 'hestia conversation show' },
  { name: 'status', usage: 'hestia agent status [<id>]', summary: 'cli.agent.help.status', old: 'hestia delegate status' },
  { name: 'review', usage: 'hestia agent review <id> (--pass | --send-back) [--feedback <text> | --feedback-file <file>]', summary: 'cli.agent.help.review', old: 'hestia delegate review' },
  { name: 'stop', usage: 'hestia agent stop <id>', summary: 'cli.agent.help.stop', old: 'hestia delegate stop' },
  { name: 'done', usage: 'hestia agent done (--report <text> | --report-file <file>) [--blocked [--needs-user]]', summary: 'cli.agent.help.done', old: 'hestia delegate done' },
];

/** The usage lines, as every subcommand's usage text is written (cli/usage.ts). */
export const AGENT_USAGE = AGENT_COMMANDS.map((command, index) => `${index === 0 ? 'usage: ' : '       '}${command.usage}`).join('\n');

/** The old names, as `hestia --help` lists them: `old → new`. */
export function agentOldNames(commandName: string): string[] {
  return AGENT_COMMANDS.map((command) => usageNamed(`${command.old} → hestia agent ${command.name}`, commandName));
}

/** The whole description: each command with its sentence, then what an id is, handoffs and branch lines, and the old names. */
export function agentHelp(commandName: string, locale: Locale): string {
  const lines = [tIn(locale, 'cli.agent.help.intro'), ''];
  for (const command of AGENT_COMMANDS) {
    lines.push(`  ${usageNamed(command.usage, commandName)}`, `      ${tIn(locale, command.summary)}`);
  }
  lines.push(
    '',
    tIn(locale, 'cli.agent.help.ids'),
    tIn(locale, 'cli.agent.help.handoff'),
    tIn(locale, 'cli.agent.help.old', { list: agentOldNames(commandName).join(tIn(locale, 'cli.agent.help.oldSeparator')) }),
  );
  return lines.join('\n');
}
