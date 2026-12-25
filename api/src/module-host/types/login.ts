import type { LoginGrantKind } from '../../contract/auth.js';
import type { PairingCodeStatus } from '../../contract/pairing.js';
import type { PermissionMode } from '../../contract/permissions.js';
import type { NextFunction, Request, Response } from 'express';

// Who is asking, and letting another device in.
// Part of the module host's types: modules reach it through ../types.ts.

/**
 * Who a pairing code (`hestia pair`'s) is handed out by, shown on the
 * login it becomes (the login list's 由 … 核准／傳送). Version 4.
 */
export type ModulePairingGrant = { kind: LoginGrantKind; session: string; device: string | null };

/** Where a pairing code is: unknown codes read as expired. Version 4. */
export type ModulePairingStatus = PairingCodeStatus;

export type ModuleAuthPort = {
  /**
   * Whether the request carries the user's own login, not the local tool
   * token (routes/login-guard.ts): what only the user may decide. A
   * guardrail against a well-meaning LLM, checked on the server. Version 2.
   */
  isLogin(req: Request): boolean;
  /**
   * The same as middleware: lets only the user's own login through, and
   * answers anything else 403 login_required. Version 4.
   */
  requireLogin(req: Request, res: Response, next: NextFunction): void;
  /**
   * Whether the request may carry this permission mode for a launch: only
   * the user's own login chooses one (ADR 0027); none chosen, anyone.
   * Answers 403 login_required itself when not.
   */
  permissionModeAllowed(req: Request, mode: PermissionMode | undefined, res: Response): boolean;
  /** The request's login account, or null for the local tool token. Version 4. */
  account(req: Request): { localOnly: boolean } | null;
  /** The other host whose scripts sent this report (report-tokens/), or null: this host's own. Optional, added 2026-12-24. */
  reportedFrom?(req: Request): string | null;
  /**
   * Which login the request is (its session and device name), to name
   * it on what it grants; `claimed` is the name it gives, for a login
   * that has none. Null without a login. Version 4.
   */
  granter(req: Request, claimed?: unknown): { session: string; device: string | null } | null;
  /** Who is asking: the last proxy hop, else the socket's address. Version 4. */
  source(req: Request): string;
  /** The sign-in lockout every login shares: whether `source` is locked out, and counting a failure. Version 4. */
  lockout: { locked(source: string): boolean; failed(source: string): void };
  /** The request's bearer token (a login's or the tool token), if it has one. Version 4. */
  bearerToken(req: Request): string | null;
  /**
   * Whether `password` is the sign-in password of the request's login
   * account (one scrypt however it fails; false without a login).
   * Counts nothing: the caller decides what a failure costs. Version 4
   * (2026-11-13, only added).
   */
  verifyPassword(req: Request, password: string): Promise<boolean>;
};

/**
 * One-use pairing codes, the ones `hestia pair` gives: a module hands
 * one to the user's own login to bring another device in. Version 4.
 */
export type ModulePairingPort = {
  issue(grantedBy?: ModulePairingGrant): string;
  status(code: string): ModulePairingStatus;
  /** Ends a code not used yet; false when there is none. */
  cancel(code: string): boolean;
  /** Signs out the login a used code became; false when there is none. */
  revoke(code: string): boolean;
  /** Writes the logins signed out so far to disk. */
  persistRevocations(): Promise<void>;
  /** How long a code lasts. */
  ttlMs: number;
  /** A backend address a pairing link can carry (https, or http to this machine), tidied; null when the app would refuse it. */
  backendUrl(input: string): string | null;
  /**
   * The one switch for 讓新裝置登入 (docs/specs/connect-simplify.md phase
   * 3): whether a signed-in device may bring another in, whichever way.
   * Version 4 (2026-11-11, only added).
   */
  joining: { load(): Promise<{ enabled: boolean }>; save(state: { enabled: boolean }): Promise<void> };
};
