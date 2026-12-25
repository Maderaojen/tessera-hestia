import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SEND_EVENTS, SEND_STAGES } from '../../src/contract/send-stages.js';
import { SEND_TRANSITIONS } from '../../src/sync/sendLifecycle.js';

// The spec and the code say the same flow:
// its stage table lists the contract's stages, its transition table the
// code's transitions — neither drifts from the other unnoticed.
// The public copy of the backend has no docs/specs: nothing to hold there.
const SPEC = path.join(import.meta.dirname, '..', '..', '..', 'docs', 'specs', 'message-life.md');
const spec = existsSync(SPEC) ? readFileSync(SPEC, 'utf8') : '';

function section(title: string): string {
  const start = spec.indexOf(`### ${title}`);
  expect(start, title).toBeGreaterThanOrEqual(0);
  const end = spec.indexOf('\n### ', start + 1);
  return spec.slice(start, end < 0 ? undefined : end);
}

// The first cell of each table row in a section, as `code` names.
function firstCells(text: string): string[] {
  return text.split('\n').filter((line) => line.startsWith('| `')).map((line) => line.split('|')[1]!.trim().replace(/`/g, ''));
}

describe.skipIf(!spec)('the message-life spec and the code', () => {
  it('lists the same stages', () => {
    expect(firstCells(section('階段')).sort()).toEqual([...SEND_STAGES].sort());
  });

  it('lists every transition the code has, and no other', () => {
    const rows = section('轉換').split('\n').filter((line) => line.startsWith('| ') && !line.startsWith('| 從') && !line.startsWith('|---'));
    const listed = new Set<string>();
    for (const row of rows) {
      const [from, event, to] = row.split('|').slice(1, 4).map((cell) => cell.trim());
      const froms = [...from!.matchAll(/`([a-z_]+)`/g)].map((match) => match[1]!);
      if (from!.includes('（新的）')) froms.push('null');
      const name = event!.match(/`([a-z_]+)`/)![1]!;
      const target = to!.match(/`([a-z_]+)`/)?.[1] ?? 'null';
      for (const source of froms) listed.add(`${source} -${name}-> ${target}`);
    }
    const coded = new Set(SEND_TRANSITIONS.map((transition) => `${transition.from ?? 'null'} -${transition.event}-> ${transition.to ?? 'null'}`));
    expect([...listed].sort()).toEqual([...coded].sort());
    expect(new Set(SEND_TRANSITIONS.map((transition) => transition.event))).toEqual(new Set(SEND_EVENTS));
  });
});
