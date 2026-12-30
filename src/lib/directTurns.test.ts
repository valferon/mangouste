import { describe, expect, it } from "vitest";
import { sendDirectTurns, shareInFlight } from "./directTurns";

interface Turn {
  token: number;
}

/** A pane with `queue` waiting, that records what is done to it in order. */
function pane(queue: Turn[], options: { running?: boolean; moveFails?: boolean } = {}) {
  const log: string[] = [];
  let alive = true;
  let served = 0;
  return {
    log,
    add: (token: number) => queue.push({ token }),
    steps: {
      pending: () => queue.filter((turn) => turn.token > served),
      running: () => options.running ?? false,
      alive: () => alive,
      move: async () => {
        log.push("move");
        await Promise.resolve();
        if (options.moveFails) alive = false;
      },
      serve: (turn: Turn) => {
        served = turn.token;
        log.push(`serve ${turn.token}`);
      },
      send: async (turn: Turn) => {
        log.push(`send ${turn.token}`);
        await Promise.resolve();
      },
    },
  };
}

describe("sendDirectTurns", () => {
  it("moves an idle pane once, before the first send, then sends in order", async () => {
    const { log, steps } = pane([{ token: 1 }, { token: 2 }]);
    await sendDirectTurns(steps);
    expect(log).toEqual(["move", "serve 1", "send 1", "serve 2", "send 2"]);
  });

  it("does not move a running pane: the turn in flight is the old account's", async () => {
    const { log, steps } = pane([{ token: 1 }], { running: true });
    await sendDirectTurns(steps);
    expect(log).toEqual(["serve 1", "send 1"]);
  });

  it("a failed move leaves the request unserved", async () => {
    const { log, steps } = pane([{ token: 1 }], { moveFails: true });
    await sendDirectTurns(steps);
    expect(log).toEqual(["move"]);
    expect(steps.pending()).toEqual([{ token: 1 }]);
  });

  it("does nothing, the move included, with nothing to send", async () => {
    const { log, steps } = pane([]);
    await sendDirectTurns(steps);
    expect(log).toEqual([]);
  });

  it("a request that arrives during the move goes with the others, once", async () => {
    const { log, steps, add } = pane([{ token: 1 }]);
    const first = sendDirectTurns(steps);
    add(2);
    // What the effect does when the list changes: queue another pass.
    await first.then(() => sendDirectTurns(steps));
    expect(log).toEqual(["move", "serve 1", "send 1", "serve 2", "send 2"]);
  });
});

describe("shareInFlight", () => {
  it("a second caller waits for the run in flight instead of starting one", async () => {
    let runs = 0;
    let finish = () => {};
    const move = shareInFlight(() => {
      runs += 1;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const both = Promise.all([move(), move()]);
    finish();
    await both;
    expect(runs).toBe(1);
  });

  it("runs again once the last one ended, failed or not", async () => {
    let runs = 0;
    const move = shareInFlight(async () => {
      runs += 1;
      if (runs === 1) throw new Error("no");
    });
    await expect(move()).rejects.toThrow("no");
    await move();
    expect(runs).toBe(2);
  });
});
