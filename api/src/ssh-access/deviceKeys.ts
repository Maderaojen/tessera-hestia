// 連線方式 › 加上 (docs/plans/connect-tightening.md 第 4 階段): a device
// paired over another way (Tailscale) adds an SSH way to this host without
// a QR code — the key comes over its login, and what it needs back (where
// sshd is, its host keys) goes the same way, so nothing is compared by eye.
//
// What is written is the same restricted line `hestia connect` writes
// (authorizedKeys.ts, docs/specs/ssh-servers.md §3.3: the lock, every other
// line byte for byte): a forward to this install's port and nothing else.
// Each one is tied to the login that added it, in a small file of its own
// (SSH_DEVICE_KEYS_PATH), so removing that device — 已配對的裝置, the
// device signing out, or 移除 on the way itself — takes its line back.
// Nothing here writes text for a person: refusals are codes.
import { jsonFileStore } from '@maderaojen/json-file-store';
import type { SshDeviceKeyResponse, SshUnavailableReason } from '../contract/sshAccess.js';
import { SSH_DEVICE_KEY_VERSION } from '../contract/sshAccess.js';
import { sshForwardPortFor } from '../ssh-forward/listener.js';
import { accountProblem, devicePorts, keyFileProblem, type SshHostDeps } from './authorize.js';
import { authorizeKey, checkSshDir, KeyFileError, readKeyFile, removeKey, type PublicKey } from './authorizedKeys.js';
import { hostPublicKeys, offeredAddresses, passwordLogin, readSshdConfig, sshdPort, sshdTestEntries, supportsPermitListen, tailscaleAddresses } from './sshdInfo.js';

const FILE_VERSION = 1;
const MAX_ADDRESSES = 6;

/** A key a device added, and the login it came with (LoginSession.id). */
export type DeviceKeyRecord = { login: string; type: string; base64: string; port: number; addedAt: string };

/** Where the records live; one file per install. */
export type DeviceKeyStore = {
  list(): Promise<DeviceKeyRecord[]>;
  /** Changes the list under one in-process turn at a time; returns what `change` returned. */
  update<T>(change: (records: DeviceKeyRecord[]) => { next: DeviceKeyRecord[]; result: T }): Promise<T>;
};

function isRecord(value: unknown): value is DeviceKeyRecord {
  const r = value as DeviceKeyRecord;
  return !!r && typeof r.login === 'string' && typeof r.type === 'string' && typeof r.base64 === 'string'
    && Number.isInteger(r.port) && typeof r.addedAt === 'string';
}

// One it can't read (garbled, a newer version's, no permission) throws
// instead of reading as empty: writing over it would lose every other
// device's record, and with it the way to take their lines back.
function decodeRecords(raw: unknown): DeviceKeyRecord[] {
  const saved = raw as { version?: unknown; keys?: unknown } | null;
  if (saved?.version !== FILE_VERSION || !Array.isArray(saved.keys)) throw new Error(`ssh device keys: not a version ${FILE_VERSION} file`);
  return saved.keys.filter(isRecord);
}

export function fileDeviceKeyStore(file: string): DeviceKeyStore {
  const saved = jsonFileStore<DeviceKeyRecord[]>({
    path: file,
    empty: () => [],
    decode: decodeRecords,
    encode: (keys) => ({ version: FILE_VERSION, keys }),
    mode: 0o600,
  });
  let turn: Promise<unknown> = Promise.resolve();
  return {
    list: () => saved.load(),
    update<T>(change: (records: DeviceKeyRecord[]) => { next: DeviceKeyRecord[]; result: T }): Promise<T> {
      const run = turn.then(async () => {
        const before = await saved.load();
        const { next, result } = change(before);
        if (next !== before) await saved.save(next);
        return result;
      });
      turn = run.catch(() => {});
      return run;
    },
  };
}

/** What this machine's SSH looks like to a device adding it: SshHostDeps and how to ask sshd about passwords. */
export type DeviceKeyDeps = SshHostDeps & {
  store: DeviceKeyStore;
  /** `sshd -T`'s output, or null when it can't run (it often needs root). */
  sshdTest: () => Promise<string | null>;
};

/** Why a key can't be added here, as the API says it. */
export type DeviceKeyRefusal =
  | { code: 'ssh_unavailable'; reason: SshUnavailableReason }
  | { code: 'ssh_key_conflict' }
  | { code: 'ssh_key_unwritable'; chmod: string | null };

/** Whether sshd lets a password in: `sshd -T` first, else its config; null when neither reads. */
export async function sshdPasswordAuth(deps: Pick<DeviceKeyDeps, 'sshdTest' | 'sshdConfigPath'>): Promise<boolean | null> {
  const tested = sshdTestEntries(await deps.sshdTest().catch(() => null));
  if (tested) return passwordLogin(tested);
  return passwordLogin(await readSshdConfig(deps.sshdConfigPath));
}

/**
 * Writes `key`'s restricted line for this install and records it under
 * `login`; answers what the device saves as its SSH way. The checks are
 * hestia connect's (sshPreflight) without its terminal and one-time line.
 */
export async function addDeviceKey(
  key: PublicKey,
  label: string,
  login: string,
  deps: DeviceKeyDeps,
): Promise<{ ok: true; answer: SshDeviceKeyResponse } | { ok: false; refusal: DeviceKeyRefusal }> {
  const no = (refusal: DeviceKeyRefusal) => ({ ok: false as const, refusal });
  const account = await accountProblem(deps);
  if ('problem' in account) return no({ code: 'ssh_unavailable', reason: 'other' });
  const sshPort = sshdPort(account.config);
  const banner = await deps.banner(sshPort);
  if (banner.kind !== 'banner') return no({ code: 'ssh_unavailable', reason: deps.remoteLoginSetting ? 'ssh_off' : 'ssh_missing' });
  const hostKeys = await hostPublicKeys(deps.hostKeyDir);
  if (hostKeys.length === 0) return no({ code: 'ssh_unavailable', reason: 'other' });
  const tailnet = tailscaleAddresses(await deps.tailscaleStatus().catch(() => null));
  const addresses = offeredAddresses(deps.localAddresses(), tailnet, MAX_ADDRESSES);
  const outside = await deps.outsideAddress().catch(() => null);
  if (addresses.length === 0 && !outside) return no({ code: 'ssh_unavailable', reason: 'other' });
  let result: SshDeviceKeyResponse['result'];
  try {
    await checkSshDir(deps.files);
    await readKeyFile(deps.files);
    const outcome = await authorizeKey(deps.files, key, devicePorts(deps), label, deps.now(), { line: { noListen: supportsPermitListen(banner) } });
    if (outcome.result === 'present_unrestricted' || outcome.result === 'present_other') return no({ code: 'ssh_key_conflict' });
    result = outcome.result;
  } catch (error) {
    if (error instanceof KeyFileError) {
      const problem = keyFileProblem(error);
      return no({ code: 'ssh_key_unwritable', chmod: problem.code === 'key_file' ? problem.chmod : null });
    }
    throw error;
  }
  const port = deps.hestiaPort;
  const forwardPort = deps.forwardPort();
  await deps.store.update((records) => {
    const same = (r: DeviceKeyRecord) => r.login === login && r.type === key.type && r.base64 === key.base64 && r.port === port;
    if (records.some(same)) return { next: records, result: null };
    return { next: [...records, { login, type: key.type, base64: key.base64, port, addedAt: deps.now().toISOString() }], result: null };
  });
  return {
    ok: true,
    answer: {
      version: SSH_DEVICE_KEY_VERSION,
      result,
      username: deps.username,
      sshPort,
      hostKeys,
      addresses,
      outside,
      hestiaPort: port,
      ...(forwardPort !== null ? { forwardPort } : {}),
      passwordAuth: await sshdPasswordAuth(deps),
    },
  };
}

/**
 * Takes back every line `login` added on this install's port, and `named`
 * (the device's own key, sent with 連線方式 › 移除: a way added by a QR code
 * has no record): each one's permitopen for the port and the SSH
 * listener's (the whole line when they were all it had), only on lines
 * Hestia wrote (authorizedKeys.ts planRemoveKey). The listener's port is
 * the one it is set to (listenerPort; absent: the fixed rule's,
 * sshForwardPortFor), whether it listens now or not, so
 * a device taken back keeps neither. A key another login added too stays.
 * The login's records go, whatever the file held. How many lines changed.
 */
export async function removeDeviceKeys(
  login: string,
  deps: Pick<DeviceKeyDeps, 'store' | 'files' | 'hestiaPort' | 'listenerPort' | 'now'>,
  named: { type: string; base64: string } | null = null,
): Promise<number> {
  const all = (await deps.store.list()).filter((r) => r.port === deps.hestiaPort);
  const mine = all.filter((r) => r.login === login);
  const keys = [...mine, ...(named ? [named] : [])]
    .filter((key, index, list) => list.findIndex((other) => other.type === key.type && other.base64 === key.base64) === index);
  if (keys.length === 0) return 0;
  // Another login holding the same key (the same device paired twice) keeps it.
  const others = all.filter((r) => r.login !== login);
  let removed = 0;
  for (const key of keys) {
    if (others.some((r) => r.type === key.type && r.base64 === key.base64)) continue;
    const { result } = await removeKey(deps.files, key, [deps.hestiaPort, deps.listenerPort ?? sshForwardPortFor(deps.hestiaPort)], deps.now());
    if (result === 'removed' || result === 'narrowed') removed += 1;
  }
  if (mine.length > 0) await deps.store.update((records) => ({ next: records.filter((r) => !(r.login === login && r.port === deps.hestiaPort)), result: null }));
  return removed;
}
