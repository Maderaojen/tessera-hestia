import path from 'node:path';
import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import { isSessionColor, type SessionColor } from '../../contract/sessionColors.js';

// The sessions' colours, in a file of their own (session-colors.json under
// the state folder): taking the extension out leaves nothing of it in the
// sessions' records. `version` is the file's format; a colour this build
// doesn't know (written by a newer one) is kept as it is.

export type SessionColorsFile = { version: 1; colors: Record<string, string> };

/** Where the file is, in the state folder the host gives. */
export const sessionColorsPath = (stateDir: string): string => path.join(stateDir, 'session-colors.json');

function decode(value: unknown): SessionColorsFile {
  const raw = typeof value === 'object' && value !== null ? (value as { colors?: unknown }).colors : undefined;
  const colors: Record<string, string> = {};
  if (typeof raw === 'object' && raw !== null) {
    for (const [id, color] of Object.entries(raw)) if (typeof color === 'string' && color) colors[id] = color;
  }
  return { version: 1, colors };
}

export function sessionColorsStore(file: string): JsonFileStore<SessionColorsFile> {
  return jsonFileStore({ path: file, empty: () => ({ version: 1, colors: {} }), decode });
}

/** The colours this build knows, for the app. */
export function knownColors(colors: Record<string, string>): Record<string, SessionColor> {
  return Object.fromEntries(Object.entries(colors).filter((entry): entry is [string, SessionColor] => isSessionColor(entry[1])));
}
