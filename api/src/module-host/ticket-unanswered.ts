// What the modules that keep tickets couldn't answer (ADR 0123 E, 工單
// Q-T1366): asked through ModuleHost.tickets, one that throws is not taken
// for "none" any more — a ticket with no conversation, no project, nothing
// to look at would be a wrong answer, acted on. The asker is answered with
// this failure instead, logged once here with its fixed code, and tries
// again (its next turn, next read, next poll) or keeps what it knew.

export const TICKET_UNANSWERED = 'module_host_ticket_unanswered' as const;

export class TicketUnanswered extends Error {
  readonly code = TICKET_UNANSWERED;
  constructor(readonly asked: string, readonly causes: readonly unknown[]) {
    super(`${TICKET_UNANSWERED}: ${asked} could not be answered now`);
  }
}

/** The failure for `asked`, logged with its code and what threw. */
export function ticketUnanswered(asked: string, causes: readonly unknown[]): TicketUnanswered {
  console.error(`[module-host] ${TICKET_UNANSWERED}: ${asked} could not be answered now; the asker tries again`, ...causes);
  return new TicketUnanswered(asked, causes);
}

/**
 * The first non-null of `asks`, past one that throws; none found while one
 * threw rejects (TicketUnanswered, logged), not null.
 */
export async function firstTicketAnswer<T>(asked: string, asks: readonly (() => Promise<T | null>)[]): Promise<T | null> {
  const failed: unknown[] = [];
  for (const ask of asks) {
    try {
      const found = await ask();
      if (found) return found;
    } catch (error) {
      failed.push(error);
    }
  }
  if (failed.length) throw ticketUnanswered(asked, failed);
  return null;
}

/** Every answer of `asks` together, in order; one that throws rejects the whole (TicketUnanswered, logged): part of them would read as fewer. */
export async function everyTicketAnswer<T>(asked: string, asks: readonly (() => Promise<readonly T[]>)[]): Promise<T[]> {
  const found: T[] = [];
  const failed: unknown[] = [];
  for (const ask of asks) {
    try {
      found.push(...await ask());
    } catch (error) {
      failed.push(error);
    }
  }
  if (failed.length) throw ticketUnanswered(asked, failed);
  return found;
}
