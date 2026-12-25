import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { issueSessionToken } from '../../../src/auth/index.js';
import { publishRecap } from '../../../src/extensions/recap/events.js';
import { createRecapModule } from '../../../src/extensions/recap/index.js';
import { createRecapStore } from '../../../src/extensions/recap/store.js';
import { moduleDialogue } from '../../../src/module-host/conversations.js';
import { addConversationRecaps } from '../../../src/module-host/conversation-recaps.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import type { ModuleStreamEvent } from '../../../src/module-host/types.js';
import { apiMeta } from '../../../src/routes/meta.js';
import { createApp } from '../../../src/server.js';

// The conversation recap as a built-in module (ADR 0044,
// docs/specs/conversation-recap.md 「模組與接點」): its capability, routes,
// stream events and recap files come and go with it; without it nothing
// else changes (the core's own tests run without it: routes/meta,
// routes/events, upstream/view).
const owner = { sessionId: 's1', tmuxName: 'hestia-s1', projectId: 'p1', conversationId: 'c1', provider: 'claude' as const };
const module = createRecapModule(createModuleHost())!;
let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  vi.restoreAllMocks();
});

describe('recap as a module', () => {
  it('declares recap only while loaded', () => {
    expect(module.id).toBe('recap');
    expect(apiMeta([module]).capabilities).toContain('recap');
    expect(apiMeta().capabilities).not.toContain('recap');
  });

  // It reaches the core only through the host's ports; a host without them doesn't load it.
  it('is not made on a host without the ports it needs', () => {
    const host = { ...createModuleHost(), conversations: undefined };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(createRecapModule(host)).toBeNull();
  });

  it('has no /api/recap without the module, and needs a login with it', async () => {
    const token = issueSessionToken();
    expect((await request(createApp()).get('/api/recap/settings').set('Authorization', `Bearer ${token}`)).status).toBe(404);
    const app = createApp({ modules: [module] });
    expect((await request(app).get('/api/recap/settings')).status).toBe(401);
    const settings = await request(app).get('/api/recap/settings').set('Authorization', `Bearer ${token}`);
    expect(settings.status).toBe(200);
    expect(settings.body).toMatchObject({ enabled: false });
  });

  it('adds its `recap` events to the streams that ask for them', () => {
    const kinds = module.streamEvents ?? [];
    expect(kinds.map((kind) => kind.include)).toEqual(['recap']);
    const heard: ModuleStreamEvent[] = [];
    const stop = kinds[0]!.observe((event) => heard.push(event));
    const event = { type: 'recap' as const, sessionId: 's1', conversationId: 'c1', state: 'running' as const, coveredTurns: 0, totalTurns: 3, updatedAt: null };
    publishRecap(event);
    stop();
    publishRecap(event);
    expect(heard).toEqual([event]);
  });

  // The recap files already on disk keep their place and format: the
  // module points the core at them as they are.
  it('tells the core where a conversation\'s recap is, once one is written', async () => {
    const answers = module.conversationRecaps!;
    expect(await answers.file(owner)).toBeNull();
    const file = createRecapStore(moduleDialogue).filePath(owner);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{}');
    expect(await answers.file(owner)).toBe(file);
    // As the core reads it (module-host/conversation-recaps.ts).
    cleanups.push(addConversationRecaps(answers));
    const { conversationRecapFile } = await import('../../../src/module-host/conversation-recaps.js');
    expect(await conversationRecapFile(owner)).toBe(file);
  });
});
