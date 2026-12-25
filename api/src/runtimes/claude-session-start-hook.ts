import { agentHelp } from '../agent-commands/help.js';
import { prompt } from '../i18n/index.js';
import { isMainModule } from '../programs/entry-point.js';

// Hestia's own SessionStart hook for every Claude Code it launches
// (launch-context.ts adds it to the launch's --settings): tells the CLI,
// as context added to its session, that what the user calls a session is
// a Hestia 工作階段 and its own session only one conversation in it
// (docs/reference/terminology.md), and how to find one by its name; then
// when to direct another agent with `hestia agent` and when with the CLI's
// own subagents, and `hestia agent`'s one description (agent-commands/help.ts,
// in Chinese like every prompt; docs/specs/agent-commands.md).
// Run by Claude Code as `node claude-session-start-hook.js <command name>`
// on startup, resume, /clear and compaction; its JSON on stdin is not read.
// Whatever goes wrong it prints nothing and exits 0: a hook must never
// stop the user's session.

/** What the hook answers on stdout: the context Claude Code adds to the session. */
export function sessionStartAnswer(commandName: string): Record<string, unknown> {
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: [
    prompt('cliContext.launch.sessionTerms', { command: commandName }),
    prompt('cliContext.launch.agents', { command: commandName, help: agentHelp(commandName, 'zh-TW') }),
  ].join('\n\n') } };
}

if (isMainModule(import.meta.url)) {
  try {
    const commandName = process.argv[2];
    if (commandName && /^[a-z0-9-]+$/.test(commandName)) process.stdout.write(JSON.stringify(sessionStartAnswer(commandName)));
  } catch {
    // Says nothing: the CLI goes on without it.
  }
  process.exit(0);
}
