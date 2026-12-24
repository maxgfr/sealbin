import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRoute, type Route, serializeRoute } from "../core/link";
import { leaveQuestion, mayLeave } from "./lib/unsaved";
import {
  baseUrl,
  dropFragment,
  navigate,
  route,
  routeKey,
  routeUrl,
  startRouter,
  visit,
} from "./routes";

const loc = { origin: "https://sealbin.maxgfr.fr", pathname: "/" };

/** Minimal window stand-in: a hash, a history and hashchange listeners. */
function fakeWindow(hash = "") {
  const listeners = new Set<() => void>();
  const clicks = new Set<(e: MouseEvent) => void>();
  const setUrl = (_s: unknown, _t: string, url: string) => {
    hash = url.startsWith("#") ? url : "";
  };
  const win = {
    location: {
      pathname: "/",
      search: "",
      get hash() {
        return hash;
      },
      set hash(v: string) {
        hash = v;
        for (const l of listeners) l();
      },
    },
    history: {
      state: null,
      replaceState: setUrl,
      pushState: vi.fn(setUrl),
    },
    addEventListener: (type: string, l: (e: MouseEvent) => void) =>
      (type === "click" ? clicks : listeners).add(l),
    removeEventListener: (type: string, l: (e: MouseEvent) => void) =>
      (type === "click" ? clicks : listeners).delete(l),
  };
  /** Dispatches a primary click on a link with this href (the shape the router reads). */
  const clickLink = (href: string, init: Partial<MouseEvent> = {}) => {
    const link = { getAttribute: () => href, hasAttribute: () => false };
    const target = { closest: () => link };
    const event = { defaultPrevented: false, button: 0, target, ...init } as unknown as MouseEvent;
    for (const l of clicks) l(event);
  };
  return { win: win as unknown as Window, listeners, clicks, clickLink, getHash: () => hash };
}

describe("URL helpers", () => {
  it("builds absolute URLs from the site's address", () => {
    expect(baseUrl(loc)).toBe("https://sealbin.maxgfr.fr/");
    expect(routeUrl({ kind: "link", payload: "abc", password: true }, loc)).toBe(
      "https://sealbin.maxgfr.fr/#/p/abc",
    );
    const secret = new Uint8Array(32).fill(1);
    const url = routeUrl({ kind: "nostr", secret }, loc);
    expect(url.startsWith("https://sealbin.maxgfr.fr/#/n/")).toBe(true);
    expect(parseRoute(new URL(url).hash)).toEqual({ kind: "nostr", secret });
  });

  it("builds delete URLs that round-trip", () => {
    const del: Route = {
      kind: "delete",
      nostrId: "ab".repeat(32),
      ownerKey: new Uint8Array(32).fill(7),
    };
    const url = routeUrl(del, loc);
    expect(parseRoute(new URL(url).hash)).toEqual(del);
  });

  it("gives distinct keys to distinct routes", () => {
    expect(routeKey({ kind: "home" })).toBe("#/");
    expect(routeKey({ kind: "link", payload: "a", password: false })).not.toBe(
      routeKey({ kind: "link", payload: "b", password: false }),
    );
  });

  it("keeps the same key when only the line range changes", () => {
    const base: Route = { kind: "link", payload: "a", password: false };
    expect(routeKey({ ...base, lines: { start: 3, end: 7 } })).toBe(routeKey(base));
  });
});

describe("router", () => {
  it("follows hashchange and stops when unsubscribed", () => {
    const { win, listeners, clicks } = fakeWindow("#/l/abc");
    const stop = startRouter(win);
    expect(route.value).toEqual({ kind: "link", payload: "abc", password: false });
    win.location.hash = "#/zzz";
    expect(route.value).toEqual({ kind: "not-found" });
    stop();
    expect(listeners.size).toBe(0);
    expect(clicks.size).toBe(0);
  });

  it("navigates by hash, or replaces the entry without a hashchange", () => {
    const { win, getHash } = fakeWindow("#/l/abc");
    const stop = startRouter(win);
    navigate({ kind: "home" }, { win });
    expect(getHash()).toBe("#/");
    expect(route.value).toEqual({ kind: "home" });
    navigate({ kind: "link", payload: "xyz", password: false }, { win, replace: true });
    expect(getHash()).toBe("#/l/xyz");
    expect(route.value).toEqual({ kind: "link", payload: "xyz", password: false });
    stop();
  });

  it("bumps the visit when the same route opens again, not when only lines change", () => {
    const { win } = fakeWindow("#/l/abc");
    const stop = startRouter(win);
    const before = visit.value;
    // The same link reopened (e.g. after dropFragment removed it from the URL).
    win.location.hash = "#/l/abc";
    expect(visit.value).toBe(before + 1);
    win.location.hash = serializeRoute({
      kind: "link",
      payload: "abc",
      password: false,
      lines: { start: 2, end: 4 },
    });
    expect(visit.value).toBe(before + 1);
    stop();
  });

  it("bumps the visit when navigating home from home", () => {
    const { win } = fakeWindow("#/");
    const stop = startRouter(win);
    const before = visit.value;
    navigate({ kind: "home" }, { win });
    expect(visit.value).toBe(before + 1);
    expect(route.value).toEqual({ kind: "home" });
    stop();
  });

  it("bumps the visit when a link to the hash already shown is clicked", () => {
    const { win, clickLink } = fakeWindow("#/");
    const stop = startRouter(win);
    const before = visit.value;
    clickLink("#/");
    expect(visit.value).toBe(before + 1);
    expect(route.value).toEqual({ kind: "home" });
    // Modified clicks, links elsewhere and handled clicks are left alone.
    clickLink("#/", { metaKey: true });
    clickLink("#/l/other");
    clickLink("#/", { defaultPrevented: true });
    expect(visit.value).toBe(before + 1);
    stop();
  });

  it("does not remount when a line number of the shown paste is clicked again", () => {
    const lines = serializeRoute({
      kind: "link",
      payload: "abc",
      password: false,
      lines: { start: 5, end: 5 },
    });
    const { win, clickLink } = fakeWindow(lines);
    const stop = startRouter(win);
    const before = visit.value;
    clickLink(lines);
    expect(visit.value).toBe(before);
    stop();
  });
});

describe("leaving the only copy of a paste", () => {
  const confirm = vi.fn<(question?: string) => boolean>();
  afterEach(() => {
    leaveQuestion.value = null;
    confirm.mockReset();
    vi.unstubAllGlobals();
  });

  /** A burned paste on display: its secret is out of the URL, and it is nowhere else. */
  function burned() {
    vi.stubGlobal("window", { confirm });
    const fake = fakeWindow("#/l/abc");
    const stop = startRouter(fake.win);
    dropFragment(fake.win);
    leaveQuestion.value = "Leave?";
    return { ...fake, stop, shown: route.value, seen: visit.value };
  }

  it("asks when the browser goes back, and stays when the answer is no", () => {
    const { win, getHash, stop, shown, seen } = burned();
    confirm.mockReturnValue(false);
    for (const hash of ["#/", "#/l/abc"]) {
      win.location.hash = hash;
      expect(route.value).toBe(shown);
      expect(visit.value).toBe(seen);
      expect(getHash()).toBe("");
    }
    // It goes back over the entry the browser went to, and asks again the next time.
    expect(win.history.pushState).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledTimes(2);

    confirm.mockReturnValue(true);
    win.location.hash = "#/";
    expect(route.value).toEqual({ kind: "home" });
    stop();
  });

  it("does not ask twice when a button or a link already did", () => {
    const { win, stop } = burned();
    confirm.mockReturnValue(true);
    expect(mayLeave()).toBe(true);
    navigate({ kind: "home" }, { win });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(route.value).toEqual({ kind: "home" });
    stop();
  });
});
