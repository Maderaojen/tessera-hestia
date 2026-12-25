import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import type { ChildProcess, spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeviceLogins, readDevicePrompt } from '../../../src/extensions/provider-management/device-login.js';
const account = { id: 'janus:codex:work', provider: 'codex', name: 'work', source: 'janus' as const, home: '/unused', launch: ['/janus', 'run', 'work'], env: {}, unsetEnv: [] };
afterEach(() => vi.useRealTimers());
function setup() {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() }) as unknown as ChildProcess;
  const start = vi.fn(() => child);
  const succeeded = vi.fn();
  const flows = new DeviceLogins({ spawn: start as unknown as typeof spawn, succeeded, promptTimeoutMs: 30, loginTimeoutMs: 300 });
  return { flows, child, start, succeeded };
}
describe('device login lifecycle', () => {
  it('parses only the official device prompt', () => {
    expect(readDevicePrompt('\u001b[34mhttps://auth.openai.com/codex/device\u001b[0m\n ABCD-EFGH\n')).toEqual({ url: 'https://auth.openai.com/codex/device', code: 'ABCD-EFGH' });
    expect(readDevicePrompt('https://evil.test/codex/device\nABCD-EFGH')).toBeNull();
  });
  it('runs under the selected profile and never exposes output beyond the prompt', () => {
    const { flows, child, start, succeeded } = setup();
    const login = flows.start(account);
    expect(start.mock.calls[0].slice(0, 2)).toEqual(['/janus', ['run', 'work', 'login', '--device-auth']]);
    child.stdout!.emit('data', 'https://auth.openai.com/codex/device\nABCD-EFGH\nsecret-token');
    expect(flows.get(login.id).state).toBe('awaiting_browser');
    expect(JSON.stringify(flows.get(login.id))).not.toContain('secret-token');
    child.emit('exit', 0);
    expect(flows.get(login.id)).toMatchObject({ state: 'succeeded', code: null, url: null });
    expect(succeeded).toHaveBeenCalledExactlyOnceWith('janus:codex:work');
    flows.cancelAll();
  });
  it('blocks duplicate login and bounds waiting and retained results', () => {
    vi.useFakeTimers();
    const { flows } = setup(); const login = flows.start(account);
    expect(() => flows.start(account)).toThrow('login_in_progress');
    vi.advanceTimersByTime(31);
    expect(flows.get(login.id).state).toBe('failed');
    vi.advanceTimersByTime(60_001);
    expect(() => flows.get(login.id)).toThrow('not_found');
    flows.cancelAll();
  });
});
