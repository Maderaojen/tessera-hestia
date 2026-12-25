import type { ConversationSegment } from '../records/types.js';
import { segmentRuntime } from './resolve.js';
import type { RuntimeDriver } from './types.js';

// When the app may reopen a recorded conversation, decided from the
// runtime that recorded it (RuntimeDriver.resume) — never from the product
// provider. Whether continuing one is offered now is lifecycle-offers.ts's,
// which asks here.

function resumesInPlace(runtime: RuntimeDriver | undefined): runtime is RuntimeDriver & Required<Pick<RuntimeDriver, 'buildResume'>> {
  return runtime?.resume.kind === 'in_place' && !!runtime.buildResume;
}

/** The runtime that can reopen this conversation in place, if its runtime can. */
export function resumableRuntime(conversation: ConversationSegment): RuntimeDriver | undefined {
  const runtime = segmentRuntime(conversation);
  return resumesInPlace(runtime) ? runtime : undefined;
}
