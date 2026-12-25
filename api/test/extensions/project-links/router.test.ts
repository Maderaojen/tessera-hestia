import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectLinkSuggestion } from '../../../src/contract/projectLinks.js';
import { PROJECT_LINKS_MAX } from '../../../src/contract/projectLinks.js';
import { createProjectLinksRouter } from '../../../src/extensions/project-links/router.js';
import { projectLinksStore } from '../../../src/extensions/project-links/store.js';
import { sendError } from '../../../src/http/errors.js';

// A project's important links, against a
// throwaway file and a made-up set of projects and suggestions.

let root: string;
let file: string;
let found: ProjectLinkSuggestion[];
let ids: number;

function app() {
  return express().use(express.json()).use('/project-links', createProjectLinksRouter({
    store: projectLinksStore(file),
    projectExists: async (id) => id === 'p1' || id === 'inbox',
    suggestions: async () => found,
    http: { sendError },
    now: () => new Date('2026-11-13T08:00:00Z'),
    newId: () => `l${++ids}`,
  }));
}

const add = (server: express.Express, body: Record<string, unknown>) => request(server).post('/project-links/p1/links').send(body);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'hestia-project-links-'));
  file = path.join(root, 'project-links.json');
  found = [];
  ids = 0;
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('project links', () => {
  it('none at first; one added is listed and kept in its own versioned file', async () => {
    const server = app();
    expect((await request(server).get('/project-links/p1').expect(200)).body).toEqual({ version: 1, projectId: 'p1', links: [] });
    const created = (await add(server, { title: ' 發布網站 ', url: 'https://example.com/', note: '正式版' }).expect(201)).body;
    expect(created.link).toMatchObject({ id: 'l1', title: '發布網站', url: 'https://example.com/', note: '正式版', pinned: false });
    expect((await request(server).get('/project-links/p1').expect(200)).body.links.map((link: { id: string }) => link.id)).toEqual(['l1']);
    const stored = JSON.parse(await readFile(file, 'utf8'));
    expect(stored.version).toBe(1);
    expect(stored.projects.p1.links[0].url).toBe('https://example.com/');
  });

  it('the inbox has links too; an unknown project is 404', async () => {
    const server = app();
    await request(server).post('/project-links/inbox/links').send({ title: 'a', url: 'https://a.example/' }).expect(201);
    await request(server).get('/project-links/gone').expect(404);
    expect((await request(server).post('/project-links/gone/links').send({ title: 'a', url: 'https://a.example/' })).status).toBe(404);
  });

  it('refuses an address that is not http(s), with its own code', async () => {
    const server = app();
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'not a url', '', `https://x.example/${'a'.repeat(2100)}`]) {
      const res = await add(server, { title: 't', url });
      expect(res.status, url).toBe(400);
    }
    expect((await add(server, { title: 't', url: 'ftp://x.example/' })).body.code).toBe('project_link_invalid_url');
    expect((await add(server, { title: '', url: 'https://x.example/' })).body.code).toBe('invalid_request');
  });

  it('edits a link; pinning one moves it to the top, the others keep their order', async () => {
    const server = app();
    for (const title of ['a', 'b', 'c']) await add(server, { title, url: `https://${title}.example/` }).expect(201);
    const edited = (await request(server).patch('/project-links/p1/links/l2').send({ title: 'B', note: '' }).expect(200)).body.link;
    expect(edited).toMatchObject({ title: 'B', note: null });
    await request(server).patch('/project-links/p1/links/l3').send({ pinned: true }).expect(200);
    expect((await request(server).get('/project-links/p1')).body.links.map((link: { id: string }) => link.id)).toEqual(['l3', 'l1', 'l2']);
    await request(server).patch('/project-links/p1/links/nope').send({ title: 'x' }).expect(404);
    expect((await request(server).patch('/project-links/p1/links/l1').send({ url: 'mailto:a@b.c' })).body.code).toBe('project_link_invalid_url');
  });

  it('a delete answers where the link was, and adding it back there undoes it', async () => {
    const server = app();
    for (const title of ['a', 'b', 'c']) await add(server, { title, url: `https://${title}.example/` }).expect(201);
    const removed = (await request(server).delete('/project-links/p1/links/l2').expect(200)).body;
    expect(removed).toMatchObject({ link: { id: 'l2', title: 'b' }, position: 1 });
    await add(server, { title: removed.link.title, url: removed.link.url, position: removed.position }).expect(201);
    expect((await request(server).get('/project-links/p1')).body.links.map((link: { title: string }) => link.title)).toEqual(['a', 'b', 'c']);
    await request(server).delete('/project-links/p1/links/l2').expect(404);
  });

  it('reorders by ids; ids it does not know are skipped, ones left out follow', async () => {
    const server = app();
    for (const title of ['a', 'b', 'c']) await add(server, { title, url: `https://${title}.example/` }).expect(201);
    const listed = (await request(server).put('/project-links/p1/order').send({ ids: ['l3', 'x', 'l1'] }).expect(200)).body;
    expect(listed.links.map((link: { id: string }) => link.id)).toEqual(['l3', 'l1', 'l2']);
  });

  it(`keeps at most ${PROJECT_LINKS_MAX} links a project`, async () => {
    const server = app();
    for (let index = 0; index < PROJECT_LINKS_MAX; index += 1) await add(server, { title: `${index}`, url: `https://x.example/${index}` }).expect(201);
    expect((await add(server, { title: 'one more', url: 'https://x.example/more' })).body.code).toBe('project_links_full');
  });

  it('two adds at once both land', async () => {
    const server = app();
    await Promise.all([add(server, { title: 'a', url: 'https://a.example/' }), add(server, { title: 'b', url: 'https://b.example/' })]);
    expect((await request(server).get('/project-links/p1')).body.links).toHaveLength(2);
  });
});

describe('suggestions', () => {
  const repo: ProjectLinkSuggestion = { key: 'git:https://github.com/o/r', url: 'https://github.com/o/r', source: 'git', name: 'o/r' };
  const site: ProjectLinkSuggestion = { key: 'cloudflare:app.example.com', url: 'https://app.example.com/', source: 'cloudflare', name: 'app.example.com' };

  it('lists what the host found, never saving it', async () => {
    found = [repo, site];
    const server = app();
    expect((await request(server).get('/project-links/p1/suggestions').expect(200)).body).toEqual({ version: 1, suggestions: [repo, site], dismissed: [] });
    expect((await request(server).get('/project-links/p1')).body.links).toEqual([]);
  });

  it('leaves out one already a link (the same address), and one dismissed, remembered', async () => {
    found = [repo, site];
    const server = app();
    await add(server, { title: 'repo', url: 'https://github.com/o/r/' }).expect(201);
    await request(server).post('/project-links/p1/suggestions/dismissed').send({ key: site.key }).expect(200);
    const after = (await request(app()).get('/project-links/p1/suggestions')).body;
    expect(after.suggestions).toEqual([]);
    expect(after.dismissed).toEqual([site.key]);
  });

  it('a link added from a suggestion is not suggested again, even after it is deleted', async () => {
    found = [repo];
    const server = app();
    await add(server, { title: 'repo', url: repo.url, suggestion: repo.key }).expect(201);
    await request(server).delete('/project-links/p1/links/l1').expect(200);
    expect((await request(server).get('/project-links/p1/suggestions')).body.suggestions).toEqual([]);
  });

  it('a source that fails suggests nothing, and the list still answers', async () => {
    const server = express().use(express.json()).use('/project-links', createProjectLinksRouter({
      store: projectLinksStore(file), projectExists: async () => true, suggestions: async () => { throw new Error('boom'); }, http: { sendError },
    }));
    expect((await request(server).get('/project-links/p1/suggestions').expect(200)).body.suggestions).toEqual([]);
  });
});
