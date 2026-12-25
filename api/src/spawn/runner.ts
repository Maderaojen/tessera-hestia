import type { JsonFileStore } from '@maderaojen/json-file-store';
import { oneAtATime } from '../contract/oneAtATime.js';
import { relocateSpawnRecord, type SpawnWorkspace } from '../contract/workspace.js';
import { hostScheduler, type ScheduleHandle, type Scheduler } from '../schedule/index.js';

// What keeps a delegation's and a branch line's records moving: one file of
// them, every open one stepped on the host's schedule and right after a
// change, each step and API action one at a time. What a step does is the
// engine's.

export type SpawnRecord = { id: string; workspace: SpawnWorkspace; briefFile: string; folder?: string | null };

export type SpawnRunner = {
  /** Runs on the host's schedule (ADR 0113); `schedule` is the tests'. */
  start(schedule?: Pick<Scheduler, 'every'>): void;
  stop(): void;
  /** Every record not over, moved one step on. */
  advance(): Promise<void>;
  /** Right after a change, rather than on the next tick, while running. */
  kick(): void;
  /** In turn with the steps: they all read, change and write one file. */
  serial<T>(work: () => Promise<T>): Promise<T>;
  /** A folder moved or renamed (relocation/, ADR 0102): the records' folders in it put where `map` says; how many change (`write` false only counts). */
  relocate(map: (p: string) => string | null, write: boolean): Promise<number>;
};

export function createSpawnRunner<State, Item extends SpawnRecord>(options: {
  /** Names it in the schedule and the log. */
  name: 'delegation' | 'fork';
  everyMs: number;
  store: JsonFileStore<State>;
  recordsOf(state: State): Record<string, Item>;
  /** Nothing is left to do for it. */
  over(record: Item): boolean;
  /** One pass over the records: answers how to step each. */
  pass(state: State): (record: Item) => Promise<void>;
  /** A step changed it, before it is saved. */
  changed?(record: Item): void;
}): SpawnRunner {
  const { name, store, recordsOf } = options;
  const serial = oneAtATime();
  let timer: ScheduleHandle | null = null;

  async function advanceOnce(): Promise<void> {
    const state = await store.load();
    const step = options.pass(state);
    let changed = false;
    for (const record of Object.values(recordsOf(state))) {
      if (options.over(record)) continue;
      const before = JSON.stringify(record);
      try {
        await step(record);
      } catch (err) {
        // Tried again on the next tick.
        console.error(`[${name}] step for ${record.id} failed`, err);
      }
      if (JSON.stringify(record) === before) continue;
      options.changed?.(record);
      changed = true;
    }
    if (changed) await store.save(state);
  }

  const advance = () => serial(advanceOnce);
  const kick = () => {
    if (timer) setImmediate(() => void advance().catch((err: unknown) => console.error(`[${name}] step failed`, err)));
  };

  return {
    serial,
    advance,
    kick,
    start(schedule = hostScheduler) {
      if (timer) return;
      timer = schedule.every({ id: `${name}.advance`, everyMs: options.everyMs, run: advance });
      kick();
    },
    stop() {
      timer?.stop();
      timer = null;
    },
    relocate: (map, write) => serial(async () => {
      const state = await store.load();
      const records = recordsOf(state);
      let count = 0;
      for (const [id, record] of Object.entries(records)) {
        const moved = relocateSpawnRecord(record, map);
        if (!moved) continue;
        count += 1;
        // The loaded state is the store's own: changed only when written.
        if (write) records[id] = moved;
      }
      if (write && count > 0) await store.save(state);
      return count;
    }),
  };
}
