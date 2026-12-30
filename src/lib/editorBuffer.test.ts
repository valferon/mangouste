import { describe, expect, it } from "vitest";

import { bufferOf, shouldReplace, textToWrite, writtenBuffer } from "./editorBuffer";

const file = (content: string, modifiedMs = 1) => ({ content, modifiedMs });

describe("bufferOf", () => {
  it("holds a CRLF file as the textarea does, and remembers what it was", () => {
    const buffer = bufferOf(file("one\r\ntwo\r\n", 7));
    expect(buffer.text).toBe("one\ntwo\n");
    expect(buffer).toMatchObject({ modifiedMs: 7, eol: "CRLF", mixed: false });
  });

  it("leaves an LF file as it is", () => {
    const buffer = bufferOf(file("one\ntwo\n"));
    expect(buffer.text).toBe("one\ntwo\n");
    expect(buffer).toMatchObject({ eol: "LF", mixed: false });
  });

  it("says so when one line ending cannot put the file back as it was", () => {
    expect(bufferOf(file("a\r\nb\nc")).mixed).toBe(true);
    expect(bufferOf(file("a\nb\r\nc")).mixed).toBe(true);
    // Classic Mac endings: the textarea turns them into `\n` too.
    expect(bufferOf(file("a\rb\rc")).mixed).toBe(true);
    expect(bufferOf(file("a\r\r\nb")).mixed).toBe(true);
    expect(bufferOf(file("")).mixed).toBe(false);
  });
});

describe("textToWrite", () => {
  it("round-trips a CRLF file byte for byte", () => {
    const raw = "one\r\ntwo\r\n\r\nthree\r\n";
    const buffer = bufferOf(file(raw));
    expect(textToWrite(buffer, buffer.text)).toBe(raw);
  });

  it("keeps every other line of an edited CRLF file as it was", () => {
    const buffer = bufferOf(file("one\r\ntwo\r\nthree\r\n"));
    expect(textToWrite(buffer, "one\ntwoX\nthree\n")).toBe("one\r\ntwoX\r\nthree\r\n");
  });

  it("writes an LF file exactly as the draft has it", () => {
    const buffer = bufferOf(file("one\ntwo\n"));
    expect(textToWrite(buffer, buffer.text)).toBe("one\ntwo\n");
    expect(textToWrite(buffer, "one\ntwoX\n")).toBe("one\ntwoX\n");
  });

  it("does not touch a mixed file nobody edited", () => {
    // Ctrl+S on a clean buffer still writes.
    const raw = "a\r\nb\nc\r\n";
    const buffer = bufferOf(file(raw));
    expect(textToWrite(buffer, buffer.text)).toBe(raw);
  });

  it("gives an edited mixed file the ending it started with", () => {
    const buffer = bufferOf(file("a\r\nb\nc"));
    expect(textToWrite(buffer, "a\nb\ncX")).toBe("a\r\nb\r\ncX");
  });
});

describe("writtenBuffer", () => {
  it("is what the next edit is compared with, and saved over", () => {
    const next = writtenBuffer(bufferOf(file("a\r\nb", 1)), "a\nbX", 2);
    expect(next).toEqual({ text: "a\nbX", raw: "a\r\nbX", modifiedMs: 2, eol: "CRLF", mixed: false });
  });

  it("does not forget the line ending while the file has no line to show it", () => {
    const joined = writtenBuffer(bufferOf(file("a\r\nb", 1)), "ab", 2);
    expect(textToWrite(joined, "a\nb")).toBe("a\r\nb");
  });

  it("is still mixed when a save wrote the mixed file back", () => {
    const saved = bufferOf(file("a\r\nb\nc", 1));
    expect(writtenBuffer(saved, saved.text, 2)).toEqual({ ...saved, modifiedMs: 2 });
    expect(writtenBuffer(saved, "a\nb\ncX", 2).mixed).toBe(false);
  });
});

describe("shouldReplace", () => {
  const saved = bufferOf(file("one\r\n", 1));

  it("takes what is on disk when it moved and nothing here would be lost", () => {
    expect(shouldReplace(saved, false, 2)).toBe(true);
  });

  it("does nothing before the first read has landed", () => {
    expect(shouldReplace(null, false, 2)).toBe(false);
  });

  it("does nothing for the bytes it already has", () => {
    expect(shouldReplace(saved, false, 1)).toBe(false);
  });

  it("never replaces an edit", () => {
    expect(shouldReplace(saved, true, 2)).toBe(false);
  });
});
