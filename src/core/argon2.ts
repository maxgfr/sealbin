/**
 * The password Argon2id of format v2, shared by the page (kdf.ts) and the key-derivation worker
 * (kdf-worker.ts). It imports nothing but pqbox, so the worker loads pqbox's chunk and nothing else.
 */
import { passwordDeriveKey } from "pqbox";

/**
 * Argon2id costs of format v2: 64 MiB, 3 passes, 1 lane (pqbox's defaults, written out so a
 * change of defaults in pqbox cannot silently change the format). About a second in a browser.
 */
export const PASSWORD_COSTS = { mCost: 64 * 1024, tCost: 3, pCost: 1 } as const;

/** Length of the password hash, in bytes. */
export const PASSWORD_HASH_BYTES = 32;

/** What the page sends the worker: the password's UTF-8 bytes (transferred, wiped there) and the salt. */
export interface KdfJob {
  password: Uint8Array;
  salt: Uint8Array;
}

/** What the worker sends back: the key, or the message of the error that prevented it. */
export interface KdfReply {
  key?: Uint8Array;
  error?: string;
}

/** Argon2id (v0x13) of the password bytes with the v2 costs, 32 bytes (pqbox `passwordDeriveKey`). */
export function argon2id(password: Uint8Array, salt: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(
    passwordDeriveKey(password, salt, { ...PASSWORD_COSTS, length: PASSWORD_HASH_BYTES }),
  );
}
