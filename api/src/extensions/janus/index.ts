import type { HestiaModule, ModuleHost } from '../../module-host/types.js';
import { createJanusSource } from './source.js';

// Janus as a built-in module (ADR 0044, ADR 0070): more accounts per provider CLI, each in
// its own home, run as `janus run <name>`. Only this folder runs `janus`;
// taking it out (and its line in main.ts) leaves the CLIs' own accounts.
export function createJanusModule(host: ModuleHost): HestiaModule {
  return { id: 'janus', capabilities: [], routes: [], accountSources: [createJanusSource(host)] };
}
