/** Marks where focus goes when a dialog's trigger is gone, e.g. the catalog search field. */
const FALLBACK_SELECTORS = ["[data-focus-fallback]", "#main-content"];

/**
 * Returns focus to a dialog's trigger. If the trigger was removed while the
 * dialog was open (such as a card dropped by a catalog refresh), focuses the
 * page's fallback instead of leaving focus on <body>.
 */
export function restoreFocus(trigger: HTMLElement | null): void {
  if (!trigger) return;
  if (trigger.isConnected) {
    trigger.focus?.();
    return;
  }
  for (const selector of FALLBACK_SELECTORS) {
    const fallback = document.querySelector<HTMLElement>(selector);
    if (fallback) {
      fallback.focus();
      return;
    }
  }
}
