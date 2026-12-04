# Security

sealbin is a static site. Pastes are compressed and encrypted in the browser before they leave it. This document describes what that protects and what it does not.

## Cryptography

Every primitive comes from [pqbox](https://github.com/maxgfr/pqbox) (npm `pqbox`), which compiles pinned RustCrypto crates to WebAssembly. sealbin itself implements none.

- **Link secret**: 32 random bytes from pqbox's key generator (the browser's CSPRNG).
- **Keys**: HKDF-SHA-256 derives separate values from the secret with distinct labels: the encryption key, the Nostr event identifier and, for burn-after-reading pastes, the Nostr signing key.
- **Encryption**: XChaCha20-Poly1305 with a random 192-bit nonce. The paste's header (format version, flags, Argon2id salt) and, on Nostr, the publishing key are bound in as associated data, so none of them can be altered or swapped.
- **Passwords**: Argon2id (64 MiB, 3 passes, 1 lane) stretches the password with a random 16-byte salt, and the result is combined with the link secret before HKDF. The costs are fixed by the format version, never read from the paste, so a forged paste cannot make the browser spend more (or less). The derivation runs in a dedicated Web Worker, one per derivation and terminated once the key is back, so its 64 MiB are released; the password's bytes are transferred to it and wiped after use. If no worker can start or answer within 60 seconds, the page derives the same key itself.
- **Versions**: every sealed paste starts with a format version byte. Unknown versions are refused, including the AES-GCM format (v1) of earlier development builds: sealbin had no users then, so there is no compatibility path.
- **Nostr events** are signed with secp256k1 Schnorr keys and identified by SHA-256, as the Nostr protocol requires. Those signatures only decide which relay events exist and who may delete them; the paste's confidentiality and integrity come from the encryption above.

The encryption is symmetric, with 256-bit keys, which is considered resistant to quantum computers. There is no key exchange: the key travels in the link.

## Trust model

- **The served JavaScript is the trust anchor.** Whoever controls the code served from `maxgfr.github.io/sealbin/` (the GitHub account, GitHub Pages, or anyone able to tamper with the deployment) can ship code that reads your secrets. Encryption protects pastes from relays and from anyone who sees the stored data, not from a malicious copy of the app. The service worker caches the app shell, so a compromised build would reach returning visitors on their next update.
- **The fragment is never sent.** The secret lives after the `#` in the link. Browsers do not include the fragment in HTTP requests, and the page sets `referrer` to `no-referrer`. Anyone who gets the full link (chat history, browser sync, screenshots, a shoulder) can read the paste.
- **Link mode makes no network request** beyond same-origin static assets. The ciphertext is in the link itself.
- **Nostr mode** stores the ciphertext on public relays. Relays see the ciphertext, its size, the time of publication, the publishing key (a fresh one per paste) and your IP address. They do not see the key. A long paste is split into several events under the same key, so relays also see how many events it takes, and a reader opens it only if every event arrives intact: the encryption covers the whole paste, so a missing, reordered or forged part makes it unreadable rather than altered.

## Expiry and deletion are best effort

- **Nostr expiry** uses NIP-40 (`expiration` tag). Relays are asked to drop the event after that time; nothing forces them to.
- **Deletion and burn-after-reading** publish a replacement event with empty content under the same identifier (a tombstone) for every part of the paste, and a NIP-09 deletion request naming them all. The delete link does not record the number of parts, so deleting reads it from the first part on the relays; the tombstone on the first part alone already makes the paste unreadable. Relays that honour them stop serving the paste. A relay that ignores them, or anyone who copied the event earlier, keeps the ciphertext.
- **Concurrent burn race.** If two people open a burn-after-reading paste at the same time, both can read it before the tombstone reaches the relays.
- **Link-mode expiry is checked client side.** The expiry time is inside the encrypted payload and the app refuses to show an expired paste, but the link still holds the ciphertext. Anyone with the link and a modified client can decrypt it after expiry.

## Passwords

A password is a second factor on top of the key in the link. It is stretched with Argon2id and combined with the link secret, so a leaked link alone is not enough. A weak password can still be guessed offline by someone who has the link.

## Browser hardening

- Content Security Policy, set by a `<meta>` tag injected at build time: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' <relays>; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`. `connect-src` lists only the configured relays. `frame-ancestors` cannot be set from a `<meta>` tag and GitHub Pages does not allow custom headers, so framing is not blocked.
- `'wasm-unsafe-eval'` is needed for pqbox's WebAssembly module. `'unsafe-inline'` for styles is needed by the editor. There is no `'unsafe-eval'` and no inline script.
- No analytics, no CDN, no third-party requests.
- Rendered Markdown is sanitised with DOMPurify. The raw view is a `text/plain` `blob:` URL.
- The service worker only caches same-origin files.
- **Trusted Types are not enforced.** The editor, the syntax highlighter and the UI framework write to the DOM through sinks that would need a policy. The only HTML insertion points are the highlighted code view and the sanitised Markdown view.

## Reporting a vulnerability

Please open a private security advisory on the GitHub repository (Security tab, "Report a vulnerability") rather than a public issue.
