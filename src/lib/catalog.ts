import type { CatalogFilters } from "../api/resources.js";

/** Numeric price for comparisons; unparseable prices sort last. */
export function priceOf(r: { price: string }): number {
  const n = Number.parseFloat(r.price);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

/**
 * Lowest listed price, as the server formatted it. Single pass rather than
 * Math.min(...prices), which overflows the argument limit on large catalogs.
 */
export function lowestPrice(list: readonly { price: string }[]): string | null {
  let lowest: string | null = null;
  let min = Number.POSITIVE_INFINITY;
  for (const r of list) {
    const price = priceOf(r);
    if (price < min) {
      min = price;
      lowest = r.price;
    }
  }
  return lowest;
}

const FILTER_KEYS = ["search", "minPrice", "maxPrice", "verificationStatus", "resourceType"] as const;

/** Value comparison: resetting a search creates a new but equivalent filter object. */
export function sameFilters(a: CatalogFilters, b: CatalogFilters): boolean {
  return FILTER_KEYS.every((key) => a[key] === b[key]);
}
