import { API_BASE, describeApiTarget } from "../lib/config.js";

/**
 * Runtime-provided credential (e.g. a session token) used to sign requests.
 * It is intentionally NOT sourced from a build-time VITE_* variable: the
 * static API key must never be shipped to the client. The server-side proxy
 * attaches the real credentials; this value only signs the request flow.
 */
let requestSigningKey: string | null = null;

/** Set (or clear) the runtime credential used to sign outgoing requests. */
export function setRequestSigningKey(key: string | null): void {
  requestSigningKey = key && key.trim() ? key.trim() : null;
}

/** Current runtime credential, if any. */
export function getRequestSigningKey(): string | null {
  return requestSigningKey;
}

/**
 * Why a request to the SynapsVault backend failed:
 *  - "unreachable": network error, CORS rejection, or a gateway/proxy error
 *    (backend down). Retrying later may help.
 *  - "misconfigured": the response was a web page, not JSON. The request hit
 *    the frontend host (VITE_API_URL unset or wrong), not the API.
 *  - "http": the backend answered with an error status.
 */
export type ApiErrorKind = "unreachable" | "misconfigured" | "http";

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  /**
   * Milliseconds the client should wait before retrying, when the server sent
   * a rate-limit `Retry-After` header. Undefined when the header is absent.
   */
  readonly retryAfterMs?: number;

  constructor(message: string, kind: ApiErrorKind, status?: number, retryAfterMs?: number) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * Parse a `Retry-After` header into a wait time in milliseconds.
 *
 * RFC 9110 allows either a non-negative number of seconds (delta-seconds,
 * e.g. "120") or an HTTP-date (e.g. "Wed, 21 Oct 2015 07:28:00 GMT"). A date
 * is normalized to the remaining time relative to `now`. An absent or
 * malformed header yields null.
 */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  const header = value?.trim();
  if (!header) return null;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** Retry wait (ms) carried by a rate-limited ApiError, for the UI to localize. */
export function retryAfterMsFrom(err: unknown): number | undefined {
  return err instanceof ApiError ? err.retryAfterMs : undefined;
}

const UNREACHABLE_STATUSES = new Set([502, 503, 504]);

function unreachable(status?: number): ApiError {
  const hint = import.meta.env.DEV
    ? ` Make sure the backend is running (npm run dev in SynapsVault/backend, default http://localhost:3000).`
    : " Please try again in a moment.";
  return new ApiError(`Can't reach the SynapsVault API.${hint}`, "unreachable", status);
}

function misconfigured(status: number): ApiError {
  const detail =
    `The API returned a web page instead of data — requests are going to ${describeApiTarget()}. ` +
    "Set VITE_API_URL to your SynapsVault backend URL and rebuild.";
  if (import.meta.env.DEV) return new ApiError(detail, "misconfigured", status);
  // Operator guidance belongs in the console, not in front of end users.
  console.error(detail);
  return new ApiError("The SynapsVault service is temporarily unavailable. Please try again later.", "misconfigured", status);
}

/** Build a full API URL from a path like "/resources". */
export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

/**
 * Authentication headers for backend requests. Requests authenticate solely
 * via the x-api-key header (or a session token) over TLS; no client-computed
 * signature or timestamp headers are attached.
 */
export function authHeaders(apiKey: string): Record<string, string> {
  return { "x-api-key": apiKey };
}

/**
 * Supplies the current session token (or null when signed out). Registered by
 * session.ts so this module stays free of auth-state imports.
 */
export type TokenProvider = () => string | null;

let tokenProvider: TokenProvider | null = null;

/** Register the session token provider used to authorize API requests. */
export function setTokenProvider(provider: TokenProvider | null): void {
  tokenProvider = provider;
}

/** Invoked when an authenticated API request is rejected with HTTP 401. */
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

/** Merge the Authorization header into `init` when a session token exists. */
function withAuth(init?: RequestInit): RequestInit | undefined {
  const token = tokenProvider?.() ?? null;
  if (!token) return init;
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  return { ...init, headers };
}

/** How long a request may take — from its start until its body is fully read. */
export const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Re-issue `res` with its body wrapped so the request deadline covers reading
 * the body, not just receiving the headers. A server that sends headers and
 * then stalls the body would otherwise leave `res.json()` pending forever.
 *
 * When the deadline elapses the underlying body is cancelled — releasing the
 * connection — and the read fails with the retry-guidance "unreachable" error.
 */
function withBodyDeadline(res: Response, deadlineAt: number): Response {
  if (!res.body) return res;
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(unreachable()), Math.max(0, deadlineAt - Date.now()));
          }),
        ]);
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      } catch (err) {
        // Release the stream so a stalled transfer does not hold the connection.
        controller.error(err);
        void reader.cancel().catch(() => {});
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/**
 * fetch() that turns network failures (backend down, DNS, CORS) and requests
 * that exceed REQUEST_TIMEOUT_MS — while waiting for headers *or* while reading
 * the body — into an "unreachable" ApiError, so the UI's retry path applies.
 * Caller-initiated cancellation is rethrown untouched so callers can ignore it
 * and it never triggers the offline fallback.
 */
export async function networkFetch(url: string, init?: RequestInit): Promise<Response> {
  // `init` (including any signed request body) is forwarded to fetch unchanged.
  const startedAt = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    // Abort with the retry-guidance error so a body still streaming when the
    // deadline passes fails as "unreachable" instead of hanging.
    controller.abort(unreachable());
  }, REQUEST_TIMEOUT_MS);
  const callerSignal = init?.signal;
  // Forward the caller's own abort reason so a cancellation surfaces as the
  // exact error the caller supplied — a custom reason, not a generic AbortError.
  const forwardAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) controller.abort(callerSignal.reason);
  else callerSignal?.addEventListener("abort", forwardAbort);
  const detach = () => {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", forwardAbort);
  };

  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    detach();
    // A caller-initiated abort is a cancellation, not a connectivity failure,
    // whatever reason it carries (the default AbortError or a custom value).
    // Classify it by the signal's state rather than the error's shape so a
    // custom reason is never mistaken for an unreachable backend.
    if (callerSignal?.aborted) throw callerSignal.reason ?? err;
    if (err instanceof DOMException && err.name === "AbortError" && !timedOut) throw err;
    throw unreachable();
  }
  // Headers arrived; the remaining request budget now bounds reading the body.
  detach();
  return withBodyDeadline(res, startedAt + REQUEST_TIMEOUT_MS);
}

/**
 * Attach the runtime signing credential to a request's headers. The static
 * x-api-key header is never injected here — the server-side proxy is
 * responsible for attaching real credentials.
 */
function withSigningHeaders(init?: RequestInit): RequestInit | undefined {
  if (!requestSigningKey) return init;
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${requestSigningKey}`);
  return { ...init, headers };
}

/** networkFetch against a backend path like "/resources". */
export function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  return networkFetch(apiUrl(path), withAuth(withSigningHeaders(init)));
}

function isHtml(res: Response): boolean {
  return (res.headers.get("content-type") ?? "").includes("text/html");
}

async function readErrorMessage(res: Response): Promise<string | undefined> {
  try {
    const body = await res.clone().json();
    const message = body?.error ?? body?.message;
    return typeof message === "string" && message.trim() ? message : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Throw a descriptive ApiError when `res` is not a successful JSON response.
 * `fallback` is used when the backend gives no error message of its own.
 */
export async function ensureOk(res: Response, fallback: string): Promise<void> {
  if (res.status === 401) unauthorizedHandler?.();
  if (UNREACHABLE_STATUSES.has(res.status)) throw unreachable(res.status);
  if (isHtml(res)) throw misconfigured(res.status);
  if (res.ok) return;
  if (res.status === 500 && res.headers.get("content-type")?.includes("text/plain")) {
    const detail = await res.clone().text();
    if (detail.includes("FUNCTION_INVOCATION_FAILED")) {
      console.error("SynapsVault backend crashed: Vercel FUNCTION_INVOCATION_FAILED. Inspect backend function logs.");
      throw new ApiError("The SynapsVault API encountered a server error. Please try again later.", "http", 500);
    }
  }
  const message = await readErrorMessage(res);
  throw new ApiError(
    message ?? `${fallback} (HTTP ${res.status})`,
    "http",
    res.status,
    // Carry a rate-limit `Retry-After` (if any) so the UI can show the wait.
    parseRetryAfter(res.headers.get("retry-after")) ?? undefined,
  );
}

/** Shape check applied to a parsed body before it reaches the UI. */
export type Validator = (body: unknown) => boolean;

export const isArray: Validator = (body) => Array.isArray(body);

/** Object whose listed keys are all present (non-null). */
export const hasKeys =
  (...keys: string[]): Validator =>
  (body) =>
    typeof body === "object" && body !== null && keys.every((k) => (body as Record<string, unknown>)[k] != null);

/**
 * Validate `res` (see ensureOk) and parse its JSON body. When `isValid` is
 * given, a body of the wrong shape becomes an ApiError instead of crashing
 * whichever component renders it.
 */
export async function readJson<T>(res: Response, fallback: string, isValid?: Validator): Promise<T> {
  await ensureOk(res, fallback);
  if (res.status === 204) return undefined as T;
  let body: unknown;
  try {
    body = await res.json();
  } catch (err) {
    // A deadline that fires while reading the body is a connectivity failure —
    // keep its retry guidance instead of reporting a misconfigured API.
    if (err instanceof ApiError) throw err;
    throw misconfigured(res.status);
  }
  if (isValid && !isValid(body)) {
    throw new ApiError(
      `${fallback}: the API returned an unexpected response. Check that VITE_API_URL points to a compatible SynapsVault backend.`,
      "misconfigured",
      res.status,
    );
  }
  return body as T;
}

/** apiFetch + readJson in one call, for simple GETs. */
export async function getJson<T>(
  path: string,
  fallback: string,
  init?: RequestInit,
  isValid?: Validator,
): Promise<T> {
  return readJson<T>(await apiFetch(path, init), fallback, isValid);
}

/**
 * A signing credential/token used to authenticate reads. Callers pass the
 * token itself rather than the raw key so the key never leaves the signer.
 */
export interface SigningCredential {
  /** Header name carrying the signature (e.g. "x-signature"). */
  header: string;
  /** Signature value for this request. */
  signature: string;
  /** Optional header carrying the token/public identifier. */
  tokenHeader?: string;
  /** Optional token/public identifier value. */
  token?: string;
}

/** Build the signature headers for a signed request. */
export function signatureHeaders(credential: SigningCredential): Record<string, string> {
  const headers: Record<string, string> = { [credential.header]: credential.signature };
  if (credential.tokenHeader && credential.token != null) {
    headers[credential.tokenHeader] = credential.token;
  }
  return headers;
}

/**
 * Signed GET: like getJson, but forwards the signature headers from a
 * signing credential so authenticated reads are expressed uniformly.
 */
export async function signedGetJson<T>(
  path: string,
  fallback: string,
  credential: SigningCredential,
  init?: RequestInit,
  isValid?: Validator,
): Promise<T> {
  const headers = new Headers(init?.headers);
  for (const [name, value] of Object.entries(signatureHeaders(credential))) {
    headers.set(name, value);
  }
  return readJson<T>(await apiFetch(path, { ...init, headers }), fallback, isValid);
}
