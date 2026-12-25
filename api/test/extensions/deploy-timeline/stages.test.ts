import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readWorkStages, readWorkStagesFile } from '../../../src/contract/workStages.js';
import { fileWorkStages, NO_WORK_STAGES, readStagesOf } from '../../../src/extensions/deploy-timeline/stages.js';
import { githubRepo } from '../../../src/contract/forgePages.js';

// How far each work has gone (dev-platform docs/specs/work-stages.md): the
// sample is that spec's example as written, so a change of shape there
// shows here.
const SAMPLE = fileURLToPath(new URL('../../fixtures/work-stages/work.v1.json', import.meta.url));
const sample = async () => JSON.parse(await readFile(SAMPLE, 'utf8')) as Record<string, unknown>;

describe("a work's stages", () => {
  it("reads dev-platform's sample as it is", async () => {
    const work = readWorkStages(await sample());
    expect(work).toMatchObject({ v: 1, work: 'Maderaojen/tessera-hestia-dev#215', deploy: { state: 'pending', eta: 1795414200 } });
    expect(work?.stages.map((stage) => [stage.stage, stage.state])).toEqual([['change', 'pass'], ['premerge', 'running'], ['e2e', 'waiting']]);
    expect(work?.stages[1]).toEqual({ stage: 'premerge', state: 'running', host: 'quasar', lane: 'slow', started: 1795413300, eta: 1795414020, parts: 2, done: 1 });
    expect(work?.tickets[0]).toMatchObject({ session: '#89', state: 'working' });
  });

  it('ignores fields and stages it does not know, and anything not version 1', async () => {
    const raw = await sample();
    const work = readWorkStages({ ...raw, later: true, stages: [...(raw.stages as unknown[]), { stage: 'canary', state: 'pass' }, { stage: 'e2e', state: 'pass' }, { stage: 'change', state: 'odd' }] });
    expect(work?.stages.map((stage) => stage.stage)).toEqual(['change', 'premerge', 'e2e']);
    expect(work?.stages[2]!.state).toBe('waiting');
    expect(work).not.toHaveProperty('later');
    expect(readWorkStages({ ...raw, v: 2 })).toBeNull();
    expect(readWorkStages('nope')).toBeNull();
  });

  it("reads the old name of the third stage (`tap`) as `e2e`", async () => {
    const raw = await sample();
    expect(readWorkStages({ ...raw, stages: [{ stage: 'tap', state: 'pass' }] })?.stages).toEqual([{ stage: 'e2e', state: 'pass' }]);
  });

  it("reads dev-platform's file of every work (a sample of quasar's, as written): the version once for the file", async () => {
    const file = fileURLToPath(new URL('../../fixtures/work-stages/works.v1.json', import.meta.url));
    const works = await fileWorkStages(file)([]);
    expect(works.length).toBe(2);
    expect((works[0] as { stages: unknown[] }).stages).toHaveLength(4);
    expect(readWorkStagesFile({ v: 2, works: [{ work: 'o/r#1', stages: [] }] })).toEqual([]);
    expect(await fileWorkStages('/nowhere/works.json')([])).toEqual([]);
  });

  it('by default there is nothing to read: no stages, nothing broken', async () => {
    expect((await readStagesOf(NO_WORK_STAGES, ['o/r#1'])).size).toBe(0);
    expect((await readStagesOf(async () => { throw new Error('down'); }, ['o/r#1'])).size).toBe(0);
    // Only the works asked for.
    const found = await readStagesOf(async () => [await sample(), { ...(await sample()), work: 'o/r#9' }], ['Maderaojen/tessera-hestia-dev#215']);
    expect([...found.keys()]).toEqual(['Maderaojen/tessera-hestia-dev#215']);
  });

  it("names a work by the checkout's GitHub repo", () => {
    expect(githubRepo('git@github-me:Maderaojen/tessera-hestia-dev.git')).toBe('Maderaojen/tessera-hestia-dev');
    expect(githubRepo('/srv/repo.git')).toBeNull();
  });
});
