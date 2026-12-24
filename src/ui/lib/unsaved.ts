/**
 * What exists only in this tab, where one stray key or click would lose it for good: the text
 * being written, links nobody copied yet, the text of a burned paste. Memory only, like drafts:
 * nothing here touches storage. While there is any, closing the tab asks first.
 */
import { computed, effect, signal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { composeDraft } from "./draft";

/** Links of a sealed paste its author left before copying them; null = already copied. */
export interface PasteLinks {
  name: string;
  shareUrl: string | null;
  deleteUrl: string | null;
}

export interface KeptLinks extends PasteLinks {
  id: number;
}

let nextId = 1;
export const keptLinks = signal<readonly KeptLinks[]>([]);

/** Updates what is still to copy of a paste; forgets the paste when nothing is. */
export function updateKept(id: number, left: Partial<PasteLinks>): void {
  keptLinks.value = keptLinks.value
    .map((k) => (k.id === id ? { ...k, ...left } : k))
    .filter((k) => k.shareUrl !== null || k.deleteUrl !== null);
}

/** Forgets a paste that was deleted: its links open nothing any more. */
export function forgetLinks(links: Pick<PasteLinks, "shareUrl" | "deleteUrl">): void {
  keptLinks.value = keptLinks.value.filter(
    (k) =>
      (k.shareUrl === null || k.shareUrl !== links.shareUrl) &&
      (k.deleteUrl === null || k.deleteUrl !== links.deleteUrl),
  );
}

/** Keeps the links of a paste, except one the tab is opening right now (it is in the URL). */
export function keepLinks(links: PasteLinks, here: string): void {
  const kept = {
    ...links,
    id: nextId++,
    shareUrl: links.shareUrl === here ? null : links.shareUrl,
    deleteUrl: links.deleteUrl === here ? null : links.deleteUrl,
  };
  if (kept.shareUrl === null && kept.deleteUrl === null) return;
  keptLinks.value = [...keptLinks.value, kept];
}

/** Screens on display that hold something of their own (see `useHold`). */
const holds = signal(0);

/** Marks the calling screen as holding something unsaved while `on`. */
export function useHold(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    holds.value = holds.peek() + 1;
    return () => {
      holds.value = holds.peek() - 1;
    };
  }, [on]);
}

export const unsaved = computed(
  () => holds.value > 0 || keptLinks.value.length > 0 || composeDraft.value?.unsealed !== undefined,
);

/** Asks before the tab closes or reloads, only while something is unsaved. */
export function guardUnload(win: Window = window): () => void {
  const warn = (e: BeforeUnloadEvent) => e.preventDefault();
  return effect(() => {
    if (!unsaved.value) return;
    win.addEventListener("beforeunload", warn);
    return () => win.removeEventListener("beforeunload", warn);
  });
}

/** Question to ask before leaving the screen inside the app, or null. */
export const leaveQuestion = signal<string | null>(null);

/** Asks it. A yes also holds for the hashchange that follows: the router asks there too. */
export function mayLeave(): boolean {
  if (leaveQuestion.value !== null && !window.confirm(leaveQuestion.value)) return false;
  leaveQuestion.value = null;
  return true;
}
