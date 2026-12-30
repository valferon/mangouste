import { describe, expect, it } from "vitest";
import { composerSend, holding, removeSent } from "./attachments";

const image = (id: string) => ({ id });

describe("removeSent", () => {
  it("an image that arrived during the send is kept, sent ones go", () => {
    const sent = [image("a"), image("b")];
    const late = image("c");
    expect(removeSent([...sent, late], sent)).toEqual([late]);
  });

  it("empties the strip when nothing arrived", () => {
    const sent = [image("a")];
    expect(removeSent(sent, sent)).toEqual([]);
  });

  it("keeps the same list when there was nothing to take out", () => {
    const current = [image("a")];
    expect(removeSent(current, [])).toBe(current);
  });
});

describe("holding", () => {
  function counter() {
    let count = 0;
    return { add: (delta: number) => (count += delta), read: () => count };
  }

  it("counts work from before it starts until it ends", async () => {
    const reads = counter();
    let finish = () => {};
    const work = holding(reads.add, () => new Promise<void>((resolve) => (finish = resolve)));
    expect(reads.read()).toBe(1);
    finish();
    await work;
    expect(reads.read()).toBe(0);
  });

  it("a failed decode does not leave Send held", async () => {
    const reads = counter();
    await expect(
      holding(reads.add, async () => {
        throw new Error("not an image");
      }),
    ).rejects.toThrow("not an image");
    expect(reads.read()).toBe(0);
  });
});

describe("composerSend", () => {
  const empty = { alive: true, text: "", attachments: 0, reading: 0 };

  it("sends text, or an image with no caption", () => {
    expect(composerSend({ ...empty, text: "hi" })).toBe("send");
    expect(composerSend({ ...empty, attachments: 1 })).toBe("send");
  });

  it("waits while an image is still being read, with or without text", () => {
    expect(composerSend({ ...empty, text: "hi", reading: 1 })).toBe("wait");
    expect(composerSend({ ...empty, reading: 2 })).toBe("wait");
    expect(composerSend({ ...empty, attachments: 1, reading: 1 })).toBe("wait");
  });

  it("has nothing to do with an empty composer or no process", () => {
    expect(composerSend({ ...empty, text: "  " })).toBe("nothing");
    expect(composerSend({ ...empty, text: "hi", reading: 1, alive: false })).toBe("nothing");
  });
});
