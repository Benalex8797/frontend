import { useRef, useState } from "react";
import { ApiError } from "../api/http.js";
import { useEffect, useRef, useState } from "react";
import { checkNetwork } from "./useNetworkCheck.js";
import { signWithFreighter } from "../lib/freighter.js";
import { newIdempotencyKey } from "../lib/idempotency.js";

type Status = "idle" | "preparing" | "signing" | "submitting" | "pending" | "confirmed" | "error";

export type FailedStage = "prepare" | "sign" | "submit";

function stageRecoveryMessage(stage: FailedStage, err: unknown): string {
  const detail = err instanceof Error && err.message.trim() ? `: ${err.message}` : "";
  switch (stage) {
    case "prepare":
      return `Could not prepare the transaction${detail}. Check your connection and try again.`;
    case "sign":
      return `Wallet approval did not complete${detail}. Open Freighter, approve the signature request, and try again.`;
    case "submit":
      return `The transaction could not be submitted or confirmed${detail}. Check your wallet activity before retrying.`;
  }
}

interface PrepareResult {
  unsignedXdr: string;
  networkPassphrase: string;
}

interface SignedMutationCallbacks<TParams, TResult> {
  prepare: (params: TParams, idempotencyKey: string) => Promise<PrepareResult>;
  submit: (params: TParams, signedXdr: string, idempotencyKey: string) => Promise<TResult>;
  /**
   * Resolve the committed result for an ambiguous submit (for example a lost
   * response) from backend state. Return null when the change is not visible
   * yet so the hook can retry the same logical intent.
   */
  reconcile?: (params: TParams) => Promise<TResult | null>;
  /**
   * Wait until a pending (202) submit confirms and return the final result.
   * Without it a pending result stays pending and never exposes a final value.
   */
  confirm?: (params: TParams, pending: TResult) => Promise<TResult>;
}

/** Backend contract: a 202 pending result only carries the in-flight txHash. */
function isPendingResult(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { status?: unknown }).status === "pending"
  );
}

/** Failures where the request may have reached the backend before the response was lost. */
function isAmbiguousSubmitError(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.kind === "unreachable" || (err.kind === "http" && (err.status ?? 0) >= 500))
  );
}

/**
 * Shared hook for blockchain mutations that follow the prepare → sign → submit pattern.
 * 
 * This hook encapsulates the common state machine used by operations like
 * editPrice and transferOwnership:
 * 1. Prepare: fetch unsigned XDR from the server
 * 2. Check network: warn if wallet is on wrong network
 * 3. Sign: request signature from wallet (Freighter)
 * 4. Submit: send signed XDR back to server
 * 
 * @param callbacks - Object with prepare and submit functions that accept operation-specific parameters
 * @returns State and execute function that accepts parameters for the mutation
 */
export function useSignedMutation<TParams, TResult>(
  callbacks: SignedMutationCallbacks<TParams, TResult>,
) {
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState<TResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failedStage, setFailedStage] = useState<FailedStage | null>(null);
  const [networkWarning, setNetworkWarning] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function execute(params: TParams) {
    if (inFlightRef.current) {
      return;
    }
    inFlightRef.current = true;

    setError(null);
    setFailedStage(null);
    setNetworkWarning(null);
    setResult(null);

    let stage: FailedStage = "prepare";
    try {
      // One idempotency key per logical operation, reused across prepare/submit retries
      const idempotencyKey = newIdempotencyKey();

      // Step 1 — fetch unsigned XDR from the server
      setStatus("preparing");
      const { unsignedXdr, networkPassphrase } = await callbacks.prepare(params, idempotencyKey);
      // The hook was unmounted while preparing: abandon the operation before
      // any wallet prompt can be opened.
      if (!mountedRef.current) return;

      // Step 1b — warn if wallet is on the wrong network (non-blocking)
      const warning = await checkNetwork(networkPassphrase);
      if (!mountedRef.current) return;
      if (warning) {
        setNetworkWarning(warning);
        setStatus("idle");
        return;
      }

      // Step 2 — ask Freighter (or any SEP-43 wallet) to sign
      stage = "sign";
      setStatus("signing");
      const signedXdr = await signWithFreighter(unsignedXdr, networkPassphrase);
      if (!mountedRef.current) return;

      // Step 3 — submit signed XDR and sync DB
      stage = "submit";
      setStatus("submitting");
      let updated: TResult;
      try {
        updated = await callbacks.submit(params, signedXdr, idempotencyKey);
      } catch (err) {
        if (!isAmbiguousSubmitError(err)) throw err;
        // The response was lost, so the edit may already have committed.
        const reconciled = callbacks.reconcile
          ? await callbacks.reconcile(params).catch(() => null)
          : null;
        if (reconciled) {
          updated = reconciled;
        } else {
          // Retry the same logical intent: same signed XDR, same idempotency key.
          updated = await callbacks.submit(params, signedXdr, idempotencyKey);
        }
      }
      if (isPendingResult(updated)) {
        // Still in flight: keep pending distinct from a confirmed update and
        // wait for confirmation before exposing the final value.
        setStatus("pending");
        if (!callbacks.confirm) return;
        updated = await callbacks.confirm(params, updated);
        if (isPendingResult(updated)) return;
      }
      setResult(updated);
      setStatus("confirmed");
    } catch (err) {
      setFailedStage(stage);
      setError(stageRecoveryMessage(stage, err));
      const updated = await callbacks.submit(params, signedXdr, idempotencyKey);
      if (!mountedRef.current) return;
      setResult(updated);
      setStatus("confirmed");
    } catch (err) {
      if (!mountedRef.current) return;
      setError(
        err instanceof Error
          ? err.message
          : "Could not complete the operation. Check your wallet connection and try again.",
      );
      setStatus("error");
    } finally {
      inFlightRef.current = false;
    }
  }

  return { status, result, error, failedStage, networkWarning, execute };
}