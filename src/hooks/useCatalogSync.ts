import { useCallback, useEffect, useRef } from "react";

export const CATALOG_CHANNEL = "synapsvault-catalog";

/**
 * Tells this site's other open tabs that a listing was published, and calls
 * `onPublished` when one of them does. The returned function announces a
 * publish; the announcing tab does not hear its own message.
 */
export function useCatalogSync(onPublished: () => void): () => void {
  const channelRef = useRef<BroadcastChannel | null>(null);
  const onPublishedRef = useRef(onPublished);

  useEffect(() => {
    onPublishedRef.current = onPublished;
  }, [onPublished]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CATALOG_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      if (event.data === "published") onPublishedRef.current();
    };
    channelRef.current = channel;
    return () => {
      channelRef.current = null;
      channel.close();
    };
  }, []);

  return useCallback(() => channelRef.current?.postMessage("published"), []);
}
