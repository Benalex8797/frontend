import { describe, it, expect, vi, afterEach } from "vitest";
import { ApiError, getJson, isArray, hasKeys, authHeaders, setTokenProvider, readJson, parseRetryAfter, REQUEST_TIMEOUT_MS } from "./http.js";

function respond(body: string, status = 200, type = "application/json") {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status, headers: { "content-type": type } })));
}
afterEach(() => { vi.unstubAllGlobals(); setTokenProvider(null); });
describe("API responses", () => {
  it("reads and validates JSON", async () => {
    respond('[{"id":"1"}]');
    await expect(getJson("/resources", "Failed", undefined, isArray)).resolves.toEqual([{ id: "1" }]);
  });
  it("uses the runtime session token", async () => {
    setTokenProvider(() => "session-token"); respond('[]');
    await getJson("/resources", "Failed");
    expect(new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers).get("Authorization")).toBe("Bearer session-token");
  });
  it("sends no credentials on public reads", async () => {
    respond('[]'); await getJson("/resources", "Failed");
    expect(new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers).has("Authorization")).toBe(false);
  });
  it("classifies HTML fallback as configuration failure", async () => {
    respond('<html></html>', 200, 'text/html');
    await expect(getJson("/resources", "Failed")).rejects.toMatchObject({ kind: "misconfigured" });
  });
  it.each([502,503,504])("classifies gateway %i as unreachable", async (status) => {
    respond('{}', status);
    await expect(getJson("/resources", "Failed")).rejects.toMatchObject({ kind: "unreachable", status });
  });
  it("preserves backend validation messages", async () => {
    respond('{"error":"Invalid price"}', 400);
    await expect(getJson("/resources", "Failed")).rejects.toThrow("Invalid price");
  });
  it("classifies network failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(getJson("/resources", "Failed")).rejects.toBeInstanceOf(ApiError);
  });
  it("preserves caller cancellation", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("Aborted", "AbortError")));
    await expect(getJson("/resources", "Failed")).rejects.toMatchObject({ name: "AbortError" });
  });
  it("preserves caller cancellation that carries a custom reason", async () => {
    // A spec-compliant fetch rejects with the caller's reason, which need not be
    // an AbortError. It must surface unchanged instead of becoming "unreachable".
    const controller = new AbortController();
    const reason = new Error("caller navigated away");
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        const signal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal?.reason));
        });
      }),
    );

    const pending = getJson("/resources", "Failed", { signal: controller.signal });
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    await expect(pending).rejects.not.toBeInstanceOf(ApiError);
  });
  it("ends with retry guidance and releases the stream when the body stalls", async () => {
    // The server sends headers, then never delivers a body chunk.
    vi.useFakeTimers();
    try {
      let released = false;
      const stalled = new ReadableStream<Uint8Array>({
        cancel() {
          released = true;
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(stalled, { status: 200, headers: { "content-type": "application/json" } }),
        ),
      );

      const pending = getJson("/resources", "Failed");
      const settled = expect(pending).rejects.toMatchObject({
        kind: "unreachable",
        message: expect.stringMatching(/try again|backend is running/i),
      });

      await vi.advanceTimersByTimeAsync(0); // let the body read start
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS); // deadline elapses
      await settled;

      expect(released).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("returns no retry timing when the header is absent", async () => {
    respond("{}", 429);
    await expect(getJson("/resources", "Failed")).rejects.toMatchObject({ status: 429, retryAfterMs: undefined });
  });
  it("reads delta-seconds Retry-After into the error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response("{}", { status: 429, headers: { "content-type": "application/json", "retry-after": "42" } }),
    ));
    await expect(getJson("/resources", "Failed")).rejects.toMatchObject({ kind: "http", status: 429, retryAfterMs: 42_000 });
  });
  it("reads a date Retry-After relative to now", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
        new Response("{}", {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "Thu, 01 Jan 2026 00:01:30 GMT" },
        }),
      ));
      await expect(getJson("/resources", "Failed")).rejects.toMatchObject({ status: 429, retryAfterMs: 90_000 });
    } finally {
      vi.useRealTimers();
    }
  });
  it("parseRetryAfter accepts both formats and rejects anything else", () => {
    expect(parseRetryAfter("120")).toBe(120_000);
    expect(parseRetryAfter(" 15 ")).toBe(15_000);
    expect(parseRetryAfter("Wed, 21 Oct 2015 07:28:00 GMT", Date.parse("Wed, 21 Oct 2015 07:27:00 GMT"))).toBe(60_000);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter("")).toBeNull();
    expect(parseRetryAfter("soon")).toBeNull();
  });
  it("rejects unexpected response shapes", async () => {
    respond('{}');
    await expect(getJson("/agent/status", "Failed", undefined, hasKeys("agent"))).rejects.toMatchObject({ kind: "misconfigured" });
  });
  it("does not generate client HMAC headers", () => { expect(authHeaders("key")).toEqual({ "x-api-key": "key" }); });
  it("supports successful empty mutation responses", async () => {
    await expect(readJson(new Response(null, { status: 204 }), "Failed")).resolves.toBeUndefined();
  });
  it("identifies a crashed Vercel function as a server error", async () => {
    respond("A server error has occurred\nFUNCTION_INVOCATION_FAILED", 500, "text/plain");
    await expect(getJson("/resources", "Failed")).rejects.toMatchObject({ kind: "http", status: 500, message: expect.stringContaining("server error") });
  });
});
