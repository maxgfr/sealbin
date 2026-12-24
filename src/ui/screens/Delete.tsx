/**
 * Delete screen for `#/d/…` (owner key + paste id). The fragment is removed from the URL on arrival, so
 * the owner key leaves the address bar and the history at once; this screen keeps it in memory
 * until the reader confirms or leaves.
 */
import { useEffect, useState } from "preact/hooks";
import type { Route } from "../../core/link";
import { partOf } from "../lib/deletion";
import { describeError } from "../lib/errors";
import { dropFragment, navigate } from "../routes";

type DeleteRoute = Extract<Route, { kind: "delete" }>;

type State =
  | { s: "confirm" }
  | { s: "deleting" }
  /** `on`: "2 of 5 relays" when some did not accept, null when all did. */
  | { s: "deleted"; relays: number; on: string | null }
  | { s: "error"; error: unknown };

export function Delete({ route }: { route: DeleteRoute }) {
  const [state, setState] = useState<State>({ s: "confirm" });

  useEffect(() => {
    dropFragment();
  }, []);

  async function destroy() {
    setState({ s: "deleting" });
    try {
      const { deletePaste } = await import("../../core/nostr");
      const deletion = await deletePaste(route.ownerKey, route.nostrId);
      setState({ s: "deleted", relays: deletion.acceptedBy.length, on: partOf(deletion) });
    } catch (err) {
      setState({ s: "error", error: err });
    }
  }

  if (state.s === "deleted") {
    return (
      <section class="sb-interstitial" aria-labelledby="sb-delete-title" role="status">
        <h1 id="sb-delete-title" class="sb-interstitial__title">
          {state.on ? `Deleted from ${state.on} only` : "Paste deleted"}
        </h1>
        <p class="sb-interstitial__body">
          {state.on
            ? "The others did not accept the deletion: the share link may still open the paste from them, until it expires, or for good if it never does. Try again, or keep the delete link to do it later."
            : `${state.relays === 1 ? "1 relay" : `${state.relays} relays`} accepted the deletion. The share link no longer opens the paste.`}
        </p>
        <div class="sb-interstitial__actions">
          {state.on && (
            <button
              type="button"
              class="sb-button sb-button--danger"
              onClick={() => void destroy()}
            >
              Try again
            </button>
          )}
          <button
            type="button"
            class="sb-button sb-button--primary"
            onClick={() => navigate({ kind: "home" })}
          >
            New paste
          </button>
        </div>
      </section>
    );
  }

  const error = state.s === "error" ? describeError(state.error) : null;
  return (
    <section
      class="sb-interstitial sb-interstitial--warning"
      aria-labelledby="sb-delete-title"
      aria-busy={state.s === "deleting"}
    >
      <h1 id="sb-delete-title" class="sb-interstitial__title">
        Delete this paste?
      </h1>
      <p class="sb-interstitial__body">
        Its short link stops working for everyone. This cannot be undone.
      </p>
      {error && (
        <p class="sb-notice sb-notice--error" role="alert">
          <strong>{error.title}.</strong> {error.body}
        </p>
      )}
      <div class="sb-interstitial__actions">
        <button
          type="button"
          class="sb-button sb-button--danger"
          disabled={state.s === "deleting"}
          onClick={() => void destroy()}
        >
          {state.s === "deleting" ? "Deleting…" : error ? "Try again" : "Delete paste"}
        </button>
        <button
          type="button"
          class="sb-button"
          // The relays are already asked: leaving would not stop them.
          disabled={state.s === "deleting"}
          onClick={() => navigate({ kind: "home" })}
        >
          Keep it
        </button>
      </div>
    </section>
  );
}
