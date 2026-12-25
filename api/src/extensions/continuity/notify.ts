import type { ContinuityPorts, ContinuityPushEvent } from './ports.js';

export type Notify = (sessionId: string, body: string, event: ContinuityPushEvent) => void;

// Every push says whether the person has to act (contract/pushTiers.ts, ADR 0125): what it did by itself is progress (fyi).
// Not waited for: a push that fails never holds up what it tells of.
export function notifier(ports: ContinuityPorts): Notify {
  return (sessionId, body, event) => {
    void ports.notify(sessionId, body, event).catch((err: unknown) => console.warn('[continuity] notify failed', err));
  };
}
