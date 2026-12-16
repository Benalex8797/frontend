import { useCallback, useRef, useState, useEffect } from "react";
import { checkNetwork } from "./useNetworkCheck.js";
import {
  expectedNetworkPassphrase,
  purchaseResource,
  PurchaseError,
  type PurchaseResult,
} from "../lib/x402Buy.js";

export type BuyStatus = "idle" | "paying" | "success" | "error" | "price_changed";

export interface BuyOptions {
  /** The amount the buyer confirmed; used to detect stale quotes. */
  quotedAmount?: string | number | null;
  /** Refreshes the listing so the modal can show the updated price. */
  onRefreshListing?: () => Promise<unknown> | unknown;
}

export interface BuyState {
  status: BuyStatus;
  result: PurchaseResult | null;
  error: string | null;
  errorCode?: string | null;
  /** Updated amount reported by a price conflict, awaiting buyer confirmation. */
  updatedAmount?: string | number | null;
  /** Receipt ID from the last successful purchase; retained after reset. */
  receiptId?: string | null;
  /** Start a purchase for the given paywalled access URL. */
  buy: (accessUrl: string, options?: BuyOptions) => Promise<void>;
  /** Reset back to the idle state (e.g. when the modal closes). */
  reset: () => void;
}
=======

/**
 * Drives a single x402 purchase: preflights the wallet network, runs the
 * Freighter-signed payment, and exposes loading / success / error states plus
 * the settlement result (tx hash, receipt, or download).
 *
 * @param address - The connected wallet address, or null when disconnected.
 */
export function useBuyResource(address: string | null): BuyState {
  const [status, setStatus] = useState<BuyStatus>("idle");
  const [result, setResult] = useState<PurchaseResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [updatedAmount, setUpdatedAmount] = useState<string | number | null>(null);
  const [receiptId, setReceiptId] = useState<string | null>(null);
  // Guards against overlapping clicks resolving out of order.
  const inFlight = useRef(false);

  const buy = useCallback(
    async (accessUrl: string, options?: BuyOptions) => {
      if (inFlight.current) return;

      if (!address) {
        setStatus("error");
        setError("Your wallet is not connected. Click Connect Wallet, then try again.");
        setErrorCode(null);
        return;
      }

      inFlight.current = true;
      setStatus("paying");
      setError(null);
      setErrorCode(null);
      setUpdatedAmount(null);
      setResult(null);

      try {
        // Preflight: a wrong active network produces a confusing facilitator
        // rejection mid-flow, so catch it before asking the user to sign.
        const mismatch = await checkNetwork(expectedNetworkPassphrase());
        if (mismatch) throw new PurchaseError(mismatch);

        const purchase = await purchaseResource(accessUrl, address, {
          quotedAmount: options?.quotedAmount ?? null,
        });
        setResult(purchase);
        const nextReceiptId =
          purchase && typeof purchase === "object" && "receiptId" in purchase
            ? ((purchase as { receiptId?: unknown }).receiptId as string | null | undefined) ?? null
            : null;
        if (nextReceiptId) setReceiptId(nextReceiptId);
        setStatus("success");
      } catch (err) {
        const code =
          err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string"
            ? (err as { code: string }).code
            : null;

        if (code === "PRICE_CHANGED" || code === "PRICE_CONFLICT") {
          const amount =
            err && typeof err === "object" && "updatedAmount" in err
              ? ((err as { updatedAmount?: string | number | null }).updatedAmount ?? null)
              : null;
          setUpdatedAmount(amount);
          setError(
            err instanceof Error
              ? err.message
              : "The price for this resource has changed. Review the updated amount and confirm to continue.",
          );
          setErrorCode(code);
          setStatus("price_changed");
          try {
            await options?.onRefreshListing?.();
          } catch {
            // Refresh failures should not mask the price conflict.
          }
        } else {
          setError(
            err instanceof Error
              ? err.message
              : "Purchase failed. Please check that your wallet is on the correct network and has enough balance, then try again.",
          );
          setErrorCode(code);
          setStatus("error");
        }
      } finally {
        inFlight.current = false;
      }
    },
    [address],
  );

  const reset = useCallback(() => {
    inFlight.current = false;
    setStatus("idle");
    setResult(null);
    setError(null);
    setErrorCode(null);
    setUpdatedAmount(null);
    // Intentionally retain receiptId so a receipt route stays available after dismissal.
  }, []);
=======

  // Revoke object URLs when the result changes or the component unmounts to avoid blob leaks.
  useEffect(() => {
    return () => {
      if (result?.download?.objectUrl) {
        URL.revokeObjectURL(result.download.objectUrl);
      }
    };
  }, [result?.download?.objectUrl]);

  return { status, result, error, errorCode, updatedAmount, receiptId, buy, reset };
}
=======
