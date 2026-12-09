const tails = new Map<string, Promise<unknown>>();

/** Runs jobs for the same user strictly in order; different users run concurrently. */
export function enqueue<T>(userId: string, job: () => Promise<T>): Promise<T> {
  const prev = tails.get(userId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(job);
  tails.set(userId, next);
  next
    .finally(() => {
      if (tails.get(userId) === next) tails.delete(userId);
    })
    .catch(() => {}); // the caller handles the rejection
  return next;
}
