import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { issueSessionToken } from '../../../src/auth/index.js';
import { createProjectLinksModule } from '../../../src/extensions/project-links/index.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { apiMeta } from '../../../src/routes/meta.js';
import { createApp } from '../../../src/server.js';
import { stubModuleHost } from '../../support/module-host.js';

// 重要連結 as a module (ADR 0070): its capability and routes come and go
// with it; an app asks for the capability before offering links.
describe('project links as a module', () => {
  it('declares project_links only while loaded', () => {
    expect(apiMeta([createProjectLinksModule(createModuleHost())]).capabilities).toContain('project_links');
    expect(apiMeta().capabilities).not.toContain('project_links');
  });

  it('has no /api/project-links without the module, and needs a login with it', async () => {
    const token = issueSessionToken();
    expect((await request(createApp()).get('/api/project-links/inbox').set('Authorization', `Bearer ${token}`)).status).toBe(404);
    const app = createApp({ modules: [createProjectLinksModule(createModuleHost())] });
    expect((await request(app).get('/api/project-links/inbox')).status).toBe(401);
    expect((await request(app).get('/api/project-links/inbox').set('Authorization', `Bearer ${token}`)).status).toBe(200);
  });

  it('suggests from the project\'s folders through the host, and skips a file on the reading list', async () => {
    const read: string[] = [];
    const host = stubModuleHost({
      projects: { exists: async () => true, folders: async () => ['/work/app'] },
      git: { remotes: async () => [{ name: 'origin', url: 'git@github-work:o/r.git' }] },
      files: { deniedTier: async (file: string) => { read.push(file); return 'always' as const; } },
    });
    const token = issueSessionToken();
    const app = createApp({ modules: [createProjectLinksModule(host, { sideloadSite: 'https://site.example/' })] });
    const res = await request(app).get('/api/project-links/p1/suggestions').set('Authorization', `Bearer ${token}`).expect(200);
    expect(res.body.suggestions.map((s: { url: string }) => s.url)).toEqual(['https://github.com/o/r']);
    expect(read).toEqual(['/work/app/package.json', '/work/app/sideload.json', '/work/app/cloudflare.json']);
  });
});
