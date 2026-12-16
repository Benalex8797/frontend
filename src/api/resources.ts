import { apiFetch, getJson, isArray, readJson, type Validator } from "./http.js";

const encodePathSegment = encodeURIComponent;

export interface Resource {
  id: string;
  title: string;
  price: string;
  resourceType: string;
  publisherName?: string;
  walletAddress: string;
  verificationStatus: string;
  onchainStatus: string;
  onchainTxHash?: string;
  listed: boolean;
  accessUrl: string;
}

/** Authenticated publisher request against a backend path like "/resources/1/price". */
function signedFetch(path: string, apiKey: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-api-key", apiKey);
  return apiFetch(path, { ...init, headers });
}

/** Adds an `Idempotency-Key` header (when provided) so it is included in the signature. */
function withIdempotencyKey(headers: Record<string, string>, idempotencyKey?: string): Record<string, string> {
  return idempotencyKey ? { ...headers, "Idempotency-Key": idempotencyKey } : headers;
}

export interface CatalogFilters {
  search?: string;
  minPrice?: string;
  maxPrice?: string;
  verificationStatus?: "all" | "verified" | "pending" | "rejected";
  resourceType?: "all" | "file" | "link";
}

export interface ResourceMeta {
  id: string;
  title: string;
  description?: string | null;
  price: string;
  resourceType: string;
  mimeType?: string | null;
  verificationStatus: string;
  publisherName?: string;
  publisherWallet: string;
  onchainStatus: string;
  onchainTxHash?: string | null;
  contentHash?: string | null;
  thumbnailUrl?: string | null;
  createdAt: string;
  accessUrl: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Preview metadata must carry a string id, price and access URL to render safely. */
const isResourceMeta: Validator = (body) =>
  isRecord(body) &&
  typeof body.id === "string" &&
  typeof body.price === "string" &&
  typeof body.accessUrl === "string";

export async function fetchResourceMeta(id: string, signal?: AbortSignal): Promise<ResourceMeta> {
  return getJson<ResourceMeta>(
    `/resources/${encodePathSegment(id)}/meta`,
    "Failed to load resource preview",
    { signal },
    isResourceMeta,
  );
}

/** Catalog fields a resource card needs in order to render and open. */
const CATALOG_ROW_STRING_FIELDS = [
  "id",
  "title",
  "price",
  "resourceType",
  "walletAddress",
  "verificationStatus",
  "onchainStatus",
  "accessUrl",
] as const;

function isUsableCatalogRow(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    CATALOG_ROW_STRING_FIELDS.every((field) => typeof value[field] === "string") &&
    typeof value.listed === "boolean"
  );
}

export async function fetchCatalog(filters?: CatalogFilters, signal?: AbortSignal): Promise<unknown[]> {
  const params = new URLSearchParams();
  if (filters?.search) params.set("search", filters.search);
  if (filters?.minPrice) params.set("minPrice", filters.minPrice);
  if (filters?.maxPrice) params.set("maxPrice", filters.maxPrice);
  if (filters?.verificationStatus && filters.verificationStatus !== "all")
    params.set("verificationStatus", filters.verificationStatus);
  if (filters?.resourceType && filters.resourceType !== "all")
    params.set("resourceType", filters.resourceType);

  const qs = params.toString();
  const rows = await getJson<unknown[]>(
    `/resources${qs ? `?${qs}` : ""}`,
    "Couldn't load the catalog",
    { signal },
    isArray,
  );
  return rows.filter(isUsableCatalogRow);
}

/** Resources owned by the API key holder. Callers supply the row shape. */
export async function fetchMyResources<T = unknown>(apiKey: string): Promise<T[]> {
  const res = await signedFetch("/publishers/me/resources", apiKey, { method: "GET" });
  return readJson(res, "Failed to fetch your resources", isArray);
}

export async function prepareRegisterTx(
  resourceId: string,
  apiKey: string,
  idempotencyKey?: string,
): Promise<{
  unsignedXdr: string;
  networkPassphrase: string;
  metadata: {
    resourceId: string;
    creator: string;
    price: string;
    title: string;
    description?: string;
  };
}> {
  const res = await signedFetch(`/resources/${encodePathSegment(resourceId)}/register/prepare`, apiKey, { method: "GET", headers: withIdempotencyKey({}, idempotencyKey) });
  return readJson(res, "Failed to prepare register transaction");
}

/**
 * Error thrown when on-chain registration fails. Carries the structured
 * recovery guidance the server returns (next steps, retry endpoint, and a
 * transaction hash / explorer link when a transaction was broadcast) so the UI
 * can show the creator exactly how to recover.
 */
export class RegistrationError extends Error {
  txHash?: string;
  txStatusUrl?: string;
  nextSteps?: string[];
  retryEndpoint?: string;

  constructor(
    message: string,
    details: {
      txHash?: string;
      txStatusUrl?: string;
      nextSteps?: string[];
      retryEndpoint?: string;
    } = {},
  ) {
    super(message);
    this.name = "RegistrationError";
    this.txHash = details.txHash;
    this.txStatusUrl = details.txStatusUrl;
    this.nextSteps = details.nextSteps;
    this.retryEndpoint = details.retryEndpoint;
  }
}

export async function submitRegisterTx(
  resourceId: string,
  signedXdr: string,
  apiKey: string,
  idempotencyKey?: string,
): Promise<{ id: string; onchainStatus: string; txHash: string }> {
  const body = JSON.stringify({ signedXdr });
  const res = await signedFetch(`/resources/${encodePathSegment(resourceId)}/register`, apiKey, {
    method: "POST",
    headers: withIdempotencyKey({ "Content-Type": "application/json" }, idempotencyKey),
    body,
  });
  if (!res.ok && (res.headers.get("content-type") ?? "").includes("application/json")) {
    const body = await res.json().catch(() => ({}));
    throw new RegistrationError(
      body.message ?? body.error ?? "Failed to submit register transaction",
      {
        txHash: body.txHash,
        txStatusUrl: body.txStatusUrl,
        nextSteps: body.nextSteps,
        retryEndpoint: body.retryEndpoint,
      },
    );
  }
  return readJson(res, "Failed to submit register transaction");
}

export async function prepareSetPrice(
  resourceId: string,
  price: string,
  apiKey: string,
  idempotencyKey?: string,
): Promise<{ unsignedXdr: string; networkPassphrase: string }> {
  const body = JSON.stringify({ price });
  const res = await signedFetch(`/resources/${encodePathSegment(resourceId)}/price/prepare`, apiKey, {
    method: "POST",
    headers: withIdempotencyKey({ "Content-Type": "application/json" }, idempotencyKey),
    body,
  });
  return readJson(res, "Failed to prepare transaction");
}

/**
 * On-chain registry stats for the sidebar. Non-critical, so it never throws;
 * null means "unknown" and the UI hides the stat rather than showing a fake 0.
 */
/** Non-negative integer registry count, or null when the value is unusable. */
function parseRegistryCount(body: unknown): number | null {
  if (!isRecord(body)) return null;
  const count = body.resourceCount;
  return typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : null;
}

export async function fetchRegistryStatus(): Promise<{ resourceCount: number } | null> {
  try {
    const body = await getJson<unknown>("/registry/status", "Registry unavailable");
    const resourceCount = parseRegistryCount(body);
    return resourceCount === null ? null : { resourceCount };
  } catch {
    return null;
  }
}

export async function prepareTransferOwnership(
  resourceId: string,
  newCreator: string,
  apiKey: string,
  idempotencyKey?: string,
): Promise<{ unsignedXdr: string; networkPassphrase: string }> {
  const body = JSON.stringify({ newCreator });
  const res = await signedFetch(`/resources/${encodePathSegment(resourceId)}/ownership/prepare`, apiKey, {
    method: "POST",
    headers: withIdempotencyKey({ "Content-Type": "application/json" }, idempotencyKey),
    body,
  });
  return readJson(res, "Failed to prepare transfer transaction");
}

export async function submitTransferOwnership(
  resourceId: string,
  signedXdr: string,
  newCreator: string,
  apiKey: string,
  idempotencyKey?: string,
): Promise<TransferOwnershipResult> {
  const body = JSON.stringify({ signedXdr, newCreator });
  const res = await signedFetch(`/resources/${encodePathSegment(resourceId)}/ownership`, apiKey, {
    method: "POST",
    headers: withIdempotencyKey({ "Content-Type": "application/json" }, idempotencyKey),
    body,
  });
  return readJson(res, "Failed to submit transfer transaction");
}

export interface LeaderboardEntry {
  id: string;
  name: string;
  walletAddress: string;
  joinedAt: string;
  totalResources: number;
  listedResources: number;
  verifiedResources: number;
  totalSales: number;
  totalEarned: string;
}

export async function fetchLeaderboard(signal?: AbortSignal): Promise<LeaderboardEntry[]> {
  return getJson<LeaderboardEntry[]>("/publishers/leaderboard", "Failed to fetch leaderboard", { signal }, isArray);
}

export async function publishLinkResource(
  data: { title: string; description?: string; price: string; externalUrl: string },
  apiKey: string,
  signal?: AbortSignal,
  idempotencyKey?: string,
): Promise<unknown> {
  let scheme: string;
  try {
    scheme = new URL(data.externalUrl).protocol;
  } catch {
    throw new Error("External URL must be a valid URL");
  }
  if (scheme !== "http:" && scheme !== "https:") {
    throw new Error("External URL must use http or https");
  }
  const res = await apiFetch("/resources", {
    method: "POST",
    headers: withIdempotencyKey({ "Content-Type": "application/json", "x-api-key": apiKey }, idempotencyKey),
    body: JSON.stringify(data),
    signal,
  });
  return readJson(res, "Failed to publish resource");
}

export async function publishFileResource(
  formData: FormData,
  apiKey: string,
  signal?: AbortSignal,
  idempotencyKey?: string,
): Promise<unknown> {
  const res = await signedFetch("/resources", apiKey, {
    method: "POST",
    headers: withIdempotencyKey({ "x-api-key": apiKey }, idempotencyKey),
    body: formData,
    signal,
  });
  return readJson(res, "Failed to publish resource");
}

/**
 * Submit result contract: a confirmed (200) response carries the final value,
 * while a pending (202) response carries only the in-flight txHash.
 */
export interface SetPriceResult {
  id: string;
  status: string;
  price?: string;
  txHash?: string;
}

export interface TransferOwnershipResult {
  id: string;
  status: string;
  newCreator?: string;
  txHash?: string;
}

export async function submitSetPrice(
  resourceId: string,
  signedXdr: string,
  price: string,
  apiKey: string,
  idempotencyKey?: string,
): Promise<SetPriceResult> {
  const body = JSON.stringify({ signedXdr, price });
  const res = await signedFetch(`/resources/${encodePathSegment(resourceId)}/price`, apiKey, {
    method: "POST",
    headers: withIdempotencyKey({ "Content-Type": "application/json" }, idempotencyKey),
    body,
  });
  return readJson(res, "Failed to submit transaction");
}
