import { useMemo } from "react";
import {
  prepareTransferOwnership,
  submitTransferOwnership,
  type TransferOwnershipResult,
} from "../api/resources.js";
import { awaitResourceChange } from "../lib/awaitResourceChange.js";
import { useSignedMutation } from "./useSignedMutation.js";

export function useTransferOwnership(resourceId: string, apiKey: string) {
  const callbacks = useMemo(
    () => ({
      prepare: (newCreator: string, idempotencyKey: string) =>
        prepareTransferOwnership(resourceId, newCreator, apiKey, idempotencyKey),
      submit: (newCreator: string, signedXdr: string, idempotencyKey: string) =>
        submitTransferOwnership(resourceId, signedXdr, newCreator, apiKey, idempotencyKey),
      reconcile: async (newCreator: string): Promise<TransferOwnershipResult | null> => {
        try {
          const meta = await awaitResourceChange(
            resourceId,
            (m) => m.publisherWallet === newCreator,
            { attempts: 1 },
          );
          return { id: resourceId, newCreator: meta.publisherWallet, status: "confirmed" };
        } catch {
          return null;
        }
      },
      confirm: async (newCreator: string): Promise<TransferOwnershipResult> => {
        const meta = await awaitResourceChange(resourceId, (m) => m.publisherWallet === newCreator);
        return { id: resourceId, newCreator: meta.publisherWallet, status: "confirmed" };
      },
    }),
    [resourceId, apiKey],
  );

  const { status, result, error, networkWarning, execute } =
    useSignedMutation<string, TransferOwnershipResult>(callbacks);

  async function transferOwnership(newCreator: string) {
    await execute(newCreator);
  }

  return {
    status,
    newOwner: result?.newCreator ?? null,
    error,
    networkWarning,
    transferOwnership,
  };
}
