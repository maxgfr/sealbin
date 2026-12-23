/** Reading a file into the composer without damaging its text. */
import { formatSize, MAX_PASTE_BYTES } from "./size";

export interface TextFile {
  text: string;
  /** Not Unicode: read as Windows-1252, the usual encoding of older Western files. */
  guessed: boolean;
}

/** UTF-16 text; a file cut mid-character is refused rather than opened with U+FFFD in it. */
function utf16(bytes: Uint8Array, encoding: "utf-16le" | "utf-16be", name: string): TextFile {
  try {
    return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes), guessed: false };
  } catch (cause) {
    throw new Error(`${name} is damaged: its UTF-16 text is cut or malformed`, { cause });
  }
}

/**
 * Text of `file`: UTF-8, UTF-16 with a byte order mark, else Windows-1252 rather than UTF-8 with
 * every accent replaced by U+FFFD. Refuses binary files, malformed UTF-16, and files over the
 * limit of a paste before reading them into memory.
 */
export async function readTextFile(file: File): Promise<TextFile> {
  if (file.size > MAX_PASTE_BYTES) {
    throw new Error(
      `${file.name} is ${formatSize(file.size)}; a paste holds at most ${formatSize(MAX_PASTE_BYTES)}`,
    );
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mark = `${bytes[0]},${bytes[1]}`;
  if (mark === "255,254") return utf16(bytes, "utf-16le", file.name);
  if (mark === "254,255") return utf16(bytes, "utf-16be", file.name);
  if (bytes.includes(0)) throw new Error(`${file.name} is not a text file`);
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), guessed: false };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), guessed: true };
  }
}
