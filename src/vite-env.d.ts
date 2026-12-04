/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Comma-separated relay override, injected at build time by vite.config.ts. */
  readonly SEALBIN_RELAYS?: string;
}

/** URL of the key-derivation worker (src/core/kdf-worker.ts), provided by vite.config.ts. */
declare module "virtual:sealbin/kdf-worker" {
  const url: string | undefined;
  export default url;
}
