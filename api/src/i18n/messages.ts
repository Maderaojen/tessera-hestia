// Every text file, imported one by one so the compiler copies them into
// dist/ and types their keys: a mistyped key fails to compile (t and prompt
// only take these). scripts/check-i18n.mjs fails when a file is missing here.
import zhAccount from './locales/zh-TW/account.json' with { type: 'json' };
import zhCli from './locales/zh-TW/cli.json' with { type: 'json' };
import zhContinuity from './locales/zh-TW/continuity.json' with { type: 'json' }; // extension:continuity
import zhDelegation from './locales/zh-TW/delegation.json' with { type: 'json' };
import zhFork from './locales/zh-TW/fork.json' with { type: 'json' };
import zhFormat from './locales/zh-TW/format.json' with { type: 'json' };
import zhSessionMention from './locales/zh-TW/sessionMention.json' with { type: 'json' }; // extension:session-mention
import zhNoticeLog from './locales/zh-TW/noticeLog.json' with { type: 'json' }; // extension:notice-log
import zhHostFiles from './locales/zh-TW/hostFiles.json' with { type: 'json' }; // extension:host-files
import zhHostMaintenance from './locales/zh-TW/hostMaintenance.json' with { type: 'json' }; // extension:host-maintenance
import zhAppPreviews from './locales/zh-TW/appPreviews.json' with { type: 'json' }; // extension:app-previews
import zhHostStatus from './locales/zh-TW/hostStatus.json' with { type: 'json' }; // extension:host-status
import zhLaunch from './locales/zh-TW/launch.json' with { type: 'json' };
import zhModel from './locales/zh-TW/model.json' with { type: 'json' };
import zhProjects from './locales/zh-TW/projects.json' with { type: 'json' };
import zhRelocation from './locales/zh-TW/relocation.json' with { type: 'json' };
import zhPush from './locales/zh-TW/push.json' with { type: 'json' };
import zhSession from './locales/zh-TW/session.json' with { type: 'json' };
import zhSpawn from './locales/zh-TW/spawn.json' with { type: 'json' };
import zhUsage from './locales/zh-TW/usage.json' with { type: 'json' };
import enAccount from './locales/en-US/account.json' with { type: 'json' };
import enCli from './locales/en-US/cli.json' with { type: 'json' };
import enContinuity from './locales/en-US/continuity.json' with { type: 'json' }; // extension:continuity
import enDelegation from './locales/en-US/delegation.json' with { type: 'json' };
import enFork from './locales/en-US/fork.json' with { type: 'json' };
import enFormat from './locales/en-US/format.json' with { type: 'json' };
import enSessionMention from './locales/en-US/sessionMention.json' with { type: 'json' }; // extension:session-mention
import enNoticeLog from './locales/en-US/noticeLog.json' with { type: 'json' }; // extension:notice-log
import enHostFiles from './locales/en-US/hostFiles.json' with { type: 'json' }; // extension:host-files
import enHostMaintenance from './locales/en-US/hostMaintenance.json' with { type: 'json' }; // extension:host-maintenance
import enAppPreviews from './locales/en-US/appPreviews.json' with { type: 'json' }; // extension:app-previews
import enHostStatus from './locales/en-US/hostStatus.json' with { type: 'json' }; // extension:host-status
import enLaunch from './locales/en-US/launch.json' with { type: 'json' };
import enModel from './locales/en-US/model.json' with { type: 'json' };
import enProjects from './locales/en-US/projects.json' with { type: 'json' };
import enRelocation from './locales/en-US/relocation.json' with { type: 'json' };
import enPush from './locales/en-US/push.json' with { type: 'json' };
import enSession from './locales/en-US/session.json' with { type: 'json' };
import enSpawn from './locales/en-US/spawn.json' with { type: 'json' };
import enUsage from './locales/en-US/usage.json' with { type: 'json' };
import promptCliContext from './prompts/cliContext.json' with { type: 'json' };
import promptContinuity from './prompts/continuity.json' with { type: 'json' }; // extension:continuity
import promptDelegation from './prompts/delegation.json' with { type: 'json' };
import promptFork from './prompts/fork.json' with { type: 'json' };
import promptRecap from './prompts/recap.json' with { type: 'json' }; // extension:recap
import promptSessionNaming from './prompts/sessionNaming.json' with { type: 'json' }; // extension:session-naming
import promptConversationSearch from './prompts/conversationSearch.json' with { type: 'json' }; // extension:conversation-search
import promptTranscript from './prompts/transcript.json' with { type: 'json' };
import promptUpstream from './prompts/upstream.json' with { type: 'json' };
import promptSessionMention from './prompts/sessionMention.json' with { type: 'json' }; // extension:session-mention
import promptAppPreviews from './prompts/appPreviews.json' with { type: 'json' }; // extension:app-previews
import promptNoticeLog from './prompts/noticeLog.json' with { type: 'json' }; // extension:notice-log

// An extension's own text file sits on its own tagged line, so taking the
// extension out (scripts/check-extension-removal.mjs) takes these too.
const ZH = [zhAccount, zhCli, zhDelegation, zhFork, zhFormat, zhLaunch, zhModel, zhProjects, zhPush, zhRelocation, zhSession, zhSpawn, zhUsage,
  zhContinuity, // extension:continuity
  zhHostStatus, // extension:host-status
  zhHostMaintenance, // extension:host-maintenance
  zhAppPreviews, // extension:app-previews
  zhHostFiles, // extension:host-files
  zhSessionMention, // extension:session-mention
  zhNoticeLog, // extension:notice-log
] as const;
const PROMPT_FILES = [promptCliContext, promptDelegation, promptFork, promptTranscript, promptUpstream,
  promptRecap, // extension:recap
  promptContinuity, // extension:continuity
  promptSessionNaming, // extension:session-naming
  promptConversationSearch, // extension:conversation-search
  promptSessionMention, // extension:session-mention
  promptAppPreviews, // extension:app-previews
  promptNoticeLog, // extension:notice-log
] as const;

/** A key of the text a person reads (locales/zh-TW, the same in en-US). */
export type MessageKey = keyof typeof zhAccount | keyof typeof zhCli | keyof typeof zhDelegation
  | keyof typeof zhContinuity // extension:continuity
  | keyof typeof zhHostStatus // extension:host-status
  | keyof typeof zhHostMaintenance // extension:host-maintenance
  | keyof typeof zhAppPreviews // extension:app-previews
  | keyof typeof zhHostFiles // extension:host-files
  | keyof typeof zhSessionMention // extension:session-mention
  | keyof typeof zhNoticeLog // extension:notice-log
  | keyof typeof zhFork | keyof typeof zhFormat | keyof typeof zhLaunch | keyof typeof zhModel | keyof typeof zhProjects | keyof typeof zhPush | keyof typeof zhRelocation | keyof typeof zhSession
  | keyof typeof zhSpawn | keyof typeof zhUsage;
/** A key of the text written for an LLM or a CLI (prompts/). */
export type PromptKey = keyof typeof promptCliContext | keyof typeof promptDelegation | keyof typeof promptFork
  | keyof typeof promptTranscript | keyof typeof promptUpstream
  | keyof typeof promptRecap // extension:recap
  | keyof typeof promptContinuity // extension:continuity
  | keyof typeof promptSessionNaming // extension:session-naming
  | keyof typeof promptSessionMention // extension:session-mention
  | keyof typeof promptAppPreviews // extension:app-previews
  | keyof typeof promptNoticeLog // extension:notice-log
  | keyof typeof promptConversationSearch; // extension:conversation-search

type Dictionary = Record<string, string>;
const merge = (files: readonly object[]): Dictionary => Object.assign({}, ...files) as Dictionary;

export const MESSAGES: Record<'zh-TW' | 'en-US', Dictionary> = {
  'zh-TW': merge(ZH),
  'en-US': merge([enAccount, enCli, enDelegation, enFork, enFormat, enLaunch, enModel, enProjects, enPush, enRelocation, enSession, enSpawn, enUsage,
    enContinuity, // extension:continuity
    enHostStatus, // extension:host-status
    enHostMaintenance, // extension:host-maintenance
    enAppPreviews, // extension:app-previews
    enHostFiles, // extension:host-files
    enSessionMention, // extension:session-mention
    enNoticeLog, // extension:notice-log
  ]),
};

export const PROMPTS: Dictionary = merge(PROMPT_FILES);
