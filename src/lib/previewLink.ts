/**
 * Shareable preview links: `?preview=<id>` on the app's own URL. A query
 * parameter is used because `/resources/*` paths are proxied to the backend.
 */
const PREVIEW_PARAM = "preview";

export function readPreviewId(): string | null {
  return new URLSearchParams(window.location.search).get(PREVIEW_PARAM)?.trim() || null;
}

export function buildPreviewLink(id: string): string {
  const url = new URL(window.location.pathname, window.location.origin);
  url.searchParams.set(PREVIEW_PARAM, id);
  return url.toString();
}

/** Reflects the open preview in the address bar without adding history entries. */
export function syncPreviewId(id: string | null): void {
  if (readPreviewId() === id) return;
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(PREVIEW_PARAM, id);
  else url.searchParams.delete(PREVIEW_PARAM);
  window.history.replaceState(window.history.state, "", url);
}
