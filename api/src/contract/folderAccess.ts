/**
 * Whether the backend may read in the folders the host's system guards
 * (capability folder_access; macOS: Full Disk Access, which only the
 * person at the Mac can grant in System Settings — host-platform-caveats
 * macos.tcc.prompt-blocks). GET /folder-access.
 */
export type FolderAccess = {
  status: 'granted' | 'not_granted' | 'not_applicable' | 'unknown';
  /** The program to grant it to: the backend's own, its real path (not a link to it). */
  executable: string;
};

/**
 * POST /folder-access/show: whether the setting's page came up on the
 * host's screen, and whether `executable` went on the host's clipboard (to
 * paste into the setting's file picker: + → ⌘⇧G → ⌘V on a Mac).
 */
export type FolderAccessShown = { shown: boolean; copied: boolean };
