/**
 * Writes to one project never overlap (docs/ARCHITECTURE.md section 6, Saving): the main
 * process queues them per project folder, so no second caller can interleave with a save
 * that is in flight. Tasks of one key run strictly one after the other, in the order they
 * were asked for; tasks of different keys do not wait for each other. A task that fails
 * does not hold up the ones behind it.
 *
 * (The page's autosave controller, built with the bare slice, already keeps at most one save
 * in flight and one waiting. This queue is the second line: it holds whatever the page does.)
 */
export interface KeyedQueue {
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
  /** How many tasks of `key` are running or waiting. */
  pending(key: string): number;
}

export function createKeyedQueue(): KeyedQueue {
  const tails = new Map<string, Promise<unknown>>();
  const counts = new Map<string, number>();
  return {
    run<T>(key: string, task: () => Promise<T>): Promise<T> {
      const before = tails.get(key) ?? Promise.resolve();
      counts.set(key, (counts.get(key) ?? 0) + 1);
      // Start after the previous task of this key has settled, whichever way it ended.
      const result = before.then(task, task);
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      tails.set(key, tail);
      void tail.then(() => {
        const left = (counts.get(key) ?? 1) - 1;
        if (left <= 0) {
          counts.delete(key);
          if (tails.get(key) === tail) tails.delete(key);
        } else {
          counts.set(key, left);
        }
      });
      return result;
    },
    pending: (key) => counts.get(key) ?? 0,
  };
}
