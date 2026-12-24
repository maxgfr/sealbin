/**
 * Compose: write, seal, share.
 * Link mode seals in the browser and puts everything in the URL fragment: no network request.
 * Short link mode publishes the sealed paste to Nostr relays (burn after reading needs it).
 * The crypto (pqbox, WebAssembly) and Nostr (nostr-tools) modules are imported on demand, never upfront.
 * Prefill: set `composeDraft` (lib/draft.ts) before navigating home. `$mod+S` (Shortcuts) creates.
 */
import { useComputed, useSignal, useSignalEffect } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Paste } from "../../core/codec";
import type { Route } from "../../core/link";
import { Editor } from "../components/Editor";
import { QrDialog } from "../components/QrDialog";
import { CREATE_ARIA_KEYS, CREATE_KEY, useShortcutActions } from "../components/Shortcuts";
import { SizeMeter } from "../components/SizeMeter";
import { toast } from "../components/Toast";
import { copyText } from "../lib/clipboard";
import { partOf } from "../lib/deletion";
import { composeDraft, takeDraft } from "../lib/draft";
import { describeError } from "../lib/errors";
import {
  DEFAULT_EXPIRY,
  EXPIRY_OPTIONS,
  type ExpiryId,
  expiresAt,
  isExpiryId,
} from "../lib/expiry";
import { detectLang, type LangInfo, langFromFilename, langLabel, loadLanguages } from "../lib/lang";
import { fitsQr, pasteBytes, tooLargeText } from "../lib/size";
import { readTextFile } from "../lib/textFile";
import { forgetLinks, keepLinks, keptLinks, updateKept, useHold } from "../lib/unsaved";
import { routeUrl } from "../routes";

type Mode = "link" | "nostr";

/** Wait after the first character before loading the sealing code, to leave typing alone. */
const PRELOAD_MS = 1_000;

interface Result {
  /** Title or filename, to tell pastes apart once their page is left. */
  name: string;
  shareUrl: string;
  /** Copied, opened or shown as a QR code: the link exists outside this page. */
  shared: boolean;
  deleteCopied: boolean;
  /** Nostr only. Shown once: it is not recoverable afterwards. */
  deleteUrl: string | null;
  /** Short links only: what "Delete now" needs. Null once deleted from every relay. */
  owner: { ownerKey: Uint8Array; nostrId: string; eventId: string; createdAt: number } | null;
  /** "2 of 5 relays" after a deletion that only some accepted. */
  deletedOn?: string;
  mode: Mode;
  burn: boolean;
  /** A password was asked for: the link alone opens nothing. */
  locked: boolean;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** What would be lost by leaving the result page now. */
function linksToKeep(r: Result) {
  const deleted = r.deleteUrl !== null && r.owner === null;
  return {
    name: r.name,
    shareUrl: r.shared || deleted ? null : r.shareUrl,
    deleteUrl: r.deleteCopied || deleted ? null : r.deleteUrl,
  };
}

/** Whether a copy took the whole link: a part of one opens nothing. */
function isWhole(e: { currentTarget: HTMLInputElement }): boolean {
  const { selectionStart, selectionEnd, value } = e.currentTarget;
  return selectionStart === 0 && selectionEnd === value.length;
}

/** One link to copy, shown so that it can be selected when the browser refuses to copy it. */
function KeptLink({
  url,
  what,
  name,
  onCopied,
}: {
  url: string;
  what: "Link" | "Delete link";
  name: string;
  onCopied: () => void;
}) {
  return (
    <div class="sb-result__row">
      <input
        class="sb-input"
        aria-label={`${what} of “${name}”`}
        readOnly
        value={url}
        onFocus={(e) => e.currentTarget.select()}
        onCopy={(e) => {
          if (isWhole(e)) onCopied();
        }}
      />
      <button
        type="button"
        class="sb-button"
        onClick={async () => {
          if (await copyText(url, what)) onCopied();
        }}
      >
        Copy its {what.toLowerCase()}
      </button>
    </div>
  );
}

/** Links of earlier pastes, left behind before they were copied. */
function KeptLinksNotice() {
  return keptLinks.value.map((kept) => {
    const { id, name, shareUrl, deleteUrl } = kept;
    const what = shareUrl && deleteUrl ? "links" : shareUrl ? "link" : "delete link";
    return (
      <div key={id} class="sb-notice sb-notice--warning">
        <p class="sb-notice__body">
          You left “{name}” before copying its {what}. Only this tab still has{" "}
          {what === "links" ? "them" : "it"}.
        </p>
        <div class="sb-kept">
          {shareUrl && (
            <KeptLink
              url={shareUrl}
              what="Link"
              name={name}
              onCopied={() => updateKept(id, { shareUrl: null })}
            />
          )}
          {deleteUrl && (
            <KeptLink
              url={deleteUrl}
              what="Delete link"
              name={name}
              onCopied={() => updateKept(id, { deleteUrl: null })}
            />
          )}
          <button
            type="button"
            class="sb-button sb-button--ghost"
            onClick={() => updateKept(id, { shareUrl: null, deleteUrl: null })}
          >
            Forget it
          </button>
        </div>
      </div>
    );
  });
}

export function Compose() {
  const content = useSignal("");
  /** Bumped whenever the text is replaced from outside the editor (see Editor's `revision`). */
  const revision = useSignal(0);
  const title = useSignal("");
  const filename = useSignal("");
  /** Explicit choice from the select; "" = automatic (filename, then detection). */
  const chosenLang = useSignal("");
  /** Language a fork brings from the original paste: a starting value, not a hand choice. */
  const draftLang = useSignal("");
  const expiry = useSignal<ExpiryId>(DEFAULT_EXPIRY);
  const burn = useSignal(false);
  const password = useSignal("");
  const modeChoice = useSignal<Mode>("link");
  const busy = useSignal(false);
  const error = useSignal<string | null>(null);
  const result = useSignal<Result | null>(null);
  const languages = useSignal<LangInfo[]>([]);
  const qrOpen = useSignal(false);
  /** The paste being deleted, which may not be the one on display any more. */
  const deleting = useSignal<Result["owner"]>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const errorBox = useRef<HTMLParagraphElement>(null);
  /** The text of a fork whose original still exists: unchanged, there is nothing to lose. */
  const forked = useSignal("");
  const mounted = useRef(true);
  const [showPassword, setShowPassword] = useState(false);

  const mode = useComputed<Mode>(() => (burn.value ? "nostr" : modeChoice.value));
  const filenameLang = useComputed(() => langFromFilename(filename.value, languages.value));
  const editorLang = useComputed(
    () => chosenLang.value || draftLang.value || filenameLang.value || "",
  );

  useEffect(() => {
    const draft = takeDraft();
    if (draft) {
      if (draft.content !== undefined) setText(draft.content);
      if (draft.title !== undefined) title.value = draft.title;
      if (draft.filename !== undefined) filename.value = draft.filename;
      if (draft.lang !== undefined) draftLang.value = draft.lang;
      const own = draft.unsealed;
      if (own) {
        chosenLang.value = own.chosenLang;
        expiry.value = own.expiry;
        burn.value = own.burn;
        password.value = own.password;
        modeChoice.value = own.mode;
      } else if (!draft.lastCopy) {
        forked.value = draft.content ?? "";
      }
    }
    loadLanguages().then(
      (list) => {
        languages.value = list;
      },
      (err: unknown) => toast(`Language list unavailable: ${errorText(err)}`, "error"),
    );
    return () => {
      // Another screen, or a fresh Compose, takes over: leave what is not saved anywhere.
      mounted.current = false;
      if (result.value) {
        keepLinks(linksToKeep(result.value), location.href);
      } else if (isUnsealed()) {
        composeDraft.value = {
          title: title.value,
          filename: filename.value,
          lang: draftLang.value,
          content: content.value,
          unsealed: {
            chosenLang: chosenLang.value,
            expiry: expiry.value,
            burn: burn.value,
            password: password.value,
            mode: modeChoice.value,
          },
        };
      }
    };
  }, []);

  // A file dropped beside the editor would otherwise replace the page, and the text with it.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      const file = e.dataTransfer?.files[0];
      if (!file || e.defaultPrevented) return;
      e.preventDefault();
      if (!result.value) void openFile(file);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  useSignalEffect(() => {
    // Any edit, option or mode change invalidates a stale error message.
    void content.value;
    void title.value;
    void filename.value;
    void chosenLang.value;
    void draftLang.value;
    void expiry.value;
    void burn.value;
    void password.value;
    void modeChoice.value;
    error.value = null;
  });

  // The result replaces the form (and its focused Create button): move focus to its heading.
  const hasResult = result.value !== null;
  useEffect(() => {
    if (hasResult) resultHeading.current?.focus();
  }, [hasResult]);

  // The text until it is sealed, then the links until they are copied, exist only on this page.
  const left = result.value && linksToKeep(result.value);
  useHold(left ? left.shareUrl !== null || left.deleteUrl !== null : isUnsealed());

  // Sealing code is loaded while the paste is written: a deploy, or losing the network, between
  // opening the page and Create must not leave a text that cannot be sealed.
  const started = content.value !== "";
  const shareMode = mode.value;
  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => {
      const loading: Promise<unknown> =
        shareMode === "nostr"
          ? import("../../core/nostr").then(({ preload }) => preload())
          : import("../../core/codec");
      // Create loads it again and reports its own failure.
      loading.catch(() => {});
    }, PRELOAD_MS);
    return () => clearTimeout(timer);
  }, [started, shareMode]);

  function isUnsealed(): boolean {
    return content.value.trim() !== "" && content.value !== forked.value;
  }

  function fail(message: string) {
    error.value = message;
    // After the render that shows it.
    queueMicrotask(() => requestAnimationFrame(() => errorBox.current?.focus()));
  }

  async function create() {
    if (busy.value || result.value) return;
    if (!content.value.trim()) {
      fail("Nothing to seal yet. Write or drop some text first.");
      return;
    }
    busy.value = true;
    error.value = null;
    try {
      let lang = editorLang.value;
      if (!lang && filenameLang.value === null && languages.value.length > 0) {
        lang = await detectLang(content.value, languages.value);
      }
      const { encodeLinkPayload, PASTE_VERSION } = await import("../../core/codec");
      const paste: Paste = {
        v: PASTE_VERSION,
        title: title.value.trim(),
        lang,
        filename: filename.value.trim(),
        expiresAt: expiresAt(expiry.value),
        burn: burn.value,
        content: content.value,
      };
      const tooLarge = tooLargeText(pasteBytes(JSON.stringify(paste)));
      if (tooLarge) {
        fail(tooLarge);
        return;
      }
      const pw = password.value ? { password: password.value } : {};
      const fresh = {
        name: paste.title || paste.filename || "Untitled paste",
        shared: false,
        deleteCopied: false,
        locked: password.value !== "",
      };
      let sealed: Result;
      if (mode.value === "link") {
        const payload = await encodeLinkPayload(paste, pw);
        const share: Route = { kind: "link", payload, password: password.value !== "" };
        sealed = {
          ...fresh,
          shareUrl: routeUrl(share, location),
          deleteUrl: null,
          owner: null,
          mode: "link",
          burn: paste.burn,
        };
      } else {
        const { publishPaste } = await import("../../core/nostr");
        const r = await publishPaste(paste, pw);
        sealed = {
          ...fresh,
          shareUrl: routeUrl({ kind: "nostr", secret: r.secret }, location),
          deleteUrl: routeUrl(
            { kind: "delete", nostrId: r.nostrId, ownerKey: r.ownerKey },
            location,
          ),
          owner: {
            ownerKey: r.ownerKey,
            nostrId: r.nostrId,
            eventId: r.eventId,
            createdAt: r.createdAt,
          },
          mode: "nostr",
          burn: paste.burn,
        };
      }
      // Published while the author was already on another screen: its links are still theirs.
      if (mounted.current) result.value = sealed;
      else keepLinks(linksToKeep(sealed), location.href);
      password.value = "";
      setShowPassword(false);
    } catch (err) {
      const { title: what, body, action } = describeError(err);
      const first = action.kind === "reload" ? " Copy your text first: reloading clears it." : "";
      fail(`Could not create the paste. ${what}. ${body}${first}`);
    } finally {
      busy.value = false;
    }
  }

  useShortcutActions({
    create: () => void create(),
    qr: () => {
      if (result.value && fitsQr(result.value.shareUrl)) showQr();
    },
  });

  function mark(done: Partial<Pick<Result, "shared" | "deleteCopied">>) {
    if (result.value) result.value = { ...result.value, ...done };
  }

  function showQr() {
    qrOpen.value = true;
  }

  async function openFile(file: File) {
    if (busy.value) return;
    try {
      const { text, guessed } = await readTextFile(file);
      if (
        content.value.trim() !== "" &&
        !window.confirm(`Replace the current text with ${file.name}?`)
      ) {
        return;
      }
      setText(text);
      filename.value = file.name;
      // Nothing is left of the paste that was forked.
      draftLang.value = "";
      if (guessed) toast(`${file.name} is not UTF-8: check its accents.`, "error");
    } catch (err) {
      toast(`Could not open the file. ${errorText(err)}`, "error");
    }
  }

  function setText(text: string) {
    content.value = text;
    revision.value++;
  }

  function reset() {
    setText("");
    title.value = "";
    filename.value = "";
    chosenLang.value = "";
    draftLang.value = "";
    burn.value = false;
    forked.value = "";
    if (result.value) keepLinks(linksToKeep(result.value), location.href);
    result.value = null;
  }

  async function deleteNow() {
    const paste = result.value;
    if (!paste?.owner || deleting.value === paste.owner) return;
    const owner = paste.owner;
    deleting.value = owner;
    // The author can go on to another paste before the relays answer: only touch this one.
    const onDisplay = () => mounted.current && result.value?.owner === owner;
    const name = () => (onDisplay() ? "the paste" : `“${paste.name}”`);
    try {
      const { deletePaste } = await import("../../core/nostr");
      const deletion = await deletePaste(owner.ownerKey, owner.nostrId, {
        eventId: owner.eventId,
        createdAt: owner.createdAt,
      });
      const on = partOf(deletion);
      if (result.value && onDisplay()) {
        result.value = on ? { ...result.value, deletedOn: on } : { ...result.value, owner: null };
        toast(on ? `Deleted from ${on} only` : "Paste deleted");
      } else {
        if (!on) forgetLinks(paste);
        toast(on ? `${name()} deleted from ${on} only` : `${name()} deleted`);
      }
    } catch (err) {
      const { title: what, body } = describeError(err);
      toast(`Could not delete ${name()}. ${what}. ${body}`, "error");
    } finally {
      if (deleting.value === owner) deleting.value = null;
    }
  }

  if (result.value) {
    const { shareUrl, deleteUrl, owner, deletedOn } = result.value;
    const kind = result.value.mode;
    const burned = result.value.burn;
    const locked = result.value.locked;
    return (
      <section class="sb-compose" aria-labelledby="sb-result-title">
        <div class="sb-result">
          <h1 id="sb-result-title" class="sb-result__title" tabIndex={-1} ref={resultHeading}>
            Paste sealed
          </h1>
          <p class="sb-visually-hidden" role="status">
            Paste sealed. The share link is ready to copy.
          </p>
          <div class="sb-field">
            <label class="sb-field__label" for="sb-share-url">
              Share link
            </label>
            <div class="sb-result__row">
              <input
                id="sb-share-url"
                class="sb-input"
                readOnly
                value={shareUrl}
                onFocus={(e) => e.currentTarget.select()}
                onCopy={(e) => {
                  if (isWhole(e)) mark({ shared: true });
                }}
              />
              <button
                type="button"
                class="sb-button sb-button--primary"
                onClick={async () => {
                  if (await copyText(shareUrl, "Link")) mark({ shared: true });
                }}
              >
                Copy link
              </button>
            </div>
            <span class="sb-field__hint">
              {locked && "The password is not in the link: send it another way. "}
              {kind === "link"
                ? locked
                  ? "Anyone with both can read the paste."
                  : "The key is in the link. Anyone with it can read the paste."
                : burned
                  ? "The key is in the link. Opening it destroys the paste, so don't open it yourself."
                  : "The key is in the link. Relays only store ciphertext."}
            </span>
          </div>
          {kind === "link" && (
            <p class="sb-notice">
              This paste lives only in its link: nothing is stored, so there is nothing to delete.
              To delete it later or burn it after reading, use a short link.
            </p>
          )}
          {deleteUrl && !owner && (
            <p class="sb-notice" role="status">
              Paste deleted. Its link no longer opens it.
            </p>
          )}
          {deleteUrl && owner && (
            <div class="sb-field">
              <label class="sb-field__label" for="sb-delete-url">
                Delete link
              </label>
              <div class="sb-result__row">
                <input
                  id="sb-delete-url"
                  class="sb-input"
                  readOnly
                  value={deleteUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  onCopy={(e) => {
                    if (isWhole(e)) mark({ deleteCopied: true });
                  }}
                />
                <button
                  type="button"
                  class="sb-button"
                  onClick={async () => {
                    if (await copyText(deleteUrl, "Delete link")) mark({ deleteCopied: true });
                  }}
                >
                  Copy delete link
                </button>
              </div>
              <p class="sb-notice sb-notice--warning" role="status">
                {deletedOn
                  ? `Only ${deletedOn} accepted the deletion: the share link may still open the paste from the others. Try again, or keep the delete link to do it later.`
                  : "Shown once. Keep it to delete the paste before it expires."}
              </p>
              <div class="sb-toolbar__group">
                <button
                  type="button"
                  class="sb-button sb-button--danger"
                  onClick={() => void deleteNow()}
                  disabled={deleting.value === owner}
                >
                  {deleting.value === owner ? "Deleting…" : "Delete now"}
                </button>
              </div>
            </div>
          )}
          <div class="sb-compose__actions">
            <div class="sb-toolbar__group">
              {!burned && (
                <a
                  class="sb-button"
                  href={shareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => mark({ shared: true })}
                >
                  Open paste
                </a>
              )}
              {fitsQr(shareUrl) && (
                <button type="button" class="sb-button" aria-keyshortcuts="q" onClick={showQr}>
                  QR code
                </button>
              )}
            </div>
            <button type="button" class="sb-button" onClick={reset}>
              New paste
            </button>
          </div>
        </div>
        <QrDialog
          url={shareUrl}
          open={qrOpen.value && fitsQr(shareUrl)}
          onDrawn={() => mark({ shared: true })}
          onClose={() => {
            qrOpen.value = false;
          }}
        />
      </section>
    );
  }

  const langs = languages.value;
  return (
    <section class="sb-compose" aria-label="New paste">
      <KeptLinksNotice />
      {/* Frozen while sealing: what is typed then would be missing from the paste. */}
      <div class="sb-compose" inert={busy.value}>
        <div class="sb-compose__meta">
          <div class="sb-field">
            <label class="sb-field__label" for="sb-title">
              Title
            </label>
            <input
              id="sb-title"
              class="sb-input"
              value={title.value}
              onInput={(e) => {
                title.value = e.currentTarget.value;
              }}
              placeholder="Optional"
              autoComplete="off"
            />
          </div>
          <div class="sb-field">
            <label class="sb-field__label" for="sb-filename">
              Filename
            </label>
            <input
              id="sb-filename"
              class="sb-input"
              value={filename.value}
              onInput={(e) => {
                filename.value = e.currentTarget.value;
                // A new filename says more than the language carried over from a fork.
                draftLang.value = "";
              }}
              placeholder="e.g. main.rs"
              autoComplete="off"
              spellcheck={false}
            />
          </div>
          <div class="sb-field">
            <label class="sb-field__label" for="sb-lang">
              Language
            </label>
            <select
              id="sb-lang"
              class="sb-select"
              value={chosenLang.value}
              onChange={(e) => {
                chosenLang.value = e.currentTarget.value;
              }}
              aria-describedby="sb-lang-hint"
            >
              <option value="">Automatic</option>
              {langs.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <span id="sb-lang-hint" class="sb-field__hint">
              {chosenLang.value
                ? "Chosen by hand."
                : draftLang.value
                  ? `${langLabel(draftLang.value, langs)}, from the original paste.`
                  : filenameLang.value !== null
                    ? `${langLabel(filenameLang.value, langs)}, from the filename.`
                    : "Detected from the content when you create."}
            </span>
          </div>
        </div>

        <Editor
          value={content.value}
          revision={revision.value}
          onChange={(v) => {
            content.value = v;
          }}
          lang={editorLang.value}
          label="Paste content"
          onFile={openFile}
        />

        <div class="sb-compose__options">
          <div class="sb-field">
            <label class="sb-field__label" for="sb-expiry">
              Expires
            </label>
            <select
              id="sb-expiry"
              class="sb-select"
              value={expiry.value}
              onChange={(e) => {
                const v = e.currentTarget.value;
                if (isExpiryId(v)) expiry.value = v;
              }}
            >
              {EXPIRY_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div class="sb-field">
            <label class="sb-field__label" for="sb-password">
              Password
            </label>
            <div class="sb-result__row">
              <input
                id="sb-password"
                class="sb-input"
                {...(showPassword ? ({ type: "text" } as const) : ({ type: "password" } as const))}
                value={password.value}
                onInput={(e) => {
                  password.value = e.currentTarget.value;
                }}
                placeholder="Optional"
                autoComplete="new-password"
                autoCapitalize="none"
                spellcheck={false}
              />
              <button
                type="button"
                class="sb-button"
                aria-label="Show password"
                aria-pressed={showPassword}
                onClick={() => setShowPassword((on) => !on)}
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
          </div>
          <fieldset class="sb-field">
            <legend class="sb-field__label">Share as</legend>
            <div class="sb-segmented">
              <button
                type="button"
                class="sb-segmented__option"
                aria-pressed={mode.value === "link"}
                disabled={burn.value}
                onClick={() => {
                  modeChoice.value = "link";
                }}
              >
                Link
              </button>
              <button
                type="button"
                class="sb-segmented__option"
                aria-pressed={mode.value === "nostr"}
                onClick={() => {
                  modeChoice.value = "nostr";
                }}
              >
                Short link (Nostr)
              </button>
            </div>
          </fieldset>
          <label class="sb-check">
            <input
              type="checkbox"
              checked={burn.value}
              onChange={(e) => {
                burn.value = e.currentTarget.checked;
              }}
            />
            Burn after reading
          </label>
        </div>

        <p class="sb-field__hint">
          {burn.value
            ? "Burn after reading needs a short link: the first reader deletes it from the relays."
            : mode.value === "link"
              ? "Everything stays in the link. Expiry is checked by the reader's browser."
              : "Stored encrypted on public Nostr relays, which drop it when it expires."}
        </p>

        <SizeMeter
          paste={{
            // PASTE_VERSION; codec.ts stays out of the entry chunk
            v: 1,
            title: title.value.trim(),
            lang: editorLang.value,
            filename: filename.value.trim(),
            expiresAt: expiresAt(expiry.value),
            burn: burn.value,
            content: content.value,
          }}
          password={password.value !== ""}
          mode={mode.value}
          onShortLink={() => {
            modeChoice.value = "nostr";
          }}
        />
      </div>
      <p class="sb-visually-hidden" role="status">
        {busy.value ? "Sealing…" : ""}
      </p>

      {error.value && (
        <p class="sb-notice sb-notice--error" role="alert" tabIndex={-1} ref={errorBox}>
          {error.value}
        </p>
      )}

      <div class="sb-compose__actions">
        <div class="sb-toolbar__group">
          <input
            ref={fileInput}
            type="file"
            class="sb-visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void openFile(file);
            }}
          />
          <button
            type="button"
            class="sb-button sb-button--ghost"
            disabled={busy.value}
            onClick={() => fileInput.current?.click()}
          >
            Open file…
          </button>
        </div>
        <button
          type="button"
          class="sb-button sb-button--primary"
          onClick={() => void create()}
          disabled={busy.value}
          aria-keyshortcuts={CREATE_ARIA_KEYS}
        >
          {busy.value ? "Sealing…" : "Create"} <kbd class="sb-kbd">{CREATE_KEY}</kbd>
        </button>
      </div>
    </section>
  );
}
