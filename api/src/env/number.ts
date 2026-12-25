import { ENV_DEFAULTS } from './schema.js';

/**
 * A variable's whole number, between `min` and `max`; blank, absent or
 * anything else is its default, said once in the log when it was set to
 * something that isn't one. Never NaN: `count >= NaN` is never true, so a
 * mistyped login limit used to turn the lockout off.
 */
export function envNumber(name: keyof typeof ENV_DEFAULTS, { min, max = Number.MAX_SAFE_INTEGER }: { min: number; max?: number }, env: NodeJS.ProcessEnv = process.env): number {
  const set = env[name]?.trim();
  if (!set) return ENV_DEFAULTS[name];
  const value = Number(set);
  if (Number.isSafeInteger(value) && value >= min && value <= max) return value;
  console.error(`[config] env_number_invalid ${name}: not a whole number from ${min}; using ${ENV_DEFAULTS[name]}`);
  return ENV_DEFAULTS[name];
}
