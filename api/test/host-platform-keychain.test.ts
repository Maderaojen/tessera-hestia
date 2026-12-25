import { describe, expect, it } from 'vitest';
import { parseKeychainModifiedAt } from '../src/host-platform/darwin.js';
import { createDarwinPlatform, createLinuxPlatform, createUnsupportedPlatform } from '../src/host-platform/index.js';
import type { CommandRunner } from '../src/host-platform/types.js';

// `security find-generic-password -s <service>` without -w: the item's
// attributes only, as macOS 26.7 prints them (2026-11-19). The secret is
// never asked for, so nothing here can hold it.
const ATTRIBUTES = `keychain: "/Users/someone/Library/Keychains/login.keychain-db"
version: 512
class: "genp"
attributes:
    0x00000007 <blob>="Claude Code-credentials"
    0x00000008 <blob>=<NULL>
    "acct"<blob>="someone"
    "cdat"<timedate>=0x32303236303931303036353633335A00  "20260910065633Z\\000"
    "mdat"<timedate>=0x32303236313131393130313832305A00  "20261119101820Z\\000"
    "svce"<blob>="Claude Code-credentials"
`;

describe('macOS Keychain: when an item last changed', () => {
  it('reads mdat (UTC) out of the attributes, and nothing for anything else', () => {
    expect(parseKeychainModifiedAt(ATTRIBUTES)).toBe(Date.parse('2026-11-19T10:18:20Z'));
    expect(parseKeychainModifiedAt(ATTRIBUTES.replace(/.*"mdat".*\n/, ''))).toBeNull();
    expect(parseKeychainModifiedAt('    "mdat"<timedate>=<NULL>\n')).toBeNull();
    expect(parseKeychainModifiedAt('')).toBeNull();
  });

  it('asks security for the attributes only (never -w), and is null when it fails', async () => {
    const calls: string[][] = [];
    const run: CommandRunner = async (file, args) => {
      calls.push([file, ...args]);
      if (args.includes('missing')) throw new Error('exit 44');
      return ATTRIBUTES;
    };
    const keychain = createDarwinPlatform({ run }).keychain;
    expect(await keychain.itemModifiedAt('Claude Code-credentials')).toBe(Date.parse('2026-11-19T10:18:20Z'));
    expect(await keychain.itemModifiedAt('missing')).toBeNull();
    expect(calls[0]).toEqual(['security', 'find-generic-password', '-s', 'Claude Code-credentials']);
    expect(calls.flat()).not.toContain('-w');
    expect(calls.flat()).not.toContain('-g');
  });

  it('is null where there is no Keychain', async () => {
    const run: CommandRunner = async () => { throw new Error('not expected'); };
    expect(await createLinuxPlatform({ run }).keychain.itemModifiedAt('Claude Code-credentials')).toBeNull();
    expect(await createUnsupportedPlatform({ run }).keychain.itemModifiedAt('Claude Code-credentials')).toBeNull();
  });
});
