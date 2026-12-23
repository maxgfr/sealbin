import { describe, expect, it } from "vitest";
import { MAX_PASTE_BYTES } from "./size";
import { readTextFile } from "./textFile";

const file = (bytes: number[] | string) =>
  new File([typeof bytes === "string" ? bytes : new Uint8Array(bytes)], "notes.txt");

describe("readTextFile", () => {
  it("reads UTF-8 as is, line endings included", async () => {
    expect(await readTextFile(file("caf\u00e9 \u{1f600}\r\nend"))).toEqual({
      text: "caf\u00e9 \u{1f600}\r\nend",
      guessed: false,
    });
    expect(await readTextFile(file(""))).toEqual({ text: "", guessed: false });
  });

  it("keeps the accents of a Windows-1252 file and says it guessed", async () => {
    expect(await readTextFile(file([0x63, 0x61, 0x66, 0xe9]))).toEqual({
      text: "caf\u00e9",
      guessed: true,
    });
  });

  it("reads UTF-16 with a byte order mark", async () => {
    expect((await readTextFile(file([0xff, 0xfe, 0xe9, 0x00]))).text).toBe("\u00e9");
    expect((await readTextFile(file([0xfe, 0xff, 0x00, 0xe9]))).text).toBe("\u00e9");
  });

  it("refuses UTF-16 that is cut or malformed instead of changing its text", async () => {
    const cut = [0xff, 0xfe, 0x41, 0x00, 0x42];
    await expect(readTextFile(file(cut))).rejects.toThrow(/notes\.txt is damaged/);
    // Half of a surrogate pair.
    const half = [0xfe, 0xff, 0xd8, 0x3d, 0x00, 0x41];
    await expect(readTextFile(file(half))).rejects.toThrow(/notes\.txt is damaged/);
  });

  it("refuses a binary file, and one over the limit without reading it", async () => {
    await expect(readTextFile(file([0x50, 0x4b, 0x00, 0x04]))).rejects.toThrow(/not a text file/);
    let read = false;
    const huge = {
      name: "server.log",
      size: MAX_PASTE_BYTES + 1,
      arrayBuffer: () => {
        read = true;
        return Promise.resolve(new ArrayBuffer(0));
      },
    } as unknown as File;
    await expect(readTextFile(huge)).rejects.toThrow(/server\.log is 2\.1 MB/);
    expect(read).toBe(false);
  });
});
