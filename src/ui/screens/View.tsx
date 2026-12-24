/**
 * Paste viewer for `#/l/…`, `#/p/…` (link mode, decrypted locally with no network request) and
 * `#/n/…` (fetched from Nostr relays). The core modules are imported on demand.
 *
 * Flow: load → (password prompt) → (burn interstitial) → paste. A burn paste is fetched and
 * decrypted but shown only after "Reveal"; then it is burned on the relays and the secret is
 * dropped from the URL, while the plaintext stays on screen. Reveal fetches again first: another
 * reader may have burned it since this tab loaded it. The paste is said to be destroyed only once
 * every relay has accepted it; until then the reader can ask again.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Paste } from "../../core/codec";
import { ExpiredError, PasswordRequiredError, WrongPasswordError } from "../../core/errors";
import { type LineRange, type Route, serializeRoute } from "../../core/link";
import { CodeView } from "../components/CodeView";
import { Markdown } from "../components/Markdown";
import { QrDialog } from "../components/QrDialog";
import { useShortcutActions } from "../components/Shortcuts";
import { toast } from "../components/Toast";
import { Toolbar } from "../components/Toolbar";
import { copyText } from "../lib/clipboard";
import { partOf } from "../lib/deletion";
import { downloadName, openRaw, saveText } from "../lib/download";
import { composeDraft } from "../lib/draft";
import { describeError } from "../lib/errors";
import { formatTimeLeft } from "../lib/expiry";
import { langFromFilename, loadLanguages } from "../lib/lang";
import { fitsQr } from "../lib/size";
import { leaveQuestion, useHold } from "../lib/unsaved";
import { dropFragment, navigate, routeUrl } from "../routes";
import { Burn } from "./Burn";
import { ErrorState } from "./ErrorState";
import { Unlock } from "./Unlock";

type ViewRoute = Extract<Route, { kind: "link" | "nostr" }>;

interface Loaded {
  paste: Paste;
  /** Short links only: what burnPaste needs. */
  event?: { id: string; createdAt: number; chunks: number };
  /** The password it was opened with, to fetch it again before a burn reveal. */
  password?: string;
}

/** How often an open paste checks whether it has expired. */
const EXPIRY_CHECK_MS = 30_000;

/**
 * How far the destruction of a revealed burn paste got; null for any other paste. `on` counts the
 * relays when only some accepted it.
 */
type Burned = { s: "asking" | "destroyed" | "refused" } | { s: "partly"; on: string } | null;

type State =
  | { s: "loading" }
  | { s: "password"; error: string | null; busy: boolean }
  | { s: "burn"; loaded: Loaded; busy: boolean }
  | { s: "ready"; loaded: Loaded; burned: Burned }
  | { s: "error"; error: unknown };

async function load(r: ViewRoute, password: string | undefined): Promise<Loaded> {
  const opts = password === undefined ? {} : { password };
  if (r.kind === "link") {
    const { decodeLinkPayload } = await import("../../core/codec");
    return { paste: await decodeLinkPayload(r.payload, opts), ...opts };
  }
  const { fetchPaste } = await import("../../core/nostr");
  const res = await fetchPaste(r.secret, opts);
  return {
    paste: res.paste,
    event: { id: res.eventId, createdAt: res.createdAt, chunks: res.chunks },
    ...opts,
  };
}

export function View({ route }: { route: ViewRoute }) {
  const [state, setState] = useState<State>(
    route.kind === "link" && route.password
      ? { s: "password", error: null, busy: false }
      : { s: "loading" },
  );
  const [attempt, setAttempt] = useState(0);

  async function open(password?: string) {
    try {
      const loaded = await load(route, password);
      setState(
        loaded.paste.burn && route.kind === "nostr"
          ? { s: "burn", loaded, busy: false }
          : { s: "ready", loaded, burned: null },
      );
    } catch (err) {
      if (err instanceof PasswordRequiredError) {
        setState({ s: "password", error: null, busy: false });
      } else if (err instanceof WrongPasswordError) {
        setState({ s: "password", error: describeError(err).body, busy: false });
      } else {
        setState({ s: "error", error: err });
      }
    }
  }

  // Runs on mount, and again for each "Try again" (`attempt`).
  useEffect(() => {
    if (state.s === "loading") void open();
  }, [attempt]);

  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const revealing = useRef(false);
  async function reveal(cached: Loaded) {
    if (revealing.current) return;
    revealing.current = true;
    setState({ s: "burn", loaded: cached, busy: true });
    let loaded: Loaded;
    try {
      // Still there? Another reader may have burned it while this tab sat on the interstitial.
      loaded = await load(route, cached.password);
    } catch (err) {
      setState({ s: "error", error: err });
      return;
    } finally {
      revealing.current = false;
    }
    // The reader left meanwhile: nobody saw the paste, so it must not be destroyed.
    if (!mounted.current) return;
    dropFragment();
    destroy(loaded);
  }

  /** Asks the relays to destroy a revealed paste, and shows what they answered. */
  function destroy(loaded: Loaded) {
    if (route.kind !== "nostr" || !loaded.event) return;
    setState({ s: "ready", loaded, burned: { s: "asking" } });
    const { secret } = route;
    const { id, createdAt, chunks } = loaded.event;
    import("../../core/nostr")
      .then(({ burnPaste }) => burnPaste(secret, id, { createdAt, chunks }))
      .then(
        (deletion) => {
          const on = partOf(deletion);
          setState({ s: "ready", loaded, burned: on ? { s: "partly", on } : { s: "destroyed" } });
          toast(
            on
              ? `Destroyed on ${on}. The link may still work.`
              : "Destroyed on the relays. The link no longer works.",
          );
        },
        (err: unknown) => {
          console.warn("sealbin: the paste could not be destroyed", err);
          setState({ s: "ready", loaded, burned: { s: "refused" } });
          // Left meanwhile: this screen cannot say it any more.
          if (!mounted.current) {
            toast("No relay confirmed: the burned paste may not be destroyed.", "error");
          }
        },
      );
  }

  switch (state.s) {
    case "loading":
      return (
        <p class="sb-notice" role="status">
          {route.kind === "nostr" ? "Fetching from relays…" : "Decrypting…"}
        </p>
      );
    case "password":
      return (
        <Unlock
          error={state.error}
          busy={state.busy}
          onSubmit={(pw) => {
            setState({ s: "password", error: null, busy: true });
            void open(pw);
          }}
        />
      );
    case "burn":
      return <Burn busy={state.busy} onReveal={() => void reveal(state.loaded)} />;
    case "error":
      return (
        <ErrorState
          error={state.error}
          onRetry={() => {
            setState({ s: "loading" });
            setAttempt((n) => n + 1);
          }}
          onPassword={() => setState({ s: "password", error: null, busy: false })}
        />
      );
    case "ready":
      return (
        <PasteView
          route={route}
          paste={state.loaded.paste}
          burned={state.burned}
          focusTitle={state.burned !== null || state.loaded.password !== undefined}
          onDestroy={() => destroy(state.loaded)}
          onExpired={(expiresAt) => setState({ s: "error", error: new ExpiredError(expiresAt) })}
        />
      );
  }
}

function PasteView({
  route,
  paste,
  burned,
  focusTitle,
  onDestroy,
  onExpired,
}: {
  route: ViewRoute;
  paste: Paste;
  burned: Burned;
  /** The paste replaces a form the reader just used: its focus goes to the title. */
  focusTitle: boolean;
  onDestroy: () => void;
  onExpired: (expiresAt: number) => void;
}) {
  const [wrap, setWrap] = useState(false);
  const isMarkdown = paste.lang === "markdown";
  const [rendered, setRendered] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    if (focusTitle) title.current?.focus({ preventScroll: true });
    return () => {
      mounted.current = false;
    };
  }, []);

  // A burned paste is nowhere else: ask before leaving it uncopied, or before the relays answer.
  // A download does not settle it: the browser does not tell whether the file was saved.
  const lastCopy = burned !== null && !copied;
  useHold(lastCopy || burned?.s === "asking");
  // Before the next key press: an effect that waits for a paint would still ask the old question.
  useLayoutEffect(() => {
    if (!lastCopy) return;
    leaveQuestion.value = downloaded
      ? "This paste exists only on this page and in the file, if it was saved. Leave now?"
      : "This paste exists only on this page now. Leave without copying it?";
    return () => {
      leaveQuestion.value = null;
    };
  }, [lastCopy, downloaded]);
  const shareUrl = burned ? null : routeUrl(route, location);
  const canQr = shareUrl !== null && fitsQr(shareUrl);
  // Re-render on a timer so the badge counts down, and leave once the paste expires. A burned
  // paste is already destroyed: its plaintext stays for the reader to copy.
  const [, setNow] = useState(Date.now());
  const { expiresAt } = paste;
  useEffect(() => {
    if (expiresAt === null || burned) return;
    const check = () => {
      if (Date.now() >= expiresAt) onExpired(expiresAt);
      else setNow(Date.now());
    };
    const timer = setInterval(check, EXPIRY_CHECK_MS);
    return () => clearInterval(timer);
  }, [expiresAt, burned]);

  const actions = {
    wrap: () => setWrap((w) => !w),
    markdown: () => {
      if (isMarkdown) setRendered((r) => !r);
    },
    copyContent: async () => {
      if (await copyText(paste.content, "Content")) setCopied(true);
    },
    copyLink: () => {
      if (shareUrl) void copyText(shareUrl, "Link");
    },
    qr: () => {
      if (canQr) setQrOpen(true);
    },
    raw: () => openRaw(paste.content),
    download: () => {
      saveText(paste.content, downloadName(paste));
      setDownloaded(true);
    },
    fork: () => {
      if (
        composeDraft.value?.unsealed &&
        !window.confirm("Replace the text you were writing, which is not sealed yet?")
      ) {
        return;
      }
      // Compose derives the language from the filename again; only a language the filename does
      // not give is carried over (if the language list fails to load, it is carried as before).
      const draft = (fromName: string | null) => {
        // The reader went elsewhere while the language list was loading.
        if (!mounted.current) return;
        composeDraft.value = {
          title: paste.title,
          filename: paste.filename,
          ...(fromName === paste.lang ? {} : { lang: paste.lang }),
          content: paste.content,
          lastCopy,
        };
        // Compose has the text now: nothing is lost by leaving.
        leaveQuestion.value = null;
        navigate({ kind: "home" });
      };
      if (!paste.filename) return draft(null);
      const { filename } = paste;
      void loadLanguages().then(
        (infos) => draft(langFromFilename(filename, infos)),
        (err: unknown) => {
          console.warn("sealbin: language list unavailable for fork", err);
          draft(null);
        },
      );
    },
  };
  useShortcutActions(actions);

  const selectLines = (lines: LineRange) => navigate({ ...route, lines });
  const heading = paste.title || paste.filename || "Untitled paste";

  return (
    <section class="sb-view" aria-labelledby="sb-view-title">
      <div class="sb-view__head">
        <h1 id="sb-view-title" class="sb-toolbar__title" title={heading} tabIndex={-1} ref={title}>
          {heading}
        </h1>
        <div class="sb-view__badges">
          {paste.filename && paste.title && <span class="sb-badge">{paste.filename}</span>}
          <span class="sb-badge sb-badge--seal">Encrypted</span>
          {burned ? (
            <span class="sb-badge sb-badge--warning">
              {burned.s === "destroyed" || burned.s === "partly"
                ? "Burned after reading"
                : "Burn after reading"}
            </span>
          ) : paste.expiresAt !== null ? (
            <span class="sb-badge sb-badge--warning" title={new Date(paste.expiresAt).toString()}>
              Expires in {formatTimeLeft(paste.expiresAt)}
              {route.kind === "link" && " · checked by your browser only"}
            </span>
          ) : (
            <span class="sb-badge">Never expires</span>
          )}
        </div>
      </div>
      {burned && (
        <div class="sb-notice sb-notice--warning" role="status">
          {burned.s === "destroyed"
            ? "This paste is destroyed and its link no longer works. Copy or download it now: it is gone once you leave this page."
            : burned.s === "partly"
              ? `Only ${burned.on} accepted to destroy this paste: its link may still open it from the others. Copy or download it now, and try the others again before you leave this page.`
              : burned.s === "asking"
                ? "Asking the relays to destroy this paste. Keep this page open until they answer."
                : "No relay confirmed: this paste may not be destroyed, and its link may still open it. Check your connection, then try again before you leave this page."}
        </div>
      )}
      {(burned?.s === "refused" || burned?.s === "partly") && (
        <div class="sb-toolbar__group">
          <button type="button" class="sb-button sb-button--danger" onClick={onDestroy}>
            {burned.s === "partly" ? "Try the other relays again" : "Destroy it now"}
          </button>
        </div>
      )}
      <Toolbar
        wrap={wrap}
        onWrap={actions.wrap}
        markdown={isMarkdown ? { on: rendered, toggle: actions.markdown } : undefined}
        onCopyContent={actions.copyContent}
        onCopyLink={shareUrl ? actions.copyLink : undefined}
        onQr={canQr ? actions.qr : undefined}
        onRaw={actions.raw}
        onDownload={actions.download}
        onFork={actions.fork}
      />
      {isMarkdown && rendered ? (
        <Markdown content={paste.content} />
      ) : (
        <CodeView
          content={paste.content}
          lang={paste.lang}
          wrap={wrap}
          lines={route.lines}
          lineHref={burned ? undefined : (lines) => serializeRoute({ ...route, lines })}
          onSelectLines={burned ? undefined : selectLines}
        />
      )}
      {shareUrl && (
        <QrDialog url={shareUrl} open={qrOpen && canQr} onClose={() => setQrOpen(false)} />
      )}
    </section>
  );
}
