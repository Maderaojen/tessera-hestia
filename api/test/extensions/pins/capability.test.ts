import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { issueSessionToken } from '../../../src/auth/index.js';
import { createPinsModule } from '../../../src/extensions/pins/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { apiMeta } from '../../../src/routes/meta.js';
import { createApp } from '../../../src/server.js';

// Pins as a module (ADR 0128, ADR 0044): its capability and routes come and
// go with it; without it the app keeps pins on each device.
describe('pins as a module', () => {
  // Made once: a module registers its owner of paths with the host's one relocation.
  const module = createPinsModule(createModuleHost());
  it('declares pins only while loaded', () => {
    expect(apiMeta([module]).capabilities).toContain('pins');
    expect(apiMeta().capabilities).not.toContain('pins');
  });

  it('has no /api/pins without the module, and needs a login with it', async () => {
    const token = issueSessionToken();
    expect((await request(createApp()).get('/api/pins').set('Authorization', `Bearer ${token}`)).status).toBe(404);
    const app = createApp({ modules: [module] });
    expect((await request(app).get('/api/pins')).status).toBe(401);
    expect((await request(app).get('/api/pins').set('Authorization', `Bearer ${token}`)).status).toBe(200);
  });
});
