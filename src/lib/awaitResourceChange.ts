import { fetchResourceMeta, type ResourceMeta } from "../api/resources.js";

export interface ResourceChangeOptions {
  attempts?: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_CONFIRM_ATTEMPTS = 5;
export const DEFAULT_CONFIRM_INTERVAL_MS = 2000;

/**
 * Poll public resource metadata until `matches` reports the pending change.
 * The backend syncs pending on-chain transactions asynchronously, so the
 * listing only reflects the change once the transaction confirms.
 */
export async function awaitResourceChange(
  resourceId: string,
  matches: (meta: ResourceMeta) => boolean,
  options: ResourceChangeOptions = {},
): Promise<ResourceMeta> {
  const attempts = options.attempts ?? DEFAULT_CONFIRM_ATTEMPTS;
  const intervalMs = options.intervalMs ?? DEFAULT_CONFIRM_INTERVAL_MS;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let lastError: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const meta = await fetchResourceMeta(resourceId);
      if (matches(meta)) return meta;
    } catch (err) {
      lastError = err;
    }
    if (attempt < attempts - 1) await sleep(intervalMs);
  }

  const detail = lastError instanceof Error ? ` Last error: ${lastError.message}` : "";
  throw new Error(
    `The transaction is still pending confirmation. Check the listing again in a moment.${detail}`,
  );
}
