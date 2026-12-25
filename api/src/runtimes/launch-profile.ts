import type { RuntimeId } from '../contract/runtimes.js';
import type { Provider } from '../records/types.js';

// What a launch option is made of (launch-profiles/ lists them; launch.ts
// and move-in.ts work from one).

export type NativeProfile = { id: string; provider: Provider; runtimeId: RuntimeId; label: string; source: 'native'; executable: string; args: string[] };
/** An account an extension's source has (accounts/), launched through that source. */
export type AccountProfile = {
  id: string; provider: Provider; runtimeId?: RuntimeId; label: string; source: string; profileName: string;
  home: string; conversationRoot: string;
  // What a snapshot records as its delegate's executable (a fallback; the
  // source decides at launch).
  executable: string;
};
export type LaunchProfile = NativeProfile | AccountProfile;
