/**
 * Lets callers that arrive at the same time share one read of the same data.
 * A caller never gets a read that began before it asked, so it always sees what was already saved.
 * Only for data that is the same for every caller; the result is shared, do not modify it.
 */
export function sharedRead<T>(read: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  let next: Promise<T> | null = null;
  const start = () => {
    next = null;
    const current = read();
    running = current;
    const done = () => {
      if (running === current) running = null;
    };
    current.then(done, done);
    return current;
  };
  return () => {
    if (!running && !next) return start();
    next ??= running!.then(start, start);
    return next;
  };
}
