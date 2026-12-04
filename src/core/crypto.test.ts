import { getPublicKey } from "nostr-tools/pure";
import { passwordDeriveKey } from "pqbox";
import { describe, expect, it } from "vitest";
import {
  deriveBurnSigner,
  deriveNostrId,
  generateOwnerKey,
  generateSalt,
  generateSecret,
  hashPassword,
  PASSWORD_COSTS,
  SECRET_BYTES,
  toHex,
} from "./crypto";
import { PASSWORD_VECTORS } from "./testing/vectors";

/** Argon2id at the format costs (64 MiB, 3 passes) takes about a second per derivation. */
const ARGON_TIMEOUT = 30_000;

describe("crypto", () => {
  it("generates fresh 32-byte secrets", () => {
    const a = generateSecret();
    const b = generateSecret();
    expect(a).toHaveLength(SECRET_BYTES);
    expect(a).not.toEqual(b);
  });

  it("derives a stable 64-char hex nostr id, distinct per secret", async () => {
    const s = new Uint8Array(32).fill(7);
    const id = await deriveNostrId(s);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(await deriveNostrId(s)).toBe(id);
    expect(await deriveNostrId(new Uint8Array(32).fill(8))).not.toBe(id);
  });

  it("derives a burn signer that is a valid secp256k1 key, independent of the nostr id", async () => {
    const s = new Uint8Array(32).fill(1);
    const sk = await deriveBurnSigner(s);
    expect(sk).toHaveLength(32);
    expect(getPublicKey(sk)).toMatch(/^[0-9a-f]{64}$/);
    expect(await deriveBurnSigner(s)).toEqual(sk);
    expect(Buffer.from(sk).toString("hex")).not.toBe(await deriveNostrId(s));
  });

  it("generates valid owner keys", () => {
    const k = generateOwnerKey();
    expect(getPublicKey(k)).toMatch(/^[0-9a-f]{64}$/);
  });

  it(
    "hashes passwords with argon2id deterministically per salt, at the v2 costs",
    async () => {
      expect(PASSWORD_COSTS).toEqual({ mCost: 65_536, tCost: 3, pCost: 1 });
      const salt = new Uint8Array(16).fill(3);
      const h1 = await hashPassword("hunter2", salt);
      expect(h1).toHaveLength(32);
      expect(await hashPassword("hunter2", salt)).toEqual(h1);
      expect(await hashPassword("hunter3", salt)).not.toEqual(h1);
      expect(await hashPassword("hunter2", new Uint8Array(16).fill(4))).not.toEqual(h1);
      // Plain Argon2id v1.3: the same key as pqbox's own derivation with explicit costs.
      expect(h1).toEqual(passwordDeriveKey("hunter2", salt, { mCost: 65_536, tCost: 3, pCost: 1 }));
    },
    ARGON_TIMEOUT,
  );

  it(
    "hashes passwords to the fixed vectors",
    async () => {
      for (const v of PASSWORD_VECTORS) {
        expect(toHex(await hashPassword(v.password, v.salt))).toBe(v.hash);
      }
    },
    ARGON_TIMEOUT,
  );

  it("generates 16-byte salts", () => {
    expect(generateSalt()).toHaveLength(16);
    expect(generateSalt()).not.toEqual(generateSalt());
  });
});
