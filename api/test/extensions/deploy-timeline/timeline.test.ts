import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { issueSessionToken } from '../../../src/auth/index.js';
import { createDeployTimelineModule } from '../../../src/extensions/deploy-timeline/index.js';
import { parseDeployLog } from '../../../src/contract/deployLog.js';
import { buildTimeline, type TimelineDeps } from '../../../src/extensions/deploy-timeline/timeline.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { stubModuleHost } from '../../support/module-host.js';
import { apiMeta } from '../../../src/routes/meta.js';
import { createApp } from '../../../src/server.js';

const SAMPLE = fileURLToPath(new URL('../../fixtures/deploy-log/deploys.v1.jsonl', import.meta.url));
const pr = (number: number, commit: string) => ({ number, branch: `ticket/t${number}-x`, title: `PR ${number}`, commit, mergedAt: '2026-11-23T00:00:00Z' });

async function deps(extra: Partial<TimelineDeps> = {}): Promise<TimelineDeps> {
  const { lines } = parseDeployLog(await readFile(SAMPLE, 'utf8'));
  return {
    project: 'hestia-dev',
    log: async () => ({ lines, skipped: 0 }),
    dir: async () => '/repo',
    // Each deploy brings one pull request, named by its first 4 hex; after the live commit, #99.
    merges: async (_dir, _from, to) => (to === 'origin/main' ? [pr(99, 'ffff'), pr(0xf6, 'f6a7')] : [pr(parseInt(to.slice(0, 2), 16), to)]),
    ticketsOf: async ({ number }) => [{ id: `t${number}`, title: `Ticket ${number}`, project: 'p', session: number === 99 ? 's1' : null }],
    ...extra,
  };
}

describe('the deploy timeline', () => {
  it('each deploy with its pull requests and tickets; the one up now; the queue less what a later deploy carries', async () => {
    const report = await buildTimeline(await deps());
    expect(report.unread).toBeNull();
    expect(report.host).toBe('quasar');
    expect(report.deploys[0]).toMatchObject({ result: 'broken', step: 'health' });
    expect(report.deploys[0]!.pullRequests[0]!.tickets[0]!.id).toBe(`t${0xf6}`);
    // Up now: the newest deploy that left its commit up (the broken one put back the one before).
    expect(report.live?.commit.startsWith('e5f6a7b')).toBe(true);
    // #246 (f6) is in the failed deploy (that says where it is), #99 waits.
    expect(report.queued.map((each) => each.number)).toEqual([99]);
    expect(report.queued[0]!.tickets[0]).toMatchObject({ id: 't99', session: 's1' });
  });

  it('a pull request no ticket carried has its commits and its page; one with tickets has neither', async () => {
    const report = await buildTimeline(await deps({
      ticketsOf: async ({ number }) => (number === 99 ? [] : [{ id: `t${number}`, title: 'T', project: 'p', session: null }]),
      mergeCommits: async () => ({ commits: [{ sha: 'abc1234', subject: 'fix: a thing' }], more: 3 }),
      remoteOf: async () => 'https://github.com/o/r',
    }));
    expect(report.queued[0]).toMatchObject({ number: 99, tickets: [], commits: [{ sha: 'abc1234', subject: 'fix: a thing' }], moreCommits: 3, url: 'https://github.com/o/r/pull/99' });
    const carried = report.deploys[0]!.pullRequests[0]!;
    expect(carried.commits).toBeUndefined();
    expect(carried.url).toBeUndefined();
  });

  it("each pull request's stages when the source knows its work; none by default; the tickets' words, phase and number passed on", async () => {
    const plain = await buildTimeline(await deps());
    expect(plain.queued[0]!.stages).toBeUndefined();
    const asked: string[][] = [];
    const report = await buildTimeline(await deps({
      remoteOf: async () => 'https://github.com/o/r.git',
      stages: async (works) => { asked.push([...works]); return [{ v: 1, work: 'o/r#99', tickets: [], stages: [{ stage: 'e2e', state: 'running', host: 'quasar', eta: 1 }] }]; },
      ticketsOf: async ({ number }) => [{ id: `t${number}`, title: 'T', project: 'p', session: 's', quote: '原話', state: 'doing', sessionNo: 89 }],
    }));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('o/r#99');
    expect(report.queued[0]!.stages?.stages).toEqual([{ stage: 'e2e', state: 'running', host: 'quasar', eta: 1 }]);
    expect(report.queued[0]!.tickets[0]).toMatchObject({ quote: '原話', state: 'doing', sessionNo: 89 });
    expect(report.deploys[0]!.pullRequests[0]!.stages).toBeUndefined();
  });

  it("says why there's no timeline when the log can't be read", async () => {
    const report = await buildTimeline(await deps({ log: async () => ({ unread: 'missing' }) }));
    expect(report).toMatchObject({ unread: 'missing', deploys: [], queued: [], live: null });
  });

  it('the previews said 沒問題 not merged yet are planned, oldest first; merged ones are not', async () => {
    const report = await buildTimeline(await deps({
      seen: async () => [
        { id: 'a', label: 'A', seenAt: '2026-11-23T07:00:00Z', tickets: ['ta'] },
        { id: 'b', label: 'B', seenAt: '2026-11-23T07:05:00Z', tickets: ['t99'] },
      ],
      about: async (ids) => ids.map((id) => ({ id, title: `About ${id}`, project: 'p', session: 's2' })),
    }));
    expect(report.planned).toEqual([{ id: 'a', label: 'A', seenAt: '2026-11-23T07:00:00Z', tickets: [{ id: 'ta', title: 'About ta', project: 'p', session: 's2' }] }]);
  });

  it('whether the running web files are the live ones, older, newer or unknown', async () => {
    const contains = async (_dir: string, ref: string, commit: string) => ref.startsWith('e5f6') && commit === 'aaaaaaa';
    const d = await deps({ contains });
    expect((await buildTimeline(d, 'e5f6a7b')).running).toEqual({ commit: 'e5f6a7b', state: 'current' });
    expect((await buildTimeline(d, 'aaaaaaa')).running?.state).toBe('older');
    expect((await buildTimeline(d, 'bbbbbbb')).running?.state).toBe('unknown');
    expect((await buildTimeline(d, 'not-a-sha')).running).toBeUndefined();
  });
});

describe('the deploy timeline as a module', () => {
  it('declares deploy_timeline only while loaded, and needs a login', async () => {
    const host = createModuleHost();
    expect(apiMeta([createDeployTimelineModule(host)]).capabilities).toContain('deploy_timeline');
    expect(apiMeta().capabilities).not.toContain('deploy_timeline');
    const app = createApp({ modules: [createDeployTimelineModule(host, { name: 'none-here', log: async () => ({ unread: 'missing' as const }), stages: async () => [] })] });
    expect((await request(app).get('/api/deploy-timeline')).status).toBe(401);
    const answer = await request(app).get('/api/deploy-timeline').set('Authorization', `Bearer ${issueSessionToken()}`);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ version: 1, project: 'none-here', unread: 'missing', deploys: [] });
  });

  it("reads the log and the checkout through the host's deploys port", async () => {
    const { lines } = parseDeployLog(await readFile(SAMPLE, 'utf8'));
    const asked: string[] = [];
    const host = stubModuleHost({
      deploys: {
        live: async () => null,
        log: async (name) => { asked.push(`log:${name}`); return { lines, skipped: 0 }; },
        dir: async (name) => { asked.push(`dir:${name}`); return null; },
      },
    });
    const app = createApp({ modules: [createDeployTimelineModule(host, { name: 'hestia-dev', stages: async () => [] })] });
    const answer = await request(app).get('/api/deploy-timeline').set('Authorization', `Bearer ${issueSessionToken()}`);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ project: 'hestia-dev', unread: null, host: 'quasar' });
    expect(answer.body.deploys.length).toBeGreaterThan(0);
    expect(asked).toEqual(['log:hestia-dev', 'dir:hestia-dev']);
  });

  it("reads the project the host's deploys port names, when not given one", async () => {
    const asked: string[] = [];
    const host = stubModuleHost({
      deploys: {
        live: async () => null,
        name: 'hestia-dev',
        log: async (name) => { asked.push(`log:${name}`); return { lines: [], skipped: 0 }; },
        dir: async (name) => { asked.push(`dir:${name}`); return null; },
      },
    });
    const app = createApp({ modules: [createDeployTimelineModule(host, { stages: async () => [] })] });
    const answer = await request(app).get('/api/deploy-timeline').set('Authorization', `Bearer ${issueSessionToken()}`);
    expect(answer.body).toMatchObject({ project: 'hestia-dev', unread: null });
    expect(asked).toEqual(['log:hestia-dev', 'dir:hestia-dev']);
  });

  it('shows no log on a host without the deploys port', async () => {
    const app = createApp({ modules: [createDeployTimelineModule(stubModuleHost(), { name: 'x', stages: async () => [] })] });
    const answer = await request(app).get('/api/deploy-timeline').set('Authorization', `Bearer ${issueSessionToken()}`);
    expect(answer.body).toMatchObject({ project: 'x', unread: 'missing', deploys: [] });
  });
});
