// Where the API's endpoints are: each one's method and path, under /api, once. The API registers
// its routes from this table (api/src/http/endpoints.ts) and clients build
// their URLs from it (endpointPath), so a path can't be spelled two ways.
// `:name` is a path parameter.
//
// Moved here a router at a time; a router not listed yet still spells its
// own paths (web: check-module-boundaries `api-path-from-contract`).

export type EndpointMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type Endpoint = { readonly method: EndpointMethod; readonly path: string };

export const ENDPOINTS = {
  // A session (tmux) and its conversations: api/src/routes/sessions.ts.
  'sessions.create': { method: 'POST', path: '/sessions' },
  'sessions.list': { method: 'GET', path: '/sessions' },
  'sessions.search': { method: 'GET', path: '/sessions/search' },
  'sessions.trash': { method: 'GET', path: '/sessions/trash' },
  'sessions.get': { method: 'GET', path: '/sessions/:id' },
  'sessions.conversation': { method: 'GET', path: '/sessions/:id/conversations/:conversationId' },
  'sessions.close': { method: 'POST', path: '/sessions/:id/close' },
  'sessions.delete': { method: 'DELETE', path: '/sessions/:id' },
  'sessions.restore': { method: 'POST', path: '/sessions/:id/restore' },
  'sessions.purge': { method: 'POST', path: '/sessions/:id/purge' },
  'sessions.update': { method: 'PATCH', path: '/sessions/:id' },
  'sessions.launch': { method: 'POST', path: '/sessions/:id/launch' },
  'sessions.cancelLaunch': { method: 'POST', path: '/sessions/:id/launch/cancel' },
  'sessions.resumeConversation': { method: 'POST', path: '/sessions/:id/conversations/:conversationId/resume' },
  'sessions.forceSwitch': { method: 'POST', path: '/sessions/:id/conversation-switch/force' },
  'sessions.cancelSwitch': { method: 'POST', path: '/sessions/:id/conversation-switch/cancel' },
  'sessions.recover': { method: 'POST', path: '/sessions/:id/recover' },
  // The same, from when only Claude could be recovered: called by frontends
  // cached before contract v1 (deprecated, docs/reference/api-contract-v1.md).
  'sessions.recoverClaude': { method: 'POST', path: '/sessions/:id/recover-claude' },
  // Restart a CLI started in a terminal session for its full state (capability terminal_cli_restart).
  'sessions.restartCli': { method: 'POST', path: '/sessions/:id/restart-cli' },
  // A terminal session's input (capability terminal_session): api/src/routes/terminal.ts.
  'terminal.input': { method: 'POST', path: '/sessions/:id/terminal/input' },
  // A new shell for a terminal session whose tmux ended (capability session_end).
  'terminal.reopen': { method: 'POST', path: '/sessions/:id/terminal/reopen' },
  // The conversations a terminal session's CLI may hold, and turning into the one picked (capability terminal_cli_manual).
  'terminal.conversations': { method: 'GET', path: '/sessions/:id/terminal/conversations' },
  'terminal.becomeConversation': { method: 'POST', path: '/sessions/:id/terminal/become-conversation' },
  // Every live stream on one connection (capability stream_mux, contract/streams.ts): api/src/streams/mux.ts.
  'streams.open': { method: 'GET', path: '/streams' },
  'streams.subscribe': { method: 'POST', path: '/streams/:connection' },
  'streams.unsubscribe': { method: 'DELETE', path: '/streams/:connection/:stream' },
} as const satisfies Record<string, Endpoint>;

export type EndpointName = keyof typeof ENDPOINTS;

// The parameters a path takes, by name: '/a/:id/b/:x' → { id: string; x: string }.
type ParamNames<P extends string> = P extends `${string}:${infer Name}/${infer Rest}`
  ? Name | ParamNames<`/${Rest}`>
  : P extends `${string}:${infer Name}` ? Name : never;
export type EndpointParams<N extends EndpointName> = { [K in ParamNames<(typeof ENDPOINTS)[N]['path']>]: string };

type ParamsArg<N extends EndpointName> = [ParamNames<(typeof ENDPOINTS)[N]['path']>] extends [never]
  ? [params?: Record<string, never>]
  : [params: EndpointParams<N>];

/** An endpoint's path under /api, its parameters filled in (each encoded). */
export function endpointPath<N extends EndpointName>(name: N, ...[params]: ParamsArg<N>): string {
  const values = (params ?? {}) as Record<string, string>;
  return ENDPOINTS[name].path.replace(/:(\w+)/g, (_match, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`endpointPath(${name}): no ${key}`);
    return encodeURIComponent(value);
  });
}

/** An endpoint's path within a router mounted at `mount` (as Express takes it). */
export function routePath(name: EndpointName, mount: string): string {
  const { path } = ENDPOINTS[name];
  if (path === mount) return '/';
  if (!path.startsWith(`${mount}/`)) throw new Error(`routePath(${name}): ${path} is not under ${mount}`);
  return path.slice(mount.length);
}
