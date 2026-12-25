import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ProviderDeviceLogin } from '../../contract/providers.js';
import type { ModuleLoginAccount } from '../../module-host/types.js';
import { ProviderError } from './service.js';

/** Parses the official Codex device prompt, never tokens or arbitrary links. */
export function readDevicePrompt(output: string): { url: string; code: string } | null {
  // eslint-disable-next-line no-control-regex
  const clean = output.replace(/\x1b\[[0-9;]*m/g, '');
  const url = clean.match(/https:\/\/auth\.openai\.com\/codex\/device\b/)?.[0];
  const code = clean.split(/\r?\n/).map((line) => line.trim()).find((line) => /^(?:[A-Z0-9]{4}-[A-Z0-9]{4,5}|[A-Z0-9]{8,9})$/.test(line));
  return url && code ? { url, code } : null;
}
type Flow = { accountId: string; value: ProviderDeviceLogin; child: ChildProcess; timer: ReturnType<typeof setTimeout>; output: string };
export class DeviceLogins {
  private readonly flows = new Map<string, Flow>();
  constructor(private readonly deps: {
    spawn: typeof spawn; succeeded(accountId: string): void; promptTimeoutMs: number; loginTimeoutMs: number;
  }) {}
  start(account: ModuleLoginAccount): ProviderDeviceLogin {
    if (account.provider !== 'codex') throw new ProviderError('unsupported_provider');
    if ([...this.flows.values()].some((f) => f.accountId === account.id && ['starting', 'awaiting_browser'].includes(f.value.state))) throw new ProviderError('login_in_progress', 409);
    if (this.flows.size >= 16) throw new ProviderError('operation_busy', 409);
    const argv = [...account.launch, 'login', '--device-auth'];
    const child = this.deps.spawn(argv[0], argv.slice(1), { env: account.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const id = randomUUID();
    const flow: Flow = { accountId: account.id, value: { id, state: 'starting', url: null, code: null }, child, output: '',
      timer: setTimeout(() => this.finish(id, false), this.deps.promptTimeoutMs) };
    flow.timer.unref?.();
    this.flows.set(id, flow);
    const read = (chunk: string) => {
      if (flow.value.state !== 'starting') return;
      flow.output = (flow.output + chunk).slice(-64 * 1024);
      const prompt = readDevicePrompt(flow.output);
      if (prompt) {
        flow.value = { id, state: 'awaiting_browser', ...prompt };
        flow.output = '';
        clearTimeout(flow.timer);
        flow.timer = setTimeout(() => this.finish(id, false), this.deps.loginTimeoutMs);
        flow.timer.unref?.();
      }
    };
    child.stdout?.setEncoding('utf8'); child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', read); child.stderr?.on('data', read);
    child.on('error', () => this.finish(id, false));
    child.on('exit', (code) => this.finish(id, code === 0));
    return { ...flow.value };
  }
  get(id: string): ProviderDeviceLogin {
    const flow = this.flows.get(id);
    if (!flow) throw new ProviderError('not_found', 404);
    return { ...flow.value };
  }
  private kill(flow: Flow): void {
    if (flow.child.pid) { try { process.kill(-flow.child.pid, 'SIGTERM'); } catch { flow.child.kill(); } }
  }
  private finish(id: string, success: boolean): void {
    const flow = this.flows.get(id);
    if (!flow || ['succeeded', 'failed'].includes(flow.value.state)) return;
    clearTimeout(flow.timer);
    flow.value = { id, state: success ? 'succeeded' : 'failed', url: null, code: null };
    flow.output = '';
    this.kill(flow);
    flow.timer = setTimeout(() => this.flows.delete(id), 60_000);
    flow.timer.unref?.();
    if (success) this.deps.succeeded(flow.accountId);
  }
  cancel(id: string): void {
    const flow = this.flows.get(id);
    if (!flow) return;
    this.flows.delete(id);
    clearTimeout(flow.timer);
    this.kill(flow);
  }
  cancelAll(): void { for (const id of this.flows.keys()) this.cancel(id); }
}
export function createDeviceLogins(succeeded: (accountId: string) => void): DeviceLogins {
  return new DeviceLogins({ spawn, succeeded, promptTimeoutMs: 30_000, loginTimeoutMs: 15 * 60_000 });
}
