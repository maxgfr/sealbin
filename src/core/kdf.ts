/**
 * The password Argon2id (64 MiB, 3 passes), off the page's thread.
 *
 * pqbox runs Argon2id synchronously, about a second of solid CPU on a laptop and more on a phone,
 * so the page derives the key in a dedicated module worker (kdf-worker.ts), one per derivation:
 * its 64 MiB are released as soon as the key is back. The build emits that worker as a chunk of
 * the app's own graph (see vite.config.ts), so it shares pqbox's chunk with the page. A worker
 * that cannot start, fails to load or does not answer in time (killed by the browser, a lost
 * message) is terminated and the key is derived here instead, so no one is ever stuck; a worker
 * that reports an error fails the derivation with it. Both paths give the same bytes.
 */
import kdfWorkerUrl from "virtual:sealbin/kdf-worker";
import { argon2id, type KdfJob, type KdfReply, PASSWORD_HASH_BYTES } from "./argon2";
import { SealbinError } from "./errors";

/** About a second on a laptop and several on an old phone: past this, the worker is presumed lost. */
export const KDF_TIMEOUT_MS = 60_000;

export type Stretch = (password: string, salt: Uint8Array) => Promise<Uint8Array<ArrayBuffer>>;

const utf8 = new TextEncoder();

/** Argon2id on this thread, which it blocks: the fallback when no worker answers. */
export const stretchHere: Stretch = async (password, salt) => {
  const pw = utf8.encode(password);
  try {
    return argon2id(pw, salt);
  } finally {
    pw.fill(0);
  }
};

/** One derivation in a fresh worker; null when the worker could not do it. */
function runInWorker(
  spawn: () => Worker,
  password: string,
  salt: Uint8Array,
  timeoutMs: number,
): Promise<KdfReply | null> {
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = spawn();
    } catch {
      resolve(null);
      return;
    }
    const finish = (reply: KdfReply | null) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(reply);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    worker.onmessage = (e: MessageEvent<unknown>) =>
      finish(typeof e.data === "object" && e.data !== null ? (e.data as KdfReply) : {});
    worker.onmessageerror = () => finish(null);
    worker.onerror = (e) => {
      e.preventDefault();
      finish(null);
    };
    // Transferred: the page keeps no copy of the password's bytes, the worker wipes its own.
    const pw = utf8.encode(password);
    const job: KdfJob = { password: pw, salt: salt.slice() };
    try {
      worker.postMessage(job, [pw.buffer]);
    } catch {
      pw.fill(0);
      finish(null);
    }
  });
}

/** Argon2id in workers made by `spawn`, falling back to this thread when one is lost. */
export function workerStretch(spawn: () => Worker, timeoutMs = KDF_TIMEOUT_MS): Stretch {
  return async (password, salt) => {
    const reply = await runInWorker(spawn, password, salt, timeoutMs);
    if (!reply) return stretchHere(password, salt);
    const { key, error } = reply;
    if (!(key instanceof Uint8Array) || key.length !== PASSWORD_HASH_BYTES) {
      throw new SealbinError(`Key derivation failed: ${error ?? "no key"}`);
    }
    try {
      return new Uint8Array(key);
    } finally {
      key.fill(0);
    }
  };
}

/**
 * Argon2id (v0x13; 64 MiB, 3 passes, 1 lane) of the UTF-8 password, 32 bytes: in the build's
 * worker, or on this thread where there is no worker (unit tests, very old browsers).
 */
export function stretchPassword(
  password: string,
  salt: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!kdfWorkerUrl || typeof Worker === "undefined") return stretchHere(password, salt);
  const url = kdfWorkerUrl;
  return workerStretch(() => new Worker(url, { type: "module", name: "sealbin-kdf" }))(
    password,
    salt,
  );
}
