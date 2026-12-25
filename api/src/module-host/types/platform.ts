import type { CommandRunner, HostSoftware, ListeningSockets, ProcessEntry } from '../../host-platform/types.js';
import type { HostMetrics } from '@maderaojen/host-metrics';

// The machine: the host platform, other programs, and this backend's own
// process.
// Part of the module host's types: modules reach it through ../types.ts.

// The host-platform seam's own interfaces (ADR 0035), as a module is handed them. Version 4.
export type { CommandRunner, HostSoftware, ListenerProcess, ListeningSocket, ListeningSockets, ProcessEntry, TailscaleInstall, TailscaleServeMapping, TailscaleStatus } from '../../host-platform/types.js';

export type { HostMetrics } from '@maderaojen/host-metrics';

/** The host platform (ADR 0035), read when asked. Version 4. */
export type ModulePlatformPort = {
  /** How loaded the machine is; null where there is no reader. */
  metrics(): HostMetrics | null;
  /** Software on the machine that Hestia relies on (Tailscale; its `tailscaleStatus()` Version 4 (2026-11-12, only added), `tailscaleServe()` Version 4 (2026-11-16, only added)). */
  software(): HostSoftware;
  /** Runs a program and gives its output, with the platform's time limit. */
  run: CommandRunner;
  /** The folders under which other disks appear (macOS /Volumes, Linux /media/<user> …). */
  mountRoots(home: string, user: string): readonly string[];
  /** The backend service's log file, or null where the system keeps it (journald). */
  serviceLogFile(): string | null;
  /** Every process on the machine (pid, parent, name, command line). Throws when it can't be read. Version 4 (2026-11-11). */
  processes(): Promise<ProcessEntry[]>;
  /** Who listens on which TCP port, and those processes' start and folder; null where there is no reader. Version 4 (2026-11-11). */
  listening(): ListeningSockets | null;
};

/** Running other programs. Version 4. */
export type ModuleProgramsPort = {
  /** The environment a program Hestia runs gets: its own, without Hestia's secrets. */
  env(): NodeJS.ProcessEnv;
  /** Whether a command is a program on the host's search path (programs/probe-path.ts probePath: the service's PATH, ~/.local/bin, node's folder, the login shell's), or, absolute, a program. */
  onPath(command: string): Promise<boolean>;
  /**
   * A program's full path: `name` on the host's search path (as onPath),
   * then in the folders `alsoIn`, as found (a link stays the link); an
   * absolute `name` itself when it is a program. null: none. The host's
   * one lookup (programs/command-path.ts findProgram).
   */
  find(name: string, alsoIn?: readonly string[]): Promise<string | null>;
};

/**
 * This backend's own process and the port it serves on. Version 4 (2026-11-11).
 * `webFrontend` (2026-12-09, only added, optional): the web app a link
 * from another device opens — the first https web origin the owner lists
 * in CORS_ALLOWED_ORIGINS (device-joining/pairLink.ts listedWebFrontend);
 * null when none is listed, and then a module gives no such link.
 */
export type ModuleServicePort = { pid: number; port: number; webFrontend?: string | null };
