import type { Delegation } from '../contract/delegation.js';
import type { Fork } from '../contract/fork.js';

// The delegations' and branch lines' records, as spawn/ reads them (the
// worktree roots, roots.ts). A port, not an import: delegation/ and fork/
// build on spawn/, so spawn/ never imports them. spawn/wiring.ts
// wireSpawn() provides it, from main.ts and server.ts createApp().

export type SpawnedRecords = {
  delegations(): Promise<Delegation[]>;
  forks(): Promise<Fork[]>;
};

let provided: SpawnedRecords | null = null;

export function provideSpawnedRecords(records: SpawnedRecords): void {
  provided = records;
}

export function spawnedRecords(): SpawnedRecords {
  if (!provided) throw new Error('spawn: the delegation and branch line records were never provided (spawn/wiring.ts wireSpawn)');
  return provided;
}
