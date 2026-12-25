// Listeners that are never a dev server:
// Hestia itself, network software, the operating system's own. A data
// table, not checks spread through the code — adding one is a row here,
// with its test in api/test/extensions/dev-servers/classify.test.ts.
// A row matches a listener whose program is one of `programs` (the full
// name from the process table, else the listing's short one), on one of
// `ports` when it gives any; a row with only `ports` matches any program.
// A server a Hestia session started is shown even when a row matches it
// (tier 1 comes first): only the leftovers are filtered.

export type KnownService = {
  id: string;
  programs?: readonly string[];
  ports?: readonly number[];
};

export const KNOWN_SERVICES: readonly KnownService[] = [
  // Hestia's own backends: production and dev (install.sh's default ports,
  // and those our own hosts use; this backend's own port and pid are left out besides, whatever they are).
  { id: 'hestia', ports: [4791, 4792, 8150, 8155] },
  { id: 'tailscale', programs: ['tailscaled', 'Tailscale', 'IPNExtension', 'io.tailscale.ipn.macsys.network-extension'] },
  // macOS: AirPlay receiver (Control Center, 5000 and 7000), Handoff and
  // Continuity (rapportd), Screen Sharing and Remote Management, sharing.
  { id: 'macos-airplay', programs: ['ControlCenter', 'AirPlayXPCHelper'] },
  { id: 'macos-continuity', programs: ['rapportd', 'sharingd', 'remoted', 'UserEventAgent', 'identityservicesd'] },
  { id: 'macos-screen-sharing', programs: ['ARDAgent', 'screensharingd'] },
  { id: 'macos-system', programs: ['launchd', 'mDNSResponder', 'netbiosd', 'kdc'] },
  { id: 'sshd', programs: ['sshd', 'sshd-session'] },
  { id: 'cups', programs: ['cupsd'] },
  { id: 'systemd', programs: ['systemd', 'systemd-resolve', 'systemd-resolved'] },
  { id: 'mail', programs: ['master', 'postfix', 'exim4', 'sendmail'] },
  { id: 'docker', programs: ['docker-proxy', 'dockerd', 'containerd', 'com.docker.backend', 'vpnkit-bridge'] },
  // Android's debug bridge server: started by any adb command, not a dev server.
  { id: 'android-adb', programs: ['adb'], ports: [5037] },
];

/** The known service a listener is, or null. */
export function knownServiceOf(program: string | null, ports: readonly number[], table: readonly KnownService[] = KNOWN_SERVICES): KnownService | null {
  for (const row of table) {
    if (row.programs && (!program || !row.programs.includes(program))) continue;
    if (row.ports && !ports.some((port) => row.ports!.includes(port))) continue;
    if (!row.programs && !row.ports) continue;
    return row;
  }
  return null;
}
