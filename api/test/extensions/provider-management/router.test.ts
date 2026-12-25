import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requireLogin } from '../../../src/routes/login-guard.js';
import * as auth from '../../../src/auth/index.js';
import { createProviderRouter } from '../../../src/extensions/provider-management/router.js';
import { createProviderService } from '../../../src/extensions/provider-management/service.js';
import { createDeviceLogins } from '../../../src/extensions/provider-management/device-login.js';
import { sendError } from '../../../src/http/errors.js';

afterEach(() => vi.restoreAllMocks());
describe('provider HTTP boundary', () => {
  function app(loggedIn: boolean) {
    vi.spyOn(auth, 'sessionAccountForRequest').mockReturnValue(loggedIn ? { username: 'me', localOnly: false } : null);
    const create = vi.fn();
    const source = { id: 'extra', list: async () => ({ accounts: [], available: true, problem: null }), command: async () => null, manage: { status: async () => ({ state: 'ready' as const, version: '0.2.0', canEnable: true }), create } };
    const service = createProviderService({ native: async () => [], accounts: async () => ({ accounts: [], problems: [] }), manageable: () => [source], profileOf: () => { throw new Error('unused'); }, providers: [{ id: 'claude', label: 'Claude' }], changed: async () => undefined, sourceErrorOf: () => null });
    const server = express().use(express.json()).use('/providers', createProviderRouter({ requireLogin, service, logins: createDeviceLogins(() => undefined), accounts: async () => [], http: { sendError } }));
    return { server, create };
  }
  it('requires a user login even when the outer API allows a tool token', async () => {
    const { server, create } = app(false);
    for (const endpoint of ['/profiles', '/install', '/profiles/x/device-login']) {
      expect((await request(server).post('/providers' + endpoint).send({})).status).toBe(403);
    }
    expect((await request(server).get('/providers')).status).toBe(403);
    expect(create).not.toHaveBeenCalled();
  });
  it('rejects filesystem/command injection before asking the source', async () => {
    const { server, create } = app(true);
    const result = await request(server).post('/providers/profiles').send({ provider: 'claude', name: 'work', command: 'work', label: 'Work', home: '/anything' });
    expect(result.status).toBe(400);
    expect(result.body.params.reason).toBe('invalid_request');
    expect(create).not.toHaveBeenCalled();
  });
});
