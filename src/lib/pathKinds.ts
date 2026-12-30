/**
 * Which path candidates exist on disk, asked in batches and remembered.
 *
 * `linkify` finds far more candidates than real paths (`and/or`, `Node.js`),
 * and a link that opens nothing is worse than no link. So a candidate becomes
 * a link only once the backend has stat'ed it. Every rendered message asks
 * for its own candidates; this folds those asks into one IPC call per short
 * window, never asks twice about a path it knows, and lets each link
 * re-render when its answer lands.
 *
 * A miss is only trusted for a while. Claude names a file in the same turn it
 * creates it, and a "not there" cached from a moment too early would keep that
 * path plain text for good. A new mention asks again once the miss is stale;
 * the ones already on screen are asked again by `forgetMisses`, which the chat
 * calls when a turn ends.
 *
 * Listeners are per path. A transcript holds thousands of candidates, and a
 * batch landing must wake the links it answered, not every link in the window.
 */

export type PathKind = "file" | "dir";

export type PathKindFetcher = (paths: string[]) => Promise<(PathKind | null)[]>;

export interface PathKindsOptions {
  /** How long requests gather before one call goes out. */
  delayMs?: number;
  /** How long a "not found" holds before the path is asked about again. */
  missTtlMs?: number;
  /** Most paths in one call. */
  maxBatch?: number;
  /**
   * Most answers kept. A streaming message asks about every prefix of a path
   * as it is typed out (`src/li`, `src/lib`), so the oldest are let go.
   */
  maxEntries?: number;
  now?: () => number;
}

export interface PathKinds {
  /** `undefined` until known, `null` when nothing is there. */
  get(path: string): PathKind | null | undefined;
  /** Ask about these paths, unless the answer is already known and fresh. */
  request(paths: Iterable<string>): void;
  /** Called when the answer for `path` changes. */
  subscribe(path: string, listener: () => void): () => void;
  /** Drop every cached miss, so the paths showing as text are asked again. */
  forgetMisses(): void;
}

interface Entry {
  kind: PathKind | null;
  at: number;
}

export function createPathKinds(fetcher: PathKindFetcher, options: PathKindsOptions = {}): PathKinds {
  const delayMs = options.delayMs ?? 30;
  const missTtlMs = options.missTtlMs ?? 15_000;
  const maxBatch = options.maxBatch ?? 500;
  const maxEntries = options.maxEntries ?? 20_000;
  const now = options.now ?? (() => Date.now());

  const cache = new Map<string, Entry>();
  const queued = new Set<string>();
  const inFlight = new Set<string>();
  const listeners = new Map<string, Set<() => void>>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const fresh = (entry: Entry) => entry.kind !== null || now() - entry.at < missTtlMs;

  const notify = (paths: Iterable<string>) => {
    for (const path of paths) {
      const set = listeners.get(path);
      if (set) for (const listener of [...set]) listener();
    }
  };

  /**
   * Re-inserted on write, so Map order is oldest answer first. A path a link on
   * screen is watching is kept: dropping it would turn that link back to text
   * with nothing to tell it.
   */
  const remember = (path: string, kind: PathKind | null, at: number) => {
    cache.delete(path);
    cache.set(path, { kind, at });
    if (cache.size <= maxEntries) return;
    for (const oldest of cache.keys()) {
      if (cache.size <= maxEntries) break;
      if (!listeners.has(oldest)) cache.delete(oldest);
    }
  };

  const send = (batch: string[]) => {
    for (const path of batch) inFlight.add(path);
    fetcher(batch)
      .then((kinds) => {
        const at = now();
        batch.forEach((path, index) => remember(path, kinds[index] ?? null, at));
        notify(batch);
      })
      .catch(() => {
        // Left unknown, so the next render asks again.
      })
      .finally(() => {
        for (const path of batch) inFlight.delete(path);
      });
  };

  const flush = () => {
    timer = null;
    const paths = [...queued];
    queued.clear();
    for (let at = 0; at < paths.length; at += maxBatch) send(paths.slice(at, at + maxBatch));
  };

  return {
    get(path) {
      return cache.get(path)?.kind;
    },
    request(paths) {
      for (const path of paths) {
        if (queued.has(path) || inFlight.has(path)) continue;
        const entry = cache.get(path);
        if (entry && fresh(entry)) continue;
        queued.add(path);
      }
      if (queued.size > 0 && timer === null) timer = setTimeout(flush, delayMs);
    },
    subscribe(path, listener) {
      let set = listeners.get(path);
      if (!set) {
        set = new Set();
        listeners.set(path, set);
      }
      set.add(listener);
      return () => {
        const current = listeners.get(path);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) listeners.delete(path);
      };
    },
    forgetMisses() {
      const missed = [...cache].filter(([, entry]) => entry.kind === null).map(([path]) => path);
      for (const path of missed) cache.delete(path);
      notify(missed);
    },
  };
}
