import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchResourceMeta } from "./resources.js";

function respond(body: unknown, status = 200) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(text, { status, headers: { "content-type": "application/json" } }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchResourceMeta", () => {
  const validMeta = {
    id: "res-1",
    title: "Atlas",
    price: "5.00",
    resourceType: "file",
    verificationStatus: "verified",
    publisherWallet: "GABC",
    onchainStatus: "registered",
    createdAt: "2026-01-01T00:00:00Z",
    accessUrl: "https://example.com/resource/1",
  };

  it("returns metadata when id, price and accessUrl are strings", async () => {
    respond(validMeta);
    await expect(fetchResourceMeta("res-1")).resolves.toEqual(validMeta);
  });

  it.each([
    { name: "non-string id", body: { ...validMeta, id: 123 } },
    { name: "non-string price", body: { ...validMeta, price: 5 } },
    { name: "object accessUrl", body: { ...validMeta, accessUrl: { href: "https://example.com" } } },
    { name: "missing accessUrl", body: { ...validMeta, accessUrl: undefined } },
  ])("rejects metadata with $name as an unexpected response", async ({ body }) => {
    respond(body);
    await expect(fetchResourceMeta("res-1")).rejects.toMatchObject({ kind: "misconfigured" });
  });
});
