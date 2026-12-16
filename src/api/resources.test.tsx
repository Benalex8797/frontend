import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fetchCatalog, fetchRegistryStatus, fetchResourceMeta } from "./resources.js";
import { ResourceCard, type Resource } from "../components/ResourceCard.js";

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

describe("fetchCatalog", () => {
  const usable = (id: string): Resource => ({
    id,
    title: `Resource ${id}`,
    price: "1.00",
    resourceType: "file",
    walletAddress: "GABC",
    verificationStatus: "verified",
    onchainStatus: "registered",
    listed: true,
    accessUrl: `https://example.com/${id}`,
  });

  it("keeps usable rows and drops malformed entries", async () => {
    respond([
      usable("1"),
      null,
      "not-an-object",
      { ...usable("2"), price: 5 },
      { ...usable("3"), title: null },
      { ...usable("4"), listed: "yes" },
      { ...usable("5"), accessUrl: undefined },
      usable("6"),
    ]);

    await expect(fetchCatalog()).resolves.toEqual([usable("1"), usable("6")]);
  });

  it("rejects a body that is not an array", async () => {
    respond({ resources: [] });
    await expect(fetchCatalog()).rejects.toMatchObject({ kind: "misconfigured" });
  });

  it("renders and opens cards for usable rows from a mixed response", async () => {
    respond([
      usable("1"),
      null,
      { ...usable("2"), price: 5 },
      { ...usable("3"), walletAddress: {} },
      usable("4"),
    ]);

    const rows = (await fetchCatalog()) as Resource[];
    const onPreview = vi.fn();
    render(
      <>
        {rows.map((row) => (
          <ResourceCard key={row.id} resource={row} onPreview={onPreview} onBuy={vi.fn()} />
        ))}
      </>,
    );

    expect(screen.getAllByRole("article")).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "Open preview of Resource 4" }));
    expect(onPreview).toHaveBeenCalledWith(usable("4"));
  });
});

describe("fetchRegistryStatus", () => {
  it("shows zero as a valid count", async () => {
    respond({ resourceCount: 0 });
    await expect(fetchRegistryStatus()).resolves.toEqual({ resourceCount: 0 });
  });

  it("returns a positive integer count", async () => {
    respond({ resourceCount: 42 });
    await expect(fetchRegistryStatus()).resolves.toEqual({ resourceCount: 42 });
  });

  it.each([
    { name: "negative", body: { resourceCount: -1 } },
    { name: "fractional", body: { resourceCount: 1.5 } },
    { name: "missing", body: {} },
    { name: "non-numeric", body: { resourceCount: "42" } },
    { name: "null", body: null },
  ])("treats a $name count as unavailable", async ({ body }) => {
    respond(body);
    await expect(fetchRegistryStatus()).resolves.toBeNull();
  });

  it("returns null when the request fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(fetchRegistryStatus()).resolves.toBeNull();
  });
});
