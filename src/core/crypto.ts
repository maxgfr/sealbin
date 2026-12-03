/**
 * Key material for sealbin. Every primitive comes from pqbox (https://github.com/maxgfr/pqbox),
 * which embeds its WebAssembly: this module, like the codec that imports it, is only loaded on
 * demand.
 *
 * Every paste has one random 32-byte `secret`. Everything else is derived from it with
 * HKDF-SHA-256 (empty salt) and a distinct `info` label, so knowing one derived value never
 * reveals another:
 *   - `sealbin/v2/enc`         → XChaCha20-Poly1305 key (IKM = secret, or secret ‖ argon2id(pwd) with a password)
 *   - `sealbin/v2/nostr-id`    → 32 bytes, hex: the `d` tag of the Nostr event
 *   - `sealbin/v2/burn-signer` → secp256k1 secret key that signs (and later deletes) burn pastes
 *
 * Non-burn Nostr pastes are signed by a random `owner key` (see nostr.ts), shown once in the
 * delete link. Passwords go through Argon2id with costs fixed by the format version
 * (`PASSWORD_COSTS`): they are never read from a paste, so a forged one cannot change them. Raising
 * them means a new format version.
 */
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import {
  decrypt,
  encrypt,
  generateKey,
  hkdfSha256,
  PqboxError,
  passwordDeriveKey,
  passwordGenerateSalt,
} from "pqbox";
import { SealbinError } from "./errors";
import { toHex } from "./hex";

export { toHex };

export const SECRET_BYTES = 32;
export const SALT_BYTES = 16;
/** pqbox AEAD ciphertext overhead: 6-byte header, 24-byte XChaCha20 nonce, 16-byte tag. */
export const AEAD_OVERHEAD = 46;

/**
 * Argon2id costs of format v2: 64 MiB, 3 passes, 1 lane (pqbox's defaults, written out so a
 * change of defaults in pqbox cannot silently change the format). About a second in a browser.
 */
export const PASSWORD_COSTS = { mCost: 64 * 1024, tCost: 3, pCost: 1 } as const;

export {
  CorruptPayloadError,
  ExpiredError,
  PasswordRequiredError,
  SealbinError,
  TooLargeError,
  UnsupportedVersionError,
  WrongKeyError,
  WrongPasswordError,
} from "./errors";

const enc = new TextEncoder();

/** A fresh random 32-byte link secret (pqbox's key generator, the platform CSPRNG). */
export function generateSecret(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(generateKey());
}

/** A fresh random 16-byte Argon2id salt. */
export function generateSalt(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(passwordGenerateSalt());
}

/** Random secp256k1 secret key that owns (signs and can delete) a non-burn Nostr paste. */
export function generateOwnerKey(): Uint8Array {
  return generateSecretKey();
}

function hkdf(ikm: Uint8Array, info: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(hkdfSha256(ikm, { info: enc.encode(info), length: 32 }));
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export async function deriveNostrId(secret: Uint8Array): Promise<string> {
  return toHex(hkdf(secret, "sealbin/v2/nostr-id"));
}

/** Deterministic, valid secp256k1 key; retries with a counter in the (astronomically rare) invalid case. */
export async function deriveBurnSigner(secret: Uint8Array): Promise<Uint8Array> {
  for (let i = 0; ; i++) {
    const sk = hkdf(secret, `sealbin/v2/burn-signer${i === 0 ? "" : `/${i}`}`);
    try {
      getPublicKey(sk);
      return sk;
    } catch (err) {
      if (i >= 8) throw new SealbinError("Could not derive a burn signer", { cause: err });
    }
  }
}

/** Argon2id(password as UTF-8, salt) with the v2 costs, 32 bytes (pqbox `passwordDeriveKey`). */
export async function hashPassword(password: string, salt: Uint8Array): Promise<Uint8Array> {
  return passwordDeriveKey(password, salt, { ...PASSWORD_COSTS, length: 32 });
}

/** The XChaCha20-Poly1305 key; with a password, IKM = secret ‖ argon2id(password, salt). */
export function deriveEncKey(secret: Uint8Array, passwordHash?: Uint8Array): Uint8Array {
  const ikm = passwordHash ? concat(secret, passwordHash) : secret;
  try {
    return hkdf(ikm, "sealbin/v2/enc");
  } finally {
    if (passwordHash) ikm.fill(0);
  }
}

/** XChaCha20-Poly1305 (pqbox AEAD) with a random 192-bit nonce. The key is wiped afterwards. */
export function seal(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Uint8Array<ArrayBuffer> {
  try {
    return new Uint8Array(encrypt(key, plaintext, { aad }));
  } finally {
    key.fill(0);
  }
}

/** Opens what `seal` produced; null when the key, the data or the associated data do not match. */
export function unseal(
  key: Uint8Array,
  sealed: Uint8Array,
  aad: Uint8Array,
): Uint8Array<ArrayBuffer> | null {
  try {
    return new Uint8Array(decrypt(key, sealed, { aad }));
  } catch (err) {
    if (err instanceof PqboxError) return null;
    throw err;
  } finally {
    key.fill(0);
  }
}

export { concat };
