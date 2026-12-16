import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useBuyResource } from "./useBuyResource.js";
import { purchaseResource, type PurchaseResult } from "../lib/x402Buy.js";

vi.mock("./useNetworkCheck.js", () => ({ checkNetwork: vi.fn().mockResolvedValue(null) }));
vi.mock("../lib/x402Buy.js", () => ({
  expectedNetworkPassphrase: () => "Test",
  purchaseResource: vi.fn(),
  PurchaseError: class extends Error {},
}));

const FILE: PurchaseResult = { download: { objectUrl: "blob:paid-file", filename: "data.csv" } };

describe("useBuyResource object URLs (#359)", () => {
  const revoke = vi.fn();
  const original = URL.revokeObjectURL;
  let settle: (result: PurchaseResult) => void;

  beforeEach(() => {
    revoke.mockClear();
    URL.revokeObjectURL = revoke;
    vi.mocked(purchaseResource).mockReset().mockReturnValue(new Promise((resolve) => { settle = resolve; }));
  });
  afterEach(() => { URL.revokeObjectURL = original; });

  async function startPurchase() {
    const hook = renderHook(() => useBuyResource("GBUYER"));
    act(() => { void hook.result.current.buy("https://example.com/resources/1"); });
    await waitFor(() => expect(purchaseResource).toHaveBeenCalled());
    return hook;
  }

  it("releases a file that arrives after the view unmounts", async () => {
    const { unmount } = await startPurchase();
    unmount();
    expect(revoke).not.toHaveBeenCalled();
    await act(async () => settle(FILE));
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:paid-file");
  });

  it("releases a file that arrives after a reset", async () => {
    const { result } = await startPurchase();
    act(() => result.current.reset());
    await act(async () => settle(FILE));
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:paid-file");
    expect(result.current).toMatchObject({ status: "idle", result: null });
  });

  it("retries delivery without starting another paid request", async () => {
    const { result } = await startPurchase();
    const retry = vi.fn().mockResolvedValue(FILE);
    await act(async () => settle({
      status: "missing-url",
      txHash: "settled",
      receiptId: "receipt-1",
      recovery: { retry, label: "Recover delivery" },
    }));
    await act(async () => result.current.retryDelivery());
    expect(retry).toHaveBeenCalledTimes(1);
    expect(purchaseResource).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({
      status: "success", settlementRef: "settled", receiptId: "receipt-1", result: FILE,
    });
  });

  it("ignores a late download after switching wallets", async () => {
    const { result, rerender } = renderHook((wallet) => useBuyResource(wallet), { initialProps: "GA" });
    act(() => { void result.current.buy("https://example.com/resources/1"); });
    await waitFor(() => expect(purchaseResource).toHaveBeenCalledTimes(1));
    rerender("GB");
    await act(async () => settle(FILE));
    expect(result.current).toMatchObject({ status: "idle", result: null });
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:paid-file");
  });

  it("keeps a delivered file until the view unmounts", async () => {
    const { result, unmount } = await startPurchase();
    await act(async () => settle(FILE));
    expect(result.current).toMatchObject({ status: "success", result: FILE });
    expect(revoke).not.toHaveBeenCalled();
    unmount();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:paid-file");
  });
});
