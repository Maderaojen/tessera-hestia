import { agyRuntime } from '../../src/runtimes/agy.js';
import type { RuntimeDriver } from '../../src/runtimes/types.js';

/**
 * Every runtime now has a verified interrupt key (Agy's Escape since 1.5.3),
 * but the app still has to refuse or ask when one doesn't (a record whose
 * runtime is older or unknown). Tests of that path run Agy with its key
 * taken away for the test's length; call the returned function to put it back.
 * `driver`: the instance to change, where a test re-imports its modules.
 */
export function withoutVerifiedInterrupt(driver: RuntimeDriver = agyRuntime): () => void {
  const key = driver.interruptReply;
  delete driver.interruptReply;
  return () => { driver.interruptReply = key; };
}
