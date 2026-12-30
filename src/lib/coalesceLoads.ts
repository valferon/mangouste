/**
 * One load at a time, for a pane that is pinged faster than it can read.
 *
 * Asked again while a load is running, it runs exactly one more once that one
 * is done, however many times it was asked: the last ping may be about
 * something the running load had already gone past, and the ones before it are
 * answered by the same read. Never two at once, so an older answer cannot land
 * on top of a newer one.
 */
export interface Loads {
  /** Load now, or once more after the load already running. */
  request: () => void;
  /** Drop the answer still in flight and every request after this. */
  cancel: () => void;
}

export function coalesceLoads<T>(
  read: () => Promise<T>,
  onLoaded: (value: T) => void,
  onFailed: (error: unknown) => void,
): Loads {
  let live = true;
  let running = false;
  let again = false;

  const run = async () => {
    running = true;
    do {
      again = false;
      try {
        const value = await read();
        if (live) onLoaded(value);
      } catch (error) {
        if (live) onFailed(error);
      }
    } while (live && again);
    running = false;
  };

  return {
    request: () => {
      if (!live) return;
      if (running) again = true;
      else void run();
    },
    cancel: () => {
      live = false;
    },
  };
}
