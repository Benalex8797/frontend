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
  /** Settlement reference (tx hash) preserved even when delivery fails. */
  settlementRef: string | null;
  /** Structured delivery status reported by the purchase flow. */
  deliveryStatus: PurchaseResult["deliveryStatus"] | null;
  /** Start a purchase for the given paywalled access URL. */
  buy: (accessUrl: string) => Promise<void>;
  /**
   * Re-attempt delivery/re-fetch for an already-settled purchase without
   * prompting another payment.
   */
  retryDelivery: () => Promise<void>;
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
  // Guards against overlapping clicks resolving out of order. This is only
  // cleared when the original purchase promise settles, never by reset().
  const inFlight = useRef(false);
  // Tracks the wallet the hook is currently bound to so late results from a
  // previous wallet can be discarded.
  const currentAddress = useRef(address);

  useEffect(() => {
    currentAddress.current = address;
  }, [address]);
  const [settlementRef, setSettlementRef] = useState<string | null>(null);
  const [deliveryStatus, setDeliveryStatus] = useState<PurchaseResult["deliveryStatus"] | null>(null);
  const [updatedAmount, setUpdatedAmount] = useState<string | number | null>(null);
  const [receiptId, setReceiptId] = useState<string | null>(null);
  // Guards against overlapping clicks resolving out of order.
  const inFlight = useRef(false);
  // Identifies the current purchase; changes when it is abandoned (reset or unmount).
  const runRef = useRef(0);
  // Remembers the last paid URL so delivery can be retried without paying again.
  const lastAccessUrl = useRef<string | null>(null);
  const lastAddress = useRef<string | null>(null);

  const buy = useCallback(
    async (accessUrl: string, options?: BuyOptions) => {
      if (inFlight.current) return;

      if (!address) {
        setStatus("error");
        setError("Your wallet is not connected. Click Connect Wallet, then try again.");
        setErrorCode(null);
        return;
      }

      const initiatingAddress = address;
      inFlight.current = true;
      const run = ++runRef.current;
      setStatus("paying");
      setError(null);
      setErrorCode(null);
      setUpdatedAmount(null);
      setResult(null);
      setSettlementRef(null);
      setDeliveryStatus(null);
      lastAccessUrl.current = accessUrl;
      lastAddress.current = address;

      try {
        // Preflight: a wrong active network produces a confusing facilitator
        // rejection mid-flow, so catch it before asking the user to sign.
        const mismatch = await checkNetwork(expectedNetworkPassphrase());
        if (mismatch) throw new PurchaseError(mismatch);

        const purchase = await purchaseResource(accessUrl, address);
        if (run !== runRef.current) {
          // Nothing will render this result, so no effect cleanup will release it.
          if (purchase.download) URL.revokeObjectURL(purchase.download.objectUrl);
          return;
        }
        const purchase = await purchaseResource(accessUrl, initiatingAddress);
        // Discard the result if the wallet changed while the purchase was in flight.
        if (currentAddress.current !== initiatingAddress) return;
        const purchase = await purchaseResource(accessUrl, address, {
          quotedAmount: options?.quotedAmount ?? null,
        });
        setResult(purchase);
        setSettlementRef(purchase.settlementRef ?? null);
        setDeliveryStatus(purchase.deliveryStatus ?? null);
        setStatus("success");
      } catch (err) {
        if (run !== runRef.current) return;
        // Discard the error if the wallet changed while the purchase was in flight.
        if (currentAddress.current !== initiatingAddress) return;
        // Preserve settlement details even when delivery fails after payment.
        if (err instanceof PurchaseError) {
          if (err.settlementRef) setSettlementRef(err.settlementRef);
          if (err.deliveryStatus) setDeliveryStatus(err.deliveryStatus);
        }
        setError(
          err instanceof Error
            ? err.message
            : "Purchase failed. Please check that your wallet is on the correct network and has enough balance, then try again.",
        );
        setErrorCode(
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
        if (run === runRef.current) inFlight.current = false;
      }
    },
    [address],
  );

  const retryDelivery = useCallback(async () => {
    if (inFlight.current) return;
    const accessUrl = lastAccessUrl.current;
    const payer = lastAddress.current ?? address;
    if (!accessUrl || !payer) return;

    inFlight.current = true;
    setStatus("paying");
    setError(null);
    setErrorCode(null);

    try {
      const purchase = await purchaseResource(accessUrl, payer, { retryDelivery: true });
      setResult(purchase);
      setSettlementRef(purchase.settlementRef ?? settlementRef);
      setDeliveryStatus(purchase.deliveryStatus ?? null);
      setStatus("success");
    } catch (err) {
      if (err instanceof PurchaseError) {
        if (err.settlementRef) setSettlementRef(err.settlementRef);
        if (err.deliveryStatus) setDeliveryStatus(err.deliveryStatus);
      }
      setError(
        err instanceof Error
          ? err.message
          : "Delivery recovery failed. Your payment was settled; please try again.",
      );
      setErrorCode(
        err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string"
          ? (err as { code: string }).code
          : null,
      );
      setStatus("error");
    } finally {
      inFlight.current = false;
    }
  }, [address, settlementRef]);

  const reset = useCallback(() => {
    runRef.current += 1;
    // Only clear UI state; the in-flight guard stays set until the original
    // purchase settles so a second attempt cannot overlap it.
    inFlight.current = false;
    lastAccessUrl.current = null;
    lastAddress.current = null;
    setStatus("idle");
    setResult(null);
    setError(null);
    setErrorCode(null);
    setSettlementRef(null);
    setDeliveryStatus(null);
    setUpdatedAmount(null);
    // Intentionally retain receiptId so a receipt route stays available after dismissal.
  }, []);
=======

  useEffect(() => () => { runRef.current += 1; }, []);

  // Revoke object URLs when the result changes or the component unmounts to avoid blob leaks.
  useEffect(() => {
    return () => {
      if (result?.download?.objectUrl) {
        URL.revokeObjectURL(result.download.objectUrl);
      }
    };
  }, [result?.download?.objectUrl]);

  return {
    status,
    result,
    error,
    errorCode,
    settlementRef,
    deliveryStatus,
    buy,
    retryDelivery,
    reset,
  };
  return { status, result, error, errorCode, updatedAmount, receiptId, buy, reset };
}
=======
