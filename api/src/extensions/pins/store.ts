import path from 'node:path';
import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import { PINS_MAX, type FilePinDto, type HostPins, type PinKind } from '../../contract/pins.js';

// The host's pins (contract/pins.ts), in a file of their own (pins.json
// under the state folder; each state folder its own: dev and stable never
// share them). `version` is the file's format. A pin is told apart by one
// string, its key: a session's id; a file's `<project>\n<path>`, or its
// whole path when in no project (which always starts with `/`, a
// project's path never does). No Express here: the router and the tests
// use these as they are.

export type PinsFile = { version: 1; sessions: string[]; files: FilePinDto[] };

export const EMPTY_PINS: PinsFile = { version: 1, sessions: [], files: [] };

/** Where the file is, in the state folder the host gives. */
export const pinsPath = (stateDir: string): string => path.join(stateDir, 'pins.json');

const MAX_ID = 200;
const MAX_PATH = 4096;

/** A session's id as asked; null when it isn't one. */
export function sessionPinOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID && !/[\s/\0]/.test(value) ? value : null;
}

/** A file pin as asked: a project's (relative path, no `..`) or a whole path; null when it isn't one. */
export function filePinOf(value: unknown): FilePinDto | null {
  if (!value || typeof value !== 'object') return null;
  const { project, path: at } = value as { project?: unknown; path?: unknown };
  if (typeof at !== 'string' || !at || at.length > MAX_PATH || at.includes('\0')) return null;
  if (project === null || project === undefined) {
    if (!at.startsWith('/')) return null;
    const whole = path.posix.normalize(at);
    return { project: null, path: whole.length > 1 ? whole.replace(/\/+$/, '') : whole };
  }
  if (typeof project !== 'string' || !project || project.length > MAX_ID || project.includes('\n') || at.startsWith('/')) return null;
  if (at.split('/').some((part) => part === '..')) return null;
  return { project, path: at };
}

/** A pin of `kind` as asked, by its key; null when it isn't one. */
export function pinKeyOf(kind: PinKind, value: unknown): string | null {
  if (kind === 'sessions') return sessionPinOf(value);
  const pin = filePinOf(value);
  return pin ? filePinKey(pin) : null;
}

export const filePinKey = (pin: FilePinDto): string => (pin.project ? `${pin.project}\n${pin.path}` : pin.path);

export function filePinOfKey(key: string): FilePinDto {
  const cut = key.indexOf('\n');
  return cut < 0 ? { project: null, path: key } : { project: key.slice(0, cut), path: key.slice(cut + 1) };
}

/** The keys of a kind's pins, in their order. */
export function keysOf(file: PinsFile, kind: PinKind): string[] {
  return kind === 'sessions' ? [...file.sessions] : file.files.map(filePinKey);
}

/** The file with a kind's pins these keys. */
export function withKeys(file: PinsFile, kind: PinKind, keys: readonly string[]): PinsFile {
  return kind === 'sessions' ? { ...file, sessions: [...keys] } : { ...file, files: keys.map(filePinOfKey) };
}

/** The keys with `key` put before `before` (one of them), else last; moved when it is there already. */
export function placed(keys: readonly string[], key: string, before: string | null): string[] {
  const rest = keys.filter((entry) => entry !== key);
  const at = before ? rest.indexOf(before) : -1;
  return at < 0 ? [...rest, key] : [...rest.slice(0, at), key, ...rest.slice(at)];
}

function decodeList(raw: unknown, kind: PinKind): string[] {
  const keys: string[] = [];
  if (Array.isArray(raw)) for (const entry of raw) { const key = pinKeyOf(kind, entry); if (key && !keys.includes(key)) keys.push(key); }
  return keys.slice(0, PINS_MAX);
}

function decode(value: unknown): PinsFile {
  const raw = typeof value === 'object' && value !== null ? (value as Partial<Record<PinKind, unknown>>) : {};
  return withKeys({ ...EMPTY_PINS, sessions: decodeList(raw.sessions, 'sessions') }, 'files', decodeList(raw.files, 'files'));
}

export function pinsStore(file: string): JsonFileStore<PinsFile> {
  return jsonFileStore({ path: file, empty: () => ({ version: 1, sessions: [], files: [] }), decode });
}

/** The file as the API answers it. */
export const hostPinsOf = (file: PinsFile): HostPins => ({ sessions: [...file.sessions], files: file.files.map((pin) => ({ ...pin })) });
