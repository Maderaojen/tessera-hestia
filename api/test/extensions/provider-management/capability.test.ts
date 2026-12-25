import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { issueSessionToken } from '../../../src/auth/index.js';
import { createProviderManagementModule } from '../../../src/extensions/provider-management/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { apiMeta } from '../../../src/routes/meta.js';
import { createApp } from '../../../src/server.js';

afterEach(() => vi.unstubAllEnvs());

describe('account management as a module', () => {
  it('can be left out without removing native launch options', () => {
    const enabled = apiMeta([createProviderManagementModule(createModuleHost())]);
    expect(enabled.capabilities).toContain('provider_management');
    const disabled = apiMeta();
    expect(disabled.capabilities).not.toContain('provider_management');
    expect(disabled.nativeLaunchOptions).toEqual(enabled.nativeLaunchOptions);
    expect(disabled.capabilities).toContain('account_login');
  });

  it('has no /api/providers without the module', async () => {
    const token = issueSessionToken();
    const without = await request(createApp()).get('/api/providers').set('Authorization', `Bearer ${token}`);
    expect(without.status).toBe(404);
    const withModule = await request(createApp({ modules: [createProviderManagementModule(createModuleHost())] })).get('/api/providers').set('Authorization', `Bearer ${token}`);
    expect(withModule.status).not.toBe(404);
  });
});
