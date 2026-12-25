// Text about the hestia command under the name this install's command goes
// by (hestia-dev for dev, config.ts COMMAND_NAME): the commands' usage
// (cli/usage.ts) and what the backend tells an LLM to run (agent-commands/).

/** `hestia …` in `text` as `<commandName> …`. */
export function usageNamed(usage: string, commandName: string): string {
  return usage.replace(/\bhestia (?=[a-z-])/g, `${commandName} `);
}
