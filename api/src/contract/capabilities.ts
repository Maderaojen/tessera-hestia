import type { ApiCapability } from './meta.js';
import type { AppPreviewsCapability } from './appPreviews.js';
import type { ConnectPushCapability } from './connectPush.js';
import type { ContinuityCapability } from './continuity.js';
import type { ConversationCompactionsCapability } from './compactions.js';
import type { ConversationFindCapability } from './conversationFind.js';
import type { ConversationSearchCapability } from './conversationSearch.js';
import type { DeployTimelineCapability } from './deployTimeline.js';
import type { DevServersCapability } from './devServers.js';
import type { DeviceApprovalCapability } from './deviceApproval.js';
import type { DeviceInviteCapability } from './deviceInvite.js';
import type { ExternalTmuxCapability } from './externalTmux.js';
import type { FolderMoveCapability } from './folderMove.js';
import type { HostFilesCapability, HostFilesDownloadCapability, HostFilesMkdirCapability } from './hostFiles.js';
import type { HostFilesUnlockCapability } from './hostFileUnlock.js';
import type { HostInstallCapability, HostInstallUpgradeCapability } from './hostInstall.js';
import type { HostMaintenanceCapability } from './hostMaintenance.js';
import type { HostPeersCapability } from './hostPeers.js';
import type { HostStatusCapability } from './hostStatus.js';
import type { NOTICE_EVENTS_CAPABILITY } from './noticeLog.js';
import type { PinsCapability } from './pins.js';
import type { ProjectLinksCapability } from './projectLinks.js';
import type { ProviderManagementCapability } from './providers.js';
import type { RecapCapability } from './recap.js';
import type { ScrollReportCapability } from './scrollReport.js';
import type { SessionColorsCapability } from './sessionColors.js';
import type { SessionMentionCapability } from './sessionMention.js';
import type { SessionNamingCapability } from './sessionNaming.js';
import type { ShellRunsCapability } from './shellRuns.js';
import type { UpkeepCapability } from './upkeep.js';

/**
 * Every capability GET /meta may declare (`capabilities`), the core's and
 * its modules' alike, each defined beside its own contract: the one type a
 * client asks a host's meta with (web lib/hosts/apiMeta.ts hasApiCapability).
 * A new capability is added here too. (A module with a contract of its own
 * adds its type where it is asked.)
 */
export type HostCapability =
  | ApiCapability
  | AppPreviewsCapability
  | ConnectPushCapability
  | ContinuityCapability
  | ConversationCompactionsCapability
  | ConversationFindCapability
  | ConversationSearchCapability
  | DeployTimelineCapability
  | DevServersCapability
  | DeviceApprovalCapability
  | DeviceInviteCapability
  | ExternalTmuxCapability
  | FolderMoveCapability
  | HostFilesCapability
  | HostFilesDownloadCapability
  | HostFilesMkdirCapability
  | HostFilesUnlockCapability
  | HostInstallCapability
  | HostInstallUpgradeCapability
  | HostMaintenanceCapability
  | HostPeersCapability
  | HostStatusCapability
  | typeof NOTICE_EVENTS_CAPABILITY
  | PinsCapability
  | ProjectLinksCapability
  | ProviderManagementCapability
  | RecapCapability
  | ScrollReportCapability
  | SessionColorsCapability
  | SessionMentionCapability
  | SessionNamingCapability
  | ShellRunsCapability
  | UpkeepCapability;
