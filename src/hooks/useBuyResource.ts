import { useCallback, useRef, useState, useEffect } from "react";
import { checkNetwork } from "./useNetworkCheck.js";
import {
  expectedNetworkPassphrase,
  purchaseResource,
  PurchaseError,
  type PurchaseResult,
} from "../lib/x402Buy.js";

export type BuyStatus = "idle" | "paying" | "success" | "error";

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
  /** Reset back to the idle state (e.g. when the modal closes). */
  reset: () => void;
}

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
  const [settlementRef, setSettlementRef] = useState<string | null>(null);
  const [deliveryStatus, setDeliveryStatus] = useState<PurchaseResult["deliveryStatus"] | null>(null);
  // Guards against overlapping clicks resolving out of order.
  const inFlight = useRef(false);
  // Remembers the last paid URL so delivery can be retried without paying again.
  const lastAccessUrl = useRef<string | null>(null);
  const lastAddress = useRef<string | null>(null);

  const buy = useCallback(
    async (accessUrl: string) => {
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
        setResult(purchase);
        setSettlementRef(purchase.settlementRef ?? null);
        setDeliveryStatus(purchase.deliveryStatus ?? null);
        setStatus("success");
      } catch (err) {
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
          err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string"
            ? (err as { code: string }).code
            : null,
        );
        setStatus("error");
      } finally {
        inFlight.current = false;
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
    inFlight.current = false;
    lastAccessUrl.current = null;
    lastAddress.current = null;
    setStatus("idle");
    setResult(null);
    setError(null);
    setErrorCode(null);
    setSettlementRef(null);
    setDeliveryStatus(null);
  }, []);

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
}
