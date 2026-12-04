import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { KdfJob, KdfReply } from "./argon2";
import { toHex } from "./hex";
import { type Stretch, stretchHere, stretchPassword, workerStretch } from "./kdf";
import { PASSWORD_VECTORS } from "./testing/vectors";

/** Argon2id at the format costs (64 MiB, 3 passes) takes about a second per derivation. */
const ARGON_TIMEOUT = 60_000;

async function expectVectors(stretch: Stretch): Promise<void> {
  for (const v of PASSWORD_VECTORS) {
    expect(toHex(await stretch(v.password, v.salt))).toBe(v.hash);
  }
}

/**
 * The worker module's scope: kdf-worker.ts is loaded once against it, and its replies go to the
 * fake worker running the current job.
 */
let workerHandler: ((e: { data: KdfJob }) => void) | null = null;
let replyTo: ((reply: KdfReply, transfer?: Transferable[]) => void) | null = null;

beforeAll(async () => {
  const scope = {
    onmessage: null as typeof workerHandler,
    postMessage: (reply: KdfReply, transfer?: Transferable[]) => replyTo?.(reply, transfer),
  };
  vi.stubGlobal("self", scope);
  await import("./kdf-worker");
  vi.unstubAllGlobals();
  workerHandler = scope.onmessage;
});

/** Messages cross a structured clone with their transfer lists, as between a page and a worker. */
const cross = <T>(msg: T, transfer: Transferable[] = []): T => structuredClone(msg, { transfer });

interface FakeWorker {
  onmessage: ((e: MessageEvent<unknown>) => void) | null;
  onmessageerror: (() => void) | null;
  onerror: ((e: { preventDefault(): void }) => void) | null;
  terminated: boolean;
  jobs: KdfJob[];
  /** Replies the real worker handler sent (realWorker only). */
  replies: KdfReply[];
  postMessage(job: KdfJob, transfer: Transferable[]): void;
  terminate(): void;
}

/** A Worker stand-in; `run` gets the job as the worker sees it (after the clone). */
function fakeWorker(run: (w: FakeWorker, job: KdfJob) => void): FakeWorker {
  const w: FakeWorker = {
    onmessage: null,
    onmessageerror: null,
    onerror: null,
    terminated: false,
    jobs: [],
    replies: [],
    postMessage(job, transfer) {
      const received = cross(job, transfer);
      w.jobs.push(received);
      setTimeout(() => run(w, received), 0);
    },
    terminate() {
      w.terminated = true;
    },
  };
  return w;
}

/** A fake worker running the real kdf-worker.ts handler. */
const realWorker = () =>
  fakeWorker((w, job) => {
    replyTo = (reply, transfer) => {
      w.replies.push(reply);
      if (!w.terminated) w.onmessage?.({ data: cross(reply, transfer) } as MessageEvent<unknown>);
    };
    workerHandler?.({ data: job });
  });

const spawnOf = (make: () => FakeWorker) => {
  const spawned: FakeWorker[] = [];
  const spawn = () => {
    const w = make();
    spawned.push(w);
    return w as unknown as Worker;
  };
  return { spawn, spawned };
};

afterEach(() => {
  replyTo = null;
});

describe("password Argon2id", () => {
  it("on this thread: the fixed vectors", () => expectVectors(stretchHere), ARGON_TIMEOUT);

  it(
    "without a worker (no Worker global here), stretchPassword derives on this thread",
    () => expectVectors(stretchPassword),
    ARGON_TIMEOUT,
  );

  it(
    "in the worker: the same fixed vectors, one fresh worker per derivation, each terminated",
    async () => {
      const { spawn, spawned } = spawnOf(realWorker);
      await expectVectors(workerStretch(spawn));
      expect(spawned).toHaveLength(PASSWORD_VECTORS.length);
      // Each key came from the worker, not from the fallback.
      expect(spawned.every((w) => w.replies.length === 1 && w.replies[0]?.key)).toBe(true);
      expect(spawned.every((w) => w.terminated)).toBe(true);
    },
    ARGON_TIMEOUT,
  );

  it(
    "the password bytes are transferred to the worker and wiped there",
    async () => {
      const { spawn, spawned } = spawnOf(realWorker);
      const posted: Uint8Array[] = [];
      const stretch = workerStretch(() => {
        const w = spawn() as unknown as FakeWorker;
        const post = w.postMessage;
        w.postMessage = (job, transfer) => {
          posted.push(job.password);
          post(job, transfer);
        };
        return w as unknown as Worker;
      });
      const v = PASSWORD_VECTORS[0];
      expect(toHex(await stretch(v.password, v.salt))).toBe(v.hash);
      // The page's copy went with the transfer; the worker's copy is zeroed after use.
      expect(posted[0]?.byteLength).toBe(0);
      const job = spawned[0]?.jobs[0];
      expect(job?.password.length).toBe(new TextEncoder().encode(v.password).length);
      expect(job?.password.every((b) => b === 0)).toBe(true);
    },
    ARGON_TIMEOUT,
  );

  it(
    "a worker that never answers times out, is terminated, and the key is derived here",
    async () => {
      const { spawn, spawned } = spawnOf(() => fakeWorker(() => {}));
      await expectVectors(workerStretch(spawn, 20));
      expect(spawned.every((w) => w.terminated)).toBe(true);
    },
    ARGON_TIMEOUT,
  );

  it(
    "a worker that cannot start falls back to this thread",
    () =>
      expectVectors(
        workerStretch(() => {
          throw new Error("no worker");
        }),
      ),
    ARGON_TIMEOUT,
  );

  it(
    "a worker that fails to load, or whose reply cannot be read, falls back to this thread",
    async () => {
      let prevented = 0;
      const failing = spawnOf(() =>
        fakeWorker((w) => w.onerror?.({ preventDefault: () => prevented++ })),
      );
      await expectVectors(workerStretch(failing.spawn));
      expect(prevented).toBe(PASSWORD_VECTORS.length);
      expect(failing.spawned.every((w) => w.terminated)).toBe(true);

      const garbled = spawnOf(() => fakeWorker((w) => w.onmessageerror?.()));
      await expectVectors(workerStretch(garbled.spawn));
      expect(garbled.spawned.every((w) => w.terminated)).toBe(true);
    },
    ARGON_TIMEOUT,
  );

  it("a worker error is reported, never turned into a key", async () => {
    const reply = (data: unknown) =>
      spawnOf(() =>
        fakeWorker((w) => w.onmessage?.({ data: cross(data) } as MessageEvent<unknown>)),
      );
    const v = PASSWORD_VECTORS[0];

    const failing = reply({ error: "InvalidParams" });
    await expect(workerStretch(failing.spawn)(v.password, v.salt)).rejects.toThrow("InvalidParams");
    expect(failing.spawned[0]?.terminated).toBe(true);

    for (const data of [{}, null, "key", { key: new Uint8Array(16) }, { key: [1, 2, 3] }]) {
      await expect(workerStretch(reply(data).spawn)(v.password, v.salt)).rejects.toThrow(
        "Key derivation failed",
      );
    }
  });

  it(
    "the real worker reports pqbox's errors (a salt too short) instead of a key",
    async () => {
      const { spawn } = spawnOf(realWorker);
      await expect(workerStretch(spawn)("pw", new Uint8Array(8))).rejects.toThrow(
        "Key derivation failed",
      );
      await expect(stretchHere("pw", new Uint8Array(8))).rejects.toThrow();
    },
    ARGON_TIMEOUT,
  );
});
