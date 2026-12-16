import { useMemo } from "react";
import { prepareSetPrice, submitSetPrice, type SetPriceResult } from "../api/resources.js";
import { awaitResourceChange } from "../lib/awaitResourceChange.js";
import { useSignedMutation } from "./useSignedMutation.js";

function samePrice(a: string, b: string): boolean {
  const left = Number(a);
  const right = Number(b);
  return Number.isFinite(left) && Number.isFinite(right) && left === right;
}

export function useEditPrice(resourceId: string, apiKey: string) {
  const callbacks = useMemo(
    () => ({
      prepare: (price: string, idempotencyKey: string) =>
        prepareSetPrice(resourceId, price, apiKey, idempotencyKey),
      submit: (price: string, signedXdr: string, idempotencyKey: string) =>
        submitSetPrice(resourceId, signedXdr, price, apiKey, idempotencyKey),
      reconcile: async (price: string): Promise<SetPriceResult | null> => {
        try {
          const meta = await awaitResourceChange(
            resourceId,
            (m) => samePrice(m.price, price),
            { attempts: 1 },
          );
          return { id: resourceId, price: meta.price, status: "confirmed" };
        } catch {
          return null;
        }
      },
      confirm: async (price: string): Promise<SetPriceResult> => {
        const meta = await awaitResourceChange(resourceId, (m) => samePrice(m.price, price));
        return { id: resourceId, price: meta.price, status: "confirmed" };
      },
    }),
    [resourceId, apiKey],
  );

  const { status, result, error, networkWarning, execute } =
    useSignedMutation<string, SetPriceResult>(callbacks);

  async function editPrice(price: string) {
    await execute(price);
  }

  return {
    status,
    newPrice: result?.price ?? null,
    error,
    networkWarning,
    editPrice,
  };
}
