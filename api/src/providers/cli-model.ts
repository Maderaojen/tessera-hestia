// The model a CLI is actually answering with, by its own transcript, for
// the session list's CLI label. Only what the CLI
// writes anyway is read, from the records the poller already holds
// (readJsonlDerived caches the parse); nothing is asked of the CLI. An
// internal format, not a documented one: verified per version in
// docs/reference/cli-version-alignment.md, samples in test/fixtures/cli-model.

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

function lastOf(records: readonly unknown[], read: (record: Record<string, unknown>) => string | null): string | null {
  for (let index = records.length - 1; index >= 0; index--) {
    const record = asRecord(records[index]);
    const model = record ? read(record) : null;
    if (model) return model;
  }
  return null;
}

// Claude Code (verified 2.1.322): every reply's `assistant` record carries
// the API's `message.model` (`claude-opus-5-5`). Subagents' records
// (`isSidechain`) run their own model; `<synthetic>` marks a reply the CLI
// wrote itself (an error, a limit), not a model.
export function claudeModel(records: readonly unknown[]): string | null {
  return lastOf(records, (record) => {
    if (record.type !== 'assistant' || record.isSidechain === true) return null;
    const model = nonEmpty(asRecord(record.message)?.model);
    return model && model !== '<synthetic>' ? model : null;
  });
}

// Codex (verified 0.167.0): every turn's `turn_context` payload has `model`
// (`gpt-6.1-sol`), the one /model last chose.
export function codexModel(records: readonly unknown[]): string | null {
  return lastOf(records, (record) => (record.type === 'turn_context' ? nonEmpty(asRecord(record.payload)?.model) : null));
}
