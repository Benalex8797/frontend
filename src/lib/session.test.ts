import { afterEach, describe, expect, it, vi } from "vitest";
import { authenticateWithWallet, clearSession, getSessionToken, setSession } from "./session.js";

afterEach(() => { clearSession(); vi.useRealTimers(); });

describe("wallet sessions", () => {
  it("expires credentials and clears persisted state", () => {
    vi.useFakeTimers();
    setSession({ token: "session", expiresAt: Date.now() + 1000 });
    expect(getSessionToken()).toBe("session");
    vi.advanceTimersByTime(1000);
    expect(getSessionToken()).toBeNull();
    expect(sessionStorage.getItem("session_token")).toBeNull();
  });

  it("does not sign expired server challenges", async () => {
    const sign = vi.fn();
    const exchangeSignature = vi.fn();
    await expect(authenticateWithWallet("wallet", sign, {
      requestChallenge: async () => ({ challenge: "expired", expiresAt: Date.now() - 1 }),
      exchangeSignature,
    })).rejects.toThrow("challenge");
    expect(sign).not.toHaveBeenCalled();
    expect(exchangeSignature).not.toHaveBeenCalled();
  });

  it("stores the server-issued token after challenge verification", async () => {
    const exchangeSignature = vi.fn().mockResolvedValue({ token: "server-token", expiresAt: Date.now() + 60_000 });
    await authenticateWithWallet("wallet", async () => "wallet-signature", {
      requestChallenge: async () => ({ challenge: "one-use-challenge", expiresAt: Date.now() + 1000 }),
      exchangeSignature,
    });
    expect(exchangeSignature).toHaveBeenCalledWith({ address: "wallet", challenge: "one-use-challenge", signature: "wallet-signature" });
    expect(getSessionToken()).toBe("server-token");
  });

  it("rejects invalid session expiration values", () => {
    expect(() => setSession({ token: "token", expiresAt: NaN })).toThrow("Invalid or expired");
  });

  it("does not exchange a challenge that expires while the wallet prompt is open", async () => {
    vi.useFakeTimers();
    const exchangeSignature = vi.fn();
    const expiresAt = Date.now() + 1000;

    await expect(
      authenticateWithWallet(
        "wallet",
        async () => {
          vi.advanceTimersByTime(2000);
          return "wallet-signature";
        },
        {
          requestChallenge: async () => ({ challenge: "short-lived", expiresAt }),
          exchangeSignature,
        },
      ),
    ).rejects.toThrow(/expired.*sign in again/i);

    expect(exchangeSignature).not.toHaveBeenCalled();
    expect(getSessionToken()).toBeNull();
  });

  it("offers a fresh challenge after an expired sign-in attempt", async () => {
    vi.useFakeTimers();
    const exchangeSignature = vi
      .fn()
      .mockResolvedValue({ token: "fresh-token", expiresAt: Date.now() + 60_000 });
    const requestChallenge = vi
      .fn()
      .mockImplementation(async () => ({ challenge: `challenge-${Date.now()}`, expiresAt: Date.now() + 1000 }));
    const api = { requestChallenge, exchangeSignature };

    await expect(
      authenticateWithWallet(
        "wallet",
        async () => {
          vi.advanceTimersByTime(2000);
          return "stale-signature";
        },
        api,
      ),
    ).rejects.toThrow(/expired/i);

    const freshChallenge = `challenge-${Date.now()}`;
    await authenticateWithWallet("wallet", async () => "fresh-signature", api);

    expect(requestChallenge).toHaveBeenCalledTimes(2);
    expect(exchangeSignature).toHaveBeenCalledTimes(1);
    expect(exchangeSignature).toHaveBeenCalledWith({
      address: "wallet",
      challenge: freshChallenge,
      signature: "fresh-signature",
    });
    expect(getSessionToken()).toBe("fresh-token");
  });
});
