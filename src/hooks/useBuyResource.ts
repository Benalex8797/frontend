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
  /** Start a purchase for the given paywalled access URL. */
  buy: (accessUrl: string) => Promise<void>;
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
  // Guards against overlapping clicks resolving out of order.
  const inFlight = useRef(false);
  // Identifies the current purchase; changes when it is abandoned (reset or unmount).
  const runRef = useRef(0);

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
      const run = ++runRef.current;
      setStatus("paying");
      setError(null);
      setErrorCode(null);
      setResult(null);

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
        setResult(purchase);
        setStatus("success");
      } catch (err) {
        if (run !== runRef.current) return;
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
        if (run === runRef.current) inFlight.current = false;
      }
    },
    [address],
  );

  const reset = useCallback(() => {
    runRef.current += 1;
    inFlight.current = false;
    setStatus("idle");
    setResult(null);
    setError(null);
    setErrorCode(null);
  }, []);

  useEffect(() => () => { runRef.current += 1; }, []);

  // Revoke object URLs when the result changes or the component unmounts to avoid blob leaks.
  useEffect(() => {
    return () => {
      if (result?.download?.objectUrl) {
        URL.revokeObjectURL(result.download.objectUrl);
      }
    };
  }, [result?.download?.objectUrl]);

  return { status, result, error, errorCode, buy, reset };
}
