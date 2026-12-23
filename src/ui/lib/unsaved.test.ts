import { afterEach, describe, expect, it } from "vitest";
import { composeDraft } from "./draft";
import { forgetLinks, guardUnload, keepLinks, keptLinks, updateKept } from "./unsaved";

const LINKS = {
  name: "notes",
  shareUrl: "https://x.example/#/n/a",
  deleteUrl: "https://x.example/#/d/b",
};

/** Whether closing the tab would ask first. */
function asks(win: EventTarget): boolean {
  return !win.dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

afterEach(() => {
  keptLinks.value = [];
  composeDraft.value = null;
});

describe("links left behind", () => {
  it("are kept until each one is copied", () => {
    keepLinks(LINKS, "https://x.example/");
    const id = keptLinks.value[0]?.id ?? 0;
    updateKept(id, { shareUrl: null });
    expect(keptLinks.value).toMatchObject([{ shareUrl: null, deleteUrl: LINKS.deleteUrl }]);
    updateKept(id, { deleteUrl: null });
    expect(keptLinks.value).toEqual([]);
  });

  it("do not include the link the tab is opening, nor links already copied", () => {
    keepLinks(LINKS, LINKS.shareUrl);
    expect(keptLinks.value).toMatchObject([{ shareUrl: null, deleteUrl: LINKS.deleteUrl }]);
    keptLinks.value = [];
    keepLinks({ ...LINKS, shareUrl: null, deleteUrl: null }, "https://x.example/");
    expect(keptLinks.value).toEqual([]);
  });
});

describe("links of a deleted paste", () => {
  it("are forgotten, whichever is left, and those of other pastes stay", () => {
    const other = { name: "other", shareUrl: null, deleteUrl: "https://x.example/#/d/c" };
    const here = "https://x.example/";
    keepLinks({ ...LINKS, shareUrl: null }, here);
    keepLinks({ ...LINKS, deleteUrl: null }, here);
    keepLinks(other, here);
    keepLinks({ ...other, shareUrl: "https://x.example/#/n/c", deleteUrl: null }, here);
    forgetLinks(LINKS);
    expect(keptLinks.value.map((k) => k.name)).toEqual(["other", "other"]);
  });
});

describe("guardUnload", () => {
  it("asks only while something is unsaved", () => {
    const win = new EventTarget();
    const stop = guardUnload(win as unknown as Window);
    expect(asks(win)).toBe(false);

    keepLinks(LINKS, "https://x.example/");
    expect(asks(win)).toBe(true);
    keptLinks.value = [];
    expect(asks(win)).toBe(false);

    // A fork about to open is not the reader's own text; a draft they left unsealed is.
    composeDraft.value = { content: "forked" };
    expect(asks(win)).toBe(false);
    composeDraft.value = {
      content: "mine",
      unsealed: { chosenLang: "", expiry: "1w", burn: false, password: "", mode: "link" },
    };
    expect(asks(win)).toBe(true);
    stop();
    expect(asks(win)).toBe(false);
  });
});
