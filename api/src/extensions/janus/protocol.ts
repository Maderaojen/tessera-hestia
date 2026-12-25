import { z } from 'zod';

// Janus's `manage` protocol, version 1 (Janus 0.2.0, core/manage.py):
// what Hestia reads of it. `manage list` has every field the older
// `paths --json` and `list --json` had between them, so one call is enough.

export const MANAGE_PROTOCOL_VERSION = 1;

export const manageCapabilities = z.object({ protocolVersion: z.literal(MANAGE_PROTOCOL_VERSION), version: z.string(), capabilities: z.array(z.string()) });

export const manageRow = z.object({
  name: z.string(), provider: z.string(), home: z.string(),
  command: z.string().optional(), label: z.string().optional(), source: z.string().optional(), state: z.string().optional(),
  installed: z.boolean().optional(), commandReady: z.boolean().optional(), conversation_root: z.string().optional(),
});
export type ManageRow = z.infer<typeof manageRow>;

export const manageList = z.object({ protocolVersion: z.literal(MANAGE_PROTOCOL_VERSION), profiles: z.array(z.unknown()) });

/** The refusals `manage create` answers with (its JSON `error.code`); anything else is a failure. */
export const MANAGE_ERRORS = new Set(['profile_exists', 'command_exists', 'invalid_name', 'invalid_label', 'cli_missing', 'unsupported_provider', 'invalid_registry']);

// Janus names a CLI by its command (`agy`); Hestia by the product provider
// whose runtime runs it (`gemini`, runtimes/agy.ts). Rows are read into
// Hestia's names here and `manage create` is given Janus's, so nothing past
// this folder knows Janus's names (Janus 0.3.0, `manage capabilities`).
const FROM_JANUS: Readonly<Record<string, string>> = { agy: 'gemini' };
const TO_JANUS: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(FROM_JANUS).map(([janus, hestia]) => [hestia, janus]));

/** The Hestia provider of a Janus row's provider. */
export function hestiaProvider(janusProvider: string): string {
  return FROM_JANUS[janusProvider] ?? janusProvider;
}

/** The provider name Janus takes for a Hestia provider. */
export function janusProvider(provider: string): string {
  return TO_JANUS[provider] ?? provider;
}
