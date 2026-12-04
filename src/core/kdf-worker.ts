/**
 * The password Argon2id (see kdf.ts), off the page's thread: one derivation per worker, which the
 * page terminates once the key is back, so its 64 MiB are released.
 */
import { argon2id, type KdfJob, type KdfReply } from "./argon2";

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<KdfJob>) => void) | null;
  postMessage(msg: KdfReply, transfer?: Transferable[]): void;
};

scope.onmessage = ({ data }) => {
  try {
    const key = argon2id(data.password, data.salt);
    scope.postMessage({ key }, [key.buffer]);
  } catch (err) {
    scope.postMessage({ error: err instanceof Error ? err.message : String(err) });
  } finally {
    data.password.fill(0);
  }
};
