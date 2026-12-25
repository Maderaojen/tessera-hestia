import type { RepoIdentity } from '../../contract/repoIdentity.js';

// The projects, and what paired hosts read of each other.
// Part of the module host's types: modules reach it through ../types.ts.

/** A paired host's question to a share: which of its answers, and its query. */
export type ModulePeerRequest = { share: string; what: string; query?: Record<string, string>; maxBytes: number };

export type ModulePeerAnswer = { ok: true; body: unknown } | { ok: false; code: string };

/** Something of this host a paired host may read, with a token given for it (`id` is the token's scope). */
export type ModulePeerShare = {
  id: string;
  /** The JSON answer, or null: nothing by that name now (or it is turned off). */
  answer(what: string, query: Readonly<Record<string, string>>): Promise<unknown>;
};

export type ModulePeerReader = {
  /** The hosts this one reads. */
  hosts(): Promise<{ installId: string; label: string }[]>;
  /** One question to one of them; its JSON as it came — another host's, to be checked — or a fixed code why not. */
  read(installId: string, request: ModulePeerRequest): Promise<ModulePeerAnswer>;
};

export type ModulePeers = ModulePeerReader & {
  /** Offers a share until the returned function is called. */
  offer(share: ModulePeerShare): () => void;
  offered(id: string): ModulePeerShare | null;
  /** The module keeping the tokens: how the others are read. */
  provide(reader: ModulePeerReader): () => void;
};

export type ModuleProjectsPort = {
  /** Whether a project (the inbox counts) exists and isn't deleted. */
  exists(id: string): Promise<boolean>;
  /** The projects not deleted, by id and name. Version 4. */
  list(): Promise<{ id: string; name: string }[]>;
  /**
   * A project's folders, its root first, then its related folders; null when there is no
   * such project (or it is deleted). The inbox has none. Version 4
   * (2026-11-13, only added; optional, so a stand-in host made before
   * it still is one: a module reads its absence as no folders).
   */
  folders?(id: string): Promise<string[] | null>;
  /**
   * The project `folder` belongs to, by the projects' one rule
   * (contract/projectFolders.ts projectOfFolder: the closest folder, a
   * root before a related one); null when none holds it. Version 4 (2026-12-14,
   * only added; optional as folders is: a module reads its absence as no
   * project, ADR 0112).
   */
  ofFolder?(folder: string): Promise<string | null>;
  /**
   * The project a clone outside every project's folders belongs to: the one
   * project whose root has the same git remote (projects/cloneOf.ts); null
   * when none or more than one does. For reports from the host's own tools,
   * which run in their own clones (fleet's schedules, Q-T1555). Version 4
   * (2026-12-20, only added; optional: a module reads its absence as none).
   */
  ofClone?(folder: string): Promise<string | null>;
  /**
   * Which repository the project's root is, the same on every host
   * (contract/repoIdentity.ts); null when it can't be told for sure.
   * Optional, added 2026-12-24.
   */
  identity?(id: string): Promise<RepoIdentity | null>;
};
