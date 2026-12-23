import { afterEach, describe, expect, it, vi } from "vitest";
import {
  followOtherTabs,
  parseThemePref,
  setThemePref,
  THEME_STORAGE_KEY,
  themePref,
} from "./theme";

describe("parseThemePref", () => {
  it("defaults when nothing is stored", () => {
    expect(parseThemePref(null)).toEqual({ scheme: "system", code: "auto" });
  });

  it("reads a stored choice", () => {
    expect(parseThemePref('{"scheme":"dark","code":"nord"}')).toEqual({
      scheme: "dark",
      code: "nord",
    });
  });

  it("ignores malformed or unknown values field by field", () => {
    expect(parseThemePref("{oops")).toEqual({ scheme: "system", code: "auto" });
    expect(parseThemePref('{"scheme":"neon","code":"nord"}')).toEqual({
      scheme: "system",
      code: "nord",
    });
    expect(parseThemePref('{"scheme":"light","code":"<x>"}')).toEqual({
      scheme: "light",
      code: "auto",
    });
  });
});

describe("two tabs", () => {
  afterEach(() => vi.unstubAllGlobals());

  function browser(stored: string | null) {
    const data = new Map<string, string>();
    if (stored !== null) data.set(THEME_STORAGE_KEY, stored);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    });
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    return data;
  }

  it("changing one half keeps what another tab chose for the other half", () => {
    const data = browser(null);
    setThemePref({ scheme: "light", code: "auto" });
    // Another tab picks a code theme.
    data.set(THEME_STORAGE_KEY, '{"scheme":"light","code":"nord"}');
    setThemePref({ scheme: "dark" });
    expect(JSON.parse(data.get(THEME_STORAGE_KEY) ?? "")).toEqual({ scheme: "dark", code: "nord" });
  });

  it("keeps a choice that could not be saved when the other half changes", () => {
    browser('{"scheme":"light","code":"auto"}');
    const refuse = () => {
      throw new DOMException("quota", "QuotaExceededError");
    };
    localStorage.setItem = refuse;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    setThemePref({ scheme: "dark" });
    setThemePref({ code: "nord" });
    expect(themePref.value).toEqual({ scheme: "dark", code: "nord" });
    vi.restoreAllMocks();
  });

  it("follows a choice made in another tab without writing back", () => {
    const data = browser(null);
    const win = new EventTarget();
    followOtherTabs(win as unknown as Window);
    data.set(THEME_STORAGE_KEY, '{"scheme":"dark","code":"dracula"}');
    win.dispatchEvent(Object.assign(new Event("storage"), { key: "another-site:theme" }));
    expect(themePref.value.code).not.toBe("dracula");
    data.set(THEME_STORAGE_KEY, '{"scheme":"dark","code":"dracula"}');
    win.dispatchEvent(Object.assign(new Event("storage"), { key: THEME_STORAGE_KEY }));
    expect(themePref.value).toEqual({ scheme: "dark", code: "dracula" });
  });
});
