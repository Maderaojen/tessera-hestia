// Whether a session's CLI can be told something by the app or another
// session: one rule for a delegation's word to its delegating conversation
// or its delegate (delegation/outbox.ts, 決策 6), one session's message to
// another and the modules' (ModuleHost.sessions.readyForInput).

// The CLI is left alone this long after its last turn ended (or a message
// was sent), so a message never lands right as the user carries on.
export const CLI_QUIET_MS = 30_000;

export type CliActivity = {
  running: boolean;
  switching: boolean;
  phase: 'idle' | 'replying' | 'awaiting_approval' | null;
  startupPrompt: unknown;
  interaction: boolean;
  lastTurnAt: string | null;
  lastSentAt: string | null;
};

/**
 * Whether the CLI can be told something now: up, at its input box with
 * nothing on screen, not being switched or handed off (`continuityBusy`),
 * and quiet for a while — never in the middle of its work.
 */
export function readyToBeTold(cli: CliActivity, continuityBusy: boolean, now: Date): boolean {
  if (!cli.running || cli.switching || continuityBusy) return false;
  if (cli.phase !== 'idle' || cli.startupPrompt || cli.interaction) return false;
  const since = Math.max(0, ...[cli.lastTurnAt, cli.lastSentAt].filter((at): at is string => !!at).map(Date.parse));
  return since === 0 || now.getTime() - since >= CLI_QUIET_MS;
}
