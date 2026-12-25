/**
 * Runs what it is given one after another, each once the one before is over
 * (however it ended): for work that reads, changes and writes one file.
 * Each caller gets its own work's result or error.
 */
export function oneAtATime(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const next = last.then(work, work);
    last = next.catch(() => undefined);
    return next;
  };
}
