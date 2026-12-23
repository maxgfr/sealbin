import { bundledLanguagesInfo } from "shiki/langs";
import { expect, it, vi } from "vitest";
import { detectLang } from "./lang";

vi.mock("highlight.js/lib/common", () => {
  throw new TypeError("Failed to fetch dynamically imported module");
});

it("seals as plain text when the language detector cannot be loaded (offline)", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await detectLang("SELECT id FROM users WHERE id = 1;", bundledLanguagesInfo)).toBe("");
});
