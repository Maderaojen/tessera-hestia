// `hestia <command> …` for a command a module has: a subcommand the hestia command doesn't know itself goes to the
// module whose routes are mounted at /api/<command>, as POST
// /api/<command>/cli with `{ argv, cwd }` and the tmux it runs in (the
// X-Hestia-Tmux header, how a module tells which session asks). The
// module answers `{ stdout, exitCode }` in its own words. With no such
// module on this host the command says so and ends with 2.
//
// So `hestia ledger worktree <ticket id>` reaches the ledger module without the core knowing it.

// callModuleCli is the one reader of that answer: moduleCommand prints it,
// `hestia agent new --ticket` (agent.ts readTicketWorkspace) reads the
// ledger's JSON out of it.

/** How a module's command is posted: the API call and where it runs. */
export type ModuleCliCallDeps = {
  /** POST to /api<route> with the tool token; the status and the parsed JSON (null when it isn't JSON). */
  post(route: string, body: unknown, headers: Record<string, string>): Promise<{ status: number; body: unknown }>;
  tmuxName(): string | null;
  cwd: string;
};

export type ModuleCliDeps = ModuleCliCallDeps & {
  log(text: string): void;
  error(text: string): void;
  noSuchFeature: string;
};

/** A module command's name: lowercase words and dashes, never a path. */
export const MODULE_COMMAND = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * What a module's command came back as: no such module on this host, the
 * module's own answer, or a refusal with its code (the status when it gave
 * none) and words.
 */
export type ModuleCliResult =
  | { kind: 'missing' }
  | { kind: 'answer'; stdout: string; exitCode: number }
  | { kind: 'refused'; code: string; error: string | null };

/** POST /api/<command>/cli's status and body, read as a ModuleCliResult. */
export function readModuleCliAnswer(status: number, body: unknown): ModuleCliResult {
  const answer = (body && typeof body === 'object' ? body : null) as { stdout?: unknown; exitCode?: unknown; code?: unknown; error?: unknown } | null;
  if (status === 404 && (!answer || typeof answer.code !== 'string')) return { kind: 'missing' };
  if (answer && typeof answer.stdout === 'string' && typeof answer.exitCode === 'number') {
    return { kind: 'answer', stdout: answer.stdout, exitCode: answer.exitCode };
  }
  return {
    kind: 'refused',
    code: typeof answer?.code === 'string' ? answer.code : String(status),
    error: typeof answer?.error === 'string' ? answer.error : null,
  };
}

/** Runs a module's command on the API; a name that can't be a module's is missing without asking. */
export async function callModuleCli(command: string, argv: readonly string[], deps: ModuleCliCallDeps): Promise<ModuleCliResult> {
  if (!MODULE_COMMAND.test(command)) return { kind: 'missing' };
  const tmux = deps.tmuxName();
  const { status, body } = await deps.post(`/${command}/cli`, { argv, cwd: deps.cwd }, tmux ? { 'X-Hestia-Tmux': tmux } : {});
  return readModuleCliAnswer(status, body);
}

/** Runs a module's command; the exit code to end with. */
export async function moduleCommand(command: string, argv: readonly string[], deps: ModuleCliDeps): Promise<number> {
  const result = await callModuleCli(command, argv, deps);
  if (result.kind === 'missing') {
    deps.error(deps.noSuchFeature);
    return 2;
  }
  if (result.kind === 'answer') {
    const out = result.stdout.replace(/\n$/, '');
    if (out) (result.exitCode === 0 ? deps.log : deps.error)(out);
    return result.exitCode;
  }
  // Any other refusal: its code and words, so an LLM can tell why.
  deps.error(result.error === null ? result.code : `${result.code}: ${result.error}`);
  return 1;
}
