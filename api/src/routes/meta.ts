import { readFileSync } from 'node:fs';
import { Router } from 'express';
import { API_CAPABILITIES, CONTRACT_VERSION, type ApiMeta, type LaunchOption, type MultiplexerMeta, type RuntimeCapability, type RuntimeMeta } from '../contract/index.js';
import { nativeProfiles } from '../launch-profiles/index.js';
import { runtimeDrivers, type RuntimeDriver } from '../runtimes/index.js';
import { supportedPermissionModes, unavailablePermissionModes } from '../runtimes/launch.js';
import { launchScreenSpec } from '../runtimes/launch-screen.js';

// What the driver declares, as capabilities a client can branch on instead
// of knowing which runtime can do what.
export function runtimeCapabilities(driver: RuntimeDriver): RuntimeCapability[] {
  const capabilities: RuntimeCapability[] = [];
  if (driver.resume.kind === 'in_place' && driver.buildResume) capabilities.push('resume');
  if (driver.buildExitPlan().status === 'supported') capabilities.push('clear');
  if (driver.interruptReply) capabilities.push('interrupt');
  if (launchScreenSpec(driver, 'workspace_trust')) capabilities.push('startup_prompt');
  if (driver.accountStatus) capabilities.push('quota');
  // `janus`: the same, for apps older than account_homes (until contract v2).
  if (driver.accountHome) capabilities.push('account_homes', 'janus');
  if (driver.listSubagents) capabilities.push('subagents');
  if (driver.models) capabilities.push('model_switch');
  if (driver.readLimitHit) capabilities.push('limit_hit');
  if (driver.launchName) capabilities.push('launch_name');
  if (driver.relocateConversations) capabilities.push('relocate_conversations');
  return capabilities;
}

// The package version of this API. Read from the nearest package.json up
// from this file, which sits one level deeper once compiled (dist/src/…)
// than when run from source (src/…).
function readApiVersion(): string {
  for (const relative of ['../../package.json', '../../../package.json']) {
    try {
      const parsed = JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8')) as { name?: string; version?: string };
      if (parsed.name === 'hestia-api' && typeof parsed.version === 'string') return parsed.version;
    } catch { /* try the next level */ }
  }
  return 'unknown';
}

const API_VERSION = readApiVersion();

/** What /meta reads of a loaded module (a HestiaModule fits it); named here
 * so routes/ needn't import module-host/, which imports routes/. */
export type MetaModule = { readonly id: string; readonly capabilities: readonly string[] };

/** GET /meta's answer: Hestia's own features plus those of the modules loaded. */
export function apiMeta(modules: readonly MetaModule[] = [], installId?: string, multiplexer?: MultiplexerMeta, addresses?: string[]): ApiMeta {
  const runtimes: RuntimeMeta[] = runtimeDrivers().map((driver) => ({
    id: driver.runtimeId, provider: driver.provider, label: driver.label, capabilities: runtimeCapabilities(driver),
    permissionModes: supportedPermissionModes(driver),
    ...(Object.keys(unavailablePermissionModes(driver)).length ? { permissionModesUnavailable: unavailablePermissionModes(driver) } : {}),
  }));
  // The configured executables and args stay private: only what a launch
  // option shows.
  const nativeLaunchOptions: LaunchOption[] = nativeProfiles().map(({ id, provider, runtimeId, label, source }) => ({ id, provider, runtimeId, label, source }));
  // The optional features this backend has (contract/meta.ts API_CAPABILITIES, the one list),
  // for a client to decide on rather than guessing from the backend's version; a loaded module adds its own.
  const capabilities = [...new Set<string>([...API_CAPABILITIES, ...modules.flatMap((module) => module.capabilities)])];
  return {
    apiVersion: API_VERSION, contractVersion: CONTRACT_VERSION, capabilities, modules: modules.map((module) => module.id), runtimes, nativeLaunchOptions,
    ...(installId ? { identity: { installId } } : {}),
    ...(multiplexer ? { multiplexer } : {}),
    ...(addresses ? { addresses } : {}),
  };
}

// `multiplexer`: handed in by server.ts, as a route doesn't reach the multiplexer itself.
export function metaRouter(modules: readonly MetaModule[] = [], installId?: () => string, multiplexer?: () => MultiplexerMeta, addresses?: () => string[]): Router {
  const router = Router();
  router.get('/', (_req, res) => {
    res.json(apiMeta(modules, installId?.(), multiplexer?.(), addresses?.()));
  });
  return router;
}
