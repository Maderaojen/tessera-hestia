import { PROFILE_LABEL_MAX, PROFILE_NAME_PATTERN, type CreateProviderProfile, type ProviderCatalog, type ProviderProfile } from '../../contract/providers.js';
import type { AccountSource, ManageStatus, ModuleHost, SourceAccount } from '../../module-host/types.js';

// Account management's rules, on the core's account sources only (ADR
// 0044): no Express, child processes, filesystem or UI here.

export class ProviderError extends Error {
  constructor(readonly code: string, readonly status = 400) { super(code); }
}

export type ProviderServiceDeps = {
  /** The CLIs' own default accounts. */
  native(): Promise<ProviderProfile[]>;
  /** Every source's accounts (the core's shared reading); `refresh` asks again. */
  accounts(refresh?: boolean): Promise<{ accounts: SourceAccount[]; problems: { source: string; code: string }[] }>;
  /** The sources that can add accounts; the first is the one used. */
  manageable(): AccountSource[];
  /** A source's account as a profile (its launch option id, its login kind). */
  profileOf(account: SourceAccount): ProviderProfile;
  providers: { id: string; label: string }[];
  changed(): Promise<void>;
  /** A source's refusal, told from any other error (ModuleHost accounts.sourceErrorOf). */
  sourceErrorOf: ModuleHost['accounts']['sourceErrorOf'];
};

export function validateProfile(input: unknown): CreateProviderProfile {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProviderError('invalid_request');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((key) => !['provider', 'name', 'label', 'command'].includes(key))) throw new ProviderError('invalid_request');
  const { provider, name, label, command } = value;
  if (typeof provider !== 'string' || typeof name !== 'string' || typeof command !== 'string' || typeof label !== 'string'
    || !/^[a-z][a-z0-9-]{0,30}$/.test(provider) || !PROFILE_NAME_PATTERN.test(name)
    || !PROFILE_NAME_PATTERN.test(command) || !label.trim() || label.length > PROFILE_LABEL_MAX || [...label].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
    throw new ProviderError('invalid_request');
  }
  return { provider, name, label: label.trim(), command };
}

/** A source's refusal as the API answers it: a fixed reason, never the program's own output. */
function fromSource(error: unknown, sourceErrorOf: ProviderServiceDeps['sourceErrorOf']): never {
  if (error instanceof ProviderError) throw error;
  const refused = sourceErrorOf(error);
  if (refused) throw new ProviderError(refused.code, { invalid: 400, conflict: 409, unavailable: 409, failed: 503 }[refused.kind]);
  throw new ProviderError('source_failed', 503);
}

const MULTI_ACCOUNT_STATE = { missing: 'available', ready: 'ready', needs_update: 'needs_update', unavailable: 'unavailable' } as const;
const LEGACY_STATE = { missing: 'missing', ready: 'compatible', needs_update: 'upgrade_required', unavailable: 'unavailable' } as const;

export function createProviderService(deps: ProviderServiceDeps) {
  // Installation and creation cannot race inside this process. A source
  // may also lock its own registry across processes.
  let writing = false;
  async function write<T>(action: () => Promise<T>): Promise<T> {
    if (writing) throw new ProviderError('operation_busy', 409);
    writing = true;
    try { return await action(); } finally { writing = false; }
  }
  const manager = () => deps.manageable()[0] ?? null;
  async function statusOf(source: AccountSource | null): Promise<ManageStatus> {
    if (!source?.manage) return { state: 'unavailable', version: null, canEnable: false };
    try { return await source.manage.status(); } catch { return { state: 'unavailable', version: null, canEnable: false }; }
  }
  async function catalog(refresh = false): Promise<ProviderCatalog> {
    const source = manager();
    const [status, native, found] = await Promise.all([statusOf(source), deps.native(), deps.accounts(refresh)]);
    // Another source's accounts are listed too (it can't add any here).
    const managed = found.accounts.filter((account) => account.source !== 'native').map(deps.profileOf);
    // Its accounts couldn't be read: say so rather than offer to add more.
    const state = source && status.state === 'ready' && found.problems.some((problem) => problem.source === source.id) ? 'unavailable' : status.state;
    const canCreate = (provider: string) => state === 'ready' && native.some((p) => p.provider === provider && p.installed);
    return {
      janus: source ? { state: LEGACY_STATE[state], version: status.version, canInstall: status.canEnable } : { state: 'missing', version: null, canInstall: false },
      multiAccount: { state: source ? MULTI_ACCOUNT_STATE[state] : 'unavailable', canEnable: status.canEnable && !!source?.manage?.enable },
      profiles: [...native, ...managed],
      providers: deps.providers.map((provider) => ({ ...provider,
        installed: native.some((p) => p.provider === provider.id && p.installed),
        canCreate: canCreate(provider.id),
      })),
    };
  }
  return {
    catalog: () => catalog(),
    create(input: unknown) {
      return write(async () => {
        const parsed = validateProfile(input);
        if (!deps.providers.some((p) => p.id === parsed.provider)) throw new ProviderError('unsupported_provider');
        const source = manager();
        if (!source?.manage || (await statusOf(source)).state !== 'ready') throw new ProviderError('multi_account_unavailable', 409);
        const account = await source.manage.create(parsed).catch((error: unknown) => fromSource(error, deps.sourceErrorOf));
        // A refresh failure must not turn a successful write into a failed create.
        await deps.changed().catch(() => undefined);
        return deps.profileOf(account);
      });
    },
    install() {
      return write(async () => {
        const source = manager();
        const status = await statusOf(source);
        if (status.state === 'ready') return catalog();
        if (!source?.manage?.enable || !status.canEnable) throw new ProviderError('install_unavailable', 409);
        await source.manage.enable().catch((error: unknown) => fromSource(error, deps.sourceErrorOf));
        await deps.changed().catch(() => undefined);
        return catalog(true);
      });
    },
  };
}
export type ProviderService = ReturnType<typeof createProviderService>;
