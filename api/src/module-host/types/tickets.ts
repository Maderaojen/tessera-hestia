// The tickets some module keeps, as far as another needs them.
// Part of the module host's types: modules reach it through ../types.ts.

/** A ticket as another module needs it (ModuleHost.tickets.ofPullRequest). */
export type ModuleTicketBrief = {
  id: string;
  title: string;
  project: string | null;
  session: string | null;
  /** Added 2026-11-23, optional: the person's own words it was opened with (null: none), what it is in now (the keeper's own name for it: the ledger's phase), and its conversation's number. */
  quote?: string | null;
  state?: string;
  sessionNo?: number | null;
  /** Added 2026-12-05, optional: when it was passed (通過), while it is (ADR 0099); absent: not passed, or an older keeper. */
  passedAt?: string;
  /** Added 2026-12-06, optional (ADR 0100): its number as a person reads it (`Q-T128`); null: none yet; absent: an older keeper. */
  ref?: string | null;
  /**
   * Added 2026-12-17, optional (§9; ADR 0130): which
   * of the six states a person is shown it is in (the ledger's `stageOf`:
   * adopt, doing, review, passed, returned, dropped); whether work on it
   * ever began (`started`); and its latest answer on the ticket (`lastAnswer`:
   * the user's words, the conversation's words it carried, when; null: never
   * answered). Absent: an older keeper.
   */
  stage?: string;
  started?: boolean;
  lastAnswer?: { text: string; quote?: string; at: string } | null;
};

/** A ticket not finished yet (ModuleHost.tickets.open): the conversation it belongs to now (null: none known), and whose move it is (`later`: not started). */
export type ModuleOpenTicket = {
  id: string; title: string; ref: string | null; project: string; session: string | null;
  waits: 'you' | 'ai' | 'host' | 'later';
};

/** What waits for a ticket's look: when it was built (null: not known) and the commits it has (full SHAs; absent: not known). */
export type ModuleLookFacts = { since: string | null; commits?: readonly string[] };

/** A ticket waiting for the person's look (HestiaModule.ticketLooks): its id and ModuleLookFacts. */
export type ModuleTicketLook = { id: string } & ModuleLookFacts;

/** Something said 沒問題 for (ModuleHost.tickets.seen): its id, label, when, and the tickets it is of. */
export type ModuleSeenChange = { id: string; label: string; seenAt: string; tickets: readonly string[] };

/**
 * A module's report of a problem in Hestia itself (ModuleHost.tickets.report).
 * `module` and `key` find its ticket again (the same problem, the same key);
 * `title`, `criterion` and `text` are in the person's language, `text` the
 * ticket's first note or the note on its open ticket. `mayOpen` false: only
 * a note on one already open (the reporter's cap of new tickets reached).
 */
export type ModuleSystemReport = { module: string; key: string; title: string; criterion: string; text: string; mayOpen: boolean };

/** What a report did: opened its ticket, noted it, nothing new on it (`kept`), or nothing (`none`: none open, may not open, or no project holds Hestia). */
export type ModuleSystemReportOutcome = { action: 'opened' | 'noted' | 'kept' | 'none'; item: string | null };

/**
 * The tickets some module keeps (the ledger's), as far as another module
 * needs them: `project`, the project a ticket is in, or null when no
 * module knows the ticket (module-host/ticket-projects.ts); `session`,
 * the conversation it belongs to now, or null when none is known
 * (module-host/ticket-sessions.ts). Every lookup here but `passed`
 * rejects (module-host/ticket-unanswered.ts, code
 * module_host_ticket_unanswered, logged) when a module that keeps them
 * can't answer now (ADR 0123 E): not taken for none — the asker tries
 * again or keeps what it knew.
 */
export type ModuleTicketsPort = {
  project(ticketId: string): Promise<string | null>;
  session(ticketId: string): Promise<string | null>;
  /**
   * The tickets something another module shows waits for the person to
   * look at (app-previews: a preview built and not said 沒問題 yet), every
   * module's answers together (module-host/ticket-looks.ts), each with
   * when what waits for the look was built (null: not known; the latest
   * of the answers, so the ledger leaves out a look built before the
   * ticket was last sent back) and, where a
   * module knows them, the commits it has (so the ledger tells whether a
   * ticket's 做了 is in it, Q-T1417); empty when none is registered.
   */
  lookFacts(): Promise<ReadonlyMap<string, ModuleLookFacts>>;
  /**
   * The tickets a merged pull request carried (its number, its branch),
   * as the module that keeps them knows them (the ledger's delivery
   * records; module-host/ticket-deliveries.ts); empty when none does.
   */
  ofPullRequest(pr: { number: number; branch: string }): Promise<ModuleTicketBrief[]>;
  /**
   * What something another module shows was said 沒問題 for, not merged
   * yet (app-previews: a preview's build seen), every module's answers
   * together, oldest first; empty when none is registered.
   */
  seen(): Promise<ModuleSeenChange[]>;
  /** These tickets as the module that keeps them knows them (its title, project, conversation); those it doesn't know left out. */
  about(ids: readonly string[]): Promise<ModuleTicketBrief[]>;
  /**
   * The person passed these tickets (通過) and their work hasn't gone up
   * yet: every module answering `ticketsPassed` is told
   * (module-host/ticket-looks.ts) — app-previews tells each one's
   * conversation to send it (ADR 0099). Called by the module that keeps
   * the tickets (the ledger), as the pass is written; one that throws is
   * logged. Answers the tickets some module told a conversation to send:
   * the ledger sends the rest itself (only what its `unsent` says still
   * goes).
   */
  passed(ids: readonly string[]): Promise<readonly string[]>;
  /**
   * The folders of tickets' worktrees taken away for now to free a place
   * while their preview waits for the person (ADR 0107 「讓出位置」), every
   * module's answers together (module-host/parked-worktrees.ts): a
   * preview built in one is kept, not taken for done with. Rejects when
   * a module can't answer now (ADR 0123 E): not none.
   */
  parkedWorktrees(): Promise<ReadonlySet<string>>;
  /**
   * The tickets not finished yet, each with the conversation it belongs
   * to and whose move it is, every module's together
   * (module-host/open-tickets.ts); empty when none keeps any. 2026-12-25.
   */
  open(): Promise<ModuleOpenTicket[]>;
  /**
   * A problem in Hestia itself a module found, as a technical ticket of
   * Hestia's own in the project holding Hestia, answered by the module
   * that keeps tickets (its `systemReport`; module-host/system-reports.ts):
   * found again by the report's module and key while open — a note on it
   * then — else opened when `mayOpen`. null: no module keeps tickets.
   */
  report(report: ModuleSystemReport): Promise<ModuleSystemReportOutcome | null>;
};
