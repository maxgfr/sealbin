/**
 * Prefill for Compose. A screen that wants to open Compose with content (Fork) sets
 * `composeDraft.value` and then navigates home; Compose takes the draft once on mount and clears
 * it. Fields left out keep Compose's defaults. Compose itself leaves its text here when the reader
 * goes to another screen before sealing it. Memory only: drafts never touch storage.
 */
import { signal } from "@preact/signals";
import type { Paste } from "../../core/codec";
import type { ExpiryId } from "./expiry";

/** Options of a paste that was being written, restored with its text. */
export interface UnsealedOptions {
  chosenLang: string;
  expiry: ExpiryId;
  burn: boolean;
  password: string;
  mode: "link" | "nostr";
}

export interface ComposeDraft
  extends Partial<Pick<Paste, "title" | "filename" | "lang" | "content">> {
  /** Present when the draft is text left unsealed in Compose, not a fork. */
  unsealed?: UnsealedOptions;
  /** A fork of a burned paste nobody copied: this text exists nowhere else. */
  lastCopy?: boolean;
}

export const composeDraft = signal<ComposeDraft | null>(null);

/** Read and clear the pending draft. */
export function takeDraft(): ComposeDraft | null {
  const draft = composeDraft.value;
  composeDraft.value = null;
  return draft;
}
