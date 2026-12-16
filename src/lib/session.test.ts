import { afterEach, describe, expect, it, vi } from "vitest";
import { getJson } from "../api/http.js";
import { authState, authenticateWithWallet, clearSession, getSessionToken, setSession } from "./session.js";

afterEach(() => { clearSession(); localStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });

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

  it("ignores a deferred auth completion after signing out", async () => {
    let resolveExchange!: (value: { token: string; expiresAt: number }) => void;
    let exchangeStarted!: () => void;
    const started = new Promise<void>((resolve) => { exchangeStarted = resolve; });
    const api = {
      requestChallenge: async () => ({ challenge: "challenge", expiresAt: Date.now() + 1000 }),
      exchangeSignature: vi.fn(() => {
        exchangeStarted();
        return new Promise<{ token: string; expiresAt: number }>((resolve) => {
          resolveExchange = resolve;
        });
      }),
    };

    const pending = authenticateWithWallet("wallet", async () => "wallet-signature", api);
    const rejection = expect(pending).rejects.toThrow(/signed out/i);
    await started;
    clearSession();
    resolveExchange({ token: "late-token", expiresAt: Date.now() + 60_000 });
    await rejection;

    expect(getSessionToken()).toBeNull();
    expect(sessionStorage.getItem("session_token")).toBeNull();
  });

  it("keeps a session beyond the timer cap until its recorded expiration", () => {
    vi.useFakeTimers();
    const cap = 2_147_483_647;
    const expiresAt = Date.now() + cap + 5_000;
    setSession({ token: "long-session", expiresAt });

    vi.advanceTimersByTime(cap);
    expect(getSessionToken()).toBe("long-session");
    vi.advanceTimersByTime(4_999);
    expect(getSessionToken()).toBe("long-session");
    vi.advanceTimersByTime(1);
    expect(getSessionToken()).toBeNull();
    expect(sessionStorage.getItem("session_token")).toBeNull();
  });

  it("clears the active session when the server rejects it as invalid", async () => {
    setSession({ token: "server-token", expiresAt: Date.now() + 60_000, address: "wallet" });
    const authenticatedStates: boolean[] = [];
    const unsubscribe = authState.subscribe((state) => authenticatedStates.push(state.authenticated));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: "Invalid API key", code: "UNAUTHORIZED", requestId: "req_1" }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    await expect(getJson("/publishers/me/resources", "Failed to fetch your resources")).rejects.toMatchObject({
      kind: "http",
      status: 401,
    });

    expect(getSessionToken()).toBeNull();
    expect(sessionStorage.getItem("session_token")).toBeNull();
    expect(authenticatedStates.at(-1)).toBe(false);
    unsubscribe();
  });

  it("restores a session only with the wallet account that authenticated it", async () => {
    vi.resetModules();
    sessionStorage.clear();
    const first = await import("./session.js");
    const authenticate = (session: typeof first) =>
      session.authenticateWithWallet("wallet-a", async () => "wallet-signature", {
        requestChallenge: async () => ({ challenge: "challenge", expiresAt: Date.now() + 1000 }),
        exchangeSignature: async () => ({ token: "bound-token", expiresAt: Date.now() + 60_000 }),
      });

    await authenticate(first);
    expect(JSON.parse(sessionStorage.getItem("session_token") ?? "{}").address).toBe("wallet-a");

    localStorage.setItem("synapsvault-wallet", "wallet-a");
    vi.resetModules();
    const matching = await import("./session.js");
    expect(matching.getSessionToken()).toBe("bound-token");
    expect(matching.getSessionAddress()).toBe("wallet-a");
    expect(matching.isSessionCompatibleWithWallet("wallet-a")).toBe(true);
    expect(matching.isSessionCompatibleWithWallet("wallet-b")).toBe(false);
    matching.clearSession();

    await authenticate(matching);
    localStorage.setItem("synapsvault-wallet", "wallet-b");
    vi.resetModules();
    const mismatched = await import("./session.js");
    expect(mismatched.getSessionToken()).toBeNull();
    expect(sessionStorage.getItem("session_token")).toBeNull();
    expect(mismatched.isAuthenticated()).toBe(false);

    matching.clearSession();
    mismatched.clearSession();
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
