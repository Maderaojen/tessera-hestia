import path from 'node:path';
import { jsonFileStore } from '@maderaojen/json-file-store';

// The reports already taken, by the id each was sent with: one sent again
// because its answer was lost is answered from here, not written twice. On
// disk, as a report may come again days later (the sender's outbox keeps one
// 7 days, scripts/lib/ledger-outbox.mjs); http/idempotency.ts keeps a key
// ten minutes, in memory.

export const TAKEN_KEPT_MS = 9 * 24 * 60 * 60_000;
export type TakenAnswer = { stdout: string; exitCode: 0 };
type Taken = { id: string; at: number; answer: TakenAnswer };
type FileShape = { v: 1; taken: Taken[] };

export const reportsTakenPath = (stateDir: string): string => path.join(stateDir, 'reports-taken.json');

function decode(raw: unknown): FileShape {
  const taken = (raw as { taken?: unknown } | null)?.taken;
  const whole = (each: Partial<Taken> | null): each is Taken =>
    typeof each?.id === 'string' && Number.isFinite(each.at) && typeof each.answer?.stdout === 'string' && each.answer.exitCode === 0;
  return { v: 1, taken: Array.isArray(taken) ? taken.filter(whole) : [] };
}

export type ReportsTaken = {
  ready(): Promise<void>;
  answerOf(id: string): TakenAnswer | null;
  /** Written down before it returns; the ones too old to come again go. */
  add(id: string, answer: TakenAnswer, now?: number): Promise<void>;
};

export function createReportsTaken(file: string): ReportsTaken {
  const disk = jsonFileStore<FileShape>({ path: file, empty: () => ({ v: 1, taken: [] }), decode, mode: 0o600 });
  const taken = new Map<string, Taken>();
  let loading: Promise<void> | null = null;
  return {
    ready() {
      loading ??= disk.load().then((saved) => { for (const each of saved.taken) taken.set(each.id, each); });
      return loading;
    },
    answerOf: (id) => taken.get(id)?.answer ?? null,
    async add(id, answer, now = Date.now()) {
      for (const each of taken.values()) if (now - each.at > TAKEN_KEPT_MS) taken.delete(each.id);
      taken.set(id, { id, at: now, answer });
      await disk.save({ v: 1, taken: [...taken.values()] });
    },
  };
}
