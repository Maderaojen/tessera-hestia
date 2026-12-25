// Stopping on SIGTERM or SIGINT, saying so first (docs/plans/host-routes.md
// 「主機在更新」). An update restarts the backend (scripts/dev/deploy.sh
// restart_api: launchd's `kickstart -k`, systemd's `restart`), which used to
// kill it outright: the app saw its host stop answering for about 24 s and
// told the person their connection was down (2026-11-19). Now, in order:
//
// 1. the connected apps are told the host is restarting (`announce`: the
//    StreamMuxControl `restarting` on every stream connection), first,
//    before anything closes, and the host's schedule stopped (no
//    background pass starts while it stops, ADR 0113);
// 2. the live streams ended (`endStreams`: they never end by themselves), no
//    new connections (each server's close()), idle keep-alive ones closed;
// 3. the requests under way, and what was kept only in memory being put on
//    record (`handOver`), get up to SHUTDOWN_GRACE_MS to finish, then
//    whatever is still open is cut;
// 4. the writes under way finish (`settle`), up to SETTLE_GRACE_MS: the
//    session registry is written whole, tens of MB, and one cut off lost its
//    change and left its temporary file behind (2026-12-24);
// 5. the process goes as the signal would have taken it (`exit`, main.ts:
//    the signal raised again with this handler gone), so launchd's KeepAlive
//    and systemd's Restart= see the same end as before.
//
// The whole of it stays well under what the service managers wait before
// killing (launchd's ExitTimeOut 20 s, systemd's TimeoutStopSec 90 s). A
// second signal while stopping ends it at once. Nothing else is cleaned up
// here (but the schedule's timers), as nothing was before: the tmux sessions are their own processes
// (the services' AbandonProcessGroup / KillMode=process), and the stores
// write each change as it happens.

/** Requests under way get this long to finish before the rest is cut. */
export const SHUTDOWN_GRACE_MS = 5_000;

/** Writes under way get this long more to reach the disk. */
export const SETTLE_GRACE_MS = 5_000;

/** What a server needs to be stopped (node's http.Server). */
export type StoppableServer = {
  close(done?: (error?: Error) => void): unknown;
  closeIdleConnections(): void;
  closeAllConnections(): void;
  listening: boolean;
};

export type ShutdownDeps = {
  /** Tells the connected apps the host is restarting; how many were told. */
  announce(): number;
  /** Stops the host's background passes (schedule/index.ts): none starts while it stops. */
  stopSchedule?(): void;
  /** Puts on record what was kept only in memory; given as long as the requests under way. */
  handOver?(): Promise<void>;
  /** Resolves once the writes under way are on disk. */
  settle?(): Promise<void>;
  /** Ends every live stream; how many. */
  endStreams(): number;
  servers: readonly StoppableServer[];
  /** Goes, as `signal` would have ended it. */
  exit(signal: NodeJS.Signals): void;
  log?(line: string): void;
  graceMs?: number;
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(timer: unknown): void;
};

/** Stops once for the first signal, at once for a second; resolves once it has called exit. */
export function createShutdown(deps: ShutdownDeps): (signal: NodeJS.Signals) => Promise<void> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const setTimer = deps.setTimer ?? ((run: () => void, ms: number) => setTimeout(run, ms));
  const clearTimer = deps.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const graceMs = deps.graceMs ?? SHUTDOWN_GRACE_MS;
  let stopping = false;

  return async (signal) => {
    if (stopping) {
      log(`hestia: ${signal} again while stopping, going now`);
      deps.exit(signal);
      return;
    }
    stopping = true;
    const startedAt = Date.now();
    // First, before anything closes: the apps hear it while their streams are still open.
    let told = 0;
    try { told = deps.announce(); } catch (error) { console.error('[shutdown] shutdown_announce_failed: could not tell the apps', error); }
    log(`hestia: ${signal}, restarting: told ${told} app connection(s)`);
    // No background pass starts while it stops (one under way finishes or is cut with the rest).
    try { deps.stopSchedule?.(); } catch (error) { console.error('[shutdown] shutdown_schedule_failed: could not stop the schedule', error); }

    // The live streams end (they never would by themselves), then no new
    // connections and the idle ones closed; a request under way closes its
    // connection once answered.
    try { deps.endStreams(); } catch (error) { console.error('[shutdown] shutdown_streams_failed: could not end the live streams', error); }
    const closed = deps.servers.filter((server) => server.listening).map((server) => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections();
    }));

    const handedOver = Promise.resolve().then(() => deps.handOver?.())
      .catch((error: unknown) => console.error('[shutdown] shutdown_hand_over_failed: what was kept in memory could not be put on record', error));

    let timer: unknown;
    const grace = new Promise<'cut'>((resolve) => { timer = setTimer(() => resolve('cut'), graceMs); });
    const how = await Promise.race([Promise.all([...closed, handedOver]).then(() => 'drained' as const), grace]);
    clearTimer(timer);
    if (how === 'cut') for (const server of deps.servers) server.closeAllConnections();
    if (deps.settle) {
      let settling: unknown;
      const late = new Promise<'late'>((resolve) => { settling = setTimer(() => resolve('late'), SETTLE_GRACE_MS); });
      const written = await Promise.race([Promise.resolve().then(() => deps.settle!()).catch((error: unknown) => console.error('[shutdown] shutdown_settle_failed: could not wait for the writes under way', error)), late]);
      clearTimer(settling);
      if (written === 'late') console.error(`[shutdown] shutdown_write_cut: a write still under way after ${SETTLE_GRACE_MS} ms was cut`);
    }
    log(`hestia: stopped in ${Date.now() - startedAt} ms (${how === 'cut' ? `requests still open after ${graceMs} ms were cut` : 'every request finished'})`);
    deps.exit(signal);
  };
}

/** Listens for SIGTERM and SIGINT on `proc`; returns the function that stops listening. */
export function onShutdownSignals(shutdown: (signal: NodeJS.Signals) => Promise<void>, proc: Pick<NodeJS.Process, 'on' | 'off'> = process): () => void {
  const handlers = (['SIGTERM', 'SIGINT'] as const).map((signal) => {
    const handler = () => { void shutdown(signal); };
    proc.on(signal, handler);
    return [signal, handler] as const;
  });
  return () => { for (const [signal, handler] of handlers) proc.off(signal, handler); };
}
