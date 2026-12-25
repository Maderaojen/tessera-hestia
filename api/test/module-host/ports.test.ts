import type { Request } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({ value: { profileId: null as string | null, model: null as string | null, effort: null as string | null } }));
vi.mock('../../src/assist/settings.js', () => ({ assist: { getSettings: vi.fn(async () => settings.value) } }));
const profiles = vi.hoisted(() => ({ cliProcessorProfile: vi.fn(), accountLimit: vi.fn(async () => null) }));
vi.mock('../../src/processors/cli/profiles.js', () => profiles);

const { createModuleHost } = await import('../../src/module-host/ports.js');
const { inLocale } = await import('../../src/i18n/index.js');
const { MODULE_HOST_VERSION } = await import('../../src/module-host/types.js');

afterEach(() => {
  vi.clearAllMocks();
  settings.value = { profileId: null, model: null, effort: null };
});

const CLI = { runnerDir: '/tmp/runner', timeoutMs: 1_000, logTag: 'example', tmpPrefix: 'hestia-example-' };

describe('module host', () => {
  it('runs the CLI processor on the AI-assist account and model (ADR 0066 §1)', async () => {
    const host = createModuleHost();
    expect(await host.processors.cli(CLI)).toEqual({ unavailable: 'no_profile' });
    settings.value = { profileId: 'native:codex', model: 'gpt-6-luna', effort: 'low' };
    profiles.cliProcessorProfile.mockResolvedValue({ profile: { label: 'Codex (原生)' }, driver: {}, snapshot: {} });
    const choice = await host.processors.cli(CLI);
    if (!('processor' in choice)) throw new Error('expected a processor');
    expect(choice.model).toBe('gpt-6-luna');
    expect(await choice.processor.availability()).toEqual({ available: true, label: 'Codex (原生)', limited: null });
    expect(profiles.cliProcessorProfile).toHaveBeenCalledWith('native:codex');
  });

  it('tells a module the language of the request, else the host\'s', () => {
    const host = createModuleHost();
    expect(host.locale()).toBe('zh-TW');
    expect(inLocale('en-US', () => host.locale())).toBe('en-US');
  });

  it('tells a tool-token request from a login, and finds no session without a tmux name (version 2)', async () => {
    const host = createModuleHost();
    const request = { headers: {}, get: () => undefined, socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
    expect(host.version).toBe(MODULE_HOST_VERSION);
    expect(host.auth.isLogin(request)).toBe(false);
    expect(await host.sessions.identify(request)).toBeNull();
  });

  it('finds no identity, turn or activity for a session that isn\'t there (version 3)', async () => {
    const host = createModuleHost();
    expect(await host.sessions.identity('no-such-session')).toBeNull();
    expect(await host.sessions.turnActivity('no-such-session', 'c1', 0)).toBeNull();
    // Nothing is started for a session that isn't there (2026-11-10).
    expect(await host.sessions.send('no-such-session', '我的回答')).toEqual({ status: 'not_running', message: 'not found' });
    const off = host.sessions.onTurnEnded(() => {});
    expect(typeof off).toBe('function');
    off();
  });

  it('lets only a login through, and hands out pairing codes a module can follow (version 4)', async () => {
    const host = createModuleHost();
    const request = { headers: {}, get: () => undefined, socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
    const res = { status: vi.fn(() => res), json: vi.fn(() => res) };
    const next = vi.fn();
    host.auth.requireLogin(request, res as never, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(host.auth.account(request)).toBeNull();
    expect(host.auth.bearerToken(request)).toBeNull();
    expect(await host.sessions.recorded('no-such-session')).toBe(false);
    const code = host.pairing.issue();
    expect(host.pairing.status(code)).toMatchObject({ status: 'pending' });
    expect(host.pairing.cancel(code)).toBe(true);
    expect(host.pairing.status(code)).toEqual({ status: 'expired' });
    expect(host.pairing.backendUrl('https://example.com/api/')).toBe('https://example.com');
  });

  it('knows the inbox and not a missing project', async () => {
    const host = createModuleHost();
    expect(await host.projects.exists('inbox')).toBe(true);
    expect(await host.projects.exists('no-such-project')).toBe(false);
    expect(await host.projects.ofFolder?.('/no/such/folder/anywhere')).toBeNull();
  });
});
