import { expect, it } from "vitest";
import { partOf } from "./deletion";

it("counts the relays only when some did not accept the deletion", () => {
  expect(partOf({ acceptedBy: ["a", "b"], asked: 5 })).toBe("2 of 5 relays");
  expect(partOf({ acceptedBy: ["a"], asked: 1 })).toBeNull();
});
