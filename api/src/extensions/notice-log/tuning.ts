// The notice log's numbers, in one place.
// Tests read them; what they expect is written as plain values.

export const NOTICE_LOG_TUNING = {
  /** How many days of journal and findings are kept, today included (使用者 2026-12-14: 14 天). */
  retentionDays: 14,
  /** A day's journal stops growing past this (a loop can't fill the disk); one `capped` line says so. */
  journalDayMaxBytes: 16 * 1024 * 1024,
  /** The same for a day's findings. */
  findingsDayMaxBytes: 2 * 1024 * 1024,
  /** A send's text kept at most this long (the start of it). */
  textChars: 4000,
  /** How often the rules run over the journal. */
  reconcileEveryMs: 15 * 60_000,
  /** The first run after the backend starts. */
  reconcileFirstAfterMs: 2 * 60_000,
  /** respond.missing: a CLI waiting on a screen this long should have had a 要你回應 notice. */
  respondAfterMs: 60_000,
  /**
   * How far apart the app's clock and the host's, and a batch's delay, may
   * put a notice event from the signal it answers.
   */
  clockSlackMs: 30_000,
  /** delivery.false-cancelled: the send's own words recorded as a message within this of it being taken as cancelled. */
  cancelProofMs: 60_000,
  /** notice.flicker: a notice shown and hidden again within this. */
  flickerMs: 2_000,
  /** notice.flicker: this many quick changes in a row (shown → hidden → shown is 2). */
  flickerChanges: 2,
  /** A finding's excerpt of a line, at most. */
  excerptChars: 300,
  /** notice.disputed: the session's journal from this long before 「這則不對」 is kept with it (coordinator brief: ~10 min). */
  disputeWindowMs: 10 * 60_000,
  /** notice.disputed: at most this many of those lines, the latest. */
  disputeLines: 40,
  /** The nightly analysis (analyze.ts): from this local hour on, yesterday's findings are analyzed, once (a quiet hour, after the midnight test run). */
  analyzeHour: 5,
  /** How often the schedule looks whether that is due. */
  analyzeCheckEveryMs: 60 * 60_000,
  /** At most this many new tickets for one day's analysis (a note on an open one doesn't count). */
  ticketsPerDay: 3,
  /** At most this many findings go to the model, the most of a kind first; the rest stay unclassified in the report. */
  analyzeFindingsMax: 60,
  /** Each finding's evidence the model sees: so many lines, each cut to so many characters. */
  analyzeEvidenceLines: 3,
  analyzeExcerptChars: 200,
  /** The model's run, at most: under the 5 minutes `hestia notice-log analyze` waits for an answer (Node fetch's headersTimeout). */
  analyzeTimeoutMs: 4 * 60_000,
  /** A day whose analysis failed (the model's run, its usage limit) is tried again at most this many times in all. */
  analyzeAttempts: 3,
  /** A ticket's evidence: so many lines. */
  ticketEvidenceLines: 3,
} as const;

/** The numbers as numbers (a test may give its own). */
export type NoticeLogTuning = { readonly [K in keyof typeof NOTICE_LOG_TUNING]: number };
