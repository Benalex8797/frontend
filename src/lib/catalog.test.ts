import { describe, expect, it } from "vitest";
import { lowestPrice, sameFilters } from "./catalog.js";

describe("lowestPrice (#371)", () => {
  it("finds the minimum of a collection larger than the argument limit", () => {
    const list = Array.from({ length: 500_000 }, (_, i) => ({ price: String(i + 10) }));
    list[345_678] = { price: "0.50" };
    expect(() => Math.min(...list.map((r) => Number(r.price)))).toThrow(RangeError);
    expect(lowestPrice(list)).toBe("0.50");
  });

  it("ignores unparseable prices and returns null when there are none", () => {
    expect(lowestPrice([{ price: "free" }, { price: "3.00" }])).toBe("3.00");
    expect(lowestPrice([{ price: "free" }])).toBeNull();
    expect(lowestPrice([])).toBeNull();
  });
});

describe("sameFilters", () => {
  it("compares by value", () => {
    expect(sameFilters({ search: "a" }, { search: "a" })).toBe(true);
    expect(sameFilters({ search: "a" }, { search: "b" })).toBe(false);
  });
});
