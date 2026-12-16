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
import {
  purchaseResource,
  PurchaseError,
  expectedNetworkPassphrase,
  parseContentDispositionFilename,
} from "./x402Buy.js";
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
    expect(err.code).toBe("WALLET_REJECTED");
    expect(err.message).toMatch(/approve/i);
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

describe("purchaseResource delivery recovery (#348, #349)", () => {
  beforeEach(() => {
    paidFetch.mockReset();
    vi.mocked(isConnected).mockReset();
    vi.mocked(isConnected).mockResolvedValue({ isConnected: true });
  });

  it("preserves settlement references when a paid JSON response has no usable URL (#348)", async () => {
    const receipt = { paymentId: "p1", amount: "0.50", currency: "USDC" };
    paidFetch.mockResolvedValue(
      response(
        { receipt },
        { headers: { "x-payment-response": JSON.stringify({ transaction: "settle348" }) } },
      ),
    );

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.url).toBeUndefined();
    expect(result.receipt).toEqual(receipt);
    expect(result.txHash).toBe("settle348");
    expect(result.explorerUrl).toContain("settle348");
    // Recovery is offered without prompting another payment.
    expect(result.deliveryRecovery).toBeDefined();
    expect(result.deliveryRecovery?.reason).toBe("missing-url");
    expect(paidFetch).toHaveBeenCalledTimes(1);
  });

  it("retains the transaction reference when the body is interrupted after settlement headers (#349)", async () => {
    const interrupted = {
      ok: true,
      status: 200,
      headers: new Headers({
        "content-type": "application/json",
        "x-payment-response": JSON.stringify({ transaction: "settle349" }),
      }),
      json: () => Promise.reject(new Error("Body stream interrupted")),
      blob: () => Promise.reject(new Error("Body stream interrupted")),
    } as unknown as Response;
    paidFetch.mockResolvedValue(interrupted);

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.txHash).toBe("settle349");
    expect(result.explorerUrl).toContain("settle349");
    expect(result.deliveryRecovery).toBeDefined();
    expect(result.deliveryRecovery?.reason).toBe("body-interrupted");
    expect(paidFetch).toHaveBeenCalledTimes(1);
  });
});

describe("parseContentDispositionFilename (#350)", () => {
  it("prefers a UTF-8 filename* value", () => {
    const header = "attachment; filename=\"fallback.pdf\"; filename*=UTF-8''%E6%97%A5%E6%9C%AC%E8%AA%9E.pdf";
    expect(parseContentDispositionFilename(header)).toBe("日本語.pdf");
  });

  it("handles quoted filenames containing punctuation", () => {
    const header = 'attachment; filename="report (final) - v2, part 1; draft.pdf"';
    expect(parseContentDispositionFilename(header)).toBe("report (final) - v2, part 1; draft.pdf");
  });

  it("returns undefined when the disposition header is missing", () => {
    expect(parseContentDispositionFilename(undefined)).toBeUndefined();
    expect(parseContentDispositionFilename(null)).toBeUndefined();
    expect(parseContentDispositionFilename("")).toBeUndefined();
  });
});

describe("purchaseResource price conflicts (#351)", () => {
  beforeEach(() => {
    paidFetch.mockReset();
    vi.mocked(isConnected).mockReset();
    vi.mocked(isConnected).mockResolvedValue({ isConnected: true });
  });

  it("refreshes the listing and surfaces the updated amount on a 409 conflict", async () => {
    paidFetch.mockResolvedValue(
      response(
        { error: "price changed", currentAmount: "0.75", currency: "USDC" },
        { ok: false, status: 409 },
      ),
    );
    const onPriceConflict = vi.fn();

    const err = await purchaseResource("https://api/resources/r1", "GBUYER", {
      onPriceConflict,
    }).catch((e) => e);

    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.status).toBe(409);
    expect(onPriceConflict).toHaveBeenCalledTimes(1);
    expect(onPriceConflict.mock.calls[0][0]).toMatchObject({ amount: "0.75" });
    // Only the single paid attempt happened; no second wallet prompt.
    expect(paidFetch).toHaveBeenCalledTimes(1);
  });

  it("requires confirmation of the updated amount before another wallet prompt", async () => {
    paidFetch.mockResolvedValueOnce(
      response(
        { error: "price changed", currentAmount: "0.75", currency: "USDC" },
        { ok: false, status: 409 },
      ),
    );
    const onPriceConflict = vi.fn();

    await purchaseResource("https://api/resources/r1", "GBUYER", {
      onPriceConflict,
    }).catch(() => undefined);

    expect(paidFetch).toHaveBeenCalledTimes(1);
    expect(onPriceConflict).toHaveBeenCalledTimes(1);
  });
});

describe("purchaseResource quote verification (#353)", () => {
  beforeEach(() => {
    paidFetch.mockReset();
    vi.mocked(isConnected).mockReset();
    vi.mocked(isConnected).mockResolvedValue({ isConnected: true });
  });

  it("proceeds when the quoted amount matches the current listing", async () => {
    paidFetch.mockResolvedValue(response({ url: "https://example.com/data" }));

    const result = await purchaseResource("https://api/resources/r1", "GBUYER", {
      expectedAmount: "0.50",
      currentAmount: "0.50",
    });

    expect(result.url).toBe("https://example.com/data");
    expect(paidFetch).toHaveBeenCalledTimes(1);
  });

  it("returns a price-changed error when the quoted amount differs", async () => {
    const err = await purchaseResource("https://api/resources/r1", "GBUYER", {
      expectedAmount: "0.50",
      currentAmount: "0.75",
    }).catch((e) => e);

    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.code).toBe("PRICE_CHANGED");
    expect(paidFetch).not.toHaveBeenCalled();
  });
});

describe("purchaseResource malformed error payloads (#354)", () => {
  beforeEach(() => {
    paidFetch.mockReset();
    vi.mocked(isConnected).mockReset();
    vi.mocked(isConnected).mockResolvedValue({ isConnected: true });
  });

  it("classifies a wallet rejection with localized, actionable guidance", async () => {
    paidFetch.mockRejectedValue(new Error("User declined access"));

    const err = await purchaseResource("https://api/resources/r1", "GBUYER").catch((e) => e);

    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.code).toBe("WALLET_REJECTED");
    expect(err.message).toMatch(/wallet/i);
    expect(err.message).toMatch(/approve|try again/i);
  });

  it("classifies a failed payment settlement with localized, actionable guidance", async () => {
    paidFetch.mockRejectedValue(new Error("Payment settlement failed: insufficient funds"));

    const err = await purchaseResource("https://api/resources/r1", "GBUYER").catch((e) => e);

    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.code).toBe("SETTLEMENT_FAILED");
    expect(err.message).toMatch(/settlement/i);
    expect(err.message).toMatch(/fund|balance|retry/i);
    expect(err.code).not.toBe("WALLET_REJECTED");
  });

  it("handles object-valued errors predictably", async () => {
    paidFetch.mockResolvedValue(
      response({ error: { code: "E_QUOTA", detail: "limit reached" } }, { ok: false, status: 402 }),
    );

    const err = await purchaseResource("https://api/resources/r1", "GBUYER").catch((e) => e);

    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.status).toBe(402);
    expect(typeof err.message).toBe("string");
    expect(err.message.length).toBeGreaterThan(0);
  });

  it("handles empty bodies with status-specific fallback guidance", async () => {
    paidFetch.mockResolvedValue(
      response(undefined, { ok: false, status: 503 }),
    );

    const err = await purchaseResource("https://api/resources/r1", "GBUYER").catch((e) => e);

    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.status).toBe(503);
    expect(err.message).toMatch(/unavailable|try again/i);
  });

  it("handles invalid JSON with status-specific fallback guidance", async () => {
    const bad = {
      ok: false,
      status: 402,
      headers: new Headers({ "content-type": "application/json" }),
      json: () => Promise.reject(new SyntaxError("Unexpected token")),
      blob: () => Promise.resolve(new Blob(["not json"])),
    } as unknown as Response;
    paidFetch.mockResolvedValue(bad);

    const err = await purchaseResource("https://api/resources/r1", "GBUYER").catch((e) => e);

    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.status).toBe(402);
    expect(err.message).toMatch(/payment|funds/i);
  });

  it("provides status-specific fallback guidance for 409 conflicts", async () => {
    paidFetch.mockResolvedValue(
      response(undefined, { ok: false, status: 409 }),
    );

    const err = await purchaseResource("https://api/resources/r1", "GBUYER").catch((e) => e);

    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/price|changed|refresh/i);
  });
});

describe("purchaseResource receipt access (#355)", () => {
  beforeEach(() => {
    paidFetch.mockReset();
    vi.mocked(isConnected).mockReset();
    vi.mocked(isConnected).mockResolvedValue({ isConnected: true });
  });

  it("exposes the receipt ID on the PurchaseResult when supplied", async () => {
    paidFetch.mockResolvedValue(
      response({ url: "https://example.com/data", receiptId: "rcpt_123" }),
    );

    const result = await purchaseResource("https://api/resources/r1", "GBUYER");

    expect(result.receiptId).toBe("rcpt_123");
  });
});
