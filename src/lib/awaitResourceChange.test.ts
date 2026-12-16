import { describe, it, expect, vi, afterEach } from "vitest";
import { awaitResourceChange } from "./awaitResourceChange.js";

function respondMeta(body: { price: string }) {
  return new Response(JSON.stringify({ id: "res-1", accessUrl: "/resources/res-1", ...body }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("awaitResourceChange", () => {
  it("polls until the expected change is visible", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(respondMeta({ price: "1.00" }))
      .mockResolvedValueOnce(respondMeta({ price: "2.00" }));
    vi.stubGlobal("fetch", fetchMock);
    const sleep = vi.fn().mockResolvedValue(undefined);

    const meta = await awaitResourceChange("res-1", (m) => m.price === "2.00", {
      attempts: 3,
      intervalMs: 10,
      sleep,
    });

    expect(meta.price).toBe("2.00");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(10);
  });

  it("throws pending-confirmation guidance after exhausting attempts", async () => {
    const fetchMock = vi.fn().mockResolvedValue(respondMeta({ price: "1.00" }));
    vi.stubGlobal("fetch", fetchMock);
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect(
      awaitResourceChange("res-1", (m) => m.price === "2.00", { attempts: 2, intervalMs: 5, sleep }),
    ).rejects.toThrow(/pending confirmation/i);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
