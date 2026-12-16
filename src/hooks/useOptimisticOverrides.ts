import { useCallback, useMemo, useState } from "react";

/**
 * Layers optimistic edits over the latest server snapshot. A new snapshot
 * supersedes every earlier edit, so edits are dropped as soon as it arrives
 * and no reference to an obsolete snapshot is kept.
 */
export function useOptimisticOverrides<T extends { id: string }>(snapshot: T[] | null) {
  const [state, setState] = useState<{ snapshot: T[] | null; patches: Record<string, Partial<T>> }>(
    { snapshot, patches: {} },
  );
  // Adjusting state during render avoids painting old edits over new data.
  if (state.snapshot !== snapshot) setState({ snapshot, patches: {} });

  const resources = useMemo(
    () => (snapshot ?? []).map((r) => ({ ...r, ...(state.snapshot === snapshot ? state.patches[r.id] : undefined) })),
    [snapshot, state],
  );

  const applyOverride = useCallback((id: string, patch: Partial<T>) => {
    setState((prev) => ({ ...prev, patches: { ...prev.patches, [id]: { ...prev.patches[id], ...patch } } }));
  }, []);

  return { resources, applyOverride };
}
