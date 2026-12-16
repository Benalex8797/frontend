import { describe, it, expect, vi, beforeEach } from "vitest";

// A mutable handle to the fetch wrapped by wrapFetchWithPayment so each test
// controls what the paid request resolves to.
const paidFetch = vi.fn();

vi.mock("@stellar/freighter-api", () => ({
  signAuthEntry: vi.fn(),
  signTransaction: vi.fn(),
  isConnected: vi.fn(),
}));

vi.mock("@x402/stellar/exact/client", () => ({
  ExactStellarScheme: class {},
}));

vi.mock("@x402/fetch", () => ({
  wrapFetchWithPayment: () => paidFetch,
  x402Client: class {
    register() {
      return this;
    }
  },
  decodePaymentResponseHeader: (h: string) => JSON.parse(h),
}));

import { isConnected } from "@stellar/freighter-api";
import { purchaseResource, PurchaseError, expectedNetworkPassphrase } from "./x402Buy.js";
import { FREIGHTER_NOT_FOUND_CODE } from "./freighter.js";

function response(
  body: unknown,
  { ok = true, status = 200, headers = {} as Record<string, string> } = {},
): Response {
  const h = new Headers({ "content-type": "application/json", ...headers });
  return {
    ok,
    status,
    headers: h,
    json: () => Promise.resolve(body),
    blob: () => Promise.resolve(new Blob([JSON.stringify(body)])),
  } as unknown as Response;
}

describe("purchaseResource (#219)", () => {
  // Braces matter: mockReset() returns the mock, and a function returned from
  // beforeEach is run by Vitest as a teardown hook.
  beforeEach(() => {
    paidFetch.mockReset();
    // Default to an installed extension; individual tests override this.
    vi.mocked(isConnected).mockReset();
    vi.mocked(isConnected).mockResolvedValue({ isConnected: true });
  });

  it("returns link url, receipt, and settlement tx hash on success", async () => {
    const receipt = { paymentId: "p1", amount: "0.50", currency: "USDC" };
    paidFetch.mockResolvedValue(
      response(
        { url: "https://example.com/data", receipt },
        { headers: { "x-payment-response": JSON.stringify({ transaction: "abc123" }) } },
      ),
    );

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.url).toBe("https://example.com/data");
    expect(result.receipt).toEqual(receipt);
    expect(result.txHash).toBe("abc123");
    expect(result.explorerUrl).toContain("abc123");
  });

  it("succeeds without an explorer link when no tx hash is present", async () => {
    paidFetch.mockResolvedValue(response({ url: "https://example.com/data" }));

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.url).toBe("https://example.com/data");
    expect(result.txHash).toBeUndefined();
    expect(result.explorerUrl).toBeUndefined();
  });

  it("keeps the link url when the receipt is missing entirely", async () => {
    paidFetch.mockResolvedValue(response({ url: "https://example.com/data" }));

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.url).toBe("https://example.com/data");
    expect(result.receipt).toBeUndefined();
  });

  it.each([
    ["a string", "not-a-receipt"],
    ["an array", ["paymentId", "p1"]],
    ["null", null],
    ["a number", 42],
  ])("omits a receipt that is %s", async (_label, receipt) => {
    paidFetch.mockResolvedValue(response({ url: "https://example.com/data", receipt }));

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.url).toBe("https://example.com/data");
    expect(result.receipt).toBeUndefined();
  });

  it("omits non-string and empty receipt fields", async () => {
    const receipt = {
      paymentId: 123,
      amount: "",
      currency: "   ",
      paidTo: null,
      paidAt: { when: "now" },
    };
    paidFetch.mockResolvedValue(response({ url: "https://example.com/data", receipt }));

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.url).toBe("https://example.com/data");
    expect(result.receipt).toEqual({});
    expect(result.receipt?.paymentId).toBeUndefined();
    expect(result.receipt?.amount).toBeUndefined();
    expect(result.receipt?.currency).toBeUndefined();
    expect(result.receipt?.paidTo).toBeUndefined();
    expect(result.receipt?.paidAt).toBeUndefined();
  });

  it("preserves valid receipt fields while omitting malformed ones", async () => {
    const receipt = {
      paymentId: "p1",
      amount: 0.5,
      currency: "USDC",
      paidTo: "",
      paidAt: "2024-01-01T00:00:00Z",
    };
    paidFetch.mockResolvedValue(response({ url: "https://example.com/data", receipt }));

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.url).toBe("https://example.com/data");
    expect(result.receipt).toEqual({
      paymentId: "p1",
      currency: "USDC",
      paidAt: "2024-01-01T00:00:00Z",
    });
    expect(result.receipt?.amount).toBeUndefined();
    expect(result.receipt?.paidTo).toBeUndefined();
  });

  it("drops a javascript: url from the response", async () => {
    paidFetch.mockResolvedValue(response({ url: "javascript:alert(1)" }));

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.url).toBeUndefined();
  });

  it("drops a data: url from the response", async () => {
    paidFetch.mockResolvedValue(response({ url: "data:text/html,<script>alert(1)</script>" }));

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.url).toBeUndefined();
  });

  it("passes an https url through unchanged", async () => {
    paidFetch.mockResolvedValue(response({ url: "https://example.com/data" }));

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.url).toBe("https://example.com/data");
  });

  it("throws an actionable PurchaseError with the HTTP status on failure", async () => {
    paidFetch.mockResolvedValue(
      response({ error: "insufficient funds" }, { ok: false, status: 402 }),
    );

    await expect(purchaseResource("https://api/resources/r1", "GBUYER")).rejects.toMatchObject({
      name: "PurchaseError",
      status: 402,
      message: "insufficient funds",
    });
  });

  it("wraps signing/build failures as a PurchaseError", async () => {
    paidFetch.mockRejectedValue(new Error("User declined access"));

    const err = await purchaseResource("https://api/resources/r1", "GBUYER").catch((e) => e);
    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.message).toBe("User declined access");
  });

  it("throws a coded not-found error when Freighter is not installed (#100)", async () => {
    vi.mocked(isConnected).mockResolvedValue({ isConnected: false });

    const err = await purchaseResource("https://api/resources/r1", "GBUYER").catch((e) => e);

    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.code).toBe(FREIGHTER_NOT_FOUND_CODE);
    expect(paidFetch).not.toHaveBeenCalled();
  });

  it("exposes the expected network passphrase for the preflight check", () => {
    // Defaults to testnet when VITE_NETWORK is unset.
    expect(expectedNetworkPassphrase()).toContain("Test");
  });
});
