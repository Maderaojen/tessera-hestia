// A chat that won't scroll, reported from the phone the moment it happens: what the last half minute of touches did,
// where the conversation was, and what could have stopped it. Never a
// message's text, nor what was typed. Optional and removable as a whole: a
// built-in module (api/src/extensions/scroll-report/) with POST
// /api/scroll-reports; GET /meta lists SCROLL_REPORT_CAPABILITY while it is there.

export const SCROLL_REPORT_MODULE_ID = 'scroll-report';
export const SCROLL_REPORT_CAPABILITY = 'scroll_report';
export type ScrollReportCapability = typeof SCROLL_REPORT_CAPABILITY;

/** Why it was sent: the app saw swipes that moved nothing, or the reader asked. */
export const SCROLL_REPORT_TRIGGERS = ['detected', 'asked'] as const;
export type ScrollReportTrigger = (typeof SCROLL_REPORT_TRIGGERS)[number];

/** POST /scroll-reports. `data` is the app's own record, kept as it came (its `v` is its format). */
export type ScrollReport = {
  /** Made on the device: sent twice, kept once. */
  id: string;
  at: string;
  sessionId: string;
  trigger: ScrollReportTrigger;
  data: { v: number } & Record<string, unknown>;
};
/** Its answer (201). */
export type ScrollReportKept = { id: string };
