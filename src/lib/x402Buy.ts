/**
 * In-browser x402 purchase flow (issue #219).
 *
 * Wraps `fetch` with the x402 client so a `GET /resources/:id` that returns 402
 * is automatically retried with a Freighter-signed USDC payment. The wallet
 * never exposes its secret key — instead we build a SEP-43 `ClientStellarSigner`
 * that delegates auth-entry / transaction signing to the Freighter extension.
 *
 * @see docs/x402-browser-payment-walkthrough.md
 */
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";
import type { Network } from "@x402/fetch";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import type { ClientStellarSigner } from "@x402/stellar";
// Inlined from @synapsvault/registry-client
type ExplorerNetwork = "testnet" | "public";
interface NetworkPreset { explorerNetwork: ExplorerNetwork; x402Network: string; networkPassphrase: string; sorobanRpcUrl: string; horizonUrl: string; usdcSacContractId: string; }
const networks: Record<string, NetworkPreset> = {
  testnet: { explorerNetwork: "testnet", x402Network: "stellar:testnet", networkPassphrase: "Test SDF Network ; September 2015", sorobanRpcUrl: "https://soroban-testnet.stellar.org", horizonUrl: "https://horizon-testnet.stellar.org", usdcSacContractId: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA" },
  mainnet: { explorerNetwork: "public", x402Network: "stellar:pubnet", networkPassphrase: "Public Global Stellar Network ; September 2015", sorobanRpcUrl: "https://soroban.stellar.org", horizonUrl: "https://horizon.stellar.org", usdcSacContractId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75" },
};
import { explorerTxUrl } from "./stellarExplorer.js";
import {
  FREIGHTER_NOT_FOUND,
  FREIGHTER_NOT_FOUND_CODE,
  FreighterError,
  freighterErrorMessage,
  isFreighterInstalled,
  isFreighterNotFoundError,
} from "./freighter.js";
import { STELLAR_NETWORK } from "./config.js";
import { safeExternalUrl } from "./safeUrl.js";

/** Resolve the deployment network the web app targets (defaults to testnet). */
function resolveNetworkPreset(): NetworkPreset {
  return networks[STELLAR_NETWORK];
}

/** Turn a Freighter error object into a readable, actionable message. */
/**
 * Build a SEP-43 client signer backed by Freighter. Both signing methods default
 * to the app's configured network passphrase when the scheme doesn't pass one,
 * and surface Freighter's own error messages (rejected signature, locked wallet)
 * rather than swallowing them.
 */
export function createFreighterSigner(
  address: string,
  networkPassphrase: string,
): ClientStellarSigner {
  return {
    address,
    signAuthEntry: async (authEntry, opts) => {
      // Dynamically imported to match the codebase convention and keep the
      // Freighter bundle out of the main chunk.
      const { signAuthEntry } = await import("@stellar/freighter-api");
      const res = await signAuthEntry(authEntry, {
        networkPassphrase: opts?.networkPassphrase ?? networkPassphrase,
        address: opts?.address ?? address,
      });
      if (res.error) throw new Error(freighterErrorMessage(res.error, "Failed to sign payment."));
      if (res.signedAuthEntry == null) {
        throw new Error("Freighter returned no signed authorization entry.");
      }
      return { signedAuthEntry: res.signedAuthEntry, signerAddress: res.signerAddress };
    },
    signTransaction: async (xdr, opts) => {
      const { signTransaction } = await import("@stellar/freighter-api");
      const res = await signTransaction(xdr, {
        networkPassphrase: opts?.networkPassphrase ?? networkPassphrase,
        address: opts?.address ?? address,
      });
      if (res.error) {
        throw new Error(freighterErrorMessage(res.error, "Failed to sign transaction."));
      }
      return { signedTxXdr: res.signedTxXdr, signerAddress: res.signerAddress };
    },
  };
}

/** A receipt returned by a paid link resource. */
export interface PurchaseReceipt {
  paymentId?: string;
  amount?: string;
  currency?: string;
  paidTo?: string;
  paidAt?: string;
}

/** Delivery outcome of a settled purchase. */
export type DeliveryStatus = "success" | "missing-url" | "interrupted-body" | "failed";

/** A recovery action the UI can offer without re-initiating payment. */
export interface DeliveryRecovery {
  /** Human-readable label for the recovery action. */
  label: string;
  /** Re-fetch the already-purchased resource without paying again. */
  retry: () => Promise<PurchaseResult>;
}

export interface PurchaseResult {
  /** External URL for link resources, when the resource is a link. */
  url?: string;
  /** Receipt details echoed by the server (link resources). */
  receipt?: PurchaseReceipt;
  /** Object URL + filename for file resources the buyer can download. */
  download?: { objectUrl: string; filename: string };
  /** On-chain settlement tx hash, when the facilitator reported one. */
  txHash?: string;
  /** Stellar Explorer link for `txHash`, when available. */
  explorerUrl?: string;
  /** Whether delivery succeeded or needs recovery. */
  status: DeliveryStatus;
  /** Recovery action when delivery did not succeed (payment already settled). */
  recovery?: DeliveryRecovery;
  /** Localized, actionable guidance when delivery did not succeed. */
  message?: string;
}

/** Error codes distinguishing wallet rejection from failed settlement. */
export const WALLET_REJECTED_CODE = "WALLET_REJECTED";
export const SETTLEMENT_FAILED_CODE = "SETTLEMENT_FAILED";

/** A purchase failure carrying the HTTP status and optional error code so the UI can be specific. */
export class PurchaseError extends Error {
  readonly status?: number;
  readonly code?: string;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = "PurchaseError";
    this.status = status;
    this.code = code;
  }
}

/** The network passphrase the purchase flow expects Freighter to be on. */
export function expectedNetworkPassphrase(): string {
  return resolveNetworkPreset().networkPassphrase;
}

/** Map common purchase failures to actionable guidance. */
function describeFailure(status: number, detail?: string): string {
  if (status === 402) {
    return (
      detail ??
      "Payment was not accepted. The authorization may have expired or your USDC balance is too low — refresh and try again."
    );
  }
  if (status === 409) {
    return detail ?? "The resource price changed on-chain. Reload the catalog and try again.";
  }
  if (status === 503) {
    return detail ?? "The price could not be verified on-chain right now. Try again in a moment.";
  }
  return detail ?? `Purchase failed (HTTP ${status}).`;
}

/**
 * Parse a `Content-Disposition` header for a filename.
 *
 * Prefers RFC 5987 `filename*` (UTF-8, percent-decoded), then a quoted
 * `filename="..."` (which may contain punctuation/semicolons), then an
 * unquoted `filename=...`. Falls back when the header is missing or empty.
 */
export function filenameFromDisposition(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;

  // RFC 5987: filename*=UTF-8''percent-encoded
  const starMatch = /filename\*\s*=\s*([^;]+)/i.exec(disposition);
  if (starMatch) {
    const raw = starMatch[1].trim().replace(/^"|"$/g, "");
    const parts = raw.split("''");
    const encoded = parts.length > 1 ? parts.slice(1).join("''") : raw;
    try {
      const decoded = decodeURIComponent(encoded);
      if (decoded) return decoded;
    } catch {
      // Malformed percent-encoding — fall through to filename=.
    }
  }

  // Quoted filename: filename="a;b (c).pdf"
  const quotedMatch = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(disposition);
  if (quotedMatch) {
    const unescaped = quotedMatch[1].replace(/\\(.)/g, "$1");
    if (unescaped) return unescaped;
  }

  // Unquoted filename: filename=report.pdf
  const plainMatch = /filename\s*=\s*([^;]+)/i.exec(disposition);
  if (plainMatch) {
    const value = plainMatch[1].trim();
    if (value) return value;
  }

  return fallback;
}

/** Classify a thrown payment error as wallet rejection vs. failed settlement. */
function classifyPaymentError(err: unknown): { code: string; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err ?? "");
  const lower = rawMessage.toLowerCase();
  const isRejection =
    (err instanceof FreighterError && /reject|denied|cancel|declin/i.test(rawMessage)) ||
    /user (rejected|denied|cancel)|rejected by user|request (was )?(rejected|denied)|declined|user declined/i.test(
      lower,
    );
  if (isRejection) {
    return {
      code: WALLET_REJECTED_CODE,
      message:
        "You rejected the payment in Freighter. Approve the signature request to complete your purchase, or cancel to keep browsing.",
    };
  }
  return {
    code: SETTLEMENT_FAILED_CODE,
    message:
      rawMessage
        ? `Payment settlement failed: ${rawMessage}. Check your USDC balance and network, then try again.`
        : "Payment settlement failed. Check your USDC balance and network, then try again.",
  };
}

/** Read settlement references from the x402 response header (best-effort). */
function readSettlement(res: Response): { txHash?: string; explorerUrl?: string } {
  let txHash: string | undefined;
  const settleHeader = res.headers.get("x-payment-response");
  if (settleHeader) {
    try {
      const settle = decodePaymentResponseHeader(settleHeader);
      if (settle?.transaction) txHash = settle.transaction;
    } catch {
      // Header present but undecodable — purchase still succeeded; skip the link.
    }
  }
  return { txHash, explorerUrl: txHash ? explorerTxUrl(txHash) : undefined };
}

/** Deliver the body of an already-settled response, preserving settlement refs. */
async function deliverSettledResponse(
  res: Response,
  accessUrl: string,
  settlement: { txHash?: string; explorerUrl?: string },
  retry: () => Promise<PurchaseResult>,
): Promise<PurchaseResult> {
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    let body: any;
    try {
      body = await res.json();
    } catch {
      return {
        ...settlement,
        status: "interrupted-body",
        message:
          "Your payment settled, but the response was interrupted before delivery. Retry delivery to get your link without paying again.",
        recovery: { label: "Retry delivery", retry },
      };
    }
    const url = safeExternalUrl(body?.url) ?? undefined;
    if (!url) {
      return {
        receipt: body?.receipt,
        ...settlement,
        status: "missing-url",
        message:
          "Your payment settled, but the response did not include a usable download link. Retry delivery to recover it without paying again.",
        recovery: { label: "Recover delivery", retry },
      };
    }
    return { url, receipt: body?.receipt, ...settlement, status: "success" };
  }

  // File resource: hand back a downloadable object URL.
  let blob: Blob;
  try {
    blob = await res.blob();
  } catch {
    return {
      ...settlement,
      status: "interrupted-body",
      message:
        "Your payment settled, but the download was interrupted. Retry delivery to recover the file without paying again.",
      recovery: { label: "Retry download", retry },
    };
  }
  const filename = filenameFromDisposition(
    res.headers.get("content-disposition"),
    accessUrl.split("/").pop() || "resource",
  );
  return {
    download: { objectUrl: URL.createObjectURL(blob), filename },
    ...settlement,
    status: "success",
  };
}

/**
 * Buy a resource through the x402 paywall using the connected Freighter wallet.
 *
 * @param accessUrl - The resource's paywalled `accessUrl` (`GET /resources/:id`).
 * @param address - The connected wallet's public key (the payer).
 * @returns The delivered content plus, when available, the settlement tx hash.
 * @throws {PurchaseError} On payment, network, or delivery failure.
 */
export async function purchaseResource(
  accessUrl: string,
  address: string,
): Promise<PurchaseResult> {
  if (!(await isFreighterInstalled())) {
    throw new PurchaseError(FREIGHTER_NOT_FOUND, undefined, FREIGHTER_NOT_FOUND_CODE);
  }
  const preset = resolveNetworkPreset();
  const signer = createFreighterSigner(address, preset.networkPassphrase);
  const client = new x402Client().register(
    preset.x402Network as Network,
    new ExactStellarScheme(signer),
  );
  const paidFetch = wrapFetchWithPayment(fetch, client);

  let res: Response;
  try {
    res = await paidFetch(accessUrl, { headers: { Accept: "application/json" } });
  } catch (err) {
    if (isFreighterNotFoundError(err)) {
      throw new PurchaseError(FREIGHTER_NOT_FOUND, undefined, FREIGHTER_NOT_FOUND_CODE);
    }
    // wrapFetchWithPayment throws on signing/build failures (rejected signature, etc.).
    const { code, message } = classifyPaymentError(err);
    throw new PurchaseError(message, undefined, code);
  }

  if (!res.ok) {
    let detail: string | undefined;
    try {
      detail = (await res.json())?.error;
    } catch {
      detail = undefined;
    }
    throw new PurchaseError(describeFailure(res.status, detail), res.status);
  }

  // Capture settlement references before reading the body so they survive
  // body/stream interruptions (issue #349).
  const settlement = readSettlement(res);

  // Recovery re-fetches the already-purchased resource without re-initiating payment.
  const retry = async (): Promise<PurchaseResult> => {
    let retryRes: Response;
    try {
      retryRes = await fetch(accessUrl, { headers: { Accept: "application/json" } });
    } catch {
      return {
        ...settlement,
        status: "failed",
        message:
          "Your payment settled, but the recovery request failed. Check your connection and try again.",
        recovery: { label: "Retry delivery", retry },
      };
    }
    if (!retryRes.ok) {
      return {
        ...settlement,
        status: "failed",
        message: describeFailure(retryRes.status),
        recovery: { label: "Retry delivery", retry },
      };
    }
    return deliverSettledResponse(retryRes, accessUrl, settlement, retry);
  };

  return deliverSettledResponse(res, accessUrl, settlement, retry);
}