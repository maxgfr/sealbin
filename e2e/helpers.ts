import { expect, type Page } from "@playwright/test";

export const ORIGIN = "http://127.0.0.1:4173";

export interface ComposeOptions {
  content: string;
  title?: string;
  filename?: string;
  /** Expiry option label, e.g. "10 minutes". */
  expiry?: string;
  password?: string;
  nostr?: boolean;
  burn?: boolean;
  /** Paste the content from the clipboard instead of typing it (how long texts arrive). */
  paste?: boolean;
}

export interface Created {
  shareUrl: string;
  deleteUrl: string | null;
}

/** Types `text` into the CodeMirror editor (no auto-indent or bracket surprises: inserted as is). */
export async function typeInEditor(page: Page, text: string): Promise<void> {
  const editor = page.getByRole("textbox", { name: "Paste content" });
  await editor.click();
  await page.keyboard.insertText(text);
}

/**
 * Pastes `text` into the editor as one clipboard paste. keyboard.insertText goes through the IME
 * input path, which takes seconds in Chromium and minutes in WebKit for hundreds of kilobytes.
 */
export async function pasteInEditor(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox", { name: "Paste content" }).click();
  await page.locator(".cm-content").evaluate((el, t) => {
    const data = new DataTransfer();
    data.setData("text/plain", t);
    // Firefox gives a constructed ClipboardEvent an empty clipboardData, whatever the init says.
    const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: data });
    el.dispatchEvent(paste);
  }, text);
}

/** Opens Compose, fills it in and creates the paste; returns the links from the result panel. */
export async function createPaste(page: Page, o: ComposeOptions): Promise<Created> {
  await page.goto("./");
  if (o.title) await page.locator("#sb-title").fill(o.title);
  if (o.filename) await page.locator("#sb-filename").fill(o.filename);
  if (o.paste) await pasteInEditor(page, o.content);
  else await typeInEditor(page, o.content);
  if (o.expiry) await page.locator("#sb-expiry").selectOption({ label: o.expiry });
  if (o.password) await page.locator("#sb-password").fill(o.password);
  if (o.nostr) await page.getByRole("button", { name: "Short link (Nostr)" }).click();
  if (o.burn) await page.getByRole("checkbox", { name: "Burn after reading" }).check();
  await page.getByRole("button", { name: /^Create/ }).click();
  return readResult(page);
}

export async function readResult(page: Page): Promise<Created> {
  await expect(page.locator("#sb-result-title")).toHaveText("Paste sealed", { timeout: 15_000 });
  const shareUrl = await page.locator("#sb-share-url").inputValue();
  const del = page.locator("#sb-delete-url");
  const deleteUrl = (await del.count()) > 0 ? await del.inputValue() : null;
  return { shareUrl, deleteUrl };
}

/**
 * A password link paste sealed before the key derivation moved to a worker, by the main-thread
 * Argon2id: opening it proves the worker derives the very same key (src/core/testing/vectors.ts).
 */
export const LEGACY_PASSWORD_LINK = {
  url: "./#/p/ukOHPp-j8VsTUPgN4bmw7cHdtjDGoUNu4XVKLFwzYW0CAY1pmw8xeDvSRGRVULUQ48xQUUICMQFJ6pb6Fuq9_Kkz-CWyfcKi-AiXljJdX9u3FG_IhAAzY4SPcS9FQ16yY44NV-GRAQ_DFbcuz0e6qEp7qTFeXFVAfPLiTyoscw3Hr60svLgXHLwB4IxNrjDmXLbFNOXWDVS-AUkjXbuIPPNHABiTTQY3XQ-v09t_bYx9kO5tNoRoOaEitOlgFp7Qxv6VAkaQ_rD_anKzkTXU",
  password: "p\u00e4ssw\u00f6rd \u{1f510}",
  title: "Before the worker",
  content: "sealed with the main-thread Argon2id",
};

export interface KdfWorkers {
  /** URLs of the key-derivation workers the page started (one per password derivation). */
  urls: string[];
  /** How many keys came back from a worker (rather than from the page's own fallback). */
  keys(): Promise<number>;
}

/** Watches the key-derivation workers; call before the page's first navigation. */
export async function watchKdfWorkers(page: Page): Promise<KdfWorkers> {
  const urls: string[] = [];
  page.on("worker", (w) => {
    if (/\/assets\/kdf-worker-[\w-]+\.js$/.test(w.url())) urls.push(w.url());
  });
  await page.addInitScript(() => {
    const scope = window as unknown as { __kdfKeys: number };
    scope.__kdfKeys = 0;
    const Native = window.Worker;
    window.Worker = class extends Native {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", (e: MessageEvent<{ key?: unknown }>) => {
          if (e.data?.key instanceof Uint8Array) scope.__kdfKeys++;
        });
      }
    };
  });
  return {
    urls,
    keys: () => page.evaluate(() => (window as unknown as { __kdfKeys: number }).__kdfKeys),
  };
}

/** Types the password on the Unlock screen and submits it. */
export async function unlock(page: Page, password: string): Promise<void> {
  await page.locator("#sb-unlock-password").fill(password);
  await page.getByRole("button", { name: "Unlock" }).click();
}

/** Lines of the highlighted code view, as text. */
export async function codeLines(page: Page): Promise<string[]> {
  await expect(
    page.locator("section.sb-code .sb-code__line .sb-code__content").first(),
  ).toBeVisible();
  return page.locator("section.sb-code .sb-code__line .sb-code__content").allInnerTexts();
}
