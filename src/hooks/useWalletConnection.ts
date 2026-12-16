import { useCallback, useEffect, useRef, useState } from "react";
import {
  FREIGHTER_INSTALL_URL,
  FREIGHTER_NOT_FOUND_CODE,
  freighterErrorMessage,
  isFreighterNotFoundError,
  loadFreighter,
  type WalletErrorCode,
} from "../lib/freighter.js";

export type WalletStatus = "restoring" | "disconnected" | "connecting" | "connected" | "error";

export interface WalletState {
  status: WalletStatus;
  address: string | null;
  error: string | null;
  errorCode: WalletErrorCode | null;
  connect: () => Promise<string | null>;
  disconnect: () => void;
}

const STORAGE_KEY = "synapsvault-wallet";

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStored(address: string | null): void {
  try {
    if (address) localStorage.setItem(STORAGE_KEY, address);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: the connection still works for this session.
  }
}

/**
 * Manages the Freighter wallet connection (@stellar/freighter-api v6).
 *
 * - connect(): checks the extension is installed, then calls requestAccess(),
 *   which opens Freighter's approval prompt and resolves with the address.
 * - On mount, a previously connected address is restored silently when
 *   Freighter still reports this site as allowed (no prompt).
 * - disconnect() forgets the address locally, in every open tab. Freighter has
 *   no programmatic revoke; users remove site access from the extension itself.
 */
export function useWalletConnection(): WalletState {
  const [status, setStatus] = useState<WalletStatus>(() => (readStored() ? "restoring" : "disconnected"));
  const [address, setAddress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<WalletErrorCode | null>(null);

  // Identifies the newest wallet operation. Freighter calls can't be cancelled,
  // so a response is ignored once a later operation (or a disconnect) has begun.
  const operationRef = useRef(0);

  // ── Restore on mount ──────────────────────────────────────────────────────
  useEffect(() => {
    const stored = readStored();
    if (!stored) return;

    const operation = ++operationRef.current;
    let cancelled = false;
    const superseded = () => cancelled || operation !== operationRef.current;
    (async () => {
      try {
        const freighter = await loadFreighter();
        const [connected, allowed] = await Promise.all([
          freighter.isConnected(),
          freighter.isAllowed(),
        ]);
        if (superseded()) return;
        // Freighter reported an error: treat as transient and keep the stored address.
        if (connected.error || allowed.error) throw new Error("freighter error");

        if (!connected.isConnected || !allowed.isAllowed) {
          // Freighter explicitly says this site is not connected or not allowed.
          writeStored(null);
          setStatus("disconnected");
          return;
        }

        const result = await freighter.getAddress();
        if (superseded()) return;
        if (result.error || !result.address) throw new Error("no address");
        writeStored(result.address);
        setAddress(result.address);
        setStatus("connected");
      } catch {
        // Transient failure (extension or network glitch): keep the stored address so a reload can retry.
        if (superseded()) return;
        setStatus("disconnected");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // ── Account switches ──────────────────────────────────────────────────────
  // Freighter has no account-change event here, so re-read the active account
  // whenever the window regains focus (the user usually switches in the extension)
  // or a background tab becomes visible, which doesn't always fire a focus event.
  useEffect(() => {
    if (status !== "connected") return;

    let cancelled = false;
    const refresh = async () => {
      const operation = ++operationRef.current;
      try {
        const freighter = await loadFreighter();
        const result = await freighter.getAddress();
        // Transient errors keep the current address; a real account is adopted.
        if (cancelled || operation !== operationRef.current || result.error || !result.address) return;
        if (result.address !== address) {
          writeStored(result.address);
          setAddress(result.address);
        }
      } catch {
        // Ignore: the next focus or the signing check will re-read the account.
      }
    };

    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };

    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [status, address]);

  // ── Connect ───────────────────────────────────────────────────────────────
  const connect = useCallback(async () => {
    const operation = ++operationRef.current;
    const superseded = () => operation !== operationRef.current;
    setError(null);
    setErrorCode(null);
    setStatus("connecting");
  const connectInFlightRef = useRef<Promise<string | null> | null>(null);

  const connect = useCallback(() => {
    // Coalesce concurrent calls so only one Freighter permission prompt is shown.
    if (connectInFlightRef.current) return connectInFlightRef.current;

      const installed = await freighter.isConnected();
      if (superseded()) return null;
      if (installed.error || !installed.isConnected) {
        setError(
          `Freighter wallet not found. Install the Freighter browser extension from ${FREIGHTER_INSTALL_URL}, then reload this page.`,
        );
        setErrorCode(FREIGHTER_NOT_FOUND_CODE);
        setStatus("error");
        return null;
      }

      // Opens Freighter's "connect to this site" prompt if not yet allowed.
      const access = await freighter.requestAccess();
      if (superseded()) return null;
      if (access.error || !access.address) {
    const promise = (async (): Promise<string | null> => {
      setError(null);
      setErrorCode(null);
      setStatus("connecting");

      try {
        const freighter = await loadFreighter();

        const installed = await freighter.isConnected();
        if (installed.error || !installed.isConnected) {
          setError(
            `Freighter wallet not found. Install the Freighter browser extension from ${FREIGHTER_INSTALL_URL}, then reload this page.`,
          );
          setErrorCode(FREIGHTER_NOT_FOUND_CODE);
          setStatus("error");
          return null;
        }

        // Opens Freighter's "connect to this site" prompt if not yet allowed.
        const access = await freighter.requestAccess();
        if (access.error || !access.address) {
          setError(
            freighterErrorMessage(
              access.error,
              "Connection was not approved. Open Freighter, unlock it, and approve the request.",
            ),
          );
          setErrorCode(null);
          setStatus("error");
          return null;
        }

        writeStored(access.address);
        setAddress(access.address);
        setStatus("connected");
        return access.address;
      } catch (err) {
        setError(
          freighterErrorMessage(
            err,
            "Failed to connect wallet. Make sure Freighter is installed and unlocked, then try again.",
          ),
        );
        setErrorCode(isFreighterNotFoundError(err) ? FREIGHTER_NOT_FOUND_CODE : null);
        setStatus("error");
        return null;
      }
    })();

      writeStored(access.address);
      setAddress(access.address);
      setStatus("connected");
      return access.address;
    } catch (err) {
      if (superseded()) return null;
      setError(
        freighterErrorMessage(
          err,
          "Failed to connect wallet. Make sure Freighter is installed and unlocked, then try again.",
        ),
      );
      setErrorCode(isFreighterNotFoundError(err) ? FREIGHTER_NOT_FOUND_CODE : null);
      setStatus("error");
      return null;
    }
    connectInFlightRef.current = promise;
    void promise.finally(() => {
      if (connectInFlightRef.current === promise) connectInFlightRef.current = null;
    });
    return promise;
  }, []);

  // ── Disconnect ────────────────────────────────────────────────────────────
  const clearConnection = useCallback(() => {
    operationRef.current += 1;
    setAddress(null);
    setStatus("disconnected");
    setError(null);
    setErrorCode(null);
  }, []);

  const disconnect = useCallback(() => {
    writeStored(null);
    clearConnection();
  }, [clearConnection]);

  // Storage events only fire in the other tabs, when one of them disconnects.
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if ((event.key === STORAGE_KEY || event.key === null) && !readStored()) clearConnection();
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [clearConnection]);

  return { status, address, error, errorCode, connect, disconnect };
}
