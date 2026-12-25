import type { ErrorParams } from '../contract/errors.js';
import type { PushMessage } from '../contract/push.js';
import type { PushEvent } from '../contract/pushTiers.js';
import type { FirstMessage } from '../launch-guard/first-message.js';
import type { Signal as ModuleSignal } from '../signals/types.js';
import type { IncludedStreamEvent, IncludedStreamEvents } from '../streams/included-events.js';
import type { StreamProducer } from '../streams/types.js';
import type { OutgoingSendOffer } from '../sync/sendTakers.js';
import type { Request, Response, Router } from 'express';
import type { AccountSource, ModuleAccountsPort, ModuleRuntimesPort } from './types/accounts.js';
import type { ModuleAssistPort, ModuleProcessorsPort } from './types/assist.js';
import type { ModuleConversationRecaps, ModuleConversationsPort, ModuleDialoguePort } from './types/conversations.js';
import type { ModuleApprovalsPort, ModuleDeploysPort, ModulePullRequestsPort, ModuleWorkflowsPort } from './types/delivery.js';
import type { ModuleAttachmentsPort, ModuleFileRef, ModuleFilesPort, ModulePathsPort, ModuleRelocationPort } from './types/files.js';
import type { ModuleGitPort, ModuleSessionWorktree, ModuleWorktreesPort } from './types/git.js';
import type { ModuleHostHealthPort, ModuleJobsPort, ModuleLoadPort } from './types/host-work.js';
import type { ModuleAuthPort, ModulePairingPort } from './types/login.js';
import type { ModulePlatformPort, ModuleProgramsPort, ModuleServicePort } from './types/platform.js';
import type { ModulePeers, ModuleProjectsPort } from './types/projects.js';
import type { ModuleAdmissionPort, ModuleSchedulePort } from './types/scheduling.js';
import type { ModuleSessionCliPort } from './types/session-cli.js';
import type { ModuleSessionRelay, ModuleSessionsPort, ModuleTmuxPort } from './types/sessions.js';
import type { ModuleDelegationsPort, ModuleForksPort } from './types/spawn.js';
import type { ModuleOpenTicket, ModuleSeenChange, ModuleSystemReport, ModuleSystemReportOutcome, ModuleTicketBrief, ModuleTicketLook, ModuleTicketsPort } from './types/tickets.js';

export type { StreamProducer, StreamRequest, StreamRefusal, StreamSink } from '../streams/types.js';
export type { Signal as ModuleSignal, SendStage as ModuleSendStage } from '../signals/types.js';
export type * from './types/accounts.js';
export type * from './types/assist.js';
export type * from './types/conversations.js';
export type * from './types/delivery.js';
export type * from './types/files.js';
export type * from './types/git.js';
export type * from './types/host-work.js';
export type * from './types/login.js';
export type * from './types/platform.js';
export type * from './types/projects.js';
export type * from './types/scheduling.js';
export type * from './types/session-cli.js';
export type * from './types/sessions.js';
export type * from './types/spawn.js';
export type * from './types/tickets.js';

// Hestia's one socket for a module (ADR 0022, ADR 0070), with two kinds of
// plug: an add-on module (外加模組) is a folder under api/modules/ whose
// index exports a ModuleFactory as its default, found at startup
// (load.ts); a built-in module (內建模組) is a folder under
// src/extensions/ that main.ts calls on one tagged line. Both are handed
// this narrow host (ports.ts makes it) and reach nothing else of Hestia's
// (scripts/check-extension-boundaries.mjs, rule ports-only, holds the
// built-in ones to it). Types only, so a module imports this file with
// `import type` and adds no runtime dependency on Hestia's internals.
// What each port is lives by capability in types/; this file puts them
// together and is the only one a module imports.

/**
 * Bumped when ModuleHost changes in a way an existing module would notice.
 * Every module is in this repo (api/modules/, src/extensions/), so a port
 * changes with its users in one commit, a port the host always gives is
 * required, and what changed when is in git, not here.
 */
export const MODULE_HOST_VERSION = 4;

/** An interface language, as Hestia's own text has them. */
export type ModuleLocale = 'zh-TW' | 'en-US';

/**
 * What a push is about: its event, whose tier (contract/pushTiers.ts, ADR
 * 0125) each device's settings pick by; `sessionId` skips a device looking
 * at it. Version 4 (2026-12-15: `event` in place of `kind`; the modules are
 * all in this repo).
 */
export type ModulePushNotice = { event: PushEvent; sessionId?: string };

export type ModuleHost = {
  version: typeof MODULE_HOST_VERSION;
  /** Hestia's state folder; a module keeps its data in names of its own under it. */
  stateDir: string;
  /**
   * The language of the text a person reads, now: the request's
   * (Accept-Language), else the host's remembered one. A module words its
   * own text in it.
   */
  locale(): ModuleLocale;
  projects: ModuleProjectsPort;
  /**
   * What paired hosts read of each other (peer-shares.ts,
   * docs/specs/host-peers.md §5b). Read only, both ways. Optional, added
   * 2026-12-24.
   */
  peers?: ModulePeers;
  processors: ModuleProcessorsPort;
  conversations?: ModuleConversationsPort;
  dialogue?: ModuleDialoguePort;
  /**
   * Which install this backend is (GET /meta identity.installId; contract
   * identity.ts): made once, kept in the state folder. Optional, added
   * 2026-12-20.
   */
  installId?(): string;
  assist?: ModuleAssistPort;
  sessions: ModuleSessionsPort;
  auth: ModuleAuthPort;
  pairing: ModulePairingPort;
  http: {
    /** Answers a failed call the way every Hestia route does (contract/errors.ts). */
    sendError(res: Response, status: number, code: string, message: string, params?: ErrorParams): void;
  };
  sessionCli: ModuleSessionCliPort;
  /**
   * A first message to a CLI just started (launch-guard/first-message.ts): typed only into its input box, in only
   * once its transcript shows it, taken over only once its first turn is
   * through. The caller keeps the guard and steps through it, so a restart
   * picks up where it was.
   */
  firstMessage: FirstMessage;
  accounts: ModuleAccountsPort;
  files: ModuleFilesPort;
  git: ModuleGitPort;
  workflows?: ModuleWorkflowsPort;
  pullRequests?: ModulePullRequestsPort;
  deploys?: ModuleDeploysPort;
  jobs?: ModuleJobsPort;
  approvals?: ModuleApprovalsPort;
  hostHealth?: ModuleHostHealthPort;
  tickets: ModuleTicketsPort;
  worktrees?: ModuleWorktreesPort;
  forks?: ModuleForksPort;
  admission?: ModuleAdmissionPort;
  schedule?: ModuleSchedulePort;
  /**
   * The facts the core reads off the running CLIs as it decides them
   * (signals/types.ts): each send's way, what a turn waits on, launch
   * screens, the transcript lookup's state. Heard, never answered: a
   * listener changes nothing of what the core does. 2026-12-14, only added,
   * optional.
   */
  signals?: {
    on(listener: (signal: ModuleSignal) => void): () => void;
  };
  delegations?: ModuleDelegationsPort;
  load: ModuleLoadPort;
  tmux: ModuleTmuxPort;
  paths: ModulePathsPort;
  programs: ModuleProgramsPort;
  /** Sends a push to every device whose settings want this kind. Version 4. */
  push: {
    send(message: PushMessage, notice: ModulePushNotice): Promise<void>;
  };
  platform: ModulePlatformPort;
  service: ModuleServicePort;
  attachments?: ModuleAttachmentsPort;
  relocation?: ModuleRelocationPort;
  runtimes: ModuleRuntimesPort;
  streams: {
    /**
     * Answers with a Server-Sent Events stream kept alive (and ended when
     * the login expires) the way Hestia's own are; returns the function
     * that sends one event. The module drops its subscription on req
     * 'close'. Version 2.
     */
    open(req: Request, res: Response): (data: unknown) => void;
  };
};

/**
 * A router a module mounts under /api, behind the login. `streams`: its
 * paths (under `path`, e.g. `/events`) that are live streams
 * (streams.open), which an EventSource opens with a one-use ticket in the
 * query as Hestia's own streams are. Version 2.
 * `liveStreams`: live streams by path (under `path`), each a producer
 * writing to a sink (streams/types.ts). Hestia serves each at its own GET,
 * opened like `streams`, and on the connection that carries every stream
 * of a client (capability stream_mux); a path in `streams` only is served
 * by the router alone and never on that connection. Version 4 (2026-11-16,
 * only added).
 */
export type ModuleRoute = { path: string; router: Router; streams?: readonly string[]; liveStreams?: Readonly<Record<string, StreamProducer>> };

export type HestiaModule = {
  id: string;
  /** Added to GET /meta's capabilities while the module is loaded. */
  capabilities: readonly string[];
  routes: ModuleRoute[];
  /** Background work, started once the backend is up. */
  start?(): void;
  /**
   * Accounts this module adds (accounts/types.ts, ADR 0044), registered
   * before anything reads accounts.
   */
  accountSources?: readonly AccountSource[];
  /**
   * Settings the module adds to every launch of a CLI (by runtime id)
   * that takes them on its command line — Claude Code's `--settings`, a
   * layer of its own over the account's settings: the user's files and
   * CLAUDE.md are never written. Read at each launch; null adds nothing.
   * Version 3.
   */
  cliSettings?: Readonly<Record<string, () => Record<string, unknown> | null>>;
  /**
   * The chat's file links outside the session's folders: asked for an
   * absolute path (no line suffix) none of them holds; null when the
   * module doesn't serve it (the link stays plain text). The first module
   * answering non-null wins. Optional, added 2026-11-12 (host-files).
   */
  fileRefs?(absolute: string): Promise<ModuleFileRef | null>;
  /**
   * The worktree this module made for a session to work in (a ticket's,
   * the ledger's), for the branch shown with it (sync/worktree-owners.ts):
   * asked before the CLI's transcript is read for one; null when it made
   * none for that session. The first module answering non-null wins.
   * Optional, added 2026-11-19.
   */
  sessionWorktree?(sessionId: string): Promise<ModuleSessionWorktree | null>;
  /**
   * The project a ticket this module keeps is in (the ledger's: its list
   * id), for ModuleHost.tickets (module-host/ticket-projects.ts); null when
   * it keeps no such ticket. The first module answering non-null wins.
   * Optional, added 2026-11-20.
   */
  ticketProject?(ticketId: string): Promise<string | null>;
  /**
   * The conversation a ticket this module keeps belongs to now (the
   * ledger's: working on it, else its worktree's opener, else the latest it is in),
   * for ModuleHost.tickets.session (module-host/ticket-sessions.ts); null
   * when it keeps no such ticket or none is known. The first module
   * answering non-null wins. Optional, added 2026-11-20.
   */
  ticketSession?(ticketId: string): Promise<string | null>;
  /**
   * The tickets something this module shows waits for the person to look
   * at (app-previews: a preview's newest build not said 沒問題 yet), each
   * with when it was built and its commits where known (ModuleTicketLook),
   * for ModuleHost.tickets.lookFacts (module-host/ticket-looks.ts): the
   * ledger counts such a ticket in work as waiting on them.
   */
  ticketLooks?(): Promise<readonly ModuleTicketLook[]>;
  /**
   * The tickets this module keeps that a merged pull request carried (the
   * ledger's: by its delivery's number, else its branch), for
   * ModuleHost.tickets.ofPullRequest. Optional, added 2026-11-23.
   */
  ticketsOfPullRequest?(pr: { number: number; branch: string }): Promise<readonly ModuleTicketBrief[]>;
  /**
   * What this module shows that the person said 沒問題 for (app-previews:
   * a preview's build seen), for ModuleHost.tickets.seen. Optional, added
   * 2026-11-23.
   */
  ticketsSeen?(): Promise<readonly ModuleSeenChange[]>;
  /** These tickets, those this module keeps (the ledger's), for ModuleHost.tickets.about. Optional, added 2026-11-23. */
  ticketsAbout?(ids: readonly string[]): Promise<readonly ModuleTicketBrief[]>;
  /**
   * The person passed these tickets (another module's: the ledger's) and
   * their work hasn't gone up yet, for ModuleHost.tickets.passed: what this
   * module does with it (app-previews: tells the conversation of each one's
   * preview to send it, ADR 0099). Optional, added 2026-12-05. Answers
   * (2026-12-11, only added; nothing: none) the tickets it told a
   * conversation to send, so the ledger doesn't tell them a second time.
   */
  ticketsPassed?(ids: readonly string[]): Promise<readonly string[] | void>;
  /**
   * A message sent from the app, offered before it is typed into the CLI
   * (sync/sendTakers.ts; only from a client that can show a taken send,
   * `takeable`): the module's own id for what it does with it instead
   * (the shell-commands extension: the run of a `!` command), or null to
   * leave it to the CLI. Taken, nothing is typed and the conversation's
   * turn stays as it was. The first module answering non-null wins; one
   * that throws hasn't taken it. Which sends a module takes is its own
   * rule over what it is handed (`bangUnrecorded` comes from the CLI's
   * adapter, never from a provider's name). Optional, added 2026-12-03.
   */
  takeSend?(send: ModuleOutgoingSend): Promise<{ id: string } | null>;
  /**
   * The queue Hestia's own words to a session go through
   * (ModuleHost.sessions.relay, module-host/session-relays.ts): the
   * session-mention extension's. One module's; a later one replaces it.
   * Optional, added 2026-12-12.
   */
  sessionRelay?: ModuleSessionRelay;
  /**
   * The folders of this module's tickets' worktrees taken away for now
   * (ADR 0107: parked while a preview waits), for
   * ModuleHost.tickets.parkedWorktrees. Optional, added 2026-12-12.
   */
  parkedWorktrees?(): Promise<readonly string[]>;
  /**
   * The tickets this module keeps that aren't finished (the ledger's), for
   * ModuleHost.tickets.open. Optional, added 2026-12-25.
   */
  openTickets?(): Promise<readonly ModuleOpenTicket[]>;
  /**
   * Writes another module's report of a problem in Hestia itself as a
   * technical ticket (ModuleHost.tickets.report; the ledger's). Optional,
   * added 2026-12-14.
   */
  systemReport?(report: ModuleSystemReport): Promise<ModuleSystemReportOutcome>;
  /**
   * Events this module adds to the session streams (routes/events.ts,
   * streams/included-events.ts), each kind only for a client that asked
   * for it by name (`?include=<include>`): a client that doesn't know an
   * event type isn't sent it. Optional, added 2026-12-17 (the conversation
   * recap's `recap` events).
   */
  streamEvents?: readonly ModuleStreamEvents[];
  /**
   * The conversation recaps' answers to the core
   * (module-host/conversation-recaps.ts): the recap extension's. One
   * module's; a later one replaces it. Optional, added 2026-12-17.
   */
  conversationRecaps?: ModuleConversationRecaps;
};

/** An event a module adds to the session streams (HestiaModule.streamEvents; streams/included-events.ts): its type, and the session it is about. */
export type ModuleStreamEvent = IncludedStreamEvent;
/** One kind of a module's stream events: the `include` name a client asks for it by, and how to hear them. */
export type ModuleStreamEvents = IncludedStreamEvents;

/** A send from the app offered to a module (HestiaModule.takeSend). */
export type ModuleOutgoingSend = OutgoingSendOffer;

export type ModuleFactory = (host: ModuleHost) => HestiaModule | Promise<HestiaModule>;
