import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { issueSessionToken } from '../../../src/auth/index.js';
import { createSessionColorsModule } from '../../../src/extensions/session-colors/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { apiMeta } from '../../../src/routes/meta.js';
import { createApp } from '../../../src/server.js';

// Session colours as a module (ADR 0044): its capability and routes come
// and go with it; an app asks for the capability before offering colours.
describe('session colours as a module', () => {
  it('declares session_colors only while loaded', () => {
    expect(apiMeta([createSessionColorsModule(createModuleHost())]).capabilities).toContain('session_colors');
    expect(apiMeta().capabilities).not.toContain('session_colors');
  });

  it('has no /api/session-colors without the module, and needs a login with it', async () => {
    const token = issueSessionToken();
    expect((await request(createApp()).get('/api/session-colors').set('Authorization', `Bearer ${token}`)).status).toBe(404);
    const app = createApp({ modules: [createSessionColorsModule(createModuleHost())] });
    expect((await request(app).get('/api/session-colors')).status).toBe(401);
    expect((await request(app).get('/api/session-colors').set('Authorization', `Bearer ${token}`)).status).toBe(200);
  });
});
