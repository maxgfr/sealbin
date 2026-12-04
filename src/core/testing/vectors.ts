/**
 * Fixed vectors of format v2's password hash (Argon2id v0x13, 64 MiB, t = 3, p = 1, 32 bytes, of
 * the UTF-8 password), computed with the main-thread derivation sealbin shipped first and checked
 * against @noble/hashes' independent Argon2id. Every derivation path must give these bytes: a
 * change breaks every password paste ever made.
 */
export const PASSWORD_VECTORS = [
  {
    password: "correct horse battery staple",
    salt: Uint8Array.from({ length: 16 }, (_, i) => i),
    hash: "0d1a3c6523c8f06e4e0af9c515aa5b5448cfebd6838f2d52c3d8b6ef8ddc3c2e",
  },
  {
    // Not NFKC-normalized: "e" + U+0301 stays two code points, the bytes typed are the bytes hashed.
    password: "p\u00e4ssw\u00f6rd \u{1f510} cafe\u0301",
    salt: Uint8Array.from({ length: 16 }, (_, i) => i),
    hash: "7703e9bf6f4449aa5ce3f15f80ff74f10237f35fe5fdaf977891a8aeabf7da7a",
  },
  {
    password: "",
    salt: new Uint8Array(16).fill(0xa5),
    hash: "87a9f0d73b2e823849ce16c24099bd5356766f4db8cf379edbf51eca86454727",
  },
] as const;
